import type { Capability } from "./capabilities.js";
import type { UnbrandedNumber } from "./internal/domain-brand.js";
import type { IdInput } from "./internal/domain-ids.js";
import type { ChangeDiff, PlanEntityId, WorkspaceChange } from "./internal/plan-diff.js";
import type { JournalRecord, PlanJournal } from "./internal/plan-journal.js";
import { describeItem, planHeadline } from "./internal/plan-report.js";
import type { ClockifyLag } from "./lag.js";
import { brandErrorClass } from "./src/errors/brand.js";

export { parseWorkspaceChanges, previousPlanValues, type ChangeDiff, type WorkspaceChange } from "./internal/plan-diff.js";
export {
    MemoryPlanJournal, PlanJournalError, resolveMutation, type JournalRecord, type PlanJournal,
} from "./internal/plan-journal.js";

export interface PlannedChange extends ChangeDiff {
    readonly change: WorkspaceChange;
    /**
     * For a create: IDs of records that already matched its identity (name, or a time entry's interval,
     * description, project and task) when it was planned. Read-back never takes one as this create's result.
     */
    readonly existing?: readonly string[];
    readonly capability: Capability;
    readonly restriction?: string;
    readonly journalKey: string;
    readonly fingerprint: string;
}

export interface PlanCounts {
    readonly creates: UnbrandedNumber;
    readonly updates: UnbrandedNumber;
    readonly deletes: UnbrandedNumber;
    readonly mutations: UnbrandedNumber;
    readonly unchanged: UnbrandedNumber;
    readonly restricted: UnbrandedNumber;
}

/** A JSON snapshot. Persist this along with a durable journal to resume after a process restart. */
export interface WorkspacePlan {
    readonly version: 1;
    readonly id: string;
    readonly workspaceId: IdInput<"workspace">;
    readonly userId?: IdInput<"user">;
    readonly counts: PlanCounts;
    readonly items: readonly PlannedChange[];
}

export interface PlanProgress {
    readonly key: string;
    readonly action: WorkspaceChange["action"];
    readonly position: UnbrandedNumber;
    readonly total: UnbrandedNumber;
    readonly status: "applied" | "skipped" | "unchanged" | "failed" | "reconcile";
    readonly entityId?: PlanEntityId;
    readonly journalKey: string;
    readonly record?: JournalRecord;
    readonly error?: unknown;
    /** Set when a read of Clockify settled an uncertain update or delete. A create is never settled this way. */
    readonly resolution?: "read-back";
    /** Why a reconcile item stays unresolved, or why a failed item was not applied where `error` does not say it. */
    readonly reason?: string;
    /**
     * For an uncertain create: the one new record that matches it. Clockify cannot show whether this
     * create or another client made it, so the item stays reconcile. If it is yours, pass it to
     * `resolveMutation(journal, journalKey, record, { outcome: "applied", entityId: candidate })`; if
     * not, reject it with `{ outcome: "not-applied" }`. The journal keeps the candidate, and the create
     * is never sent again, even by a new plan, until one of the two is recorded.
     */
    readonly candidate?: PlanEntityId;
}

export interface ApplyOptions {
    /** The maximum number of business mutations in the reviewed plan, including completed items. */
    readonly budget: UnbrandedNumber;
    readonly journal?: PlanJournal;
    /** Called after journal finalization. Throwing stops the loop without discarding completed work. */
    readonly onProgress?: (item: PlanProgress) => void | Promise<void>;
    /**
     * Settle uncertain items by reading Clockify (default true). A confirmed absent create, an update
     * still showing its old values or a delete still present is sent once more. An update or delete found
     * applied is committed, and one that had no effect twice is failed; anything else stays reconcile, also an update whose effect a read
     * does not show, such as a new `since` of the same rate. A create with one new matching record stays reconcile with that record as `candidate`.
     */
    readonly readBack?: boolean;
    /**
     * Treat a pending journal record as abandoned: no other worker can still be sending it, for example
     * after a crashed single worker restarts. Without it a pending item is resolved only when found applied.
     * Even with it, a pending record is read back only once its `reservedAt` is older than the write
     * deadline plus the lag wait (35 s), because its worker may send until the deadline.
     */
    readonly recoverPending?: boolean;
    /** Lag policy for read-back waits. Defaults to the behaviour model's policy. */
    readonly lag?: ClockifyLag;
    /** End with a reconciliation report. It costs one read per item, so it is off by default. */
    readonly report?: boolean;
}

export interface ApplyResult {
    readonly complete: boolean;
    readonly applied: UnbrandedNumber;
    readonly skipped: UnbrandedNumber;
    readonly unchanged: UnbrandedNumber;
    readonly results: readonly PlanProgress[];
    readonly report?: ReconciliationReport;
}

/**
 * One item's desired, applied (journal) and observed (Clockify) state. match: observed equals desired.
 * drift: committed but Clockify shows other values. missing: committed but the record is gone.
 * not-applied: never committed and Clockify shows no effect. unknown: unresolved or unreadable.
 */
export interface ReconciliationItem {
    readonly key: string;
    readonly action: WorkspaceChange["action"];
    readonly kind: PlannedChange["kind"];
    /** The fields this change sets, or null for a delete (desired absent). */
    readonly desired: Readonly<Record<string, unknown>> | null;
    readonly applied: { readonly state: JournalRecord["state"] | "none"; readonly entityId?: PlanEntityId };
    readonly observed:
        | { readonly status: "present"; readonly value: Readonly<Record<string, unknown>> }
        | { readonly status: "absent" }
        | { readonly status: "unidentified" }
        | { readonly status: "unreadable"; readonly reason: string };
    readonly verdict: "match" | "drift" | "missing" | "not-applied" | "unknown";
    readonly differences?: readonly string[];
    /** Desired values that Clockify does not show in a read, so a match could not check them: fields of a create, and the `since` of a rate. */
    readonly unverified?: readonly string[];
    /** Why the verdict is unknown when the observation alone does not say, such as two creates sharing one record. */
    readonly reason?: string;
}

export interface ReconciliationReport {
    readonly planId: string;
    /** Every item matches its desired state. */
    readonly converged: boolean;
    readonly counts: {
        readonly match: UnbrandedNumber; readonly drift: UnbrandedNumber; readonly missing: UnbrandedNumber;
        readonly notApplied: UnbrandedNumber; readonly unknown: UnbrandedNumber;
    };
    readonly items: readonly ReconciliationItem[];
}

export interface PlanDescription {
    /** For example "This will create 40 projects and change 3 rates." */
    readonly headline: string;
    /** One line per item with old and new values. */
    readonly lines: readonly string[];
}

/** Human-readable approval text for a plan. Sends nothing. */
export function describePlan(plan: Pick<WorkspacePlan, "items">): PlanDescription {
    return { headline: planHeadline(plan.items), lines: plan.items.map(describeItem) };
}

export class MutationPlanError extends Error {
    constructor(
        readonly code: "scope" | "budget" | "restricted" | "invalid" | "stale" | "duplicate",
        message: string,
        readonly key?: string,
    ) {
        super(message);
        this.name = "MutationPlanError";
    }
}
brandErrorClass(MutationPlanError, "MutationPlanError");
export { createSQLitePlanJournal } from "./internal/plan-sqlite.js";
