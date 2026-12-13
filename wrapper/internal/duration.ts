const scale = { d: 86_400, h: 3_600, m: 60, s: 1 } as const;

function wholeSeconds(seconds: number): number {
    if (!Number.isSafeInteger(seconds) || seconds <= 0) {
        throw new RangeError("Duration must be a positive, safe whole number of seconds.");
    }
    return seconds;
}

/**
 * Numbers are seconds. Text requires units, for example "1h 30m" or "PT1H30M".
 * A fraction on the last component must give whole seconds. A day is 86,400 elapsed seconds.
 */
export function parseDurationSeconds(value: number | string): number {
    if (typeof value === "number") return wholeSeconds(value);
    if (typeof value !== "string") throw new TypeError("Expected seconds or a duration string.");
    const text = value.trim().toLowerCase();
    const iso = text.startsWith("pt");
    const token = iso ? /(\d+)(?:\.(\d{1,9}))?([hms])/y : /(\d+)(?:\.(\d{1,9}))?\s*([dhms])\s*/y;
    let index = iso ? 2 : 0;
    let previous = Infinity;
    let total = 0;
    while (index < text.length) {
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
    }
    return wholeSeconds(total);
}
