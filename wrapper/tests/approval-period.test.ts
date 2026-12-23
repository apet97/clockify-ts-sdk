import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { approvalPeriod, coveredApprovalPeriod } from "../dates.js";
import { DAYS_OF_WEEK, type ClockifyApi } from "../requests.js";

interface Row {
    role: string;
    status: number;
    request: { path: string; body?: { period?: string; periodStart?: string; start?: string } };
    response: {
        id?: string;
        message?: string;
        userId?: string;
        owner?: { userId: string };
        dateRange?: { start: string; end: string };
        settings?: { timeZone: string; weekStart: ClockifyApi.DayOfWeek };
    };
}

const rowsOf = (name: string): Row[] =>
    (JSON.parse(readFileSync(new URL(`../../spec/evidence/recordings/${name}`, import.meta.url), "utf8")) as { rows: Row[] }).rows;
const weeks = rowsOf("live-approval-weeks.json");
const edges = rowsOf("live-approval-week-edges.json");

// The two people as GET /user shows them: the owner in Europe/Belgrade with a week from WEDNESDAY, the member in UTC
// with a week from MONDAY. The workspace's own week starts on MONDAY.
const callers = new Map([weeks[0]!, weeks[2]!].map(({ role, response }) => [role, { id: response.id!, ...response.settings! }]));

/** Each recorded submission or resubmission, with the week that Clockify's answer names. */
const recorded = [...weeks, ...edges].flatMap((row) => {
    const { periodStart } = row.request.body ?? {};
    const refused = /, period (\S+) - (\S+)$/.exec(row.response?.message ?? "");
    const range = row.response?.dateRange ?? (refused && { start: refused[1]!, end: refused[2]! });
    if (!periodStart || !range) return [];
    const userId = /\/users\/(\w+)/.exec(row.request.path)?.[1];
    const person = userId ? [...callers.values()].find(({ id }) => id === userId)! : callers.get(row.role)!;
    return [{ periodStart, person, ...range }];
});

/** An approval window as Clockify writes it: `end` is its last second. */
const written = ({ start, end }: { start: string; end: string }) => ({
    start: start.replace(".000Z", "Z"),
    end: new Date(Date.parse(end) - 1000).toISOString().replace(".000Z", "Z"),
});

