import { policy } from "@apet97/clockify115-sdk/behavior";
import { approvalPeriod, entryListBounds, entryStartsIn } from "@apet97/clockify115-sdk/dates";
import { iterAll } from "@apet97/clockify115-sdk/iter";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { z } from "zod";

import { MAX_PAGE_SIZE, zNumberLike } from "../../arg-shapes.js";
import { dayIn, unknownZoneWarning, workspaceCalendar, type CalendarContext } from "../../calendar.js";
import { offeredActions } from "../../read-only.js";
import { successResult, type NextAction, type Warning } from "../../result.js";
import type { WorkspaceAccess } from "../../workspace-diagnostics.js";
import { APPROVAL_PERIODS } from "../approvals.js";
import { checkBounds } from "../worked-interval.js";

import { dateRange, reviewCursor, reviewWindow, selfId, summarizeEntries } from "./resolve.js";
import type { AnyRecord } from "./types.js";
import type { WorkflowContext as Context } from "./types.js";

const MAX_ISSUE_ROWS = 100;
const REVIEW_MAX_PAGES = policy.paging.reviewPages;

const DAY_DESCRIPTION = 'YYYY-MM-DD or a relative day ("yesterday", "last monday"); default: today in the account\'s time zone.';
const WEEK_DESCRIPTION = `${DAY_DESCRIPTION} Weeks start on the account's own week start.`;

