import { policy } from "@apet97/clockify115-sdk/behavior";
import { isClockifyRateLimitRefusal } from "@apet97/clockify115-sdk/errors";
import { currentRecord } from "@apet97/clockify115-sdk/operations";
import { assertSafeWebhookUrl } from "@apet97/clockify115-sdk/webhooks";
import type { McpServer } from "@modelcontextprotocol/server";

import { cancelReaderWithoutWaiting, readStreamChunk, releaseReaderLock } from "../bounded-stream.js";
import type { Context } from "../client.js";
import { DEFAULT_BODY_LIMIT } from "../http-limits.js";
import { confirmLine, lineToDelete, type LineRef, type PreviewedLine } from "../invoice-line.js";
import { isRecord } from "../is-record.js";
import { refusedByBudget } from "../rate-limit-budget.js";
import { currentRequestSignal, throwIfRequestAborted } from "../request-cancellation.js";
import { AcknowledgedWriteError, checkedWrite, defineGuardedTool, defineTool, dispatchedWrite, successResult, unchangedSincePreview } from "../result.js";
import { droppedFromEntries, droppedFromEntry } from "../tools/kept-flags.js";
import { redactWebhook } from "../tools/webhooks.js";
import { GuidedError } from "../workspace-diagnostics.js";

import type { ExactOperation } from "./catalog.js";
import { exactBody } from "./replacing-updates.js";

const sdk = () => import("@apet97/clockify115-sdk");

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
    return isRecord(value) ? value : {};
}

function transport(ctx: Context, op: ExactOperation) {
    return ctx.operationTransport?.(op.service, op.server) ?? { baseUrl: op.server, client: ctx.client };
}

function fileBytes(value: unknown): Uint8Array<ArrayBuffer> {
    if (typeof value !== "string" || value.length > 4 * Math.ceil(DEFAULT_BODY_LIMIT / 3)) {
        throw new Error(`invalid input: base64 file exceeds ${DEFAULT_BODY_LIMIT} bytes`);
    }
    const bytes = Buffer.from(value, "base64");
    if (bytes.length > policy.deadlines.exactTool || bytes.toString("base64") !== value) {
        throw new Error(`invalid input: invalid base64 or file exceeds ${DEFAULT_BODY_LIMIT} bytes`);
    }
    return new Uint8Array(bytes);
}

const FILE_TYPES: readonly (readonly [start: string, type: string, extension: string])[] = [
    ["\x89PNG\r\n\x1a\n", "image/png", "png"],
    ["%PDF-", "application/pdf", "pdf"],
    ["\xff\xd8\xff", "image/jpeg", "jpg"],
];

/** Clockify refuses a PNG or a PDF that is declared as application/octet-stream: 400 with the code 4015 (measured 2026-12-23). */
function receipt(value: unknown): { blob: Blob; filename: string } {
    const bytes = fileBytes(value);
    const start = Buffer.from(bytes.subarray(0, 8)).toString("latin1");
    const [, type, extension] = FILE_TYPES.find(([magic]) => start.startsWith(magic)) ?? ["", "application/octet-stream", "bin"];
    return { blob: new Blob([bytes], { type }), filename: `receipt.${extension}` };
}

function imageData(value: unknown) {
    const { filename, contentType, dataBase64 } = fields(value);
    if (typeof filename !== "string" || !filename || typeof contentType !== "string" || !contentType) {
        throw new Error("invalid input: supply a filename and content type");
    }
    return { filename, blob: new Blob([fileBytes(dataBase64)], { type: contentType }) };
}

/** The checks on an exact call's own path and query that need no request. */
function validateRequest(ctx: Context, op: ExactOperation, args: Fields): string {
    const path = op.path.replace(/\{([^}]+)\}/g, (_, name: string) => {
        const value = String(name === "workspaceId" ? ctx.workspaceId : fields(args.path)[name]);
        if (!value || value === "." || value === "..")
            throw new Error("invalid input: invalid path segment " + name);
        return encodeURIComponent(value);
    });
    const querySchema = (op.schema.properties as Record<string, { required?: string[]; properties?: Record<string, { type?: unknown }> }> | undefined)?.query;
    for (const name of querySchema?.required ?? []) {
        if (querySchema?.properties?.[name]?.type !== "array") continue;
        const items = [fields(args.query)[name]].flat().filter((item) => item !== undefined);
        if (items.length === 0 || items.some((item) => typeof item !== "string" || item.trim() === ""))
            throw new Error(`invalid input: query.${name} needs at least one value, and none may be blank`);
    }
    return path;
}

