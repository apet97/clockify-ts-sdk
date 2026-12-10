# Reports

## Call a report without a search

When the report tools are not in the tool list, call them through `clockify_tools_read` with `{tool, arguments}`. Their
schemas are large, so pass the required arguments directly instead of searching first:

| Tool | Required arguments |
|---|---|
| `clockify_reports_summary` | `dateRangeStart`, `dateRangeEnd`, `summaryFilter.groups`: one to three of `CLIENT`, `PROJECT`, `USER`, `WEEK`, `DATE`, `MONTH`, `TIMEENTRY`, `TASK`, `TAG` |
| `clockify_reports_detailed` | `dateRangeStart`, `dateRangeEnd`, `detailedFilter`, such as `{"page": 1, "pageSize": 200}`, with `pageSize` at most 1000 |
| `clockify_reports_weekly` | `dateRangeStart`, `dateRangeEnd` exactly seven days apart, `weeklyFilter` |
| `clockify_reports_attendance` | `dateRangeStart`, `dateRangeEnd` on whole days, from `T00:00:00.000Z` to `T23:59:59.999Z`, `attendanceFilter`, which can be `{}` |

Dates are `YYYY-MM-DDTHH:MM:SS`, read in the request's `timeZone`. Pass `"UTC"` for UTC bounds. Never take a day by
cutting a timestamp of a report: the reports host answers in the requested zone.

## Amounts

- Amounts are minor units. `meta.amountUnit` is `"minor"`, `meta.totalAmountMajor` holds the total in major units,
  and `meta.currency` names the currency. Do not divide again.
- Warning `amounts_hidden`: the role may not see amounts, so the server ran the report again without them. The time
  totals cover every entry the user may see, and `meta.coverage` says so. Report time only. Do not compute money from
  rates. Amounts need View hourly rates and amounts, which an admin turns on for the role.
- Whose time a report holds depends on the role's setting Whose time and expenses can this role see.

## Shared reports

Only owners and admins can create a shared report through the API. Tell anyone else to open the report under Reports
in the web app and click the share icon.

## Fewer tokens with the command line

For numbers that the user only reads, `clk115` prints a report without a schema lookup. `clk115 reports detailed`
reads one page and warns when the page is full.

```sh
clk115 reports summary --from 2026-12-01 --to 2026-12-07 --groups PROJECT,TASK --json
clk115 reports detailed --from 2026-12-01 --to 2026-12-07 --page 1 --output csv
```
