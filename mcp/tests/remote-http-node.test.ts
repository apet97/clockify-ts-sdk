import { randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { Agent, createServer, request } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";

import type { NodeServerResponseLike } from "@modelcontextprotocol/node";
import { type AuthInfo, OAuthError, OAuthErrorCode, type OAuthTokenVerifier } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadContext } from "../src/client.js";
import {
    createClockifyMcpHttpHandler,
    type AuthenticatedContextResolver,
    type RemoteLogEntry,
    toClockifyMcpNodeHandler,
} from "../src/http.js";

const PUBLIC_URL = new URL("https://mcp.example/mcp");
const ISSUER = "https://issuer.example/";
const AUTHORIZATION = "Bearer bearer-secret-value";

describe("Clockify MCP Node HTTP adapter", () => {
    let logs: RemoteLogEntry[];
    let verifier: OAuthTokenVerifier;
    let resolveContext: ReturnType<typeof vi.fn<AuthenticatedContextResolver>>;

    beforeEach(() => {
        logs = [];
        verifier = {
            async verifyAccessToken(token): Promise<AuthInfo> {
                if (token !== "bearer-secret-value") throw new OAuthError(OAuthErrorCode.InvalidToken, "invalid token");
                return {
                    token: "",
                    clientId: "client-1",
                    scopes: ["clockify:read"],
                    expiresAt: Math.floor(Date.now() / 1000) + 300,
                    resource: PUBLIC_URL,
                    extra: {
                        clockifyPrincipal: {
                            issuer: ISSUER,
                            subject: "private-subject",
                        },
                    },
                };
            },
        };
        resolveContext = vi.fn<AuthenticatedContextResolver>(async () => loadContext({}));
    });

    it("rejects an unverified API-key request before reading the Node body", async () => {
        const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
        const service = createClockifyMcpHttpHandler({ mode: "api-key", hostAllowlist: ["localhost"], logger() {} });
        const reads = vi.fn();
        try {
            service.setReady(true);
            const outgoing = new FakeNodeResponse();
            await toClockifyMcpNodeHandler(service)({
                method: "POST", url: "/mcp", headers: {
                    host: "localhost", "x-api-key": randomBytes(32).toString("hex"),
                    "x-clockify-workspace-id": randomBytes(12).toString("hex"),
                },
                async *[Symbol.asyncIterator]() { reads(); yield new Uint8Array(); },
            }, outgoing);
            expect(reads).not.toHaveBeenCalled();
            expect(outgoing.status).toBe(401);
        } finally { upstream.mockRestore(); await service.close(); }
    });

    it("carries a Node peer disconnect into the deferred API-key request", async () => {
        const handler = createClockifyMcpHttpHandler({ mode: "api-key", hostAllowlist: ["localhost"], logger() {} });
        const events = new EventEmitter();
        const outgoing = Object.assign(new FakeNodeResponse(), { on: events.on.bind(events) });
        let observed = false;
        const handle = vi.spyOn(handler, "fetchMcpPostBeforeBody").mockImplementation(async request => {
            events.emit("close");
            observed = request.signal.aborted;
            return new Response(null, { status: 499 });
        });
        try {
            await toClockifyMcpNodeHandler(handler)({
                method: "POST", url: "/mcp", headers: { host: "localhost" },
                async *[Symbol.asyncIterator]() { yield new Uint8Array(); },
            }, outgoing);
            expect(handle).toHaveBeenCalledOnce();
            expect(observed).toBe(true);
        } finally { await handler.close(); }
    });

    it("answers a stranger's unfinished OAuth request at once and keeps the slot for a colleague", async () => {
        const service = makeService();
        const nodeHandler = toClockifyMcpNodeHandler(service, undefined, 1_024, 1);
        const reads = vi.fn();
        const unfinished = (authorization: string) => ({
            method: "POST",
            url: "/mcp",
            headers: { host: "mcp.example", authorization, "content-type": "application/json" },
            async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
                reads();
                await new Promise<void>(() => {});
                yield new Uint8Array();
            },
        });
        const stranger = new FakeNodeResponse();
        await nodeHandler(unfinished("Bearer invented-token"), stranger);
        expect(stranger.status).toBe(401);
        expect(stranger.headers["www-authenticate"]).toContain("resource_metadata=");
        expect(reads).not.toHaveBeenCalled();
        expect(logs.at(-1)).toMatchObject({ failure: "auth_rejected" });

        const colleague = new FakeNodeResponse();
        await nodeHandler({
            ...unfinished(AUTHORIZATION),
            async *[Symbol.asyncIterator]() { yield new TextEncoder().encode("{"); },
        }, colleague);
        expect(colleague.status).toBe(400);
        expect(logs.at(-1)).toMatchObject({ auth: "accepted", failure: "malformed_json" });
        await service.close();
    });

    it("bounds Node chunked ingress independently of the portable handler limit", async () => {
        const service = makeService();
        const nodeHandler = toClockifyMcpNodeHandler(service, undefined, 64);
        let reads = 0;
        let finalized = false;
        const destroy = vi.fn();
        const incoming = {
            method: "POST",
            url: "/mcp",
            headers: {
                host: "mcp.example",
                authorization: AUTHORIZATION,
                "content-type": "application/json",
                "transfer-encoding": "chunked",
            },
            destroy,
            async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
                try {
                    reads += 1;
                    yield new Uint8Array(40);
                    reads += 1;
                    yield new Uint8Array(40);
                    reads += 1;
                    yield new Uint8Array(40);
                } finally {
                    finalized = true;
                }
            },
        };
        const outgoing = new FakeNodeResponse();
        let readsWhenAnswered = 0;
        vi.spyOn(outgoing, "end").mockImplementation(() => { readsWhenAnswered = reads; });

        await nodeHandler(incoming, outgoing);

        expect(outgoing.status).toBe(413);
        expect(readsWhenAnswered).toBe(2);
        await vi.waitFor(() => expect(destroy).toHaveBeenCalledOnce(), { timeout: 3_000 });
        await vi.waitFor(() => expect(finalized).toBe(true));
        expect(outgoing.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/u);
        expect(logs.at(-1)).toMatchObject({ failure: "request_too_large" });
        await service.close();
    });

    it("rejects a declared oversized Node body without reading it", async () => {
        const service = makeService({ bodyLimitBytes: 64 });
        const nodeHandler = toClockifyMcpNodeHandler(service, undefined, 64);
        let reads = 0;
        const destroy = vi.fn();
        const outgoing = new FakeNodeResponse();
        const incoming = {
            method: "POST",
            url: "/mcp",
            headers: {
                host: "mcp.example",
                "content-length": "65",
                "x-request-id": "declared-size-test",
            },
            destroy,
            async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
                reads += 1;
                yield new Uint8Array();
            },
        };

        await nodeHandler(incoming, outgoing);

        expect(outgoing.status).toBe(413);
        expect(outgoing.headers["x-request-id"]).toBe("declared-size-test");
        expect(reads).toBe(0);
        await vi.waitFor(() => expect(destroy).toHaveBeenCalledOnce(), { timeout: 3_000 });
        expect(logs.at(-1)).toMatchObject({ failure: "request_too_large" });
        await service.close();
    });

    it("preserves invalid Node ingress UTF-8 as a JSON parse error", async () => {
        const service = makeService();
        const nodeHandler = toClockifyMcpNodeHandler(service);
        const encoder = new TextEncoder();
        const body = new Uint8Array([
            ...encoder.encode('{"jsonrpc":"2.0","id":"'),
            0xff,
            ...encoder.encode('","method":"ping"}'),
        ]);
        const outgoing = new FakeNodeResponse();

        await nodeHandler(
            {
                method: "POST",
                url: "/mcp",
                headers: {
                    host: "mcp.example",
                    authorization: AUTHORIZATION,
                    "content-length": String(body.byteLength),
                    "content-type": "application/json",
                    "x-request-id": "invalid-utf8-test",
                },
                async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
                    yield body;
                },
            },
            outgoing,
        );

        expect(outgoing.status).toBe(400);
        expect(JSON.parse(outgoing.body)).toMatchObject({
            error: { code: -32700 },
        });
        expect(resolveContext).not.toHaveBeenCalled();
        expect(logs.at(-1)).toMatchObject({
            requestId: "invalid-utf8-test",
            failure: "malformed_json",
        });
        await service.close();
    });

    it.each([
        ["missing bearer", undefined, "application/json", 401, "auth_missing"],
        ["unsupported media", AUTHORIZATION, "text/plain", 415, "unsupported_media_type"],
    ])(
        "preserves Node auth and media ordering for invalid UTF-8: %s",
        async (_label, authorization, contentType, expectedStatus, expectedFailure) => {
            const service = makeService();
            const nodeHandler = toClockifyMcpNodeHandler(service);
            const outgoing = new FakeNodeResponse();
            const headers: Record<string, string> = {
                host: "mcp.example",
                "content-length": "1",
                "content-type": contentType,
                "x-request-id": `invalid-utf8-${expectedStatus}`,
            };
            if (authorization !== undefined) headers.authorization = authorization;

            await nodeHandler(
                {
                    method: "POST",
                    url: "/mcp",
                    headers,
                    async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
                        yield new Uint8Array([0xff]);
                    },
                },
                outgoing,
            );

            expect(outgoing.status).toBe(expectedStatus);
            if (expectedStatus === 401) {
                expect(outgoing.headers["www-authenticate"]).toContain(
                    'resource_metadata="https://mcp.example/.well-known/oauth-protected-resource/mcp"',
                );
            }
            expect(resolveContext).not.toHaveBeenCalled();
            expect(logs.at(-1)).toMatchObject({ failure: expectedFailure });
            await service.close();
        },
    );

    it("preflights Node Host and Origin before reading the body", async () => {
        const service = makeService();
        const nodeHandler = toClockifyMcpNodeHandler(service);
        for (const [headers, expectedFailure] of [
            [{ host: "untrusted.example" }, "invalid_host"],
            [{ host: "mcp.example", origin: "https://untrusted.example" }, "invalid_origin"],
        ] as const) {
            let reads = 0;
            const destroy = vi.fn();
            const outgoing = new FakeNodeResponse();
            const incoming = {
                method: "POST",
                url: "/mcp",
                headers,
                destroy,
                async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
                    reads += 1;
                    yield new TextEncoder().encode("{}");
                },
            };
            await nodeHandler(incoming, outgoing);
            expect(outgoing.status).toBe(403);
            expect(reads).toBe(0);
            await vi.waitFor(() => expect(destroy).toHaveBeenCalledOnce(), { timeout: 3_000 });
            expect(logs.at(-1)).toMatchObject({ failure: expectedFailure });
        }
        await service.close();
    });

    it("rejects Node MCP overload before reading another request body", async () => {
        const service = makeService();
        const nodeHandler = toClockifyMcpNodeHandler(service, undefined, 1_024, 1);
        let release!: () => void;
        let firstStarted!: () => void;
        const bodyReleased = new Promise<void>((resolve) => {
            release = resolve;
        });
        const started = new Promise<void>((resolve) => {
            firstStarted = resolve;
        });
        const first = nodeHandler(
            {
                method: "POST",
                url: "/mcp",
                headers: { host: "mcp.example", authorization: AUTHORIZATION, "content-type": "application/json" },
                async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
                    firstStarted();
                    await bodyReleased;
                    yield new TextEncoder().encode("{}");
                },
            },
            new FakeNodeResponse(),
        );
        await started;

        let reads = 0;
        const destroy = vi.fn();
        const overloaded = new FakeNodeResponse();
        const incoming = {
            method: "POST",
            url: "/mcp",
            headers: { host: "mcp.example" },
            destroy,
            async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
                reads += 1;
                yield new TextEncoder().encode("{}");
            },
        };
        await nodeHandler(incoming, overloaded);

        expect(overloaded.status).toBe(503);
        expect(overloaded.headers["retry-after"]).toBe("1");
        expect(overloaded.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/u);
        expect(reads).toBe(0);
        await vi.waitFor(() => expect(destroy).toHaveBeenCalledOnce(), { timeout: 3_000 });
        expect(logs.at(-1)).toMatchObject({
            route: "mcp",
            status: 503,
            auth: "not_applicable",
            failure: "overloaded",
        });
        release();
        await first;
        await service.close();
    });

    it("contains an aborted Node body read without rejecting or crashing", async () => {
        const service = makeService({ bodyLimitBytes: 64 });
        const onerror = vi.fn();
        const nodeHandler = toClockifyMcpNodeHandler(service, onerror, 64);
        const destroy = vi.fn();
        const incoming = {
            method: "POST",
            url: "/mcp",
            headers: {
                host: "mcp.example",
                authorization: AUTHORIZATION,
                "content-type": "application/json",
                "transfer-encoding": "chunked",
                "x-request-id": "abort-test",
            },
            destroy,
            async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
                yield new Uint8Array(8);
                throw new Error("peer aborted");
            },
        };
        const outgoing = new FakeNodeResponse();

        await expect(nodeHandler(incoming, outgoing)).resolves.toBeUndefined();

        expect(outgoing.status).toBe(400);
        expect(outgoing.headers["cache-control"]).toBe("no-store");
        expect(outgoing.headers["x-request-id"]).toBe("abort-test");
        expect(onerror).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(destroy).toHaveBeenCalledOnce(), { timeout: 3_000 });
        expect(logs.at(-1)).toMatchObject({
            requestId: "abort-test",
            status: 400,
            failure: "invalid_request",
        });
        await service.close();
    });

    it("finalizes a Node iterator that yields an unsupported chunk", async () => {
        const service = makeService({ bodyLimitBytes: 64 });
        const nodeHandler = toClockifyMcpNodeHandler(service, undefined, 64);
        let finalized = false;
        const destroy = vi.fn();
        const incoming = {
            method: "POST",
            url: "/mcp",
            headers: {
                host: "mcp.example",
                authorization: AUTHORIZATION,
                "content-type": "application/json",
                "transfer-encoding": "chunked",
            },
            destroy,
            async *[Symbol.asyncIterator](): AsyncGenerator {
                try {
                    yield 7;
                } finally {
                    finalized = true;
                }
            },
        };
        const outgoing = new FakeNodeResponse();

        await expect(nodeHandler(incoming, outgoing)).resolves.toBeUndefined();

        expect(outgoing.status).toBe(400);
        await vi.waitFor(() => expect(destroy).toHaveBeenCalledOnce(), { timeout: 3_000 });
        await vi.waitFor(() => expect(finalized).toBe(true));
        await service.close();
    });

    it("lets a client that still sends a refused body read why", async () => {
        const service = makeService();
        const nodeHandler = toClockifyMcpNodeHandler(service);
        const server = createServer((incoming, outgoing) => { void nodeHandler(incoming as Parameters<typeof nodeHandler>[0], outgoing); });
        try {
            await once(server.listen(0, "127.0.0.1"), "listening");
            const { port } = server.address() as AddressInfo;
            const agent = new Agent({ keepAlive: true });
            const post = (authorization: string, bytes: number, chunked = false) => new Promise<number | string>((resolve) => {
                const headers = {
                    host: "mcp.example", authorization, "content-type": "application/json", accept: "application/json, text/event-stream",
                    ...(chunked ? { "transfer-encoding": "chunked" } : { "content-length": bytes }),
                };
                const sending = request({ agent, host: "127.0.0.1", port, path: "/mcp", method: "POST", headers }, (answer) => {
                    answer.resume().once("end", () => { resolve(sending.reusedSocket ? `${answer.statusCode} on the old socket` : answer.statusCode ?? 0); });
                });
                sending.once("error", (error) => { resolve(String(error)); });
                sending.end(Buffer.alloc(bytes, 32));
            });
            const answers = async (authorization: string, bytes: number) => new Set(await Promise.all(Array.from({ length: 20 }, () => post(authorization, bytes))));
            expect(await answers(AUTHORIZATION, 4_096_000)).toEqual(new Set([413]));
            agent.destroy();
            expect(await answers("Bearer invented-token", 1_000_000)).toEqual(new Set([401]));
            agent.destroy();
            // A refused request that has arrived whole leaves its connection open for the next one.
            expect(await post("Bearer invented-token", 10)).toBe(401);
            await new Promise((resolve) => { setTimeout(resolve, 1_300); });
            expect(await post("Bearer invented-token", 10)).toBe("401 on the old socket");
            agent.destroy();
            // So does one that was refused in the middle of its body.
            expect(await post(AUTHORIZATION, 1_200_000, true)).toBe(413);
            expect(await post("Bearer invented-token", 10)).toBe("401 on the old socket");
            agent.destroy();
        } finally {
            server.closeAllConnections();
            server.close();
            await service.close();
        }
    });

    describe("a caller that stops reading a large answer", () => {
        const RESPONSE_STALL_MS = 300;
        const caller = randomBytes(32).toString("hex");
        const colleague = randomBytes(32).toString("hex");
        const large = "x".repeat(32 * 1024 * 1024);

        async function serve(use: (ask: (key: string) => Socket) => Promise<void>) {
            const service = createClockifyMcpHttpHandler({
                mode: "api-key", hostAllowlist: ["localhost"], maxConcurrentPerCaller: 1, logger: entry => { logs.push(entry); },
            });
            service.setReady(true);
            const post = service.fetchMcpPostBeforeBody.bind(service);
            // The real handler admits the caller. Its small answer is then replaced by one that no socket buffer holds.
            service.fetchMcpPostBeforeBody = async (...args) => {
                const answer = await post(...args);
                return answer.status === 200 ? new Response(large, { headers: answer.headers }) : answer;
            };
            const nodeHandler = toClockifyMcpNodeHandler(service, undefined, undefined, undefined, RESPONSE_STALL_MS);
            const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({}));
            const server = createServer((incoming, outgoing) => {
                void nodeHandler({ method: "POST", url: "/mcp", headers: incoming.headers,
                    [Symbol.asyncIterator]: () => incoming[Symbol.asyncIterator]() }, outgoing);
            });
            const sockets: Socket[] = [];
            try {
                await once(server.listen(0, "127.0.0.1"), "listening");
                const { port } = server.address() as AddressInfo;
                const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
                    protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
                await use(key => {
                    const socket = connect({ host: "127.0.0.1", port });
                    socket.on("error", () => {});
                    socket.write(`POST /mcp HTTP/1.1\r\nHost: localhost\r\nX-Api-Key: ${key}\r\n` +
                        `X-Clockify-Workspace-Id: ${"a".repeat(24)}\r\nContent-Type: application/json\r\n` +
                        `Accept: application/json, text/event-stream\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
                    sockets.push(socket);
                    return socket;
                });
            } finally {
                for (const socket of sockets) socket.destroy();
                server.closeAllConnections();
                server.close();
                upstream.mockRestore();
                await service.close();
            }
        }
        const statusLine = async (socket: Socket) => {
            const [first] = await once(socket, "data") as [Buffer];
            socket.pause();
            return first.toString("latin1").slice(9, 12);
        };

        it("holds only that caller's slot, and loses the connection when it reads nothing", async () => {
            await serve(async ask => {
                const stalled = ask(caller);
                expect(await statusLine(stalled)).toBe("200");
                expect(await statusLine(ask(caller))).toBe("429");
                expect(await statusLine(ask(colleague))).toBe("200");
                await vi.waitFor(async () => {
                    expect(await statusLine(ask(caller))).toBe("200");
                }, { timeout: 5_000, interval: 100 });
                stalled.resume();
                await once(stalled, "close");
                expect(stalled.bytesRead).toBeLessThan(large.length);
            });
        });

        it("gives a slow reader the whole answer", async () => {
            await serve(async ask => {
                const slow = ask(caller);
                slow.on("data", () => {
                    if (slow.bytesRead > large.length) return;
                    slow.pause();
                    setTimeout(() => slow.resume(), 2);
                });
                const started = performance.now();
                await vi.waitFor(() => { expect(slow.bytesRead).toBeGreaterThan(large.length); }, { timeout: 25_000, interval: 50 });
                expect(performance.now() - started).toBeGreaterThan(RESPONSE_STALL_MS);
            });
        });
    });

    it.each([
        ["POST", "/unknown", 404],
        ["PUT", "/mcp", 405],
        ["GET", "/healthz", 200],
        ["HEAD", "/healthz", 405],
    ])(
        "closes a body-bearing non-MCP socket for %s %s with %i",
        async (method, path, expectedStatus) => {
            const service = makeService();
            const nodeHandler = toClockifyMcpNodeHandler(service, undefined, 64);
            let handled: Promise<void> | undefined;
            let serverBytesRead = Number.POSITIVE_INFINITY;
            const server = createServer((incoming, outgoing) => {
                const method = incoming.method;
                if (method === undefined) {
                    outgoing.writeHead(400).end();
                    return;
                }
                const boundedRequest = {
                    method,
                    ...(incoming.url === undefined ? {} : { url: incoming.url }),
                    headers: incoming.headers,
                    destroy: () => incoming.destroy(),
                    [Symbol.asyncIterator]: () => incoming[Symbol.asyncIterator](),
                };
                handled = nodeHandler(boundedRequest, outgoing).finally(() => {
                    serverBytesRead = incoming.socket.bytesRead;
                });
            });
            await new Promise<void>((resolve, reject) => {
                server.once("error", reject);
                server.listen(0, "127.0.0.1", () => {
                    server.off("error", reject);
                    resolve();
                });
            });
            const address = server.address();
            if (address === null || typeof address === "string") {
                throw new Error("test server did not expose a TCP address");
            }
            const socket = connect({ host: "127.0.0.1", port: address.port });
            socket.setEncoding("utf8");
            let received = "";
            socket.on("data", (chunk: string) => {
                received += chunk;
            });
            socket.on("error", () => {
            });

            try {
                await once(socket, "connect");
                socket.write(
                    `${method} ${path} HTTP/1.1\r\nHost: mcp.example\r\nContent-Length: 2097152\r\nConnection: keep-alive\r\n\r\n`,
                );
                await Promise.race([
                    new Promise<void>((resolve) => socket.once("close", resolve)),
                    new Promise<never>((_, reject) => {
                        setTimeout(() => reject(new Error("rejected socket stayed open")), 1_000);
                    }),
                ]);
                if (handled === undefined) {
                    throw new Error("test request never reached the Node handler");
                }
                await handled;

                expect(received).toContain(`HTTP/1.1 ${expectedStatus}`);
                expect(received).toMatch(/\r\nconnection: close\r\n/iu);
                expect(serverBytesRead).toBeLessThan(1024 * 1024);
            } finally {
                socket.destroy();
                await new Promise<void>((resolve, reject) => {
                    server.close((error) => {
                        if (error) reject(error);
                        else resolve();
                    });
                });
                await service.close();
            }
        },
    );

    function makeService(
        overrides: Partial<
            Pick<Parameters<typeof createClockifyMcpHttpHandler>[0], "bodyLimitBytes">
        > = {},
    ) {
        const service = createClockifyMcpHttpHandler({
            verifier,
            resolveContext,
            publicUrl: PUBLIC_URL,
            hostAllowlist: ["mcp.example"],
            oauthMetadata: {
                issuer: ISSUER,
                authorization_endpoint: "https://issuer.example/authorize",
                token_endpoint: "https://issuer.example/token",
                response_types_supported: ["code"],
            },
            trustedIssuer: ISSUER,
            logger: (entry) => {
                logs.push(entry);
            },
            ...overrides,
        });
        service.setReady(true);
        return service;
    }
});

class FakeNodeResponse implements NodeServerResponseLike {
    status = 0;
    headers: Record<string, string> = {};
    destroyed = false;
    body = "";

    writeHead(statusCode: number, headers: Record<string, string> = {}): void {
        this.status = statusCode;
        this.headers = headers;
    }

    write(chunk?: unknown): boolean {
        if (typeof chunk === "string") this.body += chunk;
        else if (chunk instanceof Uint8Array) {
            this.body += new TextDecoder().decode(chunk);
        }
        return true;
    }

    end(chunk?: unknown): void {
        if (typeof chunk === "string") this.body += chunk;
        else if (chunk instanceof Uint8Array) {
            this.body += new TextDecoder().decode(chunk);
        }
    }

    on(): this {
        return this;
    }
}
