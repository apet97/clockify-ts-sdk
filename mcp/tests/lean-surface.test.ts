import { readFile } from "node:fs/promises";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";

import { createContext, loadContext, type Context } from "../src/client.js";
import { successResult } from "../src/result.js";
import { buildServer, registeredToolsFor } from "../src/server.js";
import type { ToolOutcome } from "../src/tool-observability.js";
import { CONFIRMATION_META_KEY, RISK_META_KEY } from "../src/tool-risk.js";
import { rankTools, toolTaxonomyFor } from "../src/tools/discovery.js";

import { withListedNext } from "./harness.js";

async function session(mode?: string, context: Context = loadContext({})) {
    const authorize = vi.fn();
    const outcomes: ToolOutcome[] = [];
    context.authorizeTool = authorize;
    const server = buildServer(context, {
        discoveryEnv: mode ? { CLOCKIFY_MCP_TOOLS: mode } : {},
        toolObserver: (event) => {
            outcomes.push(event);
        },
    });
    const client = new Client({ name: "lean-contract", version: "1" });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    await client.connect(left);
    return {
        client,
        server,
        authorize,
        outcomes,
        close: async () => {
            await client.close();
            await server.close();
        },
    };
}

describe("static discovery and delegation", () => {
    it.each(["lean", "full", "lean,reports", "lean,group:reports"])("exposes the four host entry points on %s", async (mode) => {
        const { client, close } = await session(mode);
        try {
            const { tools } = await client.listTools();
            const instructions = client.getInstructions();
            expect(instructions).toBeTruthy();
            expect(instructions!.length).toBeLessThanOrEqual(4096);
            for (const tool of tools) {
                expect(tool.title?.trim(), tool.name).toBeTruthy();
                expect(tool.name.length).toBeLessThanOrEqual(63);
                expect(tool.description!.length, tool.name).toBeLessThanOrEqual(4096);
            }
            expect(tools.filter((tool) => tool._meta?.["anthropic/alwaysLoad"] === true)
                .map((tool) => tool.name).sort()).toEqual([
                "clockify_status", "clockify_tools_read", "clockify_tools_search", "clockify_tools_write",
            ]);
        } finally {
            await close();
        }
    });

    it.each(["project", "client", "tag"])("finds the update that archives a %s", async (entity) => {
        const { client, close } = await session();
        try {
            const reply = await client.callTool({
                name: "clockify_tools_search",
                arguments: { query: "archive a " + entity },
            });
            expect(reply.structuredContent).toHaveProperty("data.matches");
            const { data } = reply.structuredContent as { data: { matches: Array<{ tool: string }> } };
            expect(data.matches).toHaveLength(3);
            expect(data.matches[0]?.tool).toBe("clockify_" + entity + "s_update");
        } finally {
            await close();
        }
    });

    it("indexes archive support from update inputs even without descriptive prose", async () => {
        const server = buildServer(loadContext({}));
        try {
            const registry = registeredToolsFor(server);
            const targets = new Map(["clockify_custom_fields_update", "clockify_tags_update"].map(
                (name) => [name, { ...registry.get(name)!, title: "Update", description: "" }],
            ));
            expect(rankTools(targets, "archive")[0]).toBe("clockify_tags_update");
        } finally {
            await server.close();
        }
    });
    it.each(["lean", "full", "lean,group:reports"])("lists inline input schemas on %s", async (mode) => {
        const { client, close } = await session(mode);
        try {
            for (const tool of (await client.listTools()).tools) {
                expect(JSON.stringify(tool.inputSchema), tool.name).not.toMatch(/"(?:\$ref|\$defs|definitions)":/);
            }
            for (const suffix of ["attendance", "detailed", "expense", "summary", "weekly"]) {
                const query = "clockify_reports_" + suffix;
                const result = await client.callTool({ name: "clockify_tools_search", arguments: { query } });
                expect(result.structuredContent).toHaveProperty("data.matches.0.inputSchema.properties");
                expect(JSON.stringify(result.structuredContent)).not.toMatch(/"(?:\$ref|\$defs|definitions)":/);
            }
        } finally { await close(); }
    });
    it("lists only two tools that can delete, the two that the guide for hosts tells people to block", async () => {
        const { client, close } = await session();
        try {
            const deleting = (await client.listTools()).tools
                .filter((tool) => tool._meta?.[RISK_META_KEY] === "destructive" || tool._meta?.[RISK_META_KEY] === "privileged" || tool.annotations?.destructiveHint)
                .map((tool) => tool.name);
            expect(deleting.sort()).toEqual(["clockify_demo_cleanup", "clockify_tools_write"]);
            const guide = await readFile(new URL("../../docs/mcp-host-compatibility.md", import.meta.url), "utf8");
            const [, deny] = /"deny": (\[.*?\])/.exec(guide)!;
            expect((JSON.parse(deny!) as string[]).sort()).toEqual(deleting.map((name) => `mcp__clockify__${name}`));
        } finally {
            await close();
        }
    });
    it("lists a static lean surface and keeps the read executor safe to auto-approve", async () => {
        const lean = await session();
        try {
            const { tools } = await lean.client.listTools();
            expect(tools.some((t) => t.name === "clockify_projects_list")).toBe(false);
            expect(tools.find((t) => t.name === "clockify_tools_read")?.annotations?.readOnlyHint).toBe(
                true,
            );
            expect(tools.find((t) => t.name === "clockify_tools_write")?.annotations).toMatchObject({
                readOnlyHint: false,
                destructiveHint: true,
                openWorldHint: true,
                idempotentHint: false,
            });
            const refused = await lean.client.callTool({
                name: "clockify_tools_read",
                arguments: { tool: "clockify_tags_delete", arguments: {} },
            });
            expect(refused.structuredContent).toMatchObject({
                error: { code: "invalid_request" },
                recovery: { tool: "clockify_tools_write" },
            });
            const unknown = await lean.client.callTool({
                name: "clockify_tools_read",
                arguments: { tool: "clockify_no_such_tool", arguments: {} },
            });
            expect(unknown.isError).toBe(true);
            expect(unknown.structuredContent).toMatchObject({
                error: { code: "invalid_request" },
                recovery: { tool: "clockify_tools_search" },
            });
            expect(lean.authorize).not.toHaveBeenCalled();
        } finally {
            await lean.close();
        }
    });
    it("gives identical schemas, metadata and strict validation errors for every domain registration", async () => {
        const full = await session("full");
        const lean = await session();
        try {
            const listed = (await full.client.listTools()).tools;
            for (const [name] of registeredToolsFor(full.server)) {
                if (!toolTaxonomyFor(name)) continue;
                const target = listed.find((t) => t.name === name)!;
                const search = await lean.client.callTool({
                    name: "clockify_tools_search",
                    arguments: { query: name, limit: 1 },
                });
                const { data } = search.structuredContent as {
                    data: { matches: Array<Record<string, unknown>> };
                };
                const entryPoint = target.annotations?.readOnlyHint
                    ? "clockify_tools_read"
                    : "clockify_tools_write";
                expect(data.matches[0], name).toMatchObject({
                    tool: name,
                    entryPoint,
                    inputSchema: target.inputSchema,
                    risk: target._meta?.[RISK_META_KEY],
                    confirmation: target._meta?.[CONFIRMATION_META_KEY],
                });
                const invalid = { unexpectedInput: true };
                const direct = await full.client.callTool({ name, arguments: invalid });
                expect(direct.isError, name).toBe(true);
                expect(direct.structuredContent, name).toMatchObject({ ok: false, action: name,
                    error: {code: "invalid_request", message: expect.stringContaining("unexpectedInput")},
                    recovery: {tool: "clockify_tools_search"},
                });
                expect(
                    await lean.client.callTool({
                        name: entryPoint,
                        arguments: { tool: name, arguments: invalid },
                    }),
                    name,
                ).toEqual(direct);
            }
        } finally {
            await full.close();
            await lean.close();
        }
    });
    it("matches successful direct results across every resource group, including report UI metadata", async () => {
        const workspaceId = crypto.randomUUID();
        let upstream: unknown;
        const dispatch = vi.fn(async () =>
            Response.json(upstream, { headers: { "Last-Page": "true" } }),
        );
        const make = () =>
            createContext({
                workspaceId,
                apiKey: crypto.randomUUID(),
                environment: "http://127.0.0.1:1",
                fetch: dispatch,
            });
        const full = await session("full", make());
        const lean = await session("lean", make());
        const start = "2026-06-01T09:00:00Z",
            end = "2026-06-01T10:00:00Z";
        const cases: Array<[string, Record<string, unknown>, unknown]> = [
            ["projects_list", {}, []],
            ["clients_list", {}, []],
            ["tasks_list", { projectId: "0000000000000000000000b1" }, []],
            ["tags_list", {}, []],
            ["entries_get", { timeEntryId: "entry" }, { id: "entry" }],
            ["timer_start", { description: "design" }, { id: "entry" }],
            ["invoices_get", { invoiceId: "invoice" }, { id: "invoice" }],
            ["expenses_get", { expenseId: "expense" }, { id: "expense" }],
            ["webhooks_list", {}, []],
            ["custom_fields_list", {}, []],
            ["time_off_policies_list", {}, []],
            ["scheduling_assignments_list", { start, end }, []],
            [
                "reports_summary",
                { dateRangeStart: start, dateRangeEnd: end, summaryFilter: { groups: ["CLIENT"] } },
                { totals: [], groupOne: [] },
            ],
            ["shared_reports_list", {}, []],
            ["users_list", {}, []],
            ["groups_list", {}, []],
            ["holidays_list", {}, []],
            ["approvals_list", {}, []],
            ["audit_log_search", { start, end, actions: ["CREATE_PROJECT"] }, []],
            ["entity_changes_list", { changeType: "created", types: ["TAGS"] }, []],
            ["workspace_settings", {}, { settings: {} }],
        ];
        try {
            const groups = new Set(cases.map(([short]) => toolTaxonomyFor("clockify_" + short)?.group));
            expect(groups).toEqual(
                new Set(
                    [...registeredToolsFor(full.server).keys()].flatMap(
                        (name) => toolTaxonomyFor(name)?.group ?? [],
                    ),
                ),
            );
            const listed = new Set((await lean.client.listTools()).tools.map(tool => tool.name));
            for (const [short, args, body] of cases) {
                const name = "clockify_" + short;
                upstream = body;
                const direct = await full.client.callTool({ name, arguments: args });
                expect(
                    direct.structuredContent,
                    name + " " + JSON.stringify(direct.content),
                ).toMatchObject({ ok: true, action: name });
                const entry = short === "timer_start" ? "clockify_tools_write" : "clockify_tools_read";
                expect(
                    await lean.client.callTool({
                        name: entry,
                        arguments: { tool: name, arguments: args },
                    }),
                    name,
                ).toEqual(withListedNext(direct, listed));
            }
        } finally {
            await full.close();
            await lean.close();
        }
    });
    it("bounds multi-match schemas and describes omitted matches by exact name", async () => {
        const lean = await session();
        try {
            const search = async (query: string) => {
                const result = await lean.client.callTool({
                    name: "clockify_tools_search",
                    arguments: { query, limit: 8 },
                });
                return (
                    result.structuredContent as {
                        data: {
                            matches: Array<{ tool: string; inputSchema?: object; describe?: string }>;
                        };
                    }
                ).data.matches;
            };
            const matches = await search("reports");
            const bytes = matches.reduce(
                (sum, match) =>
                    sum + (match.inputSchema ? Buffer.byteLength(JSON.stringify(match.inputSchema)) : 0),
                0,
            );
            expect(bytes).toBeLessThanOrEqual(12_000);
            expect((await search("run a summary report by project for last week")).map((match) => match.inputSchema !== undefined).indexOf(false)).toBe(1);
            const omitted = matches.filter((match) => !match.inputSchema);
            expect(omitted.length).toBeGreaterThan(0);
            // A match after the first one without a schema is less likely the tool, and its schema would cost as much.
            expect(matches.slice(matches.indexOf(omitted[0]!))).toEqual(omitted);
            for (const match of omitted) {
                expect(match.describe).toBe(match.tool);
                const [exact] = await search(match.tool);
                const handle = registeredToolsFor(lean.server).get(match.tool)!;
                expect(exact?.inputSchema).toEqual(
                    handle.inputSchema!["~standard"].jsonSchema.input({ target: "draft-2020-12" }),
                );
            }
        } finally {
            await lean.close();
        }
    });
    it("treats omitted arguments as an empty object just like a direct MCP call", async () => {
        const full = await session("full");
        const lean = await session();
        try {
            for (const name of ["clockify_tags_list", "clockify_projects_get"]) {
                const direct = await full.client.callTool({ name });
                const delegated = await lean.client.callTool({
                    name: "clockify_tools_read",
                    arguments: { tool: name },
                });
                expect(delegated, name).toEqual(direct);
            }
        } finally {
            await full.close();
            await lean.close();
        }
    });
    it("preserves every JSON argument key until the target validates it", async () => {
        const lean = await session();
        try {
            const args: unknown = JSON.parse('{"__proto__":"data","nested":{"key":true}}');
            const input = registeredToolsFor(lean.server).get("clockify_tools_read")!.inputSchema!;
            const parsed = await input["~standard"].validate({
                tool: "clockify_tags_list",
                arguments: args,
            });
            expect(parsed).toMatchObject({ value: { arguments: args } });
            if (parsed.issues) throw new Error("Executor rejected a JSON object");
            expect(Object.keys((parsed.value as { arguments: object }).arguments)).toEqual([
                "__proto__",
                "nested",
            ]);
        } finally {
            await lean.close();
        }
    });
    it("authorizes and observes only the target of a valid delegated call", async () => {
        const lean = await session();
        try {
            const res = await lean.client.callTool({
                name: "clockify_tools_read",
                arguments: { tool: "clockify_tags_list", arguments: {} },
            });
            expect(res.isError).toBe(true);
            expect(lean.authorize.mock.calls).toEqual([
                [{ toolName: "clockify_tags_list", risk: "read" }],
            ]);
            expect(lean.outcomes).toMatchObject([
                { tool: "clockify_tags_list", risk: "read", viaExecutor: true },
            ]);
        } finally {
            await lean.close();
        }
    });
    it("delivers target progress through both entry points", async () => {
        for (const delegated of [false, true]) {
            const instance = await session(delegated ? "lean" : "full");
            const name = "clockify_tags_list";
            try {
                const target = registeredToolsFor(instance.server).get(name)!;
                target.update({
                    callback: async (_args, extra) => {
                        const progressToken = extra.mcpReq._meta?.progressToken;
                        if (progressToken === undefined)
                            throw new Error("Missing request progress token");
                        await extra.mcpReq.notify({
                            method: "notifications/progress",
                            params: { progressToken, progress: 1, total: 2 },
                        });
                        return successResult(name, []);
                    },
                });
                const invalid = { unexpected: true };
                const rejected = await instance.client.callTool(delegated
                    ? { name: "clockify_tools_read", arguments: { tool: name, arguments: invalid } }
                    : { name, arguments: invalid });
                expect(rejected.structuredContent).toMatchObject({ ok: false, error: { code: "invalid_request" } });
                const progress = vi.fn();
                const result = await instance.client.callTool(
                    delegated
                        ? { name: "clockify_tools_read", arguments: { tool: name, arguments: {} } }
                        : { name, arguments: {} },
                    { onprogress: progress },
                );
                expect(result.structuredContent).toMatchObject({ ok: true, action: name });
                expect(progress).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ progress: 1, total: 2 }),
                );
            } finally {
                await instance.close();
            }
        }
    });
    it("rejects an unknown stdio selection", () => {
        expect(() =>
            buildServer(loadContext({}), { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "lean,misspelled" } }),
        ).toThrow(/CLOCKIFY_MCP_TOOLS/);
    });
    it("keeps the listed envelope compact", async () => {
        const full = await session("full");
        try {
            for (const tool of (await full.client.listTools()).tools) {
                expect(JSON.stringify(tool.outputSchema).length, tool.name).toBeLessThan(200);
            }
        } finally {
            await full.close();
        }
    });
});
