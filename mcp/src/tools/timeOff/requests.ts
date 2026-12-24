import { readPage } from "@apet97/clockify115-sdk/iter";
import { findTimeOffRequest } from "@apet97/clockify115-sdk/lookup";
import type { ClockifyApi, ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { resolveUserRefs } from "@apet97/clockify115-sdk/resolve";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { asksHalfDay, DEFAULT_PAGE_SIZE, FIRST_DAY, LAST_DAY, listBounds, timeOffPeriodInput, zNumberLike, zPageSize, zStringList } from "../../arg-shapes.js";
import type { Context } from "../../client.js";
import {
    dispatchedWrite,
    defineGuardedTool,
    defineTool,
    entityId,
    errorResult,
    InvalidToolArguments,
    successResult,
    writeReceipt,
} from "../../result.js";
import { pageMeta } from "../paging.js";
import { clarifyResult } from "../resolve-clarify.js";
import { userRefHelpers, verifyOneUser } from "../user-refs.js";
import { resolvePolicyFor, resolvePolicyId, validateDatePrefix } from "../workflows/resolve.js";

const REQUEST_SEARCH_STATUSES = ["ALL", "PENDING", "APPROVED", "REJECTED"] as const;

/** A DAYS-unit policy counts `days` from `start` and an HOURS-unit policy ends at `end`, so a period holds one of the two. */
function timeOffPeriod(args: { start: string; end?: string | undefined; days?: number | undefined }): ClockifyApi.PeriodV1Request {
    if ((args.end === undefined) === (args.days === undefined)) {
        throw new InvalidToolArguments(
            "provide exactly one of `end` (date-range / HOURS-unit policies) or `days` (DAYS-unit policies)",
        );
    }
    const period: ClockifyApi.PeriodV1Request = { start: validateDatePrefix(args.start) };
    if (args.end !== undefined) period.end = validateDatePrefix(args.end);
    if (args.days !== undefined) period.days = args.days;
    return period;
}

export function registerTimeOffRequestsTools(server: McpServer, ctx: Context): void {
    const { listUsers, meUserId } = userRefHelpers(ctx);

    defineTool(
        server,
        "clockify_time_off_requests_list",
        {
            title: "List time-off requests",
            description: "List time-off requests in the workspace with filters and pagination.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
                start: z.string().optional().describe(`${FIRST_DAY} Needs end.`),
                end: z.string().optional().describe(LAST_DAY),
                statuses: zStringList(z.array(z.enum(REQUEST_SEARCH_STATUSES))).optional(),
                users: zStringList(z.array(z.string())).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            // Clockify refuses it, and takes `end` alone (live-time-off.json rows 90 and 91).
            if (args.start && !args.end) throw new InvalidToolArguments("start needs end: give the last day of the period too");
            const bounds = await listBounds(ctx, args);
            let users = args.users;
            if (args.users?.length) {
                const r = await resolveUserRefs(args.users, {
                    verb: "filter time-off requests by",
                    meUserId: await meUserId(args.users),
                    listUsers,
                    verifyIds: false,
                });
                if (!r.ok)
                    return clarifyResult(
                        "clockify_time_off_requests_list",
                        "users",
                        "user",
                        r.clarify,
                    );
                users = r.userIds;
            }
            const { page = 1, pageSize = DEFAULT_PAGE_SIZE } = args;
            const req: ClockifyApi.ListTimeOffRequest = { workspaceId: ctx.workspaceId, page, pageSize, ...bounds };
            if (args.statuses) req.statuses = args.statuses;
            if (users) req.users = users;
            const { data, lastPageHeader } = await readPage(ctx.client.timeOff.list(req));
            const items = data.requests ?? [];
            return successResult("clockify_time_off_requests_list", items, {
                ...pageMeta({ workspaceId: ctx.workspaceId, page, pageSize }, items.length, lastPageHeader),
                count: data.count ?? items.length,
            });
        },
    );

    defineTool(
        server,
        "clockify_time_off_requests_get",
        {
            title: "Get a time-off request",
            description: "Fetch one time-off request by ID.",
            inputSchema: { requestId: z.string().min(1) },
            idempotent: true,
        },
        async (args) => {
            const found = await findTimeOffRequest(ctx.client, {
                workspaceId: ctx.workspaceId,
                requestId: args.requestId,
            });
            if (!found) {
                return errorResult(
                    "clockify_time_off_requests_get",
                    new Error(
                        `time-off request ${JSON.stringify(args.requestId)} not found in the workspace search`,
                    ),
                );
            }
            return successResult("clockify_time_off_requests_get", found, {
                workspaceId: ctx.workspaceId,
                requestId: args.requestId,
            });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_time_off_requests_submit",
        {
            title: "Submit a time-off request",
            description: "Submit a time-off request against a policy.",
            inputSchema: {
                policyId: z.string().min(1).describe("Policy id (24-hex) or exact policy name."),
                ...timeOffPeriodInput,
                isHalfDay: z.boolean().optional(),
                halfDayPeriod: z
                    .enum(["FIRST_HALF", "SECOND_HALF", "NOT_DEFINED"])
                    .optional()
                    .describe("Which half of the day. It asks for half a day, also without isHalfDay."),
            },
        },
        {
            preview: async (args) => {
                const period = timeOffPeriod(args);
                const half = args.halfDayPeriod === "NOT_DEFINED" ? undefined : args.halfDayPeriod;
                const isHalfDay = asksHalfDay(args.isHalfDay, half, { flag: "isHalfDay", half: "halfDayPeriod" });
                const policyId = await resolvePolicyFor(ctx, args.policyId, args);
                const body: ClockifyRequestBody<ClockifyApi.SubmitTimeOffRequest> = {
                    note: args.note ?? "",
                    timeOffPeriod: {
                        isHalfDay,
                        ...(half && { halfDayPeriod: half }),
                        period,
                    },
                };
                return {
                    action: "create",
                    entity: "time_off_request",
                    policyId,
                    request: {
                        workspaceId: ctx.workspaceId,
                        policyId,
                        body,
                    } satisfies ClockifyApi.SubmitTimeOffRequest,
                };
            },
            execute: async (preview) => {
                const created = await dispatchedWrite(() => ctx.client.timeOff.submit(preview.request));
                return successResult(
                    "clockify_time_off_requests_submit",
                    created,
                    {
                        workspaceId: preview.request.workspaceId,
                        policyId: preview.policyId,
                    },
                    writeReceipt("created", "time_off_request", { id: entityId(created) }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_time_off_requests_update_status",
        {
            title: "Update a time-off request status",
            description:
                "Approve, reject, or change the status of a time-off request. Requires policyId — the status endpoint is policy-scoped.",
            inputSchema: {
                policyId: z.string().min(1).describe("Policy id (24-hex) or exact policy name."),
                requestId: z.string().min(1),
                statusType: z.enum(["APPROVED", "REJECTED"]),
                note: z.string().optional(),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                const policyId = await resolvePolicyId(ctx, args.policyId);
                const body: ClockifyRequestBody<ClockifyApi.ChangeTimeOffRequestStatusTimeOffRequest> =
                    { status: args.statusType };
                if (args.note) body.note = args.note;
                return {
                    action: "update",
                    entity: "time_off_request",
                    id: args.requestId,
                    policyId,
                    request: {
                        workspaceId: ctx.workspaceId,
                        policyId,
                        requestId: args.requestId,
                        body,
                    } satisfies ClockifyApi.ChangeTimeOffRequestStatusTimeOffRequest,
                };
            },
            execute: async (preview) => {
                const updated = await dispatchedWrite(() => ctx.client.timeOff.changeTimeOffRequestStatus(
                    preview.request,
                ));
                return successResult(
                    "clockify_time_off_requests_update_status",
                    updated,
                    {
                        workspaceId: preview.request.workspaceId,
                        policyId: preview.policyId,
                        requestId: preview.id,
                    },
                    writeReceipt("updated", "time_off_request", preview.id),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_time_off_requests_delete",
        {
            title: "Delete a time-off request",
            description:
                "Permanently delete one PENDING time-off request. Requires policyId. Only PENDING requests are deletable; terminal APPROVED/REJECTED requests have no delete path.",
            inputSchema: {
                policyId: z.string().min(1).describe("Policy id (24-hex) or exact policy name."),
                requestId: z.string().min(1),
            },
        },
        {
            preview: async (args) => {
                const policyId = await resolvePolicyId(ctx, args.policyId);
                return {
                    action: "delete",
                    entity: "time_off_request",
                    id: args.requestId,
                    policyId,
                    request: {
                        workspaceId: ctx.workspaceId,
                        policyId,
                        requestId: args.requestId,
                    } satisfies ClockifyApi.WithdrawTimeOffRequest,
                };
            },
            execute: async (preview) => {
                await dispatchedWrite(() => ctx.client.timeOff.withdraw(preview.request));
                return successResult(
                    "clockify_time_off_requests_delete",
                    { deleted: true, requestId: preview.id },
                    {
                        workspaceId: preview.request.workspaceId,
                        policyId: preview.policyId,
                        requestId: preview.id,
                    },
                    writeReceipt("deleted", "time_off_request", preview.id),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_time_off_requests_create_for_user",
        {
            title: "Request time off for another user",
            description:
                "Request time off for another user. DAYS requires start and days, HOURS requires start and end. For yourself use clockify_request_time_off.",
            inputSchema: {
                policyId: z.string().min(1).describe("Policy id (24-hex) or exact policy name."),
                userId: z.string().min(1).describe("Workspace user id, exact name, email, or `me`."),
                start: z
                    .string()
                    .min(1)
                    .describe("Period start: YYYY-MM-DD for a DAYS-unit policy, RFC3339 for HOURS."),
                end: z.string().min(1).optional().describe("Period end (RFC3339); HOURS-unit policies need it."),
                days: zNumberLike(z.number().int().min(1))
                    .optional()
                    .describe("Days requested; DAYS-unit policies need it."),
                note: z.string().regex(/\S/, "Clockify refuses a request for another person without a note."),
            },
        },
        {
            preview: async (args) => {
                const period = timeOffPeriod(args);
                const policyId = await resolvePolicyFor(ctx, args.policyId, args);
                const user = await verifyOneUser(ctx, "clockify_time_off_requests_create_for_user", "request time off for", args.userId);
                if (!user.ok) return user.result;
                const userId = user.userId;
                return {
                    action: "create",
                    entity: "time_off_request",
                    policyId,
                    userId,
                    request: {
                        workspaceId: ctx.workspaceId,
                        policyId,
                        userId,
                        body: {
                            note: args.note,
                            timeOffPeriod: { isHalfDay: false, period },
                        },
                    } satisfies ClockifyApi.SubmitForUserTimeOffRequest,
                };
            },
            execute: async (preview) => {
                const created = await dispatchedWrite(() => ctx.client.timeOff.submitForUser(preview.request));
                return successResult(
                    "clockify_time_off_requests_create_for_user",
                    created,
                    {
                        workspaceId: preview.request.workspaceId,
                        policyId: preview.policyId,
                        userId: preview.userId,
                    },
                    writeReceipt("created", "time_off_request", { id: entityId(created) }, {
                        next: [
                            {
                                tool: "clockify_time_off_requests_list",
                                reason: "Check the request status after submitting.",
                            },
                        ],
                    }),
                );
            },
        },
    );
}
