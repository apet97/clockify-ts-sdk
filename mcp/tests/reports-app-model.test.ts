import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";

import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { describe, expect, it } from "vitest";

import {
    BUDGET_WARNINGS,
    createReportsAppBudget,
    fitReportsAppModel,
    reportsAppModelBytes,
} from "../src/apps/report-app/model-budget.js";
import { isReportsAppModel } from "../src/apps/report-app/model-validation.js";
import { normalizeAttendanceReport } from "../src/apps/report-app/normalize-attendance.js";
import { normalizeDetailedReport } from "../src/apps/report-app/normalize-detailed.js";
import { normalizeExpenseReport } from "../src/apps/report-app/normalize-expense.js";
import { normalizeSummaryReport } from "../src/apps/report-app/normalize-summary.js";
import { normalizeWeeklyReport } from "../src/apps/report-app/normalize-weekly.js";

const RANGE = {
    dateRangeStart: "2026-08-03T00:00:00.000Z",
    dateRangeEnd: "2026-08-10T00:00:00.000Z",
    timeZone: "Europe/Belgrade",
};

describe("Reports App model normalization", () => {
    it("flattens summary hierarchy, bounds the chart, and ignores donutChart", () => {
        const groupOne = Array.from({ length: 14 }, (_, parent) => ({
            _id: `parent-${parent}`,
            name: `Parent ${parent}`,
            duration: 10_000 - parent,
            children: Array.from({ length: 8 }, (_, child) => ({
                _id: `child-${parent}-${child}`,
                name: `Child ${child}`,
                duration: child,
            })),
        }));
        const model = normalizeSummaryReport(
            {
                groupOne,
                groupTotals: { groupOneTotalCount: 14 },
                totals: [{ totalTime: 123_456, totalBillableTime: 100_000, entriesCount: 88 }],
                donutChart: [{ unsafe: "untyped chart data" }],
            },
            { ...RANGE, groups: ["PROJECT", "TASK"] },
        );

        expect(model.kind).toBe("summary");
        if (model.view.kind !== "summary") throw new Error("Expected summary view");
        expect(model.view.rows).toHaveLength(100);
        expect(model.view.chart).toHaveLength(13);
        expect(model.view.chart.at(-1)).toMatchObject({ label: "Other", aggregated: true });
        expect(model.view.topLevelAvailable).toBe(14);
        expect(JSON.stringify(model)).not.toContain("donutChart");
        expect(model.query).toMatchObject(RANGE);
        expect(reportsAppModelBytes(model)).toBeLessThanOrEqual(64 * 1_024);
    });

    it("reads the ID of a group from _id and gives none where a group names several records", () => {
        // The four forms of _id in spec/evidence/recordings: a text, a list for TAG and USER_GROUP, an object for TIMEENTRY, null for "without".
        const groupOne: ClockifyApi.GroupOneDto[] = [
            { _id: "p1", name: "Office", duration: 3_600, children: [{ _id: { PROJECT: "p1", TIMEENTRY: "Planning" }, name: "Planning", duration: 3_600 }] },
            { _id: ["t1"], name: "Focus", duration: 1_800 },
            { _id: null, duration: 900 },
        ];
        const summary = normalizeSummaryReport({ groupOne }, { ...RANGE, groups: ["PROJECT", "TIMEENTRY"] });
        if (summary.view.kind !== "summary") throw new Error("Expected summary view");
        expect(summary.view.rows.map((row) => row.id)).toEqual(["p1", null, null, null]);
        expect(summary.view.chart.map((row) => row.key)).toEqual(["p1", "group-1", "group-2"]);
        const weekly = normalizeWeeklyReport({ groupOne: [{ _id: "u1", name: "Ada", duration: 3_600 }] }, { ...RANGE, group: "USER" });
        if (weekly.view.kind !== "weekly") throw new Error("Expected weekly view");
        expect(weekly.view.rows.map((row) => row.id)).toEqual(["u1"]);
    });

    it("reads the ID of a tag and of an expense from _id", () => {
        const detailed = normalizeDetailedReport({ timeEntries: [{ _id: "e1", tags: [{ _id: "t1", name: "Focus" }] }] }, { ...RANGE, page: 1, pageSize: 50 });
        if (detailed.view.kind !== "detailed") throw new Error("Expected detailed view");
        expect(detailed.view.rows[0]).toMatchObject({ id: "e1", tags: [{ id: "t1", name: "Focus" }] });
        const expense = normalizeExpenseReport({ expenses: [{ _id: "x1", amount: 1 }] }, { ...RANGE, page: 1, pageSize: 50 });
        if (expense.view.kind !== "expense") throw new Error("Expected expense view");
        expect(expense.view.rows[0]).toMatchObject({ id: "x1" });
    });

    it("shows no billable time for a measure whose report always gives 0", () => {
        const billable = (totalBillableTime: number, amountShown?: string) => normalizeSummaryReport(
            { groupOne: [], totals: [{ totalTime: 3600, totalBillableTime, entriesCount: 1 }] },
            { ...RANGE, amountShown, groups: ["PROJECT"] },
        ).totals.billableSeconds;
        for (const measure of ["COST", "PROFIT", "HIDE_AMOUNT"]) expect(billable(0, measure)).toBeNull();
        expect(billable(0, "EARNED")).toBe(0);
        expect(billable(0)).toBe(0);
        expect(billable(1800, "COST")).toBe(1800);
    });

    it("gives a recorded entry its ID and says whether it is locked", () => {
        const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-approval-columns.json", import.meta.url), "utf8")) as {
            rows: { response: { timeentries: { _id: string; isLocked: boolean }[] } }[];
        };
        const report = rows[9]!.response;
        const { view } = normalizeDetailedReport(report, { ...RANGE, page: 1, pageSize: 50 });
        if (view.kind !== "detailed") throw new Error("Expected detailed view");
        expect(view.rows.length).toBeGreaterThan(0);
        expect(view.rows.map(({ id, locked }) => [id, locked])).toEqual(report.timeentries.map((entry) => [entry._id, entry.isLocked]));
    });

    it("gives a recorded expense its ID and says whether it is locked", () => {
        const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/reads-uncalled-project-manager.json", import.meta.url), "utf8")) as {
            rows: { response: { expenses: { _id: string; isLocked: boolean }[] } }[];
        };
        const report = rows[5]!.response;
        const { view } = normalizeExpenseReport(report, { ...RANGE, page: 1, pageSize: 50 });
        if (view.kind !== "expense") throw new Error("Expected expense view");
        expect(view.rows.length).toBeGreaterThan(0);
        expect(view.rows.map(({ id, locked }) => [id, locked])).toEqual(report.expenses.map((row) => [row._id, row.isLocked]));
    });

    it("normalizes both detailed spellings and prunes optional text and tags before rows", () => {
        const huge = "四".repeat(400);
        const entries = Array.from({ length: 50 }, (_, index) => ({
            ...(index === 0 ? { _id: "first-entry-id" } : { _id: `entry-${index}` }),
            description: huge,
            projectName: huge,
            projectColor: index === 0 ? "#2E756B" : "not-a-color",
            userName: `Person ${index}`,
            userEmail: `${huge}@example.test`,
            timeInterval: {
                start: `2026-08-03T0${index % 9}:00:00+02:00`,
                end: `2026-08-03T0${index % 9}:30:00+02:00`,
                duration: 1_800,
            },
            tags: Array.from({ length: 30 }, (_, tag) => ({ _id: `${index}-${tag}`, name: huge })),
        }));

        const lower = normalizeDetailedReport(
            { timeentries: entries, totals: [{ entriesCount: 50, totalTime: 90_000 }] },
            { ...RANGE, page: 21, pageSize: 50 },
        );
        const camel = normalizeDetailedReport(
            { timeEntries: entries, totals: [{ entriesCount: 50, totalTime: 90_000 }] },
            { ...RANGE, page: 21, pageSize: 50 },
        );

        expect(lower).toEqual(camel);
        if (lower.view.kind !== "detailed") throw new Error("Expected detailed view");
        expect(lower.view.rows).toHaveLength(50);
        expect(lower.view.rows[0]?.id).toBe("first-entry-id");
        expect(lower.view.rows[0]?.start).toBe("2026-08-03T00:00:00+02:00");
        expect(lower.query).toMatchObject({ page: 21, pageSize: 50 });
        expect(lower.view.paging).toMatchObject({ page: 21, pageSize: 50 });
        expect(lower.query.timeZone).toBe("Europe/Belgrade");
        expect(lower.limits.truncated).toBe(true);
        expect(lower.warnings.join(" ")).toMatch(/pruned before rows/i);
        expect(reportsAppModelBytes(lower)).toBeLessThanOrEqual(64 * 1_024);
        expect(
            lower.view.rows.every(
                (row) =>
                    Buffer.byteLength(row.description, "utf8") <= 512 &&
                    row.tags.length <= 20 &&
                    row.tags.every((tag) => Buffer.byteLength(tag.name, "utf8") <= 256),
            ),
        ).toBe(true);
    });

    it("produces an exact seven-day weekly grid with bounded groups and absent users", () => {
        const model = normalizeWeeklyReport(
            {
                totalsByDay: [
                    { date: "2026-08-03", duration: 3_600 },
                    { date: "2026-08-04", duration: 7_200 },
                ],
                groupOne: Array.from({ length: 60 }, (_, index) => ({
                    _id: `group-${index}`,
                    name: `Group ${index}`,
                    duration: index * 60,
                    days: [{ date: "2026-08-03", duration: index }],
                })),
                usersWithoutTime: Array.from({ length: 30 }, (_, index) => ({
                    id: `user-${index}`,
                    name: `User ${index}`,
                    email: `user-${index}@example.test`,
                })),
            },
            { ...RANGE, group: "USER" },
        );

        if (model.view.kind !== "weekly") throw new Error("Expected weekly view");
        expect(model.view.days.map((day) => day.date)).toEqual([
            "2026-08-03",
            "2026-08-04",
            "2026-08-05",
            "2026-08-06",
            "2026-08-07",
            "2026-08-08",
            "2026-08-09",
        ]);
        expect(model.view.rows).toHaveLength(50);
        expect(model.view.rows.every((row) => row.days.length === 7)).toBe(true);
        expect(model.view.usersWithoutTime).toHaveLength(25);
        expect(model.warnings.join(" ")).toMatch(/users without time were omitted/i);
        expect(model.limits.truncated).toBe(true);
    });

    // Clockify gives 0 in the days of a group for time without an amount, and the time itself in the days of its children.
    it.each([[125, "USER"], [128, "PROJECT"]] as const)("shows the hours of every day of weekly row %i", (index, group) => {
        const recording = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/report-surface-summary-weekly.json", import.meta.url), "utf8")) as { rows: { request: { body: { dateRangeStart: string; dateRangeEnd: string } }; response: ClockifyApi.WeeklyReportResponse }[] };
        const { request: { body: { dateRangeStart, dateRangeEnd } }, response } = recording.rows[index]!;
        const { view } = normalizeWeeklyReport(response, { dateRangeStart, dateRangeEnd, group });
        if (view.kind !== "weekly") throw new Error("Expected weekly view");
        expect(view.rows).toHaveLength(5);
        for (const { days, durationSeconds } of view.rows) expect(days.reduce((sum, day) => sum + (day.durationSeconds ?? 0), 0)).toBe(durationSeconds);
    });

    it("does not positionally assign unknown or malformed day totals", () => {
        const model = normalizeWeeklyReport(
            {
                totalsByDay: [
                    { date: "2099-01-01", duration: 9_999 },
                    { date: "2026-08-03-invalid", duration: 8_888 },
                    { date: "2026-08-04", duration: 7_200 },
                ],
            },
            { ...RANGE, group: "USER" },
        );

        if (model.view.kind !== "weekly") throw new Error("Expected weekly view");
        expect(model.view.days[0]).toMatchObject({
            date: "2026-08-03",
            durationSeconds: null,
            amount: null,
        });
        expect(model.view.days[1]).toMatchObject({
            date: "2026-08-04",
            durationSeconds: 7_200,
        });
        expect(model.warnings).toContain(BUDGET_WARNINGS.weeklyDays);
    });

    it("aligns weekly date extraction with accepted Clockify timestamp variants", () => {
        const model = normalizeWeeklyReport(
            {
                totalsByDay: [{ date: "2026-08-03t00:00:00Z", duration: 3_600 }],
            },
            {
                dateRangeStart: "2026-08-03t00:00:00Z",
                dateRangeEnd: "2026-08-10t00:00:00Z",
                group: "USER",
            },
        );

        if (model.view.kind !== "weekly") throw new Error("Expected weekly view");
        expect(model.view.days[0]).toMatchObject({
            date: "2026-08-03",
            durationSeconds: 3_600,
        });
        expect(model.warnings).not.toContain(BUDGET_WARNINGS.weeklyDays);
    });

    it("rejects malformed group-day timestamps and keeps canonical day labels", () => {
        const model = normalizeWeeklyReport(
            {
                groupOne: [
                    {
                        _id: "one",
                        name: "One",
                        days: [
                            { date: "2026-08-03Tnot-a-time", duration: 123 },
                            { date: "2026-08-03T24:00:00Z", duration: 234 },
                            { date: "2026-08-03T00:00", duration: 345 },
                            { date: "2026-08-03T00:00:00.1234567890Z", duration: 345 },
                            { date: "2026-08-03t00:00:00Z", duration: 456 },
                        ],
                    },
                ],
            },
            { ...RANGE, group: "USER" },
        );

        if (model.view.kind !== "weekly") throw new Error("Expected weekly view");
        expect(model.view.rows[0]?.days[0]).toMatchObject({
            date: "2026-08-03",
            durationSeconds: 456,
        });
        expect(model.warnings).toContain(BUDGET_WARNINGS.weeklyDays);
    });

    it("omits valid group days outside the requested week", () => {
        const model = normalizeWeeklyReport(
            {
                groupOne: [
                    {
                        _id: "one",
                        name: "One",
                        days: [
                            { date: "2099-01-01", duration: 999 },
                            { date: "2026-08-03", duration: 123 },
                        ],
                    },
                ],
            },
            { ...RANGE, group: "USER" },
        );

        if (model.view.kind !== "weekly") throw new Error("Expected weekly view");
        expect(model.view.rows[0]?.days[0]).toMatchObject({ durationSeconds: 123 });
        expect(model.warnings).toContain(BUDGET_WARNINGS.weeklyDays);
    });

    it("does not reuse malformed group days for synthetic weekly labels", () => {
        const model = normalizeWeeklyReport(
            {
                groupOne: [
                    {
                        _id: "one",
                        name: "One",
                        days: [{ date: "not-a-date", duration: 123 }],
                    },
                ],
            },
            { dateRangeStart: "not-a-date", dateRangeEnd: "also-not-a-date", group: "USER" },
        );

        if (model.view.kind !== "weekly") throw new Error("Expected weekly view");
        expect(model.view.rows[0]?.days).toHaveLength(7);
        expect(model.view.rows[0]?.days.every((day) => day.durationSeconds === null)).toBe(true);
    });

    it("does not roll an impossible requested start date into a different week", () => {
        const model = normalizeWeeklyReport(
            {
                totalsByDay: [{ date: "2026-03-02", duration: 123 }],
                groupOne: [
                    {
                        _id: "one",
                        name: "One",
                        days: [{ date: "2026-03-02", duration: 123 }],
                    },
                ],
            },
            {
                dateRangeStart: "2026-02-30T00:00:00Z",
                dateRangeEnd: "2026-03-09T00:00:00Z",
                group: "USER",
            },
        );

        if (model.view.kind !== "weekly") throw new Error("Expected weekly view");
        expect(model.view.days.map((day) => day.date)).toEqual([
            "day-1",
            "day-2",
            "day-3",
            "day-4",
            "day-5",
            "day-6",
            "day-7",
        ]);
        expect(model.view.rows[0]?.days.every((day) => day.durationSeconds === null)).toBe(true);
    });

    it("uses synthetic labels when a seven-day grid would leave the four-digit date range", () => {
        const model = normalizeWeeklyReport(
            {},
            {
                dateRangeStart: "9999-12-29T00:00:00.000Z",
                dateRangeEnd: "10000-01-05T00:00:00.000Z",
                group: "USER",
            },
        );

        if (model.view.kind !== "weekly") throw new Error("Expected weekly view");
        expect(model.view.days.map((day) => day.date)).toEqual([
            "day-1",
            "day-2",
            "day-3",
            "day-4",
            "day-5",
            "day-6",
            "day-7",
        ]);
    });

    it("fails closed on sparse weekly response arrays", () => {
        const groupOne = new Array<ClockifyApi.GroupOneDto>(2);
        groupOne[1] = { _id: "group", name: "Group" };
        const totalsByDay = new Array<ClockifyApi.DailyTotalDto>(2);
        totalsByDay[1] = { date: "2026-08-03", duration: 1 };
        const usersWithoutTime = new Array<ClockifyApi.UserDto>(2);
        usersWithoutTime[1] = { id: "user", name: "User" };

        for (const response of [{ groupOne }, { totalsByDay }, { usersWithoutTime }]) {
            expect(() => normalizeWeeklyReport(response, { ...RANGE, group: "USER" })).toThrow(
                /sparse entries/u,
            );
        }
    });

    it("fails closed on malformed weekly object entries", () => {
        const malformedTotals = [null] as unknown as ClockifyApi.DailyTotalDto[];
        const malformedUsers = [null] as unknown as ClockifyApi.UserDto[];
        expect(() =>
            normalizeWeeklyReport(
                { totalsByDay: malformedTotals },
                { ...RANGE, group: "USER" },
            ),
        ).toThrow(/totalsByDay.*object/u);
        expect(() =>
            normalizeWeeklyReport(
                { usersWithoutTime: malformedUsers },
                { ...RANGE, group: "USER" },
            ),
        ).toThrow(/usersWithoutTime|object/u);
    });

    it("bounds deeply nested summary groups without relying on call-stack depth", () => {
        let nested: ClockifyApi.GroupOneDto = { _id: "leaf", name: "Leaf" };
        for (let depth = 0; depth < 10_000; depth += 1) {
            nested = {
                _id: `node-${depth}`,
                name: `Node ${depth}`,
                children: [nested],
            };
        }

        const model = normalizeSummaryReport(
            { groupOne: [nested] },
            { ...RANGE, groups: ["PROJECT"] },
        );

        if (model.view.kind !== "summary") throw new Error("Expected summary view");
        expect(model.view.rows.length).toBeLessThanOrEqual(33);
        expect(model.limits.available).toBeNull();
        expect(model.warnings).toContain(BUDGET_WARNINGS.summaryTraversal);
        expect(reportsAppModelBytes(model)).toBeLessThanOrEqual(64 * 1_024);
    });

    it("bounds summary node and chart scans before rendering large flat responses", () => {
        const model = normalizeSummaryReport(
            {
                groupOne: Array.from({ length: 3_000 }, (_, index) => ({
                    _id: `group-${index}`,
                    name: `Group ${index}`,
                    duration: index,
                })),
            },
            { ...RANGE, groups: ["PROJECT"] },
        );

        if (model.view.kind !== "summary") throw new Error("Expected summary view");
        expect(model.view.rows).toHaveLength(100);
        expect(model.view.chart).toHaveLength(13);
        expect(model.view.chart.at(-1)).toMatchObject({
            label: "Other",
            aggregated: true,
            durationSeconds: null,
            amount: null,
        });
        expect(model.limits.available).toBeNull();
        expect(model.warnings).toContain(BUDGET_WARNINGS.summaryTraversal);
        expect(model.warnings).toContain(BUDGET_WARNINGS.chart);
        expect(reportsAppModelBytes(model)).toBeLessThanOrEqual(64 * 1_024);
    });

    it("ranks top-level amounts beyond the visible table and excludes missing metrics", () => {
        const groupOne = Array.from({ length: 110 }, (_, index) => ({
            name: `Group ${index}`, duration: 110 - index, amount: index,
        }));
        const model = normalizeSummaryReport({
            groupOne: [...groupOne, { name: "Amount only", amount: 50_000 }],
        }, { ...RANGE, groups: ["PROJECT"] });
        if (model.view.kind !== "summary") throw new Error("Expected summary");
        expect(model.view.amountChart?.[0]).toMatchObject({ label: "Amount only", amount: 50_000 });
        expect(model.view.chart[0]?.label).toBe("Group 0");
        expect(model.view.rows.some((row) => row.label === "Amount only")).toBe(false);
        expect(isReportsAppModel(model)).toBe(true);
        expect(isReportsAppModel({ ...model, view: { ...model.view, amountChart: [{}] } })).toBe(false);
    });

    it("reduces both ranked cohorts before ledger rows and preserves known remainders", () => {
        const model = normalizeSummaryReport({
            groupOne: Array.from({ length: 20 }, (_, i) => ({
                name: `Group ${i}`, amount: i + 1, duration: 20 - i,
            })),
        }, { ...RANGE, groups: ["PROJECT"] });
        if (model.view.kind !== "summary" || !model.view.amountChart) throw new Error("Missing amount cohort");
        const initialBytes = reportsAppModelBytes(model);
        model.view.rows[0]!.path.push("x".repeat(64 * 1024 - initialBytes + 600));
        fitReportsAppModel(model, createReportsAppBudget());
        expect(reportsAppModelBytes(model)).toBeLessThanOrEqual(64 * 1024);
        expect(model.view.rows).toHaveLength(20);
        for (const [chart, metric] of [[model.view.chart, "durationSeconds"], [model.view.amountChart, "amount"]] as const) {
            expect(chart.length).toBeLessThan(13);
            expect(chart.at(-1)).toMatchObject({ label: "Other", aggregated: true });
            expect(chart.reduce((total, row) => total + (row[metric] ?? 0), 0)).toBe(210);
        }
    });

    it("fails closed on sparse summary group arrays", () => {
        const groups = new Array<ClockifyApi.GroupOneDto>(3);
        groups[0] = { _id: "first", name: "First" };
        groups[2] = { _id: "third", name: "Third" };

        expect(() =>
            normalizeSummaryReport({ groupOne: groups }, { ...RANGE, groups: ["PROJECT"] }),
        ).toThrow(/group entries must be objects/u);
    });

    it("keeps overflowed chart aggregates unknown instead of emitting Infinity", () => {
        const model = normalizeSummaryReport(
            {
                groupOne: Array.from({ length: 15 }, (_, index) => ({
                    _id: `group-${index}`,
                    name: `Group ${index}`,
                    duration: Number.MAX_VALUE,
                })),
            },
            { ...RANGE, groups: ["PROJECT"] },
        );

        if (model.view.kind !== "summary") throw new Error("Expected summary view");
        expect(model.view.chart.at(-1)).toMatchObject({
            label: "Other",
            durationSeconds: null,
            aggregated: true,
        });
        expect(isReportsAppModel(model)).toBe(true);
    });

    it("maps attendance break explicitly, aggregates rendered rows, and omits avatars", () => {
        const entities = Array.from({ length: 55 }, (_, index) => ({
            userId: `user-${index}`,
            userName: `User ${index}`,
            date: `2026-08-${String((index % 7) + 3).padStart(2, "0")}`,
            totalDuration: 28_800,
            break: 1_800,
            overtime: index,
            timeOff: 0,
            hasRunningEntry: index === 0,
            imageUrl: `https://external.example/avatar-${index}.png`,
        }));
        const model = normalizeAttendanceReport({ entities }, { ...RANGE, page: 1, pageSize: 50 });

        if (model.view.kind !== "attendance") throw new Error("Expected attendance view");
        expect(model.view.rows).toHaveLength(50);
        expect(model.view.rows[0]).toMatchObject({ breakSeconds: 1_800, running: true });
        expect(model.view.aggregates.workSeconds).toBe(50 * 28_800);
        expect(model.view.chart).toHaveLength(12);
        expect(JSON.stringify(model)).not.toContain("external.example");
    });

    it("bounds expense rows and current-page chart without inventing money or receipt actions", () => {
        const expenses = Array.from({ length: 55 }, (_, index) => ({
            currency: "USD",
            _id: `expense-${index}`,
            date: "2026-08-03T00:00:00.000Z",
            categoryName: `Category ${index % 14}`,
            projectName: `Project ${index}`,
            projectColor: index === 0 ? "#B7682B" : "javascript:red",
            userName: `User ${index}`,
            notes: "Receipt note",
            amount: index + 0.5,
            quantity: 1,
            fileName: `receipt-${index}.pdf`,
        }));
        const model = normalizeExpenseReport(
            {
                expenses,
                totals: { expensesCount: 55, totalAmount: 1_540, totalAmountBillable: 800 },
            },
            { ...RANGE, page: 1, pageSize: 50 },
        );

        if (model.view.kind !== "expense") throw new Error("Expected expense view");
        expect(model.view.rows).toHaveLength(50);
        expect(model.view.chart).toHaveLength(12);
        expect(model.view.chart.at(-1)).toMatchObject({ label: "Other", aggregated: true });
        expect(model.view.rows[0]?.amount).toBe(0.5);
        expect(model.currency).toBe("USD");
        expect(JSON.stringify(model)).not.toMatch(/download|https?:\/\//iu);
        expect(reportsAppModelBytes(model)).toBeLessThanOrEqual(64 * 1_024);
    });

    it.each([49, 50])(
        "does not claim an exact total for %i-row pages without an upstream count",
        (count) => {
            const paging = { ...RANGE, page: 1, pageSize: 50 };
            const detailed = normalizeDetailedReport(
                {
                    timeEntries: Array.from({ length: count }, (_, index) => ({
                        id: `entry-${index}`,
                        tags: [],
                    })),
                },
                paging,
            );
            const attendance = normalizeAttendanceReport(
                {
                    entities: Array.from({ length: count }, (_, index) => ({
                        userId: "one-user",
                        date: `2026-08-${String((index % 7) + 3).padStart(2, "0")}`,
                    })),
                },
                paging,
            );
            const expense = normalizeExpenseReport(
                {
                    expenses: Array.from({ length: count }, (_, index) => ({
                        _id: `expense-${index}`,
                    })),
                },
                paging,
            );

            for (const model of [detailed, attendance, expense]) {
                expect(model.limits).toMatchObject({
                    shown: count,
                    available: null,
                    omitted: null,
                    truncated: count === 50,
                });
                expect(model.totals.entriesCount).toBeNull();
                if (
                    model.view.kind !== "detailed" &&
                    model.view.kind !== "attendance" &&
                    model.view.kind !== "expense"
                ) {
                    throw new Error("Expected a paged report view");
                }
                expect(model.view.paging.mayHaveNext).toBe(count === 50);
            }
        },
    );

    it("receipts amount-total caps as truncation instead of silently slicing", () => {
        const model = normalizeSummaryReport(
            {
                groupOne: [],
                totals: [
                    {
                        amounts: Array.from({ length: 25 }, (_, index) => ({
                            type: "EARNED" as const,
                            value: index,
                        })),
                    },
                ],
            },
            { ...RANGE, groups: ["PROJECT"] },
        );

        expect(model.totals.amounts).toHaveLength(20);
        expect(model.limits.truncated).toBe(true);
        expect(model.warnings).toContain(BUDGET_WARNINGS.totals);
    });

    it("receipts byte-budget removal of totals and ancillary chart data", () => {
        const model = normalizeSummaryReport(
            {
                groupOne: Array.from({ length: 12 }, (_, index) => ({
                    _id: `group-${index}`,
                    name: `Group ${index}`,
                    duration: index,
                })),
            },
            { ...RANGE, groups: ["PROJECT"] },
        );
        if (model.view.kind !== "summary") throw new Error("Expected summary view");
        model.totals.amounts = Array.from({ length: 20 }, (_, index) => ({
            type: `TOTAL_${index}`,
            value: index,
        }));
        const firstRow = model.view.rows[0];
        if (!firstRow) throw new Error("Expected a summary row");
        firstRow.path = ["x".repeat(80_000)];

        const fitted = fitReportsAppModel(model, createReportsAppBudget());

        expect(fitted.totals.amounts).toHaveLength(0);
        expect(fitted.view.kind === "summary" ? fitted.view.chart : []).toHaveLength(0);
        expect(fitted.limits.truncated).toBe(true);
        expect(fitted.warnings).toContain(BUDGET_WARNINGS.totals);
        expect(fitted.warnings).toContain(BUDGET_WARNINGS.chart);
        expect(reportsAppModelBytes(fitted)).toBeLessThanOrEqual(64 * 1_024);
    });

    it("receipts byte-budget removal of users without time", () => {
        const model = normalizeWeeklyReport(
            {
                groupOne: [{ _id: "one", name: "One", duration: 1 }],
                usersWithoutTime: Array.from({ length: 25 }, (_, index) => ({
                    id: `user-${index}`,
                    name: `User ${index}`,
                    email: `user-${index}@example.test`,
                })),
            },
            { ...RANGE, group: "USER" },
        );
        if (model.view.kind !== "weekly") throw new Error("Expected weekly view");
        const firstRow = model.view.rows[0];
        if (!firstRow) throw new Error("Expected a weekly row");
        firstRow.label = "x".repeat(80_000);

        const fitted = fitReportsAppModel(model, createReportsAppBudget());

        expect(fitted.view.kind === "weekly" ? fitted.view.usersWithoutTime : []).toHaveLength(0);
        expect(fitted.limits.truncated).toBe(true);
        expect(fitted.warnings).toContain(BUDGET_WARNINGS.usersWithoutTime);
        expect(reportsAppModelBytes(fitted)).toBeLessThanOrEqual(64 * 1_024);
    });

    it("prunes attendance date, start, and end fields before primary rows", () => {
        const model = normalizeAttendanceReport(
            {
                entities: Array.from({ length: 50 }, (_, index) => ({
                    userId: `user-${index}`,
                    userName: `User ${index}`,
                    totalDuration: 1,
                })),
            },
            { ...RANGE, page: 1, pageSize: 50 },
        );
        if (model.view.kind !== "attendance") throw new Error("Expected attendance view");
        for (const row of model.view.rows) {
            row.date = "d".repeat(1_000);
            row.startTime = "s".repeat(1_000);
            row.endTime = "e".repeat(1_000);
        }

        const fitted = fitReportsAppModel(model, createReportsAppBudget());

        expect(fitted.view.kind === "attendance" ? fitted.view.rows : []).toHaveLength(50);
        expect(
            fitted.view.kind === "attendance" &&
                fitted.view.rows.some(
                    (row) => row.date === null || row.startTime === null || row.endTime === null,
                ),
        ).toBe(true);
        expect(fitted.warnings).toContain(BUDGET_WARNINGS.optional);
        expect(fitted.limits.truncated).toBe(true);
        expect(reportsAppModelBytes(fitted)).toBeLessThanOrEqual(64 * 1_024);
    });
});

