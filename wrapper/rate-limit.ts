import { rateLimitResetAtMs } from "./src/core/headers.js";

export interface RateLimitSnapshot {
    remaining: number | undefined;
    limit: number | undefined;
    resetAt: Date | undefined;
}

interface HeaderReader {
    get(name: string): string | null;
}

export function getRateLimit(headers: HeaderReader): RateLimitSnapshot {
    return {
        remaining: parseIntHeader(
            headers.get("X-RateLimit-Remaining") ?? headers.get("x-ratelimit-remaining"),
        ),
        limit: parseIntHeader(headers.get("X-RateLimit-Limit") ?? headers.get("x-ratelimit-limit")),
        resetAt: parseResetHeader(
            headers.get("X-RateLimit-Reset") ?? headers.get("x-ratelimit-reset"),
        ),
    };
}

export function retryAfterMs(snapshot: RateLimitSnapshot, now: Date = new Date()): number | undefined {
    if (snapshot.resetAt == null) return undefined;
    const ms = snapshot.resetAt.getTime() - now.getTime();
    return ms > 0 ? ms : 0;
}

export function getRateLimitFromError(err: unknown): RateLimitSnapshot | undefined {
    if (err == null || typeof err !== "object") return undefined;
    const raw = (err as { rawResponse?: { headers?: HeaderReader } }).rawResponse;
    if (raw == null || raw.headers == null) return undefined;
    return getRateLimit(raw.headers);
}

function parseIntHeader(value: string | null): number | undefined {
    if (value == null || value === "") return undefined;
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? n : undefined;
}

function parseResetHeader(value: string | null): Date | undefined {
    const resetAt = value == null ? undefined : rateLimitResetAtMs(value);
    return resetAt === undefined ? undefined : new Date(resetAt);
}

export interface RequestPacerOptions {
    /** Request starts per second, evenly spaced. Idle time is not saved up into a burst. */
    requestsPerSecond: number;
    /** How long the rate stays halved after a 429 answer. Default 30000. */
    cooldownMs?: number;
    /** The fetch each request goes to once its slot comes. Default: the global `fetch`. */
    fetch?: typeof fetch;
    /** Called as each request leaves the queue, with how long it waited there. */
    onWait?: (wait: RequestPacerWait) => void;
}

export interface RequestPacerWait {
    /** Time spent in the local queue before the request was sent; upstream time is not included. */
    waitedMs: number;
    /** The rate in force when the request left the queue (halved during a cooldown). */
    requestsPerSecond: number;
}

export interface RequestPacerStats {
    /** Requests sent upstream. */
    started: number;
    /** Requests in the local queue now. */
    waiting: number;
    /** Total and longest local queue time of the requests sent. */
    waitedMs: number;
    maxWaitMs: number;
    /** 429 answers seen. */
    rateLimited: number;
    /** The rate in force now. */
    requestsPerSecond: number;
}

export interface RequestPacer {
    /** Pass as the client's `fetch` option. Share one pacer between every client that spends the same limit. */
    fetch: typeof fetch;
    stats(): RequestPacerStats;
}

const DEFAULT_COOLDOWN_MS = 30_000;

// Shared with the generated request runtime through the global symbol registry. On a Request the pacer was given:
// true once its signal aborted while it waited for a slot and it was never sent, false once it was sent. A request
// that timed out unsent then classifies as definitely failed.
const NOT_SENT = Symbol.for("@apet97/clockify115-sdk.notSent");

function markSent(input: RequestInfo | URL, sent: boolean): void {
    if (!(input instanceof Request) || (!sent && Reflect.get(input, NOT_SENT) === false)) return;
    try {
        Object.defineProperty(input, NOT_SENT, { value: !sent, configurable: true });
    } catch {
        // A frozen Request keeps no mark; its timeout stays possibly committed.
    }
}

/**
 * Spaces requests evenly so that callers stay under a rate limit instead of meeting it as 429s.
 * After a 429 answer the rate halves for `cooldownMs`. It never retries anything itself: retries
 * stay with the client, and each attempt waits for its own slot.
 */
export function createRequestPacer(options: RequestPacerOptions): RequestPacer {
    const { requestsPerSecond, cooldownMs = DEFAULT_COOLDOWN_MS, fetch: upstream, onWait } = options;
    if (!Number.isFinite(requestsPerSecond) || requestsPerSecond <= 0) {
        throw new RangeError("createRequestPacer: requestsPerSecond must be a finite number greater than zero");
    }
    if (!Number.isFinite(cooldownMs) || cooldownMs < 0) {
        throw new RangeError("createRequestPacer: cooldownMs must be a finite number greater than or equal to zero");
    }

    const queue: Array<(now: number) => void> = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastStartAt = Number.NEGATIVE_INFINITY;
    let slowUntil = Number.NEGATIVE_INFINITY;
    const totals = { started: 0, waitedMs: 0, maxWaitMs: 0, rateLimited: 0 };
    const rateAt = (now: number): number => (now < slowUntil ? requestsPerSecond / 2 : requestsPerSecond);

    function release(): void {
        timer = undefined;
        while (queue.length > 0) {
            const now = Date.now();
            const dueAt = lastStartAt + 1000 / rateAt(now);
            if (now < dueAt) {
                // A cooldown that ends first restores the full rate, which can make the request due sooner.
                timer = setTimeout(release, (now < slowUntil ? Math.min(dueAt, slowUntil) : dueAt) - now);
                return;
            }
            // The request calls the upstream fetch and sets lastStartAt in this same synchronous step.
            queue.shift()!(now);
        }
    }

    async function send(input: RequestInfo | URL, init: RequestInit | undefined): Promise<Response> {
        const response = await (upstream ?? fetch)(input, init);
        if (response.status === 429) {
            totals.rateLimited += 1;
            slowUntil = Date.now() + cooldownMs;
        }
        return response;
    }

    const pacedFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        if (signal?.aborted) {
            markSent(input, false);
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- fetch rejects with the abort reason as given
            return Promise.reject(signal.reason);
        }
        const enqueuedAt = Date.now();
        return new Promise((resolve, reject) => {
            const start = (now: number): void => {
                signal?.removeEventListener("abort", abort);
                markSent(input, true);
                const waitedMs = now - enqueuedAt;
                totals.started += 1;
                totals.waitedMs += waitedMs;
                totals.maxWaitMs = Math.max(totals.maxWaitMs, waitedMs);
                try {
                    onWait?.({ waitedMs, requestsPerSecond: rateAt(Date.now()) });
                    // Spaced from the upstream call itself, timed in the step that makes it: neither a timer that
                    // fires late nor a busy turn after the slot came lets two requests start closer than one
                    // interval, and idle time is never saved up as a burst.
                    lastStartAt = Date.now();
                    resolve(send(input, init));
                } catch (error) {
                    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- what onWait threw, as thrown
                    reject(error);
                }
            };
            const abort = (): void => {
                queue.splice(queue.indexOf(start), 1);
                if (queue.length === 0 && timer !== undefined) {
                    clearTimeout(timer);
                    timer = undefined;
                }
                // Marked while the abort is still being delivered, so the SDK's timeout sees it.
                markSent(input, false);
                // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- fetch rejects with the abort reason as given
                reject(signal!.reason);
            };
            signal?.addEventListener("abort", abort, { once: true });
            queue.push(start);
            if (timer === undefined) release();
        });
    };

    return {
        fetch: pacedFetch,
        stats: () => ({ ...totals, waiting: queue.length, requestsPerSecond: rateAt(Date.now()) }),
    };
}
