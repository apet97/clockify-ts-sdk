import type { Action, Capability, CapabilityContext, CapabilityEntity } from "../capabilities.js";
import type { Workspace } from "../scoped-client.js";
import { brandErrorClass } from "../src/errors/brand.js";
import { entryLacks, requiredEntryFields } from "../timer.js";

import { completeDetail } from "./complete-detail.js";
import { isRecord } from "./is-record.js";

export function assignedTask(task: unknown): boolean {
    return isRecord(task) && ((task.assigneeId != null && task.assigneeId !== "") ||
        [task.assigneeIds, task.userGroupIds].some((ids) => ids != null && (!Array.isArray(ids) || ids.length > 0)));
}

export class IntentRefusedError extends Error {
    constructor(readonly action: Action, readonly reason: string, readonly recovery?: string) {
        super(reason);
        this.name = "IntentRefusedError";
    }
}
brandErrorClass(IntentRefusedError, "IntentRefusedError");

export interface WorkspaceContext extends CapabilityContext {
    /** Default IANA timezone for local dates. */
    readonly timeZone?: string;
}

export async function entryContext(ws: Workspace, bound: WorkspaceContext): Promise<WorkspaceContext> {
    if (bound.settings) return bound;
    const workspace = await completeDetail(ws.workspaces.get());
    if (workspace.id !== ws.workspaceId || !workspace.workspaceSettings) {
        throw new Error("Workspace settings could not be confirmed before writing time.");
    }
    return { ...bound, ...(workspace.featureSubscriptionType && { plan: workspace.featureSubscriptionType }), settings: workspace.workspaceSettings };
}

export function checkFields(action: Action, context: WorkspaceContext, fields: Parameters<typeof entryLacks>[1]): void {
    const missing = entryLacks(requiredEntryFields(context.settings), fields);
    if (missing.length) {
        throw new IntentRefusedError(action, "Missing required fields: " + missing.join(", ") + ".", "Supply the missing fields.");
    }
}

/** Keep optional inputs distinct from missing required fields. Historical taskless
 * observations omitted the task key unless testing a required custom field. */
export function entryFields(
    context: WorkspaceContext, entity: CapabilityEntity | undefined,
    fields: { taskId?: unknown; tagIds?: unknown; description?: unknown },
): Pick<CapabilityEntity, "task" | "tag" | "description"> {
    const task = Boolean(fields.taskId);
    const tag = Array.isArray(fields.tagIds) && fields.tagIds.length > 0;
    const description = typeof fields.description === "string" && fields.description.trim().length > 0;
    return {
        ...((task || context.settings?.forceTasks === true || entity?.task !== undefined ||
            entity?.requiredCustomField !== undefined) && { task }),
        ...((tag || context.settings?.forceTags === true || entity?.tag !== undefined) && { tag }),
        ...((context.settings?.forceDescription === true || entity?.description !== undefined ||
            (fields.description !== undefined && !description)) && { description }),
    };
}

export function checkPermission(action: Action, permission: Capability): string[] {
    if (permission.status === "restricted") {
        throw new IntentRefusedError(action, permission.reason, permission.recovery);
    }
    return permission.status === "unknown" ? ["Permission for " + action + " was unknown before the request."] : [];
}

/** Compare instants, never local date strings. Do not infer an automatic lock schedule. */
export function entryLock(context: WorkspaceContext, start: string): boolean | undefined {
    if (context.entity?.locked === true) return true;
    const cutoff = context.settings?.lockTimeEntries;
    if (typeof cutoff === "string" && Number.isFinite(Date.parse(cutoff)) && Number.isFinite(Date.parse(start))) {
        return Date.parse(start) < Date.parse(cutoff);
    }
    if (cutoff === null && context.settings?.automaticLock === null) return false;
    return context.entity?.locked;
}

/** Use the matching refusal only as a local precaution for an unmeasured
 * billable request. Never substitute its status for the actual permission. */
export function billablePrecaution(
    ws: Workspace, context: WorkspaceContext, action: Action, entity: CapabilityEntity, permission: Capability,
): Capability | undefined {
    if (entity.billable !== true || permission.status !== "unknown" ||
        !(action === "timeEntries.create" || (action === "timeEntries.updateForUser" && entity.running))) return;
    const { billable: _billable, ...control } = entity;
    const observed = ws.can(action, { ...context, entity: control });
    return observed.status === "restricted" ? observed : undefined;
}

/** Apply the same local safeguards to the exact permission shown on a plan item. */
export function checkEntry(
    ws: Workspace, context: WorkspaceContext, action: Action, entity: CapabilityEntity,
    permission = ws.can(action, { ...context, entity }),
): string[] {
    const warnings = checkPermission(action, permission);
    // A local safety policy, not a claim about an unobserved role or a plan exception.
    if (entity.locked && permission.status !== "supported") {
        throw new IntentRefusedError(action, "This period is locked and permission is unknown.", "Choose an unlocked period.");
    }
    if (entity.approved && permission.status !== "supported") {
        throw new IntentRefusedError(action, "This period is approved and permission is unknown.", "Check approval status.");
    }
    const control = billablePrecaution(ws, context, action, entity, permission);
    if (control) {
        const variant = action === "timeEntries.create" ? "request without the billable flag" : "nonbillable timer stop";
        throw new IntentRefusedError(action,
            "Permission for this billable entry is unknown. Clockify refused the corresponding " + variant + ".", control.recovery);
    }
    return warnings;
}
