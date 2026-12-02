import { randomBytes } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import * as client from "../src/client.js";
import { apiKeyStrategy, type ApiKeyOptions } from "../src/http-auth.js";
import { withIngressRequestId } from "../src/http-context.js";
import { createClockifyMcpHttpHandler } from "../src/http.js";
import { ConfirmationTokenStore } from "../src/orchestration/confirmation.js";

const key = () => randomBytes(32).toString("hex");
const workspace = () => randomBytes(12).toString("hex");
const upstream = vi.fn<typeof fetch>();
const version = "2026-07-28";

interface RpcReply {
    result: {
        cacheScope: string;
        tools: Array<{ name: string }>;
        structuredContent: {
            ok: boolean;
            data: { confirm_token: string; matches: [{ entryPoint: string; tool: string }] };
            error: { message: string };
        };
    };
}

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

function service(options: Partial<ApiKeyOptions> = {}, logger = vi.fn()) {
    const handler = createClockifyMcpHttpHandler({
        mode: "api-key", hostAllowlist: ["localhost"], logger, ...options,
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

    it("returns workspace denials from the status and delegated tools without binding a preview", async () => {
        const logger = vi.fn();
        const handler = service({}, logger);
        const caller = key();
        const ws = workspace();
        const bound = vi.spyOn(ConfirmationTokenStore.prototype, "forBinding");
        upstream.mockImplementation(async (input, init) => {
            const req = new Request(input, init);
            expect(req.headers.get("x-api-key") === caller).toBe(true);
            if (new URL(req.url).pathname === "/api/v1/user") return Response.json({ id: workspace() });
            const status = new URL(req.url).pathname.endsWith("/tags") ? 404 : 403;
            return Response.json({ message: "Denied " + caller }, { status });
        });
        try {
            for (const [name, args, code] of [
                ["clockify_status", {}, "auth_or_permission"],
                ["clockify_tools_read", { tool: "clockify_tags_list", arguments: {} }, "not_found"],
            ] as const) {
                const response = await handler.fetch(request(caller, ws, "tools/call", { name, arguments: args }));
                expect(response.status).toBe(200);
                const body = await response.text();
                expect(body.includes(caller)).toBe(false);
                expect(JSON.parse(body).result.structuredContent).toMatchObject({ ok: false, error: { code } });
            }
            expect(bound).not.toHaveBeenCalled();
            expect(JSON.stringify(logger.mock.calls).includes(caller)).toBe(false);
        } finally { await handler.close(); }
    });

    it.each([[403, 503, "1"], [404, 503, "1"], [429, 429, "60"], [500, 503, "1"], [0, 503, "1"]])(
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

    it("shares a pending key read across workspaces, isolates keys and rechecks at TTL expiry", async () => {
        vi.useFakeTimers();
        const handler = service({ verificationTtlSeconds: 1 });
        const caller = key();
        const ws = workspace();
        try {
            const cancel = vi.fn();
            upstream.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })));
            const replies = await Promise.all(Array.from({ length: 4 }, () => handler.fetch(request(caller, workspace()))));
            expect(replies.map(r => r.status)).toEqual([200, 200, 200, 200]);
            expect(upstream).toHaveBeenCalledTimes(1);
            expect(cancel).toHaveBeenCalledOnce();
            const [input, init] = upstream.mock.calls[0]!;
            const verification = new Request(input, init);
            expect(verification.url).toBe("https://api.clockify.me/api/v1/user");
            expect(verification.method).toBe("GET");
            expect(verification.redirect).toBe("error");
            expect(verification.headers.get("x-api-key") === caller).toBe(true);
            await handler.fetch(request(caller, workspace()));
            await handler.fetch(request(key(), ws));
            vi.advanceTimersByTime(999);
            await handler.fetch(request(caller, ws));
            expect(upstream).toHaveBeenCalledTimes(2);
            vi.advanceTimersByTime(1);
            upstream.mockResolvedValueOnce(new Response(null, { status: 401 }));
            expect((await handler.fetch(request(caller, ws))).status).toBe(401);
            expect(upstream).toHaveBeenCalledTimes(3);
        } finally { await handler.close(); }
    });

    it("bounds verification independently while a stale caller can list tools", async () => {
        vi.useFakeTimers();
        const handler = service({ verificationTtlSeconds: 1 });
        const ws = workspace();
        const verified = key();
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        try {
            await handler.fetch(request(verified, ws));
            vi.advanceTimersByTime(1_000);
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

    it("admits stale reads during an outage but a revoked key cannot retrieve cached data", async () => {
        vi.useFakeTimers();
        const handler = service({ verificationTtlSeconds: 1 });
        const caller = key();
        const ws = workspace();
        let revoked = false;
        const dataReads: boolean[] = [];
        upstream.mockImplementation(async (input, init) => {
            const req = new Request(input, init);
            if (new URL(req.url).pathname === "/api/v1/user") {
                return new Response(null, { status: revoked ? 503 : 200 });
            }
            dataReads.push(req.headers.get("x-api-key") === caller);
            return revoked ? Response.json({}, { status: 401 }) : Response.json([{ name: "prior data" }]);
        });
        const read = () => handler.fetch(request(caller, ws, "tools/call", {
            name: "clockify_tools_read", arguments: { tool: "clockify_tags_list", arguments: {} },
        }));
        try {
            expect(await (await read()).text()).toContain("prior data");
            revoked = true;
            vi.advanceTimersByTime(1_000);
            const response = await read();
            expect(response.status).toBe(200);
            const body = await response.text();
            expect(body).not.toContain("prior data");
            expect(JSON.parse(body).result.structuredContent).toMatchObject({ ok: false, error: { code: "auth_or_permission" } });
            expect(dataReads).toEqual([true, true]);
        } finally { await handler.close(); }
    });

    it("bounds fallback at reply time and cancels grace immediately on a 401", async () => {
        vi.useFakeTimers();
        const handler = service({ verificationTtlSeconds: 1 });
        const caller = key();
        const list = async () => (await handler.fetch(request(caller, workspace()))).status;
        try {
            expect(await list()).toBe(200);
            vi.advanceTimersByTime(1_000);
            upstream.mockResolvedValueOnce(new Response(null, { status: 429 }));
            expect(await list()).toBe(200);
            vi.advanceTimersByTime(59_999);
            upstream.mockRejectedValueOnce(new Error("offline"));
            expect(await list()).toBe(200);
            upstream.mockImplementationOnce(async () => {
                vi.advanceTimersByTime(1);
                throw new Error("timeout");
            });
            expect(await list()).toBe(503);
            expect(await list()).toBe(200);
            vi.advanceTimersByTime(1_000);
            upstream.mockResolvedValueOnce(new Response(null, { status: 401 }));
            expect(await list()).toBe(401);
            vi.advanceTimersByTime(30_000);
            upstream.mockRejectedValueOnce(new Error("offline"));
            expect(await list()).toBe(503);
        } finally { await handler.close(); }
    });

    it("shares definitive 401s across workspaces until expiry or oldest-first eviction", async () => {
        vi.useFakeTimers();
        const handler = service({ verdictCacheEntries: 256 });
        const first = key();
        const second = key();
        upstream.mockImplementation(async () => new Response(null, { status: 401 }));
        const reject = async (caller: string) => {
            expect((await handler.fetch(request(caller, workspace()))).status).toBe(401);
        };
        try {
            await Promise.all([reject(first), reject(first)]);
            await reject(second);
            for (let i = 2; i < 257; i++) await reject(key());
            await reject(second);
            expect(upstream).toHaveBeenCalledTimes(257);
            await reject(first);
            expect(upstream).toHaveBeenCalledTimes(258);
            vi.advanceTimersByTime(29_999);
            await reject(first);
            expect(upstream).toHaveBeenCalledTimes(258);
            vi.advanceTimersByTime(1);
            upstream.mockResolvedValueOnce(Response.json({}));
            expect((await handler.fetch(request(first, workspace()))).status).toBe(200);
            expect(upstream).toHaveBeenCalledTimes(259);
        } finally { await handler.close(); }
    });

    it("evicts the oldest successful key at the hard cache cap", async () => {
        const strategy = apiKeyStrategy({ mode: "api-key", verdictCacheEntries: 256 });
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
            const list = await (await withReports("tools/list", {})).json() as RpcReply;
            expect(list.result.cacheScope).toBe("private");
            expect(list.result.tools.map((t: { name: string }) => t.name)).not.toContain("clockify_tags_list");
            expect(JSON.stringify(list.result.tools)).not.toMatch(/x-clockify-tool-categories/i);
            const search = await (await withReports("tools/call", {
                name: "clockify_tools_search", arguments: { query: "clockify_tags_list", limit: 1 },
            })).json() as RpcReply;
            const [match] = search.result.structuredContent.data.matches;
            expect(match.entryPoint).toBe("clockify_tools_read");
            expect(JSON.stringify(match)).not.toMatch(/x-clockify-tool-categories/i);
            upstream.mockResolvedValueOnce(Response.json([]));
            const read = await (await withReports("tools/call", { name: match.entryPoint,
                arguments: { tool: match.tool, arguments: {} },
            })).json() as RpcReply;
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

function previewClient(handler: ReturnType<typeof service>) {
    return async (caller: string, ws: string, tagId: string, token?: string) => {
        const response = await handler.fetch(request(caller, ws, "tools/call", {
            name: "clockify_tools_write", arguments: { tool: "clockify_tags_delete", arguments: {
                tagId, ...(token ? { confirm_token: token } : { dry_run: true }),
            } },
        }));
        expect(response.status).toBe(200);
        return ((await response.json()) as RpcReply).result.structuredContent;
    };
}

describe.each(["workspaces", "entries", "bytes"])("preview quotas under %s pressure", limit => {
    const ws = workspace();
    const caller = key();
    const victim = key();
    const holders = Array.from({ length: limit === "workspaces" ? 17 : 16 }, () => ({
        caller: limit === "workspaces" ? caller : key(),
        ws: limit === "workspaces" ? workspace() : ws,
    }));
    const id = limit === "bytes" ? "x".repeat(262_050) : workspace();
    const quota = limit === "bytes" ? 2 : 64;
    let handler: ReturnType<typeof service>;
    let write: ReturnType<typeof previewClient>;
    let oldest: string;
    let issued = 0;
    beforeAll(() => {
        vi.stubGlobal("fetch", async () => Response.json({}));
        handler = service();
        write = previewClient(handler);
    });
    afterAll(async () => { await handler.close(); vi.unstubAllGlobals(); });

    for (const holder of holders) {
        beforeAll(async () => {
            for (let i = 0; i < quota; i++) {
                const result = await write(holder.caller, holder.ws, id);
                if (result.ok) {
                    issued++;
                    oldest ??= result.data.confirm_token;
                } else {
                    expect(limit).toBe("workspaces");
                    expect(result.error.message).toContain("at capacity");
                }
            }
        });
    }

    it("admits a light key and preserves its scoped one-use preview during further writes", async () => {
        expect(issued).toBe(limit === "workspaces" ? 64 : 16 * quota);
        const preview = await write(victim, ws, id);
        expect(preview.ok).toBe(true);
        if (limit !== "workspaces") {
            const first = holders[0]!;
            const evicted = await write(first.caller, first.ws, id, oldest);
            expect(evicted.error.message).toMatch(/not issued.*expired/);
        }
        for (const holder of holders) await write(holder.caller, holder.ws, id);
        const token = preview.data.confirm_token;
        expect((await write(victim, workspace(), id, token)).error.message).toContain("not issued");
        expect((await write(victim, ws, id, token)).ok).toBe(true);
        expect((await write(victim, ws, id, token)).error.message).toContain("already used");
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

it("binds an exact API write preview to both caller and workspace", async () => {
    const handler = service(), caller = key(), ws = workspace(), tagId = workspace();
    const call = async (identity: string, pin: string, controls: object) => {
        const response = await handler.fetch(request(identity, pin, "tools/call", {
            name: "clockify_tools_write", arguments: { tool: "clockify_api_tags_delete", arguments: { path: {tagId}, ...controls } },
        }));
        return ((await response.json()) as RpcReply).result.structuredContent;
    };
    try {
        const preview = await call(caller, ws, {dry_run: true});
        expect(preview.ok).toBe(true);
        const controls = {confirm_token: preview.data.confirm_token};
        for (const [identity, pin] of [[key(), ws], [caller, workspace()], [key(), workspace()]] as const) {
            expect((await call(identity, pin, controls)).ok).toBe(false);
        }
        expect((await call(caller, ws, controls)).ok).toBe(true);
        expect((await call(caller, ws, controls)).ok).toBe(false);
    } finally { await handler.close(); }
});
