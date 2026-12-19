import { describe, expect, it } from "vitest";

import { dayIn, entriesStartingIn, localPeriod } from "../dates.js";

describe("localPeriod", () => {
    it("is one local day, as a report range and as an entry window", () => {
        expect(localPeriod("2026-11-09", { timeZone: "America/New_York" })).toEqual({
            from: "2026-11-09",
            through: "2026-11-09",
            timeZone: "America/New_York",
            start: "2026-11-09T05:00:00.000Z",
            end: "2026-11-10T05:00:00.000Z",
        });
        // A daylight-saving change makes the day 25 hours long.
        const fallBack = localPeriod("2026-11-01", { timeZone: "America/New_York" });
        expect(Date.parse(fallBack.end) - Date.parse(fallBack.start)).toBe(25 * 3_600_000);
    });

    it("starts a week on the user's week start, and a date on that day starts its own week", () => {
        const sunday = { timeZone: "Asia/Tokyo", period: "week", weekStart: "SUNDAY" } as const;
        expect(localPeriod("2026-11-11", sunday)).toEqual({
            from: "2026-11-08",
            through: "2026-11-14",
            timeZone: "Asia/Tokyo",
            start: "2026-11-07T15:00:00.000Z",
            end: "2026-11-14T15:00:00.000Z",
        });
        expect(localPeriod("2026-11-15", sunday).from).toBe("2026-11-15");
        expect(localPeriod("2026-11-14", sunday).from).toBe("2026-11-08");
        expect(localPeriod("2026-11-15", { timeZone: "UTC", period: "week" })).toMatchObject({
            from: "2026-11-09",
            through: "2026-11-15",
        });
        expect(localPeriod("2026-11-16", { timeZone: "UTC", period: "week", weekStart: "SATURDAY" }).from).toBe(
            "2026-11-14",
        );
    });

    it("covers a whole local month, February and daylight saving included", () => {
        expect(localPeriod("2028-02-15", { timeZone: "Europe/Berlin", period: "month" })).toEqual({
            from: "2028-02-01",
            through: "2028-02-29",
            timeZone: "Europe/Berlin",
            start: "2028-01-31T23:00:00.000Z",
            end: "2028-02-29T23:00:00.000Z",
        });
        expect(localPeriod("2026-03-31", { timeZone: "America/New_York", period: "month" })).toMatchObject({
            start: "2026-03-01T05:00:00.000Z",
            end: "2026-04-01T04:00:00.000Z",
        });
        expect(localPeriod("2026-12-05", { timeZone: "UTC", period: "month" }).end).toBe("2027-01-01T00:00:00.000Z");
    });

    it("refuses a day, zone, period or week start that does not exist", () => {
        expect(() => localPeriod("2026-02-30", { timeZone: "UTC" })).toThrow(RangeError);
        expect(() => localPeriod("2026-11-09", { timeZone: "Mars/Olympus" })).toThrow(RangeError);
        expect(() => localPeriod("2026-11-09", { timeZone: "UTC", period: "year" as never })).toThrow(RangeError);
        expect(() =>
            localPeriod("2026-11-09", { timeZone: "UTC", period: "week", weekStart: "SUN" as never }),
        ).toThrow(RangeError);
    });
});

describe("dayIn", () => {
    it("is the local calendar day of an instant", () => {
        expect(dayIn("2026-11-10T03:00:00Z", "America/New_York")).toBe("2026-11-09");
        expect(dayIn(Date.parse("2026-11-07T16:00:00Z"), "Asia/Tokyo")).toBe("2026-11-08");
        expect(dayIn(new Date("2026-11-10T03:00:00Z"), "UTC")).toBe("2026-11-10");
        expect(() => dayIn("yesterday", "UTC")).toThrow(RangeError);
        expect(() => dayIn(0, "Mars/Olympus")).toThrow(RangeError);
    });
});

type Row = { id: string; timeInterval: { start: string; end: string | null } };

/**
 * A time-entry list that reads each bound as Clockify did in lists-readonly-20261218021147869: the wall-clock time of
 * its UTC instant, in the user's own zone. It pages like the API, newest first.
 */
function clockifyList(rows: readonly Row[], timeZone: string) {
    const calls: Record<string, unknown>[] = [];
    const wallClock = (value: string) => {
        const digits = new Date(Date.parse(value)).toISOString().slice(0, 10);
        const time = new Date(Date.parse(value)).toISOString().slice(11, 23);
        return Date.parse(localPeriod(digits, { timeZone }).start) + Date.parse(`1970-01-01T${time}Z`);
    };
    const listForUser = (request: Record<string, unknown>) => {
        calls.push(request);
        const lower = request.start === undefined ? -Infinity : wallClock(String(request.start));
        const upper = request.end === undefined ? Infinity : wallClock(String(request.end));
        const inside = rows
            .filter(row => lower <= Date.parse(row.timeInterval.start) && Date.parse(row.timeInterval.start) <= upper)
            .sort((a, b) => Date.parse(b.timeInterval.start) - Date.parse(a.timeInterval.start));
        const size = Number(request["page-size"]);
        const page = Number(request.page);
        return Promise.resolve(inside.slice((page - 1) * size, page * size));
    };
    return { timeEntries: { listForUser } as never, calls };
}

const entry = (id: string, start: string, end: string | null = null): Row => ({ id, timeInterval: { start, end } });

describe("entriesStartingIn", () => {
    const rows = [
        entry("evening-before", "2026-11-10T03:00:00Z", "2026-11-10T04:00:00Z"), // Nov 9, 22:00 in New York
        entry("after-midnight", "2026-11-10T06:00:00Z", "2026-11-10T06:30:00Z"), // Nov 10, 01:00
        entry("morning", "2026-11-10T15:00:00Z", "2026-11-10T17:00:00Z"),
        entry("late", "2026-11-11T04:30:00Z", "2026-11-11T05:00:00Z"), // Nov 10, 23:30
        entry("running", "2026-11-10T20:00:00Z"),
        entry("next-day", "2026-11-11T05:00:00Z", "2026-11-11T06:00:00Z"),
    ];

    it("yields exactly the entries that start in the user's local day, over several pages", async () => {
        const { timeEntries, calls } = clockifyList(rows, "America/New_York");
        const day = localPeriod("2026-11-10", { timeZone: "America/New_York" });
        const found: string[] = [];
        for await (const row of entriesStartingIn(timeEntries, "user-1", day, { pageSize: 2 })) found.push(row.id);
        expect(found.sort()).toEqual(["after-midnight", "late", "morning", "running"]);
        expect(calls[0]).toMatchObject({ userId: "user-1", start: "2026-11-09T15:00:00.000Z", end: "2026-11-11T19:00:00.000Z" });
        expect(calls.length).toBeGreaterThan(1);
    });

    it("finds what a list with the window's own instants as bounds misses", async () => {
        const { timeEntries } = clockifyList(rows, "America/New_York");
        const day = localPeriod("2026-11-10", { timeZone: "America/New_York" });
        const naive = (await (timeEntries as { listForUser: (r: object) => Promise<Row[]> }).listForUser({
            userId: "user-1", start: day.start, end: day.end, page: 1, "page-size": 50,
        })).map(row => row.id);
        expect(naive).not.toContain("after-midnight");
        expect(naive).toContain("next-day");
    });
});
