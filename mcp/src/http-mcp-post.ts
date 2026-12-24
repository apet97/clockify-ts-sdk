import {
    createMcpHandler,
    isLegacyRequest,
    WebStandardStreamableHTTPServerTransport,
    type AuthInfo,
} from "@modelcontextprotocol/server";

import {
    cancelReaderWithoutWaiting,
    cancelStreamWithoutWaiting,
    decodeUtf8Strict,
    readStreamChunk,
    releaseReaderLock,
} from "./bounded-stream.js";
import type { AuthAdmission, HttpAuthStrategy } from "./http-auth.js";
import {
    httpCredentialSource,
    ingressRequestIdFromAuth,
    PrincipalNotProvisionedError,
    withIngressRequestId,
    type AuthenticatedContextResolver,
} from "./http-context.js";
import {
    isJsonMediaType,
    requireBodyLimit,
    requireMaxConcurrentMcpRequests,
    validDeclaredLength,
} from "./http-limits.js";
import { buildServer } from "./server.js";
import type { ToolOutcome } from "./tool-observability.js";
import {
    mergeToolSelections,
    parseToolCategories,
    TOOL_CATEGORY_HEADER,
    type ToolCategorySelection,
} from "./tools/discovery.js";

const MCP_HANDLER_HEADERS = [
    "accept",
    "content-type",
    "mcp-method",
    "mcp-name",
    "mcp-protocol-version",
] as const;
const REQUEST_AUTH_STATE = Symbol("clockifyMcpRequestAuthState");
const REQUEST_RESOLVER = Symbol("clockifyMcpContextResolver");
const REQUEST_TOOL_GROUPS = Symbol("clockifyMcpRequestToolGroups");

/** Only a failed resolution is ever read back; a pending or resolved request carries no reason. */
interface ContextResolutionState {
    readonly reason?: "not_provisioned" | "unavailable";
}

interface RequestAuthInfo extends AuthInfo {
    [REQUEST_RESOLVER]: AuthenticatedContextResolver;
    [REQUEST_AUTH_STATE]: ContextResolutionState;
    [REQUEST_TOOL_GROUPS]: { selection: ToolCategorySelection | undefined; fromHeader: boolean };
}

export type McpPostAuthOutcome =
    | "missing"
    | "accepted"
    | "rejected"
    | "unavailable";

export type McpPostFailure =
    | "not_ready"
    | "overloaded"
    | "auth_missing"
    | "auth_rejected"
    | "auth_unavailable"
    | "request_too_large"
    | "unsupported_media_type"
    | "malformed_json"
    | "principal_not_provisioned"
    | "context_unavailable"
    | "request_cancelled"
    | "invalid_request"
    | "internal_error";

interface McpPostOutcome {
    response: Response;
    auth: McpPostAuthOutcome;
    failure?: McpPostFailure;
}

interface McpPostPipeline {
    handle(
        request: Request,
        requestId: string,
        readiness: () => Promise<boolean>,
        ingressBodyLimit?: number,
        written?: Promise<void>,
    ): Promise<McpPostOutcome>;
    close(): Promise<void>;
}

interface CreateMcpPostPipelineOptions {
    strategy: HttpAuthStrategy;
    bodyLimitBytes?: number;
    maxConcurrentRequests?: number;
    defaultToolCategories?: ToolCategorySelection;
    readOnly?: boolean;
    unattended?: boolean;
    observeTool(requestId: string, outcome: ToolOutcome): void;
}

