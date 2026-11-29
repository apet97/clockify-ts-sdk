import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { buildServer } from "../src/server.js";
import {
    ALWAYS_ADVERTISED_TOOLS,
    DISCOVERY_ENV_VAR,
    MAX_TOOLS_PER_SEARCH,
    MIN_REGISTERED_TOOLS,
    SEARCH_TOOL_NAME,
    selectToolSurface,
} from "../src/tools/discovery.js";

let teardown: () => Promise<void> = async () => {};

afterEach(async () => {
    await teardown();
    process.env[DISCOVERY_ENV_VAR] = "";
});

async function connect(): Promise<Client> {
    const ctx = { workspaceId: "ws-1", client: {} as never } as Context;
    const server = buildServer(ctx, { discoveryEnv: process.env });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test-harness", version: "0.0.0" });
    await client.connect(clientTransport);
    teardown = async () => {
        await client.close();
        await server.close();
    };
    return client;
}

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

async function listNames(client: Client): Promise<string[]> {
    return (await client.listTools()).tools.map((tool) => tool.name);
}

describe("static tool selection", () => {
    it.each([undefined, "", "1", "true", "yes", "on"])(
        "keeps the lean default with alias %s",
        (value) => {
            expect(selectToolSurface(value === undefined ? {} : { [DISCOVERY_ENV_VAR]: value })).toEqual(
                new Set(),
            );
        },
    );
    it.each(["0", "false", "FALSE"])("selects full with legacy alias %s", (value) => {
        expect(selectToolSurface({ [DISCOVERY_ENV_VAR]: value })).toBe("all");
    });
    it("adds category and group selections and rejects unknown values", () => {
        expect(
            selectToolSurface({
                CLOCKIFY_MCP_TOOLS: "lean,reports",
                CLOCKIFY_MCP_TOOL_CATEGORIES: "tags",
            }),
        ).toEqual(new Set(["reports", "shared_reports", "tags"]));
        for (const value of ["", "full,timer", "lean,", "other"]) {
            expect(() => selectToolSurface({ CLOCKIFY_MCP_TOOLS: value })).toThrow(/CLOCKIFY_MCP_TOOLS/);
        }
        expect(() => selectToolSurface({ [DISCOVERY_ENV_VAR]: "typo" })).toThrow(
            /CLOCKIFY_MCP_DISCOVERY/,
        );
    });
    it("distinguishes a qualified group from its parent category", () => {
        const select = (token: string) => selectToolSurface({ CLOCKIFY_MCP_TOOLS: "lean," + token });
        expect(select("group:reports")).toEqual(new Set(["reports"]));
        expect(select("category:reports")).toEqual(select("reports"));
        expect(select("category:reports,group:tags")).toEqual(new Set(["reports", "shared_reports", "tags"]));
        for (const token of ["group:time", "category:timer", "other:reports", "group:all"])
            expect(() => select(token)).toThrow();
    });
    it("keeps exactly the advertised workflow set across bounded, deterministic searches", async () => {
        const client = await connect();
        const before = await listNames(client);
        expect(new Set(before)).toEqual(new Set(ALWAYS_ADVERTISED_TOOLS));
        const search = async (query: string) =>
            envelope(await client.callTool({ name: SEARCH_TOOL_NAME, arguments: { query, limit: 3 } }));
        const result = await search("list projects");
        const { matches } = result.data as { matches: Array<{ tool: string; entryPoint: string }> };
        expect(matches).toHaveLength(3);
        expect(matches).toContainEqual(
            expect.objectContaining({
                tool: "clockify_projects_list",
                entryPoint: "clockify_tools_read",
            }),
        );
        expect(await search("list projects")).toEqual(result);
        expect((await search("zzzznotarealthing")).next).toEqual([
            expect.objectContaining({ tool: "clockify_tools_guide" }),
        ]);
        expect(await listNames(client)).toEqual(before);
    });
});

describe("ALWAYS_ADVERTISED_TOOLS tracks the generated manifest", () => {
    it("equals the manifest's workflow group", () => {
        // Drift guard. Adding a workflow tool without listing it here would
        // hide it in discovery mode, which no other gate would notice.
        const manifestPath = fileURLToPath(
            new URL("../../docs/mcp-tool-manifest.json", import.meta.url),
        );
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
            tools: Array<{ name: string; group: string }>;
        };
        const workflow = manifest.tools
            .filter((tool) => tool.group === "workflow")
            .map((tool) => tool.name);

        expect(new Set(ALWAYS_ADVERTISED_TOOLS)).toEqual(new Set(workflow));
    });

    it("has no duplicates and stays sorted", () => {
        expect(new Set(ALWAYS_ADVERTISED_TOOLS).size).toBe(ALWAYS_ADVERTISED_TOOLS.length);
        expect([...ALWAYS_ADVERTISED_TOOLS]).toEqual([...ALWAYS_ADVERTISED_TOOLS].sort());
    });

    it("caps a single search below the advertised surface", () => {
        expect(MAX_TOOLS_PER_SEARCH).toBeLessThan(ALWAYS_ADVERTISED_TOOLS.length);
    });

    it("keeps the fail-closed floor strictly below the surface it guards", () => {
        // The floor catches a renamed or empty registry (reads as zero tools).
        // It is deliberately NOT the exact count, so adding a tool does not
        // hand-move it. It must stay below the domain and workflow registrations
        // present before the three discovery tools are added, and close
        // enough that a gutted registry cannot slip under it.
        const manifestPath = fileURLToPath(
            new URL("../../docs/mcp-tool-manifest.json", import.meta.url),
        );
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
            summary: { totalTools: number };
        };

        expect(MIN_REGISTERED_TOOLS).toBeLessThan(manifest.summary.totalTools - 3);
        expect(MIN_REGISTERED_TOOLS).toBeGreaterThanOrEqual(
            Math.floor((manifest.summary.totalTools - 1) * 0.9),
        );
    });
});
