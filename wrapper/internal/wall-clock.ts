/** Making a formatter costs far more than using it. A caller can name any zone, so the number that is kept has a limit. */
const MAX_FORMATTERS = 64;
const formatters = new Map<string, Intl.DateTimeFormat>();

export function wallClockFormatter(timeZone: string): Intl.DateTimeFormat {
    // Without a zone, Intl takes the one of this computer. The type rules that out; a JavaScript caller can still leave it out.
    if (typeof timeZone !== "string" || timeZone === "") throw new RangeError(`timeZone: ${JSON.stringify(timeZone)} is not an IANA time zone`);
    const kept = formatters.get(timeZone);
    if (kept) return kept;
    const format = new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        era: "short",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
    });
    if (formatters.size >= MAX_FORMATTERS) formatters.delete(formatters.keys().next().value!);
    formatters.set(timeZone, format);
    return format;
}

/** The local date and time at an instant, in milliseconds as if it were UTC: the instant plus the zone's offset. */
export function localWallClock(format: Intl.DateTimeFormat, instant: number): number {
    const parts = format.formatToParts(new Date(instant));
    const part = (type: string) => parts.find((item) => item.type === type)?.value;
    const year = Number(part("year"));
    const wallClock = new Date(0);
    wallClock.setUTCFullYear(part("era") === "BC" ? 1 - year : year, Number(part("month")) - 1, Number(part("day")));
    wallClock.setUTCHours(Number(part("hour")), Number(part("minute")), Number(part("second")), ((instant % 1000) + 1000) % 1000);
    return wallClock.getTime();
}
