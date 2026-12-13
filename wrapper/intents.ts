import type { EnsureIntentReceipt } from "./internal/intent-ensure.js";
import type { IntentCandidate, IntentRef } from "./internal/intent-resolve.js";
import type { WorkIntervalInput } from "./internal/intent-time.js";
import type { ClockifyApi } from "./requests.js";

export { IntentRefusedError, type WorkspaceContext } from "./internal/intent-guard.js";
export { IntentResolutionError, type IntentCandidate, type IntentRef } from "./internal/intent-resolve.js";
export type { EnsureIntentReceipt } from "./internal/intent-ensure.js";

export interface NamedIntents {
    ensure(name: string): Promise<EnsureIntentReceipt>;
}

interface WorkFields {
    readonly project?: IntentRef;
    readonly task?: IntentRef;
    readonly tags?: readonly IntentRef[];
    readonly description?: string;
    readonly billable?: boolean;
}

export interface WorkLogInput extends WorkFields, WorkIntervalInput {}

export interface WorkStartInput extends WorkFields {
    readonly userId?: string;
    readonly start?: string;
}

export interface WorkStopInput {
    readonly userId?: string;
    readonly end?: string;
}

export interface ResolvedWork {
    project?: IntentCandidate;
    task?: IntentCandidate;
    tags: IntentCandidate[];
    timeZone?: string;
    userId?: string;
}

export interface WorkReceipt {
    resolved: ResolvedWork;
    sent: { action: "timeEntries.create"; input: Omit<Extract<ClockifyApi.CreateTimeEntryRequest, { start?: string }>, "workspaceId"> & { start: string } };
    returned: ClockifyApi.TimeEntriesTimeEntry;
    warnings: string[];
}

export interface WorkStopReceipt {
    resolved: { userId: string; timeEntryId?: string };
    sent: { action: "timeEntries.updateForUser"; input: { userId: string; end: string } } | null;
    returned: ClockifyApi.TimeEntriesTimeEntry | null;
    warnings: string[];
}

export interface WorkIntents {
    /** Numeric durations are elapsed seconds. Local dates need an IANA timezone. */
    log(input: WorkLogInput): Promise<WorkReceipt>;
    /** The userId is the caller, used to check for an existing timer. */
    start(input?: WorkStartInput): Promise<WorkReceipt>;
    stop(input?: WorkStopInput): Promise<WorkStopReceipt>;
}
