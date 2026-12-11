import { randomBytes, randomUUID } from "node:crypto";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createContext } from "../src/client.js";
import { buildServer } from "../src/server.js";

// Clockify adds to a submitted period only when the body names the type of the request (400 "type is null but
// nullable is false" without it, for every role). The exact tools take the body as the operation describes it.

const workspaceId = randomBytes(12).toString("hex");
const userId = randomBytes(12).toString("hex");
const period = { period: "WEEKLY", periodStart: "2026-06-01T00:00:00Z" };
const closing: Array<() => Promise<void>> = [];

afterEach(async () => {
    for (const close of closing.splice(0)) await close();
});

async function session() {
    const sent: Array<{ url: string; body: unknown }> = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        const text = await request.text();
        sent.push({ url: request.url, body: text === "" ? undefined : JSON.parse(text) });
        return Response.json({ id: "ar-1" });
    });
    const ctx = createContext({ apiKey: randomUUID(), workspaceId, fetch });
    const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full,group:api" } });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    const client = new Client({ name: "resubmit-exact-test", version: "1" });
    await client.connect(left);
    closing.push(async () => {
        await client.close();
        await server.close();
    });
    const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        const block = result.content[0];
        const text = block?.type === "text" ? block.text : "";
        return { isError: result.isError === true, text, envelope: (result.structuredContent ?? {}) as Record<string, unknown> };
    };
    const listed = async (name: string) => (await client.listTools()).tools.find((tool) => tool.name === name);
    return { call, listed, sent };
}

describe.each([
    ["clockify_api_approvals_resubmit", {}, "/approval-requests/resubmit-entries-for-approval"],
    ["clockify_api_approvals_resubmit_for_user", { path: { userId } }, `/approval-requests/users/${userId}/resubmit-entries-for-approval`],
] as const)("%s", (tool, path, route) => {
    it("lists the type of the request as a required body field", async () => {
        const { listed } = await session();
        const body = (await listed(tool))?.inputSchema.properties?.body as { required?: string[]; properties?: Record<string, { enum?: string[] }> };
        expect(body.required).toContain("type");
        expect(body.properties?.type?.enum).toEqual(["TIMESHEET", "EXPENSE"]);
    });

    it("refuses a body without the type before anything is sent", async () => {
        const { call, sent } = await session();
        const refused = await call(tool, { ...path, body: period, dry_run: true });
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(/type/);
        expect(sent).toEqual([]);
    });

    it("sends the type of the request in the body", async () => {
        const { call, sent } = await session();
        const args = { ...path, body: { ...period, type: "EXPENSE" } };
        const preview = await call(tool, { ...args, dry_run: true });
        const token = (preview.envelope.data as { confirm_token?: string } | undefined)?.confirm_token;
        expect(typeof token).toBe("string");
        const done = await call(tool, { ...args, confirm_token: token });
        expect(done.isError).toBe(false);
        expect(sent).toEqual([{ url: `https://api.clockify.me/api/v1/workspaces/${workspaceId}${route}`, body: { ...period, type: "EXPENSE" } }]);
    });
});
