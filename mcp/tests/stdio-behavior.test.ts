import path from "node:path";

import { Client as ModernClient } from "@modelcontextprotocol/client";
import { StdioClientTransport as ModernStdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client as LegacyClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport as LegacyStdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";

const MCP_ENTRY = path.resolve(import.meta.dirname, "../src/index.ts");
const MCP_ROOT = path.resolve(import.meta.dirname, "..");

function envWithoutCreds(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (value === undefined) continue;
        if (key === "CLOCKIFY_API_KEY" || key === "CLOCKIFY_WORKSPACE_ID") continue;
        env[key] = value;
    }
    return env;
}

let close: () => Promise<void> = async () => {};

afterEach(async () => {
    await close();
    close = async () => {};
});

async function connectLegacyStdio(): Promise<LegacyClient> {
    const transport = new LegacyStdioClientTransport({
        command: process.execPath,
        args: ["--import", "tsx", MCP_ENTRY],
        cwd: MCP_ROOT,
        env: envWithoutCreds(),
    });
    const client = new LegacyClient({ name: "stdio-behavior-test", version: "0.0.0" });
    await client.connect(transport);
    close = async () => client.close();
    return client;
}

async function connectModernStdio(): Promise<ModernClient> {
    const transport = new ModernStdioClientTransport({
        command: process.execPath,
        args: ["--import", "tsx", MCP_ENTRY],
        cwd: MCP_ROOT,
        env: envWithoutCreds(),
    });
    const client = new ModernClient(
        { name: "stdio-modern-test", version: "0.0.0" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await client.connect(transport);
    close = async () => client.close();
    return client;
}

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

describe("real spawned-stdio MCP server, missing credentials", () => {
    it("clockify_tools_guide succeeds with no credentials configured, like its sibling orientation tools", async () => {
        const client = await connectLegacyStdio();
        const res = await client.callTool({ name: "clockify_tools_guide", arguments: {} });
        const body = envelope(res) as { ok?: boolean };
        expect(res.isError).not.toBe(true);
        expect(body.ok).toBe(true);
    });

    it("clockify_docs_search succeeds with no credentials configured", async () => {
        const client = await connectLegacyStdio();
        const res = await client.callTool({
            name: "clockify_docs_search",
            arguments: { query: "start a timer" },
        });
        const body = envelope(res) as { ok?: boolean };
        expect(res.isError).not.toBe(true);
        expect(body.ok).toBe(true);
    });

    it("clockify_status fails closed with setup_required, not a raw exception", async () => {
        const client = await connectLegacyStdio();
        const res = await client.callTool({ name: "clockify_status", arguments: {} });
        const body = envelope(res) as { ok?: boolean; error?: { code?: string } };
        expect(res.isError).toBe(true);
        expect(body.ok).toBe(false);
        expect(body.error?.code).toBe("setup_required");
    });

    it("serves the modern discovery-first era from the same entrypoint", async () => {
        const client = await connectModernStdio();

        expect(client.getProtocolEra()).toBe("modern");
        expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
        expect(client.getDiscoverResult()?.supportedVersions).toContain("2026-07-28");
        expect(client.getDiscoverResult()?.capabilities).toMatchObject({
            tools: { listChanged: false },
            resources: { listChanged: false },
            prompts: { listChanged: false },
        });
        expect((await client.listTools()).tools).toHaveLength(25);
    });
});
