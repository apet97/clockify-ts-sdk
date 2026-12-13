import { reportQuery } from "@apet97/clockify115-sdk/report-query";
import { detailedEntries } from "@apet97/clockify115-sdk/reports";
import { failRun, runElevation } from "./elevation.mjs";
import { period, withReportData } from "./elevation-report-data.mjs";

await runElevation("reports", "verify", (context) => withReportData(context, async ({
    ws, userId, projects, entries, expectedSeconds, expectedBillable, tag, customers, mark, last,
}) => {
    const query = reportQuery(ws, period).amounts("EARNED").where({
        users: [userId], projects: [...projects.values()].map((project) => project.id),
    }).groupBy("PROJECT", "USER");

    const checkAmounts = (amounts) => {
        const values = new Map(amounts.byCurrency.map((row) => [row.currency, row.amounts.EARNED]));
        if (!amounts.mixed || amounts.unknown.length || values.size !== 2
            || values.get("USD") !== 21000 || values.get("EUR") !== 16000) throw new Error("wrong_currency_totals");
    };
    mark("stream");
    const ids = new Set();
    let seconds = 0, pages = 0;
    for await (const page of query.pages({ pageSize: 2 })) {
        pages++;
        checkAmounts(page.amounts);
        for (const row of detailedEntries(page.data)) {
            ids.add(row._id ?? row.id ?? row.get_id);
            seconds += row.timeInterval.duration;
        }
    }
    if (pages !== 3 || seconds !== expectedSeconds || ids.size !== 5 || entries.some((row) => !ids.has(row.id))) {
        throw new Error("wrong_stream_totals");
    }
    for (const kind of ["summary", "detailed", "weekly"]) {
        mark("reconcile-" + kind);
        const comparison = await query.reconcile(kind);
        checkAmounts(comparison.amounts);
        if (comparison.time !== "matched" || comparison.money !== "matched"
            || comparison.computed.seconds !== expectedSeconds || comparison.computed.billableSeconds !== expectedBillable
            || comparison.computed.entriesCount !== 5) throw new Error("report_mismatch");
        last().observed = "five-entries-14700-seconds-13500-billable-usd-21000-eur-16000";
    }
    mark("los-angeles");
    const local = await reportQuery(ws, { ...period, from: "2026-12-01", through: "2026-12-01" })
        .timeZone("America/Los_Angeles").where({ users: [userId], tags: [tag.id] }).reconcile();
    if (local.time !== "matched" || local.money !== "matched" || local.computed.seconds !== 8100
        || local.computed.entriesCount !== 3) throw new Error("wrong_local_day");
    mark("billable-client");
    const client = await query.where({ clients: [customers[1].id], billable: true }).rounding(true).summary();
    if (client.totals.seconds !== 7200 || client.totals.entriesCount !== 2) throw new Error("wrong_filtered_totals");
    console.info("3 pages, 5 entries, 14700 seconds, 13500 billable. Summary, detailed and weekly match USD 21000 and EUR 16000.");
})).catch(failRun);
