/**
 * `tools/list` cost: JSON Schema listings are converted once per process and
 * shared by every server `buildServer` creates, and the tool surface loads
 * without the generated Clockify SDK.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer, StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { Context } from "../src/client.js";
import {
    listedInputSchema,
    memoizeListedSchema,
    type ListedSchemaCache,
} from "../src/listed-schema.js";
import { defineTool } from "../src/result.js";
import { buildServer, registeredToolsFor, type BuildServerOptions } from "../src/server.js";

const TARGET = { target: "draft-2020-12" } as const;
const CONTEXT = { workspaceId: "ws-listing", client: {} } as unknown as Context;

interface ListedTool {
    name: string;
    inputSchema: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
}

const servers: McpServer[] = [];

afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
    vi.resetModules();
});

/** List tools over a raw in-memory transport, so listed objects arrive by reference. */
async function listTools(server: McpServer): Promise<ListedTool[]> {
    servers.push(server);
    const [client, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const pending = new Map<unknown, (result: unknown) => void>();
    client.onmessage = (message) => {
        const response = message as { id?: unknown; result?: unknown };
        pending.get(response.id)?.(response.result);
    };
    await client.start();
    const request = (id: number, method: string, params: unknown): Promise<unknown> =>
        new Promise((resolve) => {
            pending.set(id, resolve);
            void client.send({ jsonrpc: "2.0", id, method, params } as never);
        });
    await request(1, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "listing-test", version: "0.0.0" },
    });
    await client.send({ jsonrpc: "2.0", method: "notifications/initialized" } as never);
    const listed = (await request(2, "tools/list", {})) as { tools: ListedTool[] };
    return listed.tools;
}

function byName(tools: readonly ListedTool[]): Map<string, ListedTool> {
    return new Map(tools.map((tool) => [tool.name, tool]));
}

describe("memoizeListedSchema", () => {
    function countingSchema() {
        const schema = z.strictObject({ name: z.string().min(1) });
        const standard = schema["~standard"];
        const input = vi.fn(standard.jsonSchema.input);
        const output = vi.fn(standard.jsonSchema.output);
        const counted = { "~standard": { ...standard, jsonSchema: { input, output } } };
        return { schema, counted, input, output };
    }

    it("converts each direction and target once, and returns the unwrapped conversion", () => {
        const { schema, counted, input, output } = countingSchema();
        const listed = memoizeListedSchema(counted, new Map(), "tool");

        const first = listed["~standard"].jsonSchema.input(TARGET);
        const second = listed["~standard"].jsonSchema.input(TARGET);
        listed["~standard"].jsonSchema.output(TARGET);
        listed["~standard"].jsonSchema.output(TARGET);
        listed["~standard"].jsonSchema.input({ target: "draft-07" });

        expect(second).toBe(first);
        expect(first).toEqual(schema["~standard"].jsonSchema.input(TARGET));
        expect(input).toHaveBeenCalledTimes(2);
        expect(output).toHaveBeenCalledTimes(1);
    });

    it("deep-freezes the shared listing", () => {
        const { counted } = countingSchema();
        const listed = memoizeListedSchema(counted, new Map(), "tool")["~standard"].jsonSchema.input(
            TARGET,
        ) as { properties: { name: Record<string, unknown> } };

        expect(Object.isFrozen(listed)).toBe(true);
        expect(Object.isFrozen(listed.properties)).toBe(true);
        expect(Object.isFrozen(listed.properties.name)).toBe(true);
    });

    it("does not memoise a conversion that carries library options", () => {
        const { counted, input } = countingSchema();
        const cache: ListedSchemaCache = new Map();
        const listed = memoizeListedSchema(counted, cache, "tool");
        const options = { ...TARGET, libraryOptions: { unrepresentable: "any" } };

        listed["~standard"].jsonSchema.input(options);
        listed["~standard"].jsonSchema.input(options);

        expect(input).toHaveBeenCalledTimes(2);
        expect(cache.size).toBe(0);
    });

    it("keeps separate entries for separate names in one cache", () => {
        const cache: ListedSchemaCache = new Map();
        const one = memoizeListedSchema(z.strictObject({ a: z.string() }), cache, "one");
        const two = memoizeListedSchema(z.strictObject({ b: z.number() }), cache, "two");

        expect(one["~standard"].jsonSchema.input(TARGET)).toHaveProperty("properties.a");
        expect(two["~standard"].jsonSchema.input(TARGET)).toHaveProperty("properties.b");
    });

    it("validates with the wrapped schema, not the listing", async () => {
        const listed = memoizeListedSchema(
            z.strictObject({ name: z.string().min(1) }),
            new Map(),
            "tool",
        );

        expect(await listed["~standard"].validate({ name: "ok" })).toEqual({
            value: { name: "ok" },
        });
        const rejected = await listed["~standard"].validate({ name: "ok", extra: true });
        expect(rejected.issues?.length).toBeGreaterThan(0);
    });
});

