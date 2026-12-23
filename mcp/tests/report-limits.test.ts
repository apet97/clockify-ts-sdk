import { describe, expect, it } from "vitest";

import { session, type Json } from "./twin-session.js";

// What a report leaves out or ignores, checked against the time that the twin holds.

const MARCH = { dateRangeStart: "2026-03-02T00:00:00.000Z", dateRangeEnd: "2026-03-08T23:59:59.999Z" };
const UTC = { timeZone: "UTC" };

async function worked(...entries: [start: string, end: string][]) {
    const run = await session({ decisions: "model" });
    const ws = { workspaceId: run.workspaceId };
    const project = await run.client.projects.create({ ...ws, name: "Night" });
    for (const [start, end] of entries) await run.client.timeEntries.create({ ...ws, start, end, projectId: project.id!, description: "Work" });
    const read = async (name: string, args: Json) => {
        const result = await run.call(name, args);
        return { ...result, ...(JSON.parse(result.text) as { meta?: Json; data?: Json }) };
    };
    return { ...run, projectId: project.id!, read };
}

describe("a weekly report", () => {
    // live-attendance-more.json rows 59 to 61: Clockify counts an entry that starts at the eighth midnight.
    it.each(["2026-03-08", "2026-03-09", "2026-03-09T00:00:00Z", "2026-03-09T00:00:00"])("to %s has the entries of its seven days only", async (dateRangeEnd) => {
        const { read } = await worked(["2026-03-04T09:00:00Z", "2026-03-04T11:00:00Z"], ["2026-03-09T00:00:00Z", "2026-03-09T06:00:00Z"]);
        const { data } = await read("clockify_reports_weekly", { dateRangeStart: "2026-03-02", dateRangeEnd, weeklyFilter: { group: "PROJECT", subgroup: "TIME" }, extra: UTC });
        expect(data).toMatchObject({ totals: [{ totalTime: 7200, entriesCount: 1 }] });
    });
});

describe("an attendance report", () => {
    // The reply is the same without them: live-attendance-more.json rows 40 to 45, live-attendance-by-billable.json rows 16 to 18 and
    // live-open-attendance-filters.json rows 21 to 33.
    const chosen = { ids: ["64a000000000000000000001"], contains: "CONTAINS", status: "ALL" };
    it.each([
        ["projects", chosen], ["clients", chosen], ["tasks", chosen], ["tags", { ids: chosen.ids, containedInTimeentry: "CONTAINS", status: "ALL" }],
        ["billable", true], ["description", "Call"], ["withoutDescription", true], ["approvalState", "APPROVED"], ["invoicingState", "INVOICED"],
        ["customFields", [{ id: chosen.ids[0], value: "x" }]],
    ])("refuses the filter %s, which Clockify ignores", async (filter, value) => {
        const { read } = await worked();
        const refused = await read("clockify_reports_attendance", { ...MARCH, attendanceFilter: {}, extra: { ...UTC, [filter]: value } });
        expect(refused.isError).toBe(true);
        expect(refused.text).toContain(filter);
    });
});

describe("a report with more rows than its page", () => {
    const days = [["2026-03-03T09:00:00Z", "2026-03-03T10:00:00Z"], ["2026-03-04T09:00:00Z", "2026-03-04T10:00:00Z"], ["2026-03-05T09:00:00Z", "2026-03-05T10:00:00Z"]] as [string, string][];

    it.each([["clockify_reports_detailed", "detailedFilter"], ["clockify_reports_attendance", "attendanceFilter"]])("%s says so", async (tool, filter) => {
        const { read } = await worked(...days);
        const page = async (pageSize: number) => (await read(tool, { ...MARCH, extra: UTC, [filter]: { page: 1, pageSize } })).meta;
        expect(await page(2)).toMatchObject({ page: 1, count: 2, hasMore: true });
        expect(await page(200)).toMatchObject({ page: 1, hasMore: false });
    });
});

describe("a report with dates", () => {
    // report-surface-edges.json row 66: beside the dates, Clockify uses LAST_WEEK and ignores them.
    it.each(["summary", "detailed", "weekly", "attendance", "expense"])("clockify_reports_%s takes no relative range that would replace them", async (kind) => {
        const { read } = await worked();
        const refused = await read(`clockify_reports_${kind}`, { ...MARCH, dateRangeType: "LAST_WEEK" });
        expect(refused.text).toMatch(/Unrecognized key: \\"dateRangeType\\"/);
    });
});
