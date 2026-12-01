import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type { Context } from "../src/client.js";
import type { NextAction } from "../src/result.js";
import { buildServer } from "../src/server.js";
import { riskForTool } from "../src/tool-risk.js";

export async function connectServer(
    ctx: Context,
): Promise<{ client: Client; close: () => Promise<void> }> {
    const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full" } });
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
