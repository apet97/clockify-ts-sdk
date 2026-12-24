import { ResponseTooLargeError } from "./bounded-fetch.js";
import {
    classifyClockifyError,
    classifyWriteOutcome,
    ClockifyResponseDecodeError,
    isClockifyRateLimitRefusal,
    promoteApiError,
    RateLimitError,
    type ClockifyErrorCode,
} from "./errors.js";
import { deadlines, lag as lagPolicy, retry } from "./generated/behavior-policy.js";
import { assertNever } from "./internal/assert-never.js";
import { rateLimitSentence } from "./internal/rate-limit-sentence.js";
import { RedirectNotAllowedError } from "./internal/redirect-not-allowed-error.js";
import { createClockifyLag, type ClockifyLag } from "./lag.js";
import { entityId } from "./operation-receipt.js";
import { MAX_TIMER_MS, readResponse } from "./src/core/request.js";
import { ClockifyApiError, ClockifyApiTimeoutError } from "./src/errors/index.js";
import type { ResponseAwarePromise } from "./with-response.js";

const BODY_READ_FAILED = Symbol.for("@apet97/clockify115-sdk.bodyReadFailed");

/**
 * A write is refused when it provably never left the SDK, or when Clockify refused every send for its own rate
 * limit: a 429 whose body `message` is "Too many requests!" or "Too many requests" is answered before the write
 * is applied (`rate.apiKey.applied`, `rate.addon.applied`). Any other reply is not proof (AM-4).
 */
export type WriteRefusalReason =
    | { readonly kind: "not-sent" }
    | {
        readonly kind: "rate-limited";
        /** Sends Clockify refused, the first one included. */
        readonly sends: number;
        /** The wait the last refusal asked for. */
        readonly retryAfterMs?: number;
    };

/**
 * rate-limited: a 429 without Clockify's own rate-limit message, which may come from something in front of
 * Clockify, or one after an earlier ambiguous attempt or an applied step of the same operation. error-reply: another
 * 4xx answer. Neither proves the write was not applied.
 */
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

/** An unsent request has status code zero, a rate-limit refusal 429. No uncertain result permits a repeat. */
export type WriteOutcome<T> = Created<T> | Refused | Uncertain;

export type ReadbackOutcome<T> =
    | { readonly status: "found"; readonly value: T }
    | { readonly status: "absent" }
    | { readonly status: "unreadable"; readonly reason: string; readonly error: unknown };

type Write<T> = () => Promise<T> | ResponseAwarePromise<T>;
type ReadBack<T> = () => Promise<ReadbackOutcome<T>>;

/** Also the {@link RefusedWriteOptions} of a write Clockify refuses for its own rate limit. */
export interface WriteOptions<T> extends RefusedWriteOptions {
    /**
     * Defaults to the string id field. Use false for a write that has no response ID. A typed method that returns no
     * record needs false only with `readBack`: when its answer is lost, the found record is checked for an ID. The
     * `Response` of a raw `client.fetch` is not read, so it counts as created without an ID when it is ok.
     */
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
    // The error itself and not its promoted copy, which does not carry the mark of a call that was not sent.
    if (classifyWriteOutcome(error) === "definitely-failed") {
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
    // A synchronous check cannot read the ID in the body of a raw answer. Its status says that Clockify applied the write.
    const raw = extractId === entityId && value instanceof Response && value.ok;
    if (extractId !== false && !raw) {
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
                await lag.pause(lagPolicy.uncertainCreate);
                break;
            case "current-run-time-entry":
                if (!(settlement.writeDeadlineMs > 0 && settlement.writeDeadlineMs <= MAX_TIMER_MS / lagPolicy.currentEntry)) {
                    throw new RangeError("Use a positive write deadline that fits twice in one timer.");
                }
                await lag.pauseSince(settlement.writtenAt, lagPolicy.currentEntry * settlement.writeDeadlineMs);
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
    const timer = setTimeout(() => { controller.abort(); }, deadlines.write);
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

/**
 * The pause before resending a write Clockify refused for its rate limit, the first resend being 0: the refusal's
 * Retry-After (at most `retry.cap`), or else `retry.refusedWritePause` doubled per resend up to `retry.refusedWriteCap`
 * times it. A jitter of up to half that base is added, drawn from `random` (0 to below 1), so writers refused together
 * do not all resend at once.
 */
export function refusalPauseMs(resend: number, retryAfterMs?: number, random: () => number = Math.random): number {
    const base = retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0
        ? Math.min(retryAfterMs, retry.cap)
        : retry.refusedWritePause * Math.min(2 ** resend, retry.refusedWriteCap);
    const draw = random();
    return base + Math.floor(base / 2 * (Number.isFinite(draw) ? Math.min(Math.max(draw, 0), 1) : 0));
}

function pause(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
        const done = (sent: boolean) => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", stop);
            resolve(sent);
        };
        const stop = () => { done(false); };
        const timer = setTimeout(() => { done(true); }, ms);
        signal?.addEventListener("abort", stop, { once: true });
    });
}

