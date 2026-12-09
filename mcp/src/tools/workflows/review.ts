import { iterAll } from "@apet97/clockify115-sdk/iter";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { z } from "zod";

import { zNumberLike } from "../../arg-shapes.js";
import { offeredActions } from "../../read-only.js";
import { successResult, type NextAction } from "../../result.js";

import { dateRange, idOf, summarizeEntries } from "./resolve.js";
import type { AnyRecord } from "./types.js";
import type { WorkflowContext as Context } from "./types.js";

const DAY_DESCRIPTION =
    'Day to review, as YYYY-MM-DD or a relative word ("yesterday", "last monday"). Defaults to the UTC calendar day, which is not the account\'s day near local midnight outside UTC — pass it explicitly there. An impossible day (e.g. 2026-02-30) is rejected, not rolled forward.';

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

export async function reviewPeriod(ctx: Context, action: string, args: AnyRecord) {
    const range = dateRange(action, args);
    const userId = ctx.currentUserId
        ? await ctx.currentUserId()
        : idOf(await ctx.client.users.getCurrentUser());
    const request: Omit<ClockifyApi.ListForUserTimeEntriesRequest, "page" | "page-size"> = {
        workspaceId: ctx.workspaceId,
        userId,
        start: range.start,
        end: range.end,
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
        entries.push(entry);
    }
    const access = await ctx.workspaceAccess?.().catch(() => undefined);
    const { issueCounts, ...summary } = summarizeEntries(entries, args, access?.requiredFields);
    const review = { ...summary, suggestedActions: offeredActions(summary.suggestedActions) };
    const next: NextAction[] = [...review.suggestedActions];
    if (issueCounts.returnedIssues < issueCounts.totalIssues) {
        next.push({
            tool: action, args: { start: range.start, end: range.end, max_rows: issueCounts.totalIssues },
            reason: "Read the remaining issues in this window.",
        });
    }
    if (!next.length) next.push({ tool: "clockify_log_work", reason: "Log any missing work discovered during review." });
    if (action === "clockify_review_week" && access?.approvalPeriod) {
        next.push(...offeredActions([{
            tool: "clockify_approvals_submit", args: { date: range.start.slice(0, 10), dry_run: true },
            reason: "Submit this week's timesheet for approval.",
        }]));
    }
    return successResult(action, review, {
        workspaceId: ctx.workspaceId, userId, count: entries.length, ...entryRateMeta(review.entries),
        review: { ...range, ...issueCounts, ...coverage },
    }, {
        entity: "entry_review", ids: { workspaceId: ctx.workspaceId, userId }, next,
        ...(coverage.scan === "page_limit" && { warnings: [{
            code: "partial_scan", message: "Totals and issues cover only the scanned pages. Review narrower windows.",
        }] }),
    });
}
