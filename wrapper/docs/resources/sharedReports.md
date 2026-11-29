# sharedReports

5 methods on `client.sharedReports`.

> Compact reference auto-generated from the synced SDK. For full type expansions, see the [TypeDoc reference](../../../docs/api/).

## Methods

### `view`

**Request fields** (`ViewSharedReportsRequest`):

- `sharedReportId` (`string`, required)
- `exportType` (`"JSON_V1" \| "JSON" \| "CSV" \| "XLSX" \| "PDF"`, optional) — Output format for shared report execution (JSON, CSV, XLSX, PDF).
- `dateRangeStart` (`string`, optional) — Overrides the saved range start. `YYYY-MM-DDTHH:MM:SS`.
- `dateRangeEnd` (`string`, optional) — Overrides the saved range end. `YYYY-MM-DDTHH:MM:SS`.
- `sortColumn` (`string`, optional) — Validated against the report type; an unknown column returns 400.
- `sortOrder` (`"ASCENDING" \| "DESCENDING"`, optional) — Sort direction for shared report rows (ASCENDING or DESCENDING).
- `page` (`number`, optional) — 1-based page number for shared report pagination (integer, default 1).
- `pageSize` (`number`, optional) — Number of rows per page for shared report execution (integer, default 50).
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — Time view mode used to compute and display time entries and dates: TIME_SENSITIVE_VIEW (the server default when omitted) or AGGREGATED_TIME_VIEW. AGGREGATED_TIME_VIEW returns 400 code 501 "Action cannot be performed because Original time view is disabled on workspace." unless the workspace enables Original time view; any other value returns 400.

### `list`

**Request fields** (`ListSharedReportsRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `page` (`number`, optional) — 1-based page number for shared report pagination (integer, default 1).
- `pageSize` (`number`, optional) — Number of rows per page for shared report execution (integer, default 50).
- `sharedReportsFilter` (`"ALL" \| "ALL_ADMIN" \| "CREATED_BY_ME" \| "SHARED_WITH_ME"`, optional) — Filters shared reports by origin.

### `create`

**Request fields** (`SharedReportCreate`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `filter` (`ClockifyApi.SharedReportFilter`, required)
- `isPublic` (`boolean`, optional)
- `name` (`string`, required)
- `type` (`"SUMMARY" \| "DETAILED" \| "WEEKLY" \| "EXPENSE_DETAILED" \| "INVOICE_TIME" \| "KIOSK_PIN_LIST" \| "ATTENDANCE_DETAILED" \| "ATTENDANCE_SUMMARY" \| "ASSIGNMENT_LIST" \| "ASSIGNMENT_SCHEDULE" \| "APPROVAL_DETAILED" \| "APPROVAL_SUMMARY" \| "BALANCE_LIST" \| "INVOICE_AMOUNT_LIST" \| "INVOICE_DETAILED" \| "TIMEOFF_DETAILED" \| "TIMEOFF_HOLIDAY" \| "TIMEOFF_BALANCE" \| "EXPENSE_SUMMARY"`, required)
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `body` (`SharedReportCreateBody`, required)
- `filter` (`ClockifyApi.SharedReportFilter`, required)
- `isPublic` (`boolean`, optional)
- `name` (`string`, required)
- `type` (`"SUMMARY" \| "DETAILED" \| "WEEKLY" \| "EXPENSE_DETAILED" \| "INVOICE_TIME" \| "KIOSK_PIN_LIST" \| "ATTENDANCE_DETAILED" \| "ATTENDANCE_SUMMARY" \| "ASSIGNMENT_LIST" \| "ASSIGNMENT_SCHEDULE" \| "APPROVAL_DETAILED" \| "APPROVAL_SUMMARY" \| "BALANCE_LIST" \| "INVOICE_AMOUNT_LIST" \| "INVOICE_DETAILED" \| "TIMEOFF_DETAILED" \| "TIMEOFF_HOLIDAY" \| "TIMEOFF_BALANCE" \| "EXPENSE_SUMMARY"`, required)

### `update`

**Request fields** (`UpdateSharedReportsRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `sharedReportId` (`string`, required)
- `filter` (`ClockifyApi.SharedReportFilter`, required)
- `isPublic` (`boolean`, optional)
- `name` (`string`, required)
- `type` (`"SUMMARY" \| "DETAILED" \| "WEEKLY" \| "EXPENSE_DETAILED" \| "INVOICE_TIME" \| "KIOSK_PIN_LIST" \| "ATTENDANCE_DETAILED" \| "ATTENDANCE_SUMMARY" \| "ASSIGNMENT_LIST" \| "ASSIGNMENT_SCHEDULE" \| "APPROVAL_DETAILED" \| "APPROVAL_SUMMARY" \| "BALANCE_LIST" \| "INVOICE_AMOUNT_LIST" \| "INVOICE_DETAILED" \| "TIMEOFF_DETAILED" \| "TIMEOFF_HOLIDAY" \| "TIMEOFF_BALANCE" \| "EXPENSE_SUMMARY"`, required)
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `sharedReportId` (`string`, required)
- `body` (`UpdateSharedReportsRequestBody`, required)
- `filter` (`ClockifyApi.SharedReportFilter`, required)
- `isPublic` (`boolean`, optional)
- `name` (`string`, required)
- `type` (`"SUMMARY" \| "DETAILED" \| "WEEKLY" \| "EXPENSE_DETAILED" \| "INVOICE_TIME" \| "KIOSK_PIN_LIST" \| "ATTENDANCE_DETAILED" \| "ATTENDANCE_SUMMARY" \| "ASSIGNMENT_LIST" \| "ASSIGNMENT_SCHEDULE" \| "APPROVAL_DETAILED" \| "APPROVAL_SUMMARY" \| "BALANCE_LIST" \| "INVOICE_AMOUNT_LIST" \| "INVOICE_DETAILED" \| "TIMEOFF_DETAILED" \| "TIMEOFF_HOLIDAY" \| "TIMEOFF_BALANCE" \| "EXPENSE_SUMMARY"`, required)

### `delete`

**Request fields** (`DeleteSharedReportsRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `sharedReportId` (`string`, required)

