import { entryStartsIn } from "@apet97/clockify115-sdk/dates";
import { expect, it } from "vitest";

import { checkBounds } from "../src/tools/worked-interval.js";

const accepts = (check: () => unknown) => {
    try {
        check();
        return true;
    } catch {
        return false;
    }
};

// The pattern of an instant stands in the SDK (wrapper/dates.ts) and here (worked-interval.ts). The SDK reads a bound to compare it, and the
// server sends it to Clockify, so only the SDK takes a small "t".
it("the server and the SDK take the same texts for an instant", () => {
    const days = ["2026-12-14", "2026-02-30", "2026-13-01", "14.12.2026", ""], times = ["", "T09:00", "T09:00:00", "T09:00:00.5", "T9:00", "T25:00:00", " 09:00:00"];
    const zones = ["", "Z", "z", "+02:00", "-0330", "+2", " UTC"];
    const texts = days.flatMap((day) => times.flatMap((time) => zones.map((zone) => day + time + zone))).filter(Boolean);
    const bySdk = texts.filter((start) => accepts(() => entryStartsIn({}, { start })));
    expect(texts.filter((start) => accepts(() => checkBounds({ start })))).toEqual(bySdk);
    expect(bySdk).toContain("2026-12-14T09:00:00.5+02:00");
    expect(bySdk).not.toContain("2026-12-14T09:00:00");
});

it.each(["2026-02-30T00:00:00Z", "2026-04-31T23:59:59+02:00", "2026-02-29T00:00:00"])("refuses a day that is not in the calendar instead of reading it as the next month: %s", (day) => {
    const message = new RegExp(`${day.slice(0, 10)} is not in the calendar`);
    expect(() => checkBounds({ start: day })).toThrow(message);
    expect(() => checkBounds({ start: "2026-02-28T00:00:00Z", end: day })).toThrow(message);
});

it("accepts a leap day", () => {
    expect(accepts(() => checkBounds({ end: "2028-02-29T23:59:59Z" }))).toBe(true);
});
