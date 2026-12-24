import { createHmac, randomBytes } from "node:crypto";

import { policy } from "@apet97/clockify115-sdk/behavior";
import {
    getOAuthProtectedResourceMetadataUrl,
    requireBearerAuth,
    type AuthInfo,
    type OAuthTokenVerifier,
} from "@modelcontextprotocol/server";

import { cancelStreamWithoutWaiting } from "./bounded-stream.js";
import { createContext } from "./client.js";
import { ingressRequestIdFromAuth, type AuthenticatedContextResolver, type HttpCredentialSource } from "./http-context.js";
import {
    DEFAULT_CONCURRENCY_PER_CALLER,
    DEFAULT_MAX_CONCURRENT_MCP_REQUESTS,
    DEFAULT_VERIFICATION_TTL_SECONDS,
    MAX_CONCURRENCY_PER_CALLER,
    MAX_VERIFICATION_TTL_SECONDS,
} from "./http-limits.js";
import type { McpPostAuthOutcome, McpPostFailure } from "./http-mcp-post.js";
import { OperatorError } from "./operator-error.js";
import { ConfirmationTokenStore } from "./orchestration/confirmation.js";

export interface AuthAdmission {
    authenticate: () => Promise<
        | Response
        | {
              info: AuthInfo;
              resolveContext: AuthenticatedContextResolver;
              protectResponse?: (response: Response) => Promise<Response>;
          }
    >;
    release?(): void;
}

export interface HttpAuthStrategy {
    credentialSource: HttpCredentialSource;
    prepare(request: Request): Promise<
        | AuthAdmission
        | {
              response: Response;
              auth: McpPostAuthOutcome;
              failure: McpPostFailure;
          }
    >;
    setReady?(ready: boolean): void;
}

export function oauthStrategy(options: {
    verifier: OAuthTokenVerifier;
    publicUrl: URL;
    resolveContext: AuthenticatedContextResolver;
}): HttpAuthStrategy {
    const verify = requireBearerAuth({
        verifier: options.verifier,
        resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(options.publicUrl),
    });
    return {
        credentialSource: "oauth",
        async prepare(request) {
            const header = request.headers.get("authorization");
            if (header === null || !/^Bearer [A-Za-z0-9._~+/-]+=*$/iu.test(header)) {
                const headers = new Headers(request.headers);
                headers.delete("authorization");
                const result = await verify(
                    new Request(request.url, { method: request.method, headers }),
                );
                const response =
                    result instanceof Response
                        ? result
                        : Response.json({ error: "invalid_token" }, { status: 401 });
                return {
                    response,
                    auth: header === null ? "missing" : "rejected",
                    failure:
                        response.status >= 500
                            ? "auth_unavailable"
                            : header === null
                              ? "auth_missing"
                              : "auth_rejected",
                };
            }
            return {
                async authenticate() {
                    const result = await verify(request);
                    return result instanceof Response
                        ? result
                        : { info: result, resolveContext: options.resolveContext };
                },
            };
        },
    };
}

export interface ApiKeyOptions {
    mode: "api-key";
    workspaceId?: string;
    timeoutInSeconds?: number;
    maxConcurrentPerCaller?: number;
    verificationTtlSeconds?: number;
    verdictCacheEntries?: number;
}

const WORKSPACE = /^[0-9a-f]{24}$/iu;
const KEY = /^[A-Za-z0-9._~+/-]{16,512}=*$/u;

const BEARER_CHALLENGE = { "www-authenticate": 'Bearer realm="clockify-mcp"' };
const DEFAULT_VERDICT_CACHE_ENTRIES = 4096;
const MAX_VERIFICATIONS = 4;
const NEGATIVE_TTL_MS = 30_000;
const VERIFICATION_GRACE_MS = 60_000;
const MAX_RETRY_AFTER_SECONDS = policy.retry.mcpForwardMax;
const KEY_PROBE_TIMEOUT_MS = policy.deadlines.mcpProbe;
const MAX_VERDICT_CACHE_ENTRIES = 65_536;
const HMAC_SECRET_BYTES = 32;
const TOKEN_PRUNE_INTERVAL_MS = 60_000;
const MAX_KEY_CHARS = 512;
const FINGERPRINT_HEX_CHARS = 32;

