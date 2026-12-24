import { parseWeeklyDateTime } from "@apet97/clockify115-sdk/dates";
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
    appMoney,
    displayText,
    finiteNumber,
    optionalBoolean,
    groupId,
    optionalText,
    REPORT_ROW_LIMIT,
    reportLimits,
    reportQuery,
    reportTotals,
    rowMoney,
} from "./model-shared.js";
import type {
    ReportsAppBaseInput,
    ReportsAppModelV1,
    WeeklyDay,
    WeeklyRow,
} from "./model-types.js";

const USERS_WITHOUT_TIME_LIMIT = 25;
const WEEKLY_DAY_MS = 86_400_000;
const WEEKLY_DAY_SCAN_LIMIT = 2_048;
/** Day labels for a week whose start date could not be parsed. */
const PLACEHOLDER_DAY_KEYS: readonly string[] = Array.from(
    { length: 7 },
    (_, index) => `day-${index + 1}`,
);

export function normalizeWeeklyReport(
    data: ClockifyApi.WeeklyReportResponse,
    input: ReportsAppBaseInput & { group: "USER" | "PROJECT" },
): ReportsAppModelV1 {
    const budget = createReportsAppBudget();
    const sourceRows = requireArray<ClockifyApi.GroupOneDto>(
        data.groupOne,
        "groupOne",
        REPORT_ROW_LIMIT,
    );
    const sourceDays = requireArray<ClockifyApi.DailyTotalDto>(
        data.totalsByDay,
        "totalsByDay",
        WEEKLY_DAY_SCAN_LIMIT,
    );
    const { mixed, money } = appMoney(
        data.totals, sourceRows.slice(0, REPORT_ROW_LIMIT), reportTotals(data.totals, budget, input), budget, input,
    );
    const days = exactWeekDays(sourceDays, input.dateRangeStart, mixed, budget);
    const rows = sourceRows.slice(0, REPORT_ROW_LIMIT).map((group) => {
        assertGroup(group);
        return weeklyRow(
            group,
            days.map((day) => day.date),
            mixed,
            budget,
        );
    });
    if (sourceRows.length > rows.length) noteReportsAppBudget(budget, BUDGET_WARNINGS.rows);
    const sourceUsersWithoutTime = requireArray<ClockifyApi.UserDto>(
        data.usersWithoutTime,
        "usersWithoutTime",
        USERS_WITHOUT_TIME_LIMIT,
    );
    const usersWithoutTime = sourceUsersWithoutTime
        .slice(0, USERS_WITHOUT_TIME_LIMIT)
        .map((user) => {
            assertRecord(user, "usersWithoutTime");
            return {
                id: optionalText(user.id, budget),
                name: displayText(user.name, budget),
                email: displayText(user.email, budget),
            };
        });
    if (sourceUsersWithoutTime.length > usersWithoutTime.length) {
        noteReportsAppBudget(budget, BUDGET_WARNINGS.usersWithoutTime);
    }
    const model: ReportsAppModelV1 = {
        version: REPORTS_APP_MODEL_VERSION,
        sourceTool: "clockify_reports_weekly",
        kind: "weekly",
        query: reportQuery(input, budget),
        ...money,
        limits: reportLimits(rows.length, sourceRows.length),
        view: {
            kind: "weekly",
            group: input.group,
            days,
            rows,
            usersWithoutTime,
            decimalFormat: optionalBoolean(data.decimalFormat),
            trackTimeDownToSeconds: optionalBoolean(data.trackTimeDownToSeconds),
        },
    };
    return fitReportsAppModel(model, budget);
}

function weeklyRow(
    group: ClockifyApi.GroupOneDto,
    dates: string[],
    mixed: boolean,
    budget: ReportsAppBudget,
): WeeklyRow {
    const sourceDays = new Map<string, WeeklyDay>();
    const requestedDates = new Set(dates);
    let ignoredDays = 0;
    const rawDays: unknown = group.days;
    if (rawDays !== undefined && !Array.isArray(rawDays)) {
        ignoredDays = 1;
    } else {
        const days = rawDays ?? [];
        const scanCount = Math.min(days.length, WEEKLY_DAY_SCAN_LIMIT);
        ignoredDays += days.length - scanCount;
        for (let index = 0; index < scanCount; index += 1) {
            const rawDay: unknown = days[index];
            if (!isRecord(rawDay)) {
                ignoredDays += 1;
                continue;
            }
            const day: ClockifyApi.DailyTotalDto = rawDay;
            const key = dateKey(typeof rawDay.date === "string" ? rawDay.date : undefined);
            if (key === "" || !requestedDates.has(key)) {
                ignoredDays += 1;
                continue;
            }
            if (sourceDays.has(key)) ignoredDays += 1;
            sourceDays.set(key, weeklyDay(day, key, mixed));
        }
    }
    if (ignoredDays > 0) noteReportsAppBudget(budget, BUDGET_WARNINGS.weeklyDays);
    const below = childSeconds(group);
    return {
        id: groupId(group, budget),
        label: displayText(group.name, budget, "(unnamed)"),
        clientName: optionalText(group.clientName, budget),
        durationSeconds: finiteNumber(group.duration),
        ...rowMoney(group, mixed),
        days: dates.map((date) => {
            const day = sourceDays.get(dateKey(date)) ?? { date, durationSeconds: null, amount: null };
            return { ...day, durationSeconds: below.get(date) ?? day.durationSeconds };
        }),
    };
}

