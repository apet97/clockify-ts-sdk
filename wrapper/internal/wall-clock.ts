export function wallClockFormatter(timeZone: string): Intl.DateTimeFormat {
    return new Intl.DateTimeFormat("en-US", {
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
