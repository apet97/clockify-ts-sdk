import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach } from "vitest";

import type { Context } from "../src/client.js";
import type { NextAction } from "../src/result.js";
import { buildServer, type BuildServerOptions } from "../src/server.js";
import { riskForTool } from "../src/tool-risk.js";

export async function connectServer(
    ctx: Context,
    options: BuildServerOptions = { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full" } },
): Promise<{ client: Client; close: () => Promise<void> }> {
    const server = buildServer(ctx, options);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test-harness", version: "0.0.0" });
    await client.connect(clientTransport);
    return {
        client,
        close: async () => {
            await client.close();
            await server.close();
        },
    };
}

/** Returns a connect function whose connections close after each test. */
export function connectEach(
    options: BuildServerOptions = { statelessToolGroups: "all" },
): (ctx: Context) => Promise<Client> {
    const open: Array<() => Promise<void>> = [];
    afterEach(async () => {
        for (const close of open.splice(0)) await close();
    });
    return async ctx => {
        const { client, close } = await connectServer(ctx, options);
        open.push(close);
        return client;
    };
}

export function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content?: Array<{ text?: string }> }).content?.[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

export function withListedNext<T extends object>(
    result: T,
    listed: ReadonlySet<string>,
): T {
    const { structuredContent: envelope, content } = result as {
        structuredContent: { next?: NextAction[] }; content: Array<{ type: string; text?: string }>;
    };
    if (!envelope.next?.some(action => !listed.has(action.tool))) return result;
    const next = envelope.next.map(action => listed.has(action.tool) ? action : {
        ...action, tool: riskForTool(action.tool) === "read" ? "clockify_tools_read" : "clockify_tools_write",
        args: { tool: action.tool, arguments: action.args ?? {} },
    });
    const expected = { ...envelope, next };
    return { ...result, structuredContent: expected, content: content.map((part, index) =>
        index === 0 && part.type === "text" ? { ...part, text: JSON.stringify(expected) } : part) };
}