/** How a write that Clockify refused for its own rate limit is sent again. */
export interface RefusedWriteOptions {
    /**
     * How often a write that Clockify refused for its own rate limit is sent again. Defaults to
     * `retry.refusedWrites` (10); 0 sends it once. Each resend waits {@link refusalPauseMs}.
     */
    readonly rateLimitRetries?: number;
    /**
     * Runs after each pause, before the write is sent again. Check here what the write depends on: a job's fence or
     * lease, or the record that its body was built from, because another client can change the record during the pause.
     * What it throws ends the write with that error; nothing was applied, because Clockify refused the earlier send.
     */
    readonly beforeResend?: () => void | Promise<void>;
    /** Ends the pause before a resend, and stops the resend while `beforeResend` runs. The outcome is then the refusal. */
    readonly signal?: AbortSignal;
    /** The jitter source, 0 to below 1. Defaults to `Math.random`; pass a fixed one in tests. */
    readonly random?: () => number;
    /** Epoch milliseconds: no resend starts at or after it, and none waits for a pause that ends then. The refusal stands. */
    readonly deadline?: number;
}

/** Clockify's own rate-limit refusal of one send, with the wait it asked for. */
export interface RateLimitRefusal {
    readonly retryAfterMs?: number;
    /** Clockify named a limit for each hour, as on a Free workspace. A pause of seconds does not help, so the write is not sent again. */
    readonly hourly?: true;
}

/** Clockify's own rate-limit refusal of a failed SDK call ({@link isClockifyRateLimitRefusal}), or undefined. */
export function clockifyRefusal(error: unknown): RateLimitRefusal | undefined {
    if (!isClockifyRateLimitRefusal(error)) return undefined;
    const promoted = promoteApiError(error);
    if (!(promoted instanceof RateLimitError)) return {};
    const { retryAfterMs, body } = promoted;
    return {
        ...(retryAfterMs !== undefined && { retryAfterMs }),
        ...(/\bper hour\b/i.test(rateLimitSentence(body) ?? "") && { hourly: true }),
    };
}

function retriesOf(options: RefusedWriteOptions): number {
    const retries = options.rateLimitRetries ?? retry.refusedWrites;
    if (!Number.isSafeInteger(retries) || retries < 0) throw new RangeError("rateLimitRetries must be a whole number of at least 0.");
    return retries;
}

/**
 * The one resend loop for writes (AM-4): `send` runs, and while `refusalOf` finds Clockify's own rate-limit refusal in
 * its result, it runs again after {@link refusalPauseMs}, at most `rateLimitRetries` times, with `beforeResend` before
 * each resend. A refusal for an hourly limit ends the loop, and so does any other result: no other answer is ever resent. Resolves with the last result and the
 * number of sends.
 */
