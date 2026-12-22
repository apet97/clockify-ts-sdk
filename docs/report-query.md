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

Both endpoints of the date range are local dates. Set the IANA time zone at construction or derive a new query with `.timeZone(zone)`. For a user's own day, week or month, pass `localPeriod(day, { timeZone, period, weekStart })` from `@apet97/clockify115-sdk/dates`: it is such a range, with the week starting on the user's `weekStart`. The [boundary probe](../spec/evidence/cassettes/elevation/reports-shape-20261213035458398.json) returned two rows on December 1 in UTC and three in Los Angeles using the same report bounds. Clockify interpreted the fields as wall times even with the Z suffix. Reconciliation separately computes the instants at local midnight and the following midnight with `startOfDayIn`. It widens the entry-list bounds with `entryListBounds`, then checks each start instant against the half-open interval. This also handles 23-hour and 25-hour days.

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

const profit = await week.amounts("PROFIT").reconcile("summary", { compareEarned: true });
console.log(profit.money, profit.computed.profit, profit.time);
const rounded = await week.amounts("EARNED").rounding(true).reconcile();
console.log(rounded.differences);
```

Choose summary (the default), detailed or weekly. The method obtains global report totals and reads time entries independently for the selected users. Omitting users requires listing the visible roster. A client filter additionally looks up active and archived projects. Read failures propagate. Local selection takes any selected ID within a dimension and intersects the dimensions. Description matching uses a case-insensitive substring or exactly empty text. These local rules and current client links can differ from historical report visibility. The calls can observe different moments.

Time and money each return `matched`, `different` or `unknown`. Time checks the entry count, elapsed seconds and billable seconds. A `COST`, `PROFIT` or `HIDE_AMOUNT` report gives 0 billable seconds whatever the time is, so the SDK leaves this 0 out and time is `unknown` with the warning `missing-report-time`. Money checks the selected measure within each currency. `EARNED` uses the hourly rate for billable time. `COST` uses the cost rate for all time, including nonbillable entries. `PROFIT` subtracts costs from earnings. The SDK sums exact products of rates and seconds before dividing by 3,600. It preserves fractional minor units and does no currency conversion. A currency mismatch between a billable entry's hourly and cost rates leaves profit unknown.

The [rate probe](../spec/evidence/cassettes/elevation/reports-rates-20261213035604129.json) captured both list projections. Running timers, missing rates, hidden amounts and ambiguous totals can leave results unknown. A weekly null total is unknown. If the calculation would lose the distinction between two adjacent rate-second products, the result is unknown with an `unsafe-amount` warning.

Each difference gives the reported value, computed value and signed delta. When rounding is enabled and a difference exists, the SDK asks for the same report with rounding disabled. `matches-without-rounding` records agreement on that read. When the per-currency TOTAL matches the independent calculation and EARNED matches that value rounded to whole minor units, the comparison can report [matches-rounded-minor-units](./domain.md). The delta stays visible.

For an explicit `EARNED` query, `matches-time-and-minor-rounding` checks the effect of both duration and money rounding. It requires one currency and one hourly rate for fully billable entries. Both reports must agree with the entry count, price their own seconds exactly in `TOTAL` and return that amount rounded to whole minor units in `EARNED`. Disabling rounding must bring the seconds back into agreement with the entries. The SDK never infers a workspace rounding rule. Unexplained differences retain `unknown`.

To investigate zero billable seconds on an explicit `COST` or `PROFIT` query, opt into `reconcile(kind, { compareEarned: true })`. When an unrounded report has comparable money, the entry count and total time match, and entries show positive billable time, the SDK requests one additional `EARNED` report. If the same query then agrees with the entries, the difference records `earnedBillableSeconds` and `matches-earned-billable-time`. The result then shows Clockify's zero, the signed difference and `time: "different"`. Recorded reports return billable seconds only when `EARNED` is requested, through `amountShown` or `amounts`. A refusal of the explicit comparison propagates. The default performs no extra earnings query.

## Reproduce the live check

Run [`node examples/report-measures.mjs`](../examples/report-measures.mjs) from a built checkout to replay the measures, currency and rounding checks offline.

In a [paired rounding test](../spec/evidence/cassettes/elevation/reports-measures-rounded-20261213091208931.json), the owner logged 1,349 billable seconds and 1,801 nonbillable seconds. Summary, detailed and weekly reports returned the same results across 24 queries. The table shows the named measures in USD minor units. The unrounded `PROFIT` response carried `-1502.0000000000002` in `TOTAL` and `-1502` in `PROFIT`.

| Rounding | Seconds | Billable seconds in `EARNED` | Earned | Cost | Profit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Off | 3,150 | 1,349 | 2,698 | 4,200 | −1,502 |
| Nearest 15 minutes | 2,700 | 900 | 1,800 | 3,600 | −1,800 |

Each `HIDE_AMOUNT`, `COST` and `PROFIT` query returned zero billable seconds in both settings. The rounded detailed entries lasted 900 and 1,800 seconds. In the owner's weekly `HIDE_AMOUNT` response the totals omitted earnings, but group and day amounts still showed them. Avoid sharing raw report responses based solely on the requested measure.

A [read-only comparison](../spec/evidence/cassettes/elevation/reports-measures-amounts-readonly-20261218002059863.json) used `node scripts/live/elevation-measures.mjs --amounts-readonly` over 266 existing entries. Detailed, summary and weekly reports returned billable seconds only when `EARNED` was requested. `COST`, `PROFIT` and `HIDE_AMOUNT` alone returned zero billable seconds, and adding `EARNED` left the `COST` total unchanged. When both fields were sent, `amounts` decided. `totals.amounts` listed `EARNED`, `COST` and `PROFIT` in that order whatever the request order, `totalAmount` carried the first requested measure, and `PROFIT` equalled `EARNED` minus `COST`. An empty week returned `totals: [null]`.

The [end-to-end comparison](../spec/evidence/cassettes/elevation/reports-measures-comparison-20261213080752382.json) used `node scripts/live/elevation-measures.mjs --comparison`. The nine combinations of report type and measure matched the independently computed USD amounts. Six additional earnings queries confirmed the billable-time discrepancy for cost and profit. The [first attempt](../spec/evidence/cassettes/elevation/reports-measures-comparison-20261213071255723.json) stopped at a rate check. The nonbillable hour had an hourly rate of zero and retained its cost rate. The probe now checks that combination explicitly.

In the [four-role trial](../spec/evidence/cassettes/elevation/reports-measures-20261213050121455.json), the owner logged one billable hour and one nonbillable hour on a public project. Summary, detailed and weekly reports agreed on 7,200 earned, 9,600 cost and −2,400 profit in USD minor units. The owner's `COST` and `PROFIT` reports returned zero billable seconds while the entries and `EARNED` showed 3,600. Money matched and time differed. The cause is unknown. For these same entries the team manager, project manager and member each received HTTP 403 for all three explicit measures and HTTP 200 for `HIDE_AMOUNT`.

The [rounding probe](../scripts/live/elevation-rounding.mjs) used seven billable entries at USD 9 per hour. Across all three report types, omitting rounding or sending `false` gave 9,061 seconds. The unrounded USD `TOTAL` was 2,265.25 minor units and `EARNED` was 2,265. With `rounding(true)`, the observed durations were [9,900 seconds for nearest 15 minutes](../spec/evidence/cassettes/elevation/reports-rounding-nearest-15-20261213044720622.json), [12,600 for up 15](../spec/evidence/cassettes/elevation/reports-rounding-up-15-20261213044801916.json), [7,200 for down 15](../spec/evidence/cassettes/elevation/reports-rounding-down-15-20261213044849077.json) and [9,000 for nearest 10](../spec/evidence/cassettes/elevation/reports-rounding-nearest-10-20261213045513391.json). These results cover those four workspace settings and samples.

In a [fully billable control](../spec/evidence/cassettes/elevation/reports-measures-subjects-20261213062624362.json) each role logged one hour, then requested reports for that user's own hour. The owner also queried the member's hour. All three report types returned 7,200 earned, 4,800 cost and 2,400 profit in USD minor units to the owner for each hour tested. Only `EARNED` reported 3,600 billable seconds. `HIDE_AMOUNT`, `COST` and `PROFIT` reported zero. Each other role could fetch hidden amounts on its own hour and received HTTP 403 for the other three measures.

The [before](../spec/evidence/cassettes/elevation/reports-before-20261213035127036.json) and [after](../spec/evidence/cassettes/elevation/reports-after-20261213040036600.json) reads confirm USD as the sole default. During verification the pinned sandbox also had EUR. With both temporarily configured, the guarded `node scripts/live/elevation-reports.mjs` creates two clients, two projects, one tag and five entries. It checks all three reports and cleans the records. Register each run with `node scripts/live/elevation-evidence.mjs --register <pool>`. Choose the pool before recording. Use `derive` to build rules, `heldOut` for independent verification, `timing` for timed probes, `interrupted` for incomplete runs or `other` to keep a capture sealed. Register one pool at a time. The [first shape check](../spec/evidence/cassettes/elevation/reports-shape-20261213035438429.json) ended early because the probe expected a currency string. Hydrated projects in that capture use a currency object with a code. All temporary records were removed.

## Reading individual rows

Use `detailedRowId`, `detailedFields` and `detailedTags` from
`@apet97/clockify115-sdk/reports` to read the identity, custom fields and tags.
`attendanceEntries` and `attendanceTimes` expose attendance rows and clock times.
`detailedAmount` selects COST, EARNED or PROFIT. Pass the requested amount mode
to interpret a scalar value. Like `expenseReportAmount`, it returns undefined
when the amount is unavailable. Only combine values with the same known currency.
