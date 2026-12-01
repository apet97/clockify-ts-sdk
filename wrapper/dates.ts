const DAY_MS = 86_400_000;

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const MONTHS = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
];

function isRealDay(day: string): boolean {
    const ms = Date.parse(`${day}T00:00:00Z`);
    return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

function addDays(isoDay: string, days: number): string {
    return new Date(Date.parse(`${isoDay}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function buildDay(year: number, monthIndex: number, day: number): string | undefined {
    const yyyy = String(year).padStart(4, "0");
    const mm = String(monthIndex + 1).padStart(2, "0");
    const dd = String(day).padStart(2, "0");
    const literal = `${yyyy}-${mm}-${dd}`;
    return isRealDay(literal) ? literal : undefined;
}

function parseMonthNameDay(now: Date, raw: string): string | undefined {
    const m = raw.match(/^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?$/) ?? raw.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)\.?$/);
    if (!m) return undefined;
    const [word, dayStr] = /^\d/.test(m[1] ?? "") ? [m[2] ?? "", m[1] ?? ""] : [m[1] ?? "", m[2] ?? ""];
    const monthIndex = MONTHS.findIndex((name) => name === word || name.startsWith(word));
    if (monthIndex < 0 || word.length < 3) return undefined;
    return buildDay(now.getUTCFullYear(), monthIndex, Number(dayStr));
}

export function resolveRelativeDay(now: Date, args: { date?: string; dayOffset?: number }): string | undefined {
    const today = now.toISOString().slice(0, 10);
    const raw = args.date?.trim().toLowerCase();
    const literal = raw?.match(
        /^(\d{4}-\d{2}-\d{2})(?:[t ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:z|[+-](\d{2}):?(\d{2}))?)?$/,
    );
    if (literal) {
        const day = literal[1] ?? "";
        const [, , hour, minute, second, offsetHour, offsetMinute] = literal;
        const inRange = (part: string | undefined, max: number) => part === undefined || Number(part) <= max;
        const realTime =
            inRange(hour, 23) && inRange(minute, 59) && inRange(second, 59) && inRange(offsetHour, 23) && inRange(offsetMinute, 59);
        return realTime && isRealDay(day) ? day : undefined;
    }
    if (raw !== undefined && /^\d{4}-\d{2}-\d{2}/.test(raw)) return undefined;
    if (args.dayOffset !== undefined) {
        if (!Number.isInteger(args.dayOffset)) return undefined;
        const ms = Date.parse(`${today}T00:00:00.000Z`) + args.dayOffset * DAY_MS;
        if (!(ms >= -62_167_219_200_000 && ms <= 253_402_214_400_000)) return undefined;
        return new Date(ms).toISOString().slice(0, 10);
    }
    if (!raw) return today;
    if (raw === "today" || raw === "now") return today;
    if (raw === "yesterday") return addDays(today, -1);
    if (raw === "tomorrow") return addDays(today, 1);
    const weekday = raw.match(/^(?:(this|next|last|previous)\s+)?([a-z]+)$/);
    if (weekday) {
        const target = WEEKDAYS.indexOf(weekday[2] ?? "");
        if (target >= 0) {
            const current = now.getUTCDay();
            if (weekday[1] === "last" || weekday[1] === "previous") {
                return addDays(today, -(((current - target + 7) % 7) || 7));
            }
            const ahead = (target - current + 7) % 7;
            return addDays(today, weekday[1] === "next" ? ahead || 7 : ahead);
        }
    }
    const monthDay = parseMonthNameDay(now, raw);
    if (monthDay !== undefined) return monthDay;
    return undefined;
}

export const REPORT_PERIODS = [
    "today",
    "yesterday",
    "this_week",
    "last_week",
    "this_month",
    "last_month",
    "last_7_days",
    "last_30_days",
    "this_quarter",
    "last_quarter",
    "this_year",
    "last_year",
    "next_week",
    "next_month",
    "next_quarter",
    "next_year",
] as const;

export type ReportPeriod = (typeof REPORT_PERIODS)[number];

export function resolvePeriod(now: Date, period: ReportPeriod): { dateRangeStart: string; dateRangeEnd: string } {
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth();
    const d = now.getUTCDate();
    const startOf = (yy: number, mm: number, dd: number): Date => {
        const date = new Date(0);
        date.setUTCFullYear(yy, mm, dd);
        return date;
    };
    const endOf = (yy: number, mm: number, dd: number): Date => {
        const date = startOf(yy, mm, dd);
        date.setUTCHours(23, 59, 59, 999);
        return date;
    };
    const range = (s: Date, e: Date) => ({ dateRangeStart: s.toISOString(), dateRangeEnd: e.toISOString() });
    const lastDayOf = (yy: number, mm: number): number => startOf(yy, mm + 1, 0).getUTCDate();
    const dow = (now.getUTCDay() + 6) % 7;
    const qStart = Math.floor(m / 3) * 3;

    switch (period) {
        case "today":
            return range(startOf(y, m, d), endOf(y, m, d));
        case "yesterday": {
            const yd = new Date(startOf(y, m, d).getTime() - DAY_MS);
            return range(
                startOf(yd.getUTCFullYear(), yd.getUTCMonth(), yd.getUTCDate()),
                endOf(yd.getUTCFullYear(), yd.getUTCMonth(), yd.getUTCDate()),
            );
        }
        case "this_week": {
            const ws = new Date(startOf(y, m, d).getTime() - dow * DAY_MS);
            return range(startOf(ws.getUTCFullYear(), ws.getUTCMonth(), ws.getUTCDate()), now);
        }
        case "last_week": {
            const ws = new Date(startOf(y, m, d).getTime() - (dow + 7) * DAY_MS);
            const we = new Date(ws.getTime() + 6 * DAY_MS);
            return range(
                startOf(ws.getUTCFullYear(), ws.getUTCMonth(), ws.getUTCDate()),
                endOf(we.getUTCFullYear(), we.getUTCMonth(), we.getUTCDate()),
            );
        }
        case "this_month":
            return range(startOf(y, m, 1), now);
        case "last_month": {
            const yy = m === 0 ? y - 1 : y;
            const mm = m === 0 ? 11 : m - 1;
            return range(startOf(yy, mm, 1), endOf(yy, mm, lastDayOf(yy, mm)));
        }
        case "last_7_days":
            return range(new Date(now.getTime() - 7 * DAY_MS), now);
        case "last_30_days":
            return range(new Date(now.getTime() - 30 * DAY_MS), now);
        case "this_quarter":
            return range(startOf(y, qStart, 1), now);
        case "last_quarter": {
            let qm = qStart - 3;
            let qy = y;
            if (qm < 0) {
                qm += 12;
                qy -= 1;
            }
            return range(startOf(qy, qm, 1), endOf(qy, qm + 2, lastDayOf(qy, qm + 2)));
        }
        case "this_year":
            return range(startOf(y, 0, 1), now);
        case "last_year":
            return range(startOf(y - 1, 0, 1), endOf(y - 1, 11, 31));
        case "next_week": {
            const ws = new Date(startOf(y, m, d).getTime() + (7 - dow) * DAY_MS);
            const we = new Date(ws.getTime() + 6 * DAY_MS);
            return range(
                startOf(ws.getUTCFullYear(), ws.getUTCMonth(), ws.getUTCDate()),
                endOf(we.getUTCFullYear(), we.getUTCMonth(), we.getUTCDate()),
            );
        }
        case "next_month": {
            const yy = m === 11 ? y + 1 : y;
            const mm = m === 11 ? 0 : m + 1;
            return range(startOf(yy, mm, 1), endOf(yy, mm, lastDayOf(yy, mm)));
        }
        case "next_quarter": {
            let qm = qStart + 3;
            let qy = y;
            if (qm > 11) {
                qm -= 12;
                qy += 1;
            }
            return range(startOf(qy, qm, 1), endOf(qy, qm + 2, lastDayOf(qy, qm + 2)));
        }
        case "next_year":
            return range(startOf(y + 1, 0, 1), endOf(y + 1, 11, 31));
    }
}

export function resolveInstant(
    now: Date, raw: string, edge: "start" | "end", grammar: "compatible" | "strict" = "compatible",
): string | undefined {
    const trimmed = raw.trim().replace(/^(\d{4}-\d{2}-\d{2}) /, "$1T");
    if (/^\d{4}-\d{2}-\d{2}[Tt]/.test(trimmed)) {
        const valid = grammar === "strict"
            ? resolveRelativeDay(now, { date: trimmed }) !== undefined
            : isRealDay(trimmed.slice(0, 10));
        if (!valid) return undefined;
        const hasZone = /[zZ]$/.test(trimmed) || /[+-]\d{2}:?\d{2}$/.test(trimmed);
        const parsed = Date.parse(hasZone ? trimmed : `${trimmed}Z`);
        return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
    }
    const day = resolveRelativeDay(now, { date: trimmed });
    if (day !== undefined) return edge === "start" ? `${day}T00:00:00.000Z` : `${day}T23:59:59.999Z`;
    const periodKey = trimmed.toLowerCase().replace(/[\s-]+/g, "_");
    if ((REPORT_PERIODS as readonly string[]).includes(periodKey)) {
        const range = resolvePeriod(now, periodKey as ReportPeriod);
        return edge === "start" ? range.dateRangeStart : range.dateRangeEnd;
    }
    return undefined;
}

export interface WeeklyDateTime {
    readonly raw: string;
    readonly day: number;
    readonly nanosOfDay: number;
}

const WEEKLY_DAY_NANOS = 86_400_000_000_000;
const WEEKLY_LAST_SECOND_NANOS = WEEKLY_DAY_NANOS - 1_000_000_000;
const WEEKLY_DATE_TIME_MAX_LENGTH = 30;
const WEEKLY_DATE_TIME =
    /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z)?$/u;

export function parseWeeklyDateTime(value: unknown): WeeklyDateTime | undefined {
    if (
        typeof value !== "string" ||
        value.length === 0 ||
        value.length > WEEKLY_DATE_TIME_MAX_LENGTH
    ) {
        return undefined;
    }
    const match = WEEKLY_DATE_TIME.exec(value);
    if (match === null) return undefined;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const date = Number(match[3]);
    const parsedDay = new Date(0);
    parsedDay.setUTCFullYear(year, month - 1, date);
    parsedDay.setUTCHours(0, 0, 0, 0);
    if (
        Number.isNaN(parsedDay.getTime()) ||
        parsedDay.getUTCFullYear() !== year ||
        parsedDay.getUTCMonth() !== month - 1 ||
        parsedDay.getUTCDate() !== date
    ) {
        return undefined;
    }

    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    if (hour > 23 || minute > 59 || second > 59) return undefined;

    const fraction = match[7] ?? "";
    const fractionNanos = Number(fraction.padEnd(9, "0"));
    return {
        raw: value,
        day: Math.trunc(parsedDay.getTime() / DAY_MS),
        nanosOfDay: ((hour * 60 + minute) * 60 + second) * 1_000_000_000 + fractionNanos,
    };
}

export function isExactWeeklyRange(startValue: unknown, endValue: unknown): boolean {
    const start = parseWeeklyDateTime(startValue);
    const end = parseWeeklyDateTime(endValue);
    if (start === undefined || end === undefined) return false;
    const dayDelta = end.day - start.day;
    return (
        (dayDelta === 7 && start.nanosOfDay === 0 && end.nanosOfDay === 0) ||
        (dayDelta === 6 &&
            start.nanosOfDay === 0 &&
            end.nanosOfDay >= WEEKLY_LAST_SECOND_NANOS &&
            end.nanosOfDay < WEEKLY_DAY_NANOS)
    );
}
