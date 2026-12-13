// Run from a built checkout. The replay transport contains no keys and makes no network calls.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { reportQuery } from "@apet97/clockify115-sdk/report-query";
import { detailedEntries } from "@apet97/clockify115-sdk/reports";
import { createReplay } from "@apet97/clockify115-testkit";

const tape = new URL("../spec/evidence/cassettes/elevation/reports-verify-20261213035909229.json", import.meta.url);
const recorded = JSON.parse(readFileSync(tape, "utf8"));
const rows = recorded.rows.filter((row) => row.case === "stream" || row.case.startsWith("reconcile-"));
const replay = createReplay({ ...recorded, rows });
const client = createClockifyClient({ apiKey: "offline", fetch: replay.fetch, retryPolicy: false });
const id = (n) => String(n).padStart(24, "0"); // Synthetic cassette IDs
const query = reportQuery(client.workspace(id(1)), {
    from: "2026-11-29", through: "2026-12-05", timeZone: "UTC",
}).where({ users: [id(10)], projects: [id(5), id(7)] }).groupBy("PROJECT", "USER").amounts("EARNED");

let pages = 0, count = 0, seconds = 0;
for await (const page of query.pages({ pageSize: 2 })) {
    pages++;
    // The global totals repeat on each page. Only accumulate individual rows.
    for (const row of detailedEntries(page.data)) {
        count++;
        seconds += row.timeInterval.duration;
    }
}
for (const kind of ["summary", "detailed", "weekly"]) {
    const result = await query.reconcile(kind);
    assert.equal(result.time, "matched");
    assert.equal(result.money, "matched");
    assert.equal(result.computed.seconds, seconds);
    assert.equal(result.computed.entriesCount, count);
    console.log(JSON.stringify({ kind, pages, count, seconds, earned: result.computed.earned }));
}
replay.assertDone();