describe("Reports App budget fitting cost (security-deep-audit)", () => {
    it("does not re-serialize the whole model once per pruned field on adversarial input", () => {
        const quotes = '"'.repeat(256);
        const entries = Array.from({ length: 50 }, (_, index) => ({
            id: `entry-${index}`,
            description: '"'.repeat(600),
            userName: quotes,
            userEmail: quotes,
            projectName: quotes,
            taskName: quotes,
            clientName: quotes,
            timeInterval: { start: "2026-08-03T08:00:00Z", end: "2026-08-03T09:00:00Z", duration: 3_600 },
            tags: Array.from({ length: 20 }, (_, tag) => ({ _id: `tag-${tag}`, name: quotes })),
        }));
        const original = JSON.stringify;
        let fullModelSerializations = 0;
        const spy = function (this: unknown, ...args: Parameters<typeof JSON.stringify>) {
            const value = args[0] as { limits?: unknown; view?: unknown } | null;
            if (value !== null && typeof value === "object" && "limits" in value && "view" in value) {
                fullModelSerializations += 1;
            }
            return original.apply(JSON, args);
        } as typeof JSON.stringify;
        JSON.stringify = spy;
        let model: ReturnType<typeof normalizeDetailedReport>;
        try {
            model = normalizeDetailedReport(
                { timeEntries: entries, totals: [{ entriesCount: 50 }] },
                { ...RANGE, page: 1, pageSize: 50 },
            );
        } finally {
            JSON.stringify = original;
        }
        expect(reportsAppModelBytes(model)).toBeLessThanOrEqual(64 * 1_024);
        expect(model.view.rows.length).toBeGreaterThan(0);
        expect(fullModelSerializations).toBeLessThanOrEqual(64);
    });
});

