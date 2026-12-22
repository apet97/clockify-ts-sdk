import { isExactWeeklyRange, startOfDayIn } from "./dates.js";
import type { UnbrandedNumber } from "./internal/domain-brand.js";
import { durationSeconds, type DurationSeconds } from "./internal/domain-duration.js";
import type { IdInput } from "./internal/domain-ids.js";
import { matchingReportEntries } from "./internal/report-entries.js";
import { reportAmounts, type ReportAmountBreakdown } from "./internal/report-money.js";
import {
    DEFAULT_REPORT_PAGE_SIZE, LAST_PAGE, MAX_REPORT_PAGE_SIZE, reportPages, type ReportPageOptions,
} from "./internal/report-pages.js";
import { compareReport, type ReportReconciliation } from "./internal/report-reconciliation.js";
import {
    detailedEntries, detailedFilter, HIDE_AMOUNT, runTimeReport, summaryFilter, weeklyFilter,
    type TimeReportRun,
} from "./reports.js";
import type { ClockifyApi } from "./requests.js";
import { looksLikeClockifyId } from "./resolve.js";
import type { Workspace } from "./scoped-client.js";

export { reportAmounts };
export type { CurrencyAmounts, ReportAmountBreakdown, ReportAmountType, UnknownReportAmount } from "./internal/report-money.js";
export type { ReportPageOptions };
export type { ReportDifference, ReportReconciliation, ReportWarning } from "./internal/report-reconciliation.js";

/** Inclusive local calendar days. The time zone is explicit even on a server running in UTC. */
export interface ReportDateRange {
    readonly from: string;
    readonly through: string;
    readonly timeZone: string;
}

export interface ReportFilters {
    readonly users?: readonly IdInput<"user">[];
    readonly projects?: readonly IdInput<"project">[];
    readonly clients?: readonly IdInput<"client">[];
    readonly tasks?: readonly IdInput<"task">[];
    readonly tags?: readonly IdInput<"tag">[];
    readonly billable?: boolean;
    readonly description?: string;
    readonly withoutDescription?: boolean;
}

export type ReportMeasure = "EARNED" | "COST" | "PROFIT" | "HIDE_AMOUNT";
export type ReportKind = "summary" | "detailed" | "weekly";

export interface ReportTimeTotals {
    readonly entriesCount?: number;
    readonly seconds?: DurationSeconds;
    /** Absent when the report shows COST, PROFIT or HIDE_AMOUNT and gives 0: Clockify answers 0 there whatever the time is. */
    readonly billableSeconds?: DurationSeconds;
}

export interface ReportResult<Request, Data> extends TimeReportRun<Request, Data> {
    readonly totals: ReportTimeTotals;
    readonly amounts: ReportAmountBreakdown;
}

export interface DetailedPage {
    readonly page?: UnbrandedNumber;
    readonly pageSize?: UnbrandedNumber;
    readonly sortColumn?: ClockifyApi.DetailedFilter["sortColumn"];
    readonly signal?: AbortSignal;
}

type Summary = ReportResult<ClockifyApi.SummaryReportRequest, ClockifyApi.SummaryReportResponse>;
type Detailed = ReportResult<ClockifyApi.DetailedReportRequest, ClockifyApi.DetailedReportResponse>;
type Weekly = ReportResult<ClockifyApi.WeeklyReportRequest, ClockifyApi.WeeklyReportResponse>;
type Group = ClockifyApi.SummaryGroup;
type Groups = [Group] | [Group, Group] | [Group, Group, Group];

export interface ReportQuery {
    /** Merge filters, replacing any previous selection on the same field. */
    where(filters: ReportFilters): ReportQuery;
    timeZone(zone: string): ReportQuery;
    /** One to three distinct summary groups. Default is PROJECT. */
    groupBy(...groups: Groups): ReportQuery;
    rounding(enabled: boolean): ReportQuery;
    amounts(measure: ReportMeasure): ReportQuery;
    summary(): Promise<Summary>;
    detailed(options?: DetailedPage): Promise<Detailed>;
    weekly(group?: ClockifyApi.WeeklyFilter["group"]): Promise<Weekly>;
    pages(options?: ReportPageOptions): AsyncGenerator<Detailed, void, void>;
    entries(options?: ReportPageOptions): AsyncGenerator<ClockifyApi.TimeEntryDto, void, void>;
    /**
     * Compare global totals with a fresh read of matching entries. Opt into one additional
     * EARNED report to check zero billable time on an otherwise comparable COST or PROFIT
     * report. Explicit amount requests propagate permission errors.
     */
    reconcile(kind?: ReportKind, options?: { readonly compareEarned?: boolean }): Promise<ReportReconciliation>;
}

