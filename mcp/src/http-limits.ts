import { policy } from "@apet97/clockify115-sdk/behavior";

const MAX_BODY_BYTES = policy.deadlines.mcpBody;

export const DEFAULT_BODY_LIMIT = MAX_BODY_BYTES;
export const DEFAULT_MAX_CONCURRENT_MCP_REQUESTS = 64;
export const MAX_CONCURRENT_MCP_REQUESTS = 10_000;
export const DEFAULT_CONCURRENCY_PER_CALLER = 8;
export const MAX_CONCURRENCY_PER_CALLER = 10_000;
export const DEFAULT_VERIFICATION_TTL_SECONDS = 60;
export const MAX_VERIFICATION_TTL_SECONDS = 300;
/** Not read any more: without a setting, the limits of the SDK hold. The model cites this line for `deadlines.mcpDefault`, so remove both together. */
export const DEFAULT_CLOCKIFY_TIMEOUT_SECONDS = policy.deadlines.mcpDefault;
export const MAX_CLOCKIFY_TIMEOUT_SECONDS = policy.deadlines.mcpMax;

export function requireBodyLimit(value: number | undefined): number {
    const limit = value ?? DEFAULT_BODY_LIMIT;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_BODY_BYTES) {
        throw new Error("request body limit must be between 1 byte and 1 MiB");
    }
    return limit;
}

export function requireMaxConcurrentMcpRequests(
    value: number | undefined,
): number {
    const limit = value ?? DEFAULT_MAX_CONCURRENT_MCP_REQUESTS;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_CONCURRENT_MCP_REQUESTS) {
        throw new Error(`maximum concurrent MCP requests must be between 1 and ${MAX_CONCURRENT_MCP_REQUESTS}`);
    }
    return limit;
}

export function validDeclaredLength(value: string, limit: number): boolean {
    if (!/^\d+$/u.test(value)) return false;
    const bytes = Number(value);
    return Number.isSafeInteger(bytes) && bytes <= limit;
}

export function isJsonMediaType(value: string | null): boolean {
    return value?.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}
