import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const LARGE = 16 * 1024 * 1024;

const mocks = vi.hoisted(() => ({
    poolEnd: vi.fn(async (): Promise<void> => undefined),
    /** Holds each accepted request in its handler, then gives it a large answer. */
    running: undefined as undefined | { entered: () => void; finish: Promise<void> },
}));

// The HTTP server, its handler and its sockets are real. Only PostgreSQL and the OAuth issuer are not.
vi.mock("../src/remote/postgres.js", () => ({
    PostgresPool: { fromEnvironment: async () => ({ end: mocks.poolEnd }) },
}));
vi.mock("../src/remote/crypto.js", () => ({ loadKeyringFile: async () => ({ activeId: "key-1" }) }));
vi.mock("../src/remote/encryption.js", () => ({
    PostgresEncryptionService: { create: () => ({ assertKeyCoverage: async () => {}, assertReadable: async () => {} }) },
}));
vi.mock("../src/remote/auth.js", () => ({
    HybridClockifyTokenVerifier: {
        create: async () => ({
            async verifyAccessToken(token: string): Promise<AuthInfo> {
                const { OAuthError, OAuthErrorCode } = await import("@modelcontextprotocol/server");
                if (token !== "accepted") throw new OAuthError(OAuthErrorCode.InvalidToken, "invalid token");
                return {
                    token: "", clientId: "client-1", scopes: ["clockify:read"], expiresAt: Math.floor(Date.now() / 1000) + 300,
                    resource: new URL("https://mcp.example/mcp"),
                    extra: { clockifyPrincipal: { issuer: "https://issuer.example/", subject: "subject-1" } },
                };
            },
        }),
    },
}));
vi.mock("../src/remote/context.js", async () => {
    const { loadContext } = await import("../src/client.js");
    return { createPostgresContextResolver: () => async () => loadContext({}) };
});
vi.mock("../src/remote/migrations.js", () => ({ migrateDatabase: async () => [], verifyDatabaseMigrations: async () => {} }));
vi.mock("../src/remote/confirmations.js", () => ({ pruneExpiredConfirmations: async () => 0 }));
vi.mock("../src/http.js", async (importOriginal) => {
    const original = await importOriginal<typeof HttpModule>();
    return {
        ...original,
        createClockifyMcpHttpHandler(options: Parameters<typeof original.createClockifyMcpHttpHandler>[0]) {
            const service = original.createClockifyMcpHttpHandler(options);
            const post = service.fetchMcpPostBeforeBody.bind(service);
            service.fetchMcpPostBeforeBody = async (...args) => {
                const answer = await post(...args);
                if (answer.status !== 200 || mocks.running === undefined) return answer;
                mocks.running.entered();
                await mocks.running.finish;
                return new Response("x".repeat(LARGE), { headers: answer.headers });
            };
            return service;
        },
    };
});

import { main } from "../src/http-main.js";
import type * as HttpModule from "../src/http.js";

const MODES = {
    "api-key": {
        env: {},
        host: (port: number) => `127.0.0.1:${port}`,
        accepted: `X-Api-Key: ${randomBytes(32).toString("hex")}\r\nX-Clockify-Workspace-Id: ${"a".repeat(24)}`,
        refused: "X-Api-Key: malformed",
    },
    oauth: {
        env: {
            CLOCKIFY_MCP_AUTH_MODE: "oauth",
            CLOCKIFY_MCP_PUBLIC_URL: "https://mcp.example/mcp",
            CLOCKIFY_MCP_OAUTH_ISSUER: "https://issuer.example/",
            CLOCKIFY_MCP_OAUTH_JWKS_URL: "https://issuer.example/jwks",
            CLOCKIFY_MCP_OAUTH_AUTHORIZATION_ENDPOINT: "https://issuer.example/authorize",
            CLOCKIFY_MCP_OAUTH_TOKEN_ENDPOINT: "https://issuer.example/token",
            CLOCKIFY_MCP_OAUTH_INTROSPECTION_URL: "https://issuer.example/introspect",
            CLOCKIFY_MCP_OAUTH_JWT_ALGORITHMS: "RS256",
            CLOCKIFY_MCP_OAUTH_CLIENT_ID: "clockify-mcp",
            CLOCKIFY_MCP_OAUTH_CLIENT_SECRET_FILE: "/fixture/oauth-secret",
            CLOCKIFY_MCP_KEYRING_FILE: "/fixture/keyring",
        },
        host: () => "mcp.example",
        accepted: "Authorization: Bearer accepted",
        refused: "Authorization: Bearer invented",
    },
} as const;

