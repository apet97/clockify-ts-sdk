#!/usr/bin/env node
import { createServer, type IncomingMessage, type Server } from "node:http";
import { parseArgs } from "node:util";

import { isParseArgsError, resolvesToModule } from "./direct-invocation.js";
import {
    DEFAULT_CONCURRENCY_PER_CALLER,
    DEFAULT_MAX_CONCURRENT_MCP_REQUESTS,
    DEFAULT_VERIFICATION_TTL_SECONDS,
    MAX_CLOCKIFY_TIMEOUT_SECONDS,
    MAX_CONCURRENCY_PER_CALLER,
    MAX_CONCURRENT_MCP_REQUESTS,
    MAX_VERIFICATION_TTL_SECONDS,
} from "./http-limits.js";
import { requireExactHttpsUrl } from "./http-url.js";
import {
    createClockifyMcpHttpHandler,
    toClockifyMcpNodeHandler,
} from "./http.js";
import { OperatorError, operatorAction } from "./operator-error.js";
import type { pruneExpiredConfirmations as PruneConfirmations } from "./remote/confirmations.js";
import type { PostgresPool, PostgresPoolPressure } from "./remote/postgres.js";
import { offeredScopes } from "./remote/scopes.js";
import { selectReadOnly, selectToolSurface, selectUnattended } from "./tools/discovery.js";

const HELP = `clockify115-mcp-http

Authenticated stateless Clockify MCP HTTP service.

Options:
  --help    Show this help and exit.

Configuration is file/environment based. The service binds to
CLOCKIFY_MCP_BIND_HOST (default 127.0.0.1) and CLOCKIFY_MCP_PORT (default 3000).
CLOCKIFY_MCP_AUTH_MODE defaults to api-key. Set it to oauth for PostgreSQL deployments.
CLOCKIFY_MCP_TOOLS selects lean (default), full, or lean,<group-or-category>.
CLOCKIFY_MCP_READ_ONLY=true offers no tool that changes data.
CLOCKIFY_MCP_UNATTENDED=true asks no person before a delete or a privileged write.
`;

const SHUTDOWN_DEADLINE_MS = 25_000;
/** How long a connection may stay open after the last running request of a drain, so that a client can read why it was refused. */
const LAST_CONNECTIONS_MS = 1_000;
/** How long the body of a running request may still arrive in a drain. Such a request has changed nothing yet. */
const LAST_BODIES_MS = 5_000;
const EXPIRED_CONFIRMATION_CLEANUP_MS = 60_000;
const EXPIRED_CONFIRMATION_CLEANUP_BATCH = 10_000;
const DEFAULT_PORT = 3000;

interface LifecycleLog {
    event: "service_lifecycle";
    phase:
        | "starting"
        | "migrating"
        | "verifying_migrations"
        | "validating_encryption"
        | "ready"
        | "draining"
        | "stopped"
        | "fatal";
    reason?: "signal" | "configuration" | "runtime";
    failure?: LifecycleFailure;
    operatorAction?: string;
}

type ShutdownReason = "signal" | "configuration" | "runtime";
type StartupStage =
    | "configuration"
    | "postgresql"
    | "secrets"
    | "oauth"
    | "listener"
    | "migration_apply"
    | "migration_verify"
    | "encryption"
    | "runtime";
type LifecycleFailure =
    | "invalid_configuration"
    | "postgresql_initialization_failed"
    | "secret_loading_failed"
    | "oauth_initialization_failed"
    | "listener_initialization_failed"
    | "migration_apply_failed"
    | "migration_verification_failed"
    | "encryption_validation_failed"
    | "runtime_failure"
    | "shutdown_failed"
    | "shutdown_timeout";

type DependencyLog =
    | {
          event: "service_dependency";
          dependency: "postgresql";
          outcome: "idle_client_error";
      }
    | ({
          event: "service_dependency";
          dependency: "postgresql";
          outcome: "pool_pressure";
      } & PostgresPoolPressure);

