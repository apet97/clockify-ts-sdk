import { clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { entryLacks, findRunningEntry as findEntry, refusedEntryFields } from "@apet97/clockify115-sdk/timer";

import type { Context } from "../client.js";
import { dispatchedWrite, PartialWorkflowError, provesNotApplied } from "../result.js";
import { GuidedError, missingRequiredFieldsError, setOnEntryHint } from "../workspace-diagnostics.js";

import { requireResolvedUserId } from "./user-refs.js";
import { selfId } from "./workflows/resolve.js";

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

function timerChanged(message: string, hint: string): GuidedError {
    return new GuidedError("conflict", message, { hint, tool: "clockify_status", retryable: false });
}

/** Clockify ends whatever timer runs when a stop arrives. A stop that waited is sent only while `expected` still runs. */
export async function confirmRunning(ctx: Context, userId: string, expected: string): Promise<void> {
    if ((await findRunningEntry(ctx, userId))?.id === expected) return;
    throw timerChanged(`Entry ${expected} was stopped or replaced meanwhile. Nothing was stopped by this call.`,
        "Read the running timer, then repeat the call if it is still needed.");
}

/**
 * Runs before a start is sent again after the rate limit. Clockify ends the running timer when another one starts, and a
 * start does not read it first. So a timer that runs now can be one that the user started during the pause.
 */
export async function confirmNoneRuns(ctx: Context): Promise<void> {
    const running = await findRunningEntry(ctx, await selfId(ctx));
    if (!running) return;
    throw timerChanged(`Entry ${running.id} runs now, and a start would end it. The new timer was not started.`,
        "Read the running timer. If the new timer should replace it, repeat the call.");
}

export async function stopRunningTimer(ctx: Context, userId: string, end: string): Promise<StopOutcome> {
    const running = await findRunningEntry(ctx, userId);
    return stopObservedTimer(ctx, userId, end, running);
}

/**
 * Clockify refuses to end a timer that lacks a required field, and with the same words one whose project was archived after the
 * start (live-open-entries-and-projects.json rows 14 and 23). The timer keeps running.
 */
function refusedStop(running: ClockifyApi.TimeEntry, err: unknown): GuidedError | undefined {
    const fields = refusedEntryFields(err);
    if (fields.length === 0) return undefined;
    const missing = entryLacks(fields, running), next = { tool: "clockify_fix_entry", args: { entry_id: running.id } };
    if (missing.length > 0) return missingRequiredFieldsError(missing, { hint: `${setOnEntryHint(missing)} Then stop the timer again.`, ...next });
    const field = fields.join(" and ");
    return new GuidedError("invalid_request", `Clockify did not stop the timer: the ${field} of entry ${running.id} is archived or done. The timer still runs.`, {
        hint: `Set another ${field} on the entry with clockify_fix_entry, or have a manager restore the old one. Then stop the timer again.`,
        ...next, retryable: false,
    });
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
        const refused = refusedStop(running, err);
        if (refused) throw refused;
        if (err instanceof GuidedError || provesNotApplied(err)) throw err;
        throw new PartialWorkflowError(
            `Entry ${running.id}: stop unconfirmed. Verify the running timer before another write. ${clockifyErrorDetail(err)}`,
            err,
            undefined,
        );
    }
}