describe("tool listings shared by buildServer", () => {
    it("hands every server the same frozen listing objects", async () => {
        const first = byName(await listTools(buildServer(CONTEXT, { statelessToolGroups: "all" })));
        const second = byName(await listTools(buildServer(CONTEXT, { statelessToolGroups: "all" })));

        expect(first.size).toBeGreaterThan(150);
        const outputSchema = first.get("clockify_status")?.outputSchema;
        expect(Object.isFrozen(outputSchema)).toBe(true);
        for (const [name, tool] of first) {
            const again = second.get(name);
            expect(tool.outputSchema, name).toBe(outputSchema);
            expect(again?.outputSchema, name).toBe(outputSchema);
            expect(again?.inputSchema.properties, name).toBe(tool.inputSchema.properties);
            expect(Object.isFrozen(tool.inputSchema.properties), name).toBe(true);
        }
    });

    it("leaves a server that did not opt in converting its own schema", () => {
        const captured: Array<{ inputSchema: StandardSchemaWithJSON }> = [];
        const server = {
            registerTool: (_name: string, config: { inputSchema: StandardSchemaWithJSON }) => {
                captured.push(config);
                return {};
            },
        } as unknown as McpServer;
        const schema = z.strictObject({ id: z.string() });

        expect(listedInputSchema(server, "clockify_status", schema)).toBe(schema);

        defineTool(
            server,
            "clockify_status",
            { title: "t", description: "d", inputSchema: { only_here: z.string() } },
            () => ({ content: [] }),
        );
        const strict = registeredToolsFor(server).get("clockify_status")?.inputSchema;
        expect(strict).toBeInstanceOf(z.ZodObject);
        expect(captured[0]?.inputSchema["~standard"].jsonSchema.input(TARGET)).toEqual(
            z.toJSONSchema(z.strictObject({ only_here: z.string() }), { target: "draft-2020-12", io: "input" }),
        );
    });

    // A name is only a sound cache key if buildServer registers the same
    // schema for it whatever the caller, mode, or selection. Each surface is
    // built in a fresh module graph so its listing is a first, uncached
    // conversion, then every tool is compared by name.
    it("registers schemas that do not depend on context, discovery mode, or selection", async () => {
        const surfaces: Array<[string, Context, BuildServerOptions]> = [
            ["full surface", CONTEXT, {}],
            [
                "authorized remote caller",
                {
                    workspaceId: "ws-other",
                    client: {},
                    authorizeTool: () => {},
                } as unknown as Context,
                { toolObserver: () => {} },
            ],
            ["deprecated discovery selector", CONTEXT, { discoveryEnv: { CLOCKIFY_MCP_DISCOVERY: "1" } }],
            ["stateless billing", CONTEXT, { statelessToolGroups: new Set(["invoices"]) }],
            ["stateless workflow only", CONTEXT, { statelessToolGroups: new Set<string>() }],
        ];
        const listings: Array<[string, Map<string, ListedTool>]> = [];
        for (const [label, context, options] of surfaces) {
            vi.resetModules();
            const fresh = await import("../src/server.js");
            const server = fresh.buildServer(context, options);
            for (const handle of fresh.registeredToolsFor(server).values()) handle.enable();
            listings.push([label, byName(await listTools(server))]);
        }

        const [, baseline] = listings[0]!;
        expect(baseline.size).toBe(registeredToolsFor(buildServer(CONTEXT)).size);
        for (const [label, listing] of listings.slice(1)) {
            expect([...listing.keys()].sort(), label).toEqual([...baseline.keys()].sort());
            for (const [name, tool] of listing) {
                expect(tool.inputSchema, `${label}: ${name}`).toEqual(baseline.get(name)?.inputSchema);
                expect(tool.outputSchema, `${label}: ${name}`).toEqual(
                    baseline.get(name)?.outputSchema,
                );
            }
        }
    });
});

describe("tool surface import graph", () => {
    // The generated SDK is ~500 modules and is only needed to build a client.
    // V8 coverage records every script a process loads, on every Node version.
    it("loads src/server.ts without the generated Clockify SDK client", async () => {
        const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
        const coverageDir = await mkdtemp(path.join(tmpdir(), "clockify-mcp-import-graph-"));
        try {
            await promisify(execFile)(
                process.execPath,
                ["--import", "tsx", "--input-type=module", "-e", 'await import("./src/server.ts");'],
                {
                    cwd: packageRoot,
                    env: {
                        ...process.env,
                        NODE_V8_COVERAGE: coverageDir,
                        CLOCKIFY_API_KEY: "",
                        CLOCKIFY_WORKSPACE_ID: "",
                    },
                },
            );
            const loaded: string[] = [];
            for (const file of await readdir(coverageDir)) {
                const report = JSON.parse(await readFile(path.join(coverageDir, file), "utf8")) as {
                    result: Array<{ url: string }>;
                };
                loaded.push(...report.result.map((script) => script.url));
            }

            expect(loaded.some((url) => url.endsWith("/src/result.ts"))).toBe(true);
            expect(loaded.filter((url) => /\/src\/client\.ts$/u.test(url))).toEqual([]);
            expect(
                loaded.filter((url) => /wrapper\/dist\/[^/]+\/src\/api\/resources\//u.test(url)),
            ).toEqual([]);
        } finally {
            await rm(coverageDir, { recursive: true, force: true });
        }
    });
});
