/**
 * Reports domain. Each report POSTs a date range plus a required filter and
 * returns aggregated totals or rows. The generated request types carry 25+
 * optional filter fields. The tools expose the always-required core and accept
 * only operation-specific, schema-validated optional fields.
 */
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { isExactWeeklyRange, parseWeeklyDateTime } from "clockify-sdk-ts-115/dates";
import { toMajor } from "clockify-sdk-ts-115/money";
import type { ClockifyApi, ClockifyRequestBody } from "clockify-sdk-ts-115/requests";
import { z } from "zod";

import { REPORTS_APP_MIME_TYPE, REPORTS_APP_RESOURCE_URI } from "../apps/report-app/constants.js";
import { reportMoney } from "../apps/report-app/model-shared.js";
import { normalizeAttendanceReport } from "../apps/report-app/normalize-attendance.js";
import { normalizeDetailedReport } from "../apps/report-app/normalize-detailed.js";
import { normalizeExpenseReport } from "../apps/report-app/normalize-expense.js";
import { normalizeSummaryReport } from "../apps/report-app/normalize-summary.js";
import { normalizeWeeklyReport } from "../apps/report-app/normalize-weekly.js";
import { canonicalReportsAppPaging } from "../apps/report-app/paging.js";
import { withReportsAppModel } from "../apps/report-app/registration.js";
import { zNumberLike, zTimeViewMode } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { throwIfRequestAborted } from "../request-cancellation.js";
import { defineTool, InvalidToolArguments, successResult, type SuccessOptions } from "../result.js";
import { delegatedInvocation } from "../tool-observability.js";

const DATE_RANGE_TYPES = [
    "ABSOLUTE",
    "TODAY",
    "YESTERDAY",
    "THIS_WEEK",
    "LAST_WEEK",
    "PAST_TWO_WEEKS",
    "THIS_MONTH",
    "LAST_MONTH",
    "THIS_YEAR",
    "LAST_YEAR",
] as const;
// These tools return MCP JSON/text receipts. Non-JSON exports need a separate,
// bounded file-safe tool; binary formats passed through this path are
// irreversibly decoded as text.
const REPORT_EXPORT_TYPES = ["JSON", "JSON_V1"] as const;
const REPORT_PAGE_SIZE_MAX = 1_000;
const CONTAINS_TYPES = ["CONTAINS", "DOES_NOT_CONTAIN", "CONTAINS_ONLY"] as const;
const ENTITY_STATUSES = ["ACTIVE", "ARCHIVED", "ALL"] as const;
const USER_STATUSES = ["ALL", "ACTIVE_WITH_PENDING", "ACTIVE", "PENDING", "INACTIVE"] as const;

const REPORTS_APP_TOOL_META = {
    ui: {
        resourceUri: REPORTS_APP_RESOURCE_URI,
        visibility: ["model", "app"],
    },
} as const;

const archivedFilterSchema = z
    .object({
        contains: z.enum(CONTAINS_TYPES).optional(),
        ids: z.array(z.string()).optional(),
        status: z.enum(ENTITY_STATUSES).optional(),
    })
    .strict();
const usersFilterSchema = z
    .object({
        contains: z.enum(CONTAINS_TYPES).optional(),
        ids: z.array(z.string()).optional(),
        status: z.enum(USER_STATUSES).optional(),
    })
    .strict();
