import { deadlines, paging } from "./generated/behavior-policy.js";
import { bytes, readBounded, streamChunks, text, withoutReturn } from "./internal/webhook-body.js";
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

const DEFAULT_MAX_BODY_BYTES = deadlines.webhook;
const MAX_PAGE_SIZE = paging.deliveryCap;
const DEFAULT_DELIVERY_PAGE_SIZE = paging.deliveryDefault;
const DEFAULT_DELIVERY_PAGES = paging.deliveryPages;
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
        this.name = "WebhookSignatureMismatchError";
    }
}
brandErrorClass(WebhookSignatureMismatchError, "WebhookSignatureMismatchError");

function headerValue(headers: WebhookHeadersInput, name: string): string | undefined {
    const entries = Symbol.iterator in headers ? headers : Object.entries(headers);
    for (const [key, value] of entries as Iterable<readonly [string, unknown]>) {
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
            console.warn("@apet97/clockify115-sdk webhook receiver onError failed:", failure);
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
            const fits = bytes(payload).length <= maxBodyBytes;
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
    /**
     * Defaults to FAILED. A delivery that Clockify still repeats is RETRYING and is not in the default list
     * (webhook-redelivery.json rows 2, 5, 8 and 11), so read RETRYING too after a recent outage.
     */
    status?: UndeliveredStatus;
    pageSize?: number;
    maxPages?: number;
    /** Called for a partial page, or a page with fewer events than `pageSize` that is not the last. Events may be missing. */
    onPartialPage?: (info: { page: number; count: number }) => void;
    signal?: AbortSignal;
}

type WebhookReader = Pick<
    ClockifyApiClient["webhooks"],
    "get" | "getWebhookEventStatusesWithLatestLog"
>;

/** The deliveries of one webhook in the last seven days that have `status`. */
export async function* undeliveredWebhookEvents(
    client: { readonly webhooks: WebhookReader },
    options: UndeliveredWebhookEventsOptions,
): AsyncGenerator<UndeliveredWebhookEvent, void, undefined> {
    const { workspaceId, webhookId, status = "FAILED", pageSize = DEFAULT_DELIVERY_PAGE_SIZE, maxPages = DEFAULT_DELIVERY_PAGES } = options;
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
    for (let page = paging.deliveryStart; page < paging.deliveryStart + maxPages; page += 1) {
        const { data: rows, lastPageHeader, partial } = await readPage(
            client.webhooks.getWebhookEventStatusesWithLatestLog(
                { workspaceId, webhookId, page, size: pageSize, statuses: status },
                request,
            ),
        );
        if (partial || (lastPageHeader === false && rows.length < pageSize)) options.onPartialPage?.({ page, count: rows.length });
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
    const { id, status, statusCode, retryCount, respondedAt, requestBody: body } = row;
    return { id, event, status, statusCode, retryCount, respondedAt, body, payload: parsed(body) };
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

function named(payload: unknown, event: string | undefined): unknown {
    if (event === undefined || typeof payload !== "object" || payload === null) return payload;
    return Array.isArray(payload) ? payload : { ...payload, event };
}

type TokenComparator = (a: Uint8Array, b: Uint8Array) => boolean;
declare const process: { getBuiltinModule?(name: string): { timingSafeEqual?: TokenComparator } | undefined } | undefined;

function constantTimeStringEqual(a: string, b: string): boolean {
    const left = bytes(a);
    const right = bytes(b);
    if (left.length !== right.length) return false;
    const compare = typeof process !== "undefined" && process.getBuiltinModule?.("node:crypto")?.timingSafeEqual;
    if (compare) return compare(left, right);
    let difference = 0;
    for (let i = 0; i < left.length; i++) difference |= left[i]! ^ right[i]!;
    return difference === 0;
}
