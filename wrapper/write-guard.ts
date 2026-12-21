// The one pre-send check the CLI and MCP write paths share: the plan guard, then the measured role table.
// A refusal throws the guard's typed error; a read the check needs and cannot make lets the write through.
import { findOperation, type OperationInput } from "./operations.js";
import { planGuard, PlanUnavailableError, SettingsConflictError } from "./plan-guard.js";
import { checkRole, type RoleCheck } from "./role-guard.js";
import { brandErrorClass } from "./src/errors/brand.js";
import type { ClockifyApiClient } from "./src/index.js";
import { loadWorkspaceCaller } from "./workspace-access.js";

/** The measured role table refuses this call for the caller's role in the current settings. */
export class RoleDeniedError extends Error {
    readonly code = "role_access_restricted";
    readonly statusCode = 403;
    readonly recovery = "Ask a workspace owner or admin to make this call, or to change your role or the setting behind the refusal.";
    constructor(
        readonly operationId: string,
        readonly role: string,
        /** The refusal Clockify returned for this role in the recording. */
        readonly denial: RoleCheck["denial"],
        readonly source: string | undefined,
    ) {
        super("The " + role + " role cannot call " + operationId + " in this workspace's settings" +
            (denial ? " (Clockify answers " + String(denial.status) + (denial.code === undefined ? "" : " code " + String(denial.code)) + ")" : "") + ".");
        this.name = "RoleDeniedError";
    }
}
brandErrorClass(RoleDeniedError, "RoleDeniedError");

export interface WriteGuardResult {
    /** Unknown role cells: the write is sent unchecked for the role. */
    readonly warnings: readonly string[];
}

/**
 * Check one write (SDK action name, operationId or exact MCP tool name) before it is sent: throws
 * PlanUnavailableError or SettingsConflictError for a call the plan or settings refuse or would strand, and
 * RoleDeniedError for one the measured role table refuses. Reads, unknown operations and reads that fail pass.
 */
export async function guardWrite(
    client: ClockifyApiClient, workspaceId: string, operation: string, input: OperationInput = {},
): Promise<WriteGuardResult> {
    const found = findOperation(operation);
    if (!found || found.effect === "read" || !workspaceId) return { warnings: [] };
    try {
        await planGuard(client, workspaceId).check(found.name, input);
    } catch (error) {
        if (error instanceof PlanUnavailableError || error instanceof SettingsConflictError) throw error;
    }
    const caller = await loadWorkspaceCaller(client, workspaceId).catch(() => undefined);
    const role = caller?.context.role;
    if (!caller || !role) return { warnings: [] };
    const answer = checkRole(found.name, role, caller.context.settings);
    if (!answer.ok) throw new RoleDeniedError(answer.operationId, role, answer.denial, answer.source);
    return { warnings: answer.warning ? [answer.warning] : [] };
}
