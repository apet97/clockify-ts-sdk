import { readPage } from "@apet97/clockify115-sdk/iter";
import { findSharedReport } from "@apet97/clockify115-sdk/lookup";
import {
    defined,
    SHARED_REPORT_TYPES,
    type ClockifyApi,
    type ClockifyRequestBody,
} from "@apet97/clockify115-sdk/requests";
import { sharedReportConflicts, sharedReportUpdate } from "@apet97/clockify115-sdk/updates";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, zNumberLike, zPageSize, zTimeViewMode } from "../arg-shapes.js";
import { BodyTooLargeError, boundedBytes } from "../bounded-stream.js";
import type { Context } from "../client.js";
import { checkedWrite, dispatchedWrite, defineGuardedTool, defineTool, entityId, replacedFields, successResult, unchangedSincePreview, writeReceipt } from "../result.js";
import { GuidedError } from "../workspace-diagnostics.js";

import { pageMeta } from "./paging.js";

const containsSchema = z.enum(["CONTAINS", "DOES_NOT_CONTAIN", "CONTAINS_ONLY"]);
const sharedUsersFilterSchema = z
    .object({
        contains: containsSchema.optional(),
        ids: z.array(z.string()).optional(),
        status: z.enum(["ALL", "ACTIVE", "INACTIVE"]).optional(),
    })
    .strict();
const sharedScopeSchema = z.object({ ids: z.array(z.string()).min(1) }).strict();
const sharedAttendanceFilterSchema = z
    .object({
        page: zNumberLike(z.number().int().min(1)).optional(),
        pageSize: zNumberLike(z.number().int().min(1)).optional(),
        users: sharedUsersFilterSchema.optional(),
    })
    .strict();
const sharedDetailedFilterSchema = z
    .object({
        auditFilter: z.looseObject({}).optional(),
        options: z.looseObject({}).optional(),
        page: zNumberLike(z.number().int().min(1)).optional(),
        pageSize: zNumberLike(z.number().int().min(1)).optional(),
        sortColumn: z.string().optional(),
        sortOrder: z.enum(["ASCENDING", "DESCENDING"]).optional(),
    })
    .strict();
const sharedSummaryFilterSchema = z
    .object({
        groups: z
            .array(
                z.enum([
                    "CLIENT",
                    "PROJECT",
                    "TASK",
                    "DATE",
                    "WEEK",
                    "MONTH",
                    "TIMEENTRY",
                    "USER",
                    "TAG",
                ]),
            )
            .min(1)
            .max(3),
        sortColumn: z.string().optional(),
    })
    .strict();
const sharedWeeklyFilterSchema = z
    .object({
        group: z.enum(["PROJECT", "USER"]),
        subgroup: z.enum(["TIME"]),
    })
    .strict();
const sharedReportFilterSchema = z
    .object({
        attendanceFilter: sharedAttendanceFilterSchema.optional(),
        dateRangeEnd: z.string(),
        dateRangeStart: z.string(),
        detailedFilter: sharedDetailedFilterSchema.optional(),
        exportType: z.enum(["JSON_V1", "JSON", "CSV", "XLSX", "PDF"]),
        projects: sharedScopeSchema.optional(),
        users: sharedScopeSchema.optional(),
        summaryFilter: sharedSummaryFilterSchema.optional(),
        weeklyFilter: sharedWeeklyFilterSchema.optional(),
    })
    .strict();

/** Clockify does not cut a CSV: it grows with the report. */
async function csvText(body: ReadableStream<Uint8Array> | null, sharedReportId: string): Promise<string> {
    try {
        return new TextDecoder().decode(await boundedBytes(body));
    } catch (cause) {
        if (!(cause instanceof BodyTooLargeError)) throw cause;
        throw new GuidedError("invalid_request", cause.message, {
            hint: `Share a report of a shorter period, or write this one to a file: clk115 shared-reports view ${sharedReportId} --export-type CSV > report.csv`,
            retryable: false,
        }, { cause });
    }
}

