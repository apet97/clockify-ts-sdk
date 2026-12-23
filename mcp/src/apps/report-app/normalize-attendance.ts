import { attendanceTimes } from "@apet97/clockify115-sdk/reports";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";

import { isRecord, REPORTS_APP_MODEL_VERSION } from "./constants.js";
import {
    BUDGET_WARNINGS,
    createReportsAppBudget,
    fitReportsAppModel,
    noteReportsAppBudget,
    type ReportsAppBudget,
} from "./model-budget.js";
import {
    addFinite,
    CHART_ROW_LIMIT,
    displayText,
    finiteNumber,
    optionalText,
    REPORT_ROW_LIMIT,
    reportLimits,
    reportPaging,
    reportQuery,
    requiredReportsAppPaging,
} from "./model-shared.js";
import type {
    AttendanceAggregates,
    AttendanceChartRow,
    AttendanceRow,
    ReportsAppModelV1,
    ReportsAppPagedInput,
} from "./model-types.js";

export function normalizeAttendanceReport(
    data: ClockifyApi.AttendanceReportResponse,
    input: ReportsAppPagedInput,
): ReportsAppModelV1 {
    const budget = createReportsAppBudget();
    const sourceRows = data.entities ?? [];
    const appPaging = requiredReportsAppPaging(input);
    const pageRows = sourceRows.slice(0, REPORT_ROW_LIMIT);
    const rows = pageRows.map((row) => attendanceRow(row, budget));
    if (sourceRows.length > rows.length) noteReportsAppBudget(budget, BUDGET_WARNINGS.rows);
    const totals = attendanceTotals(data.totals);
    const model: ReportsAppModelV1 = {
        version: REPORTS_APP_MODEL_VERSION,
        sourceTool: "clockify_reports_attendance",
        kind: "attendance",
        query: reportQuery({ ...input, ...appPaging }, budget),
        totals: {
            durationSeconds: finiteNumber(totals.totalDuration),
            billableSeconds: null,
            entriesCount: null,
            amounts: [],
            overtimeSeconds: finiteNumber(totals.overtime),
        },
        limits: reportLimits(rows.length, null),
        warnings: [],
        view: {
            kind: "attendance",
            rows,
            aggregates: attendanceAggregates(pageRows),
            chart: attendanceChart(pageRows, budget),
            paging: reportPaging(appPaging.page, appPaging.pageSize, rows.length, finiteNumber(totals.entriesCount)),
        },
    };
    return fitReportsAppModel(model, budget);
}

/** The totals of the whole report: one object in every recording, a list with that object in the SDK's type. */
function attendanceTotals(value: unknown): Partial<Record<"totalDuration" | "overtime" | "entriesCount", number>> {
    const totals: unknown = Array.isArray(value) ? value[0] : value;
    return isRecord(totals) ? totals : {};
}

function attendanceRow(
    row: ClockifyApi.AttendanceDto,
    budget: ReportsAppBudget,
): AttendanceRow {
    const { startTime, endTime } = attendanceTimes(row);
    return {
        userId: optionalText(row.userId, budget),
        userName: displayText(row.userName, budget, "(unnamed)"),
        date: optionalText(row.date, budget),
        startTime: optionalText(startTime, budget),
        endTime: optionalText(endTime, budget),
        workSeconds: finiteNumber(row.totalDuration),
        breakSeconds: finiteNumber(row.break),
        capacitySeconds: finiteNumber(row.capacity),
        remainingSeconds: finiteNumber(row.remainingCapacity),
        overtimeSeconds: finiteNumber(row.overtime),
        timeOffSeconds: finiteNumber(row.timeOff),
        running: row.hasRunningEntry === true,
    };
}

function attendanceAggregates(rows: ClockifyApi.AttendanceDto[]): AttendanceAggregates {
    return {
        users: new Set(rows.flatMap((row) => (row.userId ? [row.userId] : []))).size,
        workSeconds: sumNumbers(rows.map((row) => row.totalDuration)),
        breakSeconds: sumNumbers(rows.map((row) => row.break)),
        overtimeSeconds: sumNumbers(rows.map((row) => row.overtime)),
        timeOffSeconds: sumNumbers(rows.map((row) => row.timeOff)),
        runningEntries: rows.filter((row) => row.hasRunningEntry === true).length,
    };
}

function sumNumbers(values: Array<number | null | undefined>): number {
    return values.reduce<number>((total, value) => addFinite(total, finiteNumber(value) ?? 0), 0);
}

function attendanceChart(
    rows: ClockifyApi.AttendanceDto[],
    budget: ReportsAppBudget,
): AttendanceChartRow[] {
    const byUser = new Map<
        string,
        { userId: string | null; label: string; workSeconds: number; overtimeSeconds: number }
    >();
    for (const row of rows) {
        const userId = optionalText(row.userId, budget);
        const label = displayText(row.userName, budget, "(unnamed)");
        const key = userId ?? label;
        const current = byUser.get(key) ?? {
            userId,
            label,
            workSeconds: 0,
            overtimeSeconds: 0,
        };
        current.workSeconds = addFinite(current.workSeconds, finiteNumber(row.totalDuration) ?? 0);
        current.overtimeSeconds = addFinite(current.overtimeSeconds, finiteNumber(row.overtime) ?? 0);
        byUser.set(key, current);
    }
    const sorted = [...byUser.values()].sort(
        (left, right) => right.workSeconds - left.workSeconds,
    );
    if (sorted.length > CHART_ROW_LIMIT) {
        noteReportsAppBudget(budget, BUDGET_WARNINGS.chart);
    }
    return sorted.slice(0, CHART_ROW_LIMIT);
}
