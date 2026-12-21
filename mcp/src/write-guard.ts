import type { Context } from "./client.js";
import { isRecord } from "./is-record.js";
import { GuidedError, RoleRestrictedError } from "./workspace-diagnostics.js";

/**
 * The SDK's shared write guard (plan, settings, measured role table) for an exact tool, whose arguments are the
 * operation's own path, query and body. A refusal becomes a guided error before the preview is issued; unknown role
 * cells come back as warnings. Curated tools call guardSdkWrite with their SDK request instead.
 */
export async function guardExactWrite(ctx: Context, tool: string, args: unknown): Promise<readonly string[]> {
    if (!tool.startsWith("clockify_api_") || ctx.setupError) return [];
    const fields = isRecord(args) ? args : {};
    const input = {
        ...(isRecord(fields.path) && { path: fields.path }),
        ...(isRecord(fields.query) && { query: fields.query }),
        ...(fields.body !== undefined && { body: fields.body }),
    };
    return guarded(ctx, tool, input);
}

/**
 * The shared write guard for a curated tool, called with the SDK request it is about to send (`{ workspaceId, body,
 * ...path ids }`), after its own name-to-ID lookups. A refusal becomes a guided error before anything is sent.
 */
export async function guardSdkWrite(
    ctx: Context, operation: string, request: object,
): Promise<readonly string[]> {
    if (ctx.setupError) return [];
    const { workspaceId: _workspaceId, body, ...path } = request as Readonly<Record<string, unknown>>;
    return guarded(ctx, operation, { path, ...(body !== undefined && { body }) });
}

async function guarded(
    ctx: Context, operation: string, input: { path?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown },
): Promise<readonly string[]> {
    const sdk = await import("@apet97/clockify115-sdk");
    try {
        return (await sdk.guardWrite(ctx.client, ctx.workspaceId, operation, input)).warnings;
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