interface MaintenanceLog {
    event: "service_maintenance";
    operation: "expired_confirmation_cleanup";
    outcome: "completed" | "failed";
    rows?: number;
}

type ServiceProcessState =
    | {
          readonly kind: "preflight";
          readonly exitCode: number;
      }
    | {
          readonly kind: "starting";
          readonly stage: Exclude<StartupStage, "runtime">;
          readonly exitCode: number;
      }
    | {
          readonly kind: "ready";
          readonly exitCode: number;
          readonly confirmationCleanup: ReturnType<typeof setInterval> | undefined;
      }
    | {
          readonly kind: "draining";
          readonly reason: ShutdownReason;
          readonly emittedStarting: boolean;
          readonly interruptedStage?: Exclude<StartupStage, "runtime">;
          readonly promise: Promise<void>;
          readonly exitCode: number;
          readonly deadline: ReturnType<typeof setTimeout> | undefined;
          readonly failureLogged: boolean;
      }
    | {
          readonly kind: "stopped";
          readonly reason: ShutdownReason;
          readonly interruptedStage?: Exclude<StartupStage, "runtime">;
          readonly exitCode: number;
          readonly failureLogged: boolean;
      };

export async function main(
    argv: readonly string[] = process.argv.slice(2),
    env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
    let pool: PostgresPool | undefined;
    let service: ReturnType<typeof createClockifyMcpHttpHandler> | undefined;
    let server: Server | undefined;
    const handlers = createHandlerTracker();
    const runtime: { state: ServiceProcessState } = {
        state: { kind: "preflight", exitCode: 0 },
    };

    const raiseExitCode = (minimum: number): number => {
        const nextCode = Math.max(runtime.state.exitCode, minimum);
        runtime.state = { ...runtime.state, exitCode: nextCode };
        return nextCode;
    };

    const shutdown = (reason: ShutdownReason): Promise<void> => {
        if (runtime.state.kind === "draining") return runtime.state.promise;
        if (runtime.state.kind === "stopped") return Promise.resolve();

        const emittedStarting = runtime.state.kind !== "preflight";
        const interruptedStage =
            runtime.state.kind === "starting" ? runtime.state.stage : undefined;
        if (runtime.state.kind === "ready") {
            clearInterval(runtime.state.confirmationCleanup);
        }
        const initialExitCode = runtime.state.exitCode;
        const drainPromise = Promise.resolve().then(async () => {
            if (emittedStarting) {
                writeLifecycle({ event: "service_lifecycle", phase: "draining", reason });
            }
            service?.setReady(false);
            let failure: unknown;
            try {
                if (server) await closeServer(server, handlers);
            } catch (error) {
                failure = error;
            }
            try {
                await service?.close();
            } catch (error) {
                failure ??= error;
            }
            try {
                await pool?.end();
            } catch (error) {
                failure ??= error;
            }
            if (emittedStarting) {
                writeLifecycle({ event: "service_lifecycle", phase: "stopped", reason });
            }
            clearShutdownDeadline();
            runtime.state = {
                kind: "stopped",
                reason,
                ...(interruptedStage === undefined ? {} : { interruptedStage }),
                exitCode: runtime.state.exitCode,
                failureLogged:
                    runtime.state.kind === "draining" ? runtime.state.failureLogged : false,
            };
            if (failure !== undefined) {
                throw failure instanceof Error
                    ? failure
                    : new Error("remote service shutdown failed", { cause: failure });
            }
        });

        runtime.state = {
            kind: "draining",
            reason,
            emittedStarting,
            ...(interruptedStage === undefined ? {} : { interruptedStage }),
            promise: drainPromise,
            exitCode: initialExitCode,
            deadline: undefined,
            failureLogged: false,
        };
        return drainPromise;
    };

    try {
        const parsed = parseArgs({
            args: [...argv],
            options: { help: { type: "boolean", short: "h" } },
            strict: true,
            allowPositionals: false,
        });
        if (parsed.values.help) {
            process.stdout.write(HELP);
            return 0;
        }
        rejectLocalCredentialEnvironment(env);
        runtime.state = {
            kind: "starting",
            stage: "configuration",
            exitCode: runtime.state.exitCode,
        };
        writeLifecycle({ event: "service_lifecycle", phase: "starting" });

        const config = requireServiceConfig(env);
        let oauth: Awaited<ReturnType<typeof prepareOAuth>> | undefined;
        if (config.mode === "oauth") {
            oauth = await prepareOAuth(config);
            service = oauth.handler;
        } else {
            service = createClockifyMcpHttpHandler({
                mode: "api-key",
                hostAllowlist: config.hostAllowlist,
                originAllowlist: config.originAllowlist,
                maxConcurrentMcpRequests: config.maxConcurrentMcpRequests,
                ...(config.clockifyTimeoutSeconds === undefined ? {} : { timeoutInSeconds: config.clockifyTimeoutSeconds }),
                ...config.apiKeyOptions,
                defaultToolCategories: config.defaultToolCategories,
                readOnly: config.readOnly,
                unattended: config.unattended,
            });
        }
        runtime.state = { kind: "starting", stage: "listener", exitCode: runtime.state.exitCode };
        const nodeHandler = toClockifyMcpNodeHandler(
            service,
            () => {
            },
            undefined,
            config.maxConcurrentMcpRequests,
        );
        server = createServer((request, response) => {
            const method = request.method;
            if (method === undefined) {
                response.writeHead(400, { "content-type": "application/json" });
                response.end(JSON.stringify({ error: "invalid_request" }));
                return;
            }
            const boundedRequest = {
                method,
                ...(request.url === undefined ? {} : { url: request.url }),
                headers: request.headers,
                get complete() { return request.complete; },
                destroy: () => request.destroy(),
                [Symbol.asyncIterator]: () => request[Symbol.asyncIterator](),
            };
            const handlerDone = handlers.enter(request);
            void nodeHandler(boundedRequest, response).catch(() => {
                if (!response.destroyed) {
                    try {
                        response.writeHead(500, {
                            "cache-control": "no-store",
                            "content-type": "application/json",
                        });
                        response.end(JSON.stringify({ error: "internal_server_error" }));
                    } catch {
                    }
                }
                request.destroy();
            }).finally(handlerDone);
        });
        configureNodeServer(server);
        await listen(server, config.port, config.bindHost);
        server.on("error", () => {
            if (shutdownWasRequested()) return;
            writeLifecycle({
                event: "service_lifecycle",
                phase: "fatal",
                reason: "runtime",
                failure: "runtime_failure",
            });
            beginBoundedShutdown("runtime", 1);
        });

        const onSignal = (): void => {
            beginBoundedShutdown("signal", 0);
        };
        process.once("SIGTERM", onSignal);
        process.once("SIGINT", onSignal);

        if (oauth) await oauth.validate();
        if (shutdownWasRequested()) return runtime.state.exitCode;
        service.setReady(true);
        runtime.state = {
            kind: "ready",
            exitCode: runtime.state.exitCode,
            confirmationCleanup: oauth?.startCleanup(),
        };
        writeLifecycle({ event: "service_lifecycle", phase: "ready" });
        return 0;
    } catch (error) {
        const reason = error instanceof TypeError || error instanceof OperatorError ? "configuration" : "runtime";
        const failedStage: StartupStage =
            runtime.state.kind === "preflight"
                ? "configuration"
                : runtime.state.kind === "starting"
                  ? runtime.state.stage
                  : runtime.state.kind === "draining" || runtime.state.kind === "stopped"
                    ? (runtime.state.interruptedStage ?? "runtime")
                    : "runtime";
        raiseExitCode(isParseArgsError(error) ? 2 : 1);
        const action = isParseArgsError(error)
            ? "The service takes only --help. Configure it through its environment."
            : operatorAction(error, failedStage === "listener" ? "listener" : "postgresql");
        writeLifecycle({
            event: "service_lifecycle",
            phase: "fatal",
            reason,
            failure: failureForStartupStage(failedStage),
            ...(action === undefined ? {} : { operatorAction: action }),
        });
        try {
            await shutdown(reason);
        } catch {
            logShutdownFailure();
            raiseExitCode(1);
        }
        return runtime.state.exitCode;
    }

    async function prepareOAuth(config: ReturnType<typeof requireOAuthConfig> & CommonConfig) {
        const { PostgresPool } = await import("./remote/postgres.js");
        const { loadKeyringFile } = await import("./remote/crypto.js");
        const { PostgresEncryptionService } = await import("./remote/encryption.js");
        const { HybridClockifyTokenVerifier } = await import("./remote/auth.js");
        const { createPostgresContextResolver } = await import("./remote/context.js");
        const { migrateDatabase, verifyDatabaseMigrations } = await import("./remote/migrations.js");
        const { pruneExpiredConfirmations } = await import("./remote/confirmations.js");
        runtime.state = { kind: "starting", stage: "postgresql", exitCode: runtime.state.exitCode };
        const databasePool = await PostgresPool.fromEnvironment(withoutBlankOptions(env), {
            onIdleClientError: () => {
                writeOperational({
                    event: "service_dependency",
                    dependency: "postgresql",
                    outcome: "idle_client_error",
                });
            },
            onPoolPressure: (pressure) => {
                writeOperational({
                    event: "service_dependency",
                    dependency: "postgresql",
                    outcome: "pool_pressure",
                    ...pressure,
                });
            },
        });
        pool = databasePool;
        runtime.state = { kind: "starting", stage: "secrets", exitCode: runtime.state.exitCode };
        const keyring = await loadKeyringFile(config.keyringFile);
        const encryption = PostgresEncryptionService.create(databasePool, keyring);
        runtime.state = { kind: "starting", stage: "oauth", exitCode: runtime.state.exitCode };
        const verifier = await HybridClockifyTokenVerifier.create({
            issuer: config.issuer,
            resource: config.publicUrl,
            jwt: {
                jwksUrl: config.jwksUrl,
                algorithms: config.jwtAlgorithms,
            },
            opaque: {
                introspectionUrl: config.introspectionUrl,
                clientId: config.oauthClientId,
                clientSecretFile: config.oauthClientSecretFile,
            },
        });
        const resolveContext = createPostgresContextResolver({
            pool: databasePool,
            keyring,
            issuer: config.issuer,
            ...(config.clockifyTimeoutSeconds === undefined ? {} : { clockifyTimeoutSeconds: config.clockifyTimeoutSeconds }),
        });
        runtime.state = { kind: "starting", stage: "configuration", exitCode: runtime.state.exitCode };
        const handler = createClockifyMcpHttpHandler({
            mode: "oauth",
            verifier,
            resolveContext,
            publicUrl: config.publicUrl,
            hostAllowlist: config.hostAllowlist,
            originAllowlist: config.originAllowlist,
            oauthMetadata: config.oauthMetadata,
            trustedIssuer: config.issuer,
            readiness: async () => {
                await encryption.assertKeyCoverage();
                return true;
            },
            maxConcurrentMcpRequests: config.maxConcurrentMcpRequests,
            defaultToolCategories: config.defaultToolCategories,
            readOnly: config.readOnly,
            unattended: config.unattended,
        });
        return { handler,
            startCleanup: () => startConfirmationCleanup(databasePool, pruneExpiredConfirmations),
            async validate() {
                if (config.migrationMode === "apply") {
                    runtime.state = {
                        kind: "starting",
                        stage: "migration_apply",
                        exitCode: runtime.state.exitCode,
                    };
                    writeLifecycle({ event: "service_lifecycle", phase: "migrating" });
                    await migrateDatabase(databasePool);
                } else {
                    runtime.state = {
                        kind: "starting",
                        stage: "migration_verify",
                        exitCode: runtime.state.exitCode,
                    };
                    writeLifecycle({
                        event: "service_lifecycle",
                        phase: "verifying_migrations",
                    });
                    await verifyDatabaseMigrations(databasePool);
                }
                if (shutdownWasRequested()) return;
                writeLifecycle({
                    event: "service_lifecycle",
                    phase: "validating_encryption",
                });
                runtime.state = {
                    kind: "starting",
                    stage: "encryption",
                    exitCode: runtime.state.exitCode,
                };
                await encryption.assertReadable();
            },
        };
    }

    function shutdownWasRequested(): boolean {
        return runtime.state.kind === "draining" || runtime.state.kind === "stopped";
    }

    function beginBoundedShutdown(
        reason: Exclude<ShutdownReason, "configuration">,
        successCode: number,
    ): void {
        raiseExitCode(successCode);
        const pending = shutdown(reason);
        if (runtime.state.kind === "draining" && runtime.state.deadline === undefined) {
            const deadline = setTimeout(() => {
                writeLifecycle({
                    event: "service_lifecycle",
                    phase: "fatal",
                    reason: "runtime",
                    failure: "shutdown_timeout",
                });
                process.exit(1);
            }, SHUTDOWN_DEADLINE_MS);
            runtime.state = { ...runtime.state, deadline };
        }
        void pending.then(
            () => {
                clearShutdownDeadline();
                setProcessExitCodeAtLeast(runtime.state.exitCode);
            },
            () => {
                clearShutdownDeadline();
                const code = raiseExitCode(1);
                setProcessExitCodeAtLeast(code);
                logShutdownFailure();
            },
        );
    }

    function clearShutdownDeadline(): void {
        if (runtime.state.kind !== "draining" || runtime.state.deadline === undefined) return;
        clearTimeout(runtime.state.deadline);
        runtime.state = { ...runtime.state, deadline: undefined };
    }

    function logShutdownFailure(): void {
        if (
            (runtime.state.kind === "draining" || runtime.state.kind === "stopped") &&
            runtime.state.failureLogged
        ) {
            return;
        }
        if (runtime.state.kind === "draining" || runtime.state.kind === "stopped") {
            runtime.state = { ...runtime.state, failureLogged: true };
        }
        writeLifecycle({
            event: "service_lifecycle",
            phase: "fatal",
            reason: "runtime",
            failure: "shutdown_failed",
        });
    }
}

