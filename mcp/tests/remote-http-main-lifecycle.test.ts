import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface PoolHooks {
    onIdleClientError: () => void;
    onPoolPressure: (pressure: {
        totalConnections: number;
        idleConnections: number;
        waitingRequests: number;
        maxConnections: number;
    }) => void;
}

type RequestListener = (request: RequestFixture, response: ResponseFixture) => void;
type EventListener = (...args: unknown[]) => void;

interface RequestFixture {
    method?: string;
    url?: string;
    headers: Readonly<Record<string, string>>;
    pause: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    [Symbol.asyncIterator]: () => AsyncIterator<Uint8Array>;
}

interface ResponseFixture {
    destroyed: boolean;
    writeHead: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => ({
    assertKeyCoverage: vi.fn(async (): Promise<void> => undefined),
    assertReadable: vi.fn(async (): Promise<void> => undefined),
    createContextResolver: vi.fn(),
    createHandler: vi.fn(),
    createServer: vi.fn<(listener: unknown) => unknown>(),
    createVerifier: vi.fn(),
    fromEnvironment: vi.fn(),
    loadKeyringFile: vi.fn(),
    migrateDatabase: vi.fn(async (): Promise<readonly string[]> => []),
    nodeHandler: vi.fn(async (): Promise<void> => undefined),
    poolEnd: vi.fn(async (): Promise<void> => undefined),
    pruneExpiredConfirmations: vi.fn(async (): Promise<number> => 0),
    serviceClose: vi.fn(async (): Promise<void> => undefined),
    serviceSetReady: vi.fn(),
    toNodeHandler: vi.fn(),
    verifyDatabaseMigrations: vi.fn(async (): Promise<void> => undefined),
}));

vi.mock("node:http", () => ({ createServer: mocks.createServer }));

vi.mock("../src/remote/postgres.js", () => ({
    PostgresPool: { fromEnvironment: mocks.fromEnvironment },
}));

vi.mock("../src/remote/crypto.js", () => ({
    loadKeyringFile: mocks.loadKeyringFile,
}));

vi.mock("../src/remote/encryption.js", () => ({
    PostgresEncryptionService: {
        create: () => ({ assertKeyCoverage: mocks.assertKeyCoverage, assertReadable: mocks.assertReadable }),
    },
}));

vi.mock("../src/remote/auth.js", () => ({
    HybridClockifyTokenVerifier: { create: mocks.createVerifier },
}));

vi.mock("../src/remote/context.js", () => ({
    createPostgresContextResolver: mocks.createContextResolver,
}));

vi.mock("../src/http.js", () => ({
    createClockifyMcpHttpHandler: mocks.createHandler,
    toClockifyMcpNodeHandler: mocks.toNodeHandler,
}));

vi.mock("../src/remote/migrations.js", () => ({
    migrateDatabase: mocks.migrateDatabase,
    verifyDatabaseMigrations: mocks.verifyDatabaseMigrations,
}));

vi.mock("../src/remote/confirmations.js", () => ({
    pruneExpiredConfirmations: mocks.pruneExpiredConfirmations,
}));

import { main } from "../src/http-main.js";

const BASE_ENV: NodeJS.ProcessEnv = {
    CLOCKIFY_MCP_AUTH_MODE: "oauth",
    CLOCKIFY_MCP_PUBLIC_URL: "https://mcp.example/mcp",
    CLOCKIFY_MCP_OAUTH_ISSUER: "https://issuer.example/",
    CLOCKIFY_MCP_OAUTH_JWKS_URL: "https://issuer.example/jwks",
    CLOCKIFY_MCP_OAUTH_AUTHORIZATION_ENDPOINT: "https://issuer.example/authorize",
    CLOCKIFY_MCP_OAUTH_TOKEN_ENDPOINT: "https://issuer.example/token",
    CLOCKIFY_MCP_OAUTH_INTROSPECTION_URL: "https://issuer.example/introspect",
    CLOCKIFY_MCP_OAUTH_JWT_ALGORITHMS: "RS256,ES256,RS256",
    CLOCKIFY_MCP_OAUTH_CLIENT_ID: "clockify-mcp",
    CLOCKIFY_MCP_OAUTH_CLIENT_SECRET_FILE: "/fixture/oauth-secret",
    CLOCKIFY_MCP_KEYRING_FILE: "/fixture/keyring",
    CLOCKIFY_MCP_BIND_HOST: "127.0.0.2",
    CLOCKIFY_MCP_PORT: "43123",
    CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS: "42",
    CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS: "17",
    CLOCKIFY_MCP_TOOLS: "lean,time,billing",
};

