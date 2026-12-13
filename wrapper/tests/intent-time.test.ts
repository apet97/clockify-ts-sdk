import { describe, expect, it } from "vitest";

import { parseDurationSeconds } from "../internal/duration.js";
import { explicitInstant, workInterval } from "../internal/intent-time.js";

describe("manual work duration", () => {
    it.each([5400, "90m", "1h 30m", "1h30m", "PT1H30M", " 1.5 h ", "pt1.5h"])(
        "ends %s of work at the same instant when no start is given",
        (duration) => {
            const now = new Date("2026-05-26T00:00:00.123Z");
            expect(workInterval({ duration }, now)).toEqual({
                start: "2026-05-25T22:30:00.123Z",
                end: "2026-05-26T00:00:00.123Z",
            });
        },
    );

    it("keeps whole seconds exactly, including the largest safe value", () => {
        expect(parseDurationSeconds("2d 3h 4m 5s")).toBe(183_845);
        expect(parseDurationSeconds("PT2H3M4.000000000S")).toBe(7_384);
        expect(parseDurationSeconds("0.145h")).toBe(522);
        expect(parseDurationSeconds("9007199254740991s")).toBe(Number.MAX_SAFE_INTEGER);
    });

    it.each([
        0, -1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1,
        "", "1", "PT", "PT0S", "PT1H 2S", "1.2s", "PT1.000000001S", "0.016666667m",
        "9007199254740991.1s", "9007199254740992s", "2h1h", "1m3h", "1.5h30m", "2h later", "1 2m",
    ])("rejects invalid, ambiguous or unsafe duration %s", (value) => {
        expect(() => parseDurationSeconds(value)).toThrow(RangeError);
    });

    it("rejects invalid JavaScript values before converting them to text", () => {
        expect(() => parseDurationSeconds(null as unknown as string)).toThrow(TypeError);
        expect(() => workInterval({ date: 20261213 as unknown as string, duration: 60 })).toThrow(TypeError);
    });
});

describe("local work intervals", () => {
    const timeZone = "America/Los_Angeles";

    it("adds elapsed seconds across spring daylight saving, including a date-only midnight", () => {
        const date = "2026-03-08";
        expect(workInterval({ date, timeZone, duration: "23h" })).toEqual({
            start: "2026-03-08T08:00:00.000Z",
            end: "2026-03-09T07:00:00.000Z",
        });
        expect(workInterval({ date, timeZone, time: "01:59:45", duration: 30 })).toEqual({
            start: "2026-03-08T09:59:45.000Z",
            end: "2026-03-08T10:00:15.000Z",
        });
    });

    it("treats a fall-back calendar day as 25 elapsed hours", () => {
        expect(workInterval({ date: "2026-11-01", timeZone, duration: "25h" })).toEqual({
            start: "2026-11-01T07:00:00.000Z",
            end: "2026-11-02T08:00:00.000Z",
        });
    });

    it("rejects missing and repeated times and accepts either occurrence by explicit offset", () => {
        expect(() => workInterval({ date: "2026-03-08", timeZone, time: "02:30", duration: 60 })).toThrow(/does not exist/);
        expect(() => workInterval({ date: "2026-11-01", timeZone, time: "01:30", duration: 60 })).toThrow(/ambiguous/i);
        const first = workInterval({ start: "2026-11-01T01:30:00-07:00", duration: "1h" });
        const second = workInterval({ start: "2026-11-01T01:30:00-08:00", duration: "1h" });
        expect(first.start).toBe("2026-11-01T08:30:00.000Z");
        expect(first.end).toBe(second.start);
        expect(second.start).toBe("2026-11-01T09:30:00.000Z");
    });

    it("supports quarter-hour offsets and detects half-hour transitions", () => {
        expect(workInterval({ date: "2026-01-01", time: "04:00", timeZone: "Asia/Kathmandu", duration: "15m" }).start)
            .toBe("2025-12-31T22:15:00.000Z");
        const lordHowe = { timeZone: "Australia/Lord_Howe", duration: 60 };
        expect(() => workInterval({ ...lordHowe, date: "2024-04-07", time: "01:45" })).toThrow(/ambiguous/i);
        expect(() => workInterval({ ...lordHowe, date: "2024-10-06", time: "02:15" })).toThrow(/does not exist/);
    });

    it("starts at the first instant of a day lacking midnight and refuses a skipped calendar day", () => {
        const input = { date: "2023-09-03", timeZone: "America/Santiago", duration: 60 };
        expect(workInterval(input).start).toBe("2023-09-03T04:00:00.000Z");
        expect(() => workInterval({ ...input, time: "00:00" })).toThrow(/does not exist/);
        expect(() => workInterval({ date: "2011-12-30", timeZone: "Pacific/Apia", duration: 60 })).toThrow(/does not exist/);
    });

    it("requires unambiguous inputs without falling back to the host zone", () => {
        for (const input of [
            { time: "09:00", timeZone },
            { date: "2026-01-01" },
            { date: "2026-01-01", timeZone: "+02:00" },
            { date: "2026-01-01", timeZone: "Mars/Olympus" },
            { date: "2026-02-29", timeZone },
            { date: "2026-01-01", start: "2026-01-01T00:00:00Z", timeZone },
            { date: "2026-01-01", timeZone, time: "24:00" },
            { date: "2026-01-01", timeZone, time: "12:60" },
            { date: "2026-01-01", timeZone, time: "12:34:60" },
        ]) expect(() => workInterval({ ...input, duration: "1h" })).toThrow(RangeError);
    });

    it("rejects unzoned or imprecise timestamps and impossible dates", () => {
        for (const start of [
            "2026-01-01", "2026-01-01T09:30", "2026-02-29T01:00:00Z", "2026-12-31T24:00:00Z",
            "2026-01-01T09:30:00.0001Z", "2026-01-01T09:30:00+24:00",
        ]) expect(() => explicitInstant(start)).toThrow(RangeError);
        expect(explicitInstant("2024-02-29T09:30:00.125000Z")).toBe("2024-02-29T09:30:00.125Z");
    });

    it("refuses invalid clocks and arithmetic outside the supported calendar", () => {
        expect(() => workInterval({ duration: 60 }, new Date(NaN))).toThrow(RangeError);
        expect(() => workInterval({ duration: Number.MAX_SAFE_INTEGER })).toThrow(RangeError);
        expect(() => workInterval({ start: "9999-12-31T23:59:59Z", duration: 1 })).toThrow(RangeError);
    });
});
