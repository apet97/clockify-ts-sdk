# Report queries

Run `node examples/report-query.mjs` from a built checkout. It replays the [recorded trial](../spec/evidence/cassettes/elevation/reports-verify-20261213035909229.json) through the testkit without a key. The example checks five entries over three pages and prints the separate earnings.

## Choose a period and filters

```ts
import { reportQuery } from "@apet97/clockify115-sdk/report-query";

const ws = client.workspace(workspaceId);
const week = reportQuery(ws, {
    from: "2026-11-29", through: "2026-12-05", timeZone: "UTC",
}).where({ users: [userId], projects: [projectA, projectB] });

const report = await week.groupBy("PROJECT", "USER").summary();
const billable = await week.where({ billable: true }).rounding(true).weekly("PROJECT");
const first = await week.detailed({ page: 1, pageSize: 100, sortColumn: "DATE" });
console.log(report.totals, billable.amounts.byCurrency, first.request);
```

The builder makes no requests until execution. Modifiers return new queries. `where` merges filters and replaces any earlier selection for the same field. Use one or more 24-character hexadecimal IDs for each of `users`, `projects`, `clients`, `tasks` and `tags`. Blank ID lists are rejected to prevent unintentional broad searches. Optional text filters are a nonempty `description` or `withoutDescription: true`. Summary accepts one to three distinct groups. The default is PROJECT. Weekly accepts USER or PROJECT and requires exactly seven calendar days.

Both endpoints of the date range are local dates. Set the IANA time zone at construction or derive a new query with `.timeZone(zone)`. The [boundary probe](../spec/evidence/cassettes/elevation/reports-shape-20261213035458398.json) returned two rows on December 1 in UTC and three in Los Angeles using the same report bounds. Clockify interpreted the fields as wall times even with the Z suffix. Reconciliation separately computes the instants at local midnight and the following midnight with `startOfDayIn`. It widens the entry-list bounds with `entryListBounds`, then checks each start instant against the half-open interval. This also handles 23-hour and 25-hour days.

## Stream details

```ts
const controller = new AbortController();
for await (const page of week.pages({ pageSize: 200, maxPages: 500, signal: controller.signal })) {
    console.log(page.request.detailedFilter.page, page.totals.entriesCount);
}
for await (const row of week.entries({ pageSize: 100 })) {
    console.log(row.timeInterval?.duration);
}
```

The iterator retains a bounded number of page fingerprints and the prior page's IDs. It requests no next page after an early break. The local page size range is 1–1000 and the default is 50. An optional page limit includes an empty end probe if there is no single reliable count. Reaching the limit while incomplete throws. The iterator checks for a changing count, adjacent duplicate IDs, repeated pages, cycles and early exhaustion. Concurrent edits can still move rows across distant pages. There is no server-side snapshot guarantee.

## Read financial amounts

`summary()`, `weekly()`, `detailed()` and each streamed page expose the request, original data, fallback flag, time totals and a currency breakdown. The original response can contain an aggregate spanning currencies. The [trial response](../spec/evidence/cassettes/elevation/reports-verify-20261213035909229.json) returned the same global totals on every page. Use `amounts.byCurrency` once. In that run USD had 21,000 minor units and EUR had 16,000. Never add the per-page totals or sum TOTAL with EARNED.

`reportAmounts(totals, rows?)` works with existing response objects. It keeps TOTAL, EARNED, COST, PROFIT and uncategorized AMOUNT measures separate. A row may reveal another currency. Groups and individual pages can be partial or overlap, so they cannot establish the entire report value. Unattributable or conflicting amounts appear under `unknown`. The [shared report fixture](../spec/evidence/fixtures/shared-report.data.json) includes fractional minor units, which are preserved. A declared multi-currency report may contain only one currency after filtering.

By default the existing `runTimeReport` helper can retry a 403 once with hidden amounts. Later pages reuse that choice. Select `.amounts("EARNED")`, `"COST"`, `"PROFIT"` or `"HIDE_AMOUNT"` to set an explicit measure. A refusal for an explicit choice propagates. Rounding defaults to false.

## Investigate differences

```ts
const check = await week.reconcile("detailed");
console.log(check.time, check.money, check.computed, check.differences, check.warnings);
```

Choose summary (the default), detailed or weekly. The method obtains global report totals and reads time entries independently for the selected users. Omitting users requires listing the visible roster. A client filter additionally looks up active and archived projects. Read failures propagate. Local selection takes any selected ID within a dimension and intersects the dimensions. Description matching uses a case-insensitive substring or exactly empty text. These local rules and current client links can differ from historical report visibility. The calls can observe different moments.

Time and money each return `matched`, `different` or `unknown`. The comparison checks count, elapsed seconds, billable seconds and earned amounts. For each currency it accumulates the exact integer product of billable seconds and the entry's hourly rate, then divides by 3,600. The [rate probe](../spec/evidence/cassettes/elevation/reports-rates-20261213035604129.json) captured both list projections. Running timers, missing rates, hidden amounts, ambiguous totals and unsupported cost or profit comparisons can leave results unknown. A weekly null total is unknown. Money comparisons keep fractional amounts without tolerance or currency conversion. If the calculation would lose the distinction between two adjacent rate-second products, the result is unknown with an `unsafe-amount` warning.

Each difference gives the reported value, computed value and signed delta. When rounding is enabled and a difference exists, the SDK asks for the same report with rounding disabled. `matches-without-rounding` records agreement on that read. When the per-currency TOTAL matches the independent calculation and EARNED matches that value rounded to whole minor units, the comparison can report [matches-rounded-minor-units](./domain.md). The delta stays visible. Remaining causes are unknown. The workspace rounding algorithm is never inferred.

## Reproduce the live check

The [before](../spec/evidence/cassettes/elevation/reports-before-20261213035127036.json) and [after](../spec/evidence/cassettes/elevation/reports-after-20261213040036600.json) reads confirm USD as the sole default. During verification the pinned sandbox also had EUR. With both temporarily configured, the guarded `node scripts/live/elevation-reports.mjs` creates two clients, two projects, one tag and five entries. It checks all three reports and cleans the records. Register each run with `node scripts/live/elevation-evidence.mjs --register`. The [first shape check](../spec/evidence/cassettes/elevation/reports-shape-20261213035438429.json) ended early because the probe expected a currency string. Hydrated projects in that capture use a currency object with a code. All temporary records were removed.
