import { classifyWriteOutcome, clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { findRunningEntry as findEntry } from "@apet97/clockify115-sdk/timer";

import type { Context } from "../client.js";
import { dispatchedWrite, PartialWorkflowError } from "../result.js";
import { GuidedError } from "../workspace-diagnostics.js";

import { requireResolvedUserId } from "./user-refs.js";

export type StopOutcome =
    | {
          readonly running: false;
      }
    | {
          readonly running: true;
          readonly entry: unknown;
      };

export async function findRunningEntry(ctx: Context, userId: string): Promise<ClockifyApi.TimeEntry | null> {
    requireResolvedUserId(userId);
    return (await findEntry(ctx.client, { workspaceId: ctx.workspaceId, userId })) ?? null;
}

/**
 * Clockify ends whatever timer runs when a stop or a start arrives. A write that waited for the rate limit is sent again
 * only while the timer that was read before still runs; `expected` is its entry, or undefined when none ran.
 */
export async function confirmRunning(ctx: Context, userId: string, expected: string | undefined): Promise<void> {
    const now = (await findRunningEntry(ctx, userId))?.id;
    if (now === expected) return;
    const message = expected === undefined
        ? `Entry ${now} was started meanwhile and still runs. The new timer was not started.`
        : `Entry ${expected} was stopped or replaced meanwhile. Nothing was stopped by this call.`;
    throw new GuidedError("conflict", message, {
        hint: "Read the running timer, then repeat the call if it is still needed.",
        tool: "clockify_status",
        retryable: false,
    });
}

export async function stopRunningTimer(ctx: Context, userId: string, end: string): Promise<StopOutcome> {
    const running = await findRunningEntry(ctx, userId);
    return stopObservedTimer(ctx, userId, end, running);
}

export async function stopObservedTimer(
    ctx: Context, userId: string, end: string, running: ClockifyApi.TimeEntry | null,
): Promise<StopOutcome> {
    if (!running) return { running: false };
    try {
        const entry = await dispatchedWrite(
            () => ctx.client.timeEntries.updateForUser({ workspaceId: ctx.workspaceId, userId, end }),
            () => confirmRunning(ctx, userId, running.id),
        );
        return { running: true, entry: { ...entry, id: entry?.id || running.id } };
    } catch (err) {
        if (err instanceof GuidedError || classifyWriteOutcome(err) === "definitely-failed") throw err;
        throw new PartialWorkflowError(
            `Entry ${running.id}: stop unconfirmed. Verify the running timer before another write. ${clockifyErrorDetail(err)}`,
            err,
            undefined,
        );
    }
}
