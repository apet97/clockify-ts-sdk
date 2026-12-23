# Report queries

Run `node examples/report-query.mjs` from a built checkout. It replays the [recorded trial](../spec/evidence/cassettes/elevation/reports-verify-20261213035909229.json) through the testkit without a key, checks five entries in three pages and prints the earnings.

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

The builder sends nothing until you run a report. Each modifier returns a new query.

- `where` merges filters and replaces an earlier selection of the same field.
- `users`, `projects`, `clients`, `tasks` and `tags` each take one or more IDs of 24 hexadecimal characters. An empty list is rejected, so that a search is not broad by accident.
- The text filters are a non-empty `description` or `withoutDescription: true`.
- Summary takes one to three different groups; the default is PROJECT. Weekly takes USER or PROJECT and needs exactly seven calendar days.

`from` and `through` are local dates. Set the IANA time zone at construction, or with `.timeZone(zone)`. For a user's own day, week or month, pass `localPeriod(day, { timeZone, period, weekStart })` from `@apet97/clockify115-sdk/dates`, with the user's `weekStart`.

Clockify reads the report bounds as wall-clock times, even with the `Z` suffix: with the same bounds, the [boundary probe](../spec/evidence/cassettes/elevation/reports-shape-20261213035458398.json) returned two rows on December 1 in UTC and three in Los Angeles. For its own comparison, reconciliation computes the instants of local midnight with `startOfDayIn`, widens the entry list with `entryListBounds` and keeps the entries whose start is in the half-open interval. This also handles days of 23 and 25 hours.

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

The page size is 1–1000, default 50. An early `break` requests no further page. `maxPages` includes an empty end probe if no reliable count exists, and it throws if the data is incomplete at the limit. The iterator also checks for a changed count, adjacent duplicate IDs, repeated pages, cycles and an early end. Clockify has no server-side snapshot: concurrent edits can still move rows between distant pages.

## Read financial amounts

`summary()`, `weekly()`, `detailed()` and each streamed page give the request, the original data, a fallback flag, time totals and a currency breakdown. Use `amounts.byCurrency` one time: the [trial response](../spec/evidence/cassettes/elevation/reports-verify-20261213035909229.json) had the same global totals on each page (USD 21,000 and EUR 16,000 minor units). Do not add per-page totals, and do not add TOTAL to EARNED. The original response can have one aggregate across currencies.

`reportAmounts(totals, rows?)` reads an existing response. It keeps TOTAL, EARNED, COST, PROFIT and uncategorized AMOUNT apart. A row can show another currency. A group or a page can be partial or overlap, so it does not give the value of the whole report. An amount that cannot be attributed, or that conflicts, is in `unknown`. Fractional minor units are kept ([shared report fixture](../spec/evidence/fixtures/shared-report.data.json)). A report declared as multi-currency can have one currency after a filter.

By default, `runTimeReport` can retry a 403 one time with hidden amounts, and later pages keep that choice. `.amounts("EARNED")`, `"COST"`, `"PROFIT"` or `"HIDE_AMOUNT"` sets an explicit measure, and its refusal reaches you. Rounding is off by default.

## Investigate differences

```ts
const check = await week.reconcile("detailed");
console.log(check.time, check.money, check.computed, check.differences, check.warnings);

const profit = await week.amounts("PROFIT").reconcile("summary", { compareEarned: true });
console.log(profit.money, profit.computed.profit, profit.time);
const rounded = await week.amounts("EARNED").rounding(true).reconcile();
console.log(rounded.differences);
```

`reconcile` takes `summary` (default), `detailed` or `weekly`. It gets the report totals and reads the time entries of the selected users itself. Without a users filter it lists the visible roster. With a client filter it also reads the active and archived projects. A read failure reaches you. Its local rules: any selected ID of one dimension, the intersection of the dimensions, and for the description a case-insensitive substring or exactly empty text. These rules and the current client links can differ from what the report saw, and the calls see different moments.

`time` and `money` are each `matched`, `different` or `unknown`:

- Time compares the entry count, elapsed seconds and billable seconds. A report with `COST`, `PROFIT` or `HIDE_AMOUNT` gives 0 billable seconds whatever the time is, so the SDK leaves this 0 out: `time` is `unknown`, with the warning `missing-report-time`.
- Money compares the chosen measure per currency. `EARNED` is the hourly rate over billable time. `COST` is the cost rate over all time, nonbillable entries included. `PROFIT` is earnings minus costs.
- The SDK sums exact products of rate and seconds, then divides by 3,600. It keeps fractions and converts no currency. A billable entry whose hourly and cost rates differ in currency leaves profit unknown.
- No report has a row for a running timer. The comparison leaves it out and names it with the warning `running-entry`.
- A missing rate, a hidden amount or an ambiguous total can leave a result unknown. A weekly total of null is unknown. A result that would lose the distinction between adjacent rate-second products is unknown, with the warning `unsafe-amount`.

Each difference has the reported value, the computed value and the signed delta.

