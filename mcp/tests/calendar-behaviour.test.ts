import { afterEach, describe, expect, it, vi } from "vitest";

import { approvalPeriodStart } from "../src/tools/approvals.js";
import { dateRange, reviewArgsFromEntry } from "../src/tools/workflows/resolve.js";
import * as review from "../src/tools/workflows/review.js";

const SUNDAY_BELGRADE = { timeZone: "Europe/Belgrade", weekStart: "SUNDAY" };
type Offer = { args?: Record<string, unknown>; reason?: string } | undefined;
const approvalOffer = (review as unknown as { approvalOffer: (range: unknown, access: unknown) => Offer }).approvalOffer;

afterEach(() => {
    vi.useRealTimers();
});

describe("one calendar for reviews, approvals and follow-ups", () => {
    it("reviews the week the workspace starts on", () => {
        // 2026-03-11 is a Wednesday; the workspace's week starts on Sunday 2026-03-08.
        const range = dateRange("clockify_review_week", { date: "2026-03-11" }, SUNDAY_BELGRADE);
        expect(range.start).toBe("2026-03-08T00:00:00.000Z");
        expect(range.end).toBe("2026-03-15T00:00:00.000Z");
    });

    it("offers the submission of the period it reviewed, and says so when the approval period is longer", () => {
        const range = dateRange("clockify_review_week", { date: "2026-03-11" }, SUNDAY_BELGRADE);
        const weekly = approvalOffer(range, { approvalPeriod: "WEEKLY", weekStart: "SUNDAY" });
        expect(weekly?.args).toMatchObject({ date: "2026-03-08" });
        expect(approvalPeriodStart("WEEKLY", String(weekly?.args?.date), "SUNDAY")).toBe("2026-03-08T12:00:00Z");
        const monthly = approvalOffer(range, { approvalPeriod: "MONTHLY", weekStart: "SUNDAY" });
        expect(monthly?.reason).toMatch(/2026-03-01/);
        expect(monthly?.reason).toMatch(/not only/);
    });

    it("rejects a day that is not in the calendar", () => {
        expect(() => approvalPeriodStart("WEEKLY", "2026-02-30", "SUNDAY")).toThrow(/not a real calendar date/);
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
