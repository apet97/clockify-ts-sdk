import type {
    ComposedFetchHooks,
    ErrorContext,
    ResponseContext,
} from "./composed-fetch.js";
import { redactUrl } from "./internal/redact-url.js";

export interface OtelLikeSpan {
    setAttribute(key: string, value: string | number | boolean): this;
    setStatus(status: { code: 1 | 2; message?: string }): this;
    recordException(exception: Error): this;
    end(): void;
}

export interface OtelHooksOptions {
    startSpan: (
        name: string,
        attributes?: Record<string, string | number | boolean>,
    ) => OtelLikeSpan;
}

const ATTR_HTTP_METHOD = "http.request.method" as const;
const ATTR_HTTP_URL = "url.full" as const;
const ATTR_HTTP_STATUS = "http.response.status_code" as const;
const ATTR_PEER_SERVICE = "peer.service" as const;
const ATTR_SERVER_ADDRESS = "server.address" as const;
const ATTR_RETRY_ATTEMPT = "http.request.resend_count" as const;
const ATTR_DURATION_MS = "clockify.http.client.request.duration_ms" as const;

const SPAN_STATUS_OK = 1 as const;
const SPAN_STATUS_ERROR = 2 as const;

export function otelHooks(options: OtelHooksOptions): ComposedFetchHooks {
    const spans = new WeakMap<Headers, OtelLikeSpan>();

    return {
        beforeRequest(ctx) {
            const initialAttrs: Record<string, string | number | boolean> = {
                [ATTR_HTTP_METHOD]: ctx.method,
                [ATTR_HTTP_URL]: redactUrl(ctx.url),
                [ATTR_PEER_SERVICE]: "clockify",
            };
            if (ctx.attempt > 0) {
                initialAttrs[ATTR_RETRY_ATTEMPT] = ctx.attempt;
            }
            try {
                initialAttrs[ATTR_SERVER_ADDRESS] = new URL(ctx.url).host;
            } catch {
            }
            const span = options.startSpan(`HTTP ${ctx.method}`, initialAttrs);
            for (const [k, v] of Object.entries(initialAttrs)) {
                span.setAttribute(k, v);
            }
            spans.set(ctx.headers, span);
        },
        afterResponse(ctx: ResponseContext) {
            const span = spans.get(ctx.headers);
            if (span == null) return;
            spans.delete(ctx.headers);
            span.setAttribute(ATTR_HTTP_STATUS, ctx.response.status);
            span.setAttribute(ATTR_DURATION_MS, ctx.durationMs);
            span.setStatus({ code: ctx.response.ok ? SPAN_STATUS_OK : SPAN_STATUS_ERROR });
            span.end();
        },
        onError(ctx: ErrorContext) {
            const span = spans.get(ctx.headers);
            if (span == null) return;
            spans.delete(ctx.headers);
            const redactedUrl = redactUrl(ctx.url);
            const scrub = (text: string): string => text.split(ctx.url).join(redactedUrl);
            try {
                if (ctx.error instanceof Error) {
                    span.recordException(scrubbedError(ctx.error, scrub));
                }
                span.setStatus({ code: SPAN_STATUS_ERROR, message: scrub(describeError(ctx.error)) });
            } finally {
                span.end();
            }
        },
        // onRetry intentionally omitted — the next attempt's
        // beforeRequest opens its own span. The previous attempt's
        // span was already ended in afterResponse / onError.
    };
}

function scrubbedError(error: Error, scrub: (text: string) => string): Error {
    const message = scrub(error.message);
    const stack = error.stack === undefined ? undefined : scrub(error.stack);
    if (message === error.message && stack === error.stack) return error;
    const copy = new Error(message);
    copy.name = error.name;
    if (stack !== undefined) copy.stack = stack;
    return copy;
}

function describeError(err: unknown): string {
    try {
        return String(err);
    } catch {
        return Object.prototype.toString.call(err);
    }
}
