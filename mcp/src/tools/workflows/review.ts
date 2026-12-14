import { entryListBounds, entryStartsIn, startOfDayIn } from "@apet97/clockify115-sdk/dates";
import { iterAll } from "@apet97/clockify115-sdk/iter";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { z } from "zod";

import { zNumberLike } from "../../arg-shapes.js";
import { dayIn } from "../../calendar.js";
import { offeredActions } from "../../read-only.js";
import { successResult, type NextAction } from "../../result.js";
import type { WorkspaceAccess } from "../../workspace-diagnostics.js";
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

const invalidStart = (start: unknown) => new Error(`invalid start ${JSON.stringify(start)}; use the start the review offered`);

/**
 * A follow-up's start: where to read on (see reviewCursor) and, after "~", where the reviewed range starts. Only a week
 * review's follow-up carries that start, as the ISO instant the review wrote.
 */
function followUpStart(start: unknown, week: boolean): { resume: unknown; reviewedStart?: string } {
    if (typeof start !== "string" || !start.includes("~")) return { resume: start };
    const [resume, reviewedStart = "", ...rest] = start.split("~");
    const at = Date.parse(reviewedStart);
    if (!week || !resume || rest.length || Number.isNaN(at) || new Date(at).toISOString() !== reviewedStart) throw invalidStart(start);
    return { resume, reviewedStart };
}

export async function reviewPeriod(ctx: Context, action: string, given: AnyRecord) {
    // A follow-up's start can name the entry to read on from; the window starts at that entry's instant.
    const { resume, reviewedStart } = followUpStart(given.start, action === "clockify_review_week");
    const cursor = reviewCursor(resume);
    const args = { ...given, start: cursor.start };
    const calendar = await ctx.calendar?.();
    const access = await ctx.workspaceAccess?.().catch(() => undefined);
    // The review and the submission it offers use one week start: the calendar's, else the workspace's.
    const weekStart = calendar?.weekStart ?? access?.weekStart;
    const range = dateRange(action, args, calendar ?? (weekStart === undefined ? undefined : { timeZone: "UTC", weekStart }));
    const window = reviewWindow(range, args, calendar?.timeZone ?? "UTC");
    // The range the first page reviewed: every page of one review offers the submission for it. It holds this page.
    if (reviewedStart !== undefined && Date.parse(reviewedStart) > Date.parse(window.start)) throw invalidStart(given.start);
    const reviewed = { start: reviewedStart ?? new Date(window.start).toISOString(), end: window.end };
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
        const from = remaining.start ?? (typeof resume === "string" && resume !== cursor.start ? resume : window.start);
        // A week review's follow-up also names where the review started, for the submission it offers.
        const start = action === "clockify_review_week" && from !== reviewed.start ? `${from}~${reviewed.start}` : from;
        next.push({
            tool: action, args: { start, end: window.end, max_rows: Math.min(remaining.issues, MAX_ISSUE_ROWS) },
            reason: "Read the remaining issues in this window.",
        });
    }
    const offer = action === "clockify_review_week" && access
        ? approvalOffer(reviewed, { ...access, ...(weekStart !== undefined && { weekStart }) }, calendar?.timeZone)
        : undefined;
    if (offer) next.push(...offeredActions([offer]));
    // Only suggest entering new hours if the review has no actionable
    // follow-up. An approval preview already has all its required inputs.
    if (!next.length) next.push({ tool: "clockify_log_work", reason: "Log any missing work discovered during review." });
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
 * The submission that follows a weekly review: the approval period of the first reviewed day, counted in the account's
 * time zone. Every page of one review passes the range the first page reviewed, so all pages offer one submission.
 * When the submission covers more than the reviewed days, or only some of them, the reason names those days.
 */
export function approvalOffer(
    reviewed: { start: string; end: string },
    access: Pick<WorkspaceAccess, "approvalPeriod" | "weekStart">,
    timeZone = "UTC",
): NextAction | undefined {
    const period = access.approvalPeriod;
    if (!period) return undefined;
    const date = dayIn(reviewed.start, timeZone);
    const lastDay = dayIn(new Date(Date.parse(reviewed.end) - 1), timeZone);
    const periodOf = (day: string) => approvalPeriodStart(period, day, access.weekStart).slice(0, 10);
    const periodStart = periodOf(date);
    const lastPeriod = periodOf(lastDay);
    const weekEnd = new Date(Date.parse(`${periodStart}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
    // The same instants, not only the same dates: a review from 23:00 leaves out hours the submission holds.
    const midnight = (day: string) => Date.parse(startOfDayIn(day, timeZone));
    const sameWeek = period === "WEEKLY" && Date.parse(reviewed.start) === midnight(periodStart) && Date.parse(reviewed.end) === midnight(weekEnd);
    const days = `the reviewed days (${date} to ${lastDay})`;
    const reason = sameWeek
        ? "Submit the reviewed week's timesheet for approval."
        : `Submit the timesheet for approval. The approval period is ${period.toLowerCase().replace("_", "-")}: the submission covers the period that starts ${periodStart}${
            lastPeriod === periodStart ? `, not only ${days}.` : `; ${days} run on into the period that starts ${lastPeriod}.`}`;
    return { tool: "clockify_approvals_submit", args: { date, dry_run: true }, reason };
}
