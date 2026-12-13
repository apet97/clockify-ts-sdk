import { resolveInstant, startOfDayIn } from "../dates.js";

import type { UnbrandedNumber, UnbrandedString } from "./domain-brand.js";
import type { DurationSeconds } from "./domain-duration.js";
import { parseDurationSeconds } from "./duration.js";
import { localWallClock, wallClockFormatter } from "./wall-clock.js";

const DAY_MS = 86_400_000;

export interface WorkIntervalInput {
    readonly duration: DurationSeconds | UnbrandedNumber | UnbrandedString;
    readonly date?: string;
    readonly time?: string;
    readonly timeZone?: string;
    readonly start?: string;
}

function iso(ms: number): string {
    const date = new Date(ms);
    const year = date.getUTCFullYear();
    if (!(year >= 0 && year <= 9999)) throw new RangeError("Work interval is outside the four-digit year range.");
    return date.toISOString();
}

/** A timezone-qualified ISO instant, checked before Date can normalize an invalid day. */
export function explicitInstant(value: string): string {
    const grammar = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3}0*)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;
    const resolved = typeof value === "string" && grammar.test(value)
        ? resolveInstant(new Date(0), value, "start", "strict")
        : undefined;
    if (!resolved) throw new RangeError("Use an ISO timestamp with Z or an explicit UTC offset and at most millisecond precision.");
    return iso(Date.parse(resolved));
}

function localStart(day: string, time: string | undefined, timeZone: string): number {
    const format = wallClockFormatter(timeZone);
    const first = Date.parse(startOfDayIn(day, timeZone));
    const midnight = Date.parse(day);
    if (Math.floor(localWallClock(format, first) / DAY_MS) !== midnight / DAY_MS) {
        throw new RangeError("This calendar day does not exist in the specified time zone.");
    }
    if (time === undefined) return first;
    if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(time)) {
        throw new RangeError("Use HH:mm or HH:mm:ss for local time.");
    }
    // Try offsets on either side of a transition, including changes smaller or larger than an hour.
    // A skipped local time has no matching instant. A repeated time has two, and needs an explicit offset.
    const wall = Date.parse(`${day}T${time}Z`);
    const candidates = new Set<number>();
    for (const probe of [wall - DAY_MS, wall, wall + DAY_MS]) {
        const offset = localWallClock(format, probe) - probe;
        const instant = wall - offset;
        if (localWallClock(format, instant) === wall) candidates.add(instant);
    }
    if (candidates.size === 0) throw new RangeError("This local time does not exist in the specified time zone.");
    if (candidates.size > 1) throw new RangeError("Ambiguous local time. Pass start with an explicit UTC offset.");
    return [...candidates][0]!;
}

/** A duration alone ends now. An explicit start or a local date anchors the beginning instead. */
export function workInterval(input: WorkIntervalInput, now = new Date()): { start: string; end: string } {
    const { start, date, time, timeZone } = input;
    const elapsed = parseDurationSeconds(input.duration) * 1_000;
    if (time !== undefined && date === undefined) throw new RangeError("Local time requires a date.");
    if (date !== undefined && start !== undefined) throw new RangeError("Pass either date or start.");
    let from: number;
    if (date !== undefined) {
        if (typeof date !== "string") throw new TypeError("Expected a YYYY-MM-DD date.");
        if (typeof timeZone !== "string" || !/^[A-Za-z]/.test(timeZone)) {
            throw new RangeError("A local date requires an IANA timeZone.");
        }
        from = localStart(date, time, timeZone);
    } else {
        from = start === undefined ? now.getTime() - elapsed : Date.parse(explicitInstant(start));
    }
    return { start: iso(from), end: iso(from + elapsed) };
}
