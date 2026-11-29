import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as client from "../src/client.js";
import { apiKeyStrategy, type ApiKeyOptions } from "../src/http-auth.js";
import { withIngressRequestId } from "../src/http-context.js";
import { createClockifyMcpHttpHandler } from "../src/http.js";
import { ConfirmationTokenStore } from "../src/orchestration/confirmation.js";

const key = () => randomBytes(32).toString("hex");
const workspace = () => randomBytes(12).toString("hex");
const upstream = vi.fn<typeof fetch>();
const version = "2026-07-28";

function request(credential: string, ws: string, method = "tools/list", params = {}) {
    return new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
            host: "localhost", "x-api-key": credential, "x-clockify-workspace-id": ws,
            "content-type": "application/json", accept: "application/json, text/event-stream",
            "mcp-protocol-version": version, "mcp-method": method,
            ...("name" in params ? { "mcp-name": String(params.name) } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {
            _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} },
            ...params,
        } }),
    });
}

function service(options: Partial<ApiKeyOptions> = {}) {
    const handler = createClockifyMcpHttpHandler({
        mode: "api-key", hostAllowlist: ["localhost"], logger() {}, ...options,
    });
    handler.setReady(true);
    return handler;
}

beforeEach(() => {
    upstream.mockReset().mockImplementation(async () => Response.json({}));
    vi.stubGlobal("fetch", upstream);
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe("verified API-key admission", () => {
    it("denies invented keys before listing or allocating a confirmation binding", async () => {
        const handler = service();
        const bound = vi.spyOn(ConfirmationTokenStore.prototype, "forBinding");
        const ws = workspace();
        const params = { name: "clockify_tools_write", arguments: {
            tool: "clockify_tags_delete", arguments: { tagId: workspace(), dry_run: true },
        } };
        upstream.mockImplementation(async () => new Response(null, { status: 401 }));
        try {
            for (const path of ["healthz", "readyz"]) {
                expect((await handler.fetch(new Request("http://localhost/" + path, { headers: { host: "localhost" } }))).status).toBe(200);
            }
            expect(upstream).not.toHaveBeenCalled();
            for (let i = 0; i < 17; i++) {
                const caller = key();
                const preview = await handler.fetch(request(caller, ws, "tools/call", params));
                expect(preview.status).toBe(401);
                expect(preview.headers.get("www-authenticate")).toBe('Bearer realm="clockify-mcp"');
                expect((await handler.fetch(request(caller, ws))).status).toBe(401);
            }
            expect(bound).not.toHaveBeenCalled();
            upstream.mockImplementation(async () => Response.json({}));
            const preview = await handler.fetch(request(key(), ws, "tools/call", params));
            expect(await preview.json()).toMatchObject({ result: { structuredContent: { ok: true, data: { confirm_token: expect.any(String) } } } });
        } finally { await handler.close(); }
    });

    it.each([[401, 401, null], [403, 403, null], [404, 403, null], [429, 429, "60"], [500, 503, "1"], [0, 503, "1"]])(
        "maps upstream %s without caching or forwarding private details", async (status, expected, retry) => {
            const handler = service();
            const caller = key();
            const ws = workspace();
            upstream.mockImplementationOnce(async () => {
                if (!status) throw new Error(caller);
                return new Response(caller, { status: Number(status), headers: { "retry-after": "123456" } });
            });
            try {
                const response = await handler.fetch(request(caller, ws));
                expect(response.status).toBe(expected);
                expect(response.headers.get("retry-after")).toBe(retry);
                expect(await response.text()).not.toContain(caller);
                expect((await handler.fetch(request(caller, ws))).status).toBe(200);
                expect(upstream).toHaveBeenCalledTimes(2);
            } finally { await handler.close(); }
        },
    );

    it("shares a pending workspace read, isolates pairs and rechecks at TTL expiry", async () => {
        vi.useFakeTimers();
        const handler = service({ verificationTtlSeconds: 1 });
        const caller = key();
        const ws = workspace();
        try {
            const replies = await Promise.all(Array.from({ length: 4 }, () => handler.fetch(request(caller, ws))));
            expect(replies.map(r => r.status)).toEqual([200, 200, 200, 200]);
            expect(upstream).toHaveBeenCalledTimes(1);
            const [input, init] = upstream.mock.calls[0]!;
            const verification = new Request(input, init);
            expect(verification.url).toBe("https://api.clockify.me/api/v1/workspaces/" + ws);
            expect(verification.method).toBe("GET");
            expect(verification.redirect).toBe("error");
            expect(verification.headers.get("x-api-key") === caller).toBe(true);
            await handler.fetch(request(caller, workspace()));
            await handler.fetch(request(key(), ws));
            vi.advanceTimersByTime(999);
            await handler.fetch(request(caller, ws));
            expect(upstream).toHaveBeenCalledTimes(3);
            vi.advanceTimersByTime(1);
            upstream.mockResolvedValueOnce(new Response(null, { status: 401 }));
            expect((await handler.fetch(request(caller, ws))).status).toBe(401);
            expect(upstream).toHaveBeenCalledTimes(4);
        } finally { await handler.close(); }
    });

    it("bounds verification independently while a cached caller can list tools", async () => {
        const handler = service();
        const ws = workspace();
        const verified = key();
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        try {
            await handler.fetch(request(verified, ws));
            upstream.mockImplementation(async () => { await gate; return Response.json({}); });
            const pending = Array.from({ length: 4 }, () => handler.fetch(request(key(), ws)));
            const busy = await handler.fetch(request(key(), ws));
            expect(busy.status).toBe(503);
            expect(busy.headers.get("retry-after")).toBe("1");
            expect(upstream).toHaveBeenCalledTimes(5);
            expect((await handler.fetch(request(verified, ws))).status).toBe(200);
            release();
            await Promise.all(pending);
        } finally { release(); await handler.close(); }
    });

    it("evicts the oldest successful binding at the hard cache cap", async () => {
        const strategy = apiKeyStrategy({ mode: "api-key" });
        const ws = workspace();
        const first = key();
        const second = key();
        async function admit(caller: string) {
            const admission = await strategy.prepare(request(caller, ws));
            if ("response" in admission) throw new Error("unexpected rejection");
            expect(await admission.authenticate()).not.toBeInstanceOf(Response);
            admission.release?.();
        }
        await admit(first);
        await admit(second);
        for (let i = 2; i < 257; i++) await admit(key());
        await admit(second);
        expect(upstream).toHaveBeenCalledTimes(257);
        await admit(first);
        expect(upstream).toHaveBeenCalledTimes(258);
    });

    it("bounds the probe deadline, releases the slot and retries after timeout", async () => {
        const handler = service();
        const caller = key();
        const ws = workspace();
        const timeout = vi.spyOn(AbortSignal, "timeout");
        const controller = new AbortController();
        timeout.mockReturnValueOnce(controller.signal);
        upstream.mockImplementationOnce(async (_url, init) => new Promise((_, reject) => {
            init!.signal!.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
        }));
        try {
            const pending = handler.fetch(request(caller, ws));
            await vi.waitFor(() => expect(upstream).toHaveBeenCalledOnce());
            expect(timeout).toHaveBeenCalledWith(5_000);
            controller.abort();
            const response = await pending;
            expect(response.status).toBe(503);
            expect(response.headers.get("retry-after")).toBe("1");
            expect((await handler.fetch(request(caller, ws))).status).toBe(200);
        } finally { controller.abort(); await handler.close(); }
    });

    it("propagates a valid Retry-After delay", async () => {
        const handler = service();
        upstream.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "7" } }));
        try {
            const response = await handler.fetch(request(key(), workspace()));
            expect(response.headers.get("retry-after")).toBe("7");
        } finally { await handler.close(); }
    });

    it("keeps hidden targets executable with the host's category header", async () => {
        const handler = service();
        const caller = key();
        const ws = workspace();
        function withReports(method: string, params: Record<string, unknown>) {
            const message = request(caller, ws, method, params);
            message.headers.set("x-clockify-tool-categories", "reports");
            return handler.fetch(message);
        }
        try {
            const list = await (await withReports("tools/list", {})).json();
            expect(list.result.cacheScope).toBe("private");
            expect(list.result.tools.map((t: { name: string }) => t.name)).not.toContain("clockify_tags_list");
            expect(JSON.stringify(list.result.tools)).not.toMatch(/x-clockify-tool-categories/i);
            const search = await (await withReports("tools/call", {
                name: "clockify_tools_search", arguments: { query: "clockify_tags_list", limit: 1 },
            })).json();
            const [match] = search.result.structuredContent.data.matches;
            expect(match.entryPoint).toBe("clockify_tools_read");
            expect(JSON.stringify(match)).not.toMatch(/x-clockify-tool-categories/i);
            upstream.mockResolvedValueOnce(Response.json([]));
            const read = await (await withReports("tools/call", { name: match.entryPoint,
                arguments: { tool: match.tool, arguments: {} },
            })).json();
            expect(read.result.structuredContent).toMatchObject({ ok: true, action: "clockify_tags_list", data: [] });
        } finally { await handler.close(); }
    });

    it("releases a pending legacy JSON call when its client disconnects", async () => {
        const handler = service({ maxConcurrentPerCaller: 1 });
        const caller = key();
        const ws = workspace();
        const controller = new AbortController();
        let finish!: (response: Response) => void;
        const held = new Promise<Response>(resolve => { finish = resolve; });
        try {
            await handler.fetch(request(caller, ws));
            upstream.mockImplementationOnce(() => held);
            const pending = handler.fetch(new Request("http://localhost/mcp", {
                method: "POST", signal: controller.signal, headers: {
                    host: "localhost", "x-api-key": caller, "x-clockify-workspace-id": ws,
                    "content-type": "application/json", accept: "application/json, text/event-stream",
                },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
                    name: "clockify_tools_read", arguments: { tool: "clockify_tags_list" },
                } }),
            }));
            await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(2));
            controller.abort();
            await vi.waitFor(async () => expect((await handler.fetch(request(caller, ws))).status).toBe(200));
            expect((await pending).status).toBe(499);
        } finally { finish(Response.json([])); await handler.close(); }
    });

    it("refuses subscriptions in-band with a finite JSON response", async () => {
        const handler = service();
        try {
            const response = await handler.fetch(request(key(), workspace(), "subscriptions/listen", { notifications: { toolsListChanged: true } }));
            expect(response.headers.get("content-type")).toContain("application/json");
            expect(await response.json()).toMatchObject({ error: { message: "Subscription limit reached" } });
        } finally { await handler.close(); }
    });
});

