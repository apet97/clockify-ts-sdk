import { timingSafeEqual } from "node:crypto";

import { readPage } from "./iter.js";
import { brandErrorClass } from "./src/errors/brand.js";
import type { ClockifyApi, ClockifyApiClient } from "./src/index.js";
import {
    CLOCKIFY_WEBHOOK_EVENT_NAMES,
    type ClockifyWebhookEvent,
    type WebhookEventName,
    type WebhookEventOf,
} from "./webhook-events.js";

export {
    assertSafeWebhookUrl,
    validateWebhookUrl,
    type WebhookUrlValidation,
} from "./webhook-url.js";

export const CLOCKIFY_SIGNATURE_HEADER = "Clockify-Signature" as const;
export const CLOCKIFY_LEGACY_SIGNATURE_HEADER = "Clockify-Signature-Token" as const;
export const CLOCKIFY_WEBHOOK_EVENT_HEADER = "Clockify-Webhook-Event-Type" as const;

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const MAX_PAGE_SIZE = 200;
const UNREAD_BODY: ReadonlySet<number> = new Set([401, 405, 413]);
const EVENT_NAMES: ReadonlySet<string> = new Set(CLOCKIFY_WEBHOOK_EVENT_NAMES);

export type WebhookHeadersInput =
    | Headers
    | Map<string, string>
    | ReadonlyArray<readonly [string, string]>
    | Readonly<Record<string, string | string[] | undefined>>;

export type WebhookToken = string | readonly string[];

export class WebhookSignatureMismatchError extends Error {
    constructor(message: string) {
        super(message);
        Object.setPrototypeOf(this, new.target.prototype);
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, this.constructor);
        }
        this.name = "WebhookSignatureMismatchError";
    }
}
brandErrorClass(WebhookSignatureMismatchError, "WebhookSignatureMismatchError");

function headerValue(headers: WebhookHeadersInput, name: string): string | undefined {
    if (typeof Headers !== "undefined" && headers instanceof Headers) {
        return headers.get(name) ?? undefined;
    }
    const entries: Iterable<readonly [string, unknown]> =
        headers instanceof Map || Array.isArray(headers)
            ? (headers as Iterable<readonly [string, unknown]>)
            : Object.entries(headers);
    for (const [key, value] of entries) {
        if (key.toLowerCase() !== name.toLowerCase()) continue;
        const first: unknown = Array.isArray(value) ? value[0] : value;
        if (typeof first === "string") return first;
    }
    return undefined;
}

export function getClockifySignatureToken(headers: WebhookHeadersInput): string | undefined {
    return (
        headerValue(headers, CLOCKIFY_SIGNATURE_HEADER) ??
        headerValue(headers, CLOCKIFY_LEGACY_SIGNATURE_HEADER)
    );
}

export function getClockifyWebhookEvent(headers: WebhookHeadersInput): string | undefined {
    return headerValue(headers, CLOCKIFY_WEBHOOK_EVENT_HEADER);
}

export interface VerifyClockifyWebhookInput {
    headers: WebhookHeadersInput;
    expectedToken: WebhookToken;
}

export function verifyClockifyWebhook(input: VerifyClockifyWebhookInput): boolean {
    const received = getClockifySignatureToken(input.headers);
    if (received === undefined) return false;
    let matched = false;
    for (const token of tokens(input.expectedToken)) {
        if (constantTimeStringEqual(received, token)) matched = true;
    }
    return matched;
}

export interface ConstructEventInput extends VerifyClockifyWebhookInput {
    payload: string | Uint8Array;
}

export function constructEvent<TPayload = ClockifyWebhookEvent>(
    input: ConstructEventInput,
): TPayload {
    if (tokens(input.expectedToken).length === 0) {
        throw new WebhookSignatureMismatchError(
            "Refusing to verify a Clockify webhook against an empty expectedToken.",
        );
    }
    if (getClockifySignatureToken(input.headers) === undefined) {
        throw new WebhookSignatureMismatchError(
            `Missing ${CLOCKIFY_SIGNATURE_HEADER} header on Clockify webhook delivery.`,
        );
    }
    if (!verifyClockifyWebhook(input)) {
        throw new WebhookSignatureMismatchError(
            `${CLOCKIFY_SIGNATURE_HEADER} header did not match the expected webhook token.`,
        );
    }
    return named(
        JSON.parse(text(input.payload)),
        getClockifyWebhookEvent(input.headers),
    ) as TPayload;
}

export interface WebhookDelivery {
    readonly event: string | undefined;
    readonly payload: unknown;
    readonly headers?: WebhookHeadersInput;
}

export type WebhookHandlers = {
    readonly [Name in WebhookEventName]?: (
        event: WebhookEventOf<Name>,
        delivery: WebhookDelivery,
    ) => unknown;
};