async function sendWhileRefused<R>(
    send: () => Promise<R>,
    refusalOf: (result: R) => RateLimitRefusal | undefined,
    options: RefusedWriteOptions,
): Promise<{ readonly result: R; readonly sends: number; readonly refusal?: RateLimitRefusal }> {
    const retries = retriesOf(options);
    for (let sends = 1; ; sends++) {
        const result = await send();
        const refusal = refusalOf(result);
        if (!refusal) return { result, sends };
        if (sends > retries || refusal.hourly) return { result, sends, refusal };
        const wait = refusalPauseMs(sends - 1, refusal.retryAfterMs, options.random);
        if (options.deadline !== undefined && Date.now() + wait >= options.deadline) return { result, sends, refusal };
        if (!(await pause(wait, options.signal))) return { result, sends, refusal };
        await options.beforeResend?.();
        // The check can take long. A call that was cancelled or ran out of time during it sends nothing more.
        if (options.signal?.aborted || (options.deadline !== undefined && Date.now() >= options.deadline)) return { result, sends, refusal };
    }
}

/**
 * Sends a write, and sends it again while Clockify refuses it for its own rate limit (a 429 whose body `message` is
 * "Too many requests!" or "Too many requests", which Clockify answers before applying the write). Resolves with the
 * write's value, or rejects with the last error: a refusal on every send, one for an hourly limit, or any other failure,
 * which is never resent.
 * A raw `client.fetch` does not reject for a 429: it is sent again too, and the last `Response` is the result.
 * `refusal` tells such a refusal from a failure; it defaults to {@link clockifyRefusal} for SDK errors.
 */
export async function resendRefusedWrite<T>(
    send: () => PromiseLike<T>,
    options: RefusedWriteOptions & { readonly refusal?: (error: unknown) => RateLimitRefusal | undefined } = {},
): Promise<T> {
    const refusal = options.refusal ?? clockifyRefusal;
    const { result } = await sendWhileRefused(
        async (): Promise<{ readonly ok: true; readonly value: T; readonly error?: unknown } | { readonly ok: false; readonly error: unknown }> => {
            try {
                const value = await send();
                return { ok: true, value, ...(value instanceof Response && value.status === 429 && { error: (await rawFailure(value)).error }) };
            } catch (error) {
                return { ok: false, error };
            }
        },
        (answer) => answer.ok && answer.error === undefined ? undefined : refusal(answer.error),
        options,
    );
    if (!result.ok) throw result.error;
    return result.value;
}

async function sendOnce<T>(write: Write<T>, options: WriteOptions<T>): Promise<WriteOutcome<T>> {
    try {
        const pending = write();
        const { data, rawResponse } = "withRawResponse" in pending
            ? await pending.withRawResponse()
            : { data: await pending, rawResponse: undefined };
        if (data instanceof Response && !data.ok) return await rawFailure(data);
        const extractId = rawResponse?.expectsId === true
            ? typeof options.extractId === "function" ? options.extractId : entityId
            : options.extractId ?? (rawResponse?.expectsId === false ? false : entityId);
        return checkAnswer(data, extractId, data instanceof Response ? data.status : rawResponse?.status);
    } catch (error) {
        return failure(error);
    }
}

/**
 * Runs a typed write. `write` sends one write and nothing after it, because its last answer decides: a read that
 * Clockify's rate limit refuses after an applied write would count as a refused write. Read the record back in
 * `readBack` or after this call. A write Clockify refused for its own rate limit is sent again after a pause, at most
 * `rateLimitRetries` times, with `beforeResend` before each resend; no other answer is ever resent. Only an
 * uncertain answer starts a supplied marker search.
 */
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
    const { result: outcome, sends, refusal } = await sendWhileRefused(
        () => sendOnce(write, options),
        (answer) => answer.status === "possibly-committed" && answer.cause === "rate-limited" ? clockifyRefusal(answer.error) : undefined,
        options,
    );
    if (refusal) {
        // Clockify's own rate limit refused every send before applying it.
        return {
            status: "refused",
            reason: { kind: "rate-limited", sends, ...(refusal.retryAfterMs === undefined ? {} : { retryAfterMs: refusal.retryAfterMs }) },
            statusCode: 429,
            error: (outcome as Uncertain).error,
        };
    }

    if (outcome.status === "possibly-committed" && options.readBack) {
        return resolveUncertainWrite(options.readBack, options);
    }
    return outcome;
}
