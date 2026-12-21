import { randomBytes, randomUUID } from "node:crypto";

import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, expect, it, vi } from "vitest";

import { createContext, type Context } from "../src/client.js";
import { createClockifyMcpHttpHandler } from "../src/http.js";
import { ConfirmationTokenStore } from "../src/orchestration/confirmation.js";
import { buildServer } from "../src/server.js";

const id = () => randomBytes(12).toString("hex");
const workspaceId = id();
const wire = (fetch: typeof globalThis.fetch) => createContext({ apiKey: randomUUID(), workspaceId, fetch });
const closing: Array<() => Promise<void>> = [];
/** Calls other than reads: an exact write's preview also reads the workspace, caller and roles for the write guard. */
const writesSent = (fetch: { mock: { calls: Parameters<typeof globalThis.fetch>[] } }) =>
    fetch.mock.calls.filter(([input, init]) => (init?.method ?? (input instanceof Request ? input.method : "GET")) !== "GET").length;
afterEach(async () => {
    for (const close of closing.splice(0)) await close();
    vi.unstubAllGlobals();
});

async function session(ctx: Context, surface = "full,group:api") {
    const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: surface } });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    const client = new Client({ name: "protocol-test", version: "1" });
    await client.connect(left);
    closing.push(async () => { await client.close(); await server.close(); });
    return async (name: string, args = {}) => {
        const result = await client.callTool({ name, arguments: args });
        const block = result.content[0];
        if (block?.type !== "text") throw new Error("missing receipt");
        const envelope = JSON.parse(block.text);
        expect(result.structuredContent).toEqual(envelope);
        return envelope;
    };
}

it("MCP-18 distinguishes owner failures while concealing all unavailable cases", async () => {
    let now = 0;
    const store = new ConfirmationTokenStore({ now: () => now, ttlMs: 50, maxEntries: 2 });
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}));
    const connect = (binding: string) => session({ ...wire(fetch), confirmationTokens: store.forBinding(binding) });
    const owner = await connect("owner");
    const foreign = await connect("foreign");
    const tool = "clockify_api_tags_create";
    const args = { body: { name: "tag" } };
    const issue = async (call = owner) => (await call(tool, { ...args, dry_run: true })).data.confirm_token;
    const use = (token: string, call = owner, values = args) => call(tool, { ...values, confirm_token: token });
    const missing = await use(randomUUID());
    expect(missing).toMatchObject({ error: { code: "invalid_request", confirmation: "unavailable" },
        recovery: { retryable: false, hint: expect.stringMatching(/read back/i) } });
    let token = await issue();
    expect(await use(token, foreign)).toEqual(missing);
    expect(await use(token)).toMatchObject({ ok: true });
    expect(await use(token)).toEqual(missing);
    token = await issue();
    expect(await use(token, owner, { body: { name: "other" } })).toMatchObject({
        error: { code: "invalid_request", confirmation: "scope_mismatch" },
        recovery: { hint: expect.stringMatching(/preview/i) },
    });
    expect(await use(token)).toEqual(missing);
    token = await issue();
    now += 50;
    expect(await use(token, foreign)).toEqual(missing);
    expect(await use(token)).toMatchObject({ error: { code: "invalid_request", confirmation: "expired" },
        recovery: { hint: expect.stringMatching(/preview/i) } });
    token = await issue();
    now += 50;
    const oldest = await issue();
    expect(await use(token)).toMatchObject({ error: { code: "invalid_request", confirmation: "expired" },
        recovery: { hint: expect.stringMatching(/preview/i) } });
    await issue();
    await issue(foreign);
    expect(await use(oldest)).toEqual(missing);
    expect(writesSent(fetch)).toBe(1);
});

it("MCP-19 exposes true and false only for parseable Last-Page", async () => {
    let value: string | undefined;
    const call = await session(wire(async () => Response.json([], { headers: value ? { "Last-Page": value } : {} })));
    for (value of [undefined, "invalid", "False", " TRUE "]) {
        const r = await call("clockify_api_tags_list");
        expect(r.ok).toBe(true);
        if (value === undefined || value === "invalid") expect(r.meta).not.toHaveProperty("lastPageHeader");
        else expect(r.meta.lastPageHeader).toBe(value.trim().toLowerCase() === "true");
    }
});

it("MCP-20 distinguishes empty, JSON null, JSON and binary, interpreting only empty capacity", async () => {
    let body: string | null = null;
    let media = "application/json";
    const call = await session(wire(async () => new Response(body, { headers: { "content-type": media } })));
    for (const [tool, args] of [
        ["clockify_api_scheduling_get_user_capacity", { path: { userId: id() }, query: { start: "2026-01-01T00:00:00Z", end: "2026-01-08T00:00:00Z" } }],
        ["clockify_api_invoice_payments_list", { path: { invoiceId: id() } }],
    ] as const) {
        for (body of [null, "null", "[]"]) {
            const r = await call(tool, args);
            expect(r.meta.bodyKind).toEqual(body === null ? "empty" : body === "null" ? "json_null" : "json");
            expect(r.data).toEqual(body === "[]" ? [] : null);
            expect(JSON.stringify(r.warnings ?? [])).toMatch(
                tool.includes("capacity") && body === null ? /no capacity/i : /^(?!.*no capacity)/i);
        }
    }
    media = "application/octet-stream";
    body = "bytes";
    expect((await call("clockify_api_tags_list")).meta.bodyKind).toBe("binary");
});