export function reviewInputSchema({ week }: { week: boolean }) {
    return {
        [week ? "week_start" : "date"]: z.string().optional().describe(week ? WEEK_DESCRIPTION : DAY_DESCRIPTION),
        start: z.string().optional().describe("First day of another range, or its first instant with Z or an offset. Give end too."),
        end: z.string().optional().describe("Last day of the range, YYYY-MM-DD (that day is included), or the instant at which it ends."),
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

/** A review bound that the caller gave as an instant, not as a day. */
const isInstant = (bound: unknown) => typeof bound === "string" && bound.includes("T");

const invalidStart = (start: unknown) => new Error(`invalid start ${JSON.stringify(start)}; use the start the review offered`);

function followUpStart(start: unknown, week: boolean): { resume: unknown; reviewedStart?: string } {
    if (typeof start !== "string" || !start.includes("~")) return { resume: start };
    const [resume, reviewedStart = "", ...rest] = start.split("~");
    const at = Date.parse(reviewedStart);
    if (!week || !resume || rest.length || Number.isNaN(at) || new Date(at).toISOString() !== reviewedStart) throw invalidStart(start);
    return { resume, reviewedStart };
}

export async function reviewPeriod(ctx: Context, action: string, given: AnyRecord) {
    const { resume, reviewedStart } = followUpStart(given.start, action === "clockify_review_week");
    const cursor = reviewCursor(resume);
    const args = { ...given, start: cursor.start };
    const access = await ctx.workspaceAccess?.().catch(() => undefined);
    const calendar = (await ctx.calendar?.()) ?? workspaceCalendar(access);
    const range = dateRange(action, args, calendar);
    // A date has become midnight UTC by now. A time that the caller gave without a zone would mean the zone of this machine.
    checkBounds(range);
    const window = reviewWindow(range, args, calendar.timeZone);
    if (Date.parse(window.end) <= Date.parse(window.start)) throw new Error(`invalid range: end ${JSON.stringify(given.end)} is not after start ${JSON.stringify(given.start)}`);
    if (reviewedStart !== undefined && Date.parse(reviewedStart) > Date.parse(window.start)) throw invalidStart(given.start);
    const reviewed = { start: reviewedStart ?? new Date(window.start).toISOString(), end: window.end };
    const userId = await selfId(ctx);
    const request: Omit<ClockifyApi.ListForUserTimeEntriesRequest, "page" | "page-size"> = {
        workspaceId: ctx.workspaceId,
        userId,
        ...entryListBounds(window),
    };
    const entries: ClockifyApi.TimeEntry[] = [];
    const coverage: { scan: "complete" | "page_limit" | "partial_page" } = { scan: "complete" };
    for await (const entry of iterAll<
        ClockifyApi.ListForUserTimeEntriesRequest,
        ClockifyApi.TimeEntry
    >(
        (pageRequest) => ctx.client.timeEntries.listForUser(pageRequest),
        request,
        {
            pageSize: MAX_PAGE_SIZE, maxPages: REVIEW_MAX_PAGES,
            onPartialPage: () => { coverage.scan = "partial_page"; },
            onTruncated: () => { coverage.scan = "page_limit"; },
        },
    )) {
        if (entryStartsIn(entry, window) && !cursor.skips(entry)) entries.push(entry);
    }
    const warnings: Warning[] = [];
    if (calendar.unknownZone && !(isInstant(given.start) && isInstant(given.end))) {
        warnings.push(unknownZoneWarning(
            `The reviewed days are UTC days, from ${reviewed.start} to ${reviewed.end}. For the account's own days, pass start and end as timestamps with an offset.`,
        ));
    }
    if (coverage.scan !== "complete") {
        warnings.push({
            code: "partial_scan", message: coverage.scan === "page_limit"
                ? "Totals and issues cover only the scanned pages. Review narrower windows."
                : "Clockify answered an incomplete page. Totals and issues can miss entries. Run the review again.",
        });
    }
    const { issueCounts, remaining, ...summary } = summarizeEntries(entries, args, access?.requiredFields, cursor.skipsIssue);
    const review = { ...summary, suggestedActions: offeredActions(summary.suggestedActions) };
    const next: NextAction[] = [...review.suggestedActions];
    if (issueCounts.returnedIssues < issueCounts.totalIssues) {
        const from = remaining.start ?? (typeof resume === "string" && resume !== cursor.start ? resume : window.start);
        const start = action === "clockify_review_week" && from !== reviewed.start ? `${from}~${reviewed.start}` : from;
        next.push({
            tool: action, args: { start, end: window.end, max_rows: Math.min(remaining.issues, MAX_ISSUE_ROWS) },
            reason: "Read the remaining issues in this window.",
        });
    }
    const offer = action === "clockify_review_week" && access
        ? approvalOffer(reviewed, access, calendar)
        : undefined;
    if (offer) next.push(...offeredActions([offer]));
    if (!next.length) next.push({ tool: "clockify_log_work", reason: "Log any missing work discovered during review." });
    return successResult(action, review, {
        workspaceId: ctx.workspaceId, userId, count: entries.length, ...entryRateMeta(review.entries),
        review: {
            ...range, ...window, ...issueCounts, ...coverage,
            ...((issueCounts.returnedIssues < issueCounts.totalIssues || (review.entries !== undefined && review.entries.length < entries.length)) && { limited: true }),
        },
    }, {
        entity: "entry_review", ids: { workspaceId: ctx.workspaceId, userId }, next,
        warnings,
    });
}

/**
 * The submission that follows a weekly review: the account's approval period that holds the first reviewed day. Every
 * page of one review passes the range the first page reviewed, so all pages offer one submission. When the submission
 * covers more than the reviewed days, or only some of them, the reason names those days. The reviewed week is the
 * submitted week only for the same instants, not only the same dates: a review from 23:00 leaves out hours the
 * submission holds.
 */
export function approvalOffer(
    reviewed: { start: string; end: string },
    access: Pick<WorkspaceAccess, "approvalPeriod">,
    calendar: CalendarContext,
): NextAction | undefined {
    const period = APPROVAL_PERIODS.find((known) => known === access.approvalPeriod);
    if (!period) return undefined;
    const date = dayIn(reviewed.start, calendar.timeZone);
    const lastDay = dayIn(new Date(Date.parse(reviewed.end) - 1), calendar.timeZone);
    const { from: periodStart, ...submitted } = approvalPeriod(date, calendar, period);
    const { from: lastPeriod } = approvalPeriod(lastDay, calendar, period);
    const same = (left: string, right: string) => Date.parse(left) === Date.parse(right);
    const sameWeek = period === "WEEKLY" && same(reviewed.start, submitted.start) && same(reviewed.end, submitted.end);
    const days = `the reviewed days (${date} to ${lastDay})`;
    const reason = sameWeek
        ? "Submit the reviewed week's timesheet for approval."
        : `Submit the timesheet for approval. The approval period is ${period.toLowerCase().replace("_", "-")}: the submission covers the period that starts ${periodStart}${
            lastPeriod === periodStart ? `, not only ${days}.` : `; ${days} run on into the period that starts ${lastPeriod}.`}`;
    return { tool: "clockify_approvals_submit", args: { date, dry_run: true }, reason };
}