type Verdict = { status: 200 | 401 } | { status: 429 | 503; retryAfter: string };

function boundedRetryAfter(value: string | null): string {
    if (!value) return String(policy.retry.mcpForwardMin);
    const seconds = /^\d+$/u.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
    return String(Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(policy.retry.mcpForwardMin, Math.ceil(seconds) || policy.retry.mcpForwardMin)));
}

async function probeKey(key: string): Promise<Verdict> {
    const url = "https://api.clockify.me/api/v1/user";
    try {
        const response = await fetch(url, {
            headers: { "x-api-key": key, "cache-control": "no-store" },
            redirect: "error",
            signal: AbortSignal.timeout(KEY_PROBE_TIMEOUT_MS),
        });
        if (response.body) cancelStreamWithoutWaiting(response.body);
        switch (response.status) {
            case 200:
                return { status: 200 };
            case 401:
                return { status: 401 };
            case 429:
                return { status: 429, retryAfter: boundedRetryAfter(response.headers.get("retry-after")) };
            default:
                return { status: 503, retryAfter: "1" };
        }
    } catch {
        return { status: 503, retryAfter: "1" };
    }
}

function remember(cache: Map<string, number>, fingerprint: string, until: number, max: number): void {
    cache.delete(fingerprint);
    if (cache.size >= max) cache.delete(cache.keys().next().value!);
    cache.set(fingerprint, until);
}

/**
 * Checks keys with at most MAX_VERIFICATIONS probes at once. Colleagues who start at the same moment wait for their turn,
 * first come, first served. The wait ends after one probe deadline. keyVerifier limits how many requests wait.
 */
function probeQueue(): { full(): boolean; probe(key: string): Promise<Verdict> } {
    const waiting = new Set<() => void>();
    let running = 0;
    const full = () => running >= MAX_VERIFICATIONS;
    async function turn(): Promise<boolean> {
        if (!full()) {
            running += 1;
            return true;
        }
        return await new Promise(resolve => {
            const start = () => {
                clearTimeout(timer);
                waiting.delete(start);
                resolve(true);
            };
            const timer = setTimeout(() => {
                waiting.delete(start);
                resolve(false);
            }, KEY_PROBE_TIMEOUT_MS);
            waiting.add(start);
        });
    }
    return {
        full,
        async probe(key) {
            if (!(await turn())) return { status: 503, retryAfter: "1" };
            const verdict = await probeKey(key);
            const [next] = waiting;
            if (next) next();
            else running -= 1;
            return verdict;
        },
    };
}

/**
 * At most `maxUnverified` requests wait for a verdict, also those that repeat a key whose check runs already. So a
 * stranger with invented keys leaves the other request slots to the callers whose key is checked.
 */
function keyVerifier(ttlSeconds: number, maxVerdicts: number, maxUnverified: number) {
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_VERIFICATION_TTL_SECONDS) {
        throw new TypeError(`verification TTL must be between 1 and ${MAX_VERIFICATION_TTL_SECONDS} seconds`);
    }
    if (!Number.isSafeInteger(maxVerdicts) || maxVerdicts < 1 || maxVerdicts > MAX_VERDICT_CACHE_ENTRIES) {
        throw new TypeError(`verdict cache size must be between 1 and ${MAX_VERDICT_CACHE_ENTRIES} entries`);
    }
    const verifiedUntil = new Map<string, number>();
    const rejectedUntil = new Map<string, number>();
    const pending = new Map<string, Promise<Verdict>>();
    const probes = probeQueue();
    let unverified = 0;
    return async (fingerprint: string, key: string): Promise<Verdict> => {
        const freshUntil = verifiedUntil.get(fingerprint);
        if (freshUntil !== undefined && freshUntil > performance.now()) return { status: 200 };
        if ((rejectedUntil.get(fingerprint) ?? 0) > performance.now()) return { status: 401 };
        const withinGrace = () => freshUntil !== undefined && performance.now() < freshUntil + VERIFICATION_GRACE_MS;
        const crowded = unverified >= maxUnverified;
        if ((crowded || probes.full()) && withinGrace()) return { status: 200 };
        if (crowded) return { status: 503, retryAfter: "1" };
        unverified += 1;
        try {
            return await (pending.get(fingerprint) ?? check(fingerprint, key, withinGrace));
        } finally {
            unverified -= 1;
        }
    };
    function check(fingerprint: string, key: string, withinGrace: () => boolean): Promise<Verdict> {
        const verification = probes.probe(key).then(verdict => {
            if (verdict.status === 200) {
                rejectedUntil.delete(fingerprint);
                remember(verifiedUntil, fingerprint, performance.now() + ttlSeconds * 1_000, maxVerdicts);
            } else if (verdict.status === 401) {
                verifiedUntil.delete(fingerprint);
                remember(rejectedUntil, fingerprint, performance.now() + NEGATIVE_TTL_MS, maxVerdicts);
            } else if (withinGrace()) {
                return { status: 200 } as const;
            }
            return verdict;
        }).finally(() => pending.delete(fingerprint));
        pending.set(fingerprint, verification);
        return verification;
    }
}