export function createMcpPostPipeline(
    options: CreateMcpPostPipelineOptions,
): McpPostPipeline {
    const bodyLimit = requireBodyLimit(options.bodyLimitBytes);
    const maxConcurrentRequests = requireMaxConcurrentMcpRequests(
        options.maxConcurrentRequests,
    );
    async function requestServer({ authInfo }: { authInfo?: AuthInfo }) {
        if (!authInfo || !isRequestAuthInfo(authInfo)) {
            throw new Error("authenticated MCP context is absent");
        }
        try {
            const context = await authInfo[REQUEST_RESOLVER](authInfo);
            authInfo[REQUEST_AUTH_STATE] = {};
            const requestId = ingressRequestIdFromAuth(authInfo);
            const { selection: groups, fromHeader } = authInfo[REQUEST_TOOL_GROUPS];
            return buildServer(context, {
                advertiseListChanged: false,
                readOnly: options.readOnly ?? false,
                unattended: options.unattended ?? false,
                requestSelectedToolList: fromHeader,
                toolObserver: (outcome) => {
                    options.observeTool(requestId, outcome);
                },
                ...(groups === undefined ? {} : { statelessToolGroups: groups }),
            });
        } catch (error) {
            authInfo[REQUEST_AUTH_STATE] = {
                reason: error instanceof PrincipalNotProvisionedError ? "not_provisioned" : "unavailable",
            };
            throw error;
        }
    }

    const mcp = createMcpHandler(requestServer, {
        legacy: "stateless",
        responseMode: "json",
        maxSubscriptions: 0,
        onerror: () => {
        },
    });
    const dispatch: Dispatch = async (request, authInfo, parsedBody, protectResponse) => {
        const inputs = { authInfo, parsedBody };
        if (!protectResponse || !(await isLegacyRequest(request, parsedBody))) {
            return mcp.fetch(request, inputs);
        }
        const server = await requestServer({ authInfo });
        const transport = new WebStandardStreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
        });
        let onDisconnect!: () => void;
        const disconnected = new Promise<Response>(resolve => {
            onDisconnect = () => { resolve(new Response(null, { status: 499 })); };
        });
        request.signal.addEventListener("abort", onDisconnect, { once: true });
        try {
            await server.connect(transport);
            if (request.signal.aborted) return new Response(null, { status: 499 });
            return await Promise.race([transport.handleRequest(request, inputs), disconnected]);
        } finally {
            request.signal.removeEventListener("abort", onDisconnect);
            await server.close();
        }
    };
    let activeRequests = 0;

    return {
        async handle(request, requestId, readiness, ingressBodyLimit, written): Promise<McpPostOutcome> {
            const unauthenticated: McpPostAuthOutcome = request.headers.has("authorization") ? "rejected" : "missing";
            try {
                const admission = await options.strategy.prepare(request);
                if ("response" in admission) return admission;
                if (activeRequests >= maxConcurrentRequests) {
                    return failedOutcome(unauthenticated, serviceOverloaded(), "overloaded");
                }
                activeRequests += 1;
                try {
                    return await httpCredentialSource.run(options.strategy.credentialSource, serveAdmittedMcpPost,
                        request,
                        requestId,
                        readiness,
                        admission.authenticate,
                        Math.min(bodyLimit, requireBodyLimit(ingressBodyLimit)),
                        options.defaultToolCategories,
                        dispatch,
                    );
                } finally {
                    activeRequests -= 1;
                    // A caller that leaves large answers unread holds its own slots, not those of the others.
                    const release = () => admission.release?.();
                    if (written) void written.then(release);
                    else release();
                }
            } catch {
                return failedOutcome(
                    unauthenticated,
                    jsonResponse(500, { error: "internal_server_error" }),
                    "internal_error",
                );
            }
        },
        async close(): Promise<void> {
            await mcp.close();
        },
    };
}

type Dispatch = (
    request: Request, authInfo: RequestAuthInfo, parsedBody: unknown, protectResponse: boolean,
) => Promise<Response>;

async function serveAdmittedMcpPost(
    request: Request,
    requestId: string,
    readiness: () => Promise<boolean>,
    authenticate: AuthAdmission["authenticate"],
    bodyLimit: number,
    defaultToolCategories: ToolCategorySelection | undefined,
    dispatch: Dispatch,
): Promise<McpPostOutcome> {
    const authResult = await authenticate();
    if (authResult instanceof Response) {
        return failedOutcome(
            authResult.status >= 500 ? "unavailable" : "rejected",
            authResult,
            authResult.status >= 500 ? "auth_unavailable" : "auth_rejected",
        );
    }
    if (!(await readiness())) {
        return failedOutcome(
            "accepted",
            jsonResponse(503, { error: "service_unavailable" }),
            "not_ready",
        );
    }

    const headerValue = request.headers.get(TOOL_CATEGORY_HEADER);
    const extraGroups = headerValue === null ? undefined : parseToolCategories(headerValue);
    if (headerValue !== null && extraGroups === undefined) {
        return failedOutcome(
            "accepted",
            jsonResponse(400, { error: "invalid_tool_categories" }),
            "invalid_request",
        );
    }

    const selection = mergeToolSelections(defaultToolCategories ?? new Set(), extraGroups ?? new Set());

    const bodyOutcome = await readJsonBody(request, bodyLimit);
    if ("failure" in bodyOutcome) {
        return failedOutcome("accepted", bodyOutcome.response, bodyOutcome.failure);
    }

    const forwarded = new Request(request.url, {
        method: "POST",
        headers: headersForMcpHandler(request.headers, requestId),
        body: copyArrayBuffer(bodyOutcome.body),
        signal: request.signal,
    });
    const requestAuthInfo: RequestAuthInfo = {
        ...withIngressRequestId(authResult.info, requestId),
        [REQUEST_RESOLVER]: authResult.resolveContext,
        [REQUEST_AUTH_STATE]: {},
        [REQUEST_TOOL_GROUPS]: { selection, fromHeader: headerValue !== null },
    };
    const response = await dispatch(forwarded, requestAuthInfo, bodyOutcome.parsedBody, authResult.protectResponse !== undefined);
    const { reason } = requestAuthInfo[REQUEST_AUTH_STATE];
    if (reason === "not_provisioned") {
        return failedOutcome(
            "accepted",
            jsonResponse(403, { error: "principal_not_provisioned" }),
            "principal_not_provisioned",
        );
    }
    if (reason === "unavailable") {
        return failedOutcome("accepted", jsonResponse(503, { error: "service_unavailable" }), "context_unavailable");
    }
    return { response: authResult.protectResponse ? await authResult.protectResponse(response) : response, auth: "accepted" };
}

