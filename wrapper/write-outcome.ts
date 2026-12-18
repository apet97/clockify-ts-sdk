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
import { MAX_TIMER_MS, readResponse, WRITE_DEADLINE_MS } from "./src/core/request.js";
import { ClockifyApiError, ClockifyApiTimeoutError } from "./src/errors/index.js";
import type { ResponseAwarePromise } from "./with-response.js";

const CURRENT_RUN_SETTLE_DEADLINES = 2;
const BODY_READ_FAILED = Symbol.for("@apet97/clockify115-sdk.bodyReadFailed");

/** A write is refused only when it provably never left the SDK. A reply from Clockify is never proof (AM-4). */
export type WriteRefusalReason = { readonly kind: "not-sent" };

/** rate-limited: any 429, whatever its message. error-reply: another 4xx answer. Neither proves the write was not applied. */
export type PossiblyCommittedCause =
    | "timeout" | "io" | "server-error" | "redirect" | "body-too-large"
    | "rate-limited" | "error-reply" | "missing-id" | "unreadable-response";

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
    /** For an error reply: the classified code of the answer. It describes the reply, not the stored state. */
    readonly code?: ClockifyErrorCode;
    readonly serverCode?: string;
    /** For a 429: the wait the reply asked for. */
    readonly retryAfterMs?: number;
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
    /** Measure the time since the uncertain answer for an entry created in this run. */
    readonly settlement?:
        | { readonly kind: "standard" }
        | { readonly kind: "current-run-time-entry"; readonly writtenAt: number | Date; readonly writeDeadlineMs: number };
}

function uncertain(cause: PossiblyCommittedCause, error: unknown, statusCode?: number): Uncertain {
    return { status: "possibly-committed", cause, error, ...(statusCode === undefined ? {} : { statusCode }) };
}

function failure(error: unknown): Refused | Uncertain {
    const promoted = promoteApiError(error);
    const classification = classifyClockifyError(promoted);
    const status = classification?.statusCode;
    if (classifyWriteOutcome(promoted) === "definitely-failed") {
        return { status: "refused", reason: { kind: "not-sent" }, statusCode: 0, error };
    }

    const cause = error instanceof Error ? error.cause : undefined;
    const limit = error instanceof ResponseTooLargeError ? error : cause;
    if (limit instanceof ResponseTooLargeError) return uncertain("body-too-large", error, status ?? limit.statusCode);
    if (error instanceof RedirectNotAllowedError) return uncertain("redirect", error, error.status);
    if (error instanceof ClockifyResponseDecodeError || error instanceof SyntaxError) {
        return uncertain("unreadable-response", error, status);
    }
    if (error instanceof ClockifyApiTimeoutError || cause instanceof ClockifyApiTimeoutError ||
        (error instanceof Error && error.name === "TimeoutError") || (cause instanceof Error && cause.name === "TimeoutError")) {
        return uncertain("timeout", error, status);
    }
    if (status === 429) {
        const retryAfterMs = promoted instanceof RateLimitError ? promoted.retryAfterMs : undefined;
        return { ...uncertain("rate-limited", error, status), ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
    }
    const bodyLost = promoted instanceof ClockifyApiError && promoted.rawResponse !== undefined &&
        Reflect.get(promoted.rawResponse, BODY_READ_FAILED) === true;
    if (classification && !bodyLost && status !== undefined && status >= 400 && status < 500) {
        const { code, serverCode } = classification;
        return { ...uncertain("error-reply", error, status), code, ...(serverCode === undefined ? {} : { serverCode }) };
    }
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
    { lag = createClockifyLag(), extractId, settlement = { kind: "standard" } }: Pick<WriteOptions<T>, "lag" | "extractId" | "settlement"> = {},
): Promise<ReadbackOutcome<T>> {
    try {
        switch (settlement.kind) {
            case "standard":
                await lag.pause(UNCERTAIN_CREATE_SETTLE_MS);
                break;
            case "current-run-time-entry":
                if (!(settlement.writeDeadlineMs > 0 && settlement.writeDeadlineMs <= MAX_TIMER_MS / CURRENT_RUN_SETTLE_DEADLINES)) {
                    throw new RangeError("Use a positive write deadline that fits twice in one timer.");
                }
                await lag.pauseSince(settlement.writtenAt, CURRENT_RUN_SETTLE_DEADLINES * settlement.writeDeadlineMs);
                break;
            default:
                return assertNever(settlement);
        }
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

async function rawFailure(response: Response): Promise<Refused | Uncertain> {
    const statusCode = response.status;
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); }, WRITE_DEADLINE_MS);
    let text: string;
    try {
        text = await readResponse(response.clone(), controller.signal);
    } catch (error) {
        if (error instanceof ResponseTooLargeError) return uncertain("body-too-large", error, statusCode);
        return uncertain(controller.signal.aborted ? "timeout" : "unreadable-response", error, statusCode);
    } finally {
        clearTimeout(timer);
    }
    let body: unknown = text;
    try {
        body = JSON.parse(text);
    } catch {
    }
    return failure(new ClockifyApiError({ statusCode, rawResponse: response, body }));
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
        const { data, rawResponse } = "withRawResponse" in pending
            ? await pending.withRawResponse()
            : { data: await pending, rawResponse: undefined };
        if (data instanceof Response && !data.ok) {
            outcome = await rawFailure(data);
        } else {
            const extractId = rawResponse?.expectsId === true
                ? typeof options.extractId === "function" ? options.extractId : entityId
                : options.extractId ?? (rawResponse?.expectsId === false ? false : entityId);
            outcome = checkAnswer(data, extractId, data instanceof Response ? data.status : rawResponse?.status);
        }
    } catch (error) {
        outcome = failure(error);
    }

    if (outcome.status === "possibly-committed" && options.readBack) {
        return resolveUncertainWrite(options.readBack, options);
    }
    return outcome;
}
