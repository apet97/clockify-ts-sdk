import { classifyWriteOutcome, isClockifyRateLimitRefusal, promoteApiError, RateLimitError } from "../errors.js";
import { deadlines, lag as lagPolicy, retry } from "../generated/behavior-policy.js";
import { createClockifyLag, type ClockifyLag } from "../lag.js";
import { callOperation } from "../operations.js";
import {
    MutationPlanError, type ApplyOptions, type ApplyResult, type PlanCounts, type PlannedChange, type PlanProgress,
    type WorkspaceChange, type WorkspacePlan,
} from "../plan.js";
import type { Workspace } from "../scoped-client.js";
import type { ClockifyApiClient } from "../src/index.js";
import { resendRefusedWrite } from "../write-outcome.js";

import { entryContext, type WorkspaceContext } from "./intent-guard.js";
import { isRecord } from "./is-record.js";
import { changeDiff, freshnessView, validateChange, type ChangeDiff } from "./plan-diff.js";
import { planDigest, snapshotJson } from "./plan-digest.js";
import {
    finishMutation, inspectMutation, offerCandidate, PlanJournalError, reserveMutation, resolveMutation, type JournalRecord,
    type PlanJournal,
} from "./plan-journal.js";
import { planDependencies, preflight } from "./plan-preflight.js";
import { entryOwner, existingMatches, readBackChange, type EntryOwner } from "./plan-readback.js";
import { reconcilePlan } from "./plan-report.js";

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
    const owner = entryOwner(client, context.userId);
    const items: PlannedChange[] = [];
    for (const [index, change] of changes.entries()) {
        const diff = await changeDiff(client, ws.workspaceId, change, { plan: context.plan });
        const permission = await check(change, diff);
        // A restricted plan is never applied, so only an applicable create needs its snapshot.
        const existing = diff.kind === "create" && permission.restriction === undefined
            ? await existingMatches(client, ws.workspaceId, owner, change)
            : undefined;
        items.push({ change, ...diff, ...(existing && { existing }), ...permission, ...ids[index]! });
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

async function confirmFresh(
    client: ClockifyApiClient, workspaceId: string, item: PlannedChange, plan: string | undefined,
): Promise<ChangeDiff> {
    const current = await changeDiff(client, workspaceId, item.change, { plan });
    // Compare only what the client controls: server-computed fields change with our own earlier writes.
    if (await planDigest(freshnessView({ ...current, change: item.change })) !== await planDigest(freshnessView(item))) {
        throw new MutationPlanError("stale", "The source or proposed mutation changed. Review a new plan.", item.change.key);
    }
    return current;
}

/** Entity IDs that the journal assigns to plan items other than `item`. */
async function claimedBy(journal: PlanJournal, items: readonly PlannedChange[], item: PlannedChange): Promise<Set<string>> {
    const claimed = new Set<string>();
    for (const other of items) {
        if (other === item) continue;
        const record = await inspectMutation(journal, other.journalKey, other.fingerprint);
        if (record?.entityId) claimed.add(record.entityId);
    }
    return claimed;
}

/**
 * Just before a create is sent, the records matching it must be the ones the plan saw, apart from
 * records other items of this plan made. Otherwise an uncertain outcome could not be attributed.
 */
async function confirmMatches(
    client: ClockifyApiClient, workspaceId: string, owner: EntryOwner, journal: PlanJournal,
    items: readonly PlannedChange[], item: PlannedChange,
): Promise<void> {
    if (item.existing === undefined) return;
    const current = await existingMatches(client, workspaceId, owner, item.change);
    if (current === undefined) return;
    const claimed = await claimedBy(journal, items, item);
    const seen = new Set(item.existing);
    if (current.some((id) => !seen.has(id) && !claimed.has(id))) {
        throw new MutationPlanError("stale", "A record matching this create appeared after the plan was reviewed.", item.change.key);
    }
}

type Outcome = Pick<PlanProgress, "status" | "record" | "error" | "entityId" | "resolution" | "reason" | "candidate">;

function known(record: JournalRecord): Outcome {
    return {
        status: record.state === "committed" ? "skipped" : "reconcile", record,
        ...(record.entityId && { entityId: record.entityId }),
        ...(record.candidate && { candidate: record.candidate }),
    };
}

/**
 * A pending reservation's owner sends only within the write deadline of `reservedAt`, so once this
 * much time has passed, plus the lag wait for a create, its POST has settled at Clockify.
 */
const CANDIDATE_WAITS = "This create has a candidate record. Adopt it (applied) or reject it (not-applied) " +
    "with resolveMutation before applying again.";

const PENDING_RECOVERY_MS = deadlines.write + lagPolicy.uncertainCreate;

// Thrown inside beforeResend and recognised by identity in dispatch.
const DEADLINE_PASSED = new Error("deadline passed");

/**
 * Reserve and send one change. `confirm` checks that what the plan read still holds. It runs once this worker holds the
 * reservation, unless the caller just ran it (`confirmed`), and again before each resend, because another client can change
 * the record while a refused write waits. When it throws, nothing was applied, so the reservation is released as failed.
 * The write is sent only within the write deadline of the reservation and must finish by then.
 */
async function dispatch(
    client: ClockifyApiClient, workspaceId: string, journal: PlanJournal, item: PlannedChange,
    confirm: () => Promise<void>, confirmed = false,
): Promise<Outcome> {
    const { journalKey, fingerprint, request, change } = item;
    const reservation = await reserveMutation(journal, journalKey, fingerprint, Date.now(), item.existing);
    if (reservation.decision !== "write") return known(reservation.record);
    if (!confirmed) {
        try {
            await confirm();
        } catch (error) {
            await finishMutation(journal, journalKey, reservation.record, "failed");
            throw error;
        }
    }
    const deadline = (reservation.record.reservedAt ?? Date.now()) + deadlines.write;
    if (deadline - Date.now() <= 0) {
        // Nothing was sent: release the reservation, so a later apply may send it.
        const record = await finishMutation(journal, journalKey, reservation.record, "failed");
        return { status: "failed", record, reason: "The write deadline passed before the write was sent. Apply again." };
    }
    let response: unknown;
    // True while a resend is prepared: ending there, Clockify had refused every earlier send, so nothing was applied.
    const resend = { unsent: false };
    try {
        // Clockify's own rate-limit refusal is sent again within the write deadline, after confirm again.
        response = await resendRefusedWrite<unknown>(() => callOperation(client, change.action, { ...request, workspaceId }, {
            maxRetries: retry.plan, retryMutationMethods: false, jsonDecoding: "strict",
            timeoutInSeconds: (deadline - Date.now()) / 1000,
        }), {
            deadline,
            beforeResend: async () => {
                resend.unsent = true;
                await confirm();
                if (Date.now() >= deadline) throw DEADLINE_PASSED;
                resend.unsent = false;
            },
        });
    } catch (error) {
        if (resend.unsent) {
            const record = await finishMutation(journal, journalKey, reservation.record, "failed");
            if (error !== DEADLINE_PASSED) throw error;
            return { status: "failed", record, reason: "The write deadline passed before the write was sent again. Apply again." };
        }
        // Refused by Clockify's own rate limit on every send: not applied, so a later apply may send it.
        const reapply = classifyWriteOutcome(error) === "definitely-failed" || isClockifyRateLimitRefusal(error) ||
            (retry.planReapply429 && promoteApiError(error) instanceof RateLimitError);
        const status = reapply ? "failed" : "reconcile";
        const record = await finishMutation(journal, journalKey, reservation.record, status);
        return { status, record, error };
    }
    const id = isRecord(response) && typeof response.id === "string" ? response.id : undefined;
    const wrongWorkspace = isRecord(response) && response.workspaceId !== undefined && response.workspaceId !== workspaceId;
    if ((item.kind === "create" && !id?.trim()) || wrongWorkspace) {
        const record = await finishMutation(journal, journalKey, reservation.record, "reconcile");
        return { status: "reconcile", record };
    }
    const record = await finishMutation(journal, journalKey, reservation.record, "committed", id);
    return { status: "applied", record, ...(id && { entityId: id }) };
}

interface Settle {
    client: ClockifyApiClient;
    workspaceId: string;
    owner: EntryOwner;
    journal: PlanJournal;
    lag: ClockifyLag;
    recoverPending: boolean;
    confirm: (item: PlannedChange) => Promise<void>;
}

function abandoned(record: JournalRecord): string | undefined {
    if (record.reservedAt === undefined) return "A pending write without a reservation time may still have a live owner.";
    if (Date.now() - record.reservedAt < PENDING_RECOVERY_MS) {
        return "A pending write may still have a live owner until its write deadline and the lag wait have passed.";
    }
    return undefined;
}

/**
 * Workers sharing a journal may read back the same record and settle it the same way at once. The
 * one whose write loses takes the winner's record when it is the settlement it would have written;
 * any other change is a real conflict.
 */
async function settleShared(
    journal: PlanJournal, item: PlannedChange, write: () => Promise<JournalRecord>, same: (current: JournalRecord) => boolean,
): Promise<JournalRecord> {
    try {
        return await write();
    } catch (error) {
        if (!(error instanceof PlanJournalError) || error.code !== "conflict") throw error;
        const current = await inspectMutation(journal, item.journalKey, item.fingerprint);
        if (current && same(current)) return current;
        throw error;
    }
}

/**
 * Resolve a reconcile outcome by reading Clockify. Found applied (an update or delete): commit.
 * Confirmed not applied: mark failed and send once more. An update or delete that is confirmed not
 * applied again ends failed. A create stays, because its journal record keeps the matches from before
 * the first attempt: a later apply, also of a new plan, then still finds a record that this create made late.
 * Unknown, including a create's single new match (returned as a candidate for the caller to check): stop.
 * A pending record may still have a live owner whose own finalization must not be preempted, so it is read
 * only with recoverPending, and only once its reservation is older than the write deadline plus the lag wait.
 */
async function settleOutcome(env: Settle, items: readonly PlannedChange[], item: PlannedChange, outcome: Outcome): Promise<Outcome> {
    const { client, workspaceId, journal } = env;
    for (let resent = false; ;) {
        const record = outcome.record!;
        // Checked in each round: once this worker marked its write as failed, another one can reserve it before dispatch does.
        if (record.state === "pending") {
            const live = env.recoverPending ? abandoned(record) : "A pending write may still have a live owner.";
            if (live) return { ...outcome, reason: live };
        }
        // A create with a candidate waits for the caller: reading again against a later plan, which
        // may count this create's own record as existing, could call it absent and send it twice.
        if (record.state === "reconcile" && record.candidate !== undefined) {
            return { ...outcome, reason: CANDIDATE_WAITS, candidate: record.candidate };
        }
        const claimed = item.kind === "create" ? await claimedBy(journal, items, item) : undefined;
        // Compare with the records that matched when this create was reserved, not with a later plan's.
        const sent = record.baseline ? { ...item, existing: record.baseline } : item;
        const result = await readBackChange(client, workspaceId, env.owner, sent, env.lag, claimed);
        if (result.outcome === "applied") {
            const entityId = result.entityId ?? record.entityId;
            const settled = await settleShared(journal, item,
                () => resolveMutation(journal, item.journalKey, record, { outcome: "applied", ...(entityId && { entityId }) }),
                (current) => current.state === "committed" && current.entityId === entityId);
            return { status: "applied", record: settled, resolution: "read-back", ...(entityId && { entityId }) };
        }
        if (result.outcome === "unknown") {
            if (result.candidate === undefined) return { ...outcome, reason: result.reason };
            const { candidate } = result;
            const offered = await settleShared(journal, item, () => offerCandidate(journal, item.journalKey, record, candidate),
                (current) => current.state === "reconcile" && current.candidate === candidate);
            return { ...outcome, record: offered, reason: result.reason, candidate: result.candidate };
        }
        if (resent && item.kind === "create") return { ...outcome, reason: "A second attempt was also uncertain." };
        const settled = await resolveMutation(journal, item.journalKey, record, { outcome: "not-applied" });
        if (resent) {
            const { error } = outcome;
            return { status: "failed", record: settled, reason: "Clockify did not apply it in two attempts.", ...(error !== undefined && { error }) };
        }
        outcome = await dispatch(client, workspaceId, journal, item, () => env.confirm(item));
        resent = true;
        if (outcome.status !== "reconcile") return outcome;
    }
}

export async function reconcileWorkspacePlan(
    ws: Workspace, client: ClockifyApiClient, context: WorkspaceContext, plan: WorkspacePlan, journal: PlanJournal = ws.planJournal,
) {
    return reconcilePlan(client, ws.workspaceId, plan, journal, context.userId);
}

export async function applyPlan(
    ws: Workspace, client: ClockifyApiClient, context: WorkspaceContext, plan: WorkspacePlan, options: ApplyOptions,
): Promise<ApplyResult> {
    const { budget, onProgress, journal = ws.planJournal, readBack = true, recoverPending = false, report = false } = options;
    const owner = entryOwner(client, context.userId);
    // For a change that builds on an earlier edit of this plan: whether Clockify still shows that edit.
    const parents = new Map<PlannedChange, () => Promise<boolean>>();
    const confirm = async (item: PlannedChange) => {
        if (item.kind === "create") await confirmMatches(client, ws.workspaceId, owner, journal, plan.items, item);
        else await confirmFresh(client, ws.workspaceId, item, context.plan);
        const parentMatches = parents.get(item);
        if (parentMatches && !await parentMatches()) {
            throw new MutationPlanError("stale", "An earlier project or task edit could not be confirmed.", item.change.key);
        }
    };
    const env: Settle = {
        client, workspaceId: ws.workspaceId, owner, journal, recoverPending, confirm,
        lag: options.lag ?? createClockifyLag(),
    };
    await validatePlan(ws, context, plan, budget);
    const dependencies = planDependencies(ws);
    for (const item of plan.items) {
        const parent = dependencies(item.change, item);
        if (parent) parents.set(item, parent.matches);
    }

    const prior = new Map<PlannedChange, Outcome>();
    for (const item of plan.items) {
        const record = await inspectMutation(journal, item.journalKey, item.fingerprint);
        if (record && record.state !== "failed") prior.set(item, known(record));
    }

    if (prior.size !== plan.items.length) {
        const { settings: _settings, historical: _historical, ...fresh } = context;
        const check = preflight(ws, await entryContext(ws, fresh));
        for (const item of plan.items) {
            if (prior.has(item)) continue;
            const current = await confirmFresh(client, ws.workspaceId, item, context.plan);
            const permission = await check(item.change, current, parents.has(item));
            if (permission.restriction !== undefined) {
                throw new MutationPlanError("restricted", permission.restriction, item.change.key);
            }
        }
    }

    const results: PlanProgress[] = [];
    const tally = { applied: 0, skipped: 0, unchanged: 0 };
    let complete = true;
    for (const [index, item] of plan.items.entries()) {
        let outcome = prior.get(item);
        if (!outcome) {
            if (item.kind === "unchanged") {
                outcome = { status: "unchanged" };
            } else {
                // Other reads came after the first look at this record. A create is checked under its reservation.
                const confirmed = item.kind !== "create";
                if (confirmed) await confirm(item);
                outcome = await dispatch(client, ws.workspaceId, journal, item, () => confirm(item), confirmed);
            }
        }
        if (outcome.status === "reconcile" && readBack && outcome.record) outcome = await settleOutcome(env, plan.items, item, outcome);
        const result: PlanProgress = Object.freeze({
            ...outcome, key: item.change.key, action: item.change.action, position: index + 1,
            total: plan.items.length, journalKey: item.journalKey,
        });
        results.push(result);
        if (result.status === "failed" || result.status === "reconcile") complete = false;
        else tally[result.status] += 1;
        await onProgress?.(result);
        if (!complete) break;
    }
    return {
        complete, ...tally, results,
        ...(report && { report: await reconcilePlan(client, ws.workspaceId, plan, journal, context.userId) }),
    };
}