function failedOutcome(
    auth: McpPostAuthOutcome,
    response: Response,
    failure: McpPostFailure,
): McpPostOutcome {
    return { response, auth, failure };
}

type JsonBodyOutcome =
    | { body: Uint8Array; parsedBody: unknown }
    | { response: Response; failure: McpPostFailure };

async function readJsonBody(request: Request, limit: number): Promise<JsonBodyOutcome> {
    const declaredLength = request.headers.get("content-length");
    if (declaredLength !== null && !validDeclaredLength(declaredLength, limit)) {
        if (request.body) cancelStreamWithoutWaiting(request.body);
        return {
            response: jsonResponse(413, { error: "request_too_large" }),
            failure: "request_too_large",
        };
    }
    if (!isJsonMediaType(request.headers.get("content-type"))) {
        return {
            response: jsonResponse(415, { error: "unsupported_media_type" }),
            failure: "unsupported_media_type",
        };
    }

    let body: Uint8Array | undefined;
    try {
        body = await readBoundedRequest(request, limit);
    } catch {
        if (request.signal.aborted) {
            return {
                response: new Response(null, { status: 499 }),
                failure: "request_cancelled",
            };
        }
        return {
            response: jsonResponse(400, { error: "invalid_request" }),
            failure: "invalid_request",
        };
    }
    if (body === undefined) {
        return {
            response: jsonResponse(413, { error: "request_too_large" }),
            failure: "request_too_large",
        };
    }
    try {
        return {
            body,
            parsedBody: JSON.parse(decodeUtf8Strict(body)) as unknown,
        };
    } catch {
        return { response: parseErrorResponse(), failure: "malformed_json" };
    }
}

function headersForMcpHandler(headers: Headers, requestId: string): Headers {
    const forwarded = new Headers();
    for (const name of MCP_HANDLER_HEADERS) {
        const value = headers.get(name);
        if (value !== null) forwarded.set(name, value);
    }
    forwarded.set("x-request-id", requestId);
    return forwarded;
}

async function readBoundedRequest(
    request: Request,
    limit: number,
): Promise<Uint8Array | undefined> {
    if (!request.body) return new Uint8Array();
    const reader: ReadableStreamDefaultReader<Uint8Array> = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        for (
            let result = await readStreamChunk(reader, request.signal);
            !result.done;
            result = await readStreamChunk(reader, request.signal)
        ) {
            const { value } = result;
            total += value.byteLength;
            if (total > limit) {
                cancelReaderWithoutWaiting(reader);
                return undefined;
            }
            chunks.push(value);
        }
    } finally {
        if (request.signal.aborted) cancelReaderWithoutWaiting(reader);
        releaseReaderLock(reader);
    }
    const body = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return body;
}

function parseErrorResponse(): Response {
    return Response.json(
        {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error" },
        },
        { status: 400 },
    );
}

export function serviceOverloaded(): Response {
    return new Response(JSON.stringify({ error: "service_overloaded" }), {
        status: 503,
        headers: {
            "content-type": "application/json",
            "retry-after": "1",
        },
    });
}

function copyArrayBuffer(value: Uint8Array): ArrayBuffer {
    const copy = new ArrayBuffer(value.byteLength);
    new Uint8Array(copy).set(value);
    return copy;
}

export function jsonResponse(status: number, body: Record<string, string>): Response {
    return Response.json(body, { status });
}

function isRequestAuthInfo(authInfo: AuthInfo): authInfo is RequestAuthInfo {
    return Object.prototype.hasOwnProperty.call(authInfo, REQUEST_AUTH_STATE);
}
