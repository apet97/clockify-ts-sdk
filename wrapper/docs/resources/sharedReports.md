# sharedReports

`client.sharedReports`: 5 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `view`

Public/bare GET of a shared report or export

`ViewSharedReportsRequest`:

- `sharedReportId` (`string`, required)
- `exportType` (`"JSON_V1" | "JSON" | "CSV" | "XLSX" | "PDF"`, optional) — Output format for shared report execution (JSON, CSV, XLSX, PDF).
- `dateRangeStart` (`string`, optional) — Overrides the saved range start. `YYYY-MM-DDTHH:MM:SS`.
- `dateRangeEnd` (`string`, optional) — Overrides the saved range end. `YYYY-MM-DDTHH:MM:SS`.
- `sortColumn` (`string`, optional) — Validated against the report type; an unknown column returns 400.
- `sortOrder` (`"ASCENDING" | "DESCENDING"`, optional) — Sort direction for shared report rows (ASCENDING or DESCENDING).
- `page` (`number`, optional) — 1-based page number (integer, default 1).
- `pageSize` (`number`, optional) — Number of rows per page for shared report execution (integer, default 50).
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — Time view mode used to compute and display time entries and dates: TIME_SENSITIVE_VIEW (the server default when omitted) or AGGREGATED_TIME_VIEW. AGGREGATED_TIME_VIEW returns 400 code 501 "Action cannot be performed because Original time view is disabled on workspace." unless the workspace enables Original time view; any other value returns 400.

## `list`

List shared reports

`ListSharedReportsRequest`:

- `workspaceId` (`string`, required)
- `page` (`number`, optional) — 1-based page number (integer, default 1).
- `pageSize` (`number`, optional) — Number of rows per page for shared report execution (integer, default 50).
- `sharedReportsFilter` (`"ALL" | "ALL_ADMIN" | "CREATED_BY_ME" | "SHARED_WITH_ME"`, optional) — Filters shared reports by origin.

## `create`

Create shared report

`SharedReportCreate`:

- `workspaceId` (`string`, required)
- `filter` (`ClockifyApi.SharedReportFilter`, required)
- `fixedDate` (`boolean`, optional) — Whether the dates are locked for the people who open the report.
- `isPublic` (`boolean | null`, optional)
- `name` (`string | null`, required)
- `type` (`"SUMMARY" | "DETAILED" | "WEEKLY" | "EXPENSE_DETAILED" | "INVOICE_TIME" | "KIOSK_PIN_LIST" | "ATTENDANCE_DETAILED" | "ATTENDANCE_SUMMARY" | "ASSIGNMENT_LIST" | "ASSIGNMENT_SCHEDULE" | "APPROVAL_DETAILED" | "APPROVAL_SUMMARY" | "BALANCE_LIST" | "INVOICE_AMOUNT_LIST" | "INVOICE_DETAILED" | "TIMEOFF_DETAILED" | "TIMEOFF_HOLIDAY" | "TIMEOFF_BALANCE" | "EXPENSE_SUMMARY"`, required)
- `visibleToUserGroups` (`string[]`, optional) — IDs of the user groups that see a private report.
- `visibleToUsers` (`string[]`, optional) — IDs of the users that see a private report.

## `update`

Update shared report

Changes the name of a shared report, its visibility, whether its dates are locked, and the people and groups that see it. `name` is required. Clockify resets what the body leaves out: `isPublic` and `fixedDate` to false, `visibleToUsers` and `visibleToUserGroups` to nobody. Send the stored values of those that must stay. `type` and `filter` cannot change: Clockify keeps both for the life of the report, ignores them here and answers 200 with the stored ones. For another filter, create a new shared report. Only the path with the workspace takes an update; PUT and PATCH on `/shared-reports/{sharedReportId}` answer 405.

Clockify can clear or reset what the request leaves out. `sharedReportUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateSharedReportsRequest`:

- `workspaceId` (`string`, required)
- `sharedReportId` (`string`, required)
- `filter` (`ClockifyApi.SharedReportFilter | null`, optional) — Ignored: it cannot change after the creation.
- `fixedDate` (`boolean`, optional) — Whether the dates are locked for the people who open the report. Left out, it becomes false.
- `isPublic` (`boolean`, optional) — Left out, it becomes false.
- `name` (`string`, required)
- `type` (`"SUMMARY" | "DETAILED" | "WEEKLY" | "EXPENSE_DETAILED" | "INVOICE_TIME" | "KIOSK_PIN_LIST" | "ATTENDANCE_DETAILED" | "ATTENDANCE_SUMMARY" | "ASSIGNMENT_LIST" | "ASSIGNMENT_SCHEDULE" | "APPROVAL_DETAILED" | "APPROVAL_SUMMARY" | "BALANCE_LIST" | "INVOICE_AMOUNT_LIST" | "INVOICE_DETAILED" | "TIMEOFF_DETAILED" | "TIMEOFF_HOLIDAY" | "TIMEOFF_BALANCE" | "EXPENSE_SUMMARY" | null`, optional) — Ignored: it cannot change after the creation.
- `visibleToUserGroups` (`string[]`, optional) — IDs of the user groups that see a private report. Left out, the list is cleared.
- `visibleToUsers` (`string[]`, optional) — IDs of the users that see a private report. Left out, the list is cleared.

## `delete`

Delete shared report

`DeleteSharedReportsRequest`:

- `workspaceId` (`string`, required)
- `sharedReportId` (`string`, required)

## Types

### `SharedReportFilter`

- `attendanceFilter` (`ClockifyApi.SharedAttendanceFilter`, optional)
- `dateRangeEnd` (`string`, required)
- `dateRangeStart` (`string`, required)
- `detailedFilter` (`ClockifyApi.SharedDetailedFilter`, optional)
- `exportType` (`"JSON_V1" | "JSON" | "CSV" | "XLSX" | "PDF"`, required)
- `summaryFilter` (`ClockifyApi.SharedSummaryFilter`, optional)
- `weeklyFilter` (`ClockifyApi.SharedWeeklyFilter`, optional)

### `SharedAttendanceFilter`

- `page` (`number`, optional)
- `pageSize` (`number`, optional)
- `users` (`{ contains?: "CONTAINS" | "DOES_NOT_CONTAIN" | "CONTAINS_ONLY"; ids?: string[]; status?: "ALL" | "ACTIVE" | "INACTIVE" }`, optional)

### `SharedDetailedFilter`

- `auditFilter` (`Record<string, unknown>`, optional)
- `options` (`Record<string, unknown>`, optional)
- `page` (`number`, optional)
- `pageSize` (`number`, optional)
- `sortColumn` (`string`, optional)
- `sortOrder` (`"ASCENDING" | "DESCENDING"`, optional)

### `SharedSummaryFilter`

- `groups` (`("CLIENT" | "PROJECT" | "TASK" | "DATE" | "WEEK" | "MONTH" | "TIMEENTRY" | "USER" | "TAG")[]`, required)
- `sortColumn` (`string`, optional)

### `SharedWeeklyFilter`

- `group` (`"PROJECT" | "USER"`, required)
- `subgroup` (`"TIME"`, required)
