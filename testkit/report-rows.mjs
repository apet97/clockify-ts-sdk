import { isDeepStrictEqual } from "node:util";

import { DETAILED_REPORT_MAX_PAGE_SIZE } from "./emulator-behavior.generated.mjs";
import { assertNever } from "./entry-shapes.mjs";

/** Highest detailed report page that the SDK and the local servers accept. */
export const maxReportPage = 2_147_483_647;
/** Largest detailed report page size: the observed claim generateDetailedReport.pageSize (1001 is refused). */
export const maxReportPageSize = DETAILED_REPORT_MAX_PAGE_SIZE;
/** Attendance page sizes above this were refused ("Maximum page size is 201"), measured in reports.json. */
export const maxAttendancePageSize = 201;
/** Detailed report page size when a request gives none. */
export const defaultReportPageSize = 50;

/** Workspace rounding rules whose report rounding was recorded, by profile name. */
export const roundingProfiles = new Map([
    ["nearest-10", { round: "Round to nearest", minutes: "10" }],
    ["nearest-15", { round: "Round to nearest", minutes: "15" }],
    ["up-15", { round: "Round up to", minutes: "15" }],
    ["down-15", { round: "Round down to", minutes: "15" }],
]);
const roundModes = new Map([["Round to nearest", Math.round], ["Round up to", Math.ceil], ["Round down to", Math.floor]]);

/** Round each report duration by a recorded workspace rule. Any other rule returns undefined. */
export function reportRounder(round) {
    if (![...roundingProfiles.values()].some((profile) => isDeepStrictEqual(profile, round))) return;
    const step = Number(round.minutes) * 60, mode = roundModes.get(round.round);
    return (seconds) => mode(seconds / step) * step;
}

/** The instant of a wall-clock time in a zone, and whether a clock change skips that time. */
function wallClock(text, timeZone) {
    const wall = Date.parse(String(text).replace(/(?:Z|[+-]\d{2}:?\d{2})$/i, "") + "Z");
    let instant = wall;
    for (let pass = 0; pass < 2; pass += 1) instant = wall - zoneOffsetMs(instant, timeZone);
    if (instant + zoneOffsetMs(instant, timeZone) === wall) return { instant, skipped: false };
    // With the offset before the change, as in utcDigitsIn, unless that leaves the day: a skipped midnight is the first instant of its day, and a
    // skipped last second (America/Nuuk) is not in the next one.
    const day = 86_400_000, [before, after] = [-day, day].map(shift => wall - zoneOffsetMs(wall + shift, timeZone));
    return { instant: Math.floor((before + zoneOffsetMs(before, timeZone)) / day) === Math.floor(wall / day) ? before : after, skipped: true };
}

/** Read a report range bound as wall-clock time in the request time zone. Clockify ignores its trailing Z. */
export const wallClockInstant = (text, timeZone) => wallClock(text, timeZone).instant;
/** Whether the zone skips this wall-clock time. No recording has a report bound at such a time. */
export const skippedTime = (text, timeZone) => wallClock(text, timeZone).skipped;

/**
 * The instant whose wall-clock time in timeZone has the UTC digits of `instant`, as the time-entry list reads a
 * bound. Where the zone skips that wall-clock time or has it twice, Clockify read it with the UTC offset in force
 * before the clock change (time-entry-list-bound-edges-2026-12-21). Undefined when the zone is unknown.
 */
function utcDigitsIn(instant, timeZone) {
    if (!Number.isFinite(instant)) return;
    try {
        // No zone is more than 14 hours from UTC, so a day before the digits is before a clock change at them.
        const [before, after] = [-86_400_000, 86_400_000].map(day => instant - zoneOffsetMs(instant + day, timeZone));
        const exists = candidate => candidate + zoneOffsetMs(candidate, timeZone) === instant;
        return exists(before) || !exists(after) ? before : after;
    } catch {
        return;
    }
}

/** No time zone is more than 14 hours from UTC. */
const maxZoneOffsetMs = 14 * 3_600_000;

/**
 * The rows that the time-entry list of one user returns for `start` and `end`, in the order given.
 * lists-readonly-20261218021147869 and time-entry-list-caller-zone-2026-12-21: Clockify read each bound, sent with Z or
 * any offset, as the wall-clock time of its UTC instant in the caller's time zone, for the caller's own list and for
 * another user's. The listed user's zone had no effect. time-entry-list-bound-edges-2026-12-21: an entry that starts
 * exactly on `start` is in the list, and one that starts exactly on `end` is not.
 * probe-entry-list-bounds: get-week-before replaces both bounds with the seven times 24 hours before its instant.
 * Answers `{ rows }`, or `{ refused: [reason, parameter] }` when a bound has no reading, or when the caller's zone
 * is not known and an entry starts near a bound.
 */