describe("Reports App paged limits (security-deep-audit)", () => {
    it("measures omitted rows against this page, not the whole multi-page report", () => {
        const entries = Array.from({ length: 50 }, (_, index) => ({ id: `e${index}`, description: `d${index}`, tags: [] }));
        const detailed = normalizeDetailedReport(
            { timeEntries: entries, totals: [{ entriesCount: 150 }] },
            { ...RANGE, page: 3, pageSize: 50 },
        );
        expect(detailed.limits).toMatchObject({ shown: 50, available: 50, omitted: 0, truncated: false });
        expect(detailed.totals.entriesCount).toBe(150);

        const first = normalizeDetailedReport(
            { timeEntries: entries, totals: [{ entriesCount: 150 }] },
            { ...RANGE, page: 1, pageSize: 50 },
        );
        expect(first.limits).toMatchObject({ shown: 50, available: 50, omitted: 0, truncated: true });

        const expenses = Array.from({ length: 20 }, (_, index) => ({ _id: `x${index}`, amount: 1 }));
        const expense = normalizeExpenseReport(
            { expenses, totals: { expensesCount: 120 } },
            { ...RANGE, page: 3, pageSize: 50 },
        );
        expect(expense.limits).toMatchObject({ shown: 20, available: 20, omitted: 0, truncated: false });
    });

    it("never emits a model its own client validator rejects for odd totals", () => {
        const entries = [{ id: "e1", description: "d", tags: [] }];
        for (const entriesCount of [2.5, -1, Number.MAX_VALUE]) {
            const model = normalizeDetailedReport(
                { timeEntries: entries, totals: [{ entriesCount }] },
                { ...RANGE, page: 1, pageSize: 50 },
            );
            expect(isReportsAppModel(JSON.parse(JSON.stringify(model))), String(entriesCount)).toBe(true);
        }
    });
});

describe("Reports App overflowed sums (security-deep-audit)", () => {
    it("never emits an aggregate that JSON turns into null (Infinity) and the client validator rejects", () => {
        const attendance = normalizeAttendanceReport(
            {
                entities: [
                    { userId: "u1", userName: "A", totalDuration: 1e308, overtime: 1e308 },
                    { userId: "u1", userName: "A", totalDuration: 1e308, overtime: 1e308 },
                ],
            },
            { ...RANGE, page: 1, pageSize: 50 },
        );
        expect(isReportsAppModel(JSON.parse(JSON.stringify(attendance)))).toBe(true);
        const expense = normalizeExpenseReport(
            {
                expenses: [
                    { _id: "a", categoryName: "T", amount: 1.5e308 },
                    { _id: "b", categoryName: "T", amount: 1.5e308 },
                ],
            },
            { ...RANGE, page: 1, pageSize: 50 },
        );
        expect(isReportsAppModel(JSON.parse(JSON.stringify(expense)))).toBe(true);
    });
});
