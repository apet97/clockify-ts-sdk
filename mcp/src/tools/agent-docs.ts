import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { MAX_SEARCH_QUERY_LENGTH, searchAgentDocs } from "../agent-docs/search.js";
import { zNumberLike } from "../arg-shapes.js";
import { isOfferedText, offeredTools } from "../read-only.js";
import { defineTool, errorResult, successResult } from "../result.js";
import { registeredToolsFor } from "../tool-registry.js";

import { rankTools, SEARCH_TOOL_NAME } from "./discovery.js";

const MAX_DOC_RESULTS = 10;
const SUGGESTED_DOC_RESULTS = 3;
const RECOMMENDED_TOOLS = 3;
/** The exact operations come from their own catalogue, and the guide recommends a tool for the task, not the way to call one. */
const NOT_RECOMMENDED = /^clockify_(?:api_|tools_|operation_guide$|docs_search$|sdk_snippet$)/;
const SNIPPETS = {
    status: {
        sdk: "const clockify = createClockifyClient(); const health = await clockify.health();",
        cli: "clockify115 status --output json",
        mcp: "Call clockify_status with no arguments.",
    },
    pagination: {
        sdk: "const listTags = clockify.tags.list.bind(clockify.tags); for await (const tag of iterAll(listTags, { workspaceId }, { pageSize: 50 })) { console.log(tag.id); }",
        cli: "clockify115 api GET /workspaces/{workspaceId}/tags --all --page-size 50 --output ndjson",
        mcp: "Call clockify_tags_list with page and pageSize, then continue while more pages are needed.",
    },
    "safe-write": {
        sdk: "const receipt = await toOperationReceipt(clockify.tags.create({ workspaceId, name }), { action: 'tag.create' });",
        cli: "clockify115 api POST /workspaces/{workspaceId}/tags --body '{\"name\":\"sandbox\"}' --include-headers --output json",
        mcp: "Call the delete/admin tool with dry_run: true, inspect confirm_token, then call again with confirm_token.",
    },
    "raw-api": {
        sdk: "const response = await clockify.fetch('/workspaces/' + workspaceId + '/tags', { method: 'GET' });",
        cli: "clockify115 api GET /workspaces/{workspaceId}/tags --query page=1 --query page-size=20 --output json",
        mcp: "Use clockify_operation_guide before choosing a domain tool for long-tail operations.",
    },
    webhook: {
        sdk: "const event = constructEvent({ headers, payload: rawBody, expectedToken });",
        cli: "clockify115 webhooks list --output json",
        mcp: "Call clockify_setup_webhook with dry_run: true and inspect URL safety warnings.",
    },
} as const;

type SnippetTopic = keyof typeof SNIPPETS;
type SnippetSurface = keyof (typeof SNIPPETS)[SnippetTopic];

export function registerAgentDocsTools(server: McpServer): void {
    let tools: ReturnType<typeof registeredToolsFor> | undefined;
    const recommended = (query: string): string[] => {
        tools ??= new Map([...registeredToolsFor(server)].filter(([name]) => !NOT_RECOMMENDED.test(name)));
        return offeredTools(rankTools(tools, query)).slice(0, RECOMMENDED_TOOLS);
    };

    defineTool(
        server,
        "clockify_docs_search",
        {
            title: "Search Clockify agent docs",
            description:
                "Search compact Clockify SDK, CLI, and MCP guidance for agents. Read-only; returns ranked guidance chunks.",
            inputSchema: {
                query: z.string().min(1).max(MAX_SEARCH_QUERY_LENGTH),
                max_results: zNumberLike(z.number().int().min(1).max(MAX_DOC_RESULTS)).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const results = searchAgentDocs(args.query, args.max_results).map((result) => ({
                id: result.chunk.id,
                title: result.chunk.title,
                surface: result.chunk.surface,
                score: result.score,
                excerpt: result.excerpt,
                tools: offeredTools(result.chunk.tools),
                sdk_imports: result.chunk.sdkImports,
                cli_examples: result.chunk.cliExamples,
                next: result.chunk.next,
            }));
            return successResult("clockify_docs_search", { results }, undefined, {
                entity: "agent-docs",
                next:
                    results.length > 0
                        ? [{ tool: "clockify_operation_guide", reason: "Get a task-specific SDK/CLI/MCP path." }]
                        : [
                              {
                                  tool: "clockify_docs_search",
                                  reason: "Retry with terms like status, pagination, webhook, dry_run, or raw api.",
                              },
                          ],
            });
        },
    );

    defineTool(
        server,
        "clockify_operation_guide",
        {
            title: "Clockify operation guide",
            description:
                "Map a user task, operation, or tool name to the recommended MCP tools, with general notes for the SDK, CLI, and MCP. Read-only.",
            inputSchema: {
                task: z.string().min(1).max(MAX_SEARCH_QUERY_LENGTH).optional(),
                operation: z.string().min(1).max(MAX_SEARCH_QUERY_LENGTH).optional(),
                tool: z.string().min(1).max(MAX_SEARCH_QUERY_LENGTH).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const query = [args.task, args.operation, args.tool].filter(Boolean).join(" ");
            if (!query) {
                return errorResult(
                    "clockify_operation_guide",
                    new Error("Provide task, operation, or tool."),
                    "Pass at least one of task, operation, or tool.",
                );
            }
            const matches = searchAgentDocs(query, SUGGESTED_DOC_RESULTS).map((result) => ({
                id: result.chunk.id,
                title: result.chunk.title,
                surface: result.chunk.surface,
                example_tools: offeredTools(result.chunk.tools),
                sdk_imports: result.chunk.sdkImports,
                cli_examples: result.chunk.cliExamples,
                next: result.chunk.next,
            }));
            const search = args.tool ?? args.operation ?? args.task ?? query;
            const recommended_tools = recommended(search);
            return successResult("clockify_operation_guide", { query, recommended_tools, matches }, undefined, {
                entity: "agent-docs",
                next: [recommended_tools.length > 0
                    ? { tool: SEARCH_TOOL_NAME, args: { query: recommended_tools[0] }, reason: "Get the input schema of the tool before you call it." }
                    : { tool: SEARCH_TOOL_NAME, reason: "No tool fits these words. Search with other words for the task." }],
            });
        },
    );

    defineTool(
        server,
        "clockify_sdk_snippet",
        {
            title: "Clockify SDK/CLI/MCP snippet",
            description:
                "Return a compact SDK, CLI, or MCP usage snippet for a common Clockify task. Read-only.",
            inputSchema: {
                topic: z.enum(["status", "pagination", "safe-write", "raw-api", "webhook"]),
                surface: z.enum(["sdk", "cli", "mcp"]).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const surface: SnippetSurface = args.surface ?? "sdk";
            const listed = SNIPPETS[args.topic][surface];
            const snippet = !isOfferedText(listed)
                ? "This server is read-only and has no tool for it. Use the sdk or the cli surface."
                : surface === "mcp" && args.topic === "pagination" && !registeredToolsFor(server).get("clockify_tags_list")?.enabled
                ? 'Call clockify_tools_read with {"tool":"clockify_tags_list","arguments":{"page":1,"pageSize":50}}. Increment page while more pages are needed.'
                : listed;
            return successResult(
                "clockify_sdk_snippet",
                { topic: args.topic, surface, snippet },
                undefined,
                { entity: "agent-docs" },
            );
        },
    );
}
