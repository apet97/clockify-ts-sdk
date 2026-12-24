import { dates as datePolicy } from "./generated/behavior-policy.js";
import { localWallClock, wallClockFormatter } from "./internal/wall-clock.js";
import { iterAll, type IterOptions } from "./iter.js";
import { DAYS_OF_WEEK, type ClockifyApi } from "./requests.js";
import type { Workspace } from "./scoped-client.js";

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
        if (!(ms >= EARLIEST_INSTANT && ms <= LATEST_INSTANT)) return undefined;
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

/**
 * A named period around `now` in UTC days, with weeks from Monday. For the days of a person use {@link localPeriod} with the
 * time zone and week start of that person.
 */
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
    const monday = d - ((now.getUTCDay() + 6) % 7);
    const qStart = Math.floor(m / 3) * 3;

    switch (period) {
        case "today":
            return range(startOf(y, m, d), endOf(y, m, d));
        case "yesterday":
            return range(startOf(y, m, d - 1), endOf(y, m, d - 1));
        case "this_week":
            return range(startOf(y, m, monday), now);
        case "last_week":
            return range(startOf(y, m, monday - 7), endOf(y, m, monday - 1));
        case "this_month":
            return range(startOf(y, m, 1), now);
        case "last_month":
            return range(startOf(y, m - 1, 1), endOf(y, m, 0));
        case "last_7_days":
            return range(new Date(now.getTime() - 7 * DAY_MS), now);
        case "last_30_days":
            return range(new Date(now.getTime() - 30 * DAY_MS), now);
        case "this_quarter":
            return range(startOf(y, qStart, 1), now);
        case "last_quarter":
            return range(startOf(y, qStart - 3, 1), endOf(y, qStart, 0));
        case "this_year":
            return range(startOf(y, 0, 1), now);
        case "last_year":
            return range(startOf(y - 1, 0, 1), endOf(y - 1, 11, 31));
        case "next_week":
            return range(startOf(y, m, monday + 7), endOf(y, m, monday + 13));
        case "next_month":
            return range(startOf(y, m + 1, 1), endOf(y, m + 2, 0));
        case "next_quarter":
            return range(startOf(y, qStart + 3, 1), endOf(y, qStart + 6, 0));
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

    const day = value.slice(0, 10);
    if (!isRealDay(day)) return undefined;

    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    if (hour > 23 || minute > 59 || second > 59) return undefined;

    const fraction = match[7] ?? "";
    const fractionNanos = Number(fraction.padEnd(9, "0"));
    return {
        raw: value,
        day: Date.parse(day) / DAY_MS,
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

/**
 * The instant (an ISO 8601 UTC string) at which a calendar day (YYYY-MM-DD) starts in an IANA time zone, such as
 * "2023-10-11T07:00:00.000Z" for 2023-10-11 in America/Los_Angeles: the earliest instant whose local date there is that
 * day, so the millisecond before it is on the day before. Where daylight saving skips midnight, as in America/Santiago
 * on 2023-09-03, that is the first instant after the skip (01:00 local); where midnight happens twice, the first one.
 * The limit: where a fall-back moves the local date back across midnight, as in Antarctica/Casey on 2010-03-05 (02:00
 * back to 23:00 the day before), the day is not one interval, and the result is the start of one of its parts (there,
 * the second).
 * Throws a RangeError for a day that is not in the calendar or a zone that does not exist.
 */
export function startOfDayIn(day: string, timeZone: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !isRealDay(day)) {
        throw new RangeError(`startOfDayIn: ${JSON.stringify(day)} is not a real YYYY-MM-DD day`);
    }
    const format = wallClockFormatter(timeZone);
    const midnight = Date.parse(`${day}T00:00:00.000Z`);
    const reached = (instant: number) => localWallClock(format, instant) >= midnight;
    let instant = midnight;
    for (let pass = 0; pass < OFFSET_CORRECTION_PASSES; pass += 1) instant = midnight - (localWallClock(format, instant) - instant);
    if (!reached(instant) || reached(instant - 1)) {
        let before = midnight - MIDNIGHT_SEARCH_BEFORE_MS;
        instant = midnight + MIDNIGHT_SEARCH_AFTER_MS;
        while (instant - before > 1) {
            const middle = before + Math.floor((instant - before) / 2);
            if (reached(middle)) instant = middle;
            else before = middle;
        }
    }
    return new Date(instant).toISOString();
}

const ENTRY_LIST_SLACK_MS = datePolicy.entryWindow;
const EARLIEST_INSTANT = new Date(0).setUTCFullYear(datePolicy.firstYear, 0, 1);
const LATEST_INSTANT = new Date(0).setUTCFullYear(datePolicy.lastYear + 1, 0, 1) - 1;
const MIDNIGHT_SEARCH_BEFORE_MS = datePolicy.midnightBefore;
const MIDNIGHT_SEARCH_AFTER_MS = datePolicy.midnightAfter;
const OFFSET_CORRECTION_PASSES = datePolicy.offsetCorrections;

/**
 * The `start` and `end` to send to the time-entry list (`timeEntries.listForUser`, GET
 * /workspaces/{workspaceId}/user/{userId}/time-entries) so that it returns every entry that starts in `window`, however
 * Clockify reads them. Measured on 2026-12-10 and 2026-12-21, it read them as wall-clock time in the caller's time zone
 * (for an add-on token, the installing user's), whoever the listed user is, and ignored the Z. So a bound could land up
 * to 14 hours from the instant sent (time zones run from UTC-12 to UTC+14). The bounds
 * are 14 hours wider on each side; the answer then holds extra entries, which {@link entryStartsIn} removes. A bound
 * finer than a millisecond moves out to the next whole one, so the list still covers it. Throws a RangeError for a bound
 * without `Z` or an offset, such as a plain date: it names no instant. Pass a {@link localPeriod} for the days of a user.
 */
export function entryListBounds(window: { start: string; end: string }): { start: string; end: string } {
    const bounds = { start: windowBound(window, "start"), end: windowBound(window, "end") };
    const widen = ({ ms, rest }: PreciseInstant, by: number) => {
        const outward = by > 0 && rest !== "" ? 1 : 0;
        return new Date(Math.min(LATEST_INSTANT, Math.max(EARLIEST_INSTANT, ms + outward + by))).toISOString();
    };
    return { start: widen(bounds.start, -ENTRY_LIST_SLACK_MS), end: widen(bounds.end, ENTRY_LIST_SLACK_MS) };
}

/**
 * Whether a time entry starts at or after `window.start` and before `window.end`. A bound left out does not limit.
 * Fractions of a second finer than a millisecond count. Throws a RangeError for a bound without `Z` or an offset.
 */
export function entryStartsIn(
    entry: { timeInterval?: { start?: string | null } | null },
    window: { start?: string; end?: string },
): boolean {
    const from = window.start === undefined ? undefined : windowBound(window, "start");
    const until = window.end === undefined ? undefined : windowBound(window, "end");
    const start = preciseInstant(entry.timeInterval?.start ?? "");
    if (Number.isNaN(start.ms)) return false;
    return (from === undefined || compareInstants(start, from) >= 0) && (until === undefined || compareInstants(start, until) < 0);
}

interface PreciseInstant {
    readonly ms: number;
    readonly rest: string;
}

/** A bound of an entry window. JavaScript reads a date as midnight UTC and a time without a zone in the zone of this computer. */
function windowBound(window: { readonly start?: string; readonly end?: string }, name: "start" | "end"): PreciseInstant {
    const value = window[name];
    const instant = typeof value === "string" && /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}.*(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(value) ? preciseInstant(value) : undefined;
    if (instant === undefined || Number.isNaN(instant.ms)) {
        throw new RangeError(
            `${name}: ${JSON.stringify(value)} is not an instant with Z or an offset. Pass instants, such as localPeriod(day, { timeZone, period })`,
        );
    }
    // Date.parse turns 2026-04-31 into 1 May.
    if (!isRealDay(value!.slice(0, 10))) throw new RangeError(`${name}: ${JSON.stringify(value)} names a day that is not in the calendar`);
    return instant;
}

/** Whether `window` ends at the instant it starts, so that no entry can start in it. Refuses one that ends before it starts. */
function isEmptyWindow(window: { readonly start: string; readonly end: string }): boolean {
    const length = compareInstants(windowBound(window, "end"), windowBound(window, "start"));
    if (length < 0) throw new RangeError(`end: ${JSON.stringify(window.end)} is before start ${JSON.stringify(window.start)}`);
    return length === 0;
}

function preciseInstant(value: string): PreciseInstant {
    const digits = /\.(\d+)(?=[zZ]?$|[+-]\d{2}:?\d{2}$)/.exec(value)?.[1] ?? "";
    let end = digits.length;
    while (digits[end - 1] === "0") end--;
    return {
        ms: Date.parse(digits.length > 3 ? value.replace(`.${digits}`, `.${digits.slice(0, 3)}`) : value),
        rest: digits.slice(3, end),
    };
}

function compareInstants(left: PreciseInstant, right: PreciseInstant): number {
    if (left.ms !== right.ms) return left.ms - right.ms;
    const width = Math.max(left.rest.length, right.rest.length);
    const a = left.rest.padEnd(width, "0");
    const b = right.rest.padEnd(width, "0");
    return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The local calendar day (YYYY-MM-DD) of an instant in an IANA time zone, such as "2026-11-09" for
 * "2026-11-10T03:00:00Z" in America/New_York. Use it for "today" in the user's zone: `dayIn(Date.now(), timeZone)`.
 * Throws a RangeError for an invalid instant or a zone that does not exist.
 */
export function dayIn(instant: string | number | Date, timeZone: string): string {
    const ms = instant instanceof Date ? instant.getTime() : typeof instant === "number" ? instant : Date.parse(instant);
    if (!Number.isFinite(ms)) throw new RangeError(`dayIn: ${JSON.stringify(String(instant))} is not an instant`);
    return new Date(localWallClock(wallClockFormatter(timeZone), ms)).toISOString().slice(0, 10);
}

/**
 * The instant (ISO 8601 UTC) at which a clock in an IANA time zone shows a local date and time (YYYY-MM-DDTHH:mm, with or
 * without seconds), such as "2026-12-01T16:00:00.000Z" for 2026-12-01T17:00 in Europe/Belgrade. Throws a RangeError for
 * another form, a day that is not in the calendar, a zone that does not exist, and for a time that daylight saving skips or
 * shows twice: then only the person knows which instant is meant.
 */
export function localInstant(local: string, timeZone: string): string {
    const [, day, time] = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)$/.exec(local) ?? [];
    if (day === undefined || !isRealDay(day)) throw new RangeError(`localInstant: ${JSON.stringify(local)} is not a real YYYY-MM-DDTHH:mm time`);
    const format = wallClockFormatter(timeZone);
    const wall = Date.parse(`${day}T${time}Z`);
    const instants = new Set<number>();
    for (const probe of [wall - DAY_MS, wall, wall + DAY_MS]) {
        const instant = wall - (localWallClock(format, probe) - probe);
        if (localWallClock(format, instant) === wall) instants.add(instant);
    }
    const [instant, another] = instants;
    if (instant === undefined) throw new RangeError(`This local time does not exist in ${timeZone}: the clock skips it.`);
    if (another !== undefined) throw new RangeError(`Ambiguous local time: the clock in ${timeZone} shows it twice. Give the instant with an explicit UTC offset.`);
    return new Date(instant).toISOString();
}

/** The kinds of local period that {@link localPeriod} builds. */
export type LocalPeriodKind = "day" | "week" | "month";

/**
 * Whole local calendar days in one time zone and the instants they cover. It is a report range
 * (`{ from, through, timeZone }`, for `reportQuery`) and an entry window (`{ start, end }`, for `entryListBounds`,
 * `entryStartsIn` and `entriesStartingIn`).
 */
export interface LocalPeriod {
    /** The first local day, YYYY-MM-DD. */
    readonly from: string;
    /** The last local day, YYYY-MM-DD, inclusive. */
    readonly through: string;
    readonly timeZone: string;
    /** The instant the first day starts in the zone (ISO 8601 UTC), inclusive. */
    readonly start: string;
    /** The instant the day after the last one starts in the zone (ISO 8601 UTC), exclusive. */
    readonly end: string;
}

/**
 * The local day, week or month that contains `day` (YYYY-MM-DD) in `timeZone`. A week starts on `weekStart`, default
 * MONDAY: pass the user's own setting, since Clockify lets each user choose it ({@link ApprovalPerson} says where to
 * read it). The instants come from {@link startOfDayIn}, so a day is 23 or 25 hours long across a daylight-saving
 * change. Throws a RangeError for a day that is not in the calendar, a zone that does not exist, an unknown period or an
 * unknown week start.
 */
export function localPeriod(
    day: string,
    options: { readonly timeZone: string; readonly period?: LocalPeriodKind; readonly weekStart?: ClockifyApi.DayOfWeek },
): LocalPeriod {
    const { timeZone, period = "day", weekStart = "MONDAY" } = options;
    startOfDayIn(day, timeZone);
    let from = day;
    let next = addDays(day, 1);
    if (period === "week") {
        from = addDays(day, -((daysAfterSunday(day) - weekStartAfterSunday(weekStart, "localPeriod") + 7) % 7));
        next = addDays(from, 7);
    } else if (period === "month") {
        from = `${day.slice(0, 8)}01`;
        const date = new Date(`${from}T00:00:00.000Z`);
        date.setUTCMonth(date.getUTCMonth() + 1);
        next = date.toISOString().slice(0, 10);
    } else if ((period as string) !== "day") {
        // The type rules this out; a JavaScript caller can still pass anything.
        throw new RangeError(`localPeriod: ${JSON.stringify(period)} is not day, week or month`);
    }
    return wholeDays(from, next, timeZone);
}

const daysAfterSunday = (day: string): number => new Date(`${day}T00:00:00.000Z`).getUTCDay();

/** How many days after a Sunday a week starts. DAYS_OF_WEEK starts on MONDAY. */
function weekStartAfterSunday(weekStart: ClockifyApi.DayOfWeek, caller: string): number {
    const first = DAYS_OF_WEEK.indexOf(weekStart);
    if (first < 0) throw new RangeError(`${caller}: ${JSON.stringify(weekStart)} is not a day of the week`);
    return (first + 1) % 7;
}

/** The local days from `from` up to, but not including, `next`. */
function wholeDays(from: string, next: string, timeZone: string): LocalPeriod {
    return { from, through: addDays(next, -1), timeZone, start: startOfDayIn(from, timeZone), end: startOfDayIn(next, timeZone) };
}

/**
 * The person that an approval request belongs to, with that person's own settings. The workspace's week start and time
 * zone do not count. Read them from `settings` of `users.getCurrentUser` (the caller), or, as an owner, an admin or an
 * add-on, `weekStart` from `memberProfiles.get`. `users.list` and `users.filterWorkspaceUsers` show MONDAY for everybody.
 */
export interface ApprovalPerson {
    readonly timeZone: string;
    readonly weekStart: ClockifyApi.DayOfWeek;
}

/** The local days that an approval request covers, and the value that asks Clockify for them. */
export interface ApprovalWindow extends LocalPeriod {
    /** The `periodStart` to send: the first day at 00:00 UTC. Do not send `start`, which can be the day before in UTC. */
    readonly periodStart: string;
}

const APPROVAL_PERIODS: readonly string[] = ["WEEKLY", "SEMI_MONTHLY", "MONTHLY"] satisfies ClockifyApi.ApprovalPeriod[];

/**
 * The approval period that holds `day` (YYYY-MM-DD, in the person's time zone): send its `periodStart`. WEEKLY is a week
 * from the person's `weekStart`, SEMI_MONTHLY the days 1 to 15 or 16 to the end of the month, MONTHLY the month.
 * All three are recorded (live-approval-weeks.json, live-approval-week-edges.json, live-approval-half-months.json and
 * live-approval-months.json). The 15th belongs to the first half of the month, although Clockify's settings page says
 * that the semi-monthly period repeats "on the 1st and 15th day of every month".
 * Throws a RangeError for a day, a time zone, a period or a week start that does not exist.
 */
export function approvalPeriod(day: string, person: ApprovalPerson, period: ClockifyApi.ApprovalPeriod = "WEEKLY"): ApprovalWindow {
    const { timeZone } = person;
    const month = localPeriod(day, { timeZone, period: "month" });
    // The type rules another value out; a JavaScript caller can still pass anything.
    if (!APPROVAL_PERIODS.includes(period)) throw new RangeError(`approvalPeriod: ${JSON.stringify(period)} is not ${APPROVAL_PERIODS.join(", ")}`);
    const second = `${month.from.slice(0, 8)}16`;
    const next = addDays(month.through, 1);
    let window: LocalPeriod;
    if (period === "WEEKLY") {
        const from = addDays(day, -((daysAfterSunday(day) - weekStartAfterSunday(person.weekStart, "approvalPeriod") + 7) % 7));
        window = wholeDays(from, addDays(from, 7), timeZone);
    } else if (period === "SEMI_MONTHLY") window = day < second ? wholeDays(month.from, second, timeZone) : wholeDays(second, next, timeZone);
    else window = month;
    return { ...window, periodStart: `${window.from}T00:00:00Z` };
}

/**
 * What Clockify covers for a `periodStart` on the UTC date `startDay` (YYYY-MM-DD). For WEEKLY this is not always the
 * week that holds the date: Clockify takes the Sunday on or before it, and from there the next day that is the person's
 * `weekStart`. So for a week from WEDNESDAY, a Sunday, a Monday and a Tuesday name the week that begins after them. All
 * 60 recorded weeks fit. A week from SUNDAY is not recorded: here it begins on that Sunday. A month or a half month is
 * the one that holds the date (32 recorded requests). For the errors, see {@link approvalPeriod}, which gives the `periodStart` of the period you want.
 */
export function coveredApprovalPeriod(startDay: string, person: ApprovalPerson, period: ClockifyApi.ApprovalPeriod = "WEEKLY"): ApprovalWindow {
    if (period !== "WEEKLY") return approvalPeriod(startDay, person, period);
    startOfDayIn(startDay, person.timeZone);
    const first = weekStartAfterSunday(person.weekStart, "coveredApprovalPeriod") - daysAfterSunday(startDay);
    return approvalPeriod(addDays(startDay, first), person);
}

/**
 * Every time entry of one user that starts in `window` (such as a {@link localPeriod}), running ones included (their
 * `timeInterval.end` is null). It lists `timeEntries.listForUser` with {@link entryListBounds} page by page and keeps
 * the rows {@link entryStartsIn} accepts, so the answer is exact however Clockify reads the bounds. Pass a scoped
 * client's or an add-on handler's `timeEntries`; an add-on handler declares `timeEntries.listForUser` in `uses`.
 * A page that may have lost rows ends the walk with an error, unless `onPartialPage` is given. Before the first request
 * it throws a RangeError for a bound without `Z` or an offset, such as a plain date, and for an `end` before `start`.
 * When both are the same instant, it yields nothing and sends nothing.
 */
export async function* entriesStartingIn(
    timeEntries: Pick<Workspace["timeEntries"], "listForUser">,
    userId: string,
    window: { readonly start: string; readonly end: string },
    options?: IterOptions,
): AsyncGenerator<ClockifyApi.TimeEntry, void, void> {
    if (isEmptyWindow(window)) return;
    const bounds = entryListBounds(window);
    let partial: number | undefined;
    const complete = () => {
        if (partial !== undefined) throw new Error(`Page ${partial} of the time entries of user ${userId} is incomplete.`);
    };
    for await (const entry of iterAll(
        (request: Parameters<typeof timeEntries.listForUser>[0]) => timeEntries.listForUser(request),
        { userId, ...bounds },
        { ...options, onPartialPage: options?.onPartialPage ?? (({ page }) => { partial ??= page; }) },
    )) {
        complete();
        if (entryStartsIn(entry, window)) yield entry;
    }
    complete();
}

/** What {@link entriesInPeriod} reads: whose entries, and of which period. */
export interface EntriesInPeriodRequest {
    /** The IDs of the users whose entries to read. A user listed twice is read once. */
    readonly users: readonly string[];
    /**
     * The period as two instants, such as a {@link localPeriod} (a user's local day, week or month) or any
     * `{ start, end }` with `Z` or an offset. An entry belongs to it when it starts at or after `start` and before `end`,
     * so `end` is the first instant after the period. A plain date and an `end` before `start` are refused with a RangeError.
     */
    readonly period: { readonly start: string; readonly end: string };
}

/**
 * Every time entry of the given users that starts in a period, running ones included. This is the way to read "the
 * entries of this day, week or month": on a scoped client it is `workspace.entries.inPeriod(...)`. Clockify reads the
 * `start` and `end` of `timeEntries.listForUser` as wall-clock time in the caller's time zone, so a window sent to that
 * list directly is shifted by the caller's UTC offset; this reads each user with {@link entriesStartingIn}, which is
 * exact in every zone. Entries come user by user, newest first within a user, each once. A page that may have lost
 * rows ends the walk with an error, unless `onPartialPage` is given.
 */
export async function* entriesInPeriod(
    timeEntries: Pick<Workspace["timeEntries"], "listForUser">,
    { users, period }: EntriesInPeriodRequest,
    options?: IterOptions,
): AsyncGenerator<ClockifyApi.TimeEntry, void, void> {
    if (isEmptyWindow(period)) return;
    const seen = new Set<string>();
    for (const userId of new Set(users)) {
        for await (const entry of entriesStartingIn(timeEntries, userId, period, options)) {
            if (seen.has(entry.id)) continue;
            seen.add(entry.id);
            yield entry;
        }
    }
}
