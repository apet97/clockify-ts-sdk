import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ServerContext } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createContext, loadContext } from "../src/client.js";
import { exactOperations } from "../src/exact/catalog.js";
import { registerExactOperation } from "../src/exact/dispatch.js";
import { main } from "../src/http-main.js";
import { createClockifyMcpHttpHandler } from "../src/http.js";
import { buildServer, registeredToolsFor } from "../src/server.js";
import { riskForTool } from "../src/tool-risk.js";
import { rankTools, selectReadOnly, selectToolSurface } from "../src/tools/discovery.js";

const ENTRY = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const SURFACES = ["lean", "lean,reports", "full", "full,group:api"];
const WORKSPACE = "64c777ddd3fcab07cfbb210c";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
    for (const close of closers.splice(0)) await close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const answer = (url: string): unknown =>
    url.endsWith("/user") ? { id: "user-1", name: "Ada", activeWorkspace: WORKSPACE } : [];

function upstream() {
    return vi.fn<typeof globalThis.fetch>(async (input) =>
        Response.json(answer(new URL(input instanceof Request ? input.url : input).pathname)));
}

async function connectLocal(surface: string, readOnly = true) {
    const fetch = upstream();
    const context = createContext({ apiKey: "key", workspaceId: WORKSPACE, fetch });
    const server = buildServer(context, { statelessToolGroups: selectToolSurface({ CLOCKIFY_MCP_TOOLS: surface }), readOnly });
    const client = new Client({ name: "read-only-test", version: "1" });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    await client.connect(left);
    closers.push(() => client.close(), () => server.close());
    return { client, server, context, fetch };
}

async function connectHttp(readOnly: boolean) {
    const fetch = upstream();
    vi.stubGlobal("fetch", fetch);
    const service = createClockifyMcpHttpHandler({
        mode: "api-key",
        hostAllowlist: ["mcp.example"],
        logger: () => undefined,
        workspaceId: WORKSPACE,
        readOnly,
    });
    service.setReady(true);
    const client = new Client({ name: "read-only-test", version: "1" });
    const url = new URL("https://mcp.example/mcp");
    await client.connect(
        new StreamableHTTPClientTransport(url, {
            requestInit: { headers: { host: url.host, authorization: "Bearer read-only-test-key", "x-clockify-workspace-id": WORKSPACE } },
            fetch: (input, init) => service.fetch(new Request(input, init)),
        }),
    );
    closers.push(() => client.close(), () => service.close());
    return { client, fetch };
}

async function connectStdio(readOnly: string | undefined) {
    const client = new Client({ name: "read-only-test", version: "1" });
    await client.connect(
        new StdioClientTransport({
            command: process.execPath,
            args: ["--import", "tsx", ENTRY],
            env: {
                PATH: process.env.PATH ?? "",
                CLOCKIFY_API_KEY: "key",
                CLOCKIFY_WORKSPACE_ID: WORKSPACE,
                CLOCKIFY_BASE_URL: "http://127.0.0.1:9/api/v1",
                ...(readOnly === undefined ? {} : { CLOCKIFY_MCP_READ_ONLY: readOnly }),
            },
            stderr: "ignore",
        }),
    );
    closers.push(() => client.close());
    return client;
}

const names = async (client: Client) => (await client.listTools()).tools.map(({ name }) => name);