function failureForStartupStage(stage: StartupStage): LifecycleFailure {
    const failures: Record<StartupStage, LifecycleFailure> = {
        configuration: "invalid_configuration",
        postgresql: "postgresql_initialization_failed",
        secrets: "secret_loading_failed",
        oauth: "oauth_initialization_failed",
        listener: "listener_initialization_failed",
        migration_apply: "migration_apply_failed",
        migration_verify: "migration_verification_failed",
        encryption: "encryption_validation_failed",
        runtime: "runtime_failure",
    };
    return failures[stage];
}

type CommonConfig = ReturnType<typeof commonConfig>;

function withoutBlankOptions(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return Object.fromEntries(Object.entries(env).filter(([name, value]) => {
        if (name === "CLOCKIFY_MCP_READ_ONLY") return true;
        const option = name.startsWith("CLOCKIFY_MCP_") ||
            ["PGHOST", "PGUSER", "PGPORT", "PGDATABASE", "PGPASSFILE", "PGSSLMODE"].includes(name);
        return !option || Boolean(value?.trim());
    }));
}

function requireServiceConfig(env: NodeJS.ProcessEnv) {
    const mode = env.CLOCKIFY_MCP_AUTH_MODE?.trim() || "api-key";
    if (mode !== "oauth" && mode !== "api-key") {
        throw new OperatorError("Set CLOCKIFY_MCP_AUTH_MODE to api-key or oauth.");
    }
    if (mode === "api-key") {
        for (const name of ["CLOCKIFY_REGION", "CLOCKIFY_SUBDOMAIN", "CLOCKIFY_BASE_URL"]) {
            if (Object.hasOwn(env, name)) {
                throw new OperatorError(`Remove ${name} from the API-key HTTP environment. Use stdio for custom Clockify routing.`);
            }
        }
        const conflicts = Object.keys(env).filter(name =>
            name.startsWith("CLOCKIFY_MCP_DATABASE_") || name.startsWith("CLOCKIFY_MCP_OAUTH_") ||
            ["CLOCKIFY_MCP_PUBLIC_URL", "CLOCKIFY_MCP_KEYRING_FILE", "CLOCKIFY_MCP_MIGRATION_MODE"].includes(name)
        ).sort();
        if (conflicts.length) {
            throw new OperatorError(`Remove ${conflicts.join(", ")} or set CLOCKIFY_MCP_AUTH_MODE=oauth.`);
        }
    }
    env = withoutBlankOptions(env);
    const config = commonConfig(env);
    if (mode === "oauth") return { ...config, ...requireOAuthConfig(env), mode } as const;
    const loopback = ["127.0.0.1", "localhost", "::1"].includes(config.bindHost);
    if (!loopback && !env.CLOCKIFY_MCP_HOST_ALLOWLIST) {
        throw new OperatorError("Set CLOCKIFY_MCP_HOST_ALLOWLIST when binding outside loopback.");
    }
    const apiKeyOptions = {
        ...(env.CLOCKIFY_MCP_WORKSPACE_ID === undefined ? {} : { workspaceId: env.CLOCKIFY_MCP_WORKSPACE_ID }),
        verificationTtlSeconds: parseBoundedInteger(env.CLOCKIFY_MCP_VERIFICATION_TTL_SECONDS,
            "CLOCKIFY_MCP_VERIFICATION_TTL_SECONDS", DEFAULT_VERIFICATION_TTL_SECONDS, 1, MAX_VERIFICATION_TTL_SECONDS),
        maxConcurrentPerCaller: parseBoundedInteger(env.CLOCKIFY_MCP_MAX_CONCURRENT_PER_CALLER,
            "CLOCKIFY_MCP_MAX_CONCURRENT_PER_CALLER", DEFAULT_CONCURRENCY_PER_CALLER, 1, MAX_CONCURRENCY_PER_CALLER),
    };
    const host = config.bindHost === "::1" ? "[::1]" : config.bindHost;
    return { ...config, mode, apiKeyOptions, hostAllowlist: env.CLOCKIFY_MCP_HOST_ALLOWLIST
        ? commaList(env, "CLOCKIFY_MCP_HOST_ALLOWLIST") : [`${host}:${config.port}`] } as const;
}

