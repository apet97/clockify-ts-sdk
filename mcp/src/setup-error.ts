/**
 * Thrown lazily (at first `ctx.client` / `ctx.workspaceId` access) when the MCP
 * server was started without its required credentials. `errorResult` maps this
 * to a `setup_required` receipt, so the server stays up and every tool explains
 * the fix instead of the process crashing at startup.
 *
 * Kept apart from `client.ts` so the tool surface can classify this error
 * without loading the generated Clockify SDK.
 */
export class MissingCredentialsError extends Error {
    readonly missing: readonly string[];
    constructor(missing: readonly string[]) {
        super(buildSetupMessage(missing));
        this.name = "MissingCredentialsError";
        this.missing = missing;
    }
}

function buildSetupMessage(missing: readonly string[]): string {
    const parts: string[] = [];
    if (missing.includes("CLOCKIFY_API_KEY")) {
        parts.push("CLOCKIFY_API_KEY is not set.");
    }
    if (missing.includes("CLOCKIFY_WORKSPACE_ID")) {
        parts.push(
            "CLOCKIFY_WORKSPACE_ID is not set. The one-user server is pinned to a single workspace.",
        );
    }
    return (
        `Clockify MCP is not configured: ${parts.join(" ")}\n` +
        "Set them in your MCP client's env block, e.g.\n" +
        `  "@apet97/clockify-mcp-115": { "command": "clockify115-mcp", "env": { "CLOCKIFY_API_KEY": "...", "CLOCKIFY_WORKSPACE_ID": "..." } }\n` +
        "Get the API key from Clockify Profile Settings -> API; the workspace ID is in the workspace URL. Leave CLOCKIFY_BASE_URL unset for live Clockify."
    );
}
