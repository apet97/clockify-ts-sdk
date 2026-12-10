import { describe, expect, it } from "vitest";

import { entryListBounds, entryStartsIn, startOfDayIn } from "../dates.js";

const at = (start: string) => ({ timeInterval: { start } });

describe("startOfDayIn", () => {
    it("is the instant a calendar day starts in a time zone, across daylight saving", () => {
        expect(startOfDayIn("2023-10-11", "America/Los_Angeles")).toBe("2023-10-11T07:00:00.000Z");
        expect(startOfDayIn("2023-12-11", "America/Los_Angeles")).toBe("2023-12-11T08:00:00.000Z");
        expect(startOfDayIn("2024-03-10", "America/Los_Angeles")).toBe("2024-03-10T08:00:00.000Z");
        expect(startOfDayIn("2023-10-11", "Asia/Tokyo")).toBe("2023-10-10T15:00:00.000Z");
        expect(startOfDayIn("2023-10-11", "Pacific/Kiritimati")).toBe("2023-10-10T10:00:00.000Z");
        expect(startOfDayIn("2023-10-11", "UTC")).toBe("2023-10-11T00:00:00.000Z");
    });

    it("refuses a day that is not in the calendar and a zone that does not exist", () => {
        expect(() => startOfDayIn("2023-02-30", "UTC")).toThrow(RangeError);
        expect(() => startOfDayIn("2023-10-11", "Mars/Olympus")).toThrow(RangeError);
    });
});

describe("entryListBounds and entryStartsIn", () => {
    // Measured 2026-12-10: the list route read start/end as wall-clock time in the user's zone and ignored the Z.
    // Zones run from UTC-12 to UTC+14, so a bound can land up to 14 hours either side of the instant sent.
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

    it("keeps an entry that starts at the window's start, not one that starts at its end", () => {
        const window = { start: "2023-10-11T07:00:00.000Z", end: "2023-10-12T07:00:00.000Z" };
        expect(entryStartsIn(at("2023-10-11T07:00:00Z"), window)).toBe(true);
        expect(entryStartsIn(at("2023-10-12T06:59:59Z"), window)).toBe(true);
        expect(entryStartsIn(at("2023-10-12T07:00:00Z"), window)).toBe(false);
        expect(entryStartsIn(at("2023-10-11T06:59:59Z"), window)).toBe(false);
        expect(entryStartsIn({ timeInterval: null }, window)).toBe(false);
    });
});
