import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createClockifyClient, type CreateClockifyClientOptions } from "../create-client.js";
import {
    ClockifyConnectionError,
    ClockifyResponseDecodeError,
    classifyClockifyError,
    classifyWriteOutcome,
    promoteApiError,
} from "../errors.js";

// A transport failure must reach the caller classified, and a write's outcome
// must say whether the server can have applied it. Every case runs against a
// real loopback socket, so the error shapes are the ones Node's fetch produces.

const WORKSPACE = "workspace";
const servers: Server[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) {
        server.closeAllConnections();
        server.close();
    }
});

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

async function listen(server: Server): Promise<string> {
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return String((server.address() as AddressInfo).port);
}

async function serve(handler: Handler): Promise<{ environment: string; hits: () => number }> {
    let hits = 0;
    const port = await listen(createServer((request, response) => {
        hits++;
        handler(request, response);
    }));
    return { environment: `http://127.0.0.1:${port}`, hits: () => hits };
}

/** A 2xx status line and headers, part of the body, then the socket dies. */
const cutMidBody: Handler = (request, response) => {
    response.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
    response.write('{"id":"');
    setTimeout(() => request.socket.destroy(), 10);
};

async function closedPort(): Promise<string> {
    const server = createServer();
    const port = await listen(server);
    servers.splice(servers.indexOf(server), 1);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return port;
}

const client = (environment: string, options: Partial<CreateClockifyClientOptions> = {}) =>
    createClockifyClient({ apiKey: "k", environment, ...options } as CreateClockifyClientOptions);

const rejection = (promise: Promise<unknown>): Promise<unknown> =>
    promise.then(() => { throw new Error("expected a rejection"); }, (error: unknown) => error);

const createTag = (environment: string, options: Partial<CreateClockifyClientOptions> = {}, requestOptions = {}) =>
    rejection(client(environment, options).tags.create({ workspaceId: WORKSPACE, name: "t" }, requestOptions));

const policies: Record<string, Partial<CreateClockifyClientOptions>> = {
    "default retries": {},
    "a retry policy": { retryPolicy: { maxRetries: 1, initialDelayMs: 1 } },
};

