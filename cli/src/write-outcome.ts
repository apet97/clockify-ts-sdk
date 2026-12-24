import type { ResponseAwarePromise } from "@apet97/clockify115-sdk/with-response";
import type { RateLimitRefusal } from "@apet97/clockify115-sdk/write-outcome";
import type { Command } from "commander";

import { isMutationCommand } from "./commands/leaf-command.js";

export type WriteStage =
    | "before_dispatch"
    | "dispatched_unknown"
    | "dispatched_rejected"
    | "applied_render_failed"
    | "partially_applied";

type WriteProgress =
    /** A check or a new read runs before the next send. Clockify refused the earlier sends, if any, so this write applied nothing. */
    | { readonly kind: "unsent" }
    | { readonly kind: "sent" }
    | { readonly kind: "answered"; readonly status: number }
    /** A success whose answer holds a record. An empty one, or a page of a proxy, does not show that Clockify stored the write. */
    | { readonly kind: "applied"; readonly status?: number };

interface WriteAttempt {
    readonly afterAppliedWrite: boolean;
    progress: WriteProgress;
}

const attempts = new WeakMap<Command, WriteAttempt>();
/** The record that a general write of the command changes without naming it. Such a write is sent once. */
const currentRecords = new WeakMap<Command, string>();
const observedTransports = new WeakSet<Command>();

export function isSuccess(status: number): boolean {
    return status >= 200 && status < 300;
}

function beginAttempt(command: Command): WriteAttempt {
    const previous = attempts.get(command);
    const attempt: WriteAttempt = {
        // A success without a record counts too: the command went on after it, so the whole command is not safe to repeat.
        afterAppliedWrite: previous !== undefined &&
            (previous.afterAppliedWrite || previous.progress.kind === "applied" || isSuccess(answeredStatus(previous) ?? 0)),
        progress: { kind: "sent" },
    };
    attempts.set(command, attempt);
    return attempt;
}

export function observeWriteTransport(command: Command): typeof fetch {
    observedTransports.add(command);
    return async (input, init) => {
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        if (method === "GET" || method === "HEAD" || method === "OPTIONS") return fetch(input, init);
        const attempt = beginAttempt(command);
        const response = await fetch(input, init);
        attempt.progress = { kind: "answered", status: response.status };
        return response;
    };
}

function answeredStatus(attempt: WriteAttempt | undefined): number | undefined {
    return attempt && "status" in attempt.progress ? attempt.progress.status : undefined;
}

function hasRawResponse<T>(request: PromiseLike<T> | undefined): request is ResponseAwarePromise<T> {
    return (
        request !== undefined && "withRawResponse" in request && typeof request.withRawResponse === "function"
    );
}

/** A raw answer that is Clockify's own rate-limit refusal; thrown inside the resend loop, returned after it. */
class RefusedAnswer extends Error {
    constructor(readonly response: Response, readonly refusal: RateLimitRefusal) {
        super("Clockify refused the write for its rate limit.");
    }
}

/** Evidence is read only from a complete UTF-8 JSON body of at most 64 KiB, as in the SDK's refusal check. */
const MAX_REFUSAL_BYTES = 64 * 1024;

async function refusalBody(response: Response): Promise<unknown> {
    const reader: ReadableStreamDefaultReader<Uint8Array> | undefined = response.clone().body?.getReader();
    if (!reader) return undefined;
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > MAX_REFUSAL_BYTES) return undefined;
            chunks.push(value);
        }
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as unknown;
    } catch {
        return undefined;
    } finally {
        void reader.cancel().catch(() => undefined);
    }
}

async function sendOnce<T>(command: Command, send: () => PromiseLike<T>, refusalOf?: (answer: Response, body: unknown) => RateLimitRefusal | undefined): Promise<T> {
    let data: T;
    if (observedTransports.has(command)) {
        data = await send();
    } else {
        const attempt = beginAttempt(command);
        const request = send();
        if (hasRawResponse(request)) {
            const answer = await request.withRawResponse();
            attempt.progress = { kind: "answered", status: answer.rawResponse.status };
            data = answer.data;
        } else data = await request;
    }
    const attempt = attempts.get(command);
    if (attempt && data !== null && typeof data === "object") {
        const status = data instanceof Response ? data.status : answeredStatus(attempt);
        attempt.progress = status === undefined || isSuccess(status) ? { kind: "applied", ...(status !== undefined && { status }) } : { kind: "answered", status };
    }
    // A raw answer is not thrown: read its body to tell Clockify's own refusal from any other 429.
    if (refusalOf && data instanceof Response && data.status === 429) {
        const refusal = refusalOf(data, await refusalBody(data));
        if (refusal) throw new RefusedAnswer(data, refusal);
    }
    return data;
}

const GUARD_CODES: Readonly<Record<string, string>> = {
    plan_feature_unavailable: "feature_unavailable", settings_conflict: "invalid_request", role_access_restricted: "role_access_restricted",
};

/** The stable code and recovery of a refusal from the SDK's write guard (PlanUnavailableError, SettingsConflictError, RoleDeniedError, OperationInputError). */
export function guardRefusal(err: unknown): { code: string; recovery: string; retryable: false } | undefined {
    if (err instanceof Error && err.name === "OperationInputError") {
        return { code: "invalid_request", recovery: "This write was not sent. Correct the value, then repeat it.", retryable: false };
    }
    if (!(err instanceof Error) || !("code" in err) || !("recovery" in err) || typeof err.recovery !== "string") return undefined;
    const code = typeof err.code === "string" ? GUARD_CODES[err.code] : undefined;
    return code === undefined ? undefined : { code, recovery: err.recovery, retryable: false };
}