/** The checks on a request body that need no request: its size on the wire and a webhook's target. */
async function validateBody(op: ExactOperation, body: unknown): Promise<void> {
    if (body === undefined) return;
    if (op.media === "multipart/form-data") {
        const reader: ReadableStreamDefaultReader<Uint8Array> = new Response(multipart(op, body)).body!.getReader();
        let size = 0;
        try {
            for (;;) {
                const chunk = await reader.read();
                if (chunk.done) break;
                size += chunk.value.byteLength;
                if (size > DEFAULT_BODY_LIMIT) {
                    cancelReaderWithoutWaiting(reader);
                    throw new Error(`invalid input: multipart body exceeds ${DEFAULT_BODY_LIMIT} bytes`);
                }
            }
        } finally {
            releaseReaderLock(reader);
        }
    } else if (Buffer.byteLength(JSON.stringify(body)) > DEFAULT_BODY_LIMIT) {
        throw new Error(`invalid input: request body exceeds ${DEFAULT_BODY_LIMIT} bytes`);
    }
    if (["createWebhook", "updateWebhook"].includes(op.operationId)) {
        const url = fields(body).webhookUrl ?? fields(body).url;
        if (typeof url === "string") assertSafeWebhookUrl(url);
    }
}

function lineRef(args: Fields): LineRef {
    const { invoiceId, order } = fields(args.path);
    return { invoiceId: String(invoiceId), order: Number(order) };
}

function requestBody(ctx: Context, op: ExactOperation, args: Fields) {
    const ref = { ...fields(args.path), workspaceId: ctx.workspaceId } as { workspaceId: string } & Record<string, string>;
    return exactBody(ctx, op.replacedBy, ref, args.body);
}

async function requestPreview(ctx: Context, op: ExactOperation, args: Fields) {
    const base = new URL(transport(ctx, op).baseUrl);
    const path = validateRequest(ctx, op, args);
    const { body, carried = [], changed = [], removed = [] } = await requestBody(ctx, op, args);
    // The body sent can differ from the caller's: a replacing update carries fields from the current record.
    await validateBody(op, body);
    const warnings = [
        ...(carried.length ? [{ message: `Clockify resets fields a ${op.method} leaves out; ${carried.join(", ")} were carried from the current record.` }] : []),
        ...(changed.length ? [{ message: `This call also changes what you left out: ${changed.join(", ")}. The body shows the new values. A field that is not in it is cleared.` }] : []),
        ...(removed.length ? [{ message: `The list replaces the members of the project. It leaves out ${removed.join(", ")}, so they lose the project.` }] : []),
    ];
    return {
        method: op.method,
        host: base.host,
        path: base.pathname.replace(/\/$/, "") + path,
        query: fields(args.query),
        ...(args.header ? { header: fields(args.header) } : {}),
        ...(body !== undefined ? { body } : {}),
        ...(carried.length ? { carried } : {}),
        ...(removed.length ? { removed } : {}),
        ...(warnings.length ? { warnings } : {}),
    };
}

type RequestPreview = Awaited<ReturnType<typeof requestPreview>>;

function multipart(op: ExactOperation, body: unknown) {
    const form = new FormData();
    if (op.operationId === "uploadImage") {
        const { filename, blob } = imageData(body);
        form.append("file", blob, filename);
    } else {
        for (const [name, value] of Object.entries(fields(body))) {
            for (const item of Array.isArray(value) ? value : [value]) {
                if (name === "file") {
                    const { blob, filename } = receipt(item);
                    form.append(name, blob, filename);
                } else form.append(name, String(item));
            }
        }
    }
    return form;
}

