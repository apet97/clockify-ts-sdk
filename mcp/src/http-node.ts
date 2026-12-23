import { Buffer } from "node:buffer";

import {
    toNodeHandler,
    type NodeIncomingMessageLike,
    type NodeMcpRequestHandler,
} from "@modelcontextprotocol/node";

import {
    DEFAULT_BODY_LIMIT,
    DEFAULT_MAX_CONCURRENT_MCP_REQUESTS,
    requireBodyLimit,
    requireMaxConcurrentMcpRequests,
    validDeclaredLength,
} from "./http-limits.js";
import type { ClockifyMcpHttpHandler } from "./http.js";

/**
 * How long a client may read nothing of its answer. A slow reader keeps its connection, a stopped one loses it. Node
 * counts the start of the answer as progress, so a client that reads nothing at all has up to twice this time.
 */
const RESPONSE_STALL_MS = 30_000;

/**
 * How long the rest of a refused body may still arrive. A socket that is destroyed at once resets the connection, and a client
 * that still sends then loses the answer that says why.
 */
const REFUSED_BODY_MS = 1_000;

export function toClockifyMcpNodeHandler(
    handler: ClockifyMcpHttpHandler,
    onerror?: (error: Error) => void,
    bodyLimitBytes = DEFAULT_BODY_LIMIT,
    maxConcurrentMcpRequests = DEFAULT_MAX_CONCURRENT_MCP_REQUESTS,
    responseStallMs = RESPONSE_STALL_MS,
): NodeMcpRequestHandler {
    const bodyLimit = requireBodyLimit(bodyLimitBytes);
    const ingressLimit = requireMaxConcurrentMcpRequests(maxConcurrentMcpRequests);
    const adapted = toNodeHandler(handler, onerror === undefined ? {} : { onerror });
    let activeMcpRequests = 0;
    return async (request, response): Promise<void> => {
        if (!isNodeMcpPost(request)) {
            if (nodeRequestDeclaresBody(request)) forceConnectionClose(response);
            const { "transfer-encoding": _chunked, ...headers } = request.headers;
            await adapted({ ...withoutBody(request), headers: { ...headers, "content-length": "0" } }, response);
            return;
        }
        const metadata = nodeRequestMetadata(request);
        const refused = handler.preflightIngress(metadata) ??
            (nodeDeclaredLengthExceeds(request, bodyLimit)
                ? handler.preflightIngress(metadata, "request_too_large")
                : activeMcpRequests >= ingressLimit
                  ? handler.preflightIngress(metadata, "overloaded")
                  : undefined);
        if (refused !== undefined) {
            await safelyEndNodeFetchResponse(response, refused);
            endRefusedRequest(request);
            return;
        }
        activeMcpRequests += 1;
        const body = lazyMcpBody(request);
        const outcome = { rejected: false };
        let answered!: () => void;
        const written = new Promise<void>(resolve => { answered = resolve; });
        try {
            await toNodeHandler({
                async fetch(headersOnly) {
                    const deferred = new Request(headersOnly, { body: body.stream, duplex: "half" });
                    const result = await handler.fetchMcpPostBeforeBody(deferred, bodyLimit, written);
                    outcome.rejected = result.status >= 400;
                    endStalledResponse(response, responseStallMs);
                    return result;
                },
            }, onerror === undefined ? {} : { onerror })(withoutBody(request), response);
        } finally {
            activeMcpRequests -= 1;
            answered();
            if (outcome.rejected) endRefusedRequest(request, body);
        }
    };
}

/** The body of a request, read chunk by chunk and only when somebody asks for it. */
function lazyMcpBody(incoming: NodeIncomingMessageLike): { stream: ReadableStream<Uint8Array>; close(): void } {
    let iterator: AsyncIterator<unknown> | undefined;
    return {
        stream: new ReadableStream<Uint8Array>({
            async pull(controller) {
                iterator ??= incoming[Symbol.asyncIterator]();
                const chunk = await iterator.next();
                if (chunk.done) controller.close();
                else controller.enqueue(nodeChunk(chunk.value));
            },
            cancel() {
                if (isPausableNodeRequest(incoming)) incoming.pause();
            },
        }, { highWaterMark: 0 }),
        close() {
            if (iterator !== undefined) closeIteratorWithoutWaiting(iterator);
        },
    };
}

interface PausableNodeRequest extends NodeIncomingMessageLike {
    pause(): unknown;
}

interface DestroyableNodeRequest extends NodeIncomingMessageLike {
    destroy(): unknown;
}

function closeIteratorWithoutWaiting(iterator: AsyncIterator<unknown>): void {
    if (iterator.return === undefined) return;
    try {
        void Promise.resolve(iterator.return()).catch(() => {});
    } catch {
    }
}