function requireOAuthConfig(env: NodeJS.ProcessEnv) {
    const publicUrl = requiredUrl(env, "CLOCKIFY_MCP_PUBLIC_URL");
    const issuer = required(env, "CLOCKIFY_MCP_OAUTH_ISSUER");
    const jwksUrl = requiredUrl(env, "CLOCKIFY_MCP_OAUTH_JWKS_URL");
    const authorizationEndpoint = requireExactHttpsUrl(
        required(env, "CLOCKIFY_MCP_OAUTH_AUTHORIZATION_ENDPOINT"),
        "CLOCKIFY_MCP_OAUTH_AUTHORIZATION_ENDPOINT",
    ).href;
    const tokenEndpoint = requireExactHttpsUrl(
        required(env, "CLOCKIFY_MCP_OAUTH_TOKEN_ENDPOINT"),
        "CLOCKIFY_MCP_OAUTH_TOKEN_ENDPOINT",
    ).href;
    const jwtAlgorithms = commaList(env, "CLOCKIFY_MCP_OAUTH_JWT_ALGORITHMS");
    return {
        publicUrl,
        issuer,
        jwksUrl,
        jwtAlgorithms,
        introspectionUrl: requiredUrl(env, "CLOCKIFY_MCP_OAUTH_INTROSPECTION_URL"),
        oauthClientId: required(env, "CLOCKIFY_MCP_OAUTH_CLIENT_ID"),
        oauthClientSecretFile: required(
            env,
            "CLOCKIFY_MCP_OAUTH_CLIENT_SECRET_FILE",
        ),
        keyringFile: required(env, "CLOCKIFY_MCP_KEYRING_FILE"),
        hostAllowlist: env.CLOCKIFY_MCP_HOST_ALLOWLIST
            ? commaList(env, "CLOCKIFY_MCP_HOST_ALLOWLIST")
            : [publicUrl.host],
        oauthMetadata: {
            issuer,
            authorization_endpoint: authorizationEndpoint,
            token_endpoint: tokenEndpoint,
            jwks_uri: jwksUrl.href,
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            token_endpoint_auth_methods_supported: ["client_secret_basic"],
            scopes_supported: offeredScopes(selectReadOnly(env)),
        },
        migrationMode: parseMigrationMode(env.CLOCKIFY_MCP_MIGRATION_MODE),
    };
}

