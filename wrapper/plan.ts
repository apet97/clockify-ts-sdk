import type { Capability } from "./capabilities.js";
import type { ChangeDiff, WorkspaceChange } from "./internal/plan-diff.js";
import type { JournalRecord, PlanJournal } from "./internal/plan-journal.js";
import { brandErrorClass } from "./src/errors/brand.js";

export type { ChangeDiff, WorkspaceChange } from "./internal/plan-diff.js";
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
    readonly creates: number;
    readonly updates: number;
    readonly deletes: number;
    readonly mutations: number;
    readonly unchanged: number;
    readonly restricted: number;
}

/** A JSON snapshot. Persist this along with a durable journal to resume after a process restart. */
export interface WorkspacePlan {
    readonly version: 1;
    readonly id: string;
    readonly workspaceId: string;
    readonly userId?: string;
    readonly counts: PlanCounts;
    readonly items: readonly PlannedChange[];
}

export interface PlanProgress {
    readonly key: string;
    readonly action: WorkspaceChange["action"];
    readonly position: number;
    readonly total: number;
    readonly status: "applied" | "skipped" | "unchanged" | "failed" | "reconcile";
    readonly entityId?: string;
    readonly journalKey: string;
    readonly record?: JournalRecord;
    readonly error?: unknown;
}

export interface ApplyOptions {
    /** The maximum number of business mutations in the reviewed plan, including completed items. */
    readonly budget: number;
    readonly journal?: PlanJournal;
    /** Called after journal finalization. Throwing stops the loop without discarding completed work. */
    readonly onProgress?: (item: PlanProgress) => void | Promise<void>;
}

export interface ApplyResult {
    readonly complete: boolean;
    readonly applied: number;
    readonly skipped: number;
    readonly unchanged: number;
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