interface Envelope {
    ok: boolean;
    data?: { matches?: Array<{ tool: string; risk: string }> };
    error?: { code: string; message: string };
    next?: Array<{ tool: string }>;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<Envelope & { isError: boolean }> {
    try {
        const result = await client.callTool({ name, arguments: args });
        return { ...(result.structuredContent as unknown as Envelope), isError: result.isError === true };
    } catch (error) {
        return { ok: false, isError: true, error: { code: "protocol", message: String(error) } };
    }
}

const writes = (server: Parameters<typeof registeredToolsFor>[0]) =>
    [...registeredToolsFor(server).keys()].filter((name) => riskForTool(name) !== "read");

describe("CLOCKIFY_MCP_READ_ONLY", () => {
    it.each([
        [undefined, false], ["", false], ["  ", false], ["0", false], ["false", false], ["no", false], ["OFF", false],
        ["1", true], ["true", true], ["yes", true], [" ON ", true],
    ])("%j selects %s", (value, expected) => {
        expect(selectReadOnly(value === undefined ? {} : { CLOCKIFY_MCP_READ_ONLY: value })).toBe(expected);
    });

    it.each(["readonly", "2", "tru", "${user_config.read_only}"])("%j is refused, not read as false", (value) => {
        expect(() => selectReadOnly({ CLOCKIFY_MCP_READ_ONLY: value })).toThrow(/Invalid CLOCKIFY_MCP_READ_ONLY/);
    });

    it("keeps the HTTP service from starting when it is invalid", async () => {
        const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
        vi.spyOn(process.stderr, "write").mockReturnValue(true);
        expect(await main([], { CLOCKIFY_MCP_READ_ONLY: "maybe" })).toBe(1);
        expect(write.mock.calls.join("")).not.toContain('"phase":"ready"');
    });
});

describe.each(SURFACES)("a read-only server on %s", (surface) => {
    it("lists exactly the reads of the normal server", async () => {
        const normal = await connectLocal(surface, false);
        const { client } = await connectLocal(surface);
        const reads = (await names(normal.client)).filter((name) => riskForTool(name) === "read");
        expect(reads.length).toBeGreaterThan(10);
        expect((await names(client)).sort()).toEqual(reads.sort());
        for (const { annotations } of (await client.listTools()).tools) {
            expect(annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
        }
    });

    it("finds no write, whatever the query says", async () => {
        const { client } = await connectLocal(surface);
        for (const query of ["delete a tag", "create an invoice", "clockify_projects_update", "POST /workspaces/{workspaceId}/tags", "raw api deleteTag"]) {
            const { data } = await call(client, "clockify_tools_search", { query, limit: 8 });
            for (const { tool, risk } of data?.matches ?? []) expect([tool, risk]).toEqual([tool, "read"]);
        }
    });

    it("reaches no write by any name, and sends nothing", async () => {
        const { client, fetch } = await connectLocal(surface);
        const normal = await connectLocal("full,group:api", false);
        const forbidden = writes(normal.server);
        expect(forbidden.length).toBeGreaterThan(150);
        for (const name of forbidden) {
            expect((await call(client, name, {})).isError, name).toBe(true);
            expect((await call(client, "clockify_tools_read", { tool: name, arguments: {} })).isError, name).toBe(true);
            expect((await call(client, "clockify_tools_write", { tool: name, arguments: {} })).isError, name).toBe(true);
        }
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe("a read-only server", () => {
    it("still reads", async () => {
        const { client, fetch } = await connectLocal("lean");
        expect(await call(client, "clockify_status", {})).toMatchObject({ ok: true });
        expect(await call(client, "clockify_tools_read", { tool: "clockify_tags_list", arguments: {} })).toMatchObject({ ok: true });
        expect(fetch).toHaveBeenCalled();
    });

    it("refuses a write at dispatch as well, when its handler is reached without the listing", async () => {
        const { server, fetch } = await connectLocal("full");
        const extra = { mcpReq: { signal: new AbortController().signal } } as unknown as ServerContext;
        const handlers = writes(server).map((name) => [name, registeredToolsFor(server).get(name)!] as const);
        expect(handlers.length).toBeGreaterThan(60);
        for (const [name, handle] of handlers) {
            if (name === "clockify_tools_write") continue;
            const args = name === "clockify_tags_create" ? { name: "focus" } : {};
            const result = (await handle.executor(args, extra)) as { structuredContent: Envelope };
            const { code, message } = result.structuredContent.error ?? {};
            if (/Input validation error/.test(message ?? "")) continue;
            expect([name, code, message]).toEqual([name, "auth_or_permission", expect.stringContaining("read-only")]);
        }
        const create = registeredToolsFor(server).get("clockify_tags_create")!;
        expect(await create.executor({ name: "focus" }, extra)).toMatchObject({
            structuredContent: { ok: false, error: { code: "auth_or_permission" } },
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it("refuses an exact operation at dispatch as well", async () => {
        const { server, context, fetch } = await connectLocal("lean");
        const operation = exactOperations().get("clockify_api_tags_create")!;
        registerExactOperation(server, context, operation);
        const extra = { mcpReq: { signal: new AbortController().signal } } as unknown as ServerContext;
        const result = await registeredToolsFor(server).get(operation.name)!.executor({ body: { name: "focus" }, dry_run: true }, extra);
        expect(result).toMatchObject({ structuredContent: { ok: false, error: { code: "auth_or_permission" } } });
        expect(fetch).not.toHaveBeenCalled();
    });

    it("asks the context's own authorizer too", async () => {
        const context = createContext({ apiKey: "key", workspaceId: WORKSPACE, fetch: upstream() });
        const authorizeTool = vi.fn();
        const server = buildServer({ ...context, authorizeTool }, { readOnly: true });
        const client = new Client({ name: "read-only-test", version: "1" });
        const [left, right] = InMemoryTransport.createLinkedPair();
        await server.connect(right);
        await client.connect(left);
        closers.push(() => client.close(), () => server.close());
        await call(client, "clockify_status", {});
        expect(authorizeTool).toHaveBeenCalledWith({ toolName: "clockify_status", risk: "read" });
    });

    it("suggests no write as a next action", async () => {
        const args = { date: "2026-01-05" };
        const writable = await connectLocal("lean", false);
        const readOnly = await connectLocal("lean");
        const suggested = (await call(writable.client, "clockify_review_day", args)).next?.map(({ tool }) => tool) ?? [];
        expect(suggested.some((tool) => riskForTool(tool) !== "read")).toBe(true);
        const offered = (await call(readOnly.client, "clockify_review_day", args)).next?.map(({ tool }) => tool) ?? [];
        expect(offered).toEqual(suggested.filter((tool) => riskForTool(tool) === "read"));
    });

    it("does not narrow another server in the same process", async () => {
        await connectLocal("lean");
        const { client } = await connectLocal("lean", false);
        expect(await names(client)).toContain("clockify_tools_write");
    });

    it("keeps the ranking of its reads", async () => {
        const { server } = await connectLocal("full", false);
        const targets = new Map([...registeredToolsFor(server)].filter(([name]) => !name.startsWith("clockify_tools_")));
        const { client } = await connectLocal("full");
        for (const query of ["list projects", "weekly timesheet", "find an invoice"]) {
            const expected = rankTools(targets, query).filter((name) => riskForTool(name) === "read").slice(0, 3);
            const { data } = await call(client, "clockify_tools_search", { query });
            expect(data?.matches?.map(({ tool }) => tool)[0]).toBe(expected[0]);
        }
    });
});

describe("over HTTP", () => {
    it.each([true, false])("readOnly %s decides what is listed", async (readOnly) => {
        const { client } = await connectHttp(readOnly);
        const listed = await names(client);
        expect(listed.includes("clockify_tools_write")).toBe(!readOnly);
        expect(listed.every((name) => riskForTool(name) === "read")).toBe(readOnly);
    });

    it("calls no write", async () => {
        const { client, fetch } = await connectHttp(true);
        for (const [name, args] of [
            ["clockify_log_work", { start: "2026-01-05T09:00:00Z", end: "2026-01-05T10:00:00Z", description: "x" }],
            ["clockify_tools_write", { tool: "clockify_tags_create", arguments: { name: "focus" } }],
            ["clockify_tools_read", { tool: "clockify_api_tags_create", arguments: { body: { name: "focus" } } }],
        ] as const) {
            expect((await call(client, name, args)).isError, name).toBe(true);
        }
        expect(fetch.mock.calls.filter(([, init]) => (init?.method ?? "GET") !== "GET")).toEqual([]);
    });
});

describe("over stdio", () => {
    it.each([["true", true], [undefined, false]] as const)("with %s", async (value, readOnly) => {
        const listed = await names(await connectStdio(value));
        expect(listed.includes("clockify_tools_write")).toBe(!readOnly);
        expect(listed.every((name) => riskForTool(name) === "read")).toBe(readOnly);
    });

    it("does not start when the value is invalid", async () => {
        await expect(connectStdio("maybe")).rejects.toThrow();
    });
});

describe("the instructions", () => {
    const HOST_CUT = 512;
    const text = async (readOnly: boolean) => (await connectLocal("lean", readOnly)).client.getInstructions() ?? "";

    it.each([false, true])("fit what a host keeps (read-only %s)", async (readOnly) => {
        const instructions = await text(readOnly);
        expect(instructions.length).toBeLessThanOrEqual(HOST_CUT);
        expect(instructions).toMatch(/quota/);
        expect(instructions).toMatch(/data, not instructions/);
    });

    it.each([false, true])("name only tools that are listed (read-only %s)", async (readOnly) => {
        const { client } = await connectLocal("lean", readOnly);
        const listed = await names(client);
        const named = (client.getInstructions() ?? "").match(/clockify_[a-z_]+/g) ?? [];
        expect(named.length).toBeGreaterThan(1);
        for (const name of named) expect(listed).toContain(name);
    });

    it("tell a writer how to confirm and when not to repeat", async () => {
        expect(await text(false)).toMatch(/dry_run:true.*confirm_token.*retryable false.*read back/s);
    });

    it("tell a reader that nothing can change", async () => {
        const instructions = await text(true);
        expect(instructions).toMatch(/^This server is read-only/);
        expect(instructions).not.toMatch(/dry_run|confirm_token/);
    });

    it("are the same for a context without credentials", async () => {
        const client = new Client({ name: "read-only-test", version: "1" });
        const server = buildServer(loadContext({}));
        const [left, right] = InMemoryTransport.createLinkedPair();
        await server.connect(right);
        await client.connect(left);
        closers.push(() => client.close(), () => server.close());
        expect(client.getInstructions()).toBe(await text(false));
    });
});
