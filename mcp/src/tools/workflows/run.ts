import { recoveryForCode, type ClockifyErrorCode } from "@apet97/clockify115-sdk/error-codes";

import {
    AmbiguousNameError,
    errorResult,
    type RecoveryHint,
    type RecoveryResolver,
    whichRecord,
} from "../../result.js";

import { defaultRecovery } from "./resolve.js";
import type { AnyRecord } from "./types.js";

const CODES_WITH_THEIR_OWN_STEP: ReadonlySet<ClockifyErrorCode> = new Set([
    "entry_locked",
    "entry_approved",
    "manual_time_tracking_disabled",
    "feature_unavailable",
    "active_resource_delete_blocked",
    "rate_limited",
    "rate_limited_retry_after",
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
        if (err instanceof AmbiguousNameError) return whichRecord(action, err, args);
        return errorResult(action, err, (error, code) => {
            if (CODES_WITH_THEIR_OWN_STEP.has(code)) return recoveryForCode(code);
            return typeof recovery === "function" ? recovery(error, code) : recovery;
        });
    }
}
