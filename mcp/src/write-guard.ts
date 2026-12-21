import {
    PlanUnavailableError, RoleDeniedError, SettingsConflictError, writeGuard, type ClockifyApiClient, type WritePolicy,
} from "@apet97/clockify115-sdk";

import { GuidedError, RoleRestrictedError } from "./workspace-diagnostics.js";

/**
 * The write policy every client of the server is created with: the SDK's write guard (plan, settings, measured role
 * table), which runs before each write a tool sends. A refusal is thrown as a guided error and nothing is sent.
 * `reader` gives the client that reads the workspace and the caller.
 */
export function guidedWriteGuard(reader: () => ClockifyApiClient): WritePolicy {
    const guard = writeGuard(reader);
    return async (write) => {
        try {
            await guard(write);
        } catch (error) {
            if (error instanceof PlanUnavailableError) {
                throw new GuidedError("feature_unavailable", error.message,
                    { hint: `${error.recovery} Required plan: ${error.requiredPlan}.`, retryable: false }, { cause: error });
            }
            if (error instanceof SettingsConflictError) {
                throw new GuidedError("invalid_request", error.message, { hint: error.recovery, retryable: false }, { cause: error });
            }
            if (error instanceof RoleDeniedError) {
                throw new RoleRestrictedError(error.message, { hint: error.recovery, retryable: false }, { cause: error });
            }
            throw error;
        }
    };
}
