import { retryAfterDelayMs } from "./src/core/headers.js";
import {
    abortable, DEFAULT_MAX_RESPONSE_BYTES, discardBody, isReadOnlyMethod, MAX_TIMER_MS,
    READ_DEADLINE_MS, ResponseTooLargeError, WRITE_DEADLINE_MS,
} from "./src/core/request.js";
import { ClockifyApiTimeoutError } from "./src/errors/index.js";

export { ResponseTooLargeError };

export interface BoundedFetchOptions {
    readonly fetch?: typeof fetch;
    /** Includes the time to read the body. Defaults to 180 seconds for reads and 30 for writes. */
    readonly deadlineMs?: number;
    /** Maximum decoded bytes, inclusive. Defaults to 32 MiB. */
    readonly maxResponseBytes?: number;
}

/** Accepts up to nine digits of delay seconds or a future RFC 1123 HTTP date. */
export function parseRetryAfterMs(value: string | null | undefined): number | undefined {
    const token = value?.trim();
    if (!token || (!/^\d{1,9}$/.test(token) && new Date(token).toUTCString() !== token)) return undefined;
    return retryAfterDelayMs(token);
}

function oversized(headers: Headers, limit: number): boolean {
    const encoding = headers.get("content-encoding")?.trim().toLowerCase();
    const length = headers.get("content-length");
    return (!encoding || encoding === "identity") && length !== null && /^\d+$/.test(length) && Number(length) > limit;
}

/** Limits each exchange through the last decoded byte. Cancelling the body also stops the transport. */
export function boundedFetch(options: BoundedFetchOptions = {}): typeof fetch {
    const { fetch: send = globalThis.fetch, deadlineMs, maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES } = options;
    if (typeof send !== "function") throw new TypeError("Provide a fetch implementation.");
    if (deadlineMs !== undefined && (!Number.isFinite(deadlineMs) || deadlineMs <= 0 || deadlineMs > MAX_TIMER_MS)) {
        throw new RangeError(`deadlineMs must be positive and at most ${MAX_TIMER_MS}.`);
    }
    if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 0) {
        throw new RangeError("maxResponseBytes must be a non-negative safe integer.");
    }

    return async (input, init) => {
        const request = input instanceof Request ? input : undefined;
        const caller = init?.signal === undefined ? request?.signal : init.signal;
        caller?.throwIfAborted();
        const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
        const read = isReadOnlyMethod(method);
        const redirect = init?.redirect ?? request?.redirect ?? "follow";
        const controller = new AbortController();
        const signal = caller ? AbortSignal.any([caller, controller.signal]) : controller.signal;
        let statusCode: number | undefined;
        const timer = setTimeout(() => {
            controller.abort(new ClockifyApiTimeoutError("Response deadline expired.", { statusCode }));
        }, deadlineMs ?? (read ? READ_DEADLINE_MS : WRITE_DEADLINE_MS));

        try {
            const response = await abortable(signal, () => send(input, {
                ...init, signal, redirect: !read && redirect === "follow" ? "manual" : redirect,
            }), discardBody);
            statusCode = response.status;
            if (signal.aborted) {
                void discardBody(response);
                signal.throwIfAborted();
            }
            if (method !== "HEAD" && oversized(response.headers, maxResponseBytes)) {
                const error = new ResponseTooLargeError(maxResponseBytes, statusCode);
                void discardBody(response, error);
                throw error;
            }
            if (!response.body) {
                clearTimeout(timer);
                return response;
            }
            const reader = response.body.getReader();
            let target: ReadableStreamDefaultController<Uint8Array>;
            let received = 0;
            function finish(): void {
                clearTimeout(timer);
                signal.removeEventListener("abort", abort);
                reader.releaseLock();
            }
            function abort(): void {
                target.error(signal.reason);
                void reader.cancel(signal.reason).catch(() => undefined);
                finish();
            }

            const body = new ReadableStream<Uint8Array>({
                start(stream) {
                    target = stream;
                    signal.addEventListener("abort", abort, { once: true });
                },
                async pull(stream) {
                    try {
                        const chunk = await reader.read();
                        if (signal.aborted) return;
                        if (chunk.done) {
                            stream.close();
                            finish();
                            return;
                        }
                        received += chunk.value.byteLength;
                        if (received > maxResponseBytes) {
                            controller.abort(new ResponseTooLargeError(maxResponseBytes, response.status));
                            return;
                        }
                        stream.enqueue(chunk.value);
                    } catch (error) {
                        controller.abort(error);
                    }
                },
                cancel(reason) {
                    controller.abort(reason);
                },
            });
            const bounded = new Response(body, response);
            return Object.defineProperties(bounded, {
                url: { value: response.url },
                redirected: { value: response.redirected },
                type: { value: response.type },
            });
        } catch (error) {
            clearTimeout(timer);
            controller.abort(error);
            throw error;
        }
    };
}
