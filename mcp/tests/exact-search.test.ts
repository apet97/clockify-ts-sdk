import { afterAll, describe, expect, it } from "vitest";

import { loadContext } from "../src/client.js";
import { exactOperations, type ExactName } from "../src/exact/catalog.js";
import { buildServer, registeredToolsFor } from "../src/server.js";
import { rankTools } from "../src/tools/discovery.js";

import { connectServer } from "./harness.js";

const server = buildServer(loadContext({}));
afterAll(() => server.close());
const catalog = new Map([...registeredToolsFor(server)].filter(([name]) =>
    !["clockify_tools_search", "clockify_tools_read", "clockify_tools_write"].includes(name)));
const operations = [...exactOperations().values()];

describe("every exact operation is discoverable", () => {
    it("indexes all 175 operations", () => {
        expect(operations).toHaveLength(175);
    });

    it.each(operations)("$operationId by operationId, route and raw intent", (op) => {
        expect(rankTools(catalog, op.operationId)[0]).toBe(op.name);
        expect(rankTools(catalog, `${op.method} ${op.path}`)[0]).toBe(op.name);
        // Clockify's documentation writes /v1 and other parameter names, and a receipt shows /api/v1 and the IDs.
        const [documented, shown] = ["{id}", "64a687e29ae1f428e7ebe303"].map((value) => op.path.replace(/\{\w+\}/g, value));
        expect(rankTools(catalog, `${op.method} /v1${documented}`)[0]).toBe(op.name);
        expect(rankTools(catalog, `${op.method} https://api.clockify.me/api/v1${shown}?page=1`)[0]).toBe(op.name);
        if (op.summary) expect(rankTools(catalog, `raw API ${op.summary}`).slice(0, 3)).toContain(op.name);
    });

    it.each(operations.filter((op) => op.summary))("$operationId summary keeps the curated twin first", (op) => {
        const ranked = rankTools(catalog, op.summary!);
        const exact = ranked.indexOf(op.name);
        if (op.curatedTool) {
            if (exact >= 0) expect(ranked.indexOf(op.curatedTool)).toBeGreaterThanOrEqual(0);
            if (exact >= 0) expect(ranked.indexOf(op.curatedTool)).toBeLessThan(exact);
        } else {
            expect(ranked.slice(0, 3)).toContain(op.name);
        }
    });
});

describe("search results link both tiers", () => {
    async function search(query: string) {
        const { client, close } = await connectServer(loadContext({}));
        try {
            return (await client.callTool({ name: "clockify_tools_search", arguments: { query } })).structuredContent;
        } finally {
            await close();
        }
    }

    it.each(["getWorkspaceProjects", "GET /workspaces/{workspaceId}/projects", "raw API list projects"])(
        "%s returns the exact operation with its route and curated twin",
        async (query) => {
            expect(await search(query)).toMatchObject({
                data: {
                    matches: [
                        expect.objectContaining({
                            tool: "clockify_api_projects_list",
                            curatedTool: "clockify_projects_list",
                            operationId: "getWorkspaceProjects",
                            method: "GET",
                            path: "/workspaces/{workspaceId}/projects",
                            entryPoint: "clockify_tools_read",
                        }),
                        ...Array(2).fill(expect.anything()),
                    ],
                },
            });
        },
    );

    it("names the exact twin on a curated result", async () => {
        expect(await search("projects")).toHaveProperty("data.matches.0.exactOperation", "clockify_api_projects_list");
    });

    it("recognizes a named operation within a question and keeps the reverse link", async () => {
        const result = await search("please describe getUpdatedEntityInfo");
        expect(result).toHaveProperty("data.matches.0.operationId", "getUpdatedEntityInfo");
        expect(result).toHaveProperty(
            "data.matches.1.exactOperation",
            "clockify_api_entity_changes_experimental_list_updated",
        );
        expect(await search("raw API rotate webhook token")).toHaveProperty(
            "data.matches.0.operationId",
            "patchWorkspacesWorkspaceIdWebhooksWebhookIdToken",
        );
    });

    it("finds a documented wire field", async () => {
        expect(await search("sortByNewest")).toHaveProperty("data.matches.0.operationId", "getWebhookLogs");
    });

    it("keeps every exact result within the search schema budget", async () => {
        const { client, close } = await connectServer(loadContext({}));
        try {
            for (const op of operations) {
                const result = await client.callTool({
                    name: "clockify_tools_search",
                    arguments: { query: `raw API ${op.summary ?? op.operationId}`, limit: 8 },
                });
                const { matches } = (result.structuredContent as { data: { matches: Array<{ inputSchema?: object }> } }).data;
                const bytes = matches.reduce((sum, { inputSchema }) =>
                    sum + (inputSchema ? Buffer.byteLength(JSON.stringify(inputSchema)) : 0), 0);
                expect(bytes, op.operationId).toBeLessThanOrEqual(10_000);
            }
        } finally {
            await close();
        }
    });
});