describe.each(Object.keys(MODES) as (keyof typeof MODES)[])("SIGTERM in %s mode", (name) => {
    const mode = MODES[name];
    let port: number;
    let host: string;
    let sockets: Socket[];
    let log: string;
    let exit: ReturnType<typeof vi.spyOn>;
    let listeners: { SIGTERM: Set<NodeJS.SignalsListener>; SIGINT: Set<NodeJS.SignalsListener> };

    beforeEach(async () => {
        sockets = [];
        log = "";
        mocks.poolEnd.mockClear();
        mocks.running = undefined;
        listeners = { SIGTERM: new Set(process.listeners("SIGTERM")), SIGINT: new Set(process.listeners("SIGINT")) };
        vi.spyOn(process.stderr, "write").mockImplementation((line) => { log += String(line); return true; });
        exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
        vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({}));
        const probe = createServer().listen(0, "127.0.0.1");
        await once(probe, "listening");
        ({ port } = probe.address() as AddressInfo);
        await new Promise((resolve) => { probe.close(resolve); });
        host = mode.host(port);
        expect(await main([], { ...mode.env, CLOCKIFY_MCP_PORT: String(port) })).toBe(0);
    });

    afterEach(async () => {
        for (const socket of sockets) socket.destroy();
        await vi.waitFor(() => { expect(log).toContain('"phase":"stopped"'); }, { timeout: 5_000 });
        for (const signal of ["SIGTERM", "SIGINT"] as const) {
            for (const listener of process.listeners(signal)) if (!listeners[signal].has(listener)) process.off(signal, listener);
        }
        vi.restoreAllMocks();
    });

    async function open(text = ""): Promise<Socket> {
        const socket = connect({ host: "127.0.0.1", port });
        socket.on("error", () => {});
        sockets.push(socket);
        await once(socket, "connect");
        if (text) socket.write(text);
        // The server has seen the connection and what was sent on it.
        await new Promise((resolve) => { setTimeout(resolve, 50); });
        return socket;
    }

    const post = (credential: string, length: number) => `POST /mcp HTTP/1.1\r\nHost: ${host}\r\n${credential}\r\n` +
        `Content-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: ${length}\r\n\r\n`;

    async function refuseHalfABody(): Promise<Socket> {
        const socket = await open();
        socket.write(post(mode.refused, 100) + " ".repeat(50));
        const [answer] = await once(socket, "data") as [Buffer];
        expect(answer.toString()).toMatch(/^HTTP\/1\.1 401 /);
        return socket;
    }

    /** Milliseconds from now until the server has stopped. */
    async function stopped(): Promise<number> {
        const started = performance.now();
        await vi.waitFor(() => { expect(log).toContain('"phase":"stopped"'); }, { timeout: 4_000, interval: 20 });
        expect(log).not.toContain('"fatal"');
        expect(exit).not.toHaveBeenCalled();
        expect(mocks.poolEnd).toHaveBeenCalledTimes(name === "oauth" ? 1 : 0);
        return performance.now() - started;
    }

    it("stops soon when the rest of a refused body arrives during the drain", async () => {
        const socket = await refuseHalfABody();
        process.emit("SIGTERM");
        await new Promise((resolve) => { setTimeout(resolve, 200); });
        socket.write(" ".repeat(50));
        expect(await stopped()).toBeLessThan(3_000);
    });

    it.each(["GET /readyz", "POST /mcp"])("answers a header of %s that is completed during the drain, and stops soon", async (target) => {
        const socket = await open(`${target} HTTP/1.1\r\nHost: ${host}\r\n`);
        process.emit("SIGTERM");
        await new Promise((resolve) => { setTimeout(resolve, 200); });
        socket.write("Content-Length: 0\r\n\r\n");
        const [answer] = await once(socket, "data") as [Buffer];
        expect(answer.toString()).toMatch(/^HTTP\/1\.1 503 /);
        expect(await stopped()).toBeLessThan(3_000);
    });

    it.each([
        ["half a header", "GET /readyz HTTP/1.1\r\nHost: "],
        ["nothing", ""],
    ])("stops soon although a client has sent %s and stays connected", async (_what, text) => {
        await open(text);
        process.emit("SIGTERM");
        expect(await stopped()).toBeLessThan(3_000);
    });

    it("answers a running request whose body arrives late, and does not wait without an end for one that never arrives", async () => {
        const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
            protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
        const late = await open(post(mode.accepted, body.length) + body.slice(0, 20));
        await open(post(mode.accepted, body.length) + body.slice(0, 20));
        process.emit("SIGTERM");
        await new Promise((resolve) => { setTimeout(resolve, 3_000); });
        expect(log).not.toContain('"phase":"stopped"');
        late.write(body.slice(20));
        const [answer] = await once(late, "data") as [Buffer];
        expect(answer.toString()).toMatch(/^HTTP\/1\.1 200 /);
        expect(await stopped()).toBeLessThan(4_000);
    }, 15_000);

    it("gives a slow reader the whole answer of a running request, whatever the other connections do", async () => {
        let entered!: () => void;
        let finish!: () => void;
        const inHandler = new Promise<void>((resolve) => { entered = resolve; });
        mocks.running = { entered, finish: new Promise((resolve) => { finish = resolve; }) };
        const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
            protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
        const reader = await open(post(mode.accepted, body.length) + body);
        await inHandler;
        await open();
        await open("POST /mcp HTTP/1.1\r\n");
        await refuseHalfABody();
        let end = "";
        reader.on("data", (chunk: Buffer) => {
            end = (end + chunk.toString("latin1")).slice(-5);
            reader.pause();
            setTimeout(() => reader.resume(), 5);
        });
        process.emit("SIGTERM");
        // Longer than the server waits for connections without a request.
        await new Promise((resolve) => { setTimeout(resolve, 1_500); });
        expect(log).not.toContain('"phase":"stopped"');
        finish();
        await once(reader, "close");
        expect(reader.bytesRead).toBeGreaterThan(LARGE);
        expect(end).toBe("0\r\n\r\n");
        expect(await stopped()).toBeLessThan(3_000);
    }, 25_000);
});