export function registerSharedReportsTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_shared_reports_list",
        {
            title: "List shared reports",
            description: "List the workspace's shared (public-link) reports. data.count is the number of all reports.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
            },
            idempotent: true,
        },
        async ({ page = 1, pageSize = DEFAULT_PAGE_SIZE }) => {
            const { data, lastPageHeader } = await readPage(ctx.client.sharedReports.list({ workspaceId: ctx.workspaceId, page, pageSize }));
            return successResult("clockify_shared_reports_list", data, {
                ...pageMeta({ workspaceId: ctx.workspaceId, page, pageSize }, data.reports?.length ?? 0, lastPageHeader),
            });
        },
    );

    defineTool(
        server,
        "clockify_shared_reports_view",
        {
            title: "View a shared report",
            description:
                "Fetch one shared report's data by its shared-report ID, as JSON or as CSV text of at most 1 MiB (not workspace-scoped).",
            inputSchema: {
                shared_report_id: z.string().min(1),
                export_type: z
                    .enum(["JSON_V1", "JSON", "CSV"])
                    .optional()
                    .describe("Defaults to JSON_V1."),
                timeViewMode: zTimeViewMode.optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const response = await ctx.client.sharedReports.view({
                sharedReportId: args.shared_report_id,
                exportType: args.export_type ?? "JSON_V1",
                ...(args.timeViewMode !== undefined ? { timeViewMode: args.timeViewMode } : {}),
            });
            const data: unknown = args.export_type === "CSV" ? await csvText(response.stream(), args.shared_report_id) : await response.json();
            return successResult("clockify_shared_reports_view", data, {
                sharedReportId: args.shared_report_id,
            });
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_shared_reports_create",
        {
            title: "Create a shared report",
            description:
                "Create a shared report. Private sharing depends on rate visibility. Check access before publishing a public link.",
            inputSchema: {
                name: z.string().min(1),
                type: z.enum(SHARED_REPORT_TYPES),
                filter: sharedReportFilterSchema.describe(
                    "Without projects or users it shows all time that you see. For one client: the IDs of its projects.",
                ),
                public: z.boolean().optional(),
            },
        },
        {
            preview: (args) => {
                const { public: isPublic, filter: { projects, users, ...filter }, ...fields } = args;
                // Clockify stores a list of IDs that came with `contains` and `status`.
                const only = <Ids extends object>(scope: Ids | undefined) => scope && { contains: "CONTAINS" as const, status: "ALL" as const, ...scope };
                const body: ClockifyRequestBody<ClockifyApi.SharedReportCreate> = defined({
                    ...fields, isPublic, filter: defined({ ...filter, projects: only(projects), users: only(users) }),
                });
                return {
                    action: "create",
                    entity: "shared_report",
                    name: args.name,
                    request: {
                        workspaceId: ctx.workspaceId,
                        body,
                    } satisfies ClockifyApi.SharedReportCreate,
                };
            },
            execute: async (preview) => {
                const created = await dispatchedWrite(() => ctx.client.sharedReports.create(preview.request));
                const id = (entityId(created) ?? "");
                return successResult(
                    "clockify_shared_reports_create",
                    created,
                    { workspaceId: preview.request.workspaceId },
                    writeReceipt("created", "shared_report", { id, name: preview.name }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_shared_reports_update",
        {
            title: "Update a shared report",
            description:
                "Change a shared report's name, its visibility, whether its dates are locked, or who sees it. The rest stays. Its type and filter are fixed.",
            inputSchema: {
                shared_report_id: z.string().min(1),
                name: z.string().min(1).optional(),
                public: z.boolean().optional(),
                fixed_date: z.boolean().optional().describe("Lock the report's dates for the people who open it."),
                visible_to_users: z.array(z.string().min(1)).optional()
                    .describe("IDs of the users that see a private report; [] for nobody."),
                visible_to_user_groups: z.array(z.string().min(1)).optional()
                    .describe("IDs of the user groups that see a private report; [] for none."),
                type: z.enum(SHARED_REPORT_TYPES).optional().describe("The stored type. Another one is refused."),
                // It is only compared with the stored one, which can have keys that a create does not take.
                filter: z.looseObject({}).optional().describe("The stored filter. Another one is refused."),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                const { shared_report_id: sharedReportId, type, filter } = args;
                const current = await findSharedReport(ctx.client, { workspaceId: ctx.workspaceId, sharedReportId });
                if (current === undefined) throw new TypeError(`Shared report ${sharedReportId} was not found.`);
                const conflicts = await sharedReportConflicts(ctx.client, current, { type, filter });
                if (conflicts.length > 0) {
                    throw new TypeError(
                        `Clockify keeps the type and the filter of a shared report for its life and ignores other values. Different from the stored ones, or not shown to you: ${conflicts.join(", ")}. Nothing was sent. Create a new shared report with clockify_shared_reports_create, or leave out type and filter.`,
                    );
                }
                const patch = defined({
                    name: args.name,
                    isPublic: args.public,
                    fixedDate: args.fixed_date,
                    visibleToUsers: args.visible_to_users,
                    visibleToUserGroups: args.visible_to_user_groups,
                });
                if (Object.keys(patch).length === 0) {
                    throw new TypeError("Shared report update is a no-op; provide at least one changed field.");
                }
                // Clockify resets isPublic and fixedDate and clears the shared users and groups when the update
                // leaves them out (sharedReports.update clears claims), so the builder carries them from the read.
                const body = sharedReportUpdate.body(current, patch);
                return {
                    action: "update",
                    entity: "shared_report",
                    id: sharedReportId,
                    name: body.name,
                    patch,
                    baseline: replacedFields(sharedReportUpdate.body, current, patch),
                    request: {
                        workspaceId: ctx.workspaceId,
                        sharedReportId,
                        body,
                    } satisfies ClockifyApi.UpdateSharedReportsRequest,
                };
            },
            execute: async (preview) => {
                const { workspaceId, sharedReportId } = preview.request;
                const updated = await checkedWrite(
                    () => unchangedSincePreview("shared report", preview.id, preview.baseline, async () => {
                        const now = await findSharedReport(ctx.client, { workspaceId, sharedReportId });
                        return now === undefined ? undefined : replacedFields(sharedReportUpdate.body, now, preview.patch);
                    }),
                    () => ctx.client.sharedReports.update(preview.request),
                );
                return successResult(
                    "clockify_shared_reports_update",
                    updated,
                    { workspaceId, sharedReportId },
                    writeReceipt("updated", "shared_report", {
                        id: preview.id,
                        name: preview.name,
                    }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_shared_reports_delete",
        {
            title: "Delete a shared report",
            description:
                "Permanently delete a shared report and invalidate its link.",
            inputSchema: {
                shared_report_id: z.string().min(1),
            },
        },
        {
            preview: (args) => ({
                action: "delete",
                entity: "shared_report",
                id: args.shared_report_id,
                request: {
                    workspaceId: ctx.workspaceId,
                    sharedReportId: args.shared_report_id,
                } satisfies ClockifyApi.DeleteSharedReportsRequest,
            }),
            execute: async (preview) => {
                await dispatchedWrite(() => ctx.client.sharedReports.delete(preview.request));
                return successResult(
                    "clockify_shared_reports_delete",
                    { deleted: true, sharedReportId: preview.id },
                    { workspaceId: preview.request.workspaceId, sharedReportId: preview.id },
                    writeReceipt("deleted", "shared_report", preview.id),
                );
            },
        },
    );
}
