import type { Context } from "./client.js";
import { isRecord } from "./is-record.js";
import { GuidedError, RoleRestrictedError } from "./workspace-diagnostics.js";

/**
 * The SDK's shared write guard (plan, settings, measured role table) for an exact tool, whose arguments are the
 * operation's own path, query and body. A refusal becomes a guided error before the preview is issued; unknown role
 * cells come back as warnings. Curated tools are not checked here: their arguments are not the operation's input.
 */
export async function guardExactWrite(ctx: Context, tool: string, args: unknown): Promise<readonly string[]> {
    if (!tool.startsWith("clockify_api_") || ctx.setupError) return [];
    const sdk = await import("@apet97/clockify115-sdk");
    const fields = isRecord(args) ? args : {};
    const input = {
        ...(isRecord(fields.path) && { path: fields.path }),
        ...(isRecord(fields.query) && { query: fields.query }),
        ...(fields.body !== undefined && { body: fields.body }),
    };
    try {
        return (await sdk.guardWrite(ctx.client, ctx.workspaceId, tool, input)).warnings;
    } catch (error) {
        if (error instanceof sdk.PlanUnavailableError) {
            throw new GuidedError("feature_unavailable", error.message,
                { hint: `${error.recovery} Required plan: ${error.requiredPlan}.`, retryable: false }, { cause: error });
        }
        if (error instanceof sdk.SettingsConflictError) {
            throw new GuidedError("invalid_request", error.message, { hint: error.recovery, retryable: false }, { cause: error });
        }
        if (error instanceof sdk.RoleDeniedError) {
            throw new RoleRestrictedError(error.message, { hint: error.recovery, retryable: false }, { cause: error });
        }
        throw error;
    }
}