async function boundedBytes(response: Response) {
    const reader: ReadableStreamDefaultReader<Uint8Array> | undefined = response.body?.getReader();
    if (!reader) return Buffer.alloc(0);
    const chunks: Uint8Array[] = [];
    const signal = currentRequestSignal();
    let size = 0;
    try {
        for (;;) {
            const chunk = signal ? await readStreamChunk(reader, signal) : await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > DEFAULT_BODY_LIMIT) {
                cancelReaderWithoutWaiting(reader);
                throw new Error(`Response exceeded ${DEFAULT_BODY_LIMIT} bytes (received ${size} bytes)`);
            }
            chunks.push(chunk.value);
        }
        return Buffer.concat(chunks, size);
    } finally {
        releaseReaderLock(reader);
    }
}

async function execute(ctx: Context, op: ExactOperation, preview: RequestPreview) {
    const { client, baseUrl } = transport(ctx, op);
    const url = new URL(baseUrl);
    if (preview.host !== url.host || !preview.path.startsWith(url.pathname.replace(/\/$/, "") + "/")) {
        throw new Error("invalid input: the preview belongs to a different service route");
    }
    url.pathname = preview.path;
    for (const [key, value] of Object.entries(preview.query)) {
        for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(key, String(item));
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(preview.header ?? {})) headers.set(key, String(value));
    let body;
    if (preview.body !== undefined) {
        if (op.media === "multipart/form-data") body = multipart(op, preview.body);
        else {
            headers.set("content-type", op.media ?? "application/json");
            body = JSON.stringify(preview.body);
        }
    }
    const response = await client
        .fetch(url, {
            method: preview.method,
            headers,
            body: body ?? null,
            signal: currentRequestSignal() ?? null,
        })
        .catch(async (cause: unknown) => {
            throwIfRequestAborted();
            // The client's write policy refused the write: nothing was sent, and the refusal carries its own next step.
            if (cause instanceof GuidedError) throw cause;
            const { ClockifyApiError, ClockifyApiTimeoutError } = await sdk();
            if (cause instanceof ClockifyApiError || cause instanceof ClockifyApiTimeoutError) throw cause;
            if ((cause as { name?: unknown } | null)?.name === "RedirectNotAllowedError") throw cause;
            throw new ClockifyApiError({ message: cause instanceof Error ? cause.message : "Request failed", cause });
        });
    try {
        return await responseResult(op, preview, response, url);
    } catch (cause) {
        if (response.ok && op.risk !== "read") throw new AcknowledgedWriteError(response.status, cause);
        throw cause;
    }
}

type BodyKind = "empty" | "json_null" | "json" | "binary";

function decodeWebhookResponse(bytes: Buffer): unknown {
    try {
        return JSON.parse(bytes.toString("utf8"), (_key, value: unknown) =>
            isRecord(value) ? redactWebhook(value) : value,
        ) as unknown;
    } catch {
        throw new Error("Could not decode the webhook response.");
    }
}

