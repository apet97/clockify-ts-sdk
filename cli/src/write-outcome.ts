import type { OperationInput } from "@apet97/clockify115-sdk/operations";
import type { ResponseAwarePromise } from "@apet97/clockify115-sdk/with-response";
import type { Command } from "commander";

import { isMutationCommand } from "./commands/leaf-command.js";

export type WriteStage =
    | "before_dispatch"
    | "dispatched_unknown"
    | "dispatched_rejected"
    | "applied_render_failed"
    | "partially_applied";

type WriteProgress =
    | { readonly kind: "sent" }
    | { readonly kind: "answered"; readonly status: number }
    | { readonly kind: "resolved" };

interface WriteAttempt {
    readonly afterAppliedWrite: boolean;
    progress: WriteProgress;
}

const attempts = new WeakMap<Command, WriteAttempt>();
const observedTransports = new WeakSet<Command>();

function applied(progress: WriteProgress): boolean {
    return progress.kind === "resolved" || (progress.kind === "answered" && isSuccess(progress.status));
}

export function isSuccess(status: number): boolean {
    return status >= 200 && status < 300;
}

function beginAttempt(command: Command): WriteAttempt {
    const previous = attempts.get(command);
    const attempt: WriteAttempt = {
        afterAppliedWrite: previous !== undefined && (previous.afterAppliedWrite || applied(previous.progress)),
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

function hasRawResponse<T>(request: PromiseLike<T> | undefined): request is ResponseAwarePromise<T> {
    return (
        request !== undefined && "withRawResponse" in request && typeof request.withRawResponse === "function"
    );
}

/** A raw answer that is Clockify's own rate-limit refusal; thrown inside the resend loop, returned after it. */
class RefusedAnswer extends Error {
    constructor(readonly response: Response, readonly refusal: { readonly retryAfterMs?: number }) {
        super("Clockify refused the write for its rate limit.");
    }
}

function retryAfterMs(response: Response): number | undefined {
    const value = response.headers.get("retry-after")?.trim();
    return value && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 : undefined;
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

async function sendOnce<T>(command: Command, send: () => PromiseLike<T>, ownBody: (body: unknown) => boolean): Promise<T> {
    let data: T;
    if (observedTransports.has(command)) {
        data = await send();
    } else {
        const attempt = beginAttempt(command);
        const request = send();
        if (hasRawResponse(request)) {
            const answer = await request.withRawResponse();
            attempt.progress = { kind: "answered", status: answer.rawResponse.status };
            return answer.data;
        }
        data = await request;
        attempt.progress = data instanceof Response ? { kind: "answered", status: data.status } : { kind: "resolved" };
    }
    // A raw answer is not thrown: read its body to tell Clockify's own refusal from any other 429.
    if (data instanceof Response && data.status === 429 && ownBody(await refusalBody(data))) {
        const wait = retryAfterMs(data);
        throw new RefusedAnswer(data, wait === undefined ? {} : { retryAfterMs: wait });
    }
    return data;
}

/** The SDK operation a write calls, so the plan, settings and role guards can refuse it before it is sent. */
export interface GuardedWrite {
    readonly client: object;
    readonly workspaceId: string | undefined;
    readonly operation: string;
    readonly input?: OperationInput;
}

/** The guard for an SDK client call made with a request of the shape `{ workspaceId, body, ...path ids }`. */
export function sdkWrite(client: object, operation: string, request: { readonly workspaceId?: string; readonly body?: unknown }): GuardedWrite {
    const { workspaceId, body, ...path } = request as Readonly<Record<string, unknown>>;
    return { client, workspaceId: typeof workspaceId === "string" ? workspaceId : undefined, operation, input: { path, body } };
}

/** Sends `request` through an SDK client method, after the SDK's write guard for `operation` passes. */
export function guardedWrite<Request extends { readonly workspaceId?: string; readonly body?: unknown }, T>(
    command: Command, client: object, operation: string, request: Request, send: (request: Request) => PromiseLike<T>,
): Promise<T> {
    return dispatchedWrite(command, () => send(request), sdkWrite(client, operation, request));
}

/** Runs the SDK's shared write guard before anything is sent; its typed refusal is thrown as it is. */
async function guardWrite(guard: GuardedWrite): Promise<void> {
    if (!guard.workspaceId) return;
    const sdk = await import("@apet97/clockify115-sdk");
    const { warnings } = await sdk.guardWrite(guard.client as Parameters<typeof sdk.guardWrite>[0], guard.workspaceId, guard.operation, guard.input);
    for (const warning of warnings) process.stderr.write(`warning: ${warning}\n`);
}

const GUARD_CODES: Readonly<Record<string, string>> = {
    plan_feature_unavailable: "feature_unavailable", settings_conflict: "invalid_request", role_access_restricted: "role_access_restricted",
};

/** The stable code and recovery of a refusal from the SDK's write guard (PlanUnavailableError, SettingsConflictError, RoleDeniedError). */
export function guardRefusal(err: unknown): { code: string; recovery: string; retryable: false } | undefined {
    if (!(err instanceof Error) || !("code" in err) || !("recovery" in err) || typeof err.recovery !== "string") return undefined;
    const code = typeof err.code === "string" ? GUARD_CODES[err.code] : undefined;
    return code === undefined ? undefined : { code, recovery: err.recovery, retryable: false };
}

/**
 * Sends a write. While Clockify refuses it for its own rate limit, which it answers before applying it, the write is
 * sent again through the SDK's `resendRefusedWrite`; no other answer is resent. A raw answer refused every time is
 * returned as it is. With `guard`, the SDK's plan, settings and role guards run first.
 */
export async function dispatchedWrite<T>(command: Command, send: () => PromiseLike<T>, guard?: GuardedWrite): Promise<T> {
    if (guard) await guardWrite(guard);
    const [{ resendRefusedWrite, clockifyRefusal }, { isClockifyRateLimitBody }] = await Promise.all([
        import("@apet97/clockify115-sdk/write-outcome"),
        import("@apet97/clockify115-sdk/errors"),
    ]);
    try {
        return await resendRefusedWrite(() => sendOnce(command, send, isClockifyRateLimitBody), {
            refusal: (error) => error instanceof RefusedAnswer ? error.refusal : clockifyRefusal(error),
        });
    } catch (error) {
        if (error instanceof RefusedAnswer) return error.response as T;
        throw error;
    }
}

export function failureStatus(cause: unknown): number | undefined {
    if (cause === null || typeof cause !== "object") return undefined;
    if ("statusCode" in cause && typeof cause.statusCode === "number") return cause.statusCode;
    if ("status" in cause && typeof cause.status === "number") return cause.status;
    return undefined;
}

export async function writeFailure(command: Command | undefined, cause: unknown) {
    if (!command || !isMutationCommand(command)) return undefined;
    const attempt = attempts.get(command);
    const status = failureStatus(cause) ?? (attempt?.progress.kind === "answered" ? attempt.progress.status : undefined);
    const stage = await writeStage(attempt, cause, status);
    const replaySafe = stage === "before_dispatch" || stage === "dispatched_rejected";
    return {
        stage,
        replaySafe,
        ...(status !== undefined && { status }),
        ...(!replaySafe && {
            retryable: false,
            recovery:
                stage === "applied_render_failed"
                    ? "The write succeeded. Read back the affected records instead of repeating the command."
                    : "Read back the affected records before repeating the command. The write may already have applied.",
        }),
    };
}

async function writeStage(attempt: WriteAttempt | undefined, cause: unknown, status: number | undefined): Promise<WriteStage> {
    if (attempt === undefined) return "before_dispatch";
    if (applied(attempt.progress) || (status !== undefined && isSuccess(status))) return "applied_render_failed";
    if (attempt.afterAppliedWrite) return "partially_applied";
    const { classifyWriteOutcome, isClockifyRateLimitRefusal } = await import("@apet97/clockify115-sdk/errors");
    // Clockify's own rate-limit refusal, on every send, applied nothing.
    return classifyWriteOutcome(cause) === "definitely-failed" || isClockifyRateLimitRefusal(cause)
        ? "dispatched_rejected"
        : "dispatched_unknown";
}
