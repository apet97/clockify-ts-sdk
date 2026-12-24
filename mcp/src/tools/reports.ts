import { policy } from "@apet97/clockify115-sdk/behavior";
import { isExactWeeklyRange, parseWeeklyDateTime } from "@apet97/clockify115-sdk/dates";
import { readPage, type ReadPage } from "@apet97/clockify115-sdk/iter";
import { toMajor } from "@apet97/clockify115-sdk/money";
import { HIDE_AMOUNT, runTimeReport } from "@apet97/clockify115-sdk/reports";
import { DAYS_OF_WEEK, defined, type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";

import { REPORTS_APP_MIME_TYPE, REPORTS_APP_RESOURCE_URI } from "../apps/report-app/constants.js";
import { amountsHidden, reportMoney } from "../apps/report-app/model-shared.js";
import { normalizeAttendanceReport } from "../apps/report-app/normalize-attendance.js";
import { normalizeDetailedReport } from "../apps/report-app/normalize-detailed.js";
import { normalizeExpenseReport } from "../apps/report-app/normalize-expense.js";
import { normalizeSummaryReport } from "../apps/report-app/normalize-summary.js";
import { normalizeWeeklyReport } from "../apps/report-app/normalize-weekly.js";
import { canonicalReportsAppPaging } from "../apps/report-app/paging.js";
import { withReportsAppModel } from "../apps/report-app/registration.js";
import { DEFAULT_PAGE_SIZE, zNumberLike, zTimeViewMode } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { throwIfRequestAborted } from "../request-cancellation.js";
import { defineTool, InvalidToolArguments, successResult, type SuccessOptions } from "../result.js";
import { delegatedInvocation } from "../tool-observability.js";
import { ROLE_SETTINGS } from "../workspace-diagnostics.js";

import { pageMeta } from "./paging.js";

const DAY_MS = 86_400_000;
const REPORT_EXPORT_TYPES = ["JSON", "JSON_V1"] as const;
const REPORT_PAGE_SIZE_MAX = policy.paging.reportCap;
// Clockify answers an attendance pageSize above 201 with 400 "Maximum page size is 201" (observed claim
// generateAttendanceReport.pageSize, spec/evidence/recordings/reports.json).
const ATTENDANCE_PAGE_SIZE_MAX = 201;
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
                z.looseObject({}),
            ])
            .optional(),
    })
    .strict();

const wallClockZone = z
    .string()
    .optional()
    .describe("IANA zone for bounds and results. Default: account zone. Use UTC for Z.");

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
        timeZone: wallClockZone,
        userCustomFields: z.array(customFieldFilterSchema).optional(),
        userGroups: usersFilterSchema.optional(),
        userLocale: z.string().optional(),
        users: usersFilterSchema.optional(),
        weekStart: z.enum(DAYS_OF_WEEK).optional(),
        withoutDescription: z.boolean().optional(),
        zoomLevel: z.enum(["WEEK", "MONTH", "YEAR"]).optional(),
    })
    .strict();
/**
 * Clockify ignores these filters in this report and answers with every person and all their time (live-attendance-more.json rows 40
 * to 45, live-attendance-by-billable.json rows 16 to 18, live-open-attendance-filters.json rows 21 to 33), so the tool refuses them.
 */
const attendanceReportExtraSchema = commonReportExtraSchema.omit({
    approvalState: true, billable: true, clients: true, customFields: true, description: true, invoicingState: true, projects: true,
    tags: true, tasks: true, userCustomFields: true, withoutDescription: true,
});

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
        timeZone: wallClockZone,
        userGroups: usersFilterSchema.optional(),
        userLocale: z.string().optional(),
        users: usersFilterSchema.optional(),
        weekStart: z.enum(DAYS_OF_WEEK).optional(),
        withoutNote: z.boolean().optional(),
        zoomLevel: z.enum(["WEEK", "MONTH", "YEAR"]).optional(),
    })
    .strict();

