import { afterEach, describe, expect, it, vi } from "vitest";

import { dateRange, reviewArgsFromEntry } from "../src/tools/workflows/resolve.js";
import { approvalOffer } from "../src/tools/workflows/review.js";

const SUNDAY_BELGRADE = { timeZone: "Europe/Belgrade", weekStart: "SUNDAY" } as const;

afterEach(() => {
    vi.useRealTimers();
});

describe("one calendar for reviews, approvals and follow-ups", () => {
    it("reviews the week from the calendar's week start", () => {
        const range = dateRange("clockify_review_week", { date: "2026-03-11" }, SUNDAY_BELGRADE);
        expect(range.start).toBe("2026-03-08T00:00:00.000Z");
        expect(range.end).toBe("2026-03-15T00:00:00.000Z");
    });

    it("offers the submission of the period it reviewed, and says so when the approval period is longer", () => {
        const range = dateRange("clockify_review_week", { date: "2026-03-11" }, SUNDAY_BELGRADE);
        const sunday = { timeZone: "UTC", weekStart: "SUNDAY" } as const;
        const weekly = approvalOffer(range, { approvalPeriod: "WEEKLY" }, sunday);
        expect(weekly).toMatchObject({ args: { date: "2026-03-08" }, reason: "Submit the reviewed week's timesheet for approval." });
        const monthly = approvalOffer(range, { approvalPeriod: "MONTHLY" }, sunday);
        expect(monthly?.reason).toMatch(/2026-03-01/);
        expect(monthly?.reason).toMatch(/not only/);
    });

    it("dates the next review in the account's time zone", () => {
        expect(reviewArgsFromEntry({ timeInterval: { start: "2026-03-10T23:30:00Z" } }, {}, "Europe/Belgrade")).toEqual({ date: "2026-03-11" });
    });

    it("takes today from the account's time zone", () => {
        vi.useFakeTimers({ now: new Date("2026-03-10T23:30:00Z"), toFake: ["Date"] });
        expect(dateRange("clockify_review_day", {}, SUNDAY_BELGRADE)).toMatchObject({ start: "2026-03-11T00:00:00.000Z", source: "account_today" });
        expect(dateRange("clockify_review_day", {}).start).toBe("2026-03-10T00:00:00.000Z");
    });
});
