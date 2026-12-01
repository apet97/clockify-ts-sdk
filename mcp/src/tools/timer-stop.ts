/**
 * Stop the current user's running timer through the live, bound Clockify route.
 *
 * The dedicated `/stop` suffix route (the generated `timeEntries.stopTimer` ->
 * `PATCH /workspaces/{ws}/user/{userId}/time-entries/stop`) is dead: Clockify
 * returns 404 code 3000 "No static resource" even when a timer is running. The
 * bound route is the bare `PATCH /workspaces/{ws}/user/{userId}/time-entries`
 * (`timeEntries.updateForUser`), which a live sandbox probe (2026-06-17)
 * confirmed stops a running entry with just `{ end }`.
 *
 * Critically, "no timer running" is detected by looking the running entry up,
 * NOT by catching a 404. The old `/stop` route returned 404 whether or not a
 * timer was running, so callers reported "no timer was running" while a real
 * timer kept ticking. Looking up first removes that silent-success trap.
 */

import { classifyWriteOutcome, clockifyErrorDetail } from "clockify-sdk-ts-115/errors";
import type { ClockifyApi } from "clockify-sdk-ts-115/requests";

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
    const entries = await ctx.client.timeEntries.listForUser({
        workspaceId: ctx.workspaceId,
        userId,
        "in-progress": true,
        "page-size": 1,
    });
    return (
        entries.find((entry) => entry.userId === userId && entry.id && entry.timeInterval?.end == null) ?? null
    );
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
        const entry = await dispatchedWrite(ctx.client.timeEntries.updateForUser({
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