export function apiKeyStrategy(options: ApiKeyOptions & { maxConcurrentMcpRequests?: number }): HttpAuthStrategy {
    const pin = options.workspaceId?.toLowerCase();
    if (pin !== undefined && !WORKSPACE.test(pin)) {
        throw new OperatorError("CLOCKIFY_MCP_WORKSPACE_ID must be 24 hexadecimal characters");
    }
    const concurrency = options.maxConcurrentPerCaller ?? DEFAULT_CONCURRENCY_PER_CALLER;
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY_PER_CALLER) {
        throw new TypeError("invalid per-caller concurrency limit");
    }
    const verifyKey = keyVerifier(
        options.verificationTtlSeconds ?? DEFAULT_VERIFICATION_TTL_SECONDS,
        options.verdictCacheEntries ?? DEFAULT_VERDICT_CACHE_ENTRIES,
        Math.max(1, Math.floor((options.maxConcurrentMcpRequests ?? DEFAULT_MAX_CONCURRENT_MCP_REQUESTS) / 2)),
    );
    const hmacSecret = randomBytes(HMAC_SECRET_BYTES);
    const active = new Map<string, number>();
    const tokens = new ConfirmationTokenStore({
        maxEntries: 1024,
        maxTotalBytes: 16 * 1024 * 1024,
        bindingEntries: 64,
        bindingBytes: 1024 * 1024,
    });
    let timer: ReturnType<typeof setInterval> | undefined;
    return {
        credentialSource: "api-key",
        setReady(ready) {
            if (ready && !timer) {
                timer = setInterval(() => {
                    tokens.pruneExpired();
                }, TOKEN_PRUNE_INTERVAL_MS);
                timer.unref();
            } else if (!ready) {
                clearInterval(timer);
                timer = undefined;
            }
        },
        async prepare(request) {
            const authorization = request.headers.get("authorization");
            const bearer = authorization?.match(/^Bearer (.+)$/iu)?.[1];
            const direct = request.headers.get("x-api-key");
            const key = bearer ?? direct;
            if (
                !key ||
                key.length > MAX_KEY_CHARS ||
                !KEY.test(key) ||
                (authorization !== null && bearer === undefined) ||
                (direct !== null && (direct.length > MAX_KEY_CHARS || !KEY.test(direct)))
            ) {
                const missing = authorization === null && direct === null;
                return {
                    auth: missing ? "missing" : "rejected",
                    failure: missing ? "auth_missing" : "auth_rejected",
                    response: Response.json(
                        { error: "invalid_api_key" },
                        { status: 401, headers: BEARER_CHALLENGE },
                    ),
                };
            }
            if (bearer && direct && bearer !== direct) return invalid(400, "conflicting_credentials");
            const header = request.headers.get("x-clockify-workspace-id")?.toLowerCase();
            const query = new URL(request.url).searchParams.getAll("workspace_id");
            const param = query[0]?.toLowerCase();
            if (query.length > 1 || (header !== undefined && param !== undefined && header !== param)) {
                return invalid(400, "conflicting_workspace");
            }
            const workspaceId = header ?? param;
            if (!workspaceId || !WORKSPACE.test(workspaceId)) {
                return invalid(
                    400,
                    "Supply a 24-hex X-Clockify-Workspace-Id header or workspace_id query parameter.",
                );
            }
            if (pin !== undefined && pin !== workspaceId) return invalid(403, "workspace_forbidden");
            const fingerprint = createHmac("sha256", hmacSecret).update(key).digest("hex").slice(0, FINGERPRINT_HEX_CHARS);
            const binding = fingerprint + ":" + workspaceId;
            const boundStore = () => tokens.forBinding(binding, json => {
                if (json.includes(key)) throw new Error("a confirmation preview cannot contain a Clockify credential");
            }, fingerprint);
            let admitted = false;
            return {
                async authenticate() {
                    const verdict = await verifyKey(fingerprint, key);
                    switch (verdict.status) {
                        case 401:
                            return Response.json({ error: "invalid_api_key" }, { status: 401, headers: BEARER_CHALLENGE });
                        case 429:
                        case 503:
                            return Response.json({ error: "verification_unavailable" }, {
                                status: verdict.status,
                                headers: { "retry-after": verdict.retryAfter },
                            });
                    }
                    const count = active.get(fingerprint) ?? 0;
                    if (count >= concurrency) {
                        return Response.json(
                            { error: "caller_overloaded" },
                            { status: 429, headers: { "retry-after": "1" } },
                        );
                    }
                    active.set(fingerprint, count + 1);
                    admitted = true;
                    return {
                        info: { token: "", clientId: fingerprint, scopes: [] },
                        resolveContext: async (info) =>
                            createContext({
                                apiKey: key,
                                workspaceId,
                                requestId: ingressRequestIdFromAuth(info),
                                fetch: (input, init) => {
                                    const url = input instanceof Request ? input.url : input.toString();
                                    const decoded = url.replace(/%([0-9a-f]{2})/giu,
                                        (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
                                    if (url.includes(key) || decoded.includes(key)) {
                                        throw new Error(
                                            "a Clockify credential cannot be used in a tool URL",
                                        );
                                    }
                                    return globalThis.fetch(input, init);
                                },
                                ...(options.timeoutInSeconds === undefined ? {} : { timeoutInSeconds: options.timeoutInSeconds }),
                                confirmationStore: {
                                    issue: (scope, preview) => boundStore().issue(scope, preview),
                                    read: (token, scope) => boundStore().read(token, scope),
                                    consume: (token, scope) => boundStore().consume(token, scope),
                                },
                            }),
                        protectResponse: (response) => redactCredential(response, key),
                    };
                },
                release() {
                    if (!admitted) return;
                    const count = (active.get(fingerprint) ?? 1) - 1;
                    if (count === 0) active.delete(fingerprint);
                    else active.set(fingerprint, count);
                },
            };
        },
    };
}

function invalid(status: number, error: string) {
    return {
        response: Response.json({ error }, { status }),
        auth: "rejected",
        failure: "invalid_request",
    } as const;
}

async function redactCredential(response: Response, key: string): Promise<Response> {
    if (response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() === "text/event-stream") {
        if (response.body) cancelStreamWithoutWaiting(response.body);
        return Response.json({ error: "stream_unavailable" }, { status: 503 });
    }
    const headers = new Headers(response.headers);
    headers.forEach((value, name) => {
        if (value.includes(key)) headers.delete(name);
    });
    let body = response.body ? await response.text() : null;
    if (body?.includes(key)) {
        const sanitizeJson = (frame: string): string => {
            const parsed: unknown = JSON.parse(frame);
            const safe = JSON.stringify(parsed, (_name, value: unknown) =>
                typeof value === "number" && String(value).includes(key) ? null : value);
            return safe.replaceAll(key, "[redacted]");
        };
        if (headers.get("content-type")?.startsWith("application/json")) {
            body = sanitizeJson(body);
        } else {
            body = body.replaceAll(key, "[redacted]");
        }
    }
    headers.delete("content-length");
    return new Response(body, { status: response.status, headers });
}
