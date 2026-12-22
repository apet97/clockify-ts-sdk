# reports

`client.reports`: 4 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `attendance`

`AttendanceReportsRequest`:

- `workspaceId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `amountShown` (`"EARNED" | "COST" | "PROFIT" | "HIDE_AMOUNT" | "EXPORT" | null`, optional) — If provided, returns reports with the provided amount shown.
- `amounts` (`ClockifyApi.AmountType[] | null`, optional) — Amount columns to include.
- `approvalState` (`"APPROVED" | "UNAPPROVED" | "ALL" | null`, optional) — If provided, returns reports with the provided approval state.
- `archived` (`boolean | null`, optional) — Indicates whether the report is archived.
- `attendanceFilter` (`ClockifyApi.AttendanceFilter`, required)
- `billable` (`boolean`, optional) — Indicates whether the report is billable.
- `clients` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `currency` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `customFields` (`ClockifyApi.CustomFieldFilter[] | null`, optional) — Time entry custom field filters.
- `dateFormat` (`string | null`, optional) — Provide date in format YYYY-MM-DD.
- `dateRangeEnd` (`string`, required) — Last millisecond of a day in UTC: 2018-11-30T23:59:59.999Z.
- `dateRangeStart` (`string`, required) — First millisecond of a day in UTC: 2018-11-01T00:00:00.000Z.
- `dateRangeType` (`"ABSOLUTE" | "TODAY" | "YESTERDAY" | "THIS_WEEK" | "LAST_WEEK" | "PAST_TWO_WEEKS" | "THIS_MONTH" | "LAST_MONTH" | "THIS_YEAR" | "LAST_YEAR" | null`, optional) — Date range preset.
- `description` (`string`, optional) — Search term for filtering report entries by description.
- `exportType` (`"JSON" | "JSON_V1" | "PDF" | "CSV" | "XLSX" | "ZIP" | null`, optional) — Export format requested for the report.
- `invoicingState` (`"INVOICED" | "UNINVOICED" | "ALL" | null`, optional) — If provided, returns reports with the provided invoicing state.
- `projects` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `rounding` (`boolean | null`, optional) — Indicates whether report filter rounding is enabled.
- `sortOrder` (`"ASCENDING" | "DESCENDING" | null`, optional) — Sort order.
- `tags` (`ClockifyApi.ContainsTagFilter | null`, optional)
- `tasks` (`ClockifyApi.ContainsTaskFilter | null`, optional)
- `timeFormat` (`string | null`, optional) — Provide time in format THH:MM:SS.ssssss.
- `timeZone` (`string | null`, optional) — Timezone used to interpret dates and times.
- `userGroups` (`ClockifyApi.ContainsUsersFilter | null`, optional)
- `userLocale` (`string | null`, optional) — Locale used for report formatting.
- `users` (`ClockifyApi.ContainsUsersFilter | null`, optional)
- `weekStart` (`"MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY" | "SATURDAY" | "SUNDAY" | null`, optional) — Configured week start day.
- `withoutDescription` (`boolean | null`, optional) — If true, report includes only entries with empty description.
- `zoomLevel` (`"WEEK" | "MONTH" | "YEAR" | null`, optional) — Report zoom level.

## `detailed`

`DetailedReportsRequest`:

- `workspaceId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `amountShown` (`"EARNED" | "COST" | "PROFIT" | "HIDE_AMOUNT" | "EXPORT" | null`, optional) — If provided, returns reports with the provided amount shown.
- `amounts` (`ClockifyApi.AmountType[] | null`, optional) — Amount columns to include.
- `approvalState` (`"APPROVED" | "UNAPPROVED" | "ALL" | null`, optional) — If provided, returns reports with the provided approval state.
- `archived` (`boolean | null`, optional) — Indicates whether the report is archived.
- `billable` (`boolean | null`, optional) — Indicates whether the report is billable. null sets no filter.
- `clients` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `currency` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `customFields` (`ClockifyApi.CustomFieldFilter[] | null`, optional) — Time entry custom field filters.
- `dateFormat` (`string | null`, optional) — Provide date in format YYYY-MM-DD.
- `dateRangeEnd` (`string`, required) — Provide date in format YYYY-MM-DDTHH:MM:SS.ssssss. Interpreted using the user's timezone or the provided timeZone.
- `dateRangeStart` (`string`, required) — Provide date in format YYYY-MM-DDTHH:MM:SS.ssssss. Interpreted using the user's timezone or the provided timeZone.
- `dateRangeType` (`"ABSOLUTE" | "TODAY" | "YESTERDAY" | "THIS_WEEK" | "LAST_WEEK" | "PAST_TWO_WEEKS" | "THIS_MONTH" | "LAST_MONTH" | "THIS_YEAR" | "LAST_YEAR" | null`, optional) — Date range preset.
- `description` (`string | null`, optional) — Search term for filtering report entries by description.
- `detailedFilter` (`ClockifyApi.DetailedFilter`, required)
- `exportType` (`"JSON" | "JSON_V1" | "PDF" | "CSV" | "XLSX" | "ZIP" | null`, optional) — Export format requested for the report.
- `invoicingState` (`"INVOICED" | "UNINVOICED" | "ALL" | null`, optional) — If provided, returns reports with the provided invoicing state.
- `projects` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `rounding` (`boolean | null`, optional) — Indicates whether report filter rounding is enabled.
- `sortOrder` (`"ASCENDING" | "DESCENDING" | null`, optional) — Sort order.
- `tags` (`ClockifyApi.ContainsTagFilter | null`, optional)
- `tasks` (`ClockifyApi.ContainsTaskFilter | null`, optional)
- `timeFormat` (`string | null`, optional) — Provide time in format THH:MM:SS.ssssss.
- `timeZone` (`string | null`, optional) — Timezone used to interpret dates and times.
- `userCustomFields` (`ClockifyApi.CustomFieldFilter[] | null`, optional) — User custom field filters.
- `userGroups` (`ClockifyApi.ContainsUsersFilter | null`, optional)
- `userLocale` (`string | null`, optional) — Locale used for report formatting.
- `users` (`ClockifyApi.ContainsUsersFilter | null`, optional)
- `weekStart` (`"MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY" | "SATURDAY" | "SUNDAY" | null`, optional) — Configured week start day.
- `withoutDescription` (`boolean | null`, optional) — If true, report includes only entries with empty description.
- `zoomLevel` (`"WEEK" | "MONTH" | "YEAR" | null`, optional) — Report zoom level.

