
import type { Context } from "../client.js";
import { InvalidToolArguments } from "../result.js";

/** A date and time with Z or a numeric offset. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:[zZ]|[+-]\d{2}:?\d{2})$/;

/** False for 2026-04-31, which Date.parse turns into 1 May. A text that is no date at all is left to the other checks. */
function isRealDay(value: string): boolean {
    const day = value.slice(0, 10), ms = Date.parse(`${day}T00:00:00Z`);
    return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) === day;
}

/** The milliseconds of an instant. A time without a zone is refused: here it would mean the zone of this machine. */
export function instantMs(name: string, value: string): number {
    if (!isRealDay(value)) throw new InvalidToolArguments(`invalid ${name} ${JSON.stringify(value)}: ${value.slice(0, 10)} is not in the calendar`);
    const ms = INSTANT.test(value) ? Date.parse(value) : Number.NaN;
    if (Number.isNaN(ms)) {
        throw new InvalidToolArguments(
            `invalid ${name} ${JSON.stringify(value)}: not a valid ISO 8601 timestamp with Z or an offset, such as 2026-06-01T00:00:00Z`,
        );
    }
    return ms;
}

/** Refuses a bound that is not an instant. Clockify answers 400 to it, and after a write that reads as if it could have been applied. */
export function checkBounds(bounds: { start?: string | undefined; end?: string | undefined }): void {
    if (bounds.start) instantMs("start", bounds.start);
    if (bounds.end) instantMs("end", bounds.end);
}

/**
 * The start and end of finished work of a given length. One bound gives the other, and without a bound the work ends
 * now. When both bounds are given, the length must agree with them: a value that is dropped without a word books other
 * hours than the caller asked for.
 */
export function workedInterval(
    { start, end }: { start?: string | undefined; end?: string | undefined },
    seconds: number,
    lengthName: string,
): { start: string; end: string } {
    const iso = (ms: number) => new Date(ms).toISOString();
    if (!start) {
        const until = end ? instantMs("end", end) : Date.now();
        return { start: iso(until - seconds * 1000), end: end || iso(until) };
    }
    const from = instantMs("start", start);
    if (!end) return { start, end: iso(from + seconds * 1000) };
    const between = (instantMs("end", end) - from) / 1000;
    // The length is in whole seconds, so it cannot name a part of a second between the bounds.
    if (Math.abs(between - seconds) >= 1) {
        throw new InvalidToolArguments(
            `start ${start}, end ${end} and ${lengthName} ${seconds} do not agree: start to end is ${between} seconds. Give two of the three.`,
        );
    }
    return { start, end };
}

const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/;

function offsetIn(timeZone: string, ms: number): string {
    const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(ms).find(({ type }) => type === "timeZoneName")?.value;
    return name?.replace("GMT", "") || "+00:00";
}

/**
 * Refuses a time without a zone and gives it back in the zone of the account. "9 to 11" is the clock of the person, and
 * a caller who only reads "with Z or an offset" adds the Z, which books the hours of another place.
 */
export async function refuseLocalTimes(ctx: Context, args: Readonly<Record<string, unknown>>): Promise<void> {
    const local = ["start", "end", "start_after", "start_before"].filter((name) => LOCAL_TIME.test(String(args[name])) && isRealDay(String(args[name])) && !Number.isNaN(Date.parse(`${String(args[name])}Z`)));
    if (local.length === 0) return;
    const calendar = await ctx.calendar?.();
    if (!calendar || calendar.fallback || calendar.unknownZone) return;
    const { timeZone } = calendar;
    const meant = local.map((name) => {
        const value = String(args[name]), clock = Date.parse(`${value}Z`);
        const before = Date.parse(value + offsetIn(timeZone, clock));
        return `${name}: ${JSON.stringify(value + offsetIn(timeZone, before))}`;
    });
    const given = local.map((name) => `${name} ${JSON.stringify(args[name])}`).join(" and ");
    throw new InvalidToolArguments(`invalid ${given}: send a time with Z or an offset. The account's zone is ${timeZone}. If you mean the clock there, send ${meant.join(", ")}.`);
}
