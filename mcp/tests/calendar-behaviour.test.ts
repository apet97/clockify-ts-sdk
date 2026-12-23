import { afterEach, describe, expect, it, vi } from "vitest";

import { createCalendarMemo, workspaceCalendar, type CalendarContext } from "../src/calendar.js";
import type { Context } from "../src/client.js";
import { dateRange, reviewArgsFromEntry } from "../src/tools/workflows/resolve.js";
import { approvalOffer } from "../src/tools/workflows/review.js";

import { connectEach, envelope } from "./harness.js";

const connect = connectEach();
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

    it("looks back for a weekday or a day of a month without a year", () => {
        vi.useFakeTimers({ now: new Date("2027-01-06T12:00:00Z"), toFake: ["Date"] });
        const calendar = { timeZone: "Europe/Belgrade", weekStart: "MONDAY" } as const;
        const day = (date: string) => dateRange("clockify_review_day", { date }, calendar).start.slice(0, 10);
        expect(["monday", "friday", "wednesday", "28 december", "4 january", "next friday"].map(day))
            .toEqual(["2027-01-04", "2027-01-01", "2027-01-06", "2026-12-28", "2027-01-04", "2027-01-08"]);
        expect(dateRange("clockify_review_week", { week_start: "monday" }, calendar).start.slice(0, 10)).toBe("2027-01-04");
    });
});

// 20:00 on 15 December in Los Angeles. In UTC it is the 16th, so a default date of UTC is the wrong day for this account.
describe("a default date while the account's time zone is not known", () => {
    const session = async (calendar: CalendarContext) => {
        vi.useFakeTimers({ now: new Date("2026-12-16T04:00:00Z"), toFake: ["Date"] });
        const created: unknown[] = [];
        const create = async (request: unknown) => { created.push(request); return { id: "new" }; };
        const client = await connect({
            workspaceId: "ws-1",
            currentUserId: async () => "u1",
            calendar: async () => calendar,
            client: { timeEntries: { listForUser: async () => [] }, expenses: { create }, invoices: { create, filter: async () => ({ invoices: [] }) } },
        } as unknown as Context);
        const call = async (name: string, args: Record<string, unknown>) => envelope(await client.callTool({ name, arguments: args })) as {
            ok: boolean; warnings?: { code: string; message: string }[]; data?: { confirm_token?: string };
        };
        return { call, created };
    };
    const zoneWarning = { code: "time_zone_unknown", message: expect.stringMatching(/2026-12-16.*UTC/) as string };
    const unknown = workspaceCalendar();

    it.each([
        ["clockify_review_day", {}],
        ["clockify_review_week", {}],
        ["clockify_review_day", { date: "2026-12-16" }],
        ["clockify_review_day", { start: "2026-12-16", end: "2026-12-16" }],
    ])("%s %o says that its days are UTC days", async (tool, args) => {
        const { call } = await session(unknown);
        expect((await call(tool, args)).warnings).toMatchObject([{ code: "time_zone_unknown", message: expect.stringMatching(/UTC/) }]);
    });

    it("is silent where the zone changes nothing, and for an account that is in UTC", async () => {
        const { call } = await session(unknown);
        expect((await call("clockify_review_day", { start: "2026-12-16T00:00:00Z", end: "2026-12-17T00:00:00Z" })).warnings).toBeUndefined();
        const known = await createCalendarMemo(async () => ({ settings: { timeZone: "UTC" } }), undefined)();
        const { call: inUtc } = await session(known);
        expect((await inUtc("clockify_review_day", {})).warnings).toBeUndefined();
    });

    it.each([
        ["clockify_record_expense", { category_id: "cat-1", amount: 10 }, { date: "2026-12-16" }],
        ["clockify_invoice_client_work", { client_id: "client", currency: "USD" }, { issued_date: "2026-12-16", due_date: "2026-12-30", number: "1" }],
    ])("%s warns in the preview and in the receipt, and does not send the warning", async (tool, args, dates) => {
        const { call, created } = await session(unknown);
        const preview = await call(tool, { ...args, dry_run: true });
        expect(JSON.stringify(preview)).toContain("time_zone_unknown");
        const receipt = await call(tool, { ...args, confirm_token: preview.data?.confirm_token });
        expect(receipt.warnings).toEqual(expect.arrayContaining([zoneWarning]));
        expect(created).toHaveLength(1);
        expect(created[0]).not.toHaveProperty("warnings");

        const dated = await call(tool, { ...args, ...dates, dry_run: true });
        expect(JSON.stringify(dated)).not.toContain("time_zone_unknown");
    });
});
