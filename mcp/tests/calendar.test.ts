import { describe, expect, it, vi } from "vitest";

import { createCalendarMemo, dayIn } from "../src/calendar.js";

describe("the calendar context", () => {
    it("reads the account's own time zone and week start once, whatever the workspace's week start is", async () => {
        const readUser = vi.fn(async () => ({ settings: { timeZone: "Europe/Belgrade", weekStart: "WEDNESDAY" } }));
        const calendar = createCalendarMemo(readUser, async () => ({ weekStart: "MONDAY" }) as never);
        expect(await calendar()).toEqual({ timeZone: "Europe/Belgrade", weekStart: "WEDNESDAY" });
        await calendar();
        expect(readUser).toHaveBeenCalledOnce();
    });

    it("takes the workspace's week start only while the account's is unknown", async () => {
        const readUser = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue({ settings: { weekStart: "SATURDAY" } });
        const calendar = createCalendarMemo(readUser, async () => ({ weekStart: "SUNDAY" }) as never);
        expect((await calendar()).weekStart).toBe("SUNDAY");
        expect((await calendar()).weekStart).toBe("SATURDAY");
    });

    it("falls back to UTC and MONDAY, and reads again after a failure", async () => {
        const readUser = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue({ settings: { weekStart: "SATURDAY" } });
        const calendar = createCalendarMemo(readUser, undefined);
        expect(await calendar()).toMatchObject({ timeZone: "UTC", weekStart: "MONDAY" });
        expect(await calendar()).toMatchObject({ timeZone: "UTC", weekStart: "SATURDAY" });
    });

    it("tells an account in UTC from an account whose time zone is not known", async () => {
        const known = await createCalendarMemo(async () => ({ settings: { timeZone: "UTC" } }), undefined)();
        expect(known.unknownZone).toBeUndefined();
        expect(known.fallback).toBe(true);
        expect((await createCalendarMemo(async () => ({ settings: { weekStart: "MONDAY" } }), undefined)()).unknownZone).toBe(true);
    });

    it("finds the day of an instant in a time zone", () => {
        expect(dayIn("2026-03-10T23:30:00Z", "Europe/Belgrade")).toBe("2026-03-11");
        expect(dayIn("2026-03-10T23:30:00Z", "UTC")).toBe("2026-03-10");
    });
});
