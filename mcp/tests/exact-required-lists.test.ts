import { randomUUID } from "node:crypto";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createContext } from "../src/client.js";
import { exactOperations } from "../src/exact/catalog.js";
import { buildServer } from "../src/server.js";

const workspaceId = "1".repeat(24), userId = "2".repeat(24), x = "3".repeat(24), y = "4".repeat(24);
const sent: string[][] = [];
const ctx = createContext({
    apiKey: randomUUID(), workspaceId,
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
        sent.push(new URL(new Request(input, init).url).searchParams.getAll("time-entry-ids"));
        return Response.json([]);
    },
});
const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full,group:api" } });
const client = new Client({ name: "required-lists", version: "1" });
const op = [...exactOperations().values()].find((candidate) => candidate.operationId === "deleteMany")!;
beforeAll(async () => {
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    await client.connect(left);
});
afterAll(async () => { await client.close(); await server.close(); });

const call = (ids: unknown, controls: Record<string, unknown>) =>
    client.callTool({ name: op.name, arguments: { path: { userId }, query: { "time-entry-ids": ids }, ...controls } });

it.each([["empty", []], ["blank", [""]], ["space", [" "]], ["mixed", [x, ""]]])(
    "refuses a %s required ID list before any preview, token or dispatch",
    async (_label, ids) => {
        const before = sent.length;
        const preview = await call(ids, { dry_run: true });
        expect(preview.isError).toBe(true);
        expect(JSON.stringify(preview.structuredContent ?? preview.content)).not.toContain("confirm_token\":\"");
        expect(sent.length).toBe(before);
    },
);

it("sends two valid IDs as two ordered keys after confirmation", async () => {
    for (const ids of [[x, y], [y, x]]) {
        const preview = await call(ids, { dry_run: true });
        const token = (preview.structuredContent as { data: { confirm_token: string } }).data.confirm_token;
        const result = await call(ids, { confirm_token: token });
        expect(result.isError).toBeFalsy();
        expect(sent.at(-1)).toEqual(ids);
    }
});