describe("remote HTTP binary lifecycle", () => {
    let stderr: ReturnType<typeof vi.spyOn>;
    let stdout: ReturnType<typeof vi.spyOn>;
    let fakeServer: ReturnType<typeof createFakeServer>;
    let poolHooks: PoolHooks | undefined;
    let requestListener: RequestListener | undefined;
    let previousExitCode: number | string | null | undefined;
    let originalSigtermListeners: Set<NodeJS.SignalsListener>;
    let originalSigintListeners: Set<NodeJS.SignalsListener>;

    beforeEach(() => {
        vi.clearAllMocks();
        previousExitCode = process.exitCode;
        process.exitCode = undefined;
        originalSigtermListeners = new Set(process.listeners("SIGTERM"));
        originalSigintListeners = new Set(process.listeners("SIGINT"));
        fakeServer = createFakeServer();
        poolHooks = undefined;
        requestListener = undefined;
        mocks.createServer.mockImplementation((listener) => {
            requestListener = listener as RequestListener;
            return fakeServer.server;
        });
        mocks.fromEnvironment.mockImplementation(
            async (_env: NodeJS.ProcessEnv, hooks: PoolHooks) => {
                poolHooks = hooks;
                return { end: mocks.poolEnd };
            },
        );
        mocks.loadKeyringFile.mockResolvedValue({ activeId: "key-1" });
        mocks.createVerifier.mockResolvedValue({ verify: vi.fn() });
        mocks.createContextResolver.mockReturnValue(vi.fn());
        mocks.createHandler.mockReturnValue({
            setReady: mocks.serviceSetReady,
            close: mocks.serviceClose,
        });
        mocks.toNodeHandler.mockReturnValue(mocks.nodeHandler);
        stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    });

    afterEach(() => {
        removeAddedListeners("SIGTERM", originalSigtermListeners);
        removeAddedListeners("SIGINT", originalSigintListeners);
        process.exitCode = previousExitCode;
        stdout.mockRestore();
        stderr.mockRestore();
    });

    it.each(["PGHOST", "PGUSER", "PGUNRECOGNIZED", "DATABASE_URL"])(
        "ignores ambient %s in API-key mode", async name => {
            expect(await main([], { [name]: "unused" })).toBe(0);
            expect(mocks.fromEnvironment).not.toHaveBeenCalled();
        },
    );

    it.each([
        "AUTH_MODE", "BIND_HOST", "PORT", "HOST_ALLOWLIST", "ORIGIN_ALLOWLIST",
        "TOOLS", "WORKSPACE_ID", "CLOCKIFY_TIMEOUT_SECONDS",
        "MAX_CONCURRENT_REQUESTS", "MAX_CONCURRENT_PER_CALLER", "VERIFICATION_TTL_SECONDS",
    ])("defaults blank CLOCKIFY_MCP_%s", async suffix => {
        const name = "CLOCKIFY_MCP_" + suffix;
        for (const value of [undefined, "", "   "]) {
            expect(await main([], { [name]: value })).toBe(0);
        }
        const [unset, empty, whitespace] = mocks.createHandler.mock.calls;
        expect(empty).toEqual(unset);
        expect(whitespace).toEqual(unset);
    });

    it.each([["  ", undefined], ["42", 42]])("passes CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS=%j on as %s", async (value, limit) => {
        const env = { CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS: value };
        expect(await main([], env)).toBe(0);
        expect(mocks.createHandler.mock.lastCall?.[0].timeoutInSeconds).toBe(limit);
        expect(await main([], { ...BASE_ENV, ...env })).toBe(0);
        expect(mocks.createContextResolver.mock.lastCall?.[0].clockifyTimeoutSeconds).toBe(limit);
    });

    it.each([
        ["full", "all"], ["lean,billing", new Set(["invoices", "expenses"])],
    ])("uses the stdio selector for %s on HTTP", async (surface, expected) => {
        expect(await main([], { CLOCKIFY_MCP_TOOLS: String(surface) })).toBe(0);
        expect(mocks.createHandler.mock.calls[0]?.[0].defaultToolCategories).toEqual(expected);
    });

    it.each([
        ["api-key", {}], ["oauth", BASE_ENV],
    ])("passes CLOCKIFY_MCP_READ_ONLY and CLOCKIFY_MCP_UNATTENDED on in %s mode", async (mode, env) => {
        expect(await main([], { ...env })).toBe(0);
        expect(await main([], { ...env, CLOCKIFY_MCP_READ_ONLY: "true" })).toBe(0);
        expect(await main([], { ...env, CLOCKIFY_MCP_UNATTENDED: "true" })).toBe(0);
        expect(mocks.createHandler.mock.calls.map(([options]) => [options.readOnly, options.unattended])).toEqual([[false, false], [true, false], [false, true]]);
        // The published issuer metadata names the scopes that the service can use.
        if (mode === "oauth") {
            expect(mocks.createHandler.mock.calls.slice(0, 2).map(([options]) => options.oauthMetadata.scopes_supported))
                .toEqual([["clockify:read", "clockify:write", "clockify:admin"], ["clockify:read"]]);
        }
    });

    it.each([
        ["api-key", ""], ["api-key", "  "], ["api-key", "maybe"], ["oauth", ""], ["oauth", "  "],
    ])("does not start in %s mode with CLOCKIFY_MCP_READ_ONLY=%j", async (mode, value) => {
        const env = mode === "oauth" ? BASE_ENV : {};
        expect(await main([], { ...env, CLOCKIFY_MCP_READ_ONLY: value })).toBe(1);
        expect(mocks.createHandler).not.toHaveBeenCalled();
    });

    it.each(["CLOCKIFY_MCP_MIGRATION_MODE", "PGHOST", "PGUSER", "PGDATABASE", "PGPORT",
        "PGSSLMODE", "PGPASSFILE", "CLOCKIFY_MCP_DATABASE_URL_FILE", "CLOCKIFY_MCP_DATABASE_CA_FILE"])(
        "uses OAuth defaults for empty or whitespace %s", async name => {
            for (const value of ["", "  "]) {
                expect(await main([], { ...BASE_ENV, [name]: value })).toBe(0);
                expect(mocks.fromEnvironment.mock.lastCall?.[0][name]).toBeUndefined();
                expect(mocks.migrateDatabase).toHaveBeenCalled();
            }
        },
    );

    it("starts in apply mode, bounds requests, reports dependencies, and drains on signal", async () => {
        await expect(main([], BASE_ENV)).resolves.toBe(0);

        expect(mocks.fromEnvironment).toHaveBeenCalledWith(BASE_ENV, {
            onIdleClientError: expect.any(Function),
            onPoolPressure: expect.any(Function),
        });
        expect(mocks.loadKeyringFile).toHaveBeenCalledWith("/fixture/keyring");
        expect(mocks.createVerifier).toHaveBeenCalledWith({
            issuer: "https://issuer.example/",
            resource: new URL("https://mcp.example/mcp"),
            jwt: {
                jwksUrl: new URL("https://issuer.example/jwks"),
                algorithms: ["RS256", "ES256"],
            },
            opaque: {
                introspectionUrl: new URL("https://issuer.example/introspect"),
                clientId: "clockify-mcp",
                clientSecretFile: "/fixture/oauth-secret",
            },
        });
        expect(mocks.createContextResolver).toHaveBeenCalledWith({
            pool: { end: mocks.poolEnd },
            keyring: { activeId: "key-1" },
            issuer: "https://issuer.example/",
            clockifyTimeoutSeconds: 42,
        });
        expect(mocks.createHandler).toHaveBeenCalledWith(
            expect.objectContaining({
                publicUrl: new URL("https://mcp.example/mcp"),
                hostAllowlist: ["mcp.example"],
                originAllowlist: [],
                trustedIssuer: "https://issuer.example/",
                maxConcurrentMcpRequests: 17,
                defaultToolCategories: new Set([
                    "entries",
                    "timer",
                    "approvals",
                    "invoices",
                    "expenses",
                ]),
            }),
        );
        expect(mocks.toNodeHandler).toHaveBeenCalledWith(
            expect.any(Object),
            expect.any(Function),
            undefined,
            17,
        );
        expect(fakeServer.listen).toHaveBeenCalledWith(
            43_123,
            "127.0.0.2",
            expect.any(Function),
        );
        expect(fakeServer.server).toEqual(
            expect.objectContaining({
                requestTimeout: 30_000,
                headersTimeout: 15_000,
                keepAliveTimeout: 125_000,
                maxHeadersCount: 100,
                maxRequestsPerSocket: 1_000,
            }),
        );
        expect(mocks.migrateDatabase).toHaveBeenCalledWith({ end: mocks.poolEnd });
        expect(mocks.verifyDatabaseMigrations).not.toHaveBeenCalled();
        expect(mocks.assertReadable).toHaveBeenCalledOnce();
        expect(mocks.serviceSetReady).toHaveBeenLastCalledWith(true);
        expect(jsonLines(stderr).slice(0, 4)).toEqual([
            { event: "service_lifecycle", phase: "starting" },
            { event: "service_lifecycle", phase: "migrating" },
            { event: "service_lifecycle", phase: "validating_encryption" },
            { event: "service_lifecycle", phase: "ready" },
        ]);

        poolHooks?.onIdleClientError();
        poolHooks?.onPoolPressure({
            totalConnections: 10,
            idleConnections: 1,
            waitingRequests: 4,
            maxConnections: 10,
        });
        expect(jsonLines(stderr)).toContainEqual({
            event: "service_dependency",
            dependency: "postgresql",
            outcome: "idle_client_error",
        });
        expect(jsonLines(stderr)).toContainEqual({
            event: "service_dependency",
            dependency: "postgresql",
            outcome: "pool_pressure",
            totalConnections: 10,
            idleConnections: 1,
            waitingRequests: 4,
            maxConnections: 10,
        });

        await exerciseRequestBoundary(requestListener, mocks.nodeHandler);
        expect(mocks.nodeHandler).toHaveBeenCalledOnce();

        process.emit("SIGTERM");
        await vi.waitFor(() => expect(mocks.poolEnd).toHaveBeenCalledOnce());

        expect(mocks.serviceSetReady).toHaveBeenLastCalledWith(false);
        expect(fakeServer.closeIdleConnections).toHaveBeenCalledTimes(2);
        expect(fakeServer.close).toHaveBeenCalledOnce();
        expect(fakeServer.closeAllConnections).toHaveBeenCalledOnce();
        expect(mocks.serviceClose).toHaveBeenCalledOnce();
        expect(jsonLines(stderr)).toContainEqual({
            event: "service_lifecycle",
            phase: "draining",
            reason: "signal",
        });
        expect(jsonLines(stderr)).toContainEqual({
            event: "service_lifecycle",
            phase: "stopped",
            reason: "signal",
        });
    });

    it("lets an admitted handler that runs past 10 s finish before sockets close and the pool ends", async () => {
        await expect(main([], BASE_ENV)).resolves.toBe(0);
        const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
        vi.useFakeTimers();
        try {
            const sockets = holdServerCloseWhileBusy();
            let finishHandler!: () => void;
            mocks.nodeHandler.mockImplementationOnce(
                async () =>
                    await new Promise<void>((resolve) => {
                        finishHandler = () => {
                            sockets.idle = true;
                            resolve();
                        };
                    }),
            );
            if (!requestListener) throw new Error("HTTP request listener was not registered");
            const response = responseFixture();
            requestListener(requestFixture("POST"), response);

            process.emit("SIGTERM");
            await vi.advanceTimersByTimeAsync(12_000);

            expect(mocks.serviceSetReady).toHaveBeenLastCalledWith(false);
            expect(fakeServer.close).toHaveBeenCalledOnce();
            expect(fakeServer.closeIdleConnections).toHaveBeenCalled();
            expect(fakeServer.closeAllConnections).not.toHaveBeenCalled();
            expect(mocks.serviceClose).not.toHaveBeenCalled();
            expect(mocks.poolEnd).not.toHaveBeenCalled();

            finishHandler();
            await vi.advanceTimersByTimeAsync(0);

            expect(fakeServer.closeAllConnections).toHaveBeenCalledOnce();
            expect(mocks.serviceClose).toHaveBeenCalledOnce();
            expect(mocks.poolEnd).toHaveBeenCalledOnce();
            expect(fakeServer.closeAllConnections.mock.invocationCallOrder[0]!).toBeLessThan(
                mocks.poolEnd.mock.invocationCallOrder[0]!,
            );
            expect(mocks.serviceClose.mock.invocationCallOrder[0]!).toBeLessThan(
                mocks.poolEnd.mock.invocationCallOrder[0]!,
            );
            expect(exit).not.toHaveBeenCalled();
            expect(jsonLines(stderr)).toContainEqual({
                event: "service_lifecycle",
                phase: "stopped",
                reason: "signal",
            });
        } finally {
            vi.useRealTimers();
            exit.mockRestore();
        }
    });

    it("never ends the pool under a handler that outlives the 25 s hard deadline", async () => {
        await expect(main([], BASE_ENV)).resolves.toBe(0);
        const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
        vi.useFakeTimers();
        try {
            holdServerCloseWhileBusy();
            mocks.nodeHandler.mockImplementationOnce(async () => await new Promise<void>(() => {}));
            if (!requestListener) throw new Error("HTTP request listener was not registered");
            requestListener(requestFixture("POST"), responseFixture());

            process.emit("SIGTERM");
            await vi.advanceTimersByTimeAsync(24_999);
            expect(mocks.poolEnd).not.toHaveBeenCalled();
            expect(fakeServer.closeAllConnections).not.toHaveBeenCalled();
            expect(exit).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(1);
            expect(exit).toHaveBeenCalledWith(1);
            expect(jsonLines(stderr)).toContainEqual({
                event: "service_lifecycle",
                phase: "fatal",
                reason: "runtime",
                failure: "shutdown_timeout",
            });
            expect(mocks.poolEnd.mock.invocationCallOrder.every(
                (order) => order > exit.mock.invocationCallOrder[0]!,
            )).toBe(true);
        } finally {
            vi.useRealTimers();
            exit.mockRestore();
        }
    });

    it("stops with 0 when the last handler ends just before the hard deadline and a client keeps its connection", async () => {
        await expect(main([], BASE_ENV)).resolves.toBe(0);
        const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
        vi.useFakeTimers();
        try {
            holdServerCloseWhileBusy();
            mocks.nodeHandler.mockImplementationOnce(async () => await new Promise<void>((resolve) => { setTimeout(resolve, 24_500); }));
            if (!requestListener) throw new Error("HTTP request listener was not registered");
            requestListener(requestFixture("POST"), responseFixture());

            process.emit("SIGTERM");
            await vi.advanceTimersByTimeAsync(24_499);
            expect(fakeServer.closeAllConnections).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(5_000);
            expect(mocks.poolEnd).toHaveBeenCalledOnce();
            expect(exit).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
            exit.mockRestore();
        }
    });

    function holdServerCloseWhileBusy(): { idle: boolean } {
        const sockets = { idle: false };
        let pendingClose: (() => void) | undefined;
        const settle = (): void => {
            pendingClose?.();
            pendingClose = undefined;
        };
        fakeServer.close.mockImplementation((callback: () => void) => {
            pendingClose = callback;
            return fakeServer.server;
        });
        fakeServer.closeIdleConnections.mockImplementation(() => {
            if (sockets.idle) settle();
        });
        fakeServer.closeAllConnections.mockImplementation(settle);
        return sockets;
    }

    it("verifies migrations and performs bounded cleanup after a runtime server error", async () => {
        await expect(
            main([], {
                ...BASE_ENV,
                CLOCKIFY_MCP_MIGRATION_MODE: "verify",
                CLOCKIFY_MCP_TOOLS: "lean",
            }),
        ).resolves.toBe(0);

        expect(mocks.createHandler.mock.calls[0]?.[0].defaultToolCategories).toEqual(new Set());

        expect(mocks.migrateDatabase).not.toHaveBeenCalled();
        expect(mocks.verifyDatabaseMigrations).toHaveBeenCalledWith({
            end: mocks.poolEnd,
        });
        expect(jsonLines(stderr)).toContainEqual({
            event: "service_lifecycle",
            phase: "verifying_migrations",
        });

        fakeServer.runtimeError?.(new Error("runtime fixture secret"));
        await vi.waitFor(() => expect(mocks.poolEnd).toHaveBeenCalledOnce());

        expect(process.exitCode).toBe(1);
        expect(jsonLines(stderr)).toContainEqual({
            event: "service_lifecycle",
            phase: "fatal",
            reason: "runtime",
            failure: "runtime_failure",
        });
        expect(written(stderr)).not.toContain("runtime fixture secret");
        expect(mocks.serviceClose).toHaveBeenCalledOnce();
    });

    it("sanitizes secret-loading failure and closes the initialized pool", async () => {
        const secret = "keyring-path-secret-that-must-not-leak";
        mocks.loadKeyringFile.mockRejectedValue(new Error(secret));

        await expect(main([], BASE_ENV)).resolves.toBe(1);

        expect(mocks.poolEnd).toHaveBeenCalledOnce();
        expect(mocks.createVerifier).not.toHaveBeenCalled();
        expect(jsonLines(stderr)).toEqual([
            { event: "service_lifecycle", phase: "starting" },
            {
                event: "service_lifecycle",
                phase: "fatal",
                reason: "runtime",
                failure: "secret_loading_failed",
            },
            {
                event: "service_lifecycle",
                phase: "draining",
                reason: "runtime",
            },
            {
                event: "service_lifecycle",
                phase: "stopped",
                reason: "runtime",
            },
        ]);
        expect(written(stderr)).not.toContain(secret);
    });
});

