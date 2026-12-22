import { InvalidToolArguments } from "../result.js";

/** A date and time with Z or a numeric offset. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:[zZ]|[+-]\d{2}:?\d{2})$/;

/** The milliseconds of an instant. A time without a zone is refused: here it would mean the zone of this machine. */
export function instantMs(name: string, value: string): number {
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
