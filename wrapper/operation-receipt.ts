import { ClockifyResponseDecodeError, classifyClockifyError, classifyWriteOutcome, type ClockifyErrorCode } from "./errors.js";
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
    expectsId?: true;
    changed?: boolean | ((result: WithResponseResult<T>) => boolean | undefined);
    warnings?: string[];
    next?: string[];
}

const READ_BACK_RECOVERY =
    "Read back the affected records by marker. The write may already have applied. Do not send it again.";

export async function toOperationReceipt<T>(
    promise: ResponseAwarePromise<T>,
    options: OperationReceiptOptions<T>,
): Promise<ClockifyOperationReceipt<T>> {
    const response = await withResponse(promise);
    if ((options.expectsId || response.response.expectsId) && !entityId(response.data)) {
        throw new ClockifyResponseDecodeError({
            message: "The created record has no ID.", statusCode: response.status, rawResponse: response.response,
        });
    }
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
        retryable: replaySafe !== false && classification?.retryable === true,
        ...(replaySafe !== undefined && { replaySafe }),
        recovery: replaySafe === false ? [READ_BACK_RECOVERY, ...recovery] : suggested,
    };
}

/** Returns the record's nonblank string ID, if present. */
export function entityId(value: unknown): string | undefined {
    if (value && typeof value === "object" && "id" in value) {
        const id = value.id;
        return typeof id === "string" && id.trim() ? id : undefined;
    }
    return undefined;
}