describe("exact operations without a curated twin", () => {
    it.each([
        ["invoice settings", "clockify_api_invoice_settings_get"],
        ["rotate webhook token", "clockify_api_webhooks_update_token"],
        ["webhook logs with sortByNewest", "clockify_api_webhooks_search_logs"],
        ["webhook logs marked SUCCEEDED", "clockify_api_webhooks_search_logs"],
    ])("%s selects %s", (query, name) => {
        expect(rankTools(catalog, query)[0]).toBe(name);
    });

    it("keeps the requested curated write when several schemas share a wire field", () => {
        expect(rankTools(catalog, "change a webhook URL")[0]).toBe("clockify_webhooks_update");
    });

    it("surfaces an operation whose curated twin is a workflow the ranking missed", () => {
        const ranked = rankTools(catalog, "list workspaces");
        expect(ranked.slice(0, 3)).toContain("clockify_api_workspaces_list");
        expect(ranked.indexOf("clockify_doctor")).toBeLessThan(ranked.indexOf("clockify_api_workspaces_list"));
    });

    it("does not surface an exact twin whose curated tool is within the search limit", () => {
        expect(rankTools(catalog, "invoices").slice(0, 3)).toEqual([
            "clockify_invoices_list",
            "clockify_invoices_items_list",
            "clockify_invoices_payments_list",
        ]);
    });

    it("does not let an enum spelled as an English word outrank the curated collection", () => {
        expect(rankTools(catalog, "holidays")[0]).toBe("clockify_holidays_list");
    });
});

describe("the listing of an exact operation", () => {
    type Schema = { description?: string; properties?: Record<string, Schema>; items?: Schema };
    const fields = (tool: ExactName) => (exactOperations().get(tool)!.listed as Schema).properties!.body!.properties!;

    it("explains the fields of a filter once, and keeps what each filter says itself", () => {
        const { clients, currency, attendanceFilter } = fields("clockify_api_reports_attendance");
        expect(attendanceFilter!.properties!.breakFilters!.items!.properties!.value!.description).toContain("24-hour notation");
        expect(attendanceFilter!.properties!.workFilters!).toMatchObject({ description: expect.stringContaining("hours multiplied by 100") as string });
        expect(attendanceFilter!.properties!.workFilters!.items!.properties!.value!).toEqual({ type: "string" });
        expect(clients!.properties!.ids!.description).toBeDefined();
        expect(currency!.properties!.ids!.description).toBeUndefined();
        expect(currency!.description).toBeDefined();
    });

    it("leaves out words only", () => {
        const shape = (node: unknown): unknown => {
            if (Array.isArray(node)) return node.map(shape);
            if (typeof node !== "object" || node === null) return node;
            return Object.fromEntries(Object.entries(node).filter(([key, value]) => key !== "description" || typeof value !== "string").map(([key, value]) => [key, shape(value)]));
        };
        for (const { method, name, schema, listed } of exactOperations().values()) if (method !== "POST") expect(shape(listed), name).toEqual(shape(schema));
    });
});
