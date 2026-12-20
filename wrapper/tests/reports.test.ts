import { describe, expect, it } from "vitest";

import {
    attendanceEntries,
    attendanceTimes,
    detailedAmount,
    detailedEntries,
    detailedFields,
    detailedFilter,
    detailedRowId,
    detailedTags,
    expenseReportAmount,
    reportTotals,
    summaryFilter,
    summaryGroups,
    weeklyFilter,
} from "../reports.js";

describe("summaryFilter", () => {
    it("requires groups and passes optional sort/chart through", () => {
        expect(summaryFilter(["PROJECT"])).toEqual({ groups: ["PROJECT"] });
        expect(summaryFilter(["PROJECT", "USER"], { sortColumn: "DURATION", summaryChartType: "PROJECT" })).toEqual({
            groups: ["PROJECT", "USER"],
            sortColumn: "DURATION",
            summaryChartType: "PROJECT",
        });
    });
});

describe("detailedFilter", () => {
    it("defaults to page 1", () => {
        expect(detailedFilter()).toEqual({ page: 1 });
    });
    it("passes pageSize/sortColumn through", () => {
        expect(detailedFilter({ page: 2, pageSize: 50, sortColumn: "DATE" })).toEqual({
            page: 2,
            pageSize: 50,
            sortColumn: "DATE",
        });
    });
    it("passes auditFilter and options through", () => {
        expect(
            detailedFilter({
                page: 3,
                auditFilter: { withoutProject: true, duration: 60 },
                options: { totals: "CALCULATE" },
            }),
        ).toEqual({
            page: 3,
            auditFilter: { withoutProject: true, duration: 60 },
            options: { totals: "CALCULATE" },
        });
    });
});

describe("weeklyFilter", () => {
    it("defaults the subgroup to TIME", () => {
        expect(weeklyFilter("USER")).toEqual({ group: "USER", subgroup: "TIME" });
        expect(weeklyFilter("PROJECT", "TIME")).toEqual({ group: "PROJECT", subgroup: "TIME" });
    });
});

describe("detailedEntries", () => {
    it("coalesces the timeEntries and lowercase timeentries spellings", () => {
        expect(detailedEntries({ timeEntries: [{ description: "a" }] })).toEqual([{ description: "a" }]);
        expect(detailedEntries({ timeentries: [{ description: "b" }] })).toEqual([{ description: "b" }]);
        expect(detailedEntries({})).toEqual([]);
    });
});

describe("detailed rows", () => {
    it("reads the row ID from each report format", () => {
        expect(detailedRowId({ id: "first", _id: "other" })).toBe("first");
        expect(detailedRowId({ get_id: "second" })).toBe("second");
        expect(detailedRowId({ _id: "third" })).toBe("third");
        expect(detailedRowId({})).toBeUndefined();
    });

    it("keeps every field value and rejects a missing ID", () => {
        const customFields = [{ customFieldId: "one", value: ["a", "b"] }, { customFieldId: "two", value: null }];
        expect(detailedFields({ customFields })).toEqual(customFields);
        expect(detailedFields({})).toEqual([]);
        expect(() => detailedFields({ customFields: [{}] })).toThrow(TypeError);
        expect(() => detailedFields({ customFields: "one" })).toThrow(TypeError);
    });

    it("keeps each tag ID once and keeps known names", () => {
        const tags = [{ id: "a", name: "Alpha" }, { _id: "b", name: "Beta" }];
        expect(detailedTags({ tags, tagIds: ["a", "c"] })).toEqual([
            { id: "a", name: "Alpha" }, { id: "b", name: "Beta" }, { id: "c" },
        ]);
        expect(detailedTags({})).toEqual([]);
    });

    it("reads the reported expense amount with the row currency", () => {
        const row = { amount: 234.5, currency: "USD" };
        expect(expenseReportAmount(row)).toEqual({ value: 234.5, currency: "USD" });
        expect(expenseReportAmount({ amount: 0 })).toEqual({ value: 0 });
        expect(expenseReportAmount({})).toBeUndefined();
    });
});

describe("attendanceEntries", () => {
    it("reads both documented and live attendance lists", () => {
        const rows = [{ overtime: 1800 }];
        expect(attendanceEntries({ entities: rows })).toBe(rows);
        expect(attendanceEntries({ groupOne: rows })).toBe(rows);
        expect(attendanceEntries({})).toEqual([]);
    });
});

describe("attendanceTimes", () => {
    it("accepts the local time fields on the attendance report", () => {
        const startTime = "2026-12-07T09:00:00";
        const endTime = "2026-12-07T18:00:00";
        expect(attendanceTimes({ zonedStart: startTime, zonedEnd: endTime })).toEqual({ startTime, endTime });
        expect(attendanceTimes({ startTime, endTime })).toEqual({ startTime, endTime });
        expect(attendanceTimes({ zonedStart: null })).toEqual({});
    });
});

describe("detailedAmount", () => {
    it("reads the selected measure when the response includes named amounts", () => {
        const row = { amount: 23, costAmount: 0, earnedAmount: 23, profitAmount: 23 };
        expect(detailedAmount(row, "COST", "COST")).toEqual({ value: 0 });
        expect(detailedAmount(row, "EARNED", "EARNED")).toEqual({ value: 23 });
        expect(detailedAmount(row, "PROFIT", "HIDE_AMOUNT")).toBeUndefined();
    });
    it("preserves fractions and keeps a hidden amount distinct from zero", () => {
        const row = { currency: "EUR", amount: 12.345, amounts: [{ type: "COST", value: 0 }] };
        expect(detailedAmount(row, "COST")).toEqual({ currency: "EUR", value: 0 });
        expect(detailedAmount(row, "EARNED", "EARNED")).toEqual({ currency: "EUR", value: 12.345 });
        expect(detailedAmount(row, "EARNED", "COST")).toBeUndefined();
        expect(detailedAmount({ rate: 300 }, "COST", "COST")).toBeUndefined();
    });
});

describe("summaryGroups / reportTotals", () => {
    it("returns groupOne / totals, or empty arrays", () => {
        expect(summaryGroups({ groupOne: [{}] })).toEqual([{}]);
        expect(summaryGroups({})).toEqual([]);
        expect(reportTotals({ totals: [{}] })).toEqual([{}]);
        expect(reportTotals({})).toEqual([]);
    });
});
