/**
 * Constructs the McpServer with every tool registered. Exported so
 * tests can wire a server against an injected Context, and so the
 * stdio entrypoint stays a thin shell.
 */
import { McpServer, type McpServerOptions } from "@modelcontextprotocol/server";

import type { Context } from "./client.js";
import { exactOperations } from "./exact/catalog.js";
import { registerExactOperation } from "./exact/dispatch.js";
import { PACKAGE_VERSION } from "./generated/version.js";
import { initialListedSchemaCache, shareListedSchemas } from "./listed-schema.js";
import { registerClockifyPrompts } from "./prompts.js";
import { registerClockifyResources } from "./resources.js";
import { configureToolAuthorization } from "./tool-authorization.js";
import { configureToolObserver, type ToolObserver } from "./tool-observability.js";
import { registeredToolsFor } from "./tool-registry.js";
import { registerAgentDocsTools } from "./tools/agent-docs.js";
import { registerApprovalsTools } from "./tools/approvals.js";
import { registerAuditTools } from "./tools/audit.js";
import { registerClientsTools } from "./tools/clients.js";
import { registerCustomFieldsTools } from "./tools/customFields.js";
import { registerDiscoveryTools, selectToolSurface, type ToolCategorySelection } from "./tools/discovery.js";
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

const SERVER_INSTRUCTIONS =
    "Call clockify_status for the pinned workspace and timer. Prefer workflows. " +
    "Otherwise use clockify_tools_search with the task and call its entryPoint. Executors take {tool,arguments}. " +
    "For preview_token writes, inspect dry_run:true then repeat the same target and arguments with confirm_token. " +
    "Reuse receipt IDs, next actions and recovery hints.";

const CACHE_HINTS = {
    "server/discover": { ttlMs: 300_000, cacheScope: "public" },
    "tools/list": { ttlMs: 300_000, cacheScope: "private" },
    "prompts/list": { ttlMs: 300_000, cacheScope: "public" },
    "resources/list": { ttlMs: 300_000, cacheScope: "public" },
    "resources/templates/list": { ttlMs: 300_000, cacheScope: "public" },
    "resources/read": { ttlMs: 0, cacheScope: "private" },
} as const satisfies NonNullable<McpServerOptions["cacheHints"]>;

const TOOL_LISTINGS = initialListedSchemaCache();

export interface BuildServerOptions {
    requestSelectedToolList?: boolean;
    discoveryEnv?: NodeJS.ProcessEnv;
    /** Request-owned, sanitized tool outcome observer. Omit for local stdio. */
    toolObserver?: ToolObserver;
    statelessToolGroups?: ToolCategorySelection;
    advertiseListChanged?: boolean;
}

export function buildServer(ctx: Context, options: BuildServerOptions = {}): McpServer {
    const server = new McpServer(
        {
            name: "@apet97/clockify-mcp-115",
            version: PACKAGE_VERSION,
        },
        {
            instructions: SERVER_INSTRUCTIONS,
            capabilities: listCapabilities(options.advertiseListChanged ?? false),
            cacheHints: options.requestSelectedToolList
                ? { ...CACHE_HINTS, "tools/list": { ttlMs: 0, cacheScope: "private" } }
                : CACHE_HINTS,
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

    const selection = options.statelessToolGroups ?? selectToolSurface(options.discoveryEnv ?? {});
    let exactServer = selection !== "all" && selection.has("api") ? server : undefined;
    registerDiscoveryTools(server, selection, (name) => {
        if (!name.startsWith("clockify_api_")) return undefined;
        const operation = exactOperations().get(name);
        if (!operation) return undefined;
        if (!exactServer) {
            exactServer = new McpServer({ name: "exact-operations", version: PACKAGE_VERSION });
            configureToolAuthorization(exactServer, ctx.authorizeTool);
            configureToolObserver(exactServer, options.toolObserver);
        }
        if (!registeredToolsFor(exactServer).has(name)) registerExactOperation(exactServer, ctx, operation);
        return registeredToolsFor(exactServer).get(name);
    });

    return server;
}

function listCapabilities(listChanged: boolean): NonNullable<McpServerOptions["capabilities"]> {
    if (listChanged) return { tools: {}, resources: {}, prompts: {} };
    return {
        tools: { listChanged: false },
        resources: { listChanged: false },
        prompts: { listChanged: false },
    };
}
