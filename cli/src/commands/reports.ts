import { policy } from "@apet97/clockify115-sdk/behavior";
import {
    REPORT_PERIODS,
    dayIn,
    isExactWeeklyRange,
    localPeriod,
    parseWeeklyDateTime,
    type ReportPeriod,
    resolveInstant,
    resolvePeriod,
} from "@apet97/clockify115-sdk/dates";
import { detailedFilter, runTimeReport, summaryFilter, weeklyFilter } from "@apet97/clockify115-sdk/reports";
import { DAYS_OF_WEEK, type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import type { Command } from "commander";

import type { ClockifyClient } from "../client.js";
import { UsageError } from "../failure.js";
import { printData, printObject, printRecords, printWarning, type OutputOptions, type OutputRecord } from "../output.js";

import { clampPageSize, MAX_PAGE_SIZE, parseIntArg, parseTimeViewMode, resolveContext, TIME_VIEW_MODE_HELP, warnFullPage } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { detailedRows, summaryRows, totalLine, weeklyRows } from "./report-rows.js";
import { resolveClientId, resolveProjectId } from "./resolve-refs.js";
import type { Registrar } from "./types.js";

const DEFAULT_REPORT_PAGE_SIZE = policy.paging.reportDefault;
const MAX_REPORT_PAGE_SIZE = policy.paging.reportCap;

const UNITS_HELP = "\nUnits: a table and CSV have hours and money as people write them (1.5, 150.50). JSON has Clockify's own: seconds (5400) and minor units (15050).\n";

const AMOUNTS_HIDDEN =
    'This role may not see amounts ("View hourly rates and amounts", Workspace settings > Roles & permissions), so the report was run without them. The time totals cover the time entries this user is allowed to see, with the amounts left out. The billable time of such a report is 0 whatever was tracked.';

/** JSON is Clockify's answer. CSV and a table are for people and spreadsheets: `readable` makes their rows from Clockify's. */
function printReport(
    report: unknown, lists: readonly string[], output: OutputOptions, readable: (rows: readonly unknown[]) => OutputRecord[],
): readonly unknown[] {
    const answer = (report ?? { totals: [] }) as Record<string, unknown>;
    const isReport = ["totals", ...lists].some((list) => Array.isArray(answer[list]));
    const rows = lists.map((list) => answer[list]).find((list) => Array.isArray(list) && list.length > 0) as unknown[] | undefined;
    if (output.mode === "csv" && isReport && rows === undefined) {
        // The header alone, with the columns that do not depend on the answer, so that a program can read a day without time.
        printData([], { ...output, fields: output.fields ?? Object.keys(readable([{}])[0] ?? {}) });
    } else if (isReport && report != null && (output.mode === "csv" || output.mode === "table")) {
        printRecords(readable(rows ?? []), output);
        const total = output.mode === "table" ? totalLine(answer.totals) : undefined;
        if (total !== undefined) console.log(total);
    } else printObject(report, output);
    return rows ?? [];
}

interface RangeOpts {
    period?: string;
    from?: string;
    to?: string;
}

/**
 * The caller's own clock. Clockify reads the bounds of a report as what a clock in `timeZone` shows, whatever a `Z`
 * says, so each date and time here is kept in that form: the digits of the clock with a `Z`.
 */
interface AccountClock {
    readonly now: Date;
    readonly timeZone: string;
    readonly weekStart: ClockifyApi.DayOfWeek;
}

const utcClock = (): AccountClock => ({ now: new Date(), timeZone: "UTC", weekStart: "MONDAY" });

function onClock(instant: Date, timeZone: string): Date {
    const time = new Intl.DateTimeFormat("en-GB", { timeZone, timeStyle: "medium" }).format(instant);
    return new Date(`${dayIn(instant, timeZone)}T${time}${instant.toISOString().slice(-5)}`);
}

async function accountClock(client: ClockifyClient, output: OutputOptions): Promise<AccountClock> {
    const utc = utcClock();
    try {
        const { settings } = await client.users.getCurrentUser();
        const timeZone = settings?.timeZone ?? "";
        const weekStart = DAYS_OF_WEEK.find((day) => day === settings?.weekStart) ?? utc.weekStart;
        return { now: onClock(utc.now, timeZone), timeZone, weekStart };
    } catch {
        printWarning("Your Clockify time zone could not be read. The dates and periods of this report are in UTC.", output);
        return utc;
    }
}

interface ReportRange {
    readonly dateRangeStart: string;
    readonly dateRangeEnd: string;
    readonly timeZone: string;
}

const WEEK_OFFSETS: Partial<Record<ReportPeriod, number>> = { last_week: -7, this_week: 0, next_week: 7 };

function periodName(raw: string): ReportPeriod | undefined {
    const name = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
    return REPORT_PERIODS.find((period) => period === name);
}

function namedPeriod(name: ReportPeriod, { now, weekStart }: AccountClock): { start: string; end: string } {
    const { dateRangeStart: start, dateRangeEnd: end } = resolvePeriod(now, name);
    const offset = WEEK_OFFSETS[name];
    if (offset === undefined) return { start, end };
    const day = new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
    const week = localPeriod(day, { timeZone: "UTC", period: "week", weekStart });
    return { start: week.start, end: offset === 0 ? end : `${week.through}T23:59:59.999Z` };
}

const TIME_WITH_ZONE = /^\d{4}-\d{2}-\d{2}[Tt ].*(?:[Zz]|[+-]\d{2}:?\d{2})$/;

function resolveBound(raw: string, edge: "start" | "end", clock: AccountClock): string | undefined {
    const period = periodName(raw);
    if (period) return namedPeriod(period, clock)[edge];
    const bound = resolveInstant(clock.now, raw, edge);
    return bound && TIME_WITH_ZONE.test(raw.trim()) ? onClock(new Date(bound), clock.timeZone).toISOString() : bound;
}

/** The range of a report. Without a clock it only checks the input, so that a wrong one costs no request. */
function resolveRange(opts: RangeOpts, clock = utcClock()): ReportRange {
    const period = periodName(opts.period ?? "this_month");
    if (!period) {
        throw new UsageError(
            `Unknown --period "${opts.period}". Provide one of: ${REPORT_PERIODS.join(", ")}.`,
        );
    }
    const { start, end } = namedPeriod(period, clock);
    const dateRangeStart = opts.from ? resolveBound(opts.from, "start", clock) : start;
    if (!dateRangeStart)
        throw new UsageError(
            `--from "${opts.from}" is not a valid date, ISO timestamp, or period; provide YYYY-MM-DD, an ISO timestamp, or a period name.`,
        );
    const dateRangeEnd = opts.to ? resolveBound(opts.to, "end", clock) : end;
    if (!dateRangeEnd)
        throw new UsageError(
            `--to "${opts.to}" is not a valid date, ISO timestamp, or period; provide YYYY-MM-DD, an ISO timestamp, or a period name.`,
        );
    return { dateRangeStart, dateRangeEnd, timeZone: clock.timeZone };
}

/** Attendance takes whole days only, so a period that runs until now ends with today, and N days back from now are N days with today. */
function resolveWholeDays(opts: RangeOpts, clock: AccountClock): ReportRange {
    const lastMoment = "T23:59:59.999Z";
    const range = resolveRange(opts, { ...clock, now: new Date(clock.now.toISOString().slice(0, 10) + lastMoment) });
    if (!range.dateRangeStart.endsWith(lastMoment)) return range;
    return { ...range, dateRangeStart: new Date(Date.parse(range.dateRangeStart) + 1).toISOString() };
}

function weeklyInputs(opts: RangeOpts) {
    return { from: inspectWeeklyInput(opts.from, "--from"), to: inspectWeeklyInput(opts.to, "--to") };
}

function resolveWeeklyRange(opts: RangeOpts, clock: AccountClock): ReportRange {
    const { from, to } = weeklyInputs(opts);
    const { timeZone, ...resolved } = resolveRange(opts, clock);
    const given = ({ raw }: WeeklyInput) =>
        raw.endsWith("Z") ? onClock(new Date(raw.toUpperCase()), timeZone).toISOString().slice(0, 19) + raw.slice(19) : raw;
    const dateRangeStart =
        from === undefined
            ? resolved.dateRangeStart
            : from.dateOnly
              ? `${from.raw}T00:00:00.000Z`
              : given(from);
    let dateRangeEnd = to === undefined ? resolved.dateRangeEnd : given(to);
    if (to?.dateOnly === true) {
        const exclusive = `${to.raw}T00:00:00.000Z`;
        const inclusive = `${to.raw}T23:59:59.999Z`;
        dateRangeEnd = isExactWeeklyRange(dateRangeStart, exclusive) ? exclusive : inclusive;
    }
    if (!isExactWeeklyRange(dateRangeStart, dateRangeEnd)) {
        throw new UsageError(
            `Weekly reports require one exact seven-day interval in ${timeZone} (exclusive next-midnight end or inclusive final-day 23:59:59 end). Provide the first and the last day as --from and --to, or use --period last_week.`,
        );
    }
    // Clockify counts an entry that starts at the eighth midnight (live-attendance-more.json rows 59 to 61), so the week ends before it.
    if (parseWeeklyDateTime(dateRangeEnd)?.nanosOfDay === 0) {
        dateRangeEnd = new Date(Date.parse(dateRangeEnd.slice(0, 10)) - 1).toISOString();
    }
    return { dateRangeStart, dateRangeEnd, timeZone };
}

interface WeeklyInput {
    raw: string;
    dateOnly: boolean;
}

function inspectWeeklyInput(
    raw: string | undefined,
    option: "--from" | "--to",
): WeeklyInput | undefined {
    if (raw === undefined) return undefined;
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        throw new UsageError(
            `${option} must not be empty; provide YYYY-MM-DD, a full-seconds weekly timestamp, or a period name.`,
        );
    }
    if (isDateOnly(trimmed)) {
        if (parseWeeklyDateTime(`${trimmed}T00:00:00`) === undefined) {
            throw invalidWeeklyInput(option, raw);
        }
        return { raw: trimmed, dateOnly: true };
    }
    if (!/^\d{4}-\d{2}-\d{2}/u.test(trimmed)) return undefined;
    const parsed = parseWeeklyDateTime(trimmed);
    if (parsed !== undefined) return { raw: trimmed, dateOnly: false };
    throw invalidWeeklyInput(option, raw);
}

