# reports

`client.reports`: 4 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `attendance`

Generate an attendance report

`AttendanceReportsRequest`:

- `workspaceId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `amountShown` (`"EARNED" | "COST" | "PROFIT" | "HIDE_AMOUNT" | "EXPORT" | null`, optional) — If provided, returns reports with the provided amount shown.
- `amounts` (`ClockifyApi.AmountType[] | null`, optional) — Amount columns to include.
- `approvalState` (`"APPROVED" | "UNAPPROVED" | "ALL" | null`, optional) — Clockify ignores this filter here and answers for everybody and all their time (measured 2026-12-23). The detailed and the summary report apply it.
- `archived` (`boolean | null`, optional) — Indicates whether the report is archived.
- `attendanceFilter` (`ClockifyApi.AttendanceFilter`, required)
- `billable` (`boolean`, optional) — Clockify ignores this filter here and answers for everybody and all their time (measured 2026-12-23). The detailed and the summary report apply it.
- `clients` (`ClockifyApi.ContainsArchivedFilter | null`, optional) — Clockify ignores this filter here and answers for everybody and all their time (measured 2026-12-23). The detailed and the summary report apply it.
- `currency` (`ClockifyApi.ContainsArchivedFilter | null`, optional)
- `customFields` (`ClockifyApi.CustomFieldFilter[] | null`, optional) — Clockify ignores this filter here and answers for everybody and all their time (measured 2026-12-23). The detailed and the summary report apply it.
- `dateFormat` (`string | null`, optional) — Provide date in format YYYY-MM-DD.
- `dateRangeEnd` (`string`, required) — Last millisecond of a day in UTC: 2018-11-30T23:59:59.999Z.
- `dateRangeStart` (`string`, required) — First millisecond of a day in UTC: 2018-11-01T00:00:00.000Z.
- `dateRangeType` (`"ABSOLUTE" | "TODAY" | "YESTERDAY" | "THIS_WEEK" | "LAST_WEEK" | "PAST_TWO_WEEKS" | "THIS_MONTH" | "LAST_MONTH" | "THIS_YEAR" | "LAST_YEAR" | null`, optional) — Clockify ignores it in this report: `dateRangeStart` and `dateRangeEnd` count (measured 2026-12-23).
- `description` (`string`, optional) — Clockify ignores this filter here and answers for everybody and all their time (measured 2026-12-23). The detailed and the summary report apply it.
- `exportType` (`"JSON" | "JSON_V1" | "PDF" | "CSV" | "XLSX" | "ZIP" | null`, optional) — Export format requested for the report.
- `invoicingState` (`"INVOICED" | "UNINVOICED" | "ALL" | null`, optional) — Clockify ignores this filter here and answers for everybody and all their time (measured 2026-12-23). The detailed and the summary report apply it.
- `projects` (`ClockifyApi.ContainsArchivedFilter | null`, optional) — Clockify ignores this filter here and answers for everybody and all their time (measured 2026-12-23). The detailed and the summary report apply it.
- `rounding` (`boolean | null`, optional) — Indicates whether report filter rounding is enabled.
- `sortOrder` (`"ASCENDING" | "DESCENDING" | null`, optional) — Sort order.
- `tags` (`ClockifyApi.ContainsTagFilter | null`, optional) — Clockify ignores this filter here and answers for everybody and all their time (measured 2026-12-23). The detailed and the summary report apply it.
- `tasks` (`ClockifyApi.ContainsTaskFilter | null`, optional) — Clockify ignores this filter here and answers for everybody and all their time (measured 2026-12-23). The detailed and the summary report apply it.
- `timeFormat` (`string | null`, optional) — Provide time in format THH:MM:SS.ssssss.
- `timeZone` (`string | null`, optional) — Timezone used to interpret dates and times.
- `userGroups` (`ClockifyApi.ContainsUsersFilter | null`, optional)
- `userLocale` (`string | null`, optional) — Locale used for report formatting.
- `users` (`ClockifyApi.ContainsUsersFilter | null`, optional)
- `weekStart` (`"MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY" | "SATURDAY" | "SUNDAY" | null`, optional) — Configured week start day.
- `withoutDescription` (`boolean | null`, optional) — Clockify ignores this filter here and answers for everybody and all their time (measured 2026-12-23). The detailed and the summary report apply it.
- `zoomLevel` (`"WEEK" | "MONTH" | "YEAR" | null`, optional) — Report zoom level.

## `detailed`

Generate a detailed report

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
- `dateRangeType` (`"ABSOLUTE" | "TODAY" | "YESTERDAY" | "THIS_WEEK" | "LAST_WEEK" | "PAST_TWO_WEEKS" | "THIS_MONTH" | "LAST_MONTH" | "THIS_YEAR" | "LAST_YEAR" | null`, optional) — see [Common fields](#common-fields)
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

Generate a summary report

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
- `dateRangeType` (`"ABSOLUTE" | "TODAY" | "YESTERDAY" | "THIS_WEEK" | "LAST_WEEK" | "PAST_TWO_WEEKS" | "THIS_MONTH" | "LAST_MONTH" | "THIS_YEAR" | "LAST_YEAR" | null`, optional) — A preset such as LAST_WEEK replaces `dateRangeStart` and `dateRangeEnd`, which stay required. ABSOLUTE or no preset uses the two dates.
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

Generate a weekly report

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
- `dateRangeType` (`"ABSOLUTE" | "TODAY" | "YESTERDAY" | "THIS_WEEK" | "LAST_WEEK" | "PAST_TWO_WEEKS" | "THIS_MONTH" | "LAST_MONTH" | "THIS_YEAR" | "LAST_YEAR" | null`, optional) — A preset such as LAST_WEEK replaces `dateRangeStart` and `dateRangeEnd`, which stay required. ABSOLUTE or no preset uses the two dates.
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
- `dateRangeType`: A preset such as LAST_WEEK replaces `dateRangeStart` and `dateRangeEnd`. Both are still required. Leave the preset out, or send ABSOLUTE, to use the two dates.

## Types

### `AttendanceFilter`

- `breakFilters` (`ClockifyApi.CompareFilter[]`, optional) — Break duration filters. Values are hours multiplied by 100; e.g. 0.5h is 50.
- `capacityFilters` (`ClockifyApi.CompareFilter[]`, optional) — Daily work capacity filters. Values are hours multiplied by 100; e.g. 7.5h is 750.
- `endFilters` (`ClockifyApi.CompareFilter[]`, optional) — End time filters in 24-hour notation.
- `hasTimeOff` (`boolean`, optional) — If true, the report includes time off hours.
- `overtimeFilters` (`ClockifyApi.CompareFilter[]`, optional) — Overtime filters. Values are hours multiplied by 100; e.g. 1.5h is 150.
- `page` (`number`, optional) — Specifies page number.
- `pageSize` (`number`, optional) — At most 201.
- `sortColumn` (`"USER" | "DATE" | "START" | "END" | "BREAK" | "WORK" | "CAPACITY" | "OVERTIME" | "TIME_OFF"`, optional) — Column used for sorting attendance report rows.
- `startFilters` (`ClockifyApi.CompareFilter[]`, optional) — Start time filters in 24-hour notation.
- `workFilters` (`ClockifyApi.CompareFilter[]`, optional) — Completed work duration filters. Values are hours multiplied by 100; e.g. 7.5h is 750.

### `CompareFilter`

- `filtrationType` (`"EXACTLY" | "LARGER_THAN" | "SMALLER_THAN"`, required) — Comparison operator for the filter.
- `value` (`string`, required) — Value to compare with. Durations: hours × 100. Start and end: 24-hour notation.

### `ContainsArchivedFilter`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN" | "CONTAINS_ONLY"`, optional) — Represents a contains type.
- `ids` (`string[]`, optional) — Filter includes the provided list of ids.
- `status` (`"ACTIVE" | "ARCHIVED" | "ALL"`, optional) — Filter entities by status.