const reportBase = {
    dateRangeStart: z
        .string()
        .describe(
            "YYYY-MM-DDTHH:MM:SS[Z]",
        ),
    dateRangeEnd: z
        .string()
        .describe(
            "YYYY-MM-DDTHH:MM:SS[Z]",
        ),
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
                    "Duration threshold in seconds.",
                ),
                durationShorter: z.boolean().optional().describe(
                    "With duration, true means strictly shorter, false means at least as long. Omit for no direction.",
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
    .object({ group: z.enum(["USER", "PROJECT"]), subgroup: z.enum(["TIME"]).describe("Daily time totals within each group.") })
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
    if (end.dateOnly && !isExactWeeklyRange(normalizedStart, normalizedEnd)) {
        normalizedEnd = `${end.value}T23:59:59.999Z`;
    }
    if (isExactWeeklyRange(normalizedStart, normalizedEnd)) {
        const last = parseWeeklyDateTime(normalizedEnd);
        // Clockify counts an entry that starts at the eighth midnight (live-attendance-more.json rows 59 to 61), so the week ends before it.
        if (last?.nanosOfDay === 0) {
            const day = new Date((last.day - 1) * DAY_MS).toISOString().slice(0, 10);
            normalizedEnd = `${day}T23:59:59.999${normalizedEnd.endsWith("Z") ? "Z" : ""}`;
        }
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
        pageSize: zNumberLike(z.number().int().min(1).max(ATTENDANCE_PAGE_SIZE_MAX)).optional(),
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

interface ReportWindowArgs {
    dateRangeStart: string;
    dateRangeEnd: string;
    extra?: { timeZone?: string | undefined } | undefined;
}

function reportWindow({ dateRangeStart, dateRangeEnd, extra }: ReportWindowArgs) {
    return defined({ dateRangeStart, dateRangeEnd, timeZone: extra?.timeZone });
}

/**
 * Undefined when this server does not know: a client of 2025 sends its capabilities once, in `initialize`, and the HTTP
 * service builds a new server for each request.
 */
function canRenderReportsApp(server: McpServer, extra: ServerContext): boolean | undefined {
    if (delegatedInvocation.getStore()) return false;
    const envelope: Record<string, unknown> | undefined = extra.mcpReq.envelope;
    const caps = envelope?.["io.modelcontextprotocol/clientCapabilities"] ?? server.server.getClientCapabilities();
    if (caps === undefined) return undefined;
    if (!caps || typeof caps !== "object" || !("extensions" in caps)) return false;
    const extensions = caps.extensions;
    if (!extensions || typeof extensions !== "object" || !("io.modelcontextprotocol/ui" in extensions)) return false;
    const ui = extensions["io.modelcontextprotocol/ui"];
    return !!ui && typeof ui === "object" && "mimeTypes" in ui &&
        Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(REPORTS_APP_MIME_TYPE);
}

type ReportsAppPaging = ReturnType<typeof canonicalReportsAppPaging>;

/** The page of the App: the page that the caller asked for, or a second read if the caller is known to show the App. */
async function reportsAppPage<T>(
    rendersApp: boolean | undefined,
    initialData: T,
    sourcePage: number | undefined,
    sourcePageSize: number | undefined,
    load: (paging: ReportsAppPaging) => Promise<T>,
): Promise<{ data: T; paging: ReportsAppPaging } | undefined> {
    const paging = canonicalReportsAppPaging(sourcePage, sourcePageSize);
    if (sourcePage === paging.page && sourcePageSize === paging.pageSize) {
        return rendersApp === false ? undefined : { data: initialData, paging };
    }
    if (!rendersApp) return undefined;
    try {
        return { data: await load(paging), paging };
    } catch {
        throwIfRequestAborted();
        return undefined;
    }
}

const AMOUNTS_HIDDEN: NonNullable<SuccessOptions["warnings"]> = [
    {
        code: "amounts_hidden",
        message: `This role may not see amounts ("${ROLE_SETTINGS.rates.name}", ${ROLE_SETTINGS.rates.where}), so the report was run without them. The time totals cover the time entries this user is allowed to see, with the amounts left out. The billable time of such a report is 0 whatever was tracked.`,
    },
];

const AMOUNTS_HIDDEN_COVERAGE = { hidden: ["amounts"], visibility: "permitted" } as const;

const amountsRefused = new WeakSet();

async function timeReport<Request extends { amountShown?: unknown }, Data>(
    ctx: Context,
    request: Request,
    run: (request: Request) => PromiseLike<Data>,
): Promise<{ data: Data; request: Request; warnings?: SuccessOptions["warnings"] }> {
    if (request.amountShown === undefined && amountsRefused.has(ctx.client)) {
        const hidden = { ...request, amountShown: HIDE_AMOUNT };
        return { data: await run(hidden), request: hidden, warnings: AMOUNTS_HIDDEN };
    }
    const { data, request: sent, amountsHidden: refused } = await runTimeReport(request, run);
    if (refused) amountsRefused.add(ctx.client);
    return { data, request: sent, ...(refused && { warnings: AMOUNTS_HIDDEN }) };
}

/** The totals of a paged report count every row, and its list holds one page: `hasMore` says when they differ. */
function reportPage({ data, lastPageHeader }: ReadPage<unknown>, list: "timeentries" | "entities" | "expenses", asked: { page?: number | undefined; pageSize?: number | undefined }) {
    const rows = (data as Record<string, unknown> | null)?.[list];
    if (!Array.isArray(rows)) return undefined;
    const { page, count, hasMore } = pageMeta(
        { workspaceId: "", page: asked.page ?? 1, pageSize: asked.pageSize ?? DEFAULT_PAGE_SIZE }, rows.length, lastPageHeader,
    );
    return { page, count, hasMore };
}

function moneyReportResult(
    action: string,
    data: { totals?: unknown },
    request: Parameters<typeof amountsHidden>[0] = {},
    warnings?: SuccessOptions["warnings"],
    next?: SuccessOptions["next"],
    page?: ReturnType<typeof reportPage>,
) {
    const { currency, totalAmount } = reportMoney(data?.totals);
    return successResult(action, data, {
        ...page,
        amountUnit: "minor",
        ...(currency && { currency }),
        ...(!amountsHidden(request) && typeof totalAmount === "number" && Number.isSafeInteger(totalAmount) && { totalAmountMajor: toMajor(totalAmount) }),
        ...(warnings === AMOUNTS_HIDDEN && { coverage: AMOUNTS_HIDDEN_COVERAGE }),
    }, {
        entity: "report",
        ...(next && { next }),
        ...(warnings && { warnings }),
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
            const { extra, ...fields } = args;
            const request: ClockifyApi.SummaryReportsRequest = defined({
                ...extra,
                ...fields,
                workspaceId: ctx.workspaceId,
            });
            const { data, request: sent, warnings } = await timeReport(ctx, request, (body) => ctx.client.reports.summary(body));
            const { summaryFilter: _groups, ...window } = args;
            const result = moneyReportResult(
                "clockify_reports_summary",
                data,
                sent,
                warnings,
                [
                    {
                        tool: "clockify_reports_detailed",
                        args: { ...window, detailedFilter: { page: 1, pageSize: DEFAULT_PAGE_SIZE } },
                        reason: "Drill into the time entries behind these totals.",
                    },
                ],
            );
            return withReportsAppModel(
                result,
                () =>
                    normalizeSummaryReport(data, { ...reportWindow(args), amountShown: sent.amountShown, amounts: sent.amounts, groups: args.summaryFilter.groups }),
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
        async (args, call) => {
            const { extra, ...fields } = args;
            const asked: ClockifyApi.DetailedReportsRequest = defined({
                ...extra,
                ...fields,
                workspaceId: ctx.workspaceId,
            });
            const { data: answer, request, warnings } = await timeReport(ctx, asked, (sent) => readPage(ctx.client.reports.detailed(sent)));
            const { data } = answer;
            const result = moneyReportResult("clockify_reports_detailed", data, request, warnings, undefined, reportPage(answer, "timeentries", args.detailedFilter));
            const appPage = await reportsAppPage(
                canRenderReportsApp(server, call),
                data,
                args.detailedFilter.page,
                args.detailedFilter.pageSize,
                (paging) =>
                    ctx.client.reports.detailed({
                        ...request,
                        detailedFilter: { ...request.detailedFilter, ...paging },
                    }),
            );
            if (appPage === undefined) return result;
            return withReportsAppModel(
                result,
                () =>
                    normalizeDetailedReport(appPage.data, { ...reportWindow(args), amountShown: request.amountShown, amounts: request.amounts, ...appPage.paging }),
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
                "Seven local days. End on day 7 inclusive or 8 exclusive. Timestamps allow T/t, up to 9 fractional digits and optional Z. Amounts are minor units (cents). A day whose time has no amount shows 0 in totalsByDay and in the days of a group: add up children[].days.",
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
            const { extra, ...fields } = args;
            const request: ClockifyApi.WeeklyReportsRequest = defined({
                ...extra,
                ...fields,
                ...weeklyRange,
                workspaceId: ctx.workspaceId,
            });
            const { data, request: sent, warnings } = await timeReport(ctx, request, (body) => ctx.client.reports.weekly(body));
            const result = moneyReportResult("clockify_reports_weekly", data, sent, warnings);
            return withReportsAppModel(
                result,
                () =>
                    normalizeWeeklyReport(data, {
                        ...reportWindow({ ...args, ...weeklyRange }),
                        amountShown: sent.amountShown,
                        amounts: sent.amounts,
                        group: args.weeklyFilter.group,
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
                extra: attendanceReportExtraSchema.optional().describe("Filters by users and userGroups only. clockify_reports_summary has the others."),
                attendanceFilter: attendanceFilterSchema,
                timeViewMode: zTimeViewMode.optional(),
            },
            idempotent: true,
            _meta: REPORTS_APP_TOOL_META,
        },
        async (args, call) => {
            const { extra, ...fields } = args;
            const request: ClockifyApi.AttendanceReportsRequest = defined({
                ...extra,
                ...fields,
                workspaceId: ctx.workspaceId,
            });
            const answer = await readPage(ctx.client.reports.attendance(request));
            const { data } = answer;
            const result = successResult("clockify_reports_attendance", data, reportPage(answer, "entities", args.attendanceFilter), {
                entity: "report",
            });
            const appPage = await reportsAppPage(
                canRenderReportsApp(server, call),
                data,
                args.attendanceFilter.page,
                args.attendanceFilter.pageSize,
                (paging) =>
                    ctx.client.reports.attendance({
                        ...request,
                        attendanceFilter: { ...request.attendanceFilter, ...paging },
                    }),
            );
            if (appPage === undefined) return result;
            return withReportsAppModel(
                result,
                () =>
                    normalizeAttendanceReport(appPage.data, { ...reportWindow(args), ...appPage.paging }),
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
        async (args, call) => {
            const { extra, ...fields } = args;
            const request: ClockifyApi.GenerateDetailedReportV1ExpenseReportRequest = defined({
                ...extra,
                ...fields,
                workspaceId: ctx.workspaceId,
            });
            const answer = await readPage(ctx.client.expenseReport.generateDetailedReportV1(request));
            const { data } = answer;
            const result = moneyReportResult("clockify_reports_expense", data, undefined, undefined, undefined, reportPage(answer, "expenses", args));
            const appPage = await reportsAppPage(
                canRenderReportsApp(server, call),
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
                    normalizeExpenseReport(appPage.data, { ...reportWindow(args), ...appPage.paging }),
            );
        },
        "Confirm the date range; the expenses report uses the reports host.",
    );
}
