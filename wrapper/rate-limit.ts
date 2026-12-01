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
