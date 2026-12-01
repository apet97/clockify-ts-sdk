import type { McpServer } from "@modelcontextprotocol/server";

import type { ExactName } from "./exact/catalog.js";
import { riskForTool, type TOOL_RISK_BY_NAME, type ToolRisk } from "./tool-risk.js";

export type ToolName = ExactName | keyof typeof TOOL_RISK_BY_NAME;

interface ToolAuthorizationRequest {
    toolName: ToolName;
    risk: ToolRisk;
}

export type ToolAuthorizer = (request: ToolAuthorizationRequest) => void | Promise<void>;

export class ToolAuthorizationError extends Error {
    constructor(message = "permission denied for this tool call") {
        super(message);
        this.name = "ToolAuthorizationError";
    }
}

interface ToolAuthorization {
    readonly authorizeTool: ToolAuthorizer | undefined;
    readonly readOnly: boolean;
}

const authorizations = new WeakMap<McpServer, ToolAuthorization>();

export function configureToolAuthorization(
    server: McpServer,
    authorizeTool: ToolAuthorizer | undefined,
    readOnly = false,
): void {
    authorizations.set(server, { authorizeTool, readOnly });
}

export function isReadOnly(server: McpServer): boolean {
    return authorizations.get(server)?.readOnly ?? false;
}

export async function authorizeToolRequest(server: McpServer, toolName: ToolName): Promise<void> {
    const authorization = authorizations.get(server);
    if (authorization === undefined) return;
    const risk = riskForTool(toolName);
    if (authorization.readOnly && risk !== "read") {
        throw new ToolAuthorizationError("this server is read-only (CLOCKIFY_MCP_READ_ONLY)");
    }
    await authorization.authorizeTool?.({ toolName, risk });
}
