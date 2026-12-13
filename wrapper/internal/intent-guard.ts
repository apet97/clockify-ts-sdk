import type { Action, Capability, CapabilityContext, CapabilityEntity } from "../capabilities.js";
import type { Workspace } from "../scoped-client.js";
import { brandErrorClass } from "../src/errors/brand.js";
import { entryLacks, requiredEntryFields } from "../timer.js";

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
    const workspace = await ws.workspaces.get();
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

/** Original project probes had no task. Custom-field probes record its absence explicitly. */
export function entryTask(present: boolean, requiredCustomField: boolean | undefined): Pick<CapabilityEntity, "task"> {
    return present || requiredCustomField !== undefined ? { task: present } : {};
}

export function checkPermission(action: Action, permission: Capability): string[] {
    if (permission.status === "restricted") {
        throw new IntentRefusedError(action, permission.reason ?? "This action was refused.", permission.recovery);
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

export function checkEntry(
    ws: Workspace, context: WorkspaceContext, action: Action, entity: CapabilityEntity,
): string[] {
    const permission = ws.can(action, { ...context, entity });
    const warnings = checkPermission(action, permission);
    // A local safety policy, not a claim about an unobserved role or a plan exception.
    if (entity.locked && permission.status !== "supported") {
        throw new IntentRefusedError(action, "This period is locked and permission is unknown.", "Choose an unlocked period.");
    }
    if (entity.approved && permission.status !== "supported") {
        throw new IntentRefusedError(action, "This period is approved and permission is unknown.", "Check approval status.");
    }
    return warnings;
}
