import type { ResponseAwarePromise } from "clockify-sdk-ts-115/with-response";
import type { Command } from "commander";

import { isMutationCommand } from "./commands/leaf-command.js";

export type WriteStage =
    | "before_dispatch"
    | "dispatched_unknown"
    | "dispatched_rejected"
    | "applied_render_failed"
    | "partially_applied";

/** How far one write got, as far as the CLI could see. */
type WriteProgress =
    | { readonly kind: "sent" }
    | { readonly kind: "answered"; readonly status: number }
    // An injected client resolved without exposing its response.
    | { readonly kind: "resolved" };

interface WriteAttempt {
    /** An earlier write of the same command applied. */
    readonly afterAppliedWrite: boolean;
    progress: WriteProgress;
}

const attempts = new WeakMap<Command, WriteAttempt>();
const observedTransports = new WeakSet<Command>();

function applied(progress: WriteProgress): boolean {
    return progress.kind === "resolved" || (progress.kind === "answered" && isSuccess(progress.status));
}

function isSuccess(status: number): boolean {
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

/** The production transport sees the request after SDK validation and the response before decoding. */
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

/** An injected client owns its transport. Track its mutation call, including the SDK's raw status if available. */
export async function dispatchedWrite<T>(command: Command, request: PromiseLike<T>): Promise<T> {
    if (observedTransports.has(command)) return await request;
    const attempt = beginAttempt(command);
    if (hasRawResponse(request)) {
        const { data, rawResponse } = await request.withRawResponse();
        attempt.progress = { kind: "answered", status: rawResponse.status };
        return data;
    }
    const data = await request;
    attempt.progress = data instanceof Response ? { kind: "answered", status: data.status } : { kind: "resolved" };
    return data;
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
    const { classifyWriteOutcome } = await import("clockify-sdk-ts-115/errors");
    return classifyWriteOutcome(cause) === "definitely-failed" ? "dispatched_rejected" : "dispatched_unknown";
}