/** The request for the adapter, which would otherwise read the whole body before the handler runs. */
function withoutBody(request: NodeIncomingMessageLike): NodeIncomingMessageLike {
    return {
        ...(request.method === undefined ? {} : { method: request.method }),
        ...(request.url === undefined ? {} : { url: request.url }),
        headers: request.headers,
        ...(request.auth === undefined ? {} : { auth: request.auth }),
        async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {},
    };
}

function nodeChunk(value: unknown): Uint8Array {
    if (typeof value === "string") return Buffer.from(value);
    if (value instanceof Uint8Array) return value;
    throw new Error("Node request body yielded an unsupported chunk type");
}

function isPausableNodeRequest(
    request: NodeIncomingMessageLike,
): request is PausableNodeRequest {
    return "pause" in request && typeof request.pause === "function";
}

function isDestroyableNodeRequest(
    request: NodeIncomingMessageLike,
): request is DestroyableNodeRequest {
    return "destroy" in request && typeof request.destroy === "function";
}

/** Node reads the rest of a body that nobody asked for and drops it. What has not arrived in time ends with its socket. */
function endRefusedRequest(request: NodeIncomingMessageLike, body?: { close(): void }): void {
    setTimeout(() => {
        // A complete request has left the socket, which can carry the next one.
        if ("complete" in request && request.complete === true) return;
        body?.close();
        safelyDestroyNodeRequest(request);
    }, REFUSED_BODY_MS).unref();
}

function safelyDestroyNodeRequest(request: NodeIncomingMessageLike): void {
    if (!isDestroyableNodeRequest(request)) return;
    try {
        request.destroy();
    } catch {
    }
}

function safelyEndNodeResponse(
    response: Parameters<NodeMcpRequestHandler>[1],
    status: number,
    error: string,
): void {
    if (response.destroyed) return;
    try {
        response.writeHead(status, {
            "cache-control": "no-store",
            "content-type": "application/json",
        });
        response.end(JSON.stringify({ error }));
    } catch {
    }
}

async function safelyEndNodeFetchResponse(
    response: Parameters<NodeMcpRequestHandler>[1],
    fetchResponse: Response,
): Promise<void> {
    if (response.destroyed) return;
    try {
        const body = await fetchResponse.text();
        const headers: Record<string, string> = {};
        fetchResponse.headers.forEach((value, name) => {
            headers[name] = value;
        });
        response.writeHead(fetchResponse.status, headers);
        response.end(body);
    } catch {
        safelyEndNodeResponse(response, 500, "internal_server_error");
    }
}

function nodeRequestMetadata(request: NodeIncomingMessageLike): Request {
    const headers = new Headers();
    for (const name of ["host", "origin", "x-request-id"] as const) {
        const value = request.headers[name];
        if (typeof value === "string") headers.set(name, value);
        else if (Array.isArray(value) && typeof value[0] === "string") {
            headers.set(name, value[0]);
        }
    }
    return new Request(new URL(request.url ?? "/", "http://mcp.invalid"), {
        method: request.method ?? "POST",
        headers,
    });
}

function nodeHeaderValue(
    request: NodeIncomingMessageLike,
    name: string,
): string | null {
    const value = request.headers[name];
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return value.join(", ");
    return null;
}

function nodeDeclaredLengthExceeds(
    request: NodeIncomingMessageLike,
    limit: number,
): boolean {
    const value = request.headers["content-length"];
    return value === undefined || typeof value === "string"
        ? value !== undefined && !validDeclaredLength(value, limit)
        : true;
}

function nodeRequestDeclaresBody(request: NodeIncomingMessageLike): boolean {
    const contentLength = nodeHeaderValue(request, "content-length");
    return (
        (contentLength !== null && contentLength !== "0") ||
        nodeHeaderValue(request, "transfer-encoding") !== null
    );
}

/** Without a "timeout" listener, Node closes the socket when no byte of the answer moves for this long. */
function endStalledResponse(response: Parameters<NodeMcpRequestHandler>[1], ms: number): void {
    (response as { setTimeout?: (ms: number) => unknown }).setTimeout?.(ms);
}

function forceConnectionClose(
    response: Parameters<NodeMcpRequestHandler>[1] & { setHeader?: (name: string, value: string) => unknown },
): void {
    if (
        "shouldKeepAlive" in response &&
        typeof response.shouldKeepAlive === "boolean"
    ) {
        response.shouldKeepAlive = false;
    }
    if ("setHeader" in response && typeof response.setHeader === "function") {
        response.setHeader("connection", "close");
    }
}

function isNodeMcpPost(request: NodeIncomingMessageLike): boolean {
    if (request.method?.toUpperCase() !== "POST" || request.url === undefined) {
        return false;
    }
    try {
        return new URL(request.url, "http://mcp.invalid").pathname === "/mcp";
    } catch {
        return false;
    }
}
