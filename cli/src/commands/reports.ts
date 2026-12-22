import { policy } from "@apet97/clockify115-sdk/behavior";
import {
    REPORT_PERIODS,
    isExactWeeklyRange,
    parseWeeklyDateTime,
    type ReportPeriod,
    resolveInstant,
    resolvePeriod,
} from "@apet97/clockify115-sdk/dates";
import { detailedFilter, runTimeReport, summaryFilter, weeklyFilter } from "@apet97/clockify115-sdk/reports";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { printData, printObject, printWarning, type OutputOptions } from "../output.js";

import { clampPageSize, parseIntArg, parseTimeViewMode, resolveContext, TIME_VIEW_MODE_HELP } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import { resolveClientId, resolveProjectId } from "./resolve-refs.js";
import type { Registrar } from "./types.js";

const DEFAULT_REPORT_PAGE_SIZE = policy.paging.reportDefault;
const MAX_REPORT_PAGE_SIZE = policy.paging.reportCap;

const AMOUNTS_HIDDEN =
    'This role may not see amounts ("View hourly rates and amounts", Workspace settings > Roles & permissions), so the report was run without them. The time totals cover the time entries this user is allowed to see, with the amounts left out. The billable time of such a report is 0 whatever was tracked.';

function printReport(report: unknown, lists: readonly string[], output: OutputOptions): readonly unknown[] {
    const answer = (report ?? { totals: [] }) as Record<string, unknown>;
    const isReport = ["totals", ...lists].some((list) => Array.isArray(answer[list]));
    const rows = lists.map((list) => answer[list]).find((list) => Array.isArray(list) && list.length > 0) as unknown[] | undefined;
    if (output.mode === "csv" && isReport) printData(rows ?? [], output);
    else printObject(report, output);
    return rows ?? [];
}

interface RangeOpts {
    period?: string;
    from?: string;
    to?: string;
}

function resolveRange(opts: RangeOpts): { dateRangeStart: string; dateRangeEnd: string } {
    const now = new Date();
    const periodInput = (opts.period ?? "this_month")
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_");
    if (!(REPORT_PERIODS as readonly string[]).includes(periodInput)) {
        throw new UsageError(
            `Unknown --period "${opts.period}". Provide one of: ${REPORT_PERIODS.join(", ")}.`,
        );
    }
    const range = resolvePeriod(now, periodInput as ReportPeriod);
    let { dateRangeStart, dateRangeEnd } = range;
    if (opts.from) {
        const start = resolveInstant(now, opts.from, "start");
        if (!start)
            throw new UsageError(
                `--from "${opts.from}" is not a valid date, ISO timestamp, or period; provide YYYY-MM-DD, an ISO timestamp, or a period name.`,
            );
        dateRangeStart = start;
    }
    if (opts.to) {
        const end = resolveInstant(now, opts.to, "end");
        if (!end)
            throw new UsageError(
                `--to "${opts.to}" is not a valid date, ISO timestamp, or period; provide YYYY-MM-DD, an ISO timestamp, or a period name.`,
            );
        dateRangeEnd = end;
    }
    return { dateRangeStart, dateRangeEnd };
}