function commonConfig(env: NodeJS.ProcessEnv) {
    const defaultToolCategories = selectToolSurface(env);
    const readOnly = selectReadOnly(env);
    const unattended = selectUnattended(env);
    return {
        originAllowlist: env.CLOCKIFY_MCP_ORIGIN_ALLOWLIST
            ? commaList(env, "CLOCKIFY_MCP_ORIGIN_ALLOWLIST")
            : [],
        bindHost: env.CLOCKIFY_MCP_BIND_HOST?.trim() || "127.0.0.1",
        port: parsePort(env.CLOCKIFY_MCP_PORT),
        clockifyTimeoutSeconds: parseBoundedInteger(
            env.CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS,
            "CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS",
            undefined,
            1,
            MAX_CLOCKIFY_TIMEOUT_SECONDS,
        ),
        maxConcurrentMcpRequests: parseBoundedInteger(
            env.CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS,
            "CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS",
            DEFAULT_MAX_CONCURRENT_MCP_REQUESTS,
            1,
            MAX_CONCURRENT_MCP_REQUESTS,
        ),
        defaultToolCategories,
        readOnly,
        unattended,
    };
}

function rejectLocalCredentialEnvironment(env: NodeJS.ProcessEnv): void {
    for (const name of ["CLOCKIFY_API_KEY", "CLOCKIFY_WORKSPACE_ID"] as const) {
        if (Object.prototype.hasOwnProperty.call(env, name)) {
            throw new OperatorError(
                `${name} must be absent when starting the multi-user HTTP service`,
            );
        }
    }
}

