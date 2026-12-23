import { approvalPeriod } from "@apet97/clockify115-sdk/dates";
import { defined, typedApprovalRequest, type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, zNumberLike, zPageSize } from "../arg-shapes.js";
import { dayIn, workspaceCalendar } from "../calendar.js";
import type { Context } from "../client.js";
import { dispatchedWrite, defineGuardedTool, defineTool, entityId, successResult, writeReceipt } from "../result.js";
import { GuidedError } from "../workspace-diagnostics.js";

import { pageWithMeta } from "./paging.js";
import { resolveUserId, validateDatePrefix } from "./workflows/resolve.js";

/** Clockify takes the UTC date of periodStart, and a later day of a week can name the next week. */
const PERIOD_START =
    "First day of the period, as yyyy-MM-ddT00:00:00Z. A week begins on the person's own week start.";

export const APPROVAL_PERIODS = [
    "WEEKLY",
    "SEMI_MONTHLY",
    "MONTHLY",
] as const satisfies readonly ClockifyApi.ApprovalPeriod[];
const APPROVAL_UPDATE_STATES = [
    "PENDING",
    "APPROVED",
    "WITHDRAWN_SUBMISSION",
    "WITHDRAWN_APPROVAL",
    "REJECTED",
] as const satisfies readonly ClockifyApi.ApprovalRequestState[];
const APPROVAL_SELF_TYPES = ["TIMESHEET", "EXPENSE"] as const;
const APPROVAL_OTHER_TYPES = ["TIMESHEET", "EXPENSE", "TIMESHEET_AND_EXPENSE"] as const;
/** Without `types`, Clockify leaves out the requests for expenses alone (live-approval-details.json rows 23 and 85). */
const EVERY_TYPE = { types: [...APPROVAL_OTHER_TYPES] };
const APPROVAL_LIST_STATES = [
    "PENDING",
    "APPROVED",
    "WITHDRAWN_APPROVAL",
] as const satisfies readonly ClockifyApi.ApprovalRequestFilterState[];

/** Whose period it is, for the person who confirms: an ID says nothing to them. Nothing when the newest 200 requests do not have it. */
async function requestInWords(ctx: Context, approvalRequestId: string) {
    try {
        const rows = await ctx.client.approvals.list({ workspaceId: ctx.workspaceId, ...EVERY_TYPE, page: 1, "page-size": 200 });
        const found = rows.map((row) => row.approvalRequest).find((request) => request?.id === approvalRequestId);
        return found && { person: found.owner?.userName, ...found.dateRange, status: found.status?.state };
    } catch {
        return undefined;
    }
}

