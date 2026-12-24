import { clockifyErrorDetail, isClockifyApiError } from "@apet97/clockify115-sdk/errors";
import { createClockifyLag } from "@apet97/clockify115-sdk/lag";
import { MutationPlanError, PlanJournalError, previousPlanValues, type PlannedChange, type PlanProgress, type WorkspacePlan } from "@apet97/clockify115-sdk/plan";
import type { Workspace } from "@apet97/clockify115-sdk/scoped-client";

import { errorResult, PartialWorkflowError, successResult, type ChangeSet } from "../../result.js";
import { GuidedError } from "../../workspace-diagnostics.js";

const tool = "clockify_apply_plan";
const resources = {
    tasks: ["task", "taskId"], clients: ["client", "clientId"], projects: ["project", "projectId"],
    tags: ["tag", "tagId"], timeEntries: ["time_entry", "timeEntryId"],
} as const;

function target(item: PlannedChange) {
    const name = item.change.action.split(".")[0] as keyof typeof resources;
    const [type, field] = resources[name];
    return { type, id: item.request.path?.[field] };
}

function values(item: PlannedChange, before: boolean) {
    if (before && item.kind === "update") return previousPlanValues(item);
    const source = before ? item.before : item.request.body;
    if (!source) return;
    const keys = item.kind === "delete" ? ["name", "description", "start", "end", "projectId"] : item.changed;
    const interval = source.timeInterval;
    return Object.fromEntries(keys.flatMap(key => {
        if (Object.hasOwn(source, key)) return [[key, source[key]]];
        if ((key === "start" || key === "end") && interval && typeof interval === "object" && key in interval) {
            return [[key, (interval as Record<string, unknown>)[key]]];
        }
        return [];
    }));
}

export function summarizePlan(plan: WorkspacePlan) {
    const { id, workspaceId, userId, counts } = plan;
    return {
        plan_id: id, workspaceId, userId, counts,
        items: plan.items.map(item => {
            const { change: { key, action }, kind, request: { path }, capability, restriction } = item;
            const { status, evidence, source, reason, recovery } = capability;
            return {
                key, action, kind, ...(path && { path: { ...path } }), ...(item.before && { before: values(item, true) }),
                ...(kind === "create" || kind === "update" ? { after: values(item, false) } : {}),
                capability: { status, evidence, ...(source && { source }), ...(reason && { reason }), ...(recovery && { recovery }) },
                ...(restriction && { restriction }),
            };
        }),
    };
}

/** For the question to the person: how many changes, then one line for each, with its record by name. */
export function planInWords(plan: WorkspacePlan): { changes: number; each: { change: string }[] } {
    const fields = (record: Record<string, unknown> = {}) => Object.entries(record).map(([key, value]) => `${key} ${JSON.stringify(value)}`).join(", ");
    return {
        changes: plan.counts.mutations,
        each: plan.items.filter(({ kind }) => kind !== "unchanged").map((item) => {
            const { type, id } = target(item);
            if (item.kind === "delete") return { change: `delete ${type}: ${fields(values(item, true)) || id}` };
            const record = item.kind === "update" ? ` ${JSON.stringify(item.before?.name ?? item.before?.description ?? id)}` : "";
            return { change: `${item.kind} ${type}${record}: ${fields(values(item, false))}` };
        }),
    };
}

type Step = Pick<PlanProgress, "key" | "action" | "status" | "entityId" | "candidate" | "reason">;

/** MCP clients give a call up after 60 seconds. */
const ANSWER_WITHIN_MS = 45_000;
const LONG_WAIT_MS = 10_000;

/**
 * After an uncertain create, the SDK waits 5 and 30 seconds to be sure that no record appears, sends the create again, and
 * does the same after a second uncertain answer. The long wait starts only when it ends in time for the client. Without
 * it the search has no result, so the step stays uncertain and is not sent again.
 */
function lagWithinCall() {
    const started = Date.now();
    return createClockifyLag({
        sleep: async (ms) => {
            if (ms >= LONG_WAIT_MS && Date.now() - started + ms > ANSWER_WITHIN_MS) throw new Error("The wait does not fit into this call.");
            await new Promise((resolve) => { setTimeout(resolve, ms); });
        },
    });
}

/** Clockify's own sentence about a refused step. Nothing else of a failed request enters the receipt. */
function clockifySaid(err: unknown): string {
    return isClockifyApiError(err) && err.statusCode !== undefined && err.statusCode < 500 ? ` Clockify answered ${err.statusCode}: ${clockifyErrorDetail(err)}` : "";
}

/** Publishes only progress committed by the SDK. */
export async function executeReviewedPlan(ws: Workspace, plan: WorkspacePlan, budget: number) {
    const changed: ChangeSet = {};
    const results: Step[] = [];
    const plan_id = plan.id;
    const onProgress = ({ position, key, action, status, entityId, candidate, reason }: PlanProgress) => {
        const item = plan.items[position - 1]!;
        const ref = target(item);
        const id = ref.id ?? entityId;
        results.push({ key, action, status, ...(id && { entityId: id }), ...(candidate && { candidate }), ...(reason && { reason }) });
        if (!id || (status !== "applied" && status !== "skipped")) return;
        const bucket = status === "skipped" ? "reused" : item.kind === "create" ? "created" :
            item.kind === "delete" ? "deleted" : "updated";
        (changed[bucket] ??= []).push({ type: ref.type, id });
    };

    try {
        const outcome = await ws.apply(plan, { budget, onProgress, lag: lagWithinCall() });
        if (outcome.complete) {
            const { applied, skipped, unchanged } = outcome;
            return successResult(tool, { plan_id, complete: true, applied, skipped, unchanged, results },
                { workspaceId: plan.workspaceId }, { entity: "plan", changed });
        }
        const last = outcome.results.at(-1);
        const reconcile = last?.status === "reconcile";
        const message = (reconcile ? "The last mutation may have succeeded. Its outcome must be reconciled." : "A planned change was not applied.") + clockifySaid(last?.error);
        return errorResult(tool, new PartialWorkflowError(message, last?.error ?? new GuidedError("conflict", message, {
            retryable: false, hint: "Inspect the affected record. Do not repeat this write.",
        }), changed, { plan_id, complete: false, results }), {
            retryable: false,
            hint: reconcile ? "Read back the affected record before any new write. Do not repeat this plan." :
                "Inspect the completed steps and the rejected change before planning the remaining work.",
        });
    } catch (error) {
        const known = error instanceof MutationPlanError || error instanceof PlanJournalError;
        const message = known ? error.message : "The plan stopped before all changes were confirmed.";
        const cause = known ? new GuidedError("conflict", message, {
            retryable: false, hint: "Inspect these results and the affected records before planning any remaining work.",
        }) : error;
        return errorResult(tool, new PartialWorkflowError(message, cause, changed, { plan_id, complete: false, results }), {
            retryable: false, hint: "Read the affected records and reconcile any changes before planning the remaining work.",
        });
    }
}
