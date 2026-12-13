import type { UnbrandedNumber, Unit } from "./domain-brand.js";
import { parseDurationSeconds, wholeSeconds } from "./duration.js";

export type DurationSeconds = Unit<"seconds">;

/** Validate a nonnegative safe integer of elapsed seconds, including zero for totals. */
export function durationSeconds(value: UnbrandedNumber): DurationSeconds {
    return wholeSeconds(value, 0) as DurationSeconds;
}

/** Parse numeric seconds or unit-bearing text such as "1h 30m", "PT1H30M" or "PT0S". */
export function parseDuration(input: unknown): DurationSeconds {
    return parseDurationSeconds(input, 0) as DurationSeconds;
}

/** Round to a positive multiple of seconds. Nearest ties go up. Unsafe results throw. */
export function roundDuration(
    value: DurationSeconds, increment: DurationSeconds, mode: "nearest" | "up" | "down" = "nearest",
): DurationSeconds {
    const seconds = wholeSeconds(value, 0);
    const step = wholeSeconds(increment, 1);
    if (!["nearest", "up", "down"].includes(mode)) throw new TypeError("Invalid duration rounding mode.");

    // Dividing first can turn a value just below the midpoint into a tie near MAX_SAFE_INTEGER.
    const remainder = seconds % step;
    const lower = seconds - remainder;
    const up = remainder > 0 && (mode === "up" || (mode === "nearest" && remainder >= step - remainder));
    return durationSeconds(up ? lower + step : lower);
}
