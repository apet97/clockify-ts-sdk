import { describe, expect, it, vi } from "vitest";

import { createCalendarMemo, dayIn } from "../src/calendar.js";

describe("the calendar context", () => {
    it("reads the account's time zone and the workspace's week start once", async () => {
        const readUser = vi.fn(async () => ({ settings: { timeZone: "Europe/Belgrade", weekStart: "MONDAY" } }));
        const calendar = createCalendarMemo(readUser, async () => ({ weekStart: "SUNDAY" }) as never);
        expect(await calendar()).toMatchObject({ timeZone: "Europe/Belgrade", weekStart: "SUNDAY" });
        await calendar();
        expect(readUser).toHaveBeenCalledOnce();
    });

    it("falls back to UTC and the account's week start, and reads again after a failure", async () => {
        const readUser = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue({ settings: { weekStart: "SATURDAY" } });
        const calendar = createCalendarMemo(readUser, undefined);
        expect(await calendar()).toMatchObject({ timeZone: "UTC", weekStart: "MONDAY" });
        expect(await calendar()).toMatchObject({ timeZone: "UTC", weekStart: "SATURDAY" });
    });

    it("finds the day of an instant in a time zone", () => {
        expect(dayIn("2026-03-10T23:30:00Z", "Europe/Belgrade")).toBe("2026-03-11");
        expect(dayIn("2026-03-10T23:30:00Z", "UTC")).toBe("2026-03-10");
    });
});