function isDateOnly(value: string): boolean {
    return /^\d{4}-\d{2}-\d{2}$/u.test(value);
}

function invalidWeeklyInput(option: "--from" | "--to", raw: string): Error {
    return new UsageError(
        `${option} "${raw}" is not a valid date, full-seconds weekly timestamp, or period; use YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS[.fffffffff][Z].`,
    );
}

function idFilter(ids: string[]): { ids: string[]; contains: "CONTAINS" } {
    return { ids, contains: "CONTAINS" };
}

type SummaryGroup = Parameters<typeof summaryFilter>[0][number];
const SUMMARY_GROUPS = [
    "CLIENT",
    "PROJECT",
    "USER",
    "WEEK",
    "DATE",
    "MONTH",
    "TIMEENTRY",
    "TASK",
    "TAG",
] as const satisfies readonly SummaryGroup[];

function parseSummaryGroups(raw: unknown): SummaryGroup[] {
    const groups = String(raw)
        .split(",")
        .map((group) => group.trim().toUpperCase())
        .filter(Boolean);
    if (groups.length === 0 || groups.length > 3) {
        throw new UsageError(
            `--groups must contain between one and three summary groups; provide 1-3 of: ${SUMMARY_GROUPS.join(", ")}.`,
        );
    }
    const unknown = groups.find(
        (group) => !SUMMARY_GROUPS.includes(group as (typeof SUMMARY_GROUPS)[number]),
    );
    if (unknown) {
        throw new UsageError(
            `Unknown summary group: ${unknown}. Provide one of: ${SUMMARY_GROUPS.join(", ")}.`,
        );
    }
    return groups as SummaryGroup[];
}

