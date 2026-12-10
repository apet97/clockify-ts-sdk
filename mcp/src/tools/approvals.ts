import { defined, typedApprovalRequest, type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { zNumberLike } from "../arg-shapes.js";
import { dayIn } from "../calendar.js";
import type { Context } from "../client.js";
import { dispatchedWrite, defineGuardedTool, defineTool, entityId, successResult, writeReceipt } from "../result.js";
import { GuidedError } from "../role-access.js";

import { pageWithMeta } from "./paging.js";
import { validateDatePrefix } from "./workflows/resolve.js";

const WEEK_DAYS = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];

/** The first day of the approval period that holds the date, at noon UTC so that it is the same day in the account's time zone. */
export function approvalPeriodStart(period: string, date: string, weekStart = "MONDAY"): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new TypeError(`invalid date ${JSON.stringify(date)}; use YYYY-MM-DD`);
    validateDatePrefix(date);
    const day = new Date(`${date}T00:00:00Z`);
    if (period === "MONTHLY") day.setUTCDate(1);
    else if (period === "SEMI_MONTHLY") day.setUTCDate(day.getUTCDate() <= 15 ? 1 : 16);
    else day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() - Math.max(WEEK_DAYS.indexOf(weekStart), 0) + 7) % 7));
    return `${day.toISOString().slice(0, 10)}T12:00:00Z`;
}

const APPROVAL_PERIODS = [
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
type ResubmitBody = Extract<ClockifyApi.ResubmitApprovalsRequest, { body: unknown }>["body"];
const APPROVAL_OTHER_TYPES = ["TIMESHEET", "EXPENSE", "TIMESHEET_AND_EXPENSE"] as const;
const APPROVAL_LIST_STATES = [
    "PENDING",
    "APPROVED",
    "WITHDRAWN_APPROVAL",
] as const satisfies readonly ClockifyApi.ApprovalRequestFilterState[];

export function registerApprovalsTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_approvals_list",
        {
            title: "List approval requests",
            description: "List timesheet approval requests in the workspace.",
            inputSchema: {
                status: z.enum(APPROVAL_LIST_STATES).optional(),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zNumberLike(z.number().int().min(1).max(200).default(50)).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const req: ClockifyApi.ListApprovalsRequest = {
                workspaceId: ctx.workspaceId,
                page: args.page ?? 1,
                "page-size": args.pageSize ?? 50,
            };
            if (args.status) req.status = args.status;
            const { items, meta } = await pageWithMeta(ctx.client.approvals.list(req), {
                workspaceId: ctx.workspaceId, page: args.page ?? 1, pageSize: args.pageSize ?? 50,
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
            description: "Submit the current user's timesheet for approval. Pass any date of the period, or period and periodStart.",
            inputSchema: {
                date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Any day of the period, YYYY-MM-DD. Defaults to today."),
                period: z.enum(APPROVAL_PERIODS).optional(),
                periodStart: z
                    .string()
                    .min(1)
                    .optional()
                    .describe("RFC3339 timestamp for the start of the period."),
            },
        },
        {
            preview: async (args) => {
                const access = args.period && args.periodStart ? undefined : await ctx.workspaceAccess?.().catch(() => undefined);
                const period = args.period ?? APPROVAL_PERIODS.find((known) => known === access?.approvalPeriod);
                if (!period) {
                    throw new GuidedError("invalid_request", "period is required: the workspace settings did not give the approval period.", {
                        hint: "Pass period (WEEKLY, SEMI_MONTHLY or MONTHLY) with date or periodStart.",
                        retryable: false,
                    });
                }
                const calendar = args.periodStart ? undefined : await ctx.calendar?.();
                const periodStart =
                    args.periodStart ??
                    approvalPeriodStart(period, args.date ?? dayIn(new Date(), calendar?.timeZone ?? "UTC"), calendar?.weekStart ?? access?.weekStart);
                return {
                    workspaceId: ctx.workspaceId,
                    body: { period, periodStart },
                } satisfies ClockifyApi.SubmitApprovalsRequest;
            },
            execute: async (request) => {
                const submitted = await dispatchedWrite(ctx.client.approvals.submit(request));
                return successResult(
                    "clockify_approvals_submit",
                    submitted,
                    {
                        workspaceId: request.workspaceId,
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
            preview: (args) =>
                ({
                    workspaceId: ctx.workspaceId,
                    approvalRequestId: args.approvalRequestId,
                    body: {
                        state: args.state,
                        ...(args.note !== undefined ? { note: args.note } : {}),
                    },
                }) satisfies ClockifyApi.UpdateStatusApprovalsRequest,
            execute: async (request) => {
                const updated = await dispatchedWrite(ctx.client.approvals.updateStatus(request));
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
                    .describe("RFC3339 timestamp for the start of the period."),
                type: z.enum(APPROVAL_SELF_TYPES).default("TIMESHEET"),
            },
        },
        {
            preview: (args) => {
                // Clockify answers 400 "type is null but nullable is false" without the type of the request. The API
                // reference documents no such field, so it travels in the body envelope, which the SDK sends as it is.
                const body: ResubmitBody & { type: string } = {
                    period: args.period,
                    periodStart: args.periodStart,
                    type: args.type,
                };
                return { workspaceId: ctx.workspaceId, body } satisfies ClockifyApi.ResubmitApprovalsRequest;
            },
            execute: async (request) => {
                const resubmitted = await dispatchedWrite(ctx.client.approvals.resubmit(request));
                return successResult(
                    "clockify_approvals_resubmit",
                    resubmitted,
                    {
                        workspaceId: request.workspaceId,
                    },
                    writeReceipt("created", "approval_request", { id: entityId(resubmitted) }),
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
                    .describe("RFC3339 timestamp for the start of the period."),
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
                const submitted = await dispatchedWrite(ctx.client.approvals.submitWithType(request));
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
                userId: z.string().min(1).describe("Workspace user id the request belongs to."),
                type: z.enum(APPROVAL_OTHER_TYPES),
                period: z.enum(APPROVAL_PERIODS).optional(),
                periodStart: z
                    .string()
                    .min(1)
                    .describe("RFC3339 timestamp for the start of the period."),
            },
        },
        {
            preview: (args) =>
                ({
                    workspaceId: ctx.workspaceId,
                    userId: args.userId,
                    type: args.type,
                    body: defined({ periodStart: args.periodStart, period: args.period }),
                }) satisfies ClockifyApi.SubmitForUserWithTypeApprovalsRequest,
            execute: async (request) => {
                const submitted = await dispatchedWrite(ctx.client.approvals.submitForUserWithType(request));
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
