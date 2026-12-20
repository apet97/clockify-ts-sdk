import { reportedMinorUnits, type ReportedMinorUnits } from "./internal/domain-money.js";
import { isRecord } from "./internal/is-record.js";
import type {
    AmountType,
    AttendanceDto,
    AttendanceReportResponse,
    DetailedFilter,
    DetailedReportResponse,
    ExpenseReportDtoV1,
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

export function detailedRowId(row: TimeEntryDto | ExpenseReportDtoV1): string | undefined {
    const id = row.id ?? ("get_id" in row ? row.get_id : undefined) ?? ("_id" in row ? row._id : undefined);
    return typeof id === "string" && id.length > 0 ? id : undefined;
}

export interface DetailedField {
    readonly customFieldId: string;
    readonly value: unknown;
}

export function detailedFields(entry: TimeEntryDto): DetailedField[] {
    const fields = entry.customFields ?? [];
    if (!Array.isArray(fields)) throw new TypeError("Expected a list of custom fields.");
    return fields.map((item: unknown) => {
        if (!isRecord(item) || typeof item.customFieldId !== "string") {
            throw new TypeError("Expected a custom field ID.");
        }
        return { customFieldId: item.customFieldId, value: item.value };
    });
}

export function detailedTags(entry: TimeEntryDto): { id: string; name?: string }[] {
    const names = new Map<string, string | undefined>();
    for (const tag of entry.tags ?? []) {
        const id = tag.id ?? tag._id;
        if (typeof id === "string") names.set(id, tag.name);
    }
    const ids: unknown[] = Array.isArray(entry.tagIds) ? entry.tagIds : [];
    for (const id of ids) {
        if (typeof id === "string" && !names.has(id)) names.set(id, undefined);
    }
    return Array.from(names, ([id, name]) => (name === undefined ? { id } : { id, name }));
}

export function attendanceEntries(report: AttendanceReportResponse): AttendanceDto[] {
    return report.entities ?? report.groupOne ?? [];
}

export function attendanceTimes(row: AttendanceDto): Pick<AttendanceDto, "startTime" | "endTime"> {
    const start = row.startTime ?? row.zonedStart;
    const end = row.endTime ?? row.zonedEnd;
    return {
        ...(typeof start === "string" ? { startTime: start } : {}),
        ...(typeof end === "string" ? { endTime: end } : {}),
    };
}

export interface DetailedAmount {
    readonly value: ReportedMinorUnits;
    readonly currency?: string;
}

function amountInCurrency(value: number, code: unknown): DetailedAmount {
    const currency = typeof code === "string" && /^[A-Z]{3}$/u.test(code) ? code : undefined;
    return { value: reportedMinorUnits(value), ...(currency ? { currency } : {}) };
}

export function expenseReportAmount(row: ExpenseReportDtoV1): DetailedAmount | undefined {
    if (typeof row.amount !== "number") return undefined;
    return amountInCurrency(row.amount, "currency" in row ? row.currency : undefined);
}

/** The scalar amount on a detailed row uses the measure selected by amountShown. */
export function detailedAmount(
    entry: TimeEntryDto,
    measure: "COST" | "EARNED" | "PROFIT",
    amountShown?: AmountType,
): DetailedAmount | undefined {
    const amounts: unknown[] = Array.isArray(entry.amounts) ? entry.amounts : [];
    const matches = amounts.filter(isRecord).filter((amount) => amount.type === measure);
    if (matches.length > 1) return undefined;
    const [match] = matches;
    const scalar = measure === "COST" ? entry.costAmount : measure === "EARNED" ? entry.earnedAmount : entry.profitAmount;
    const value = match ? match.value : amountShown === measure ? (scalar ?? entry.amount) : undefined;
    if (typeof value !== "number") return undefined;
    return amountInCurrency(value, match?.currency ?? entry.currency);
}

export function summaryGroups(report: SummaryReportResponse): GroupOneDto[] {
    return report.groupOne ?? [];
}

/** The report's totals rows. Recorded detailed and weekly reports carry null rows in `totals`; they are dropped. */
export function reportTotals(report: DetailedReportResponse | SummaryReportResponse): TimeEntryReportTotals[] {
    return (report.totals ?? []).filter((row): row is TimeEntryReportTotals => row !== null);
}
