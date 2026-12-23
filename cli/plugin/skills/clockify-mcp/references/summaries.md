# Reports

The schemas are large, so pass the required arguments directly. If a report tool is not listed, call it through
`clockify_tools_read`.

| Tool | Required arguments |
|---|---|
| `clockify_reports_summary` | `dateRangeStart`, `dateRangeEnd`, `summaryFilter.groups` with one to three of `CLIENT`, `PROJECT`, `USER`, `WEEK`, `DATE`, `MONTH`, `TIMEENTRY`, `TASK`, `TAG` |
| `clockify_reports_detailed` | `dateRangeStart`, `dateRangeEnd`, `detailedFilter` such as `{"page": 1, "pageSize": 200}`, at most 1000 a page |
| `clockify_reports_weekly` | `dateRangeStart`, `dateRangeEnd` over seven calendar days, ending at the next midnight or on day seven inclusive (`2026-07-27` to `2026-08-03` or `2026-08-02`), `weeklyFilter` |
| `clockify_reports_attendance` | `dateRangeStart` at `T00:00:00.000Z`, `dateRangeEnd` at `T23:59:59.999Z`, `attendanceFilter` (`{}` is enough) |

- Dates are `YYYY-MM-DDTHH:MM:SS` in the request's `timeZone`. Never take a day by cutting a report timestamp.
- Amounts are minor units. `meta.totalAmountMajor` is already converted.
- After `amounts_hidden`, report time only. Never compute money from rates.
- Owners and admins create shared reports. Another role can create a private one only if it sees billable rates: check `access` of `clockify_status`. Otherwise, use the share icon in the web app.

If the user only reads the numbers, the command line costs fewer tokens:

```sh
clk115 reports summary --from 2026-12-01 --to 2026-12-07 --groups PROJECT,TASK --json
clk115 reports detailed --from 2026-12-01 --to 2026-12-07 --page 1 --output csv
```