export function registerApprovalsTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_approvals_list",
        {
            title: "List approval requests",
            description: "List approval requests in the workspace.",
            inputSchema: {
                status: z.enum(APPROVAL_LIST_STATES).optional(),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
            },
            idempotent: true,
        },
        async (args) => {
            const req: ClockifyApi.ListApprovalsRequest = {
                workspaceId: ctx.workspaceId,
                ...EVERY_TYPE,
                page: args.page ?? 1,
                "page-size": args.pageSize ?? DEFAULT_PAGE_SIZE,
            };
            if (args.status) req.status = args.status;
            const { items, meta } = await pageWithMeta(ctx.client.approvals.list(req), {
                workspaceId: ctx.workspaceId, page: args.page ?? 1, pageSize: args.pageSize ?? DEFAULT_PAGE_SIZE,
            });
            return successResult("clockify_approvals_list", items, { ...meta });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_approvals_submit",
        {
            title: "Submit a timesheet for approval",
            description: "Submit the current user's timesheet for approval. Pass any date of the period, or period and periodStart. When expenses have another approval period, it submits the time only: submit the expenses with clockify_approvals_submit_with_type.",
            inputSchema: {
                date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Any day of the period, YYYY-MM-DD. Defaults to today."),
                period: z.enum(APPROVAL_PERIODS).optional(),
                periodStart: z
                    .string()
                    .min(1)
                    .optional()
                    .describe(PERIOD_START),
            },
        },
        {
            preview: async (args) => {
                // The period decides what is submitted, and an admin may have changed it since the session read it.
                const access = await ctx.workspaceAccess?.({ fresh: true }).catch(() => undefined);
                const period = args.period ?? APPROVAL_PERIODS.find((known) => known === access?.approvalPeriod);
                if (!period) {
                    throw new GuidedError("invalid_request", "period is required: the workspace settings did not give the approval period.", {
                        hint: "Pass period (WEEKLY, SEMI_MONTHLY or MONTHLY) with date or periodStart.",
                        retryable: false,
                    });
                }
                let { periodStart } = args;
                if (!periodStart) {
                    const calendar = (await ctx.calendar?.()) ?? workspaceCalendar(access);
                    if (calendar.fallback && (period === "WEEKLY" || !args.date)) {
                        throw new GuidedError("invalid_request", "periodStart is required: the account's own week start and time zone could not be read (GET /user).", {
                            hint: "Try again, or pass period and periodStart, the first day of the period at 00:00 UTC.",
                            retryable: true,
                        });
                    }
                    const date = validateDatePrefix(args.date ?? dayIn(new Date(), calendar.timeZone));
                    ({ periodStart } = approvalPeriod(date, calendar, period));
                }
                const request: ClockifyApi.SubmitApprovalsRequest = { workspaceId: ctx.workspaceId, body: { period, periodStart } };
                // Clockify refuses a request without a type while the time and the expenses have two periods.
                return (access?.expenseApprovalPeriod ?? period) === period ? request : typedApprovalRequest({ ...request, type: "TIMESHEET" });
            },
            execute: async (request) => {
                const typed = "approvalRequestId" in request;
                const submitted = await dispatchedWrite(() =>
                    typed ? ctx.client.approvals.submitWithType(request) : ctx.client.approvals.submit(request));
                return successResult(
                    "clockify_approvals_submit",
                    submitted,
                    {
                        workspaceId: request.workspaceId,
                        ...(typed && { type: request.approvalRequestId }),
                    },
                    writeReceipt("created", "approval_request", { id: entityId(submitted) }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_approvals_update_state",
        {
            title: "Update an approval request state",
            description: "Approve, reject, or change the state of a timesheet approval request.",
            inputSchema: {
                approvalRequestId: z.string().min(1),
                state: z.enum(APPROVAL_UPDATE_STATES),
                note: z.string().optional(),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                const request = {
                    workspaceId: ctx.workspaceId,
                    approvalRequestId: args.approvalRequestId,
                    body: {
                        state: args.state,
                        ...(args.note !== undefined ? { note: args.note } : {}),
                    },
                } satisfies ClockifyApi.UpdateStatusApprovalsRequest;
                const about = await requestInWords(ctx, args.approvalRequestId);
                return { ...request, ...(about ? { about } : { warning: "The request is not among the newest 200 that you can list, so this preview cannot say whose period it is." }) };
            },
            execute: async ({ workspaceId, approvalRequestId, body }) => {
                const request = { workspaceId, approvalRequestId, body };
                const updated = await dispatchedWrite(() => ctx.client.approvals.updateStatus(request));
                return successResult(
                    "clockify_approvals_update_state",
                    updated,
                    {
                        workspaceId: request.workspaceId,
                        approvalRequestId: request.approvalRequestId,
                    },
                    writeReceipt("updated", "approval_request", request.approvalRequestId),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_approvals_resubmit",
        {
            title: "Resubmit entries for approval",
            description:
                "Add the current user's later time entries (type TIMESHEET) or expenses (EXPENSE) to the pending approval request of a period.",
            inputSchema: {
                period: z.enum(APPROVAL_PERIODS),
                periodStart: z
                    .string()
                    .min(1)
                    .describe(PERIOD_START),
                type: z.enum(APPROVAL_SELF_TYPES).default("TIMESHEET"),
            },
        },
        {
            preview: (args) =>
                ({
                    workspaceId: ctx.workspaceId,
                    body: { period: args.period, periodStart: args.periodStart, type: args.type },
                }) satisfies ClockifyApi.ResubmitApprovalsRequest,
            execute: async (request) => {
                const resubmitted = await dispatchedWrite(() => ctx.client.approvals.resubmit(request));
                return successResult(
                    "clockify_approvals_resubmit",
                    resubmitted,
                    {
                        workspaceId: request.workspaceId,
                    },
                    writeReceipt("updated", "approval_request", { id: entityId(resubmitted) }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_approvals_submit_with_type",
        {
            title: "Submit an approval request with a type",
            description:
                "Submit the current user's approval request for an explicit TIMESHEET or EXPENSE type. Use clockify_approvals_submit when the workspace default type is enough.",
            inputSchema: {
                type: z.enum(APPROVAL_SELF_TYPES),
                period: z.enum(APPROVAL_PERIODS).optional(),
                periodStart: z
                    .string()
                    .min(1)
                    .describe(PERIOD_START),
            },
        },
        {
            preview: (args) =>
                typedApprovalRequest({
                    workspaceId: ctx.workspaceId,
                    type: args.type,
                    body: defined({ periodStart: args.periodStart, period: args.period }),
                }),
            execute: async (request) => {
                const submitted = await dispatchedWrite(() => ctx.client.approvals.submitWithType(request));
                return successResult(
                    "clockify_approvals_submit_with_type",
                    submitted,
                    { workspaceId: request.workspaceId, type: request.approvalRequestId },
                    writeReceipt("created", "approval_request", { id: entityId(submitted) }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_approvals_submit_for_user_with_type",
        {
            title: "Submit another user's approval request with a type",
            description:
                "Submit an approval request on behalf of another workspace user for an explicit type. TIMESHEET_AND_EXPENSE submits both in one call and is accepted only on this tool.",
            inputSchema: {
                userId: z.string().min(1).describe("ID, name or email of the person."),
                type: z.enum(APPROVAL_OTHER_TYPES),
                period: z.enum(APPROVAL_PERIODS).optional(),
                periodStart: z
                    .string()
                    .min(1)
                    .describe(PERIOD_START),
            },
        },
        {
            preview: async (args) =>
                ({
                    workspaceId: ctx.workspaceId,
                    userId: await resolveUserId(ctx, args.userId),
                    type: args.type,
                    body: defined({ periodStart: args.periodStart, period: args.period }),
                }) satisfies ClockifyApi.SubmitForUserWithTypeApprovalsRequest,
            execute: async (request) => {
                const submitted = await dispatchedWrite(() => ctx.client.approvals.submitForUserWithType(request));
                return successResult(
                    "clockify_approvals_submit_for_user_with_type",
                    submitted,
                    {
                        workspaceId: request.workspaceId,
                        userId: request.userId,
                        type: request.type,
                    },
                    writeReceipt("created", "approval_request", { id: entityId(submitted) }),
                );
            },
        },
    );
}
