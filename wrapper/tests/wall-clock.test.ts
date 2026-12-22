import { afterEach, describe, expect, it, vi } from "vitest";

import { dayIn, startOfDayIn } from "../dates.js";

const RealFormat = Intl.DateTimeFormat;
const countFormatters = () =>
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (...given: ConstructorParameters<typeof RealFormat>) {
        return new RealFormat(...given);
    } as typeof RealFormat);

afterEach(() => vi.restoreAllMocks());

describe("the time zone formatters", () => {
    it("makes one formatter for a zone, however often it is used", () => {
        const made = countFormatters();
        for (let hour = 0; hour < 48; hour += 1) dayIn(Date.UTC(2026, 11, 1, hour), "Pacific/Chatham");
        startOfDayIn("2026-12-02", "Pacific/Chatham");
        expect(made).toHaveBeenCalledTimes(1);
    });

    it("keeps a limited number of them, and every zone still gets its own day", () => {
        const zones = Intl.supportedValuesOf("timeZone");
        expect(zones.length).toBeGreaterThan(200);
        const instant = Date.parse("2026-12-01T11:30:00Z");
        const days = zones.map((timeZone) => new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" }).format(instant));
        expect(new Set(days)).toEqual(new Set(["2026-12-01", "2026-12-02"]));
        expect(zones.map((zone) => dayIn(instant, zone))).toEqual(days);

        // The last zone is still kept. The first one had to go, so it is made again, and its day is the same.
        const made = countFormatters();
        expect(dayIn(instant, zones.at(-1)!)).toBe(days.at(-1));
        expect(made).not.toHaveBeenCalled();
        expect(dayIn(instant, zones[0]!)).toBe(days[0]);
        expect(made).toHaveBeenCalledTimes(1);
    });

    it("refuses a missing or unknown zone each time, also after a valid one", () => {
        dayIn(0, "UTC");
        for (const zone of [undefined, "", "Mars/Olympus"]) {
            for (let time = 0; time < 2; time += 1) expect(() => dayIn(0, zone as string)).toThrow(RangeError);
        }
    });
});