/**
 * Sends a write. While Clockify refuses it for its own rate limit, which it answers before applying it, the write is
 * sent again through the SDK's `resendRefusedWrite`; no other answer is resent. A raw answer refused every time is
 * returned as it is. The client's write policy (the SDK's plan, settings and role guard) runs inside `send`.
 * `beforeResend` runs after each pause, because another client can change the record during it; what it throws ends the
 * write.
 */
export async function dispatchedWrite<T>(command: Command, send: () => PromiseLike<T>, beforeResend?: () => Promise<void>): Promise<T> {
    const [{ resendRefusedWrite, clockifyRefusal }, { RateLimitError }] = await Promise.all([
        import("@apet97/clockify115-sdk/write-outcome"),
        import("@apet97/clockify115-sdk/errors"),
    ]);
    try {
        return await resendRefusedWrite(() => sendOnce(command, send, (rawResponse, body) => clockifyRefusal(new RateLimitError({ statusCode: 429, body, rawResponse }))), {
            refusal: (error) => error instanceof RefusedAnswer ? error.refusal : clockifyRefusal(error),
            ...(beforeResend && { beforeResend: () => unsent(command, beforeResend) }),
        });
    } catch (error) {
        if (error instanceof RefusedAnswer) return error.response as T;
        throw error;
    }
}

/**
 * Sends the write of a general call. `record` is what it changes without naming it (the SDK's `currentRecord`), such as the
 * running timer. After a pause that can be another record, and only the caller knows which one was meant, so the write is
 * sent once. Every other write goes through `dispatchedWrite`.
 */
export async function generalWrite<T>(command: Command, record: string | undefined, send: () => PromiseLike<T>): Promise<T> {
    if (record === undefined) return dispatchedWrite(command, send);
    currentRecords.set(command, record);
    return sendOnce(command, send);
}

/** The next step after Clockify's rate limit refused a write that is sent once. */
export const readAgain = (record: string): string =>
    `Nothing was applied. The ${record} can be another one now, so read it again before you repeat this write.`;

async function unsent(command: Command, check: () => Promise<void>): Promise<void> {
    beginAttempt(command).progress = { kind: "unsent" };
    await check();
}

/** Sends a write that stands on a check of the current record: `check` runs before each send. */
export async function checkedWrite<T>(command: Command, check: () => Promise<void>, send: () => PromiseLike<T>): Promise<T> {
    await unsent(command, check);
    return dispatchedWrite(command, send, check);
}

/**
 * Sends a full replacement. `build` reads the record and makes the body from it, before the first send (unless the caller
 * already has that body: `first`) and again before each resend. The first body would undo what another client changed
 * during the pause.
 */
export async function replacingWrite<Body, T>(
    command: Command,
    build: () => Promise<Body>,
    send: (body: Body) => PromiseLike<T>,
    first?: Body,
): Promise<T> {
    let body = first ?? await build();
    return dispatchedWrite(command, () => send(body), async () => { body = await build(); });
}

export function failureStatus(cause: unknown): number | undefined {
    if (cause === null || typeof cause !== "object") return undefined;
    if ("statusCode" in cause && typeof cause.statusCode === "number") return cause.statusCode;
    if ("status" in cause && typeof cause.status === "number") return cause.status;
    return undefined;
}

/**
 * Whether Clockify answered with an error that has its own next step: a 4xx other than 429. Such an answer to a write does not
 * prove that nothing was applied (AM-4), so the read-back comes first and this step after it.
 */
export function hasOwnAdvice(cause: unknown): boolean {
    const status = failureStatus(cause);
    return status !== undefined && status >= 400 && status < 500 && status !== 429;
}

export async function writeFailure(command: Command | undefined, cause: unknown) {
    if (!command || !isMutationCommand(command)) return undefined;
    const attempt = attempts.get(command);
    const status = failureStatus(cause) ?? answeredStatus(attempt);
    const stage = await writeStage(attempt, cause);
    const replaySafe = stage === "before_dispatch" || stage === "dispatched_rejected";
    // Of the answers with 429, only Clockify's own refusal is a rejection.
    const record = stage === "dispatched_rejected" && status === 429 ? currentRecords.get(command) : undefined;
    return {
        stage,
        replaySafe,
        ...(status !== undefined && { status }),
        ...(record !== undefined && { retryable: false, recovery: readAgain(record) }),
        ...(!replaySafe && {
            retryable: false,
            recovery: "Read back the affected records before repeating the command. The write may already have applied.",
        }),
    };
}

async function writeStage(attempt: WriteAttempt | undefined, cause: unknown): Promise<WriteStage> {
    if (attempt === undefined) return "before_dispatch";
    if (attempt.progress.kind === "applied") return "applied_render_failed";
    if (attempt.afterAppliedWrite) return "partially_applied";
    if (attempt.progress.kind === "unsent") return "dispatched_rejected";
    const { classifyWriteOutcome, isClockifyRateLimitRefusal } = await import("@apet97/clockify115-sdk/errors");
    // Clockify's own rate-limit refusal, on every send, applied nothing.
    return classifyWriteOutcome(cause) === "definitely-failed" || isClockifyRateLimitRefusal(cause)
        ? "dispatched_rejected"
        : "dispatched_unknown";
}