function createFakeServer(): {
    server: Record<string, unknown>;
    listen: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    closeIdleConnections: ReturnType<typeof vi.fn>;
    closeAllConnections: ReturnType<typeof vi.fn>;
    runtimeError?: EventListener;
} {
    let listeningError: EventListener | undefined;
    const fixture: ReturnType<typeof createFakeServer> = {
        server: {},
        listen: vi.fn(),
        close: vi.fn(),
        closeIdleConnections: vi.fn(),
        closeAllConnections: vi.fn(),
    };
    const server = {
        requestTimeout: 0,
        headersTimeout: 0,
        keepAliveTimeout: 0,
        maxHeadersCount: 0,
        maxRequestsPerSocket: 0,
        once: vi.fn((event: string, listener: EventListener) => {
            if (event === "error") listeningError = listener;
            return server;
        }),
        off: vi.fn((event: string, listener: EventListener) => {
            if (event === "error" && listeningError === listener) {
                listeningError = undefined;
            }
            return server;
        }),
        listen: fixture.listen.mockImplementation(
            (_port: number, _host: string, callback: () => void) => {
                callback();
                return server;
            },
        ),
        on: vi.fn((event: string, listener: EventListener) => {
            if (event === "error") fixture.runtimeError = listener;
            return server;
        }),
        closeIdleConnections: fixture.closeIdleConnections,
        close: fixture.close.mockImplementation((callback: () => void) => {
            callback();
            return server;
        }),
        closeAllConnections: fixture.closeAllConnections,
    };
    fixture.server = server;
    return fixture;
}

