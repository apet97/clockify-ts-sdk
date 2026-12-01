import { classifyClockifyError, classifyWriteOutcome, type ClockifyErrorCode } from "./errors.js";
import { getRateLimit, type RateLimitSnapshot } from "./rate-limit.js";
import {
    withResponse,
    type ResponseAwarePromise,
    type WithResponseResult,
} from "./with-response.js";

export interface ClockifyOperationReceipt<T> {
    ok: true;
    action: string;
    data: T;
    status: number;
    headers: Headers;
    requestId?: string | undefined;
    rateLimit?: RateLimitSnapshot | undefined;
    changed?: boolean | undefined;
    warnings: string[];
    next: string[];
}

export interface ClockifyOperationErrorReceipt {
    ok: false;
    action: string;
    code: ClockifyErrorCode | "unknown";
    message: string;
    status?: number | undefined;
    retryable: boolean;
    replaySafe?: boolean;
    recovery: string[];
}

export type ClockifyOperationResult<T> =
    | ClockifyOperationReceipt<T>
    | ClockifyOperationErrorReceipt;

export interface OperationReceiptOptions<T> {
    action: string;
    changed?: boolean | ((result: WithResponseResult<T>) => boolean | undefined);
    warnings?: string[];
    next?: string[];
}

const READ_BACK_RECOVERY =
    "Read back the affected records before repeating the operation. The write may already have applied.";

export async function toOperationReceipt<T>(
    promise: ResponseAwarePromise<T>,
    options: OperationReceiptOptions<T>,
): Promise<ClockifyOperationReceipt<T>> {
    const response = await withResponse(promise);
    const changed =
        typeof options.changed === "function" ? options.changed(response) : options.changed;
    const rateLimit = getRateLimit(response.headers);
    const hasRateLimit =
        rateLimit.limit !== undefined ||
        rateLimit.remaining !== undefined ||
        rateLimit.resetAt !== undefined;

    return {
        ok: true,
        action: options.action,
        data: response.data,
        status: response.status,
        headers: response.headers,
        requestId: response.requestId,
        rateLimit: hasRateLimit ? rateLimit : undefined,
        changed,
        warnings: options.warnings ?? [],
        next: options.next ?? [],
    };
}

export function toOperationErrorReceipt(
    action: string,
    error: unknown,
    recovery: string[] = [],
    context?: { write: true },
): ClockifyOperationErrorReceipt {
    const classification = classifyClockifyError(error);
    const fallback = error instanceof Error ? error.message : String(error);
    const suggested = recovery.length > 0
        ? recovery
        : classification
          ? [classification.recovery]
          : ["Inspect the error and retry only when the operation is idempotent."];
    const replaySafe = context ? classifyWriteOutcome(error) === "definitely-failed" : undefined;

    return {
        ok: false,
        action,
        code: classification?.code ?? "unknown",
        message: classification?.message ?? fallback,
        status: classification?.statusCode,
        retryable: classification?.retryable ?? false,
        ...(replaySafe !== undefined && { replaySafe }),
        recovery: replaySafe === false ? [READ_BACK_RECOVERY, ...recovery] : suggested,
    };
}

/**
 * @public
 * Pull a string `id` from an SDK response without scattering
 * `as { id?: string }` across CLI or MCP code. A wrong-shaped value yields
 * `undefined`, never a silently typed absent field.
 */
export function entityId(value: unknown): string | undefined {
    if (value && typeof value === "object" && "id" in value) {
        const id = (value as { id?: unknown }).id;
        return typeof id === "string" ? id : undefined;
    }
    return undefined;
}