function required(env: NodeJS.ProcessEnv, name: string): string {
    const value = env[name]?.trim();
    if (!value) throw new OperatorError(`${name} is required`);
    return value;
}

function requiredUrl(env: NodeJS.ProcessEnv, name: string): URL {
    const url = URL.parse(required(env, name));
    if (!url) throw new OperatorError(`${name} must be an absolute URL`);
    return url;
}

function commaList(env: NodeJS.ProcessEnv, name: string): readonly string[] {
    const values = required(env, name)
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
    if (values.length === 0) throw new OperatorError(`${name} has only commas`);
    return [...new Set(values)];
}

function parsePort(value: string | undefined): number {
    if (!value?.trim()) return DEFAULT_PORT;
    const port = Number(value);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
        throw new OperatorError("CLOCKIFY_MCP_PORT must be between 1 and 65535");
    }
    return port;
}

function parseMigrationMode(value: string | undefined): "apply" | "verify" {
    const mode = value?.trim() || "apply";
    if (mode !== "apply" && mode !== "verify") {
        throw new OperatorError("CLOCKIFY_MCP_MIGRATION_MODE must be apply or verify");
    }
    return mode;
}

function parseBoundedInteger<Fallback extends number | undefined>(
    value: string | undefined,
    name: string,
    fallback: Fallback,
    minimum: number,
    maximum: number,
): number | Fallback {
    if (!value?.trim()) return fallback;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
        throw new OperatorError(`${name} must be between ${minimum} and ${maximum}`);
    }
    return parsed;
}

