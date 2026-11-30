/**
 * Operation receipt seam. Normalizes a generated SDK call into the same
 * success/error vocabulary the CLI and MCP surfaces use: status, headers,
 * request id, rate limit, stable error code, and recovery hints.
 */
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
    /** Whether the error itself is transient. Says nothing about a write that may already have applied. */
    retryable: boolean;
    /** Writes only (`{ write: true }`): `false` when the write may have applied, so read it back first. */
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

/** Wrap a generated SDK call into a success receipt with response metadata. */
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

/**
 * Turn a thrown error into a recovery-oriented receipt without rethrowing.
 *
 * For a write, pass `{ write: true }`: the receipt then carries `replaySafe`,
 * derived from {@link classifyWriteOutcome}. `retryable` describes the error
 * alone and stays `true` for a lost response whose write may have applied, so
 * decide whether to repeat a write on `replaySafe`.
 *
 * @example
 * ```ts
 * try {
 *     await client.tags.create({ workspaceId, name: "Deep work" });
 * } catch (error) {
 *     const receipt = toOperationErrorReceipt("tags.create", error, [], { write: true });
 *     if (!receipt.replaySafe) console.error(receipt.recovery); // read back before repeating
 * }
 * ```
 */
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
        // The error's own hint can say "retry with backoff". Only the caller's
        // recovery lines survive next to the read-back instruction.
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
