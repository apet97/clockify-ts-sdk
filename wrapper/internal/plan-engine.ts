import { classifyWriteOutcome } from "../errors.js";
import { callOperation } from "../operations.js";
import {
    MutationPlanError, type ApplyOptions, type ApplyResult, type PlanCounts, type PlannedChange, type PlanProgress,
    type WorkspaceChange, type WorkspacePlan,
} from "../plan.js";
import type { Workspace } from "../scoped-client.js";
import type { ClockifyApiClient } from "../src/index.js";

import { entryContext, type WorkspaceContext } from "./intent-guard.js";
import { isRecord } from "./is-record.js";
import { changeDiff, validateChange, type ChangeDiff } from "./plan-diff.js";
import { planDigest, snapshotJson } from "./plan-digest.js";
import {
    finishMutation, inspectMutation, reserveMutation, type JournalRecord, type PlanJournal,
} from "./plan-journal.js";
import { planDependencies, preflight } from "./plan-preflight.js";

function counts(items: readonly PlannedChange[]): PlanCounts {
    const creates = items.filter((item) => item.kind === "create").length;
    const updates = items.filter((item) => item.kind === "update").length;
    const deletes = items.filter((item) => item.kind === "delete").length;
    const mutations = creates + updates + deletes;
    return { creates, updates, deletes, mutations, unchanged: items.length - mutations,
        restricted: items.filter((item) => item.restriction !== undefined).length };
}

async function identities(ws: Workspace, context: WorkspaceContext, changes: readonly WorkspaceChange[]) {
    const keys = new Set<string>();
    const targets = new Set<string>();
    const ids = [];
    for (const change of changes) {
        validateChange(change);
        if (keys.has(change.key)) throw new MutationPlanError("duplicate", "Each change needs a unique key.", change.key);
        keys.add(change.key);
        if ("path" in change && !change.action.endsWith(".create")) {
            const target = await planDigest([change.action.split(".")[0], change.path]);
            if (targets.has(target)) throw new MutationPlanError("duplicate", "Combine mutations of one record into one change.", change.key);
            targets.add(target);
        }
        ids.push({
            journalKey: await planDigest([ws.workspaceId, context.userId ?? null, change.key]),
            fingerprint: await planDigest(change),
        });
    }
    return ids;
}

export async function buildPlan(
    ws: Workspace, client: ClockifyApiClient, context: WorkspaceContext, input: readonly WorkspaceChange[],
): Promise<WorkspacePlan> {
    if (!Array.isArray(input)) throw new TypeError("Expected a list of workspace changes.");
    const changes: readonly WorkspaceChange[] = input;
    const ids = await identities(ws, context, changes);
    const check = preflight(ws, changes.length ? await entryContext(ws, context) : context);
    const items: PlannedChange[] = [];
    for (const [index, change] of changes.entries()) {
        const diff = await changeDiff(client, ws.workspaceId, change);
        items.push({ change, ...diff, ...await check(change, diff), ...ids[index]! });
    }
    const content = {
        version: 1 as const, workspaceId: ws.workspaceId, ...(context.userId !== undefined && { userId: context.userId }),
        items, counts: counts(items),
    };
    return snapshotJson({ ...content, id: await planDigest(content) });
}

async function validatePlan(ws: Workspace, context: WorkspaceContext, plan: WorkspacePlan, budget: number): Promise<void> {
    if (plan.workspaceId !== ws.workspaceId || plan.userId !== context.userId) {
        throw new MutationPlanError("scope", "Plan workspace or bound user does not match.");
    }
    const { id, ...content } = plan;
    const version: unknown = plan.version;
    const rows: unknown = plan.items;
    if (version !== 1 || !Array.isArray(rows) || await planDigest(content) !== id ||
        await planDigest(counts(plan.items)) !== await planDigest(plan.counts)) {
        throw new MutationPlanError("invalid", "Plan data changed. Review a new plan.");
    }
    if (!Number.isSafeInteger(budget) || budget < plan.counts.mutations || budget < 0) {
        throw new MutationPlanError("budget", "Budget must cover every mutation in the plan.");
    }
    const ids = await identities(ws, context, plan.items.map((item) => item.change));
    for (const [index, item] of plan.items.entries()) {
        if (ids[index]!.journalKey !== item.journalKey || ids[index]!.fingerprint !== item.fingerprint) {
            throw new MutationPlanError("invalid", "Change identity mismatch.", item.change.key);
        }
        if (item.restriction !== undefined) throw new MutationPlanError("restricted", item.restriction, item.change.key);
    }
}

function reviewedDiff({ kind, request, before, changed }: PlannedChange): ChangeDiff {
    return { kind, request, before, changed };
}

