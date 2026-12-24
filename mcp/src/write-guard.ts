import {
    PlanUnavailableError, RoleDeniedError, SettingsConflictError, writeGuard, type ClockifyApiClient, type TimerWarning, type WritePolicy,
} from "@apet97/clockify115-sdk";
import { OperationInputError } from "@apet97/clockify115-sdk/operations";

import { noteTimer } from "./result.js";
import { GuidedError, isRequiredField, RoleRestrictedError, setOnEntryHint } from "./workspace-diagnostics.js";

const TIMER_CODES = { "required-fields": "required_field_missing", "lock-date": "timer_before_lock_date" } as const;

/** No tool for finished time has an argument for a custom field. Values in a create are recorded for this operation only. */
const CUSTOM_FIELD_CREATE = "clockify_api_time_entries_create_for_user takes customFields in its body: call it with your own user ID (clockify_status gives it).";

/** The tools that set what a timer lacks. clockify_fix_entry has no argument for a custom field. */
function timerRepair({ missing }: TimerWarning): string {
    const fields = missing.filter(isRequiredField);
    return [
        ...(fields.length > 0 ? [setOnEntryHint(fields)] : []),
        ...(fields.length < missing.length ? ["Set a custom field with clockify_api_time_entries_update: send the whole entry, because the update replaces it."] : []),
    ].map((hint) => " " + hint).join("");
}

/**
 * The write policy every client of the server is created with: the SDK's write guard (input limits, plan, settings, measured
 * role table), which runs before each write a tool sends. A refusal is thrown as a guided error and nothing is sent. A
 * warning about a timer goes into the answer of the tool that starts it. `reader` gives the client that reads the
 * workspace and the caller.
 */
export function guidedWriteGuard(reader: () => ClockifyApiClient): WritePolicy {
    const guard = writeGuard(reader, {
        onWarning: (text, timer) => {
            if (timer) noteTimer(timer.reason, { warning: { code: TIMER_CODES[timer.reason], message: text + timerRepair(timer) }, missing: timer.missing });
        },
    });
    return async (write) => {
        try {
            await guard(write);
        } catch (error) {
            if (error instanceof PlanUnavailableError) {
                throw new GuidedError("feature_unavailable", error.message,
                    { hint: `${error.recovery} Required plan: ${error.requiredPlan}.`, retryable: false }, { cause: error });
            }
            if (error instanceof SettingsConflictError) {
                const hint = error.reason === "required-custom-field" ? `${error.recovery} ${CUSTOM_FIELD_CREATE}` : error.recovery;
                throw new GuidedError("invalid_request", error.message, { hint, retryable: false }, { cause: error });
            }
            if (error instanceof OperationInputError) {
                throw new GuidedError("invalid_request", error.message, { hint: "This write was not sent. Correct the value, then repeat it.", retryable: false }, { cause: error });
            }
            if (error instanceof RoleDeniedError) {
                throw new RoleRestrictedError(error.message, { hint: error.recovery, retryable: false }, { cause: error });
            }
            throw error;
        }
    };
}
