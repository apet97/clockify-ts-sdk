# expenseReport

`client.expenseReport`: 1 method. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `generateDetailedReportV1`

Generate an expense report

`GenerateDetailedReportV1ExpenseReportRequest`:

- `workspaceId` (`string`, required) — 24-character hex identifier of the Clockify workspace.
- `approvalState` (`"APPROVED" | "UNAPPROVED" | "ALL" | null`, optional) — Represents an approval state
- `billable` (`boolean | null`, optional) — Indicates whether report is billable. null sets no filter.
- `categories` (`ClockifyApi.ContainsArchivedFilterV1 | null`, optional)
- `clients` (`ClockifyApi.ContainsArchivedFilterV1 | null`, optional)
- `currency` (`ClockifyApi.ContainsArchivedFilterV1 | null`, optional)
- `dateRangeEnd` (`string`, required) — Provide date in format YYYY-MM-DDTHH:MM:SS.ssssss. The system interprets this value based on the user's timezone (provided in the timeZone request parameter or the timezone configured in the user profile)
- `dateRangeStart` (`string`, required) — Provide date in format YYYY-MM-DDTHH:MM:SS.ssssss. The system interprets this value based on the user's timezone (provided in the timeZone request parameter or the timezone configured in the user profile)
- `dateRangeType` (`"ABSOLUTE" | "TODAY" | "YESTERDAY" | "THIS_WEEK" | "LAST_WEEK" | "PAST_TWO_WEEKS" | "THIS_MONTH" | "LAST_MONTH" | "THIS_YEAR" | "LAST_YEAR" | null`, optional) — A preset such as LAST_WEEK replaces `dateRangeStart` and `dateRangeEnd` (measured for the detailed report). Both are still required. Leave the preset out, or send ABSOLUTE, to use the two dates.
- `exportType` (`"JSON" | "JSON_V1" | "PDF" | "CSV" | "XLSX" | "ZIP" | null`, optional) — Represents an export type
- `invoicingState` (`"INVOICED" | "UNINVOICED" | "ALL" | null`, optional) — Represents an invoicing state
- `note` (`string | null`, optional) — Represents a search term for filtering report entries by note
- `page` (`number | null`, optional)
- `pageSize` (`number | null`, optional)
- `projects` (`ClockifyApi.ContainsArchivedFilterV1 | null`, optional)
- `sortColumn` (`"ID" | "PROJECT" | "USER" | "CATEGORY" | "DATE" | "AMOUNT" | null`, optional) — Represents expenses sort column
- `sortOrder` (`"ASCENDING" | "DESCENDING" | null`, optional) — Represents a sort order
- `tasks` (`ClockifyApi.ContainsTaskFilterV1 | null`, optional)
- `timeZone` (`string | null`, optional) — Represents a time zone
- `userGroups` (`ClockifyApi.ContainsUsersFilterV1 | null`, optional)
- `userLocale` (`string | null`, optional) — Represents a user locale
- `users` (`ClockifyApi.ContainsUsersFilterV1 | null`, optional)
- `weekStart` (`"MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY" | "SATURDAY" | "SUNDAY" | null`, optional) — Represents week start
- `withoutNote` (`boolean | null`, optional) — If set to 'true', report will only include entries with empty note
- `zoomLevel` (`"WEEK" | "MONTH" | "YEAR" | null`, optional) — Represents a zoom level

## Types

### `ContainsArchivedFilterV1`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN" | "CONTAINS_ONLY"`, optional) — Represents a contains type.
- `ids` (`string[]`, optional) — Filter includes provided list of ids.
- `status` (`"ACTIVE" | "ARCHIVED" | "ALL"`, optional) — Filter entities in 'contains' by their status.

### `ContainsTaskFilterV1`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN" | "CONTAINS_ONLY"`, optional) — Represents a contains type.
- `ids` (`string[]`, optional) — Filter includes provided list of ids.
- `status` (`"ACTIVE" | "ARCHIVED" | "ALL"`, optional) — Filter entities in 'contains' by their status.

### `ContainsUsersFilterV1`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN" | "CONTAINS_ONLY"`, optional) — Represents a contains type.
- `ids` (`string[]`, optional) — Filter includes provided list of ids.
- `status` (`"ALL" | "ACTIVE_WITH_PENDING" | "ACTIVE" | "PENDING" | "INACTIVE"`, optional) — Filter entities in 'contains' by their status.
