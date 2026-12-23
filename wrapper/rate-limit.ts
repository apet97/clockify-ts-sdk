import { retry } from "./generated/behavior-policy.js";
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
    const n = Number.parseInt(value ?? "", 10);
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

const DEFAULT_COOLDOWN_MS = retry.cooldown;
const MAX_PACED_QUEUE = retry.queue;
const COOLDOWN_RATE_DIVISOR = retry.rateDivisor;

const NOT_SENT = Symbol.for("@apet97/clockify115-sdk.notSent");

function markSent(input: RequestInfo | URL, sent: boolean): void {
    if (!(input instanceof Request) || (!sent && Reflect.get(input, NOT_SENT) === false)) return;
    try {
        Object.defineProperty(input, NOT_SENT, { value: !sent, configurable: true });
    } catch {
    }
}

function rejectUnsent(input: RequestInfo | URL, signal: AbortSignal, reject: (reason: unknown) => void): void {
    markSent(input, false);
    reject(signal.reason);
}

/**
 * Spaces requests evenly so that callers stay under a rate limit instead of meeting it as 429s.
 * After a 429 answer the rate halves for `cooldownMs`. It never retries anything itself: retries
 * stay with the client, and each attempt waits for its own slot.
 * The client reads the unsent mark during the timeout. A frozen request or a copy made by
 * retryPolicy cannot give that proof. Its timeout stays possibly committed.
 */
export function createRequestPacer(options: RequestPacerOptions): RequestPacer {
    const { requestsPerSecond, cooldownMs = DEFAULT_COOLDOWN_MS, fetch: upstream, onWait } = options;
    if (!Number.isFinite(requestsPerSecond) || requestsPerSecond <= 0) {
        throw new RangeError("requestsPerSecond must be finite and positive");
    }
    if (!Number.isFinite(cooldownMs) || cooldownMs < 0) {
        throw new RangeError("cooldownMs must be finite and non-negative");
    }

    const queue: Array<(now: number) => void> = [];
    let timer: ReturnType<typeof setTimeout>;
    let lastStartAt = Number.NEGATIVE_INFINITY;
    let slowUntil = Number.NEGATIVE_INFINITY;
    const totals = { started: 0, waitedMs: 0, maxWaitMs: 0, rateLimited: 0 };
    const rateAt = (now: number): number => (now < slowUntil ? requestsPerSecond / COOLDOWN_RATE_DIVISOR : requestsPerSecond);

    // Not Date.now(): the queue would stop for an hour when the clock of the computer is set back by an hour.
    const clock = (): number => Math.floor(performance.now());

    function release(): void {
        const now = clock();
        if (now >= lastStartAt + 1000 / rateAt(now)) {
            queue[0]!(now);
            queue.shift();
        }
        if (queue.length) {
            const next = clock();
            const dueAt = lastStartAt + 1000 / rateAt(next);
            timer = setTimeout(release, Math.max(0, (next < slowUntil ? Math.min(dueAt, slowUntil) : dueAt) - next));
        }
    }

    async function send(input: RequestInfo | URL, init: RequestInit | undefined, signal: AbortSignal | undefined, now: number, waitedMs: number): Promise<Response> {
        onWait?.({ waitedMs, requestsPerSecond: rateAt(now) });
        if (signal?.aborted) {
            markSent(input, false);
            throw signal.reason;
        }
        markSent(input, true);
        totals.started += 1;
        totals.waitedMs += waitedMs;
        totals.maxWaitMs = Math.max(totals.maxWaitMs, waitedMs);
        lastStartAt = clock();
        const response = await (upstream ?? fetch)(input, init);
        if (response.status === 429) {
            totals.rateLimited += 1;
            slowUntil = clock() + cooldownMs;
        }
        return response;
    }

    const pacedFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        const enqueuedAt = clock();
        return new Promise((resolve, reject) => {
            if (signal?.aborted) {
                rejectUnsent(input, signal, reject);
                return;
            }
            if (queue.length >= MAX_PACED_QUEUE) {
                markSent(input, false);
                const full = new RangeError("Pacer queue full");
                Object.defineProperty(full, NOT_SENT, { value: true, configurable: true });
                throw full;
            }
            const start = (now: number): void => {
                signal?.removeEventListener("abort", abort);
                resolve(send(input, init, signal, now, now - enqueuedAt));
            };
            const abort = (): void => {
                queue.splice(queue.indexOf(start), 1);
                if (!queue.length) clearTimeout(timer);
                rejectUnsent(input, signal!, reject);
            };
            signal?.addEventListener("abort", abort, { once: true });
            if (queue.push(start) === 1) release();
        });
    };

    return {
        fetch: pacedFetch,
        stats: () => ({ ...totals, waiting: queue.length, requestsPerSecond: rateAt(clock()) }),
    };
}