## `summary`

`SummaryReportsRequest`:

- `workspaceId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `amountShown` (`"EARNED" | "COST" | "PROFIT" | "HIDE_AMOUNT" | "EXPORT" | null`, optional) — If provided, returns reports with the provided amount shown.
- `amounts` (`ClockifyApi.AmountType[] | null`, optional) — Amount columns to include.
- `approvalState` (`"APPROVED" | "UNAPPROVED" | "ALL" | null`, optional) — If provided, returns reports with the provided approval state.
- `archived` (`boolean | null`, optional) — Indicates whether the report is archived.
- `billable` (`boolean | null`, optional) — Indicates whether the report is billable.
- `clients` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `currency` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `customFields` (`ClockifyApi.CustomFieldFilter[] | null`, optional) — Time entry custom field filters.
- `dateFormat` (`string | null`, optional) — Provide date in format YYYY-MM-DD.
- `dateRangeEnd` (`string`, required) — Provide date in format YYYY-MM-DDTHH:MM:SS.ssssss. Interpreted using the user's timezone or the provided timeZone.
- `dateRangeStart` (`string`, required) — Provide date in format YYYY-MM-DDTHH:MM:SS.ssssss. Interpreted using the user's timezone or the provided timeZone.
- `dateRangeType` (`"ABSOLUTE" | "TODAY" | "YESTERDAY" | "THIS_WEEK" | "LAST_WEEK" | "PAST_TWO_WEEKS" | "THIS_MONTH" | "LAST_MONTH" | "THIS_YEAR" | "LAST_YEAR" | null`, optional) — Date range preset.
- `description` (`string | null`, optional) — Search term for filtering report entries by description.
- `exportType` (`"JSON" | "JSON_V1" | "PDF" | "CSV" | "XLSX" | "ZIP" | null`, optional) — Export format requested for the report.
- `invoicingState` (`"INVOICED" | "UNINVOICED" | "ALL" | null`, optional) — If provided, returns reports with the provided invoicing state.
- `projects` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `rounding` (`boolean | null`, optional) — Indicates whether report filter rounding is enabled.
- `sortOrder` (`"ASCENDING" | "DESCENDING" | null`, optional) — Sort order.
- `summaryFilter` (`ClockifyApi.SummaryFilter`, required)
- `tags` (`ClockifyApi.ContainsTagFilter | null`, optional)
- `tasks` (`ClockifyApi.ContainsTaskFilter | null`, optional)
- `timeFormat` (`string | null`, optional) — Provide time in format THH:MM:SS.ssssss.
- `timeZone` (`string | null`, optional) — Timezone used to interpret dates and times.
- `userCustomFields` (`ClockifyApi.CustomFieldFilter[] | null`, optional) — User custom field filters.
- `userGroups` (`ClockifyApi.ContainsUsersFilter | null`, optional)
- `userLocale` (`string | null`, optional) — Locale used for report formatting.
- `users` (`ClockifyApi.ContainsUsersFilter | null`, optional)
- `weekStart` (`"MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY" | "SATURDAY" | "SUNDAY" | null`, optional) — Configured week start day.
- `withoutDescription` (`boolean | null`, optional) — If true, report includes only entries with empty description.
- `zoomLevel` (`"WEEK" | "MONTH" | "YEAR" | null`, optional) — Report zoom level.

## `weekly`

`WeeklyReportsRequest`:

- `workspaceId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `amountShown` (`"EARNED" | "COST" | "PROFIT" | "HIDE_AMOUNT" | "EXPORT" | null`, optional) — If provided, returns reports with the provided amount shown.
- `amounts` (`ClockifyApi.AmountType[] | null`, optional) — Amount columns to include.
- `approvalState` (`"APPROVED" | "UNAPPROVED" | "ALL" | null`, optional) — If provided, returns reports with the provided approval state.
- `archived` (`boolean | null`, optional) — Indicates whether the report is archived.
- `billable` (`boolean | null`, optional) — Indicates whether the report is billable.
- `clients` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `currency` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `customFields` (`ClockifyApi.CustomFieldFilter[] | null`, optional) — Time entry custom field filters.
- `dateFormat` (`string | null`, optional) — Provide date in format YYYY-MM-DD.
- `dateRangeEnd` (`string`, required) — Provide date in format YYYY-MM-DDTHH:MM:SS.ssssss. Interpreted using the user's timezone or the provided timeZone.
- `dateRangeStart` (`string`, required) — Provide date in format YYYY-MM-DDTHH:MM:SS.ssssss. Interpreted using the user's timezone or the provided timeZone.
- `dateRangeType` (`"ABSOLUTE" | "TODAY" | "YESTERDAY" | "THIS_WEEK" | "LAST_WEEK" | "PAST_TWO_WEEKS" | "THIS_MONTH" | "LAST_MONTH" | "THIS_YEAR" | "LAST_YEAR" | null`, optional) — Date range preset.
- `description` (`string | null`, optional) — Search term for filtering report entries by description.
- `exportType` (`"JSON" | "JSON_V1" | "PDF" | "CSV" | "XLSX" | "ZIP" | null`, optional) — Export format requested for the report.
- `invoicingState` (`"INVOICED" | "UNINVOICED" | "ALL" | null`, optional) — If provided, returns reports with the provided invoicing state.
- `projects` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `rounding` (`boolean | null`, optional) — Indicates whether report filter rounding is enabled.
- `sortOrder` (`"ASCENDING" | "DESCENDING" | null`, optional) — Sort order.
- `tags` (`ClockifyApi.ContainsTagFilter | null`, optional)
- `tasks` (`ClockifyApi.ContainsTaskFilter | null`, optional)
- `timeFormat` (`string | null`, optional) — Provide time in format THH:MM:SS.ssssss.
- `timeZone` (`string | null`, optional) — Timezone used to interpret dates and times.
- `userCustomFields` (`ClockifyApi.CustomFieldFilter[] | null`, optional) — User custom field filters.
- `userGroups` (`ClockifyApi.ContainsUsersFilter | null`, optional)
- `userLocale` (`string | null`, optional) — Locale used for report formatting.
- `users` (`ClockifyApi.ContainsUsersFilter | null`, optional)
- `weekStart` (`"MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY" | "SATURDAY" | "SUNDAY" | null`, optional) — Configured week start day.
- `weeklyFilter` (`ClockifyApi.WeeklyFilter`, required)
- `withoutDescription` (`boolean | null`, optional) — If true, report includes only entries with empty description.
- `zoomLevel` (`"WEEK" | "MONTH" | "YEAR" | null`, optional) — Report zoom level.

## Common fields

- `timeViewMode`: Time view mode used to compute and display time entries and dates: TIME_SENSITIVE_VIEW (the server default when omitted) or AGGREGATED_TIME_VIEW. AGGREGATED_TIME_VIEW returns 400 code 501 "Action cannot be performed because Original time view is disabled on workspace." unless the workspace enables Original time view; any other value returns 400.