async function authenticated(caller: string) {
    const strategy = apiKeyStrategy({ mode: "api-key" });
    const admission = await strategy.prepare(request(caller, workspace()));
    if ("response" in admission) throw new Error("unexpected rejection");
    const result = await admission.authenticate();
    if (result instanceof Response) throw new Error("unexpected rejection");
    return result;
}

it("cancels an unexpected SSE response without reading its body", async () => {
    const auth = await authenticated(key());
    const cancel = vi.fn();
    const stream = new ReadableStream({ cancel });
    const response = new Response(stream, { headers: { "content-type": "Text/Event-Stream; charset=utf-8" } });
    const read = vi.spyOn(response, "text").mockRejectedValue(new Error("read open stream"));
    const safe = await auth.protectResponse!(response);
    expect(read).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled();
    expect(safe.status).toBe(503);
});

it("accepts a malformed URL escape while guarding raw and encoded credentials", async () => {
    const caller = key();
    const auth = await authenticated(caller);
    const create = vi.spyOn(client, "createContext");
    await auth.resolveContext(withIngressRequestId(auth.info, "test"));
    const outbound = create.mock.calls[0]![0].fetch!;
    await outbound("https://example.invalid/%zz");
    for (const encoded of [caller, "%"+caller.charCodeAt(0).toString(16)+caller.slice(1)]) {
        expect(() => outbound("https://example.invalid/%zz/" + encoded)).toThrow(/credential/);
    }
});