| Code | When |
| --- | --- |
| `matches-without-rounding` | Rounding was on. The SDK asked again with rounding off, and that read agrees. |
| [`matches-rounded-minor-units`](./domain.md#money) | TOTAL per currency equals the computation, and EARNED equals it rounded to whole minor units. The delta stays visible. |
| `matches-time-and-minor-rounding` | Explicit `EARNED` only, with one currency and one hourly rate on fully billable entries. Both reports agree with the entry count, price their own seconds exactly in TOTAL and return it rounded in EARNED. With rounding off, the seconds agree with the entries. |
| `matches-earned-billable-time` | With `reconcile(kind, { compareEarned: true })` on an explicit `COST` or `PROFIT`, when an `EARNED` read agrees with the entries. Only then does the result show the zero and the delta, with `earnedBillableSeconds` and `time: "different"`. |

The SDK infers no rounding rule of the workspace. An unexplained difference stays `unknown`. `compareEarned` sends one extra `EARNED` report only if an unrounded report has comparable money, the entry count and total time match, and the entries have billable time; its refusal reaches you.

## What the reports returned

Clockify returns billable seconds only when `EARNED` is requested. In a [read-only comparison](../spec/evidence/cassettes/elevation/reports-measures-amounts-readonly-20261218002059863.json) over 266 entries (`node scripts/live/elevation-measures.mjs --amounts-readonly`), in detailed, summary and weekly reports:

- `COST`, `PROFIT` and `HIDE_AMOUNT` alone returned zero billable seconds. Adding `EARNED` did not change the `COST` total.
- With `amountShown` and `amounts` both sent, `amounts` decided. `totalAmount` had the first requested measure.
- `totals.amounts` listed `EARNED`, `COST` and `PROFIT` in that order, whatever the request order. `PROFIT` equalled `EARNED` minus `COST`.
- An empty week returned `totals: [null]`.

In a [paired rounding test](../spec/evidence/cassettes/elevation/reports-measures-rounded-20261213091208931.json), the owner logged 1,349 billable and 1,801 nonbillable seconds. Summary, detailed and weekly reports agreed over 24 queries. USD minor units:

| Rounding | Seconds | Billable seconds in `EARNED` | Earned | Cost | Profit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Off | 3,150 | 1,349 | 2,698 | 4,200 | −1,502 |
| Nearest 15 minutes | 2,700 | 900 | 1,800 | 3,600 | −1,800 |

- The unrounded `PROFIT` response had `-1502.0000000000002` in `TOTAL` and `-1502` in `PROFIT`.
- Each `HIDE_AMOUNT`, `COST` and `PROFIT` query returned zero billable seconds in both settings. The rounded detailed entries lasted 900 and 1,800 seconds.
- In the owner's weekly `HIDE_AMOUNT` response, the totals had no earnings, but the group and day amounts did. **Do not share a raw report response because of the measure you requested.**

The [end-to-end comparison](../spec/evidence/cassettes/elevation/reports-measures-comparison-20261213080752382.json) (`node scripts/live/elevation-measures.mjs --comparison`) matched the independent USD amounts for all nine combinations of report type and measure. A nonbillable hour had an hourly rate of zero and kept its cost rate.

In the [four-role trial](../spec/evidence/cassettes/elevation/reports-measures-20261213050121455.json), the owner logged one billable and one nonbillable hour on a public project. All three report types gave 7,200 earned, 9,600 cost and −2,400 profit (USD minor units). The owner's `COST` and `PROFIT` reports had zero billable seconds while the entries and `EARNED` had 3,600: money matched and time differed. The cause is unknown. The team manager, project manager and member got HTTP 403 for the three explicit measures and 200 for `HIDE_AMOUNT`.

In a [fully billable control](../spec/evidence/cassettes/elevation/reports-measures-subjects-20261213062624362.json), each role logged one hour and requested reports of its own hour; the owner also queried the member's. To the owner, all three report types returned 7,200 earned, 4,800 cost and 2,400 profit for each hour. Only `EARNED` reported 3,600 billable seconds. Each other role could get hidden amounts of its own hour and got 403 for the other three measures.

Rounding was also measured with seven billable entries at USD 9 per hour ([probe](../scripts/live/elevation-rounding.mjs)). In all three report types, no `rounding` field and `false` both gave 9,061 seconds, with an unrounded `TOTAL` of 2,265.25 and `EARNED` of 2,265 minor units. With `rounding(true)`:

| Workspace rounding | Seconds |
| --- | ---: |
| [Nearest 15 minutes](../spec/evidence/cassettes/elevation/reports-rounding-nearest-15-20261213044720622.json) | 9,900 |
| [Up 15 minutes](../spec/evidence/cassettes/elevation/reports-rounding-up-15-20261213044801916.json) | 12,600 |
| [Down 15 minutes](../spec/evidence/cassettes/elevation/reports-rounding-down-15-20261213044849077.json) | 7,200 |
| [Nearest 10 minutes](../spec/evidence/cassettes/elevation/reports-rounding-nearest-10-20261213045513391.json) | 9,000 |

## Reading individual rows

From `@apet97/clockify115-sdk/reports`: `detailedRowId`, `detailedFields` and `detailedTags` read the identity, custom fields and tags of a row. `attendanceEntries` and `attendanceTimes` give attendance rows and clock times. `detailedAmount` selects COST, EARNED or PROFIT; pass the requested amount mode to interpret a scalar value. It returns undefined, as `expenseReportAmount` does, when the amount is unavailable. Combine only values of one known currency.

## Repeat the live check

`node examples/report-measures.mjs` [replays](../examples/report-measures.mjs) the measures, currency and rounding checks offline.

The live run needs EUR as a second currency of the pinned sandbox, whose default is USD ([before](../spec/evidence/cassettes/elevation/reports-before-20261213035127036.json), [after](../spec/evidence/cassettes/elevation/reports-after-20261213040036600.json)). `node scripts/live/elevation-reports.mjs` creates two clients, two projects, one tag and five entries, checks the three reports and removes the records.

### Register a recording

Run `node scripts/live/elevation-evidence.mjs --register <pool>` after each run, one pool at a time. Choose the pool before you record:

| Pool | Use |
| --- | --- |
| `derive` | Builds rules |
| `heldOut` | Independent verification |
| `timing` | Timed probes |
| `interrupted` | Incomplete runs |
| `other` | A capture that stays sealed |