function configureNodeServer(server: Server): void {
    server.requestTimeout = 30_000;
    server.headersTimeout = 15_000;
    // Longer than the 60 to 120 s for which a proxy keeps an idle connection. Otherwise the proxy can send a request on
    // a connection that this server closes at that moment.
    server.keepAliveTimeout = 125_000;
    server.maxHeadersCount = 100;
    server.maxRequestsPerSocket = 1_000;
}

async function listen(server: Server, port: number, host: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
            server.off("error", reject);
            resolve();
        });
    });
}

interface HandlerTracker {
    enter(request: IncomingMessage): () => void;
    idle(): Promise<void>;
    /** Ends each running request whose body has not arrived. */
    dropIncomplete(): void;
}

function createHandlerTracker(): HandlerTracker {
    const running = new Set<IncomingMessage>();
    let waiters: Array<() => void> = [];
    return {
        enter(request) {
            running.add(request);
            return () => {
                if (!running.delete(request) || running.size > 0) return;
                const release = waiters;
                waiters = [];
                for (const resolve of release) resolve();
            };
        },
        idle() {
            if (running.size === 0) return Promise.resolve();
            return new Promise<void>((resolve) => {
                waiters.push(resolve);
            });
        },
        dropIncomplete() {
            for (const request of running) if (!request.complete) request.destroy();
        },
    };
}

