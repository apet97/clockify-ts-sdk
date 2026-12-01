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

/**
 * Build a summary-report filter. `groups` is required (Clockify allows up to 3
 * grouping levels).
 */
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

/**
 * Time entries from a detailed report, coalescing the two payload spellings
 * (`timeEntries` and the lowercase `timeentries`) the live API may return.
 */
export function detailedEntries(report: DetailedReportResponse): TimeEntryDto[] {
    return report.timeEntries ?? report.timeentries ?? [];
}

export function summaryGroups(report: SummaryReportResponse): GroupOneDto[] {
    return report.groupOne ?? [];
}

export function reportTotals(report: DetailedReportResponse | SummaryReportResponse): TimeEntryReportTotals[] {
    return report.totals ?? [];
}
