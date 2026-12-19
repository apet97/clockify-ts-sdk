import type {
    DetailedFilter,
    DetailedReportResponse,
    GroupOneDto,
    SummaryFilter,
    SummaryGroup,
    SummaryReportResponse,
    TimeEntryDto,
    TimeEntryReportTotals,
    WeeklyFilter,
    WeeklyReportResponse,
} from "./src/api/types/index.js";

export type {
    DetailedFilter,
    DetailedReportResponse,
    SummaryFilter,
    SummaryReportResponse,
    WeeklyFilter,
    WeeklyReportResponse,
};

/** The `amountShown` value that runs a time report without amounts. */
export const HIDE_AMOUNT = "HIDE_AMOUNT";

export interface TimeReportRun<Request, Data> {
    readonly data: Data;
    /** The request that produced `data`: the one given, or the same without amounts. */
    readonly request: Request;
    /**
     * The report was run again without amounts, because the role may not see them. The time totals then cover the time
     * entries this user is allowed to see, with the amounts left out.
     */
    readonly amountsHidden: boolean;
}

/**
 * Runs a time report (summary, detailed or weekly). Clockify answers 403 to a report that asks for amounts the role may
 * not see, and a report asks for them unless `amountShown` says otherwise; such a request is run once more with
 * `amountShown: "HIDE_AMOUNT"`, as the web app does for that role. A request that names `amountShown` is not.
 */
export async function runTimeReport<Request extends { amountShown?: unknown } | { body: { amountShown?: unknown } }, Data>(
    request: Request,
    run: (request: Request) => PromiseLike<Data>,
): Promise<TimeReportRun<Request, Data>> {
    try {
        return { data: await run(request), request, amountsHidden: false };
    } catch (err) {
        const body = (request as { body?: unknown }).body;
        const inBody = typeof body === "object" && body !== null;
        const chosen = (inBody ? (body as { amountShown?: unknown }).amountShown : undefined) ?? (request as { amountShown?: unknown }).amountShown;
        if ((err as { statusCode?: unknown } | null)?.statusCode !== 403 || chosen !== undefined) throw err;
        const hidden = (inBody ? { ...request, body: { ...body, amountShown: HIDE_AMOUNT } } : { ...request, amountShown: HIDE_AMOUNT }) as Request;
        return { data: await run(hidden), request: hidden, amountsHidden: true };
    }
}

export function summaryFilter(
    groups: SummaryGroup[],
    opts: { sortColumn?: SummaryFilter["sortColumn"]; summaryChartType?: SummaryFilter["summaryChartType"] } = {},
): SummaryFilter {
    const filter: SummaryFilter = { groups };
    if (opts.sortColumn) filter.sortColumn = opts.sortColumn;
    if (opts.summaryChartType) filter.summaryChartType = opts.summaryChartType;
    return filter;
}

export function detailedFilter(
    opts: {
        page?: number;
        pageSize?: number;
        sortColumn?: DetailedFilter["sortColumn"];
        auditFilter?: DetailedFilter["auditFilter"];
        options?: DetailedFilter["options"];
    } = {},
): DetailedFilter {
    const filter: DetailedFilter = { page: opts.page ?? 1 };
    if (opts.pageSize !== undefined) filter.pageSize = opts.pageSize;
    if (opts.sortColumn) filter.sortColumn = opts.sortColumn;
    if (opts.auditFilter) filter.auditFilter = opts.auditFilter;
    if (opts.options) filter.options = opts.options;
    return filter;
}

export function weeklyFilter(group: WeeklyFilter["group"], subgroup: WeeklyFilter["subgroup"] = "TIME"): WeeklyFilter {
    return { group, subgroup };
}

export function detailedEntries(report: DetailedReportResponse): TimeEntryDto[] {
    return report.timeEntries ?? report.timeentries ?? [];
}

export function summaryGroups(report: SummaryReportResponse): GroupOneDto[] {
    return report.groupOne ?? [];
}

/** The report's totals rows. Recorded detailed and weekly reports carry null rows in `totals`; they are dropped. */
export function reportTotals(report: DetailedReportResponse | SummaryReportResponse): TimeEntryReportTotals[] {
    return (report.totals ?? []).filter((row): row is TimeEntryReportTotals => row !== null);
}
