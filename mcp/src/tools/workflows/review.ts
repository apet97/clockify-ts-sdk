import { entryListBounds, entryStartsIn, startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { iterAll } from "@apet97/clockify115-sdk/iter";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { z } from "zod";

import { zNumberLike } from "../../arg-shapes.js";
import { dayIn } from "../../calendar.js";
import { offeredActions } from "../../read-only.js";
import { successResult, type NextAction } from "../../result.js";
import type { WorkspaceAccess } from "../../role-access.js";
import { approvalPeriodStart } from "../approvals.js";

import { dateRange, idOf, reviewCursor, reviewWindow, summarizeEntries } from "./resolve.js";
import type { AnyRecord } from "./types.js";
import type { WorkflowContext as Context } from "./types.js";

const MAX_ISSUE_ROWS = 100;

const DAY_DESCRIPTION =
    'YYYY-MM-DD or a relative day ("yesterday", "last monday"); default: today in the account\'s time zone. Weeks start on the workspace\'s week start.';

export function reviewInputSchema({ week }: { week: boolean }) {
    return {
        [week ? "week_start" : "date"]: z.string().optional().describe(DAY_DESCRIPTION),
        start: z.string().optional(),
        end: z.string().optional(),
        include_entries: z.boolean().optional(),
        max_rows: zNumberLike(z.number().int().min(0)).optional(),
    };
}

export function entryRateMeta(entries: readonly ClockifyApi.TimeEntry[] | undefined) {
    if (entries?.some(entry => typeof entry.hourlyRate?.amount === "number" || typeof entry.costRate?.amount === "number")) {
        return { amountUnit: "minor", rateUnit: "minor units (cents) per hour" };
    }
    return undefined;
}

export async function reviewPeriod(ctx: Context, action: string, given: AnyRecord) {
    // A follow-up's start can name the entry to read on from; the window starts at that entry's instant.
    const cursor = reviewCursor(given.start);
    const args = { ...given, start: cursor.start };
    const calendar = await ctx.calendar?.();
    const access = await ctx.workspaceAccess?.().catch(() => undefined);
    // The review and the submission it offers use one week start: the calendar's, else the workspace's.
    const weekStart = calendar?.weekStart ?? access?.weekStart;
    const range = dateRange(action, args, calendar ?? (weekStart === undefined ? undefined : { timeZone: "UTC", weekStart }));
    const window = reviewWindow(range, args, calendar?.timeZone ?? "UTC");
    const userId = ctx.currentUserId
        ? await ctx.currentUserId()
        : idOf(await ctx.client.users.getCurrentUser());
    const request: Omit<ClockifyApi.ListForUserTimeEntriesRequest, "page" | "page-size"> = {
        workspaceId: ctx.workspaceId,
        userId,
        ...entryListBounds(window),
    };
    const entries: ClockifyApi.TimeEntry[] = [];
    const coverage: { scan: "complete" | "page_limit" } = { scan: "complete" };
    for await (const entry of iterAll<
        ClockifyApi.ListForUserTimeEntriesRequest,
        ClockifyApi.TimeEntry
    >(
        (pageRequest) => ctx.client.timeEntries.listForUser(pageRequest),
        request,
        { pageSize: 200, maxPages: 1000, onTruncated: () => { coverage.scan = "page_limit"; } },
    )) {
        if (entryStartsIn(entry, window) && !cursor.skips(entry)) entries.push(entry);
    }
    const { issueCounts, remaining, ...summary } = summarizeEntries(entries, args, access?.requiredFields, cursor.skipsIssue);
    const review = { ...summary, suggestedActions: offeredActions(summary.suggestedActions) };
    const next: NextAction[] = [...review.suggestedActions];
    if (issueCounts.returnedIssues < issueCounts.totalIssues) {
        // Read on from the first issue left out, at most MAX_ISSUE_ROWS at a time; each review offers the next part.
        next.push({
            tool: action, args: { start: remaining.start ?? (given.start === cursor.start ? window.start : given.start), end: window.end, max_rows: Math.min(remaining.issues, MAX_ISSUE_ROWS) },
            reason: "Read the remaining issues in this window.",
        });
    }
    if (!next.length) next.push({ tool: "clockify_log_work", reason: "Log any missing work discovered during review." });
    const offer = action === "clockify_review_week" && access
        ? approvalOffer(window, { ...access, ...(weekStart !== undefined && { weekStart }) }, calendar?.timeZone)
        : undefined;
    if (offer) next.push(...offeredActions([offer]));
    return successResult(action, review, {
        workspaceId: ctx.workspaceId, userId, count: entries.length, ...entryRateMeta(review.entries),
        review: {
            ...range, ...window, ...issueCounts, ...coverage,
            ...((issueCounts.returnedIssues < issueCounts.totalIssues || (review.entries !== undefined && review.entries.length < entries.length)) && { limited: true }),
        },
    }, {
        entity: "entry_review", ids: { workspaceId: ctx.workspaceId, userId }, next,
        ...(coverage.scan === "page_limit" && { warnings: [{
            code: "partial_scan", message: "Totals and issues cover only the scanned pages. Review narrower windows.",
        }] }),
    });
}

/**
 * The submission that follows a weekly review: the approval period that holds the reviewed days, counted in the
 * account's time zone. A follow-up page reads on from an instant inside the window, so its first day is still in the
 * reviewed period. When the submission covers more than the window, the reason names the days the window covers.
 */
export function approvalOffer(
    window: { start: string; end: string },
    access: Pick<WorkspaceAccess, "approvalPeriod" | "weekStart">,
    timeZone = "UTC",
): NextAction | undefined {
    if (!access.approvalPeriod) return undefined;
    const date = dayIn(window.start, timeZone);
    const lastDay = dayIn(new Date(Date.parse(window.end) - 1), timeZone);
    const periodStart = approvalPeriodStart(access.approvalPeriod, date, access.weekStart).slice(0, 10);
    const weekEnd = new Date(Date.parse(`${periodStart}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
    // The same instants, not only the same dates: a review from 23:00 leaves out hours the submission holds.
    const midnight = (day: string) => Date.parse(startOfDayIn(day, timeZone));
    const sameWeek = access.approvalPeriod === "WEEKLY" && Date.parse(window.start) === midnight(periodStart) && Date.parse(window.end) === midnight(weekEnd);
    const reason = sameWeek
        ? "Submit the reviewed week's timesheet for approval."
        : `Submit the timesheet for approval. The approval period is ${access.approvalPeriod.toLowerCase().replace("_", "-")}: the submission covers the period that starts ${periodStart}, not only the reviewed days (${date} to ${lastDay}).`;
    return { tool: "clockify_approvals_submit", args: { date, dry_run: true }, reason };
}
