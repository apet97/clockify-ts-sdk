import type { BaseRequestOptions } from "./src/BaseClient.js";

export type ClockifyRequestOptions = Omit<BaseRequestOptions, "addonToken">;

export type ClockifyHeaderValue = string | number | boolean;

export type ClockifyRequestHeaders = Record<string, ClockifyHeaderValue>;

export function requestOptions(options: ClockifyRequestOptions): ClockifyRequestOptions {
    return options;
}

export function withHeaders(headers: ClockifyRequestHeaders): ClockifyRequestOptions {
    const stringified: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers)) {
        stringified[key] = String(value);
    }
    return { headers: stringified };
}

/** Sends `Idempotency-Key`. Clockify ignores it, so it does not prevent a second record. Use it for a proxy that deduplicates. */
export function withIdempotencyKey(key: string): ClockifyRequestOptions {
    const trimmed = key.trim();
    if (!trimmed) {
        throw new TypeError("Idempotency key must be a non-empty string");
    }
    return { headers: { "Idempotency-Key": trimmed } };
}

export function withRequestTimeout(timeoutInSeconds: number): ClockifyRequestOptions {
    if (!Number.isFinite(timeoutInSeconds) || timeoutInSeconds <= 0) {
        throw new RangeError("timeoutInSeconds must be a positive finite number");
    }
    return { timeoutInSeconds };
}
