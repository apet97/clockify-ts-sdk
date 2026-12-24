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
import { ClockifyApiTimeoutError } from "../index.js";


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

const cutMidBody: Handler = (request, response) => {
    response.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
    response.write('{"id":"');
    setTimeout(() => request.socket.destroy(), 10);
};

function sequence(...handlers: Handler[]): Handler {
    let next = 0;
    return (request, response) => handlers[Math.min(next++, handlers.length - 1)]!(request, response);
}

const okBody: Handler = (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" }).end('{"id":"u"}');
};

const unavailable: Handler = (_request, response) => {
    response.writeHead(503, { "Retry-After": "0" }).end();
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

const budgets: Record<string, (maxRetries: number) => Partial<CreateClockifyClientOptions>> = {
    "default retries": (maxRetries) => ({ maxRetries }),
    "a retry policy": (maxRetries) => ({ retryPolicy: { maxRetries, initialDelayMs: 1 } }),
};

describe("a typed GET whose 2xx body is cut off", () => {
    it.each(Object.keys(budgets))("recovers when the next attempt succeeds, with %s", async (policy) => {
        const server = await serve(sequence(cutMidBody, okBody));

        await expect(client(server.environment, budgets[policy]!(1)).users.getCurrentUser()).resolves.toMatchObject({ id: "u" });
        expect(server.hits()).toBe(2);
    }, 15_000);

    it.each(Object.keys(budgets))("spends one retry budget on statuses and cut bodies alike, with %s", async (policy) => {
        const enough = await serve(sequence(unavailable, cutMidBody, okBody));
        await expect(client(enough.environment, budgets[policy]!(2)).users.getCurrentUser()).resolves.toMatchObject({ id: "u" });
        expect(enough.hits()).toBe(3);

        const spent = await serve(sequence(unavailable, cutMidBody, okBody));
        const error = await rejection(client(spent.environment, budgets[policy]!(1)).users.getCurrentUser());
        expect(spent.hits()).toBe(2);
        expect(classifyClockifyError(error)).toMatchObject({ code: "connection_error", statusCode: 200 });
    }, 20_000);

    it.each(Object.keys(budgets))("rejects with the last cut, status kept, once the budget is spent, with %s", async (policy) => {
        const server = await serve(cutMidBody);
        const error = await rejection(client(server.environment, budgets[policy]!(1)).users.getCurrentUser());

        expect(server.hits()).toBe(2);
        expect(promoteApiError(error)).toBeInstanceOf(ClockifyConnectionError);
        expect(classifyClockifyError(error)).toMatchObject({ code: "connection_error", statusCode: 200 });
        expect((error as { rawResponse?: { status: number } }).rawResponse?.status).toBe(200);
        expect((error as { cause?: unknown }).cause).toBeInstanceOf(Error);
    }, 15_000);

    it("leaves a body the SDK hands over as a stream unread, with a retry policy", async () => {
        const finish: Array<() => void> = [];
        const server = await serve((_request, response) => {
            response.writeHead(200, { "content-type": "application/pdf" });
            response.write("%PDF");
            finish.push(() => response.end("-1.7"));
        });
        const streaming = client(server.environment, budgets["a retry policy"]!(2));
        const pending = (call: Promise<unknown>) =>
            Promise.race([call, new Promise((resolve) => setTimeout(() => resolve("still reading the body"), 2_000))]);

        const exported = await pending(streaming.invoices.export({ workspaceId: WORKSPACE, invoiceId: "invoice", userLocale: "en" }));
        const fetched = await pending(streaming.fetch(`workspaces/${WORKSPACE}/invoices/invoice/export`));
        for (const end of finish) end();

        expect(exported).not.toBe("still reading the body");
        expect(fetched).not.toBe("still reading the body");
        await expect((exported as { text(): Promise<string> }).text()).resolves.toBe("%PDF-1.7");
        await expect((fetched as Response).text()).resolves.toBe("%PDF-1.7");
        expect(server.hits()).toBe(2);
    }, 15_000);
});

const mutationRetries: Record<string, Partial<CreateClockifyClientOptions>> = {
    "default retries": { maxRetries: 2, retryMutationMethods: true },
    "a retry policy": { retryPolicy: { maxRetries: 2, initialDelayMs: 1, retryableMethods: ["GET", "PUT", "DELETE"] } },
};
const writes = {
    PUT: (environment: string, options: Partial<CreateClockifyClientOptions>, requestOptions = {}) =>
        client(environment, options).tags.update({ workspaceId: WORKSPACE, tagId: "tag", name: "t" }, requestOptions),
    DELETE: (environment: string, options: Partial<CreateClockifyClientOptions>, requestOptions = {}) =>
        client(environment, options).tags.delete({ workspaceId: WORKSPACE, tagId: "tag" }, requestOptions),
};
/** A DELETE the model has no evidence that repeating is harmless (deleteRecurringAssignment), so it is never sent again. */
const unprovenDelete = (environment: string, options: Partial<CreateClockifyClientOptions>) =>
    client(environment, options).scheduling.deleteRecurring({ workspaceId: WORKSPACE, assignmentId: "assignment" });

describe("a write whose 2xx body is cut off", () => {
    it.each(Object.keys(writes).flatMap((method) => Object.keys(mutationRetries).map((policy) => [method, policy])))(
        "ends a %s after one dispatch even when mutation retries are on, with %s",
        async (method, policy) => {
            const server = await serve(sequence(cutMidBody, okBody));
            const error = await rejection(writes[method as keyof typeof writes](server.environment, mutationRetries[policy]!));

            expect(server.hits()).toBe(1);
            expect(promoteApiError(error)).toBeInstanceOf(ClockifyConnectionError);
            expect(classifyClockifyError(error)).toMatchObject({ code: "connection_error", statusCode: 200 });
            expect((error as { cause?: unknown }).cause).toBeInstanceOf(Error);
            expect(classifyWriteOutcome(error)).toBe("possibly-committed");
        },
    );
});

describe("a write answered 2xx whose attempt then runs out of time", () => {
    const answeredThenCut = () => sequence((request, response) => {
        response.writeHead(200, { "content-type": "application/json", "content-length": "400" });
        response.write('{"id":');
        setTimeout(() => request.socket.destroy(), 25);
    }, okBody);
    const answeredThenStalled = () => sequence((_request, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.write('{"id":');
    }, okBody);
    const layers: Record<string, [Partial<CreateClockifyClientOptions>, Record<string, unknown>]> = {
        "default retries": [mutationRetries["default retries"]!, {}],
        "a retry policy": [mutationRetries["a retry policy"]!, {}],
        "a retry policy and per-call retries": [mutationRetries["a retry policy"]!, { maxRetries: 1, retryMutationMethods: true }],
    };
    const cases = Object.keys(writes).flatMap((method) => Object.keys(layers).map((layer) => [method, layer]));
    const send = (method: string, environment: string, layer: string, options: Partial<CreateClockifyClientOptions>) => {
        const [clientOptions, requestOptions] = layers[layer]!;
        const merged = { ...clientOptions, timeoutInSeconds: 0.3, ...options } as Partial<CreateClockifyClientOptions>;
        return rejection(writes[method as keyof typeof writes](environment, merged, requestOptions));
    };
    const expectTerminalTimeout = (error: unknown) => {
        expect(error).toBeInstanceOf(ClockifyApiTimeoutError);
        expect(error).toMatchObject({ statusCode: 200 });
        expect(classifyClockifyError(error)).toMatchObject({ code: "connection_error", statusCode: 200 });
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    };

    it.each(cases)("ends a %s after one dispatch when the timeout fires while an afterResponse hook runs, with %s", async (method, layer) => {
        const server = await serve(answeredThenCut());
        let answers = 0;
        const hooks = {
            afterResponse: async () => {
                if (answers++ === 0) await new Promise((resolve) => setTimeout(resolve, 500));
            },
        };
        const error = await send(method!, server.environment, layer!, { hooks });

        expect(server.hits()).toBe(1);
        expectTerminalTimeout(error);
    }, 15_000);

    it.each(cases)("ends a %s after one dispatch when the timeout fires while its body is read, with %s", async (method, layer) => {
        const server = await serve(answeredThenStalled());
        const error = await send(method!, server.environment, layer!, {});

        expect(server.hits()).toBe(1);
        expectTerminalTimeout(error);
    }, 15_000);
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
        await expect(client(server.environment).tags.create({ workspaceId: WORKSPACE, name: "t" }, { jsonDecoding: "tolerant" }))
            .resolves.toBe("{not json");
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
});

describe("a DELETE with mutation retries enabled", () => {
    it.each(Object.entries(mutationRetries))("sends a measured-safe tag DELETE again after a 503, with %s", async (_, options) => {
        const server = await serve(sequence(unavailable, (_request, response) => {
            response.writeHead(204).end();
        }));
        await writes.DELETE(server.environment, options);

        expect(server.hits()).toBe(2);
    });

    it.each(Object.entries(mutationRetries))("keeps a 503 when the server closes after replying, with %s", async (_, options) => {
        const server = createServer((_request, response) => {
            response.writeHead(503, { Connection: "close" }).end();
            server.close();
        });
        const port = await listen(server);
        const error = await rejection(unprovenDelete("http://127.0.0.1:" + port, options));

        expect(error).toMatchObject({ statusCode: 503 });
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });

    it.each(Object.entries(mutationRetries))("stops on a frozen 503 without sending a second DELETE, with %s", async (_, options) => {
        const server = await serve(sequence(unavailable, (_request, response) => {
            response.writeHead(404).end();
        }));
        const hooks = { afterResponse: ({ response }: { response: Response }) => { Object.freeze(response); } };
        const error = await rejection(unprovenDelete(server.environment, { ...options, hooks }));

        expect(server.hits()).toBe(1);
        expect(error).toMatchObject({ statusCode: 503 });
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
        expect(classifyWriteOutcome(promoteApiError(error))).toBe("possibly-committed");
    });

    it.each(Object.entries(mutationRetries))("stops after a reset even when a hook freezes the error, with %s", async (_, options) => {
        const server = await serve(sequence((request) => request.socket.resetAndDestroy(), okBody));
        const hooks = { onError: ({ error }: { error: unknown }) => { Object.freeze(error); } };
        const error = await rejection(unprovenDelete(server.environment, { ...options, hooks }));

        expect(server.hits()).toBe(1);
        expect(classifyClockifyError(error)?.code).toBe("connection_error");
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
        expect(classifyWriteOutcome(promoteApiError(error))).toBe("possibly-committed");
    });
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

describe("a certificate check that failed before the request left", () => {
    it.each(["CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "CERT_UNTRUSTED"])("reads as definitely failed for Node's %s", async (code) => {
        const cause = new TypeError("fetch failed", { cause: Object.assign(new Error("certificate refused"), { code }) });
        const fetch = async () => { throw cause; };
        const error = await createTag("http://127.0.0.1:1", { fetch: fetch as typeof globalThis.fetch, maxRetries: 0 });

        expect(classifyWriteOutcome(error)).toBe("definitely-failed");
    });
});

describe("a failure whose shape proves nothing", () => {
    it.each([
        ["a runtime with no error code", new TypeError("Network connection lost.")],
        ["a socket closed by the other side", new TypeError("fetch failed", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) })],
        ["a TLS renegotiation refused mid-response", new TypeError("fetch failed", { cause: Object.assign(new Error("renegotiation"), { code: "ERR_TLS_RENEGOTIATION_DISABLED" }) })],
        ["an unrecognised code that starts like a certificate one", new TypeError("fetch failed", { cause: Object.assign(new Error("vendor state"), { code: "CERT_UNKNOWN_VENDOR_STATE" }) })],
    ])("stays possibly committed for %s", async (_label, cause) => {
        const fetch = async () => { throw cause; };
        const error = await createTag("http://127.0.0.1:1", { fetch: fetch as typeof globalThis.fetch, maxRetries: 0 });

        expect(classifyClockifyError(error)?.code).toBe("connection_error");
        expect(classifyWriteOutcome(error)).toBe("possibly-committed");
    });
});
