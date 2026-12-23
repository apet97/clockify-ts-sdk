import { describe, expect, it } from "vitest";

import { entryListBounds, entryStartsIn, localPeriod, startOfDayIn } from "../dates.js";

const at = (start: string) => ({ timeInterval: { start } });

const dayFormats = new Map<string, Intl.DateTimeFormat>();

function localDay(instant: number, timeZone: string): string {
    let format = dayFormats.get(timeZone);
    if (format === undefined) {
        format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
        dayFormats.set(timeZone, format);
    }
    return format.format(new Date(instant));
}

const shiftDay = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00.000Z`) + by * 86_400_000).toISOString().slice(0, 10);

const ZONES = [
    "Etc/GMT+12",
    "Pacific/Kiritimati",
    "America/Santiago",
    "America/Havana",
    "America/Asuncion",
    "Africa/Cairo",
    "America/Los_Angeles",
    "Asia/Tehran",
    "Asia/Beirut",
    "Europe/London",
    "UTC",
];

describe("a bound on a day that is not in the calendar", () => {
    it.each(["2026-04-31T23:59:59Z", "2026-02-29T00:00:00Z", "2026-02-30T00:00:00+02:00"])("refuses %s instead of moving it into the next month", (day) => {
        expect(() => entryListBounds({ start: "2026-01-01T00:00:00Z", end: day })).toThrow(/^end: .*not in the calendar/);
        expect(() => entryListBounds({ start: day, end: "2026-12-01T00:00:00Z" })).toThrow(/^start: .*not in the calendar/);
        expect(() => entryStartsIn(at("2026-05-01T09:00:00Z"), { end: day })).toThrow(RangeError);
    });

    it("accepts the last day of a month and a leap day", () => {
        expect(entryStartsIn(at("2026-04-30T09:00:00Z"), { end: "2026-04-30T23:59:59Z" })).toBe(true);
        expect(entryStartsIn(at("2028-02-29T09:00:00Z"), { end: "2028-02-29T23:59:59Z" })).toBe(true);
    });
});

describe("startOfDayIn", () => {
    it("is the instant a calendar day starts in a time zone, across daylight saving", () => {
        expect(startOfDayIn("2023-10-11", "America/Los_Angeles")).toBe("2023-10-11T07:00:00.000Z");
        expect(startOfDayIn("2023-12-11", "America/Los_Angeles")).toBe("2023-12-11T08:00:00.000Z");
        expect(startOfDayIn("2024-03-10", "America/Los_Angeles")).toBe("2024-03-10T08:00:00.000Z");
        expect(startOfDayIn("2023-10-11", "Asia/Tokyo")).toBe("2023-10-10T15:00:00.000Z");
        expect(startOfDayIn("2023-10-11", "Pacific/Kiritimati")).toBe("2023-10-10T10:00:00.000Z");
        expect(startOfDayIn("2023-10-11", "UTC")).toBe("2023-10-11T00:00:00.000Z");
    });

    it("starts a day whose midnight daylight saving skips at that day's first instant, not at 23:00 the day before", () => {
        expect(startOfDayIn("2023-09-03", "America/Santiago")).toBe("2023-09-03T04:00:00.000Z");
        expect(startOfDayIn("2024-09-08", "America/Santiago")).toBe("2024-09-08T04:00:00.000Z");
        expect(startOfDayIn("2024-03-10", "America/Havana")).toBe("2024-03-10T05:00:00.000Z");
        expect(startOfDayIn("2022-10-02", "America/Asuncion")).toBe("2022-10-02T04:00:00.000Z");
        expect(startOfDayIn("2023-04-28", "Africa/Cairo")).toBe("2023-04-27T22:00:00.000Z");
        expect(startOfDayIn("2021-03-22", "Asia/Tehran")).toBe("2021-03-21T20:30:00.000Z");
    });

    it("starts a day whose midnight happens twice at the first one, and a 25-hour day at its own midnight", () => {
        expect(startOfDayIn("2024-11-03", "America/Havana")).toBe("2024-11-03T04:00:00.000Z");
        expect(startOfDayIn("2024-11-04", "America/Havana")).toBe("2024-11-04T05:00:00.000Z");
        expect(startOfDayIn("2024-04-06", "America/Santiago")).toBe("2024-04-06T03:00:00.000Z");
        expect(startOfDayIn("2024-04-07", "America/Santiago")).toBe("2024-04-07T04:00:00.000Z");
        expect(startOfDayIn("2019-10-25", "Asia/Amman")).toBe("2019-10-24T21:00:00.000Z");
        expect(startOfDayIn("2014-10-26", "Asia/Magadan")).toBe("2014-10-25T12:00:00.000Z");
    });

    it.each(ZONES)("starts every day from 2022 to 2024 in %s at the earliest instant of that local date", (zone) => {
        const wrong: string[] = [];
        for (let day = "2022-01-01"; day <= "2024-12-31"; day = shiftDay(day, 1)) {
            const start = Date.parse(startOfDayIn(day, zone));
            if (localDay(start, zone) !== day || localDay(start - 1, zone) !== shiftDay(day, -1)) {
                wrong.push(`${day}: ${new Date(start).toISOString()} is ${localDay(start, zone)}, 1 ms before is ${localDay(start - 1, zone)}`);
            }
        }
        expect(wrong).toEqual([]);
    });

    it("reads a day of the years 0 to 99 as that year", () => {
        expect(startOfDayIn("0050-06-01", "UTC")).toBe("0050-06-01T00:00:00.000Z");
        expect(startOfDayIn("0000-01-01", "Asia/Tokyo")).toBe("-000001-12-31T14:41:01.000Z");
    });

    it("refuses a day that is not in the calendar and a zone that does not exist", () => {
        expect(() => startOfDayIn("2023-02-30", "UTC")).toThrow(RangeError);
        expect(() => startOfDayIn("2023-10-11", "Mars/Olympus")).toThrow(RangeError);
    });
});

describe("entryListBounds and entryStartsIn", () => {
    it("asks for 14 hours more on each side and keeps the four-digit year", () => {
        expect(entryListBounds({ start: "2023-10-11T07:00:00.000Z", end: "2023-10-12T07:00:00.000Z" })).toEqual({
            start: "2023-10-10T17:00:00.000Z",
            end: "2023-10-12T21:00:00.000Z",
        });
        expect(entryListBounds({ start: "0000-01-01T05:00:00Z", end: "9999-12-31T20:00:00Z" })).toEqual({
            start: "0000-01-01T00:00:00.000Z",
            end: "9999-12-31T23:59:59.999Z",
        });
    });

    it.each([
        ["2026-12-01"], ["2026-12-01T00:00:00"], ["2026-12-01T00:00:00.000"], ["2026-12-01 00:00"], ["12-01-2026"], ["1 Dec-2026"], ["Dec 1 2026 10:00 +0100"], ["soon"], [undefined],
    ])("refuses the bound %j, which names no instant, and says what to pass", (bound) => {
        const day = { start: "2026-12-01T00:00:00Z", end: "2026-12-02T00:00:00Z" };
        for (const name of ["start", "end"] as const) {
            const window = { ...day, [name]: bound } as typeof day;
            const refusal = `${name}: ${JSON.stringify(bound)} is not an instant with Z or an offset. Pass instants, such as localPeriod`;
            expect(() => entryListBounds(window)).toThrow(refusal);
            // A bound left out does not limit entryStartsIn.
            if (bound !== undefined) for (const entry of [at("2026-12-01T08:00:00Z"), {}]) expect(() => entryStartsIn(entry, window)).toThrow(refusal);
        }
    });

    it("takes each written form of one instant: from Clockify, toISOString, localPeriod and RFC 3339", () => {
        const end = "2026-12-02T00:00:00Z", expected = entryListBounds({ start: "2026-12-01T00:00:00Z", end });
        const forms = [new Date("2026-12-01").toISOString(), localPeriod("2026-12-01", { timeZone: "UTC" }).start, "2026-12-01t00:00:00z", "2026-12-01T00:00Z", "2026-12-01T01:00:00.000000+01:00"];
        for (const start of forms) expect(entryListBounds({ start, end }), start).toEqual(expected);
    });

    it("takes a bound with an offset as the same instant with Z", () => {
        const offsets = { start: "2026-12-01T00:00:00+09:00", end: "2026-12-02T00:00:00-0800" };
        expect(entryListBounds(offsets)).toEqual(entryListBounds({ start: "2026-11-30T15:00:00Z", end: "2026-12-02T08:00:00z" }));
        expect(entryStartsIn(at("2026-11-30T15:00:00Z"), offsets)).toBe(true);
        expect(entryStartsIn(at("2026-12-02T08:00:00Z"), offsets)).toBe(false);
    });

    it("keeps an entry that starts at the window's start, not one that starts at its end", () => {
        const window = { start: "2023-10-11T07:00:00.000Z", end: "2023-10-12T07:00:00.000Z" };
        expect(entryStartsIn(at("2023-10-11T07:00:00Z"), window)).toBe(true);
        expect(entryStartsIn(at("2023-10-12T06:59:59Z"), window)).toBe(true);
        expect(entryStartsIn(at("2023-10-12T07:00:00Z"), window)).toBe(false);
        expect(entryStartsIn(at("2023-10-11T06:59:59Z"), window)).toBe(false);
        expect(entryStartsIn({ timeInterval: null }, window)).toBe(false);
    });

    it.each([
        ["America/Santiago", "2023-09-03"],
        ["America/Santiago", "2024-09-08"],
        ["America/Santiago", "2024-04-07"],
        ["America/Havana", "2024-03-10"],
        ["America/Havana", "2024-11-03"],
        ["America/Asuncion", "2022-10-02"],
        ["Africa/Cairo", "2023-04-28"],
        ["Africa/Cairo", "2023-10-27"],
        ["America/Los_Angeles", "2024-03-10"],
        ["America/Los_Angeles", "2024-11-03"],
        ["Etc/GMT+12", "2024-03-10"],
        ["Pacific/Kiritimati", "2024-03-10"],
    ])("puts every entry near %s %s in the day and the weeks of its local date, and in no other", (zone, day) => {
        const firsts = [-3, -2, -1, 0, 1, 2, 3].map((by) => shiftDay(day, by));
        const windows = firsts.flatMap((first) =>
            [1, 7].map((days) => ({
                first,
                last: shiftDay(first, days - 1),
                window: { start: startOfDayIn(first, zone), end: startOfDayIn(shiftDay(first, days), zone) },
            })),
        );
        const wrong: string[] = [];
        const midnight = Date.parse(`${day}T00:00:00.000Z`);
        for (let minute = -48 * 60; minute <= 72 * 60; minute += 15) {
            const instant = midnight + minute * 60_000;
            const local = localDay(instant, zone);
            for (const { first, last, window } of windows) {
                if (entryStartsIn(at(new Date(instant).toISOString()), window) !== (local >= first && local <= last)) {
                    wrong.push(`${new Date(instant).toISOString()} (local ${local}) in ${first}..${last}`);
                }
            }
        }
        expect(wrong).toEqual([]);
    });

    it("compares a start and bounds finer than a millisecond at the precision they are written in", () => {
        const half = "2024-01-01T00:00:00.0005Z";
        expect(entryStartsIn(at("2024-01-01T00:00:00Z"), { start: half })).toBe(false);
        expect(entryStartsIn(at("2024-01-01T00:00:00Z"), { end: half })).toBe(true);
        expect(entryStartsIn(at(half), { start: half })).toBe(true);
        expect(entryStartsIn(at(half), { end: half })).toBe(false);
        expect(entryStartsIn(at("2024-01-01T00:00:00.000500000Z"), { start: half, end: "2024-01-01T00:00:00.0005000001Z" })).toBe(true);
        expect(entryStartsIn(at("2024-01-01T00:00:00.0004999Z"), { start: half })).toBe(false);
        expect(entryStartsIn(at("2024-01-01T02:00:00.0004999+02:00"), { end: half })).toBe(true);
        expect(entryStartsIn(at("2024-01-01T02:00:00.0005+02:00"), { end: half })).toBe(false);
    });

    it("widens a bound finer than a millisecond outwards, so the list still covers the window", () => {
        expect(entryListBounds({ start: "2024-01-01T00:00:00.0005Z", end: "2024-01-02T00:00:00.0005Z" })).toEqual({
            start: "2023-12-31T10:00:00.000Z",
            end: "2024-01-02T14:00:00.001Z",
        });
        expect(entryListBounds({ start: "2024-01-01T00:00:00.000Z", end: "2024-01-02T00:00:00.000000Z" })).toEqual({
            start: "2023-12-31T10:00:00.000Z",
            end: "2024-01-02T14:00:00.000Z",
        });
        expect(
            entryListBounds({ start: "2024-01-01T00:00:00Z", end: "2024-01-02T00:00:00.00000Z" }).end,
            "an odd run of zeros past the millisecond is still a whole millisecond",
        ).toBe("2024-01-02T14:00:00.000Z");
    });
});