async function closeServer(server: Server, handlers: HandlerTracker): Promise<void> {
    const closed = new Promise<void>((resolve) => {
        server.close(() => {
            resolve();
        });
    });
    server.closeIdleConnections();
    const lastCut = performance.now() + SHUTDOWN_DEADLINE_MS - LAST_CONNECTIONS_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = (ms: number) => new Promise<void>((resolve) => {
        clearTimeout(timer);
        timer = setTimeout(resolve, ms);
        timer.unref();
    });
    const lastBodies = setTimeout(() => { handlers.dropIncomplete(); }, LAST_BODIES_MS);
    lastBodies.unref();
    try {
        await Promise.race([handlers.idle(), wait(SHUTDOWN_DEADLINE_MS)]);
        server.closeIdleConnections();
        // Half a header, or the rest of a refused body, keeps a connection out of the idle ones, and a closed server no longer
        // applies its timeouts. No request runs here, so the client does not decide when the process ends.
        await Promise.race([closed, wait(Math.min(LAST_CONNECTIONS_MS, lastCut - performance.now()))]);
    } finally {
        clearTimeout(timer);
        clearTimeout(lastBodies);
    }
    server.closeAllConnections();
}

function writeLifecycle(entry: LifecycleLog): void {
    writeOperational(entry);
}

function writeOperational(entry: LifecycleLog | DependencyLog | MaintenanceLog): void {
    try {
        process.stderr.write(`${JSON.stringify(entry)}\n`);
    } catch {
    }
}

function startConfirmationCleanup(
    pool: PostgresPool,
    pruneExpiredConfirmations: typeof PruneConfirmations,
): ReturnType<typeof setInterval> {
    const timer = setInterval(() => {
        void pruneExpiredConfirmations(pool, EXPIRED_CONFIRMATION_CLEANUP_BATCH).then(
            (rows) => {
                if (rows > 0) {
                    writeOperational({
                        event: "service_maintenance",
                        operation: "expired_confirmation_cleanup",
                        outcome: "completed",
                        rows,
                    });
                }
            },
            () => {
                writeOperational({
                    event: "service_maintenance",
                    operation: "expired_confirmation_cleanup",
                    outcome: "failed",
                });
            },
        );
    }, EXPIRED_CONFIRMATION_CLEANUP_MS);
    timer.unref();
    return timer;
}

if (resolvesToModule(process.argv[1], import.meta.filename)) {
    // A full log disk or a log reader that ended must not end the service. The line is lost, the next one is tried again.
    process.stderr.on("error", () => {});
    main().then(
        (code) => {
            setProcessExitCodeAtLeast(code);
        },
        () => {
            writeLifecycle({
                event: "service_lifecycle",
                phase: "fatal",
                reason: "runtime",
                failure: "runtime_failure",
            });
            setProcessExitCodeAtLeast(1);
        },
    );
}

function setProcessExitCodeAtLeast(code: number): void {
    const current = typeof process.exitCode === "number" ? process.exitCode : 0;
    if (code > current) process.exitCode = code;
}
