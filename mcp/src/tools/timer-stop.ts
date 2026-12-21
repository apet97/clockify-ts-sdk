import { classifyWriteOutcome, clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { findRunningEntry as findEntry } from "@apet97/clockify115-sdk/timer";

import type { Context } from "../client.js";
import { dispatchedWrite, PartialWorkflowError } from "../result.js";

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

export async function stopRunningTimer(ctx: Context, userId: string, end: string): Promise<StopOutcome> {
    const running = await findRunningEntry(ctx, userId);
    return stopObservedTimer(ctx, userId, end, running);
}

export async function stopObservedTimer(
    ctx: Context, userId: string, end: string, running: ClockifyApi.TimeEntry | null,
): Promise<StopOutcome> {
    if (!running) return { running: false };
    try {
        const entry = await dispatchedWrite(() => ctx.client.timeEntries.updateForUser({
            workspaceId: ctx.workspaceId,
            userId,
            end,
        }));
        return { running: true, entry: { ...entry, id: entry?.id || running.id } };
    } catch (err) {
        if (classifyWriteOutcome(err) === "definitely-failed") throw err;
        throw new PartialWorkflowError(
            `Entry ${running.id}: stop unconfirmed. Verify the running timer before another write. ${clockifyErrorDetail(err)}`,
            err,
            undefined,
        );
    }
}