export interface WebhookReceiverOptions {
    expectedToken: WebhookToken;
    handlers: WebhookHandlers;
    onUnhandled?: (delivery: WebhookDelivery) => unknown;
    onError?: (error: unknown, delivery: WebhookDelivery | undefined) => unknown;
    maxBodyBytes?: number;
}

export interface WebhookReceipt {
    readonly status: 200 | 400 | 401 | 405 | 413 | 500;
    readonly event?: string;
}

export type WebhookNodeRequest = AsyncIterable<unknown> & {
    readonly method?: string | undefined;
    readonly headers: Readonly<Record<string, string | string[] | undefined>>;
};

export interface WebhookNodeResponse {
    statusCode: number;
    setHeader(name: string, value: string): unknown;
    end(): unknown;
}

export interface WebhookReceiver {
    readonly receive: (input: {
        headers: WebhookHeadersInput;
        payload: string | Uint8Array;
    }) => Promise<WebhookReceipt>;
    readonly dispatch: (delivery: WebhookDelivery) => Promise<WebhookReceipt>;
    readonly fetch: (request: Request) => Promise<Response>;
    readonly node: (request: WebhookNodeRequest, response: WebhookNodeResponse) => Promise<void>;
}

export function createWebhookReceiver(options: WebhookReceiverOptions): WebhookReceiver {
    const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1) {
        throw new RangeError("createWebhookReceiver: maxBodyBytes must be a positive integer.");
    }
    if (tokens(options.expectedToken).length === 0) {
        throw new TypeError("createWebhookReceiver: expectedToken must not be empty.");
    }
    const handlers = options.handlers as Readonly<Record<string, WebhookHandler | undefined>>;
    const verified = (headers: WebhookHeadersInput): boolean =>
        verifyClockifyWebhook({ headers, expectedToken: options.expectedToken });

    async function report(error: unknown, delivery?: WebhookDelivery): Promise<void> {
        try {
            await options.onError?.(error, delivery);
        } catch (failure) {
            console.warn("clockify-sdk-ts-115 webhook receiver onError failed:", failure);
        }
    }

    async function dispatch(delivery: WebhookDelivery): Promise<WebhookReceipt> {
        const { event, payload } = delivery;
        const receipt = event === undefined ? {} : { event };
        try {
            if (event !== undefined && (EVENT_NAMES.has(event) || Object.hasOwn(handlers, event)) && handlers[event]) {
                await handlers[event](named(payload, event), delivery);
            } else {
                await options.onUnhandled?.(delivery);
            }
            return { status: 200, ...receipt };
        } catch (error) {
            await report(error, delivery);
            return { status: 500, ...receipt };
        }
    }

    async function parse(
        headers: WebhookHeadersInput,
        body: string | undefined,
    ): Promise<WebhookReceipt> {
        if (body === undefined) return { status: 413 };
        let payload: unknown;
        try {
            payload = JSON.parse(body);
        } catch (error) {
            await report(error);
            return { status: 400 };
        }
        return dispatch({ event: getClockifyWebhookEvent(headers), payload, headers });
    }

    async function respond(
        method: string | undefined,
        headers: WebhookHeadersInput,
        chunks: () => AsyncIterable<unknown>,
    ): Promise<WebhookReceipt> {
        if (method !== "POST") return { status: 405 };
        if (!verified(headers)) return { status: 401 };
        let body: string | undefined;
        try {
            body = await readBounded(chunks(), maxBodyBytes);
        } catch (error) {
            await report(error);
            return { status: 400 };
        }
        return parse(headers, body);
    }

    return {
        dispatch,
        receive: async ({ headers, payload }) => {
            if (!verified(headers)) return { status: 401 };
            const fits = Buffer.byteLength(payload) <= maxBodyBytes;
            return parse(headers, fits ? text(payload) : undefined);
        },
        fetch: async (request) => {
            const { status } = await respond(request.method, request.headers, () =>
                streamChunks(request.body),
            );
            return new Response(null, { status });
        },
        node: async (request, response) => {
            const { status } = await respond(request.method, request.headers, () =>
                withoutReturn(request),
            );
            if (UNREAD_BODY.has(status)) response.setHeader("Connection", "close");
            response.statusCode = status;
            response.end();
        },
    };
}

export interface TestDeliveryInput<Name extends WebhookEventName> {
    event: Name;
    payload: Omit<WebhookEventOf<Name>, "event">;
    token: string;
}

export function createTestDelivery<Name extends WebhookEventName>(
    input: TestDeliveryInput<Name>,
): { headers: Record<string, string>; body: string } {
    return {
        headers: {
            [CLOCKIFY_SIGNATURE_HEADER]: input.token,
            [CLOCKIFY_WEBHOOK_EVENT_HEADER]: input.event,
            "Content-Type": "application/json",
        },
        body: JSON.stringify(input.payload),
    };
}

export type UndeliveredStatus = "FAILED" | "RETRYING";