it.each(["lean", "full"])("MCP-25 follows recovery, confirmation and pagination on %s", async surface => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json([]));
    const call = await session(wire(fetch), surface);
    const tool = "clockify_entries_delete";
    const args = { timeEntryId: id() };
    const recovery = (await call("clockify_tools_write", { tool, arguments: args })).recovery;
    const entry = surface === "lean" ? "clockify_tools_write" : tool;
    expect(recovery.tool).toBe(entry);
    const preview = await call(recovery.tool, recovery.args);
    expect(preview.data.confirm_token).toBeTruthy();
    const [next] = preview.next;
    expect(next.tool).toBe(entry);
    expect(await call(next.tool, next.args)).toMatchObject({ ok: true });
    expect(writesSent(fetch)).toBe(1);
    const { data } = await call("clockify_sdk_snippet", { topic: "pagination", surface: "mcp" });
    expect(data.snippet).toContain(surface === "lean" ? "clockify_tools_read" : "Call clockify_tags_list");
});

it("MCP-26 preserves the SDK wait, except on ambiguous writes", async () => {
    let after: string | undefined;
    let ambiguous = false;
    const fetch = vi.fn(async () => {
        const rawResponse = new Response(null, { status: 429, headers: after ? { "Retry-After": after } : {} });
        if (ambiguous) Object.defineProperty(rawResponse, Symbol.for("@apet97/clockify115-sdk.ambiguousWrite"), { value: true });
        throw new ClockifyApiError({ statusCode: 429, rawResponse });
    });
    const call = await session({ workspaceId, client: { fetch } } as unknown as Context);
    for (after of [undefined, "invalid", "0", "2", "120", "9".repeat(308)]) {
        const r = await call("clockify_api_tags_list");
        if (!Number.isSafeInteger(Number(after))) expect(r.recovery).not.toHaveProperty("retryAfterSeconds");
        else expect(r.recovery.retryAfterSeconds).toBe(Number(after));
    }
    after = "120";
    ambiguous = true;
    const tool = "clockify_api_tags_create";
    const args = { body: { name: "tag" } };
    const preview = await call(tool, { ...args, dry_run: true });
    const r = await call(tool, { ...args, confirm_token: preview.data.confirm_token });
    expect(r.recovery).toMatchObject({ retryable: false, hint: expect.stringMatching(/read back/i) });
    expect(r.recovery).not.toHaveProperty("retryAfterSeconds");
});

it.each(["api-key", "oauth"] as const)("MCP-32 uses the %s HTTP credential source", async mode => {
    const fetch = vi.fn();
    if (mode === "api-key") fetch.mockResolvedValueOnce(Response.json({ id: id() }));
    fetch.mockResolvedValueOnce(Response.json({ message: "Denied" }, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    const publicUrl = new URL("https://localhost/mcp");
    const issuer = "https://issuer.example/";
    const service = createClockifyMcpHttpHandler(mode === "api-key"
        ? { mode, hostAllowlist: ["localhost"], logger() {} }
        : {
            publicUrl, hostAllowlist: ["localhost"], trustedIssuer: issuer, logger() {},
            oauthMetadata: { issuer, authorization_endpoint: issuer + "authorize",
                token_endpoint: issuer + "token", response_types_supported: ["code"] },
            verifier: { verifyAccessToken: async () => ({
                token: "", clientId: "client", resource: publicUrl,
                scopes: ["clockify:read"], expiresAt: Math.floor(Date.now() / 1000) + 300,
                extra: { clockifyPrincipal: { issuer, subject: "caller" } },
            }) },
            resolveContext: async () => wire(fetch),
        });
    closing.push(() => service.close());
    service.setReady(true);
    const version = "2026-07-28";
    const method = "tools/call";
    const name = "clockify_status";
    const reply = await service.fetch(new Request(publicUrl, {
        method: "POST", headers: { host: "localhost", ...(mode === "api-key"
            ? { "x-api-key": randomUUID(), "x-clockify-workspace-id": workspaceId }
            : { authorization: "Bearer " + randomUUID() }), "content-type": "application/json",
            accept: "application/json, text/event-stream", "mcp-protocol-version": version,
            "mcp-method": method, "mcp-name": name },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { name, arguments: {}, _meta: {
            "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {},
        } } }),
    }));
    const r = ((await reply.json()) as {
        result: { structuredContent: { error: { code: string }; recovery: { hint: string } } };
    }).result.structuredContent;
    expect(fetch).toHaveBeenCalledTimes(mode === "api-key" ? 2 : 1);
    expect(r.error.code).toBe("auth_or_permission");
    expect(r.recovery.hint).toMatch(mode === "api-key" ? /X-API-Key/i : /linked Clockify credential/i);
    expect(r.recovery.hint).not.toMatch(/restart|CLOCKIFY_API_KEY/i);
});

it.each(["decode", "read"])("MCP-34 preserves acknowledgement on %s failure only after a write", async kind => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(kind === "decode" ? "{" : new ReadableStream({
        start(controller) { controller.error(new Error("response stream broke")); },
    }), { status: 201, headers: { "content-type": "application/json" } }));
    const call = await session(wire(fetch));
    const tool = "clockify_api_tags_create";
    const args = { body: { name: "tag" } };
    const preview = await call(tool, { ...args, dry_run: true });
    const r = await call(tool, { ...args, confirm_token: preview.data.confirm_token });
    expect(r).toMatchObject({ ok: false, error: { code: "error", status: 201, stage: "applied_render_failed" },
        recovery: { retryable: false, hint: expect.stringMatching(/acknowledged.*read back/i) } });
    expect(writesSent(fetch)).toBe(1);
    expect((await call("clockify_api_tags_list")).error).not.toHaveProperty("stage");
});