interface QueryState {
    readonly period: ReportDateRange;
    readonly filters: ReportFilters;
    readonly groups: Groups;
    readonly round: boolean;
    readonly measure?: ReportMeasure;
}

function reportWindow({ from, through, timeZone }: ReportDateRange) {
    if (typeof timeZone !== "string" || !timeZone) throw new TypeError("Specify a report time zone.");
    const start = startOfDayIn(from, timeZone);
    startOfDayIn(through, timeZone);
    if (through < from || through === "9999-12-31") throw new RangeError("Invalid report date range.");
    const next = new Date(Date.parse(through) + 86_400_000).toISOString().slice(0, 10);
    return { start, end: startOfDayIn(next, timeZone) };
}

const dimensions = ["users", "projects", "clients", "tasks", "tags"] as const;

function checked(filters: ReportFilters): ReportFilters {
    const result = { ...filters };
    for (const key of dimensions) {
        const ids = filters[key];
        if (ids === undefined) continue;
        if (!Array.isArray(ids) || !ids.length || ids.some((id) =>
            typeof id !== "string" || id.trim() !== id || !looksLikeClockifyId(id))) {
            throw new RangeError(`Provide at least one valid ID for ${key}.`);
        }
        result[key] = [...new Set<string>(ids)];
    }
    if (filters.description !== undefined && (!filters.description.trim() || filters.withoutDescription)) {
        throw new TypeError("Provide a nonempty description or use withoutDescription.");
    }
    return result;
}

function body(state: QueryState): Omit<ClockifyApi.SummaryReportRequest, "summaryFilter"> {
    const { filters, period, measure } = state;
    const { billable, description, withoutDescription } = filters;
    const request: ReturnType<typeof body> = {
        dateRangeStart: period.from + "T00:00:00.000Z", dateRangeEnd: period.through + "T23:59:59.999Z",
        timeZone: period.timeZone, rounding: state.round,
        ...(measure && { amountShown: measure }),
        ...(billable !== undefined && { billable }),
        ...(description !== undefined && { description }),
        ...(withoutDescription !== undefined && { withoutDescription }),
    };
    for (const key of dimensions) {
        const ids = filters[key];
        if (ids) request[key] = {
            ids: [...ids], contains: "CONTAINS", ...(key === "tags" && { containedInTimeentry: "CONTAINS" as const }),
        };
    }
    return request;
}

function timeTotals(data: ClockifyApi.WeeklyReportResponse["totals"]): ReportTimeTotals {
    const values = data?.filter((total) => total != null);
    const total = values?.[0];
    if (!total || values.length !== 1) return {};
    const valid = (n: number | undefined): n is number => n !== undefined && Number.isSafeInteger(n) && n >= 0;
    return {
        ...(valid(total.entriesCount) && { entriesCount: total.entriesCount }),
        ...(valid(total.totalTime) && { seconds: durationSeconds(total.totalTime) }),
        ...(valid(total.totalBillableTime) && { billableSeconds: durationSeconds(total.totalBillableTime) }),
    };
}

/** `data.earned-time`: a report with one of these measures always gives 0 billable seconds. */
const NO_BILLABLE_TIME: readonly unknown[] = ["COST", "PROFIT", HIDE_AMOUNT];

function measuredTotals(run: TimeReportRun<unknown, { totals?: (ClockifyApi.TimeEntryReportTotals | null)[] }>): ReportTimeTotals {
    const { billableSeconds, ...totals } = timeTotals(run.data.totals);
    const shown = (run.request as { amountShown?: unknown }).amountShown;
    const proven = billableSeconds !== undefined && (billableSeconds > 0 || !NO_BILLABLE_TIME.includes(shown));
    return proven ? { ...totals, billableSeconds } : totals;
}

