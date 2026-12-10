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
            const interval = 1000 / rateAt(now);
            const dueAt = lastStartAt + interval;
            if (now < dueAt) {
                timer = setTimeout(release, dueAt - now);
                return;
            }
            // A timer that fires late keeps its slot, so a busy event loop does not lower the rate;
            // a gap longer than one slot (idle time) starts afresh and is never saved up as a burst.
            lastStartAt = now - dueAt < interval ? dueAt : now;
            queue.shift()!(now);
        }
    }

    function slot(signal: AbortSignal | undefined): Promise<number> {
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- fetch rejects with the abort reason as given
        if (signal?.aborted) return Promise.reject(signal.reason);
        const enqueuedAt = Date.now();
        return new Promise((resolve, reject) => {
            const start = (now: number): void => {
                signal?.removeEventListener("abort", abort);
                resolve(now - enqueuedAt);
            };
            const abort = (): void => {
                queue.splice(queue.indexOf(start), 1);
                if (queue.length === 0 && timer !== undefined) {
                    clearTimeout(timer);
                    timer = undefined;
                }
                // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- fetch rejects with the abort reason as given
                reject(signal!.reason);
            };
            signal?.addEventListener("abort", abort, { once: true });
            queue.push(start);
            if (timer === undefined) release();
        });
    }

    const pacedFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        const waitedMs = await slot(signal ?? undefined);
        totals.started += 1;
        totals.waitedMs += waitedMs;
        totals.maxWaitMs = Math.max(totals.maxWaitMs, waitedMs);
        onWait?.({ waitedMs, requestsPerSecond: rateAt(Date.now()) });
        const response = await (upstream ?? fetch)(input, init);
        if (response.status === 429) {
            totals.rateLimited += 1;
            slowUntil = Date.now() + cooldownMs;
        }
        return response;
    };

    return {
        fetch: pacedFetch,
        stats: () => ({ ...totals, waiting: queue.length, requestsPerSecond: rateAt(Date.now()) }),
    };
}