function resolveWeeklyRange(opts: RangeOpts): { dateRangeStart: string; dateRangeEnd: string } {
    const parsedFrom = inspectWeeklyInput(opts.from, "--from");
    const parsedTo = inspectWeeklyInput(opts.to, "--to");
    const resolved = resolveRange(opts);
    const dateRangeStart =
        parsedFrom === undefined
            ? resolved.dateRangeStart
            : parsedFrom.dateOnly
              ? `${parsedFrom.raw}T00:00:00.000Z`
              : parsedFrom.raw;
    let dateRangeEnd = parsedTo === undefined ? resolved.dateRangeEnd : parsedTo.raw;
    if (parsedTo?.dateOnly === true) {
        const exclusive = `${parsedTo.raw}T00:00:00.000Z`;
        const inclusive = `${parsedTo.raw}T23:59:59.999Z`;
        dateRangeEnd = isExactWeeklyRange(dateRangeStart, exclusive) ? exclusive : inclusive;
    }
    if (!isExactWeeklyRange(dateRangeStart, dateRangeEnd)) {
        throw new UsageError(
            "Weekly reports require one exact seven-day interval (exclusive next-midnight end or inclusive final-day 23:59:59 end). Provide --from and --to for one Monday-Sunday window or use --period last_week.",
        );
    }
    return { dateRangeStart, dateRangeEnd };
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

const PERIOD_HELP = `Named period: ${REPORT_PERIODS.join(", ")} (default this_month).`;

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
                "  $ clk115 reports summary --from 2026-06-01 --to 2026-06-30 --groups PROJECT,TASK\n",
        )
        .option("--period <p>", PERIOD_HELP)
        .option("--from <date>", "Range start (YYYY-MM-DD, ISO, or a period); overrides --period.")
        .option("--to <date>", "Range end (YYYY-MM-DD, ISO, or a period); overrides --period.")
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
            const { dateRangeStart, dateRangeEnd } = resolveRange(opts);
            const groups = parseSummaryGroups(opts.groups);
            const timeViewMode = optionalTimeViewMode(opts);
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.SummaryReportsRequest = {
                workspaceId,
                dateRangeStart,
                dateRangeEnd,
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
            printReport(data, ["groupOne"], output);
        });

    leafCommand(reports, "detailed", "read")
        .description("Detailed report listing individual time entries over a date range.")
        .addHelpText(
            "after",
            "\nExamples:\n" + "  $ clk115 reports detailed --period this_week\n",
        )
        .option("--period <p>", PERIOD_HELP)
        .option("--from <date>", "Range start; overrides --period.")
        .option("--to <date>", "Range end; overrides --period.")
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--page-size <n>", `Entries per page (max ${MAX_REPORT_PAGE_SIZE}).`, parseIntArg, DEFAULT_REPORT_PAGE_SIZE)
        .option("--time-view-mode <mode>", TIME_VIEW_MODE_HELP)
        .action(async function (this: Command, opts) {
            const timeViewMode = optionalTimeViewMode(opts);
            const { client, workspaceId, output } = await resolveContext(this, services);
            const { dateRangeStart, dateRangeEnd } = resolveRange(opts);
            const { page } = opts as { page: number };
            const pageSize = clampPageSize(opts.pageSize, MAX_REPORT_PAGE_SIZE);
            const req: ClockifyApi.DetailedReportsRequest = {
                workspaceId,
                dateRangeStart,
                dateRangeEnd,
                detailedFilter: detailedFilter({
                    page,
                    pageSize,
                }),
                ...(timeViewMode !== undefined ? { timeViewMode } : {}),
            };
            const { data, amountsHidden } = await runTimeReport(req, (sent) => client.reports.detailed(sent));
            if (amountsHidden) printWarning(AMOUNTS_HIDDEN, output);
            const entries = printReport(data, ["timeentries", "timeEntries"], output);
            if (entries.length >= pageSize) {
                printWarning(`Page ${page} is full (${entries.length} entries). Read on with --page ${page + 1}.`, output);
            }
        });

    leafCommand(reports, "weekly", "read")
        .description("Weekly report for one exact seven-day interval.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 reports weekly\n")
        .option("--period <p>", "Named period (default last_week).", "last_week")
        .option("--from <date>", "Range start; overrides --period.")
        .option("--to <date>", "Range end; overrides --period.")
        .option("--group <group>", "Top grouping: USER or PROJECT.", "USER")
        .option("--subgroup <subgroup>", "Subgrouping (TIME).", "TIME")
        .option("--time-view-mode <mode>", TIME_VIEW_MODE_HELP)
        .action(async function (this: Command, opts) {
            const { dateRangeStart, dateRangeEnd } = resolveWeeklyRange(opts);
            const timeViewMode = optionalTimeViewMode(opts);
            const filter = weeklyFilter(parseWeeklyGroup(opts.group), parseWeeklySubgroup(opts.subgroup));
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.WeeklyReportsRequest = {
                workspaceId,
                dateRangeStart,
                dateRangeEnd,
                weeklyFilter: filter,
                ...(timeViewMode !== undefined ? { timeViewMode } : {}),
            };
            const { data, amountsHidden } = await runTimeReport(req, (sent) => client.reports.weekly(sent));
            if (amountsHidden) printWarning(AMOUNTS_HIDDEN, output);
            printReport(data, ["groupOne"], output);
        });

    leafCommand(reports, "attendance", "read")
        .description("Attendance report of clock-in/out activity over a date range.")
        .addHelpText(
            "after",
            "\nExamples:\n" + "  $ clk115 reports attendance --period this_month\n",
        )
        .option("--period <p>", PERIOD_HELP)
        .option("--from <date>", "Range start; overrides --period.")
        .option("--to <date>", "Range end; overrides --period.")
        .option("--time-view-mode <mode>", TIME_VIEW_MODE_HELP)
        .action(async function (this: Command, opts) {
            const timeViewMode = optionalTimeViewMode(opts);
            const { client, workspaceId, output } = await resolveContext(this, services);
            const { dateRangeStart, dateRangeEnd } = resolveRange(opts);
            const req: ClockifyApi.AttendanceReportsRequest = {
                workspaceId,
                dateRangeStart,
                dateRangeEnd,
                attendanceFilter: {},
                ...(timeViewMode !== undefined ? { timeViewMode } : {}),
            };
            const data = await client.reports.attendance(req);
            printReport(data, ["groupOne", "entities"], output);
        });
};