function result<Request, Data extends { totals?: (ClockifyApi.TimeEntryReportTotals | null)[] }>(
    run: TimeReportRun<Request, Data>, rows?: readonly unknown[],
): ReportResult<Request, Data> {
    return { ...run, totals: measuredTotals(run), amounts: reportAmounts(run.data.totals, rows) };
}

function build(ws: Workspace, state: QueryState): ReportQuery {
    const window = reportWindow(state.period);
    const change = (patch: Partial<QueryState>) => build(ws, { ...state, ...patch });

    async function summary(): Promise<Summary> {
        const request = { ...body(state), summaryFilter: summaryFilter([...state.groups]) };
        const run = await runTimeReport(request, (sent) => ws.reports.summary(sent));
        return result(run, run.data.groupOne);
    }
    async function detailed({ page = 1, pageSize = DEFAULT_REPORT_PAGE_SIZE, sortColumn, signal }: DetailedPage = {}): Promise<Detailed> {
        if (!Number.isInteger(page) || page < 1 || page > LAST_PAGE) throw new RangeError("Invalid detailed report page.");
        if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_REPORT_PAGE_SIZE) {
            throw new RangeError(`Expected pageSize from 1 to ${MAX_REPORT_PAGE_SIZE}.`);
        }
        signal?.throwIfAborted();
        const request = { ...body(state), detailedFilter: detailedFilter({ page, pageSize, ...(sortColumn && { sortColumn }) }) };
        const run = await runTimeReport(request, (sent) => ws.reports.detailed(sent, signal ? { abortSignal: signal } : {}));
        return result(run, detailedEntries(run.data));
    }
    async function weekly(group: ClockifyApi.WeeklyFilter["group"] = "USER"): Promise<Weekly> {
        const request = { ...body(state), weeklyFilter: weeklyFilter(group) };
        if (!isExactWeeklyRange(request.dateRangeStart, request.dateRangeEnd)) throw new RangeError("Weekly reports require seven calendar days.");
        const run = await runTimeReport(request, (sent) => ws.reports.weekly(sent));
        return result(run, run.data.groupOne);
    }
    function pages(options: ReportPageOptions = {}) {
        let hidden: ReportQuery | undefined;
        const { signal } = options;
        return reportPages(async (page, pageSize) => {
            const params = { page, pageSize, ...(signal && { signal }) };
            if (hidden) return { ...await hidden.detailed(params), amountsHidden: true };
            const pageResult = await detailed(params);
            if (pageResult.amountsHidden) hidden = change({ measure: HIDE_AMOUNT });
            return pageResult;
        }, options);
    }
    return {
        where: (filters) => change({ filters: checked({ ...state.filters, ...filters }) }),
        timeZone: (zone) => change({ period: { ...state.period, timeZone: zone } }),
        groupBy: (...groups) => {
            if (groups.length < 1 || groups.length > 3 || new Set(groups).size !== groups.length) {
                throw new RangeError("Choose one to three distinct summary groups.");
            }
            return change({ groups });
        },
        rounding: (round) => change({ round }),
        amounts: (measure) => change({ measure }),
        summary, detailed, weekly, pages,
        async *entries(options) {
            for await (const page of pages(options)) {
                for (const entry of detailedEntries(page.data)) {
                    options?.signal?.throwIfAborted();
                    yield entry;
                }
            }
        },
        async reconcile(kind = "summary", options) {
            const earned = options?.compareEarned === true ? () => change({ measure: "EARNED" })[kind]() : undefined;
            // compareEarned explains the 0 of a COST or PROFIT report, so the comparison reads it as Clockify sent it.
            const asSent = <Run extends Summary | Detailed | Weekly>(report: Run) =>
                state.measure === "COST" || state.measure === "PROFIT" ? { ...report, totals: timeTotals(report.data.totals) } : report;
            const run = asSent(await ({ summary, detailed, weekly }[kind])());
            return compareReport(kind, run, matchingReportEntries(ws, window, state.filters),
                async () => asSent(await change({ round: false, ...(run.amountsHidden && { measure: HIDE_AMOUNT }) })[kind]()), earned);
        },
    };
}

/** Build a reusable query without making any requests. Each modifier returns a new query. */
export function reportQuery(ws: Workspace, period: ReportDateRange): ReportQuery {
    return build(ws, { period: { ...period }, filters: {}, round: false, groups: ["PROJECT"] });
}
