import { entryListBounds } from "@apet97/clockify115-sdk/dates";
import { summaryFilter } from "@apet97/clockify115-sdk/reports";
import { failRun, runElevation } from "./elevation.mjs";
import { period, withReportData } from "./elevation-report-data.mjs";

// Compare real list projections with the independently seeded rates before attributing money to entries.
await runElevation("reports", "rates", (context) => withReportData(context, async ({ ws, userId, tag, customers, prefix, mark, last }) => {
    const start = period.from + "T00:00:00.000Z";
    const end = period.through + "T23:59:59.999Z";
    const bounds = entryListBounds({ start, end: new Date(Date.parse(end) + 1).toISOString() });
    for (const hydrated of [false, true]) {
        mark(hydrated ? "hydrated" : "plain");
        const data = await ws.timeEntries.listForUser({ userId, ...bounds, hydrated, description: prefix, "page-size": 200 });
        last().observed = data.length === 5 && data.every((v) => v.hourlyRate?.currency && Number.isSafeInteger(v.hourlyRate.amount))
            ? "all-rates" : "rates-incomplete";
    }
    mark("filter-clients-tags");
    await ws.reports.summary({
        dateRangeStart: start, dateRangeEnd: end, timeZone: period.timeZone, rounding: false,
        tags: { ids: [tag.id], contains: "CONTAINS", containedInTimeentry: "CONTAINS" },
        clients: { ids: [customers[1].id], contains: "CONTAINS" },
        summaryFilter: summaryFilter(["CLIENT", "PROJECT"]),
    });
})).catch(failRun);