export interface UndeliveredWebhookEvent {
    readonly id: string | undefined;
    readonly event: string | undefined;
    readonly status: string | undefined;
    readonly statusCode: number | undefined;
    readonly retryCount: number | undefined;
    readonly respondedAt: string | undefined;
    readonly body: string | undefined;
    readonly payload: unknown;
}

export interface UndeliveredWebhookEventsOptions {
    workspaceId: string;
    webhookId: string;
    status?: UndeliveredStatus;
    pageSize?: number;
    maxPages?: number;
    signal?: AbortSignal;
}

type WebhookReader = Pick<
    ClockifyApiClient["webhooks"],
    "get" | "getWebhookEventStatusesWithLatestLog"
>;

export async function* undeliveredWebhookEvents(
    client: { readonly webhooks: WebhookReader },
    options: UndeliveredWebhookEventsOptions,
): AsyncGenerator<UndeliveredWebhookEvent, void, undefined> {
    const { workspaceId, webhookId, status = "FAILED", pageSize = 50, maxPages = 200 } = options;
    for (const [name, value] of Object.entries({ pageSize, maxPages })) {
        if (!Number.isSafeInteger(value) || value < 1) {
            throw new RangeError(`undeliveredWebhookEvents: ${name} must be a positive integer.`);
        }
    }
    if (pageSize > MAX_PAGE_SIZE) {
        throw new RangeError(`undeliveredWebhookEvents: pageSize must be at most ${MAX_PAGE_SIZE}.`);
    }
    const request = options.signal ? { abortSignal: options.signal } : {};
    const webhook = await client.webhooks.get({ workspaceId, webhookId }, request);
    const seen = new Set<string>();
    for (let page = 0; page < maxPages; page += 1) {
        const { data: rows, lastPageHeader } = await readPage(
            client.webhooks.getWebhookEventStatusesWithLatestLog(
                { workspaceId, webhookId, page, size: pageSize, statuses: status },
                request,
            ),
        );
        for (const row of rows) {
            if (row.id !== undefined && seen.has(row.id)) continue;
            if (row.id !== undefined) seen.add(row.id);
            yield undelivered(row, webhook.webhookEvent);
        }
        if (rows.length === 0 || (lastPageHeader ?? rows.length < pageSize)) return;
    }
    throw new Error(`undeliveredWebhookEvents: stopped after ${maxPages} pages. There may be more events.`);
}

type WebhookHandler = (event: unknown, delivery: WebhookDelivery) => unknown;

function undelivered(
    row: ClockifyApi.WebhookEventStatusWithLatestLogDtoV1,
    event: string | undefined,
): UndeliveredWebhookEvent {
    return {
        id: row.id,
        event,
        status: row.status,
        statusCode: row.statusCode,
        retryCount: row.retryCount,
        respondedAt: row.respondedAt,
        body: row.requestBody,
        payload: parsed(row.requestBody),
    };
}

function parsed(body: string | undefined): unknown {
    try {
        return body === undefined ? undefined : JSON.parse(body);
    } catch {
        return undefined;
    }
}

function tokens(expected: WebhookToken): readonly string[] {
    return ([expected] as unknown[])
        .flat()
        .filter((token): token is string => typeof token === "string" && token !== "");
}

function text(payload: string | Uint8Array): string {
    return typeof payload === "string" ? payload : Buffer.from(payload).toString("utf8");
}

function named(payload: unknown, event: string | undefined): unknown {
    if (event === undefined || typeof payload !== "object" || payload === null) return payload;
    return Array.isArray(payload) ? payload : { ...payload, event };
}

function withoutReturn(chunks: AsyncIterable<unknown>): AsyncIterable<unknown> {
    const iterator = chunks[Symbol.asyncIterator]();
    return { [Symbol.asyncIterator]: () => ({ next: () => iterator.next() }) };
}

async function readBounded(
    chunks: AsyncIterable<unknown>,
    limit: number,
): Promise<string | undefined> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of chunks) {
        const part = Buffer.from(chunk as Uint8Array | string);
        size += part.byteLength;
        if (size > limit) return undefined;
        parts.push(part);
    }
    return Buffer.concat(parts).toString("utf8");
}

async function* streamChunks(
    stream: ReadableStream<Uint8Array> | null,
): AsyncGenerator<Uint8Array, void, undefined> {
    if (stream === null) return;
    const reader = stream.getReader();
    let done = false;
    try {
        while (!done) {
            const next = await reader.read();
            done = next.done;
            if (!next.done) yield next.value;
        }
    } finally {
        if (!done) void reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}

function constantTimeStringEqual(a: string, b: string): boolean {
    if (a.length === 0 || b.length === 0) return false;
    const aBuf = Buffer.from(a, "utf8");
    const bBuf = Buffer.from(b, "utf8");
    if (aBuf.length !== bBuf.length) return false;
    return timingSafeEqual(aBuf, bBuf);
}