async function confirmFresh(
    client: ClockifyApiClient, workspaceId: string, item: PlannedChange,
): Promise<ChangeDiff> {
    const current = await changeDiff(client, workspaceId, item.change);
    if (await planDigest(current) !== await planDigest(reviewedDiff(item))) {
        throw new MutationPlanError("stale", "The source or proposed mutation changed. Review a new plan.", item.change.key);
    }
    return current;
}

type Outcome = Pick<PlanProgress, "status" | "record" | "error" | "entityId">;

function known(record: JournalRecord): Outcome {
    return {
        status: record.state === "committed" ? "skipped" : "reconcile", record,
        ...(record.entityId && { entityId: record.entityId }),
    };
}

async function dispatch(
    client: ClockifyApiClient, workspaceId: string, journal: PlanJournal, item: PlannedChange,
): Promise<Outcome> {
    const { journalKey, fingerprint, request, change } = item;
    const reservation = await reserveMutation(journal, journalKey, fingerprint);
    if (reservation.decision !== "write") return known(reservation.record);
    let response: unknown;
    try {
        response = await callOperation(client, change.action, { ...request, workspaceId }, {
            maxRetries: 0, retryMutationMethods: false, jsonDecoding: "strict",
        });
    } catch (error) {
        const status = classifyWriteOutcome(error) === "definitely-failed" ? "failed" : "reconcile";
        const record = await finishMutation(journal, journalKey, reservation.record, status);
        return { status, record, error };
    }
    // A write has now been attempted. Journal failures must leave the pending claim intact.
    const id = isRecord(response) && typeof response.id === "string" ? response.id : undefined;
    const wrongWorkspace = isRecord(response) && response.workspaceId !== undefined && response.workspaceId !== workspaceId;
    if ((item.kind === "create" && !id?.trim()) || wrongWorkspace) {
        const record = await finishMutation(journal, journalKey, reservation.record, "reconcile");
        return { status: "reconcile", record };
    }
    const record = await finishMutation(journal, journalKey, reservation.record, "committed", id);
    return { status: "applied", record, ...(id && { entityId: id }) };
}

export async function applyPlan(
    ws: Workspace, client: ClockifyApiClient, context: WorkspaceContext, plan: WorkspacePlan, options: ApplyOptions,
): Promise<ApplyResult> {
    const { budget, onProgress, journal = ws.planJournal } = options;
    await validatePlan(ws, context, plan, budget);

    const prior = new Map<PlannedChange, Outcome>();
    for (const item of plan.items) {
        const record = await inspectMutation(journal, item.journalKey, item.fingerprint);
        if (record && record.state !== "failed") prior.set(item, known(record));
    }

    // Verify the whole outstanding diff before sending the first mutation. Never require a GET
    // of an already deleted record when resuming a partially committed batch.
    const verify = new Map<PlannedChange, () => Promise<boolean>>();
    if (prior.size !== plan.items.length) {
        const { settings: _settings, historical: _historical, ...fresh } = context;
        const check = preflight(ws, await entryContext(ws, fresh));
        // Remember journaled parents too, but only project writes that have yet to
        // run. Resumed items must use the state now visible in the workspace.
        const dependencies = planDependencies(ws);
        for (const item of plan.items) {
            const parent = dependencies(item.change, item);
            if (prior.has(item)) continue;
            if (parent) verify.set(item, parent.matches);
            const current = await confirmFresh(client, ws.workspaceId, item);
            const permission = await check(item.change, current, parent !== undefined);
            if (permission.restriction !== undefined) {
                throw new MutationPlanError("restricted", permission.restriction, item.change.key);
            }
        }
    }

    const results: PlanProgress[] = [];
    let applied = 0;
    let skipped = 0;
    let unchanged = 0;
    let complete = true;
    for (const [index, item] of plan.items.entries()) {
        let outcome = prior.get(item);
        if (!outcome) {
            if (item.kind === "unchanged") {
                outcome = { status: "unchanged" };
            } else {
                // Another writer or an earlier change in this plan could have invalidated a replacement.
                if (index > 0 && item.kind !== "create") await confirmFresh(client, ws.workspaceId, item);
                const confirmParent = verify.get(item);
                if (confirmParent && !await confirmParent()) {
                    throw new MutationPlanError("stale", "An earlier project or task edit could not be confirmed.", item.change.key);
                }
                outcome = await dispatch(client, ws.workspaceId, journal, item);
            }
        }
        const result: PlanProgress = Object.freeze({
            ...outcome, key: item.change.key, action: item.change.action, position: index + 1,
            total: plan.items.length, journalKey: item.journalKey,
        });
        results.push(result);
        if (result.status === "applied") applied++;
        else if (result.status === "skipped") skipped++;
        else if (result.status === "unchanged") unchanged++;
        else complete = false;
        await onProgress?.(result);
        if (!complete) break;
    }
    return { complete, applied, skipped, unchanged, results };
}
