import type { UnbrandedString } from "./internal/domain-brand.js";
import type { IdInput } from "./internal/domain-ids.js";
import type { EnsureIntentReceipt } from "./internal/intent-ensure.js";
import type { IntentCandidate, IntentRef } from "./internal/intent-resolve.js";
import type { WorkIntervalInput } from "./internal/intent-time.js";
import type { ClockifyApi } from "./requests.js";

export { IntentRefusedError, type WorkspaceContext } from "./internal/intent-guard.js";
export { readProjectTasks, resolveIntentRef, similarRecords, type IntentLookup, type ResolvedIntentRef } from "./internal/intent-lookup.js";
export { IntentResolutionError, type IntentCandidate, type IntentRef } from "./internal/intent-resolve.js";
export type { EnsureIntentReceipt } from "./internal/intent-ensure.js";

type NamedKind = "project" | "client" | "tag";
export interface NamedIntents<K extends NamedKind = NamedKind> {
    ensure(name: UnbrandedString): Promise<EnsureIntentReceipt<K>>;
}

interface WorkFields {
    readonly project?: IntentRef<"project">;
    readonly task?: IntentRef<"task">;
    readonly tags?: readonly IntentRef<"tag">[];
    readonly description?: string;
    readonly billable?: boolean;
}

export interface WorkLogInput extends WorkFields, WorkIntervalInput {}

export interface WorkStartInput extends WorkFields {
    readonly userId?: IdInput<"user">;
    readonly start?: string;
}

export interface WorkStopInput {
    readonly userId?: IdInput<"user">;
    readonly end?: string;
}

export interface ResolvedWork {
    project?: IntentCandidate<"project">;
    task?: IntentCandidate<"task">;
    tags: IntentCandidate<"tag">[];
    timeZone?: string;
    userId?: IdInput<"user">;
}

interface WorkLinks {
    projectId?: IdInput<"project"> | null;
    taskId?: IdInput<"task"> | null;
    tagIds?: IdInput<"tag">[] | null;
}

type WorkEntry = ClockifyApi.TimeEntriesTimeEntry & WorkLinks & {
    id?: IdInput<"timeEntry">;
    userId?: IdInput<"user">;
    workspaceId?: IdInput<"workspace">;
};

export interface WorkReceipt {
    resolved: ResolvedWork;
    sent: { action: "timeEntries.create"; input: Omit<Extract<ClockifyApi.CreateTimeEntryRequest, { start?: string }>, "workspaceId"> & WorkLinks & { start: string } };
    returned: WorkEntry;
    warnings: string[];
}

export interface WorkStopReceipt {
    resolved: { userId: IdInput<"user">; timeEntryId?: IdInput<"timeEntry"> };
    sent: { action: "timeEntries.updateForUser"; input: { userId: IdInput<"user">; end: string } } | null;
    returned: WorkEntry | null;
    warnings: string[];
}

export interface WorkIntents {
    /** Each call writes a new entry. Numeric durations are elapsed seconds. Local dates need an IANA timezone. */
    log(input: WorkLogInput): Promise<WorkReceipt>;
    /** The userId is the caller, used to check for an existing timer. */
    start(input?: WorkStartInput): Promise<WorkReceipt>;
    stop(input?: WorkStopInput): Promise<WorkStopReceipt>;
}