export function entriesInListWindow(rows, { start, end, "get-week-before": before }, callerZone) {
    const known = typeof callerZone === "string";
    const read = (value) => known ? utcDigitsIn(Date.parse(value), callerZone) : Date.parse(value);
    const upper = before || end ? read(before || end) : Infinity;
    const lower = before ? upper - 7 * 86_400_000 : start ? read(start) : -Infinity;
    if (lower === undefined || upper === undefined) {
        return { refused: utcDigitsIn(0, callerZone) === undefined ?
            ["The twin cannot read a time bound in the time zone " + callerZone + " of the seeded caller.", "seed.users"] :
            ["The twin reads a time bound only when it is an instant.", "query." + (before ? "get-week-before" : lower === undefined ? "start" : "end")] };
    }
    const startOf = (row) => Date.parse(row.timeInterval.start);
    if (!known && rows.some(row => Math.min(Math.abs(startOf(row) - lower), Math.abs(startOf(row) - upper)) <= maxZoneOffsetMs)) {
        return { refused: ["An entry starts within 14 hours of a time bound. The twin then needs the time zone of the seeded caller.", "seed.users"] };
    }
    return { rows: rows.filter(row => lower <= startOf(row) && startOf(row) < upper) };
}

/**
 * Whether a report's filter with a list of tags takes an entry with these tag IDs, as report-surface-detailed.json rows 80 to 85 show it: an entry with
 * the excluded tag and another one stays, unless containedInTimeentry excludes it. Undefined for another value of containedInTimeentry.
 */
export function tagTest({ ids, contains, containedInTimeentry }) {
    const any = (tags) => tags.some((id) => ids.includes(id));
    switch (containedInTimeentry) {
        case undefined: case null: return contains === "DOES_NOT_CONTAIN" ? (tags) => !tags.length || tags.some((id) => !ids.includes(id)) : any;
        case "CONTAINS": return any;
        case "CONTAINS_ONLY": return (tags) => tags.length === ids.length && tags.every((id) => ids.includes(id));
        case "DOES_NOT_CONTAIN": return (tags) => !any(tags);
        default: return undefined;
    }
}

/** Milliseconds that a time zone is ahead of UTC at an instant. */
export function zoneOffsetMs(instant, timeZone) {
    const format = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    const part = Object.fromEntries(format.formatToParts(new Date(instant)).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second) - Math.floor(instant / 1000) * 1000;
}

/**
 * Price one finished row as recorded reports do: hours times each USD rate, unrounded cost and
 * profit, and a whole display amount. HIDE_AMOUNT keeps the earned value for weekly day totals.
 */
export function reportAmounts(seconds, billable, hourlyRate, costRate, measure) {
    const hours = seconds / 3600;
    const income = billable ? hours * hourlyRate : 0, costAmount = hours * costRate, profitAmount = income - costAmount;
    const shown = (value, rate) => ({
        value, fields: { amount: Math.round(value), ...(rate !== undefined && { rate }), costRate, costAmount, profitAmount },
    });
    switch (measure) {
        case "HIDE_AMOUNT": return { value: income, fields: {} };
        case "EARNED": return shown(income, hourlyRate);
        case "COST": return shown(costAmount, costRate);
        case "PROFIT": return shown(profitAmount);
        default: return assertNever(measure);
    }
}

const sum = (rows, part) => rows.reduce((total, row) => total + part(row), 0);
/**
 * Amounts per currency in workspace order, each currency priced separately and never converted.
 * A row without its own currency belongs to the first (default) one.
 */
function byCurrency(rows, codes, round) {
    return codes.filter(code => rows.some(row => (row.currency ?? codes[0]) === code)).map(code => ({
        currency: code, amount: round(sum(rows.filter(row => (row.currency ?? codes[0]) === code), (row) => row.value)),
    }));
}
const list = currency => Array.isArray(currency) ? currency : [currency];

/**
 * Total priced rows, or null when no row matches. Recordings show one USD currency and a USD+EUR
 * workspace: each currency is priced separately, the scalar total adds them without conversion and
 * numOfCurrencies counts the workspace currencies.
 */
export function reportTotals(rows, measure, currency = "USD") {
    if (!rows.length) return null;
    const codes = list(currency);
    const hidden = measure === "HIDE_AMOUNT", value = sum(rows, (row) => row.value);
    return {
        totalTime: sum(rows, (row) => row.seconds),
        totalBillableTime: measure === "EARNED" ? sum(rows, (row) => (row.billable ? row.seconds : 0)) : 0,
        entriesCount: rows.length,
        amounts: hidden ? [] : [{ type: measure, value, amountByCurrency: byCurrency(rows, codes, Math.round) }],
        numOfCurrencies: codes.length, totalAmount: hidden ? 0 : value,
        totalAmountByCurrency: hidden ? {} : byCurrency(rows, codes, (x) => x),
    };
}

/** Total priced rows for one report group: whole display amounts beside the unrounded amount. */
export function reportGroup(rows, measure, currency = "USD") {
    const value = sum(rows, (row) => row.value), shown = Math.round(value);
    return {
        duration: sum(rows, (row) => row.seconds),
        ...(measure === "HIDE_AMOUNT" ? { amounts: [] } :
            { amounts: [{ type: measure, value: shown, amountByCurrency: byCurrency(rows, list(currency), Math.round) }], amount: value }),
    };
}
