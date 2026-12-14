import type { Capability } from "./capabilities.js";
import type { UnbrandedNumber } from "./internal/domain-brand.js";
import type { IdInput } from "./internal/domain-ids.js";
import type { ChangeDiff, PlanEntityId, WorkspaceChange } from "./internal/plan-diff.js";
import type { JournalRecord, PlanJournal } from "./internal/plan-journal.js";
import { brandErrorClass } from "./src/errors/brand.js";

export { parseWorkspaceChanges, previousPlanValues, type ChangeDiff, type WorkspaceChange } from "./internal/plan-diff.js";
export {
    MemoryPlanJournal, PlanJournalError, resolveMutation, type JournalRecord, type PlanJournal,
} from "./internal/plan-journal.js";

export interface PlannedChange extends ChangeDiff {
    readonly change: WorkspaceChange;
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
}

export interface ApplyOptions {
    /** The maximum number of business mutations in the reviewed plan, including completed items. */
    readonly budget: UnbrandedNumber;
    readonly journal?: PlanJournal;
    /** Called after journal finalization. Throwing stops the loop without discarding completed work. */
    readonly onProgress?: (item: PlanProgress) => void | Promise<void>;
}

export interface ApplyResult {
    readonly complete: boolean;
    readonly applied: UnbrandedNumber;
    readonly skipped: UnbrandedNumber;
    readonly unchanged: UnbrandedNumber;
    readonly results: readonly PlanProgress[];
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
