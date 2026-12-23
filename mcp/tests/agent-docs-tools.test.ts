import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { describe, expect, it } from "vitest";

import { AGENT_DOC_CHUNKS } from "../src/agent-docs/catalog.js";

import { connectEach } from "./harness.js";

const connectTo = connectEach();

function connect(): Promise<Client> {
    return connectTo({ workspaceId: "ws-1", client: {} as never });
}

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

describe("agent discovery tools", () => {
    it("lists the three read-only discovery tools", async () => {
        const client = await connect();
        const names = (await client.listTools()).tools.map((tool) => tool.name);
        expect(names).toEqual(
            expect.arrayContaining([
                "clockify_docs_search",
                "clockify_operation_guide",
                "clockify_sdk_snippet",
            ]),
        );
    });

    it("clockify_docs_search returns ranked guidance without a change set", async () => {
        const client = await connect();
        const res = await client.callTool({
            name: "clockify_docs_search",
            arguments: { query: "pagination tags" },
        });
        expect(res.isError).toBeFalsy();
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect(json.changed).toBeUndefined();
        const data = json.data as { results: unknown[] };
        expect(data.results.length).toBeGreaterThan(0);
    });

    it("clockify_operation_guide maps a webhook task to the webhook tool", async () => {
        const client = await connect();
        const res = await client.callTool({
            name: "clockify_operation_guide",
            arguments: { task: "setup webhook safely" },
        });
        expect(res.isError).toBeFalsy();
        const json = envelope(res);
        expect((json.data as { recommended_tools: string[] }).recommended_tools).toContain("clockify_setup_webhook");
    });

    it.each([
        [{ task: "create an invoice" }, "clockify_invoices_create"],
        [{ task: "delete a tag" }, "clockify_tags_delete"],
        [{ task: "invite a user" }, "clockify_users_invite"],
        [{ task: "request vacation" }, "clockify_request_time_off"],
        [{ operation: "invoices.create" }, "clockify_invoices_create"],
        [{ operation: "createExpense" }, "clockify_expenses_create"],
        [{ tool: "clockify_expenses_create" }, "clockify_expenses_create"],
        [{ task: "remove an old label", tool: "clockify_tags_delete" }, "clockify_tags_delete"],
    ])("clockify_operation_guide recommends the tool for %j", async (args, tool) => {
        const client = await connect();
        const json = envelope(await client.callTool({ name: "clockify_operation_guide", arguments: args }));
        expect((json.data as { recommended_tools: string[] }).recommended_tools).toContain(tool);
        expect(json.next).toMatchObject([{ tool: "clockify_tools_search" }]);
    });

    it("clockify_operation_guide says that no tool fits", async () => {
        const client = await connect();
        const json = envelope(await client.callTool({ name: "clockify_operation_guide", arguments: { task: "zzzz qqqq" } }));
        expect(json).toMatchObject({ data: { recommended_tools: [], matches: [] }, next: [{ tool: "clockify_tools_search", reason: expect.stringMatching(/No tool fits/) }] });
    });

    it("clockify_operation_guide errors when no selector is given", async () => {
        const client = await connect();
        const res = await client.callTool({ name: "clockify_operation_guide", arguments: {} });
        expect(res.isError).toBe(true);
        expect(envelope(res).ok).toBe(false);
    });

    it("clockify_sdk_snippet returns a CLI snippet for raw-api", async () => {
        const client = await connect();
        const res = await client.callTool({
            name: "clockify_sdk_snippet",
            arguments: { topic: "raw-api", surface: "cli" },
        });
        expect(res.isError).toBeFalsy();
        const snippet = (envelope(res).data as { snippet: string }).snippet;
        expect(snippet).toContain("clockify115 api");
    });

    it("exposes the agent-mode guide resource", async () => {
        const client = await connect();
        const uris = (await client.listResources()).resources.map((resource) => resource.uri);
        expect(uris).toContain("clockify://guide/agent-mode");
    });

    it("catalog references only registered tools", async () => {
        const client = await connect();
        const registered = new Set((await client.listTools()).tools.map((tool) => tool.name));
        for (const chunk of AGENT_DOC_CHUNKS) {
            for (const tool of chunk.tools) {
                expect(registered.has(tool), `catalog references unknown tool: ${tool}`).toBe(true);
            }
        }
    });

    it("clockify_sdk_snippet pagination/sdk names a real method and request-object iterAll", async () => {
        const client = await connect();
        const res = await client.callTool({
            name: "clockify_sdk_snippet",
            arguments: { topic: "pagination", surface: "sdk" },
        });
        expect(res.isError).toBeFalsy();
        const snippet = (envelope(res).data as { snippet: string }).snippet;
        expect(snippet).toContain("clockify.tags.list");
        expect(snippet).toContain("iterAll(listTags, { workspaceId }");
        expect(snippet).not.toContain("getTags");
    });

    it("clockify_sdk_snippet webhook/sdk uses the single-object constructEvent signature", async () => {
        const client = await connect();
        const res = await client.callTool({
            name: "clockify_sdk_snippet",
            arguments: { topic: "webhook", surface: "sdk" },
        });
        expect(res.isError).toBeFalsy();
        const snippet = (envelope(res).data as { snippet: string }).snippet;
        expect(snippet).toContain("constructEvent({");
        expect(snippet).toContain("expectedToken");
        expect(snippet).not.toContain("signatureTokenHeader");
    });
});