async function exerciseRequestBoundary(
    listener: RequestListener | undefined,
    nodeHandler: typeof mocks.nodeHandler,
): Promise<void> {
    if (!listener) throw new Error("HTTP request listener was not registered");
    const invalidResponse = responseFixture();
    listener(requestFixture(), invalidResponse);
    expect(invalidResponse.writeHead).toHaveBeenCalledWith(400, {
        "content-type": "application/json",
    });
    expect(invalidResponse.end).toHaveBeenCalledWith(
        JSON.stringify({ error: "invalid_request" }),
    );

    const request = requestFixture("POST");
    const response = responseFixture();
    nodeHandler.mockRejectedValueOnce(new Error("adapter fixture secret"));
    listener(request, response);
    await vi.waitFor(() => {
        expect(response.writeHead).toHaveBeenCalledWith(500, {
            "cache-control": "no-store",
            "content-type": "application/json",
        });
        expect(response.end).toHaveBeenCalledWith(
            JSON.stringify({ error: "internal_server_error" }),
        );
        expect(request.destroy).toHaveBeenCalledOnce();
    });
}

function requestFixture(method?: string): RequestFixture {
    const request: RequestFixture = {
        ...(method === undefined ? {} : { method }),
        url: "/mcp",
        headers: {},
        pause: vi.fn(),
        destroy: vi.fn(),
        [Symbol.asyncIterator]: () => emptyIterator(),
    };
    return request;
}

async function* emptyIterator(): AsyncGenerator<Uint8Array> {}

function responseFixture(): ResponseFixture {
    return {
        destroyed: false,
        writeHead: vi.fn(),
        end: vi.fn(),
    };
}

function removeAddedListeners(
    signal: "SIGTERM" | "SIGINT",
    originals: ReadonlySet<NodeJS.SignalsListener>,
): void {
    for (const listener of process.listeners(signal)) {
        if (!originals.has(listener)) process.removeListener(signal, listener);
    }
}

function written(spy: { mock: { calls: readonly (readonly unknown[])[] } }): string {
    return spy.mock.calls.map((call) => String(call[0])).join("");
}

function jsonLines(spy: { mock: { calls: readonly (readonly unknown[])[] } }): unknown[] {
    return written(spy)
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as unknown);
}