type WeeklyGroup = Parameters<typeof weeklyFilter>[0];
type WeeklySubgroup = Parameters<typeof weeklyFilter>[1];

function parseWeeklyGroup(raw: unknown): WeeklyGroup {
    const group = String(raw).toUpperCase();
    if (group !== "USER" && group !== "PROJECT") {
        throw new UsageError("Unknown --group for the weekly report. Provide one of: USER, PROJECT.");
    }
    return group;
}

function parseWeeklySubgroup(raw: unknown): WeeklySubgroup {
    const subgroup = String(raw).toUpperCase();
    if (subgroup !== "TIME") {
        throw new UsageError("Unknown --subgroup for the weekly report. Provide one of: TIME.");
    }
    return subgroup;
}

const PERIOD_HELP = `Named period in your Clockify time zone: ${REPORT_PERIODS.join(", ")} (default this_month).`;
const FROM_HELP =
    "Range start: a date (YYYY-MM-DD), day or period in your Clockify time zone, or a timestamp, where Z or an offset counts; overrides --period.";
const WEEKLY_TO_HELP = "The last day of the week (YYYY-MM-DD), or the first instant after it. The date seven days after --from means its midnight, so that day is not in the report.";
const TO_HELP = "Range end, in the same forms; a date includes that day; overrides --period.";