describe("a 2xx whose connection drops while the body is read", () => {
    it("is retried for a GET within maxRetries, then surfaces as a connection error", async () => {
        const server = await serve(cutMidBody);
        const error = await rejection(client(server.environment, { maxRetries: 1 }).users.getCurrentUser());

        expect(server.hits()).toBe(2);
        expect(promoteApiError(error)).toBeInstanceOf(ClockifyConnectionError);
        expect(classifyClockifyError(error)).toMatchObject({ code: "connection_error", statusCode: 200 });
        expect((error as { rawResponse?: { status: number } }).rawResponse?.status).toBe(200);
        expect((error as { cause?: unknown }).cause).toBeInstanceOf(Error);
    }, 15_000);

    it.each(Object.keys(policies))("is sent once for a POST and reads as possibly committed, with %s", async (policy) => {
        const server = await serve(cutMidBody);
        const error = await createTag(server.environment, { maxRetries: 2, ...policies[policy] });

        expect(server.hits()).toBe(1);
        expect(classifyClockifyError(error)?.code).toBe("connection_error");
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it.each(Object.keys(policies))("is a connection error for a GET with %s", async (policy) => {
        const server = await serve(cutMidBody);
        const error = await rejection(client(server.environment, { maxRetries: 0, ...policies[policy] }).users.getCurrentUser());

        expect(classifyClockifyError(error)?.code).toBe("connection_error");
    });

    it("is a connection error, not invalid JSON, in strict decoding", async () => {
        const server = await serve(cutMidBody);
        const error = await createTag(server.environment, {}, { jsonDecoding: "strict" });

        expect(error).not.toBeInstanceOf(ClockifyResponseDecodeError);
        expect(classifyClockifyError(error)?.code).toBe("connection_error");
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });
});

describe("a fully read body that is not JSON", () => {
    const malformed: Handler = (_request, response) => {
        response.writeHead(200, { "content-type": "application/json" }).end("{not json");
    };

    it("still rejects as a decode error in strict decoding", async () => {
        const server = await serve(malformed);
        const error = await createTag(server.environment, {}, { jsonDecoding: "strict" });

        expect(error).toBeInstanceOf(ClockifyResponseDecodeError);
        expect(error).toMatchObject({ statusCode: 200, cause: expect.any(SyntaxError) });
        expect(server.hits()).toBe(1);
    });

    it("still resolves with the text in tolerant decoding", async () => {
        const server = await serve(malformed);
        await expect(client(server.environment).tags.create({ workspaceId: WORKSPACE, name: "t" })).resolves.toBe("{not json");
    });
});

describe("a connection that failed before anything was sent", () => {
    it("reads as definitely failed for a POST to a closed port", async () => {
        const error = await createTag(`http://127.0.0.1:${await closedPort()}`);

        expect(classifyClockifyError(error)?.code).toBe("connection_error");
        expect(classifyWriteOutcome(error)).toBe("definitely-failed");
    });

    it("reads as definitely failed for a POST to a TLS server whose certificate is refused", async (context) => {
        const dir = mkdtempSync(join(tmpdir(), "clockify-tls-"));
        try {
            try {
                execFileSync("openssl", [
                    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
                    "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"),
                ], { stdio: "ignore" });
            } catch {
                context.skip("openssl is not available to make a self-signed certificate");
            }
            let hits = 0;
            const port = await listen(createTlsServer(
                { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) },
                (_request, response) => { hits++; response.end("{}"); },
            ));
            const error = await createTag(`https://127.0.0.1:${port}`);

            expect(hits).toBe(0);
            expect(classifyClockifyError(error)?.code).toBe("connection_error");
            expect(classifyWriteOutcome(error)).toBe("definitely-failed");
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it.each([
        ["default retries", { maxRetries: 1, retryMutationMethods: true }],
        ["a retry policy", { retryPolicy: { maxRetries: 1, initialDelayMs: 1, retryableMethods: ["GET", "DELETE"] } }],
    ] as const)("stays possibly committed when an earlier attempt of the write was ambiguous, with %s", async (_label, options) => {
        let hits = 0;
        const server = createServer((_request, response) => {
            hits++;
            response.writeHead(503).end();
            server.close();
            server.closeAllConnections();
        });
        const port = await listen(server);
        const error = await rejection(client(`http://127.0.0.1:${port}`, options as Partial<CreateClockifyClientOptions>)
            .tags.delete({ workspaceId: WORKSPACE, tagId: "tag" }));

        expect(hits).toBe(1);
        expect(classifyClockifyError(error)?.code).toBe("connection_error");
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    }, 15_000);
});

describe("a connection reset", () => {
    it.each([
        ["before the status line", (request: IncomingMessage) => request.socket.resetAndDestroy()],
        ["after the headers", (request: IncomingMessage, response: ServerResponse) => {
            response.writeHead(200, { "content-type": "application/json", "content-length": "100" });
            response.write("{");
            setTimeout(() => request.socket.resetAndDestroy(), 10);
        }],
    ] as const)("%s stays possibly committed", async (_label, handler) => {
        const server = await serve(handler as Handler);
        const error = await createTag(server.environment);

        expect(server.hits()).toBe(1);
        expect(classifyClockifyError(error)?.code).toBe("connection_error");
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });
});

describe("a failure whose shape proves nothing", () => {
    it.each([
        ["a runtime with no error code", new TypeError("Network connection lost.")],
        ["a socket closed by the other side", new TypeError("fetch failed", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) })],
        ["a TLS renegotiation refused mid-response", new TypeError("fetch failed", { cause: Object.assign(new Error("renegotiation"), { code: "ERR_TLS_RENEGOTIATION_DISABLED" }) })],
    ])("stays possibly committed for %s", async (_label, cause) => {
        const fetch = async () => { throw cause; };
        const error = await createTag("http://127.0.0.1:1", { fetch: fetch as typeof globalThis.fetch, maxRetries: 0 });

        expect(classifyClockifyError(error)?.code).toBe("connection_error");
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });
});
