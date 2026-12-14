import { recoveryForCode, type ClockifyErrorCode } from "@apet97/clockify115-sdk/error-codes";

import {
    errorResult,
    type RecoveryHint,
    type RecoveryResolver,
    successResult,
} from "../../result.js";

import { AmbiguousNameError, defaultRecovery } from "./resolve.js";
import type { AnyRecord } from "./types.js";

// These codes name their own next step; the workflow's general hint would hide it.
const CODES_WITH_THEIR_OWN_STEP: ReadonlySet<ClockifyErrorCode> = new Set([
    "entry_locked",
    "entry_approved",
    "manual_time_tracking_disabled",
    "feature_unavailable",
    "active_resource_delete_blocked",
]);

export async function runWorkflow<T>(
    action: string,
    args: AnyRecord,
    fn: () => Promise<T>,
    recovery: string | RecoveryHint | RecoveryResolver = defaultRecovery(action, args),
) {
    try {
        return await fn();
    } catch (err) {
        if (err instanceof AmbiguousNameError) {
            return successResult(action, null, undefined, {
                clarification: {
                    question: err.question ?? `More than one ${err.field} is named ${JSON.stringify(err.value)}. Which one?`,
                    field: err.field,
                    candidates: err.candidates,
                },
            });
        }
        return errorResult(action, err, (error, code) => {
            if (CODES_WITH_THEIR_OWN_STEP.has(code)) return recoveryForCode(code);
            return typeof recovery === "function" ? recovery(error, code) : recovery;
        });
    }
}
