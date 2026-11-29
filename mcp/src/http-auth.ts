import { createHmac, randomBytes } from "node:crypto";

import {
    getOAuthProtectedResourceMetadataUrl,
    requireBearerAuth,
    type AuthInfo,
    type OAuthTokenVerifier,
} from "@modelcontextprotocol/server";

import { createContext } from "./client.js";
import { ingressRequestIdFromAuth, type AuthenticatedContextResolver } from "./http-context.js";
import type { McpPostAuthOutcome, McpPostFailure } from "./http-mcp-post.js";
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
}

const WORKSPACE = /^[0-9a-f]{24}$/iu;
const KEY = /^[A-Za-z0-9._~+/-]{16,512}=*$/u;

export function apiKeyStrategy(options: ApiKeyOptions): HttpAuthStrategy {
    const pin = options.workspaceId?.toLowerCase();
    if (pin !== undefined && !WORKSPACE.test(pin)) {
        throw new TypeError("invalid deployment workspace id");
    }
    const concurrency = options.maxConcurrentPerCaller ?? 8;
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 10_000) {
        throw new TypeError("invalid per-caller concurrency limit");
    }
    const hmacSecret = randomBytes(32);
    const active = new Map<string, number>();
    const tokens = new ConfirmationTokenStore({
        maxEntries: 1024,
        maxTotalBytes: 16 * 1024 * 1024,
        bindingEntries: 64,
        bindingBytes: 1024 * 1024,
    });
    let timer: ReturnType<typeof setInterval> | undefined;
    return {
        setReady(ready) {
            if (ready && !timer) {
                timer = setInterval(() => {
                    tokens.pruneExpired();
                }, 60_000);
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
                key.length > 512 ||
                !KEY.test(key) ||
                (authorization !== null && bearer === undefined) ||
                (direct !== null && (direct.length > 512 || !KEY.test(direct)))
            ) {
                // MCP 2026-07-28, Authorization / Protocol Requirements: "Authorization
                // is OPTIONAL for MCP implementations." This custom scheme omits OAuth discovery.
                // https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization
                const missing = authorization === null && direct === null;
                return {
                    auth: missing ? "missing" : "rejected",
                    failure: missing ? "auth_missing" : "auth_rejected",
                    response: Response.json(
                        { error: "invalid_api_key" },
                        { status: 401, headers: { "www-authenticate": 'Bearer realm="clockify-mcp"' } },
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
            const fingerprint = createHmac("sha256", hmacSecret).update(key).digest("hex").slice(0, 32);
            let admitted = false;
            return {
                async authenticate() {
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
                                    if (decodeURIComponent(url).includes(key)) {
                                        throw new Error(
                                            "a Clockify credential cannot be used in a tool URL",
                                        );
                                    }
                                    return globalThis.fetch(input, init);
                                },
                                timeoutInSeconds: options.timeoutInSeconds ?? 180,
                                confirmationStore: tokens.forBinding(fingerprint + ":" + workspaceId, (json) => {
                                    if (json.includes(key)) {
                                        throw new Error("a confirmation preview cannot contain a Clockify credential");
                                    }
                                }),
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

// Receipts can contain upstream error details or echoed tool arguments. Work
// on serialized frames only when they actually contain the private value.
async function redactCredential(response: Response, key: string): Promise<Response> {
    const headers = new Headers(response.headers);
    headers.forEach((value, name) => {
        if (value.includes(key)) headers.delete(name);
    });
    let body = response.body ? await response.text() : null;
    if (body?.includes(key)) {
        const sanitizeJson = (frame: string): string => {
            // A syntactically valid key can also be a JSON number (including
            // the RPC id). Text substitution alone would corrupt that frame.
            const parsed: unknown = JSON.parse(frame);
            const safe = JSON.stringify(parsed, (_name, value: unknown) =>
                typeof value === "number" && String(value).includes(key) ? null : value);
            return safe.replaceAll(key, "[redacted]");
        };
        if (headers.get("content-type")?.startsWith("text/event-stream")) {
            body = body.split("\n").map(line => {
                if (!line.includes(key)) return line;
                return line.startsWith("data:") ? "data: " + sanitizeJson(line.slice(5))
                    : line.replaceAll(key, "[redacted]");
            }).join("\n");
        } else if (headers.get("content-type")?.startsWith("application/json")) {
            body = sanitizeJson(body);
        } else {
            body = body.replaceAll(key, "[redacted]");
        }
    }
    headers.delete("content-length");
    return new Response(body, { status: response.status, headers });
}