async function responseResult(op: ExactOperation, preview: RequestPreview, response: Response, url: URL) {
    let bytes: Buffer;
    try {
        bytes = await boundedBytes(response);
    } catch (cause) {
        throwIfRequestAborted();
        if (response.ok) throw cause;
        const { ClockifyApiError } = await sdk();
        throw new ClockifyApiError({
            statusCode: response.status,
            message: cause instanceof Error ? cause.message : "Response body unavailable",
            rawResponse: response,
            cause,
        });
    }
    const lastPage = response.headers.get("Last-Page")?.trim().toLowerCase();
    const meta = (bodyKind: BodyKind) => ({
        bodyKind,
        ...(lastPage === "true" || lastPage === "false" ? { lastPageHeader: lastPage === "true" } : {}),
        operationId: op.operationId,
        method: preview.method,
        path: preview.path,
        status: response.status,
    });
    if (!response.ok) {
        let detail: unknown = bytes.toString("utf8");
        try {
            detail = JSON.parse(String(detail));
        } catch {
        }
        const { ClockifyApiError } = await sdk();
        throw new ClockifyApiError({ statusCode: response.status, body: detail, rawResponse: response });
    }
    const header = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() || undefined;
    const json = (media: string) => /(?:\/|\+)json$/.test(media);
    if (op.returnsSigningToken || (header ? json(header) : !bytes.length || op.responseMedia?.some(json))) {
        if (!bytes.length) {
            const warnings = op.operationId === "getUserCapacityTotal" && response.status === 200
                ? [{ message: "The user has no capacity in the requested range." }] : [];
            return successResult(op.name, null, meta("empty"), { warnings });
        }
        const data: unknown = op.returnsSigningToken
            ? decodeWebhookResponse(bytes)
            : JSON.parse(bytes.toString("utf8"));
        const dropped = op.replacedBy === "timeEntriesBulkUpdate" ? droppedFromEntries : op.replacedBy === "timeEntryUpdate" ? droppedFromEntry : undefined;
        const warnings = dropped?.(preview.body, preview.carried ?? [], data) ?? [];
        return successResult(op.name, data, meta(data === null ? "json_null" : "json"), { warnings });
    }
    const mimeType = header ?? op.responseMedia?.find((media) => !media.includes("*")) ?? "application/octet-stream";
    const result = successResult(op.name, { mimeType, size: bytes.length }, meta(bytes.length ? "binary" : "empty"));
    result.content.push({
        type: "resource",
        resource: { uri: url.href, mimeType, blob: bytes.toString("base64") },
    });
    return result;
}

/**
 * Sends a write that changes `record` without naming it. After a pause that can be another record, and only the caller knows
 * which one was meant, so Clockify's refusal for the rate limit ends the call.
 */
async function sentOnce<T>(record: string, send: () => Promise<T>): Promise<T> {
    let refusal: unknown;
    const result = await dispatchedWrite(async () => {
        try {
            return await send();
        } catch (err) {
            // The call's own budget holds a request back before it is sent, and has its own advice.
            if (refusedByBudget(err) || !isClockifyRateLimitRefusal(err)) throw err;
            refusal = err;
            return undefined;
        }
    });
    if (refusal === undefined) return result as T;
    throw new GuidedError(
        "rate_limited",
        `Clockify refused the call for its rate limit, so nothing was applied. The ${record} can be another one now.`,
        { hint: `Read the ${record} again. Then run the same call again with dry_run:true, and confirm with the new token.`, retryable: false },
        { cause: refusal },
    );
}

export function registerExactOperation(server: McpServer, ctx: Context, op: ExactOperation): void {
    const { name, operationId, method, path, server: origin, tags, summary, description, deprecated, risk, curatedTool } = op;
    const config = {
        title: summary ?? operationId,
        description: description ?? summary ?? `${method} ${path}`,
        operationSchema: op.schema,
        listedSchema: op.listed,
        _meta: {
            operationId,
            method,
            path,
            server: origin,
            tags,
            summary,
            description,
            deprecated,
            ...(curatedTool ? { curatedTool } : {}),
        },
    };
    if (risk === "read") {
        defineTool(server, name, config, async (args) => execute(ctx, op, await requestPreview(ctx, op, args)));
    } else {
        defineGuardedTool(server, ctx, name, config, {
            validate: async (args) => {
                validateRequest(ctx, op, args);
                await validateBody(op, fields(args).body);
            },
            preview: async (args): Promise<RequestPreview | (RequestPreview & PreviewedLine)> => ({
                ...(operationId === "deleteInvoiceItem" && (await lineToDelete(ctx, lineRef(args)))),
                ...(await requestPreview(ctx, op, args)),
            }),
            execute: (stored, _extra, args) => {
                const send = () => execute(ctx, op, stored);
                if ("line" in stored) return checkedWrite(() => confirmLine(ctx, lineRef(args), stored), send);
                const record = currentRecord(op, stored);
                if (record !== undefined) return sentOnce(record, send);
                // The fields carried from the record must still hold, and the members a list removes: the body is built again before each send.
                return op.replacedBy === undefined ? dispatchedWrite(send) : checkedWrite(
                    () => unchangedSincePreview("record", stored.path, [stored.body, stored.removed ?? []], async () => {
                        const { body, removed = [] } = await requestBody(ctx, op, args);
                        return [body, removed];
                    }),
                    send,
                );
            },
        });
    }
}