/**
 * The seconds of each day in the children of a group. In the days of the group itself, Clockify gives 0 for a day whose time
 * has no amount (report-surface-summary-weekly.json rows 125 and 128).
 */
function childSeconds(group: ClockifyApi.GroupOneDto): Map<string, number> {
    const seconds = new Map<string, number>();
    const children: unknown[] = group.children ?? [];
    for (const child of children) {
        for (const day of isRecord(child) && Array.isArray(child.days) ? child.days.filter(isRecord) : []) {
            const date = dateKey(typeof day.date === "string" ? day.date : undefined);
            seconds.set(date, (seconds.get(date) ?? 0) + (typeof day.duration === "number" ? day.duration : 0));
        }
    }
    return seconds;
}

function weeklyDay(day: ClockifyApi.DailyTotalDto, canonicalDate: string, mixed: boolean): WeeklyDay {
    return {
        date: canonicalDate,
        durationSeconds: finiteNumber(day.duration),
        ...rowMoney(day, mixed),
    };
}

function exactWeekDays(
    days: ClockifyApi.DailyTotalDto[],
    rangeStart: string,
    mixed: boolean,
    budget: ReportsAppBudget,
): WeeklyDay[] {
    const dates = sevenDateKeys(rangeStart);
    const requestedDates = new Set(dates);
    const byDate = new Map<string, WeeklyDay>();
    const scanCount = Math.min(days.length, WEEKLY_DAY_SCAN_LIMIT);
    let ignored = days.length - scanCount;
    for (let index = 0; index < scanCount; index += 1) {
        const day = days[index];
        assertRecord(day, "totalsByDay");
        const key = dateKey(typeof day.date === "string" ? day.date : undefined);
        if (!requestedDates.has(key)) {
            ignored += 1;
            continue;
        }
        if (byDate.has(key)) ignored += 1;
        byDate.set(key, weeklyDay(day, key, mixed));
    }
    if (ignored > 0) noteReportsAppBudget(budget, BUDGET_WARNINGS.weeklyDays);
    return dates.map((date) => byDate.get(date) ?? { date, durationSeconds: null, amount: null });
}

function sevenDateKeys(rangeStart: string): readonly string[] {
    const parsed = parseWeeklyCalendarValue(rangeStart);
    if (parsed === undefined) return PLACEHOLDER_DAY_KEYS;
    const dates: string[] = [];
    for (let index = 0; index < 7; index += 1) {
        const value = new Date((parsed.day + index) * WEEKLY_DAY_MS).toISOString().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return PLACEHOLDER_DAY_KEYS;
        dates.push(value);
    }
    return dates;
}

function dateKey(value: string | undefined): string {
    const parsed = parseWeeklyCalendarValue(value);
    return parsed === undefined ? "" : parsed.raw.slice(0, 10);
}

function parseWeeklyCalendarValue(value: unknown) {
    if (typeof value !== "string") return undefined;
    const parsed = parseWeeklyDateTime(value);
    if (parsed !== undefined) return parsed;
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return undefined;
    return parseWeeklyDateTime(`${value}T00:00:00`);
}

function requireArray<T>(value: unknown, label: string, scanLimit: number): T[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
        throw new TypeError(`Weekly report ${label} must be an array.`);
    }
    const checkCount = Math.min(value.length, scanLimit);
    for (let index = 0; index < checkCount; index += 1) {
        if (!Object.hasOwn(value, index)) {
            throw new TypeError(`Weekly report ${label} must not contain sparse entries.`);
        }
    }
    return value as T[];
}

function assertRecord(value: unknown, label: string): asserts value is Record<string, unknown> {
    if (!isRecord(value)) {
        throw new TypeError(`Weekly report ${label} entries must be objects.`);
    }
}

function assertGroup(value: unknown): asserts value is ClockifyApi.GroupOneDto {
    assertRecord(value, "group");
    if (value.children !== undefined && !Array.isArray(value.children)) {
        throw new TypeError("Weekly report group children must be an array.");
    }
}