describe("approval periods", () => {
    it("covers the week that Clockify named in every recorded submission", () => {
        expect(recorded).toHaveLength(60);
        for (const { periodStart, person, start, end } of recorded) {
            expect({ periodStart, ...written(coveredApprovalPeriod(periodStart.slice(0, 10), person)) }).toEqual({ periodStart, start, end });
        }
    });

    it("leaves out the day of the three submissions that Clockify refused because the week was empty", () => {
        const empty = weeks.filter(({ response }) => response?.message === "No time or expenses in this period.");
        const work = "2016-08-02"; // The owner's only entry of that time is on this Tuesday.
        expect(empty).toHaveLength(3);
        for (const { request } of empty) {
            expect(coveredApprovalPeriod(request.body!.periodStart!.slice(0, 10), callers.get("owner")!).from > work).toBe(true);
        }
        expect(coveredApprovalPeriod("2016-07-27", callers.get("owner")!)).toMatchObject({ from: "2016-07-27", through: work });
    });

    it("gives a periodStart that Clockify took for the same week", () => {
        const sent = recorded.filter(({ periodStart, person, start }) => {
            const period = approvalPeriod(coveredApprovalPeriod(periodStart.slice(0, 10), person).from, person);
            return period.periodStart === periodStart && written(period).start === start;
        });
        expect(sent.map(({ periodStart }) => periodStart)).toEqual([
            "2016-07-27T00:00:00Z", "2016-11-16T00:00:00Z", "2016-11-14T00:00:00Z", "2016-11-16T00:00:00Z", "2016-10-26T00:00:00Z",
        ]);
    });

    it("finds the period that holds a day, and a periodStart that covers exactly this period", () => {
        const belgrade = { timeZone: "Europe/Belgrade", weekStart: "WEDNESDAY" } as const;
        expect(approvalPeriod("2026-03-10", belgrade)).toEqual({
            from: "2026-03-04",
            through: "2026-03-10",
            timeZone: "Europe/Belgrade",
            start: "2026-03-03T23:00:00.000Z",
            end: "2026-03-10T23:00:00.000Z",
            periodStart: "2026-03-04T00:00:00Z",
        });
        for (const timeZone of ["UTC", "Europe/Belgrade", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
            for (const weekStart of DAYS_OF_WEEK) {
                for (let day = 1; day <= 14; day += 1) {
                    const person = { timeZone, weekStart };
                    const period = approvalPeriod(`2026-03-${String(day).padStart(2, "0")}`, person);
                    expect(coveredApprovalPeriod(period.periodStart.slice(0, 10), person)).toEqual(period);
                }
            }
        }
    });

    // Inferred from the rule: no recorded person has a week that starts on SUNDAY.
    it("does not give the start of the period as periodStart: in Belgrade it names the week before a Sunday week", () => {
        const person = { timeZone: "Europe/Belgrade", weekStart: "SUNDAY" } as const;
        const period = approvalPeriod("2026-03-11", person);
        expect(period).toMatchObject({ from: "2026-03-08", start: "2026-03-07T23:00:00.000Z", periodStart: "2026-03-08T00:00:00Z" });
        expect(coveredApprovalPeriod(period.start.slice(0, 10), person).from).toBe("2026-03-01");
    });

    it.each([
        ["MONTHLY", "live-approval-months.json"],
        ["SEMI_MONTHLY", "live-approval-half-months.json"],
    ] as const)("covers the period that Clockify named in every recorded %s submission", (period, file) => {
        const rows = rowsOf(file);
        // The two people of the weeks: the member in UTC and the owner in Belgrade. The IDs of each recording are its own.
        const people = new Map(["member", "owner"].map((role) => [rows.find((row) => row.role === role && row.response?.userId)!.response.userId, callers.get(role)!]));
        const sent = rows.filter(({ request, response }) => request.body?.period === period && response?.dateRange);
        expect(sent).toHaveLength(16);
        for (const { request, response } of sent) {
            const { periodStart } = request.body!, person = people.get(response.owner!.userId)!;
            const { start, end } = response.dateRange!;
            expect({ periodStart, ...written(coveredApprovalPeriod(periodStart!.slice(0, 10), person, period)) }).toEqual({ periodStart, start, end });
        }
    });

    it("splits a month after its 15th day, and takes a month whole", () => {
        const person = { timeZone: "Europe/Belgrade", weekStart: "MONDAY" } as const;
        const days = (day: string, period: ClockifyApi.ApprovalPeriod) => {
            const { from, through, periodStart } = approvalPeriod(day, person, period);
            expect(coveredApprovalPeriod(from, person, period)).toEqual(approvalPeriod(day, person, period));
            return [from, through, periodStart];
        };
        expect(days("2028-02-15", "SEMI_MONTHLY")).toEqual(["2028-02-01", "2028-02-15", "2028-02-01T00:00:00Z"]);
        expect(days("2028-02-16", "SEMI_MONTHLY")).toEqual(["2028-02-16", "2028-02-29", "2028-02-16T00:00:00Z"]);
        expect(days("2026-12-31", "MONTHLY")).toEqual(["2026-12-01", "2026-12-31", "2026-12-01T00:00:00Z"]);
        expect(approvalPeriod("2026-03-20", person, "SEMI_MONTHLY")).toMatchObject({ start: "2026-03-15T23:00:00.000Z", end: "2026-03-31T22:00:00.000Z" });
    });

    it("refuses a day, a period and a week start that do not exist, and never takes a default week start", () => {
        const person = { timeZone: "UTC", weekStart: "MONDAY" } as const;
        for (const read of [approvalPeriod, coveredApprovalPeriod]) {
            expect(() => read("2026-02-30", person)).toThrow(RangeError);
            expect(() => read("2026-03-11T00:00:00Z", person)).toThrow(RangeError);
            expect(() => read("2026-03-11", person, "YEARLY" as never)).toThrow(RangeError);
            expect(() => read("2026-03-11", { timeZone: "UTC" } as never)).toThrow(/undefined is not a day of the week/);
        }
    });
});
