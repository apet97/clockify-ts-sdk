import { randomUUID } from "node:crypto";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, expect } from "vitest";

import { createClockifyEmulator, type EmulatorSeed } from "../../testkit/emulator.mjs";
import { createContext } from "../src/client.js";
import { buildServer } from "../src/server.js";
import { riskForTool } from "../src/tool-risk.js";

export type Json = Record<string, unknown>;

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const close of closing.splice(0)) await close();
});

/** The MCP server with every tool, a client for it, and the SDK, all on one twin of a workspace. */
export async function session(world: { role?: "owner" | "admin" | "team_manager" | "member"; timeZone?: string; decisions?: "model"; settings?: Json; plan?: string; now?: string; scenarios?: "required-custom-fields"[]; seed?: EmulatorSeed } = {}) {
    const twin = createClockifyEmulator({ rateLimit: false, ...world });
    const sent: { method: string; path: string; body: unknown }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        if (request.method !== "GET") {
            const text = await request.clone().text();
            sent.push({ method: request.method, path: new URL(request.url).pathname, body: request.headers.get("content-type")?.includes("json") && text !== "" ? JSON.parse(text) : text || undefined });
        }
        return twin.fetch(request);
    };
    const ctx = createContext({ apiKey: randomUUID(), workspaceId: twin.workspaceId, fetch });
    const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full,group:api" } });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    const client = new Client({ name: "writes-read-back-test", version: "1" });
    await client.connect(left);
    closing.push(async () => {
        await client.close();
        await server.close();
    });
    const warnings: string[] = [];
    const call = async (name: string, args: Json) => {
        const result = await client.callTool({ name, arguments: args });
        const envelope = (result.structuredContent ?? {}) as { data?: Json; warnings?: { code?: string }[]; next?: { tool: string; args: Json }[] };
        warnings.push(...(envelope.warnings ?? []).map(({ code }) => String(code)));
        return { isError: result.isError === true, text: JSON.stringify(result.structuredContent ?? result.content), data: envelope.data ?? {}, next: envelope.next ?? [] };
    };
    /** Calls a tool, with a preview first when the tool asks for a confirmation. */
    const confirmed = async (name: string, args: Json) => {
        if (riskForTool(name) === "routine_write") return call(name, args);
        const preview = await call(name, { ...args, dry_run: true });
        return preview.isError ? preview : call(name, { ...args, confirm_token: preview.data.confirm_token });
    };
    const write = async (name: string, args: Json) => {
        const done = await confirmed(name, args);
        expect(done.isError, done.text).toBe(false);
        return done.data;
    };
    return { twin, client: ctx.client, listTools: () => client.listTools(), workspaceId: twin.workspaceId, sent, warnings, call, confirmed, write };
}
