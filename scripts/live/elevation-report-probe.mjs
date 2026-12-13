import { detailedFilter, summaryFilter, weeklyFilter } from "@apet97/clockify115-sdk/reports";
import { failRun, runElevation } from "./elevation.mjs";
import { period, withReportData } from "./elevation-report-data.mjs";

await runElevation("reports", "shape", (context) => withReportData(context, async ({ ws, userId, projects, mark }) => {
    const query = {
        users: { ids: [userId], contains: "CONTAINS" },
        projects: { ids: [...projects.values()].map((p) => p.id), contains: "CONTAINS" },
        dateRangeStart: period.from + "T00:00:00.000Z",
        dateRangeEnd: period.through + "T23:59:59.999Z",
        timeZone: period.timeZone, rounding: false, amountShown: "EARNED",
    };
    mark("totals");
    await ws.reports.summary({ ...query, summaryFilter: summaryFilter(["PROJECT"]) });
    for (const page of [1, 2, 3]) await ws.reports.detailed({ ...query, detailedFilter: detailedFilter({ page, pageSize: 2 }) });
    await ws.reports.weekly({ ...query, weeklyFilter: weeklyFilter("PROJECT") });
    for (const [label, start, end, timeZone] of [
        ["utc", "2026-12-01T00:00:00.000Z", "2026-12-01T23:59:59.999Z", "UTC"],
        ["la-wall", "2026-12-01T00:00:00.000Z", "2026-12-01T23:59:59.999Z", "America/Los_Angeles"],
        ["la-instant", "2026-12-01T08:00:00.000Z", "2026-12-02T07:59:59.999Z", "America/Los_Angeles"],
    ]) {
        mark(label);
        await ws.reports.summary({
            ...query, dateRangeStart: start, dateRangeEnd: end, timeZone, summaryFilter: summaryFilter(["PROJECT"]),
        });
    }
    mark("rounded-billable");
    await ws.reports.summary({ ...query, rounding: true, billable: true, summaryFilter: summaryFilter(["PROJECT", "USER"]) });
})).catch(failRun);
