import { ResponseTooLargeError } from "./bounded-fetch.js";
import {
    classifyClockifyError,
    classifyWriteOutcome,
    ClockifyResponseDecodeError,
    promoteApiError,
    RateLimitError,
    type ClockifyErrorCode,
} from "./errors.js";
import { assertNever } from "./internal/assert-never.js";
import { RedirectNotAllowedError } from "./internal/redirect-not-allowed-error.js";
import { createClockifyLag, UNCERTAIN_CREATE_SETTLE_MS, type ClockifyLag } from "./lag.js";
import { entityId } from "./operation-receipt.js";
import { ClockifyApiTimeoutError } from "./src/errors/index.js";
import type { ResponseAwarePromise } from "./with-response.js";

type ProviderRefusal<Kind extends string> = {
    readonly kind: Kind;
    readonly code: ClockifyErrorCode;
    readonly serverCode?: string;
};

export type WriteRefusalReason =
    | { readonly kind: "not-sent" }
    | { readonly kind: "rate-limited"; readonly retryAfterMs?: number }
    | ProviderRefusal<"auth">
    | ProviderRefusal<"not-found">
    | ProviderRefusal<"conflict">
    | ProviderRefusal<"validation">;

export type PossiblyCommittedCause =
    | "timeout" | "io" | "server-error" | "redirect" | "body-too-large"
    | "proxy-rate-limit" | "missing-id" | "unreadable-response";

type Created<T> = { readonly status: "created"; readonly value: T };
type Refused = {
    readonly status: "refused";
    readonly reason: WriteRefusalReason;
    readonly statusCode: number;
    readonly error: unknown;
};
type Uncertain = {
    readonly status: "possibly-committed";
    readonly cause: PossiblyCommittedCause;
    readonly statusCode?: number;
    readonly error: unknown;
};

/** An unsent request has status code zero. No uncertain result permits a repeat. */
export type WriteOutcome<T> = Created<T> | Refused | Uncertain;

export type ReadbackOutcome<T> =
    | { readonly status: "found"; readonly value: T }
    | { readonly status: "absent" }
    | { readonly status: "unreadable"; readonly reason: string; readonly error: unknown };

type Write<T> = () => Promise<T> | ResponseAwarePromise<T>;
type ReadBack<T> = () => Promise<ReadbackOutcome<T>>;

export interface WriteOptions<T> {
    /** Defaults to the string id field. Use false for a write that has no response ID. */
    readonly extractId?: ((value: T) => string | null | undefined) | false;
    /** Search by the original marker. Return absent only after a complete search. */
    readonly readBack?: ReadBack<T>;
    readonly lag?: ClockifyLag;
}

function uncertain(cause: PossiblyCommittedCause, error: unknown, statusCode?: number): Uncertain {
    return { status: "possibly-committed", cause, error, ...(statusCode === undefined ? {} : { statusCode }) };
}

function failure(error: unknown): Refused | Uncertain {
    const promoted = promoteApiError(error);
    const classification = classifyClockifyError(promoted);
    const status = classification?.statusCode;
    if (classifyWriteOutcome(promoted) === "definitely-failed") {
        let reason: WriteRefusalReason;
        if (!classification || status === undefined) {
            reason = { kind: "not-sent" };
        } else if (status === 429 && promoted instanceof RateLimitError) {
            const { retryAfterMs } = promoted;
            reason = { kind: "rate-limited", ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
        } else {
            const { code, serverCode } = classification;
            const kind = status === 401 || status === 403 ? "auth" :
                code === "not_found" ? "not-found" : code === "conflict" ? "conflict" : "validation";
            reason = { kind, code, ...(serverCode === undefined ? {} : { serverCode }) };
        }
        return { status: "refused", reason, statusCode: status ?? 0, error };
    }

    const cause = error instanceof Error ? error.cause : undefined;
    const limit = error instanceof ResponseTooLargeError ? error : cause;
    if (limit instanceof ResponseTooLargeError) return uncertain("body-too-large", error, limit.statusCode ?? status);
    if (error instanceof RedirectNotAllowedError) return uncertain("redirect", error, error.status);
    if (error instanceof ClockifyResponseDecodeError || error instanceof SyntaxError) {
        return uncertain("unreadable-response", error, status);
    }
    if (error instanceof ClockifyApiTimeoutError || cause instanceof ClockifyApiTimeoutError ||
        (error instanceof Error && error.name === "TimeoutError") || (cause instanceof Error && cause.name === "TimeoutError")) {
        return uncertain("timeout", error, status);
    }
    if (status === 429) return uncertain("proxy-rate-limit", error, status);
    if (status !== undefined && status >= 500) return uncertain("server-error", error, status);
    if (status !== undefined && status >= 300 && status < 400) return uncertain("redirect", error, status);
    return uncertain("io", error, status);
}

function checkAnswer<T>(
    value: T,
    extractId: WriteOptions<T>["extractId"] = entityId,
    statusCode?: number,
): Created<T> | Uncertain {
    if (extractId !== false) {
        try {
            if (extractId === entityId && (value == null || typeof value !== "object")) {
                return uncertain("unreadable-response", new Error("The response did not contain a record."), statusCode);
            }
            const id = extractId(value);
            if (typeof id !== "string" || !id.trim()) {
                return uncertain("missing-id", new Error("The record has no ID."), statusCode);
            }
        } catch (error) {
            return uncertain("unreadable-response", error, statusCode);
        }
    }
    return { status: "created", value };
}

/** Waits for a write to settle and checks an empty marker search once more. Never sends a write. */
export async function resolveUncertainWrite<T>(
    readBack: ReadBack<T>,
    { lag = createClockifyLag(), extractId }: Pick<WriteOptions<T>, "lag" | "extractId"> = {},
): Promise<ReadbackOutcome<T>> {
    try {
        await lag.pause(UNCERTAIN_CREATE_SETTLE_MS);
        const result = await lag.confirmedAbsent(readBack);
        switch (result.status) {
            case "absent":
            case "unreadable":
                return result;
            case "found": {
                const checked = checkAnswer(result.value, extractId);
                if (checked.status === "created") return result;
                return { status: "unreadable", reason: checked.cause, error: checked.error };
            }
            default:
                return assertNever(result);
        }
    } catch (error) {
        return { status: "unreadable", reason: "The marker search did not complete.", error };
    }
}

/** Runs a typed write once. Only an uncertain answer starts a supplied marker search. */
export function runWrite<T>(write: Write<T>, options?: WriteOptions<T> & { readBack?: never }): Promise<WriteOutcome<T>>;
export function runWrite<T>(
    write: Write<T>,
    options: WriteOptions<T> & { readBack: ReadBack<T> },
): Promise<Created<T> | Refused | ReadbackOutcome<T>>;
export function runWrite<T>(write: Write<T>, options: WriteOptions<T>): Promise<WriteOutcome<T> | ReadbackOutcome<T>>;
export async function runWrite<T>(
    write: Write<T>,
    options: WriteOptions<T> = {},
): Promise<WriteOutcome<T> | ReadbackOutcome<T>> {
    let outcome: WriteOutcome<T>;
    try {
        const pending = write();
        if ("withRawResponse" in pending) {
            const { data, rawResponse } = await pending.withRawResponse();
            outcome = checkAnswer(data, options.extractId, rawResponse.status);
        } else {
            outcome = checkAnswer(await pending, options.extractId);
        }
    } catch (error) {
        outcome = failure(error);
    }

    if (outcome.status === "possibly-committed" && options.readBack) {
        return resolveUncertainWrite(options.readBack, options);
    }
    return outcome;
}