### `CustomFieldFilter`

- `id` (`string`, optional)
- `isEmpty` (`boolean`, optional) — Indicates whether the custom field is empty.
- `numberCondition` (`"EQUAL" | "GREATER_THAN" | "LESS_THAN"`, optional) — Represents a custom field number condition.
- `type` (`"TXT" | "NUMBER" | "DROPDOWN_SINGLE" | "DROPDOWN_MULTIPLE" | "CHECKBOX" | "LINK"`, optional) — Represents a type of custom field.
- `value` (`string | number | boolean | unknown[] | Record<string, unknown>`, optional) — Represents a custom field value. The value type depends on the custom field type.

### `ContainsTagFilter`

- `containedInTimeentry` (`"CONTAINS" | "DOES_NOT_CONTAIN" | "CONTAINS_ONLY"`, optional) — Filters whether tags are contained in time entries.
- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN" | "CONTAINS_ONLY"`, optional) — Represents a contains type.
- `ids` (`string[]`, optional) — Filter includes the provided list of ids.
- `status` (`"ACTIVE" | "ARCHIVED" | "ALL"`, optional) — Filter entities by status.

### `ContainsTaskFilter`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN" | "CONTAINS_ONLY"`, optional) — Represents a contains type.
- `ids` (`string[]`, optional) — Filter includes the provided list of ids.
- `status` (`"ACTIVE" | "ARCHIVED" | "ALL"`, optional) — Filter entities by status.

### `ContainsUsersFilter`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN" | "CONTAINS_ONLY"`, optional) — Represents a contains type.
- `ids` (`string[]`, optional) — Filter includes the provided list of user or user-group ids.
- `status` (`"ALL" | "ACTIVE_WITH_PENDING" | "ACTIVE" | "PENDING" | "INACTIVE"`, optional) — Filter users in contains by their status.

### `DetailedFilter`

- `auditFilter` (`ClockifyApi.AuditFilter`, optional)
- `options` (`ClockifyApi.DetailedOptions`, optional)
- `page` (`number`, optional)
- `pageSize` (`number`, optional)
- `sortColumn` (`"ID" | "DESCRIPTION" | "USER" | "DURATION" | "DATE" | "ZONED_DATE" | "NATURAL" | "USER_DATE"`, optional) — Column used for sorting detailed report rows.

### `AuditFilter`

- `duration` (`number`, optional) — Audit duration.
- `durationShorter` (`boolean`, optional) — Whether audit duration should be treated as shorter than the provided duration.
- `withoutProject` (`boolean`, optional) — Whether to filter entries without a project.
- `withoutTask` (`boolean`, optional) — Whether to filter entries without a task.

### `DetailedOptions`

- `totals` (`"CALCULATE" | "EXCLUDE"`, optional) — Controls whether totals are calculated or excluded.

### `SummaryFilter`

- `groups` (`ClockifyApi.SummaryGroup[]`, required) — Summary report grouping levels. Maximum 3 groups.
- `sortColumn` (`"GROUP" | "DURATION" | "AMOUNT" | "EARNED" | "COST" | "PROFIT"`, optional) — Column used for sorting summary report rows.
- `summaryChartType` (`"BILLABILITY" | "PROJECT"`, optional) — Summary chart type.

### `WeeklyFilter`

- `group` (`"USER" | "PROJECT"`, required) — Weekly report top-level group. Valid values are USER or PROJECT.
- `subgroup` (`"TIME"`, required) — Weekly report subgroup. Clockify weekly report subgroup is always TIME.
