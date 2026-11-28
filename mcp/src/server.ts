/**
 * Constructs the McpServer with every tool registered. Exported so
 * tests can wire a server against an injected Context, and so the
 * stdio entrypoint stays a thin shell.
 */
import { McpServer } from "@modelcontextprotocol/server";

import type { Context } from "./client.js";
import { PACKAGE_VERSION } from "./generated/version.js";
import { shareListedSchemas, type ListedSchemaCache } from "./listed-schema.js";
import { registerClockifyPrompts } from "./prompts.js";
import { registerClockifyResources } from "./resources.js";
import { configureToolAuthorization } from "./tool-authorization.js";
import { configureToolObserver, type ToolObserver } from "./tool-observability.js";
import { registerAgentDocsTools } from "./tools/agent-docs.js";
import { registerApprovalsTools } from "./tools/approvals.js";
import { registerAuditTools } from "./tools/audit.js";
import { registerClientsTools } from "./tools/clients.js";
import { registerCustomFieldsTools } from "./tools/customFields.js";
import { registerDiscoveryTools } from "./tools/discovery.js";
import { registerDoctorTool } from "./tools/doctor.js";
import { registerEntityChangesTools } from "./tools/entityChanges.js";
import { registerEntriesTools } from "./tools/entries.js";
import { registerExpensesTools } from "./tools/expenses.js";
import { registerGroupsTools } from "./tools/groups.js";
import { registerHolidaysTools } from "./tools/holidays.js";
import { registerInvoicesTools } from "./tools/invoices/index.js";
import { registerProjectsTools } from "./tools/projects.js";
import { registerReportsTools } from "./tools/reports.js";
import { registerSchedulingTools } from "./tools/scheduling.js";
import { registerSharedReportsTools } from "./tools/sharedReports.js";
import { registerStatusTool } from "./tools/status.js";
import { registerTagsTools } from "./tools/tags.js";
import { registerTasksTools } from "./tools/tasks.js";
import { registerTimeOffTools } from "./tools/timeOff/index.js";
import { registerTimerTools } from "./tools/timer.js";
import { registerUsersTools } from "./tools/users.js";
import { registerWebhooksTools } from "./tools/webhooks.js";
import { registerWorkflowTools } from "./tools/workflows.js";

export { registeredToolsFor } from "./tool-registry.js";

// SERVER_INSTRUCTIONS is the MCP serverInstructions string. Receipts return structuredContent envelopes per the MCP output schema contract.
const SERVER_INSTRUCTIONS =
    "This Clockify MCP operates on one workspace pinned for the current caller. " +
    "The local stdio server resolves it from CLOCKIFY_WORKSPACE_ID; remote deployments resolve it from the authenticated principal. " +
    "Use clockify_status first to confirm credentials, workspace, and running timer state. " +
    "On first run, get the clockify-getting-started prompt and read the clockify://guide/which-tool resource. " +
    "Prefer workflow tools before low-level domain tools. " +
    "Use IDs returned by previous structured receipts rather than re-resolving names. " +
    "For every tool whose confirmation metadata is preview_token—business writes, external side effects, privileged writes, and destructive writes—run dry_run first and reuse the returned confirm_token. " +
    "Inspect ids, changed, warnings, next, stable error codes, and recovery hints. " +
    "If a feature is unavailable on the workspace plan, report the recovery hint and continue.";

// buildServer registers the same tool schemas on every call, so their JSON
// Schema listings are converted once per process, not once per server.
const TOOL_LISTINGS: ListedSchemaCache = new Map();

export interface BuildServerOptions {
    discoveryEnv?: NodeJS.ProcessEnv;
    /** Request-owned, sanitized tool outcome observer. Omit for local stdio. */
    toolObserver?: ToolObserver;
    /** Stateless remote surface selection: resource groups to advertise. Omit for the full surface. */
    statelessToolGroups?: ReadonlySet<string>;
}

export function buildServer(ctx: Context, options: BuildServerOptions = {}): McpServer {
    const server = new McpServer(
        {
            name: "@apet97/clockify-mcp-115",
            version: PACKAGE_VERSION,
        },
        {
            instructions: SERVER_INSTRUCTIONS,
            capabilities: { tools: {}, resources: {}, prompts: {} },
        },
    );
    shareListedSchemas(server, TOOL_LISTINGS);
    configureToolAuthorization(server, ctx.authorizeTool);
    configureToolObserver(server, options.toolObserver);
    registerClockifyResources(server);
    registerClockifyPrompts(server);

    registerWorkflowTools(server, ctx);
    registerAgentDocsTools(server);
    registerStatusTool(server, ctx);
    registerDoctorTool(server, ctx);
    registerEntityChangesTools(server, ctx);
    registerProjectsTools(server, ctx);
    registerClientsTools(server, ctx);
    registerTagsTools(server, ctx);
    registerTasksTools(server, ctx);
    registerEntriesTools(server, ctx);
    registerTimerTools(server, ctx);
    registerInvoicesTools(server, ctx);
    registerExpensesTools(server, ctx);
    registerWebhooksTools(server, ctx);
    registerCustomFieldsTools(server, ctx);
    registerTimeOffTools(server, ctx);
    registerSchedulingTools(server, ctx);
    registerReportsTools(server, ctx);
    registerSharedReportsTools(server, ctx);
    registerUsersTools(server, ctx);
    registerGroupsTools(server, ctx);
    registerHolidaysTools(server, ctx);
    registerApprovalsTools(server, ctx);
    registerAuditTools(server, ctx);

    // Last, because it hides tools by name and so must see all of them. The
    // search tool it adds is disabled unless CLOCKIFY_MCP_DISCOVERY or
    // statelessToolGroups is active.
    registerDiscoveryTools(server, options.discoveryEnv ?? {}, options.statelessToolGroups);

    return server;
}
