const scale = { d: 86_400, h: 3_600, m: 60, s: 1 } as const;

export function wholeSeconds(seconds: unknown, minimum: 0 | 1): number {
    if (typeof seconds !== "number") throw new TypeError("Expected seconds as a number.");
    if (!Number.isSafeInteger(seconds) || seconds < minimum) {
        throw new RangeError(minimum === 1
            ? "Duration must be a positive, safe whole number of seconds."
            : "Duration must be a nonnegative, safe whole number of seconds.");
    }
    return seconds + 0; // Normalize negative zero.
}

/**
 * Numbers are seconds. Text requires units, for example "1h 30m" or "PT1H30M".
 * A fraction on the last component must give whole seconds. A day is 86,400 elapsed seconds.
 * Work intents require positive durations. Pass minimum 0 for totals.
 */
export function parseDurationSeconds(value: unknown, minimum: 0 | 1 = 1): number {
    if (typeof value === "number") return wholeSeconds(value, minimum);
    if (typeof value !== "string") throw new TypeError("Expected seconds or a duration string.");
    const text = value.trim().toLowerCase();
    const iso = text.startsWith("pt");
    const token = iso ? /(\d+)(?:\.(\d{1,9}))?([hms])/y : /(\d+)(?:\.(\d{1,9}))?\s*([dhms])\s*/y;
    let index = iso ? 2 : 0;
    let previous = Infinity;
    let total = 0;
    // Even a zero total needs at least one unit. Empty text and bare PT must fail.
    do {
        token.lastIndex = index;
        const match = token.exec(text);
        if (!match) throw new RangeError('Invalid duration. Use seconds, "1h 30m" or "PT1H30M".');
        index = token.lastIndex;
        const unit = scale[match[3] as keyof typeof scale];
        const fraction = match[2] ?? "";
        if (unit >= previous || (fraction && index !== text.length)) {
            throw new RangeError("Use descending units once each and put a fraction on the last unit only.");
        }
        // Multiply the fractional digits before dividing. Even nine digits times 86,400 is a safe integer.
        const extra = Number(fraction) * unit / 10 ** fraction.length;
        if (!Number.isInteger(extra)) throw new RangeError("Duration must resolve to whole seconds.");
        total += Number(match[1]) * unit + extra;
        previous = unit;
    } while (index < text.length);
    return wholeSeconds(total, minimum);
}
