import { createClockifyClient } from "@apet97/clockify115-sdk";
import { resolvePeriod } from "@apet97/clockify115-sdk/dates";
import { detailedEntries, detailedFilter } from "@apet97/clockify115-sdk/reports";

const apiKey = process.env.CLOCKIFY_API_KEY;
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;
if (!apiKey || !workspaceId) {
    console.error("Set CLOCKIFY_API_KEY + CLOCKIFY_WORKSPACE_ID to run this example.");
    process.exit(1);
}
const environment = process.env.CLOCKIFY_BASE_URL;
const client = createClockifyClient({ apiKey, ...(environment && { environment }) });

const PAGE_SIZE = 200;
const range = resolvePeriod(new Date(), "yesterday");
let exported = 0;
for (let page = 1; ; page += 1) {
    const report = await client.reports.detailed({
        workspaceId,
        ...range,
        timeZone: "UTC",
        detailedFilter: detailedFilter({ page, pageSize: PAGE_SIZE }),
    });
    const entries = detailedEntries(report);
    for (const entry of entries) console.log(JSON.stringify(entry));
    exported += entries.length;
    if (entries.length < PAGE_SIZE) break;
}
console.error(`exported ${exported} entries of ${range.dateRangeStart.slice(0, 10)}`);