const tagFilterSchema = archivedFilterSchema.extend({
    containedInTimeentry: z.enum(CONTAINS_TYPES).optional(),
});
const customFieldFilterSchema = z
    .object({
        id: z.string().optional(),
        isEmpty: z.boolean().optional(),
        numberCondition: z.enum(["EQUAL", "GREATER_THAN", "LESS_THAN"]).optional(),
        type: z
            .enum(["TXT", "NUMBER", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE", "CHECKBOX", "LINK"])
            .optional(),
        value: z
            .union([
                z.string(),
                z.number(),
                z.boolean(),
                z.array(z.unknown()),
                z.record(z.string(), z.unknown()),
            ])
            .optional(),
    })
    .strict();

const commonReportExtraSchema = z
    .object({
        amountShown: z.enum(["EARNED", "COST", "PROFIT", "HIDE_AMOUNT", "EXPORT"]).optional(),
        amounts: z.array(z.enum(["EARNED", "COST", "PROFIT", "HIDE_AMOUNT", "EXPORT"])).optional(),
        approvalState: z.enum(["APPROVED", "UNAPPROVED", "ALL"]).optional(),
        archived: z.boolean().optional(),
        billable: z.boolean().optional(),
        clients: archivedFilterSchema.optional(),
        currency: archivedFilterSchema.optional(),
        customFields: z.array(customFieldFilterSchema).optional(),
        dateFormat: z.string().optional(),
        description: z.string().optional(),
        invoicingState: z.enum(["INVOICED", "UNINVOICED", "ALL"]).optional(),
        projects: archivedFilterSchema.optional(),
        rounding: z.boolean().optional(),
        sortOrder: z.enum(["ASCENDING", "DESCENDING"]).optional(),
        tags: tagFilterSchema.optional(),
        tasks: archivedFilterSchema.optional(),
        timeFormat: z.string().optional(),
        // Live-probed 2026-08-08: the reports host reads dateRangeStart/dateRangeEnd
        // as WALL CLOCK in this timezone and ignores their Z/offset suffix, and it
        // renders every returned timeInterval in it too. Pass "UTC" to make the Z
        // suffix mean what it says. See spec/evidence/discrepancies.md
        // `reports.date-range.evaluated-as-wall-clock-in-request-timezone`.
        timeZone: z
            .string()
            .optional()
            .describe(
                'IANA zone for wall-clock bounds and results (default: account zone). Use UTC for literal Z times.',
            ),
        userCustomFields: z.array(customFieldFilterSchema).optional(),
        userGroups: usersFilterSchema.optional(),
        userLocale: z.string().optional(),
        users: usersFilterSchema.optional(),
        weekStart: z
            .enum(["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"])
            .optional(),
        withoutDescription: z.boolean().optional(),
        zoomLevel: z.enum(["WEEK", "MONTH", "YEAR"]).optional(),
    })
    .strict();
const attendanceReportExtraSchema = commonReportExtraSchema.omit({ userCustomFields: true });

const expenseReportExtraSchema = z
    .object({
        approvalState: z.enum(["APPROVED", "UNAPPROVED", "ALL"]).optional(),
        billable: z.boolean().optional(),
        categories: archivedFilterSchema.optional(),
        clients: archivedFilterSchema.optional(),
        currency: archivedFilterSchema.optional(),
        invoicingState: z.enum(["INVOICED", "UNINVOICED", "ALL"]).optional(),
        note: z.string().optional(),
        projects: archivedFilterSchema.optional(),
        sortColumn: z.enum(["ID", "PROJECT", "USER", "CATEGORY", "DATE", "AMOUNT"]).optional(),
        sortOrder: z.enum(["ASCENDING", "DESCENDING"]).optional(),
        tasks: archivedFilterSchema.optional(),
        // Live-probed 2026-08-08: the reports host reads dateRangeStart/dateRangeEnd
        // as WALL CLOCK in this timezone and ignores their Z/offset suffix, and it
        // renders every returned timeInterval in it too. Pass "UTC" to make the Z
        // suffix mean what it says. See spec/evidence/discrepancies.md
        // `reports.date-range.evaluated-as-wall-clock-in-request-timezone`.
        timeZone: z
            .string()
            .optional()
            .describe(
                'IANA zone for wall-clock bounds and results (default: account zone). Use UTC for literal Z times.',
            ),
        userGroups: usersFilterSchema.optional(),
        userLocale: z.string().optional(),
        users: usersFilterSchema.optional(),
        weekStart: z
            .enum(["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"])
            .optional(),
        withoutNote: z.boolean().optional(),
        zoomLevel: z.enum(["WEEK", "MONTH", "YEAR"]).optional(),
    })
    .strict();

const reportBase = {
    dateRangeStart: z
        .string()
        .describe(
            "YYYY-MM-DDTHH:MM:SS[.1–9 digits][Z]",
        ),
    dateRangeEnd: z
        .string()
        .describe(
            "YYYY-MM-DDTHH:MM:SS[.1–9 digits][Z]",
        ),
    dateRangeType: z.enum(DATE_RANGE_TYPES).optional(),
    exportType: z.enum(REPORT_EXPORT_TYPES).optional(),
};
const reportCore = {
    ...reportBase,
    extra: commonReportExtraSchema.optional(),
};

const summaryFilterSchema = z
    .object({
        groups: z
            .array(
                z.enum([
                    "CLIENT",
                    "PROJECT",
                    "USER",
                    "WEEK",
                    "DATE",
                    "MONTH",
                    "TIMEENTRY",
                    "TASK",
                    "TAG",
                ]),
            )
            .min(1)
            .max(3),
        sortColumn: z.enum(["GROUP", "DURATION", "AMOUNT", "EARNED", "COST", "PROFIT"]).optional(),
        summaryChartType: z.enum(["BILLABILITY", "PROJECT"]).optional(),
    })
    .strict();
const detailedFilterSchema = z
    .object({
        auditFilter: z
            .object({
                duration: zNumberLike(z.number()).optional().describe(
                    "Threshold in seconds for strictly shorter or at least this duration.",
                ),
                durationShorter: z.boolean().optional().describe(
                    "With duration, true selects strictly shorter entries and false selects entries at least as long. Omit to leave the direction unspecified.",
                ),
                withoutProject: z.boolean().optional(),
                withoutTask: z.boolean().optional(),
            })
            .strict()
            .optional(),
        options: z
            .object({ totals: z.enum(["CALCULATE", "EXCLUDE"]).optional() })
            .strict()
            .optional(),
        page: zNumberLike(z.number().int().min(1)).optional(),
        pageSize: zNumberLike(z.number().int().min(1).max(REPORT_PAGE_SIZE_MAX)).optional(),
        sortColumn: z
            .enum([
                "ID",
                "DESCRIPTION",
                "USER",
                "DURATION",
                "DATE",
                "ZONED_DATE",
                "NATURAL",
                "USER_DATE",
            ])
            .optional(),
    })
    .strict();
const weeklyFilterSchema = z
    .object({ group: z.enum(["USER", "PROJECT"]), subgroup: z.literal("TIME").describe("Daily time totals within each group.") })
    .strict();

function resolveWeeklyRange(
    dateRangeStart: string,
    dateRangeEnd: string,
): { dateRangeStart: string; dateRangeEnd: string } {
    const start = normalizeWeeklyBound(dateRangeStart, "dateRangeStart");
    const end = normalizeWeeklyBound(dateRangeEnd, "dateRangeEnd");
    const normalizedStart = start.dateOnly
        ? `${start.value}T00:00:00.000Z`
        : start.value;
    let normalizedEnd = end.dateOnly ? `${end.value}T00:00:00.000Z` : end.value;
    if (end.dateOnly) {
        const inclusiveEnd = `${end.value}T23:59:59.999Z`;
        if (!isExactWeeklyRange(normalizedStart, normalizedEnd)) {
            normalizedEnd = inclusiveEnd;
        }
    }
    if (isExactWeeklyRange(normalizedStart, normalizedEnd)) {
        return { dateRangeStart: normalizedStart, dateRangeEnd: normalizedEnd };
    }

    throw new InvalidToolArguments(
        "Weekly reports require one exact seven-calendar-day wall-clock interval (exclusive next-midnight end or inclusive final-day 23:59:59 end).",
    );
}

function normalizeWeeklyBound(
    value: string,
    field: "dateRangeStart" | "dateRangeEnd",
): { value: string; dateOnly: boolean } {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
        if (parseWeeklyDateTime(`${trimmed}T00:00:00`) === undefined) {
            throw new InvalidToolArguments(`${field} must be a real YYYY-MM-DD date.`);
        }
        return { value: trimmed, dateOnly: true };
    }
    if (parseWeeklyDateTime(trimmed) !== undefined) {
        return { value: trimmed, dateOnly: false };
    }
    throw new InvalidToolArguments(
        `${field} must use YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS[.fffffffff][Z] (full seconds; no spaces or numeric offsets).`,
    );
}
const compareFilterSchema = z
    .object({
        filtrationType: z.enum(["EXACTLY", "LARGER_THAN", "SMALLER_THAN"]),
        value: z.string(),
    })
    .strict();
const attendanceFilterSchema = z
    .object({
        breakFilters: z.array(compareFilterSchema).optional(),
        capacityFilters: z.array(compareFilterSchema).optional(),
        endFilters: z.array(compareFilterSchema).optional(),
        hasTimeOff: z.boolean().optional(),
        overtimeFilters: z.array(compareFilterSchema).optional(),
        page: zNumberLike(z.number().int().min(1)).optional(),
        pageSize: zNumberLike(z.number().int().min(1).max(REPORT_PAGE_SIZE_MAX)).optional(),
        sortColumn: z
            .enum([
                "USER",
                "DATE",
                "START",
                "END",
                "BREAK",
                "WORK",
                "CAPACITY",
                "OVERTIME",
                "TIME_OFF",
            ])
            .optional(),
        startFilters: z.array(compareFilterSchema).optional(),
        workFilters: z.array(compareFilterSchema).optional(),
    })
    .strict();

type CommonReportExtraInput = z.infer<typeof commonReportExtraSchema>;
type ExpenseReportExtraInput = z.infer<typeof expenseReportExtraSchema>;
type CommonReportFields = Omit<
    ClockifyRequestBody<ClockifyApi.SummaryReportsRequest>,
    "dateRangeEnd" | "dateRangeStart" | "summaryFilter"
>;
type ExpenseReportFields = Omit<
    ClockifyRequestBody<ClockifyApi.GenerateDetailedReportV1ExpenseReportRequest>,
    "dateRangeEnd" | "dateRangeStart"
>;
type AttendanceReportFields = Omit<
    ClockifyRequestBody<ClockifyApi.AttendanceReportsRequest>,
    "attendanceFilter" | "dateRangeEnd" | "dateRangeStart"
>;

function archivedFilter(
    value: z.infer<typeof archivedFilterSchema>,
): ClockifyApi.ContainsArchivedFilter {
    return {
        ...(value.contains !== undefined ? { contains: value.contains } : {}),
        ...(value.ids !== undefined ? { ids: value.ids } : {}),
        ...(value.status !== undefined ? { status: value.status } : {}),
    };
}

function usersFilter(value: z.infer<typeof usersFilterSchema>): ClockifyApi.ContainsUsersFilter {
    return {
        ...(value.contains !== undefined ? { contains: value.contains } : {}),
        ...(value.ids !== undefined ? { ids: value.ids } : {}),
        ...(value.status !== undefined ? { status: value.status } : {}),
    };
}

function tagFilter(value: z.infer<typeof tagFilterSchema>): ClockifyApi.ContainsTagFilter {
    return {
        ...archivedFilter(value),
        ...(value.containedInTimeentry !== undefined
            ? { containedInTimeentry: value.containedInTimeentry }
            : {}),
    };
}

function customFieldFilter(
    value: z.infer<typeof customFieldFilterSchema>,
): ClockifyApi.CustomFieldFilter {
    return {
        ...(value.id !== undefined ? { id: value.id } : {}),
        ...(value.isEmpty !== undefined ? { isEmpty: value.isEmpty } : {}),
        ...(value.numberCondition !== undefined ? { numberCondition: value.numberCondition } : {}),
        ...(value.type !== undefined ? { type: value.type } : {}),
        ...(value.value !== undefined ? { value: value.value } : {}),
    };
}

function commonReportFields(extra: CommonReportExtraInput | undefined): CommonReportFields {
    if (!extra) return {};
    return {
        ...(extra.amountShown !== undefined ? { amountShown: extra.amountShown } : {}),
        ...(extra.amounts !== undefined ? { amounts: extra.amounts } : {}),
        ...(extra.approvalState !== undefined ? { approvalState: extra.approvalState } : {}),
        ...(extra.archived !== undefined ? { archived: extra.archived } : {}),
        ...(extra.billable !== undefined ? { billable: extra.billable } : {}),
        ...(extra.clients !== undefined ? { clients: archivedFilter(extra.clients) } : {}),
        ...(extra.currency !== undefined ? { currency: archivedFilter(extra.currency) } : {}),
        ...(extra.customFields !== undefined
            ? { customFields: extra.customFields.map(customFieldFilter) }
            : {}),
        ...(extra.dateFormat !== undefined ? { dateFormat: extra.dateFormat } : {}),
        ...(extra.description !== undefined ? { description: extra.description } : {}),
        ...(extra.invoicingState !== undefined ? { invoicingState: extra.invoicingState } : {}),
        ...(extra.projects !== undefined ? { projects: archivedFilter(extra.projects) } : {}),
        ...(extra.rounding !== undefined ? { rounding: extra.rounding } : {}),
        ...(extra.sortOrder !== undefined ? { sortOrder: extra.sortOrder } : {}),
        ...(extra.tags !== undefined ? { tags: tagFilter(extra.tags) } : {}),
        ...(extra.tasks !== undefined ? { tasks: archivedFilter(extra.tasks) } : {}),
        ...(extra.timeFormat !== undefined ? { timeFormat: extra.timeFormat } : {}),
        ...(extra.timeZone !== undefined ? { timeZone: extra.timeZone } : {}),
        ...(extra.userCustomFields !== undefined
            ? { userCustomFields: extra.userCustomFields.map(customFieldFilter) }
            : {}),
        ...(extra.userGroups !== undefined ? { userGroups: usersFilter(extra.userGroups) } : {}),
        ...(extra.userLocale !== undefined ? { userLocale: extra.userLocale } : {}),
        ...(extra.users !== undefined ? { users: usersFilter(extra.users) } : {}),
        ...(extra.weekStart !== undefined ? { weekStart: extra.weekStart } : {}),
        ...(extra.withoutDescription !== undefined
            ? { withoutDescription: extra.withoutDescription }
            : {}),
        ...(extra.zoomLevel !== undefined ? { zoomLevel: extra.zoomLevel } : {}),
    };
}

function expenseReportFields(extra: ExpenseReportExtraInput | undefined): ExpenseReportFields {
    if (!extra) return {};
    return {
        ...(extra.approvalState !== undefined ? { approvalState: extra.approvalState } : {}),
        ...(extra.billable !== undefined ? { billable: extra.billable } : {}),
        ...(extra.categories !== undefined ? { categories: archivedFilter(extra.categories) } : {}),
        ...(extra.clients !== undefined ? { clients: archivedFilter(extra.clients) } : {}),
        ...(extra.currency !== undefined ? { currency: archivedFilter(extra.currency) } : {}),
        ...(extra.invoicingState !== undefined ? { invoicingState: extra.invoicingState } : {}),
        ...(extra.note !== undefined ? { note: extra.note } : {}),
        ...(extra.projects !== undefined ? { projects: archivedFilter(extra.projects) } : {}),
        ...(extra.sortColumn !== undefined ? { sortColumn: extra.sortColumn } : {}),
        ...(extra.sortOrder !== undefined ? { sortOrder: extra.sortOrder } : {}),
        ...(extra.tasks !== undefined ? { tasks: archivedFilter(extra.tasks) } : {}),
        ...(extra.timeZone !== undefined ? { timeZone: extra.timeZone } : {}),
        ...(extra.userGroups !== undefined ? { userGroups: usersFilter(extra.userGroups) } : {}),
        ...(extra.userLocale !== undefined ? { userLocale: extra.userLocale } : {}),
        ...(extra.users !== undefined ? { users: usersFilter(extra.users) } : {}),
        ...(extra.weekStart !== undefined ? { weekStart: extra.weekStart } : {}),
        ...(extra.withoutNote !== undefined ? { withoutNote: extra.withoutNote } : {}),
        ...(extra.zoomLevel !== undefined ? { zoomLevel: extra.zoomLevel } : {}),
    };
}

function attendanceReportFields(
    extra: z.infer<typeof attendanceReportExtraSchema> | undefined,
): AttendanceReportFields {
    const { userCustomFields: _unsupported, ...fields } = commonReportFields(extra);
    return fields;
}

function summaryFilter(value: z.infer<typeof summaryFilterSchema>): ClockifyApi.SummaryFilter {
    return {
        groups: value.groups,
        ...(value.sortColumn !== undefined ? { sortColumn: value.sortColumn } : {}),
        ...(value.summaryChartType !== undefined
            ? { summaryChartType: value.summaryChartType }
            : {}),
    };
}

function detailedFilter(value: z.infer<typeof detailedFilterSchema>): ClockifyApi.DetailedFilter {
    return {
        ...(value.auditFilter !== undefined
            ? {
                  auditFilter: {
                      ...(value.auditFilter.duration !== undefined
                          ? { duration: value.auditFilter.duration }
                          : {}),
                      ...(value.auditFilter.durationShorter !== undefined
                          ? { durationShorter: value.auditFilter.durationShorter }
                          : {}),
                      ...(value.auditFilter.withoutProject !== undefined
                          ? { withoutProject: value.auditFilter.withoutProject }
                          : {}),
                      ...(value.auditFilter.withoutTask !== undefined
                          ? { withoutTask: value.auditFilter.withoutTask }
                          : {}),
                  },
              }
            : {}),
        ...(value.options !== undefined
            ? {
                  options: {
                      ...(value.options.totals !== undefined
                          ? { totals: value.options.totals }
                          : {}),
                  },
              }
            : {}),
        ...(value.page !== undefined ? { page: value.page } : {}),
        ...(value.pageSize !== undefined ? { pageSize: value.pageSize } : {}),
        ...(value.sortColumn !== undefined ? { sortColumn: value.sortColumn } : {}),
    };
}

function attendanceFilter(
    value: z.infer<typeof attendanceFilterSchema>,
): ClockifyApi.AttendanceFilter {
    return {
        ...(value.breakFilters !== undefined ? { breakFilters: value.breakFilters } : {}),
        ...(value.capacityFilters !== undefined ? { capacityFilters: value.capacityFilters } : {}),
        ...(value.endFilters !== undefined ? { endFilters: value.endFilters } : {}),
        ...(value.hasTimeOff !== undefined ? { hasTimeOff: value.hasTimeOff } : {}),
        ...(value.overtimeFilters !== undefined ? { overtimeFilters: value.overtimeFilters } : {}),
        ...(value.page !== undefined ? { page: value.page } : {}),
        ...(value.pageSize !== undefined ? { pageSize: value.pageSize } : {}),
        ...(value.sortColumn !== undefined ? { sortColumn: value.sortColumn } : {}),
        ...(value.startFilters !== undefined ? { startFilters: value.startFilters } : {}),
        ...(value.workFilters !== undefined ? { workFilters: value.workFilters } : {}),
    };
}

function canRenderReportsApp(server: McpServer, extra: ServerContext): boolean {
    if (delegatedInvocation.getStore()) return false;
    const envelope: Record<string, unknown> | undefined = extra.mcpReq.envelope;
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- 2025 clients negotiate capabilities once in initialize.
    const caps = envelope?.["io.modelcontextprotocol/clientCapabilities"] ?? server.server.getClientCapabilities();
    if (!caps || typeof caps !== "object" || !("extensions" in caps)) return false;
    const extensions = caps.extensions;
    if (!extensions || typeof extensions !== "object" || !("io.modelcontextprotocol/ui" in extensions)) return false;
    const ui = extensions["io.modelcontextprotocol/ui"];
    return !!ui && typeof ui === "object" && "mimeTypes" in ui &&
        Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(REPORTS_APP_MIME_TYPE);
}

type ReportsAppPaging = ReturnType<typeof canonicalReportsAppPaging>;

async function reportsAppPage<T>(
    initialData: T,
    sourcePage: number | undefined,
    sourcePageSize: number | undefined,
    load: (paging: ReportsAppPaging) => Promise<T>,
): Promise<{ data: T; paging: ReportsAppPaging } | undefined> {
    const paging = canonicalReportsAppPaging(sourcePage, sourcePageSize);
    if (sourcePage === paging.page && sourcePageSize === paging.pageSize) {
        return { data: initialData, paging };
    }
    try {
        return { data: await load(paging), paging };
    } catch {
        throwIfRequestAborted();
        // The App is additive; preserve the completed MCP receipt if its
        // canonical 50-row window cannot be fetched.
        return undefined;
    }
}

function moneyReportResult(action: string, data: { totals?: unknown }, next?: SuccessOptions["next"]) {
    const { currency, totalAmount } = reportMoney(data?.totals);
    return successResult(action, data, {
        amountUnit: "minor",
        ...(currency && { currency }),
        ...(typeof totalAmount === "number" && Number.isSafeInteger(totalAmount) && { totalAmountMajor: toMajor(totalAmount) }),
    }, {
        entity: "report",
        ...(next && { next }),
    });
}

export function registerReportsTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_reports_summary",
        {
            title: "Summary report",
            description: "Summarize tracked time by up to three groups. Amounts are minor units (cents).",
            inputSchema: {
                ...reportCore,
                summaryFilter: summaryFilterSchema,
                timeViewMode: zTimeViewMode.optional(),
            },
            idempotent: true,
            _meta: REPORTS_APP_TOOL_META,
        },
        async (args) => {
            const request: ClockifyApi.SummaryReportsRequest = {
                ...commonReportFields(args.extra),
                ...(args.dateRangeType !== undefined ? { dateRangeType: args.dateRangeType } : {}),
                ...(args.exportType !== undefined ? { exportType: args.exportType } : {}),
                workspaceId: ctx.workspaceId,
                dateRangeStart: args.dateRangeStart,
                dateRangeEnd: args.dateRangeEnd,
                summaryFilter: summaryFilter(args.summaryFilter),
                ...(args.timeViewMode !== undefined ? { timeViewMode: args.timeViewMode } : {}),
            };
            const data = await ctx.client.reports.summary(request);
            const result = moneyReportResult("clockify_reports_summary", data, [
                {
                    tool: "clockify_reports_detailed",
                    reason: "Drill into the time entries behind these totals.",
                },
            ]);
            return withReportsAppModel(
                result,
                () =>
                    normalizeSummaryReport(data, {
                        dateRangeStart: args.dateRangeStart,
                        dateRangeEnd: args.dateRangeEnd,
                        groups: args.summaryFilter.groups,
                        ...(args.dateRangeType !== undefined
                            ? { dateRangeType: args.dateRangeType }
                            : {}),
                        ...(args.extra?.timeZone !== undefined
                            ? { timeZone: args.extra.timeZone }
                            : {}),
                    }),
            );
        },
        "Confirm the date range and that summaryFilter.groups is set.",
    );

    defineTool(
        server,
        "clockify_reports_detailed",
        {
            title: "Detailed report",
            description: "List individual time entries in a paginated detailed report. Amounts are minor units (cents).",
            inputSchema: {
                ...reportCore,
                detailedFilter: detailedFilterSchema,
                timeViewMode: zTimeViewMode.optional(),
            },
            idempotent: true,
            _meta: REPORTS_APP_TOOL_META,
        },
        async (args, extra) => {
            const request: ClockifyApi.DetailedReportsRequest = {
                ...commonReportFields(args.extra),
                ...(args.dateRangeType !== undefined ? { dateRangeType: args.dateRangeType } : {}),
                ...(args.exportType !== undefined ? { exportType: args.exportType } : {}),
                workspaceId: ctx.workspaceId,
                dateRangeStart: args.dateRangeStart,
                dateRangeEnd: args.dateRangeEnd,
                detailedFilter: detailedFilter(args.detailedFilter),
                ...(args.timeViewMode !== undefined ? { timeViewMode: args.timeViewMode } : {}),
            };
            const data = await ctx.client.reports.detailed(request);
            const result = moneyReportResult("clockify_reports_detailed", data);
            if (!canRenderReportsApp(server, extra)) return result;
            const appPage = await reportsAppPage(
                data,
                args.detailedFilter.page,
                args.detailedFilter.pageSize,
                (paging) =>
                    ctx.client.reports.detailed({
                        ...request,
                        detailedFilter: detailedFilter({
                            ...args.detailedFilter,
                            ...paging,
                        }),
                    }),
            );
            if (appPage === undefined) return result;
            return withReportsAppModel(
                result,
                () =>
                    normalizeDetailedReport(appPage.data, {
                        dateRangeStart: args.dateRangeStart,
                        dateRangeEnd: args.dateRangeEnd,
                        ...(args.dateRangeType !== undefined
                            ? { dateRangeType: args.dateRangeType }
                            : {}),
                        ...(args.extra?.timeZone !== undefined
                            ? { timeZone: args.extra.timeZone }
                            : {}),
                        ...appPage.paging,
                    }),
            );
        },
        "Confirm the date range and that detailedFilter is set.",
    );

    defineTool(
        server,
        "clockify_reports_weekly",
        {
            title: "Weekly report",
            description:
                "Weekly totals over exactly seven wall-clock days. Date-only end bounds accept day seven inclusive or day eight exclusive. Timestamps accept T/t, 1–9 fractional digits and optional uppercase Z. Amounts are minor units (cents).",
            inputSchema: {
                ...reportCore,
                weeklyFilter: weeklyFilterSchema,
                timeViewMode: zTimeViewMode.optional(),
            },
            idempotent: true,
            _meta: REPORTS_APP_TOOL_META,
        },
        async (args) => {
            const weeklyRange = resolveWeeklyRange(args.dateRangeStart, args.dateRangeEnd);
            const request: ClockifyApi.WeeklyReportsRequest = {
                ...commonReportFields(args.extra),
                ...(args.dateRangeType !== undefined ? { dateRangeType: args.dateRangeType } : {}),
                ...(args.exportType !== undefined ? { exportType: args.exportType } : {}),
                workspaceId: ctx.workspaceId,
                dateRangeStart: weeklyRange.dateRangeStart,
                dateRangeEnd: weeklyRange.dateRangeEnd,
                weeklyFilter: args.weeklyFilter,
                ...(args.timeViewMode !== undefined ? { timeViewMode: args.timeViewMode } : {}),
            };
            const data = await ctx.client.reports.weekly(request);
            const result = moneyReportResult("clockify_reports_weekly", data);
            return withReportsAppModel(
                result,
                () =>
                    normalizeWeeklyReport(data, {
                        dateRangeStart: weeklyRange.dateRangeStart,
                        dateRangeEnd: weeklyRange.dateRangeEnd,
                        group: args.weeklyFilter.group,
                        ...(args.dateRangeType !== undefined
                            ? { dateRangeType: args.dateRangeType }
                            : {}),
                        ...(args.extra?.timeZone !== undefined
                            ? { timeZone: args.extra.timeZone }
                            : {}),
                    }),
            );
        },
        "Confirm the date range and that weeklyFilter is set.",
    );

    defineTool(
        server,
        "clockify_reports_attendance",
        {
            title: "Attendance report",
            description: "Report attendance, clock-in/out and breaks.",
            inputSchema: {
                ...reportBase,
                extra: attendanceReportExtraSchema.optional(),
                attendanceFilter: attendanceFilterSchema,
                timeViewMode: zTimeViewMode.optional(),
            },
            idempotent: true,
            _meta: REPORTS_APP_TOOL_META,
        },
        async (args, extra) => {
            const request: ClockifyApi.AttendanceReportsRequest = {
                ...attendanceReportFields(args.extra),
                ...(args.dateRangeType !== undefined ? { dateRangeType: args.dateRangeType } : {}),
                ...(args.exportType !== undefined ? { exportType: args.exportType } : {}),
                workspaceId: ctx.workspaceId,
                dateRangeStart: args.dateRangeStart,
                dateRangeEnd: args.dateRangeEnd,
                attendanceFilter: attendanceFilter(args.attendanceFilter),
                ...(args.timeViewMode !== undefined ? { timeViewMode: args.timeViewMode } : {}),
            };
            const data = await ctx.client.reports.attendance(request);
            const result = successResult("clockify_reports_attendance", data, undefined, {
                entity: "report",
            });
            if (!canRenderReportsApp(server, extra)) return result;
            const appPage = await reportsAppPage(
                data,
                args.attendanceFilter.page,
                args.attendanceFilter.pageSize,
                (paging) =>
                    ctx.client.reports.attendance({
                        ...request,
                        attendanceFilter: attendanceFilter({
                            ...args.attendanceFilter,
                            ...paging,
                        }),
                    }),
            );
            if (appPage === undefined) return result;
            return withReportsAppModel(
                result,
                () =>
                    normalizeAttendanceReport(appPage.data, {
                        dateRangeStart: args.dateRangeStart,
                        dateRangeEnd: args.dateRangeEnd,
                        ...(args.dateRangeType !== undefined
                            ? { dateRangeType: args.dateRangeType }
                            : {}),
                        ...(args.extra?.timeZone !== undefined
                            ? { timeZone: args.extra.timeZone }
                            : {}),
                        ...appPage.paging,
                    }),
            );
        },
        "Confirm the date range and that attendanceFilter is set.",
    );

    defineTool(
        server,
        "clockify_reports_expense",
        {
            title: "Expense detailed report",
            description: "List expenses by date range with optional filters. Amounts are minor units (cents).",
            inputSchema: {
                ...reportBase,
                page: zNumberLike(z.number().int().min(1)).optional(),
                pageSize: zNumberLike(z.number().int().min(1).max(200)).optional(),
                extra: expenseReportExtraSchema.optional(),
            },
            idempotent: true,
            _meta: REPORTS_APP_TOOL_META,
        },
        async (args, extra) => {
            const request: ClockifyApi.GenerateDetailedReportV1ExpenseReportRequest = {
                ...expenseReportFields(args.extra),
                ...(args.dateRangeType !== undefined ? { dateRangeType: args.dateRangeType } : {}),
                ...(args.exportType !== undefined ? { exportType: args.exportType } : {}),
                ...(args.page !== undefined ? { page: args.page } : {}),
                ...(args.pageSize !== undefined ? { pageSize: args.pageSize } : {}),
                workspaceId: ctx.workspaceId,
                dateRangeStart: args.dateRangeStart,
                dateRangeEnd: args.dateRangeEnd,
            };
            const data = await ctx.client.expenseReport.generateDetailedReportV1(request);
            const result = moneyReportResult("clockify_reports_expense", data);
            if (!canRenderReportsApp(server, extra)) return result;
            const appPage = await reportsAppPage(
                data,
                args.page,
                args.pageSize,
                (paging) =>
                    ctx.client.expenseReport.generateDetailedReportV1({
                        ...request,
                        ...paging,
                    }),
            );
            if (appPage === undefined) return result;
            return withReportsAppModel(
                result,
                () =>
                    normalizeExpenseReport(appPage.data, {
                        dateRangeStart: args.dateRangeStart,
                        dateRangeEnd: args.dateRangeEnd,
                        ...(args.dateRangeType !== undefined
                            ? { dateRangeType: args.dateRangeType }
                            : {}),
                        ...(args.extra?.timeZone !== undefined
                            ? { timeZone: args.extra.timeZone }
                            : {}),
                        ...appPage.paging,
                    }),
            );
        },
        "Confirm the date range; the expenses report uses the reports host.",
    );
}