function optionalTimeViewMode(opts: { timeViewMode?: unknown }): ClockifyApi.TimeViewMode | undefined {
    return opts.timeViewMode === undefined ? undefined : parseTimeViewMode(opts.timeViewMode);
}

export const registerReportsCommand: Registrar = (program, services) => {
    const reports = program.command("reports").description("Run Clockify reports (read-only).");

    leafCommand(reports, "summary", "read")
        .description("Summary report totals over a date range, grouped per --groups.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 reports summary --period this_month\n" +
                "  $ clk115 reports summary --from 2026-06-01 --to 2026-06-30 --groups PROJECT,TASK\n" +
                UNITS_HELP,
        )
        .option("--period <p>", PERIOD_HELP)
        .option("--from <date>", FROM_HELP)
        .option("--to <date>", TO_HELP)
        .option(
            "--groups <list>",
            "Comma-separated summary groups (e.g. PROJECT,TASK,CLIENT).",
            "PROJECT",
        )
        .option("--billable", "Only billable time.", false)
        .option("--project <name|id...>", "Scope to one or more project names or ids.")
        .option("--client <name|id...>", "Scope to one or more client names or ids.")
        .option("--time-view-mode <mode>", TIME_VIEW_MODE_HELP)
        .action(async function (this: Command, opts) {
            resolveRange(opts);
            const groups = parseSummaryGroups(opts.groups);
            const timeViewMode = optionalTimeViewMode(opts);
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.SummaryReportsRequest = {
                workspaceId,
                ...resolveRange(opts, await accountClock(client, output)),
                summaryFilter: summaryFilter(groups),
            };
            if (timeViewMode !== undefined) req.timeViewMode = timeViewMode;
            if (opts.billable) req.billable = true;
            if (Array.isArray(opts.project) && opts.project.length > 0) {
                const ids = await Promise.all(
                    opts.project.map((p: string) => resolveProjectId(client, workspaceId, p)),
                );
                req.projects = idFilter(ids);
            }
            if (Array.isArray(opts.client) && opts.client.length > 0) {
                const ids = await Promise.all(
                    opts.client.map((c: string) => resolveClientId(client, workspaceId, c)),
                );
                req.clients = idFilter(ids);
            }
            const { data, amountsHidden } = await runTimeReport(req, (sent) => client.reports.summary(sent));
            if (amountsHidden) printWarning(AMOUNTS_HIDDEN, output);
            printReport(data, ["groupOne"], output, (rows) => summaryRows(rows, groups));
        });

    leafCommand(reports, "detailed", "read")
        .description("Detailed report listing individual time entries over a date range.")
        .addHelpText(
            "after",
            "\nExamples:\n" + "  $ clk115 reports detailed --period this_week\n" + UNITS_HELP,
        )
        .option("--period <p>", PERIOD_HELP)
        .option("--from <date>", FROM_HELP)
        .option("--to <date>", TO_HELP)
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--page-size <n>", `Entries per page (max ${MAX_REPORT_PAGE_SIZE}).`, parseIntArg, DEFAULT_REPORT_PAGE_SIZE)
        .option("--time-view-mode <mode>", TIME_VIEW_MODE_HELP)
        .action(async function (this: Command, opts) {
            resolveRange(opts);
            const timeViewMode = optionalTimeViewMode(opts);
            const { client, workspaceId, output } = await resolveContext(this, services);
            const { page } = opts as { page: number };
            const pageSize = clampPageSize(opts.pageSize, MAX_REPORT_PAGE_SIZE);
            const req: ClockifyApi.DetailedReportsRequest = {
                workspaceId,
                ...resolveRange(opts, await accountClock(client, output)),
                detailedFilter: detailedFilter({
                    page,
                    pageSize,
                }),
                ...(timeViewMode !== undefined ? { timeViewMode } : {}),
            };
            const { data, amountsHidden } = await runTimeReport(req, (sent) => client.reports.detailed(sent));
            if (amountsHidden) printWarning(AMOUNTS_HIDDEN, output);
            const entries = printReport(data, ["timeentries", "timeEntries"], output, detailedRows);
            warnFullPage(entries.length, { page, size: pageSize, noun: "entries" }, output);
        });

    leafCommand(reports, "weekly", "read")
        .description("Weekly report for one exact seven-day interval.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 reports weekly\n" + UNITS_HELP)
        .option("--period <p>", "Named period (default last_week).", "last_week")
        .option("--from <date>", FROM_HELP)
        .option("--to <date>", WEEKLY_TO_HELP)
        .option("--group <group>", "Top grouping: USER or PROJECT.", "USER")
        .option("--subgroup <subgroup>", "Subgrouping (TIME).", "TIME")
        .option("--time-view-mode <mode>", TIME_VIEW_MODE_HELP)
        .action(async function (this: Command, opts) {
            weeklyInputs(opts);
            resolveRange(opts);
            const timeViewMode = optionalTimeViewMode(opts);
            const filter = weeklyFilter(parseWeeklyGroup(opts.group), parseWeeklySubgroup(opts.subgroup));
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.WeeklyReportsRequest = {
                workspaceId,
                ...resolveWeeklyRange(opts, await accountClock(client, output)),
                weeklyFilter: filter,
                ...(timeViewMode !== undefined ? { timeViewMode } : {}),
            };
            const { data, amountsHidden } = await runTimeReport(req, (sent) => client.reports.weekly(sent));
            if (amountsHidden) printWarning(AMOUNTS_HIDDEN, output);
            printReport(data, ["groupOne"], output, (rows) => weeklyRows(rows, filter.group));
        });

    leafCommand(reports, "attendance", "read")
        .description("Attendance report of clock-in/out activity over a date range.")
        .addHelpText(
            "after",
            "\nExamples:\n" + "  $ clk115 reports attendance --period this_month\n",
        )
        .option("--period <p>", PERIOD_HELP)
        .option("--from <date>", FROM_HELP)
        .option("--to <date>", TO_HELP)
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--page-size <n>", `Rows per page, one for each person and day (default ${DEFAULT_REPORT_PAGE_SIZE}, max ${MAX_PAGE_SIZE}).`, parseIntArg, DEFAULT_REPORT_PAGE_SIZE)
        .option("--time-view-mode <mode>", TIME_VIEW_MODE_HELP)
        .action(async function (this: Command, opts) {
            resolveRange(opts);
            const timeViewMode = optionalTimeViewMode(opts);
            const { client, workspaceId, output } = await resolveContext(this, services);
            const { page } = opts as { page: number };
            const pageSize = clampPageSize(opts.pageSize);
            const req: ClockifyApi.AttendanceReportsRequest = {
                workspaceId,
                ...resolveWholeDays(opts, await accountClock(client, output)),
                attendanceFilter: { page, pageSize },
                ...(timeViewMode !== undefined ? { timeViewMode } : {}),
            };
            const data = await client.reports.attendance(req);
            const days = printReport(data, ["groupOne", "entities"], output, (rows) => rows as OutputRecord[]);
            warnFullPage(days.length, { page, size: pageSize, noun: "rows" }, output);
        });
};
