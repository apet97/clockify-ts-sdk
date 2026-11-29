# timeEntries

13 methods on `client.timeEntries`.

> Compact reference auto-generated from the synced SDK. For full type expansions, see the [TypeDoc reference](../../../docs/api/).

## Methods

### `create`

**Request fields** (`CreateTimeEntryRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `billable` (`boolean`, optional)
- `description` (`string`, optional)
- `end` (`string`, optional)
- `projectId` (`string`, optional)
- `start` (`string`, optional) — Start timestamp in yyyy-MM-ddThh:mm:ssZ format. Optional: omit it (or send {}) to start a running timer at the current server time (201 Created). An empty string is rejected with 400.
- `tagIds` (`string[]`, optional)
- `taskId` (`string`, optional)
- `type` (`"REGULAR" \| "BREAK"`, optional)
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `body` (`CreateTimeEntryRequestBody`, required)
- `billable` (`boolean`, optional)
- `description` (`string`, optional)
- `end` (`string`, optional)
- `projectId` (`string`, optional)
- `start` (`string`, optional) — Start timestamp in yyyy-MM-ddThh:mm:ssZ format. Optional: omit it (or send {}) to start a running timer at the current server time (201 Created). An empty string is rejected with 400.
- `tagIds` (`string[]`, optional)
- `taskId` (`string`, optional)
- `type` (`"REGULAR" \| "BREAK"`, optional)

### `get`

**Request fields** (`GetTimeEntriesRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `timeEntryId` (`string`, required)
- `hydrated` (`boolean`, optional) — Flag to set whether to include additional information of a time entry or not.
- `consider-duration-format` (`boolean`, optional)

### `update`

**Request fields** (`UpdateTimeEntriesRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `timeEntryId` (`string`, required)
- `billable` (`boolean`, optional)
- `customFields` (`{ customFieldId?: string; sourceType?: "WORKSPACE" \| "PROJECT"; value?: unknown }[]`, optional)
- `description` (`string`, optional)
- `end` (`string`, optional) — Omit to start a running timer
- `projectId` (`string`, optional)
- `start` (`string`, optional) — Start timestamp in yyyy-MM-ddThh:mm:ssZ format. Optional: omit it (or send {}) to start a running timer at the current server time (201 Created). An empty string is rejected with 400.
- `tagIds` (`string[]`, optional)
- `taskId` (`string`, optional)
- `type` (`"REGULAR" \| "BREAK"`, optional)
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `timeEntryId` (`string`, required)
- `body` (`UpdateTimeEntriesRequestBody`, required)
- `billable` (`boolean`, optional)
- `customFields` (`{ customFieldId?: string; sourceType?: "WORKSPACE" \| "PROJECT"; value?: unknown }[]`, optional)
- `description` (`string`, optional)
- `end` (`string`, optional) — Omit to start a running timer
- `projectId` (`string`, optional)
- `start` (`string`, optional) — Start timestamp in yyyy-MM-ddThh:mm:ssZ format. Optional: omit it (or send {}) to start a running timer at the current server time (201 Created). An empty string is rejected with 400.
- `tagIds` (`string[]`, optional)
- `taskId` (`string`, optional)
- `type` (`"REGULAR" \| "BREAK"`, optional)

### `delete`

**Request fields** (`DeleteTimeEntriesRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `timeEntryId` (`string`, required)

### `getMultipleTimeEntries`

**Request fields** (`GetMultipleTimeEntriesTimeEntriesRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `hydrated` (`boolean`, optional) — Flag to set whether to include additional information of time entries or not.
- `timeEntryIds` (`string[]`, required) — Represents time entry identifiers across the system.
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `body` (`GetMultipleTimeEntriesTimeEntriesRequestBody`, required)
- `hydrated` (`boolean`, optional) — Flag to set whether to include additional information of time entries or not.
- `timeEntryIds` (`string[]`, required) — Represents time entry identifiers across the system.

### `markInvoiced`

**Request fields** (`MarkInvoicedTimeEntriesRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `invoiced` (`boolean`, required)
- `timeEntryIds` (`string[]`, required)
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `body` (`MarkInvoicedTimeEntriesRequestBody`, required)
- `invoiced` (`boolean`, required)
- `timeEntryIds` (`string[]`, required)

### `listInProgress`

**Request fields** (`ListInProgressTimeEntriesRequest`):

- `workspaceId` (`string`, required) — 24-character hex identifier of the Clockify workspace.
- `page` (`number`, optional) — 1-based page number for in-progress time entries pagination (integer, default 1).
- `page-size` (`number`, optional) — Number of in-progress time entries per page (integer, default 50, max 5000).

### `listForUser`

**Request fields** (`ListForUserTimeEntriesRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `userId` (`string`, required) — Represents a user identifier across the system.
- `description` (`string`, optional) — Represents a term for searching time entries by description.
- `start` (`string`, optional) — Represents a start date in the yyyy-MM-ddThh:mm:ssZ format.
- `end` (`string`, optional) — Represents an end date in the yyyy-MM-ddThh:mm:ssZ format.
- `project` (`string`, optional) — If provided, you'll get a filtered list of time entries that matches the provided string in their project id.
- `task` (`string`, optional) — If provided, you'll get a filtered list of time entries that matches the provided string in their task id.
- `tags` (`string[]`, optional) — If provided, you'll get a filtered list of time entries that matches the provided string(s) in their tag id(s).
- `project-required` (`boolean`, optional) — Flag to set whether to only get time entries which have a project.
- `task-required` (`boolean`, optional) — Flag to set whether to only get time entries which have tasks.
- `hydrated` (`boolean`, optional) — Flag to set whether to include additional information on time entries or not.
- `in-progress` (`boolean`, optional) — Flag to set whether to filter only in progress time entries.
- `get-week-before` (`string`, optional) — Valid yyyy-MM-ddThh:mm:ssZ format date. If provided, filters results within the week before the datetime provided and only those entries with assigned project or task.
- `page` (`number`, optional) — 1-based page number for shared report pagination (integer, default 1).
- `page-size` (`number`, optional)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — Time view mode used to compute and display time entries and dates: TIME_SENSITIVE_VIEW (the server default when omitted) or AGGREGATED_TIME_VIEW. AGGREGATED_TIME_VIEW returns 400 code 501 "Action cannot be performed because Original time view is disabled on workspace." unless the workspace enables Original time view; any other value returns 400.

### `createForUser`

**Request fields** (`CreateForUserTimeEntriesRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `userId` (`string`, required) — Represents a user identifier across the system.
- `from-entry` (`string`, optional) — Represents a time entry identifier across the system.
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — Time view mode used to compute and display time entries and dates: TIME_SENSITIVE_VIEW (the server default when omitted) or AGGREGATED_TIME_VIEW. AGGREGATED_TIME_VIEW returns 400 code 501 "Action cannot be performed because Original time view is disabled on workspace." unless the workspace enables Original time view; any other value returns 400.
- `billable` (`boolean`, optional)
- `customFields` (`{ customFieldId?: string; sourceType?: "WORKSPACE" \| "PROJECT"; value?: unknown }[]`, optional)
- `description` (`string`, optional)
- `end` (`string`, optional) — Omit to start a running timer
- `projectId` (`string`, optional)
- `start` (`string`, optional) — Start timestamp in yyyy-MM-ddThh:mm:ssZ format. Optional: omit it (or send {}) to start a running timer at the current server time (201 Created). An empty string is rejected with 400.
- `tagIds` (`string[]`, optional)
- `taskId` (`string`, optional)
- `type` (`"REGULAR" \| "BREAK"`, optional)
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `userId` (`string`, required) — Represents a user identifier across the system.
- `from-entry` (`string`, optional) — Represents a time entry identifier across the system.
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — Time view mode used to compute and display time entries and dates: TIME_SENSITIVE_VIEW (the server default when omitted) or AGGREGATED_TIME_VIEW. AGGREGATED_TIME_VIEW returns 400 code 501 "Action cannot be performed because Original time view is disabled on workspace." unless the workspace enables Original time view; any other value returns 400.
- `body` (`CreateForUserTimeEntriesRequestBody`, required)
- `billable` (`boolean`, optional)
- `customFields` (`{ customFieldId?: string; sourceType?: "WORKSPACE" \| "PROJECT"; value?: unknown }[]`, optional)
- `description` (`string`, optional)
- `end` (`string`, optional) — Omit to start a running timer
- `projectId` (`string`, optional)
- `start` (`string`, optional) — Start timestamp in yyyy-MM-ddThh:mm:ssZ format. Optional: omit it (or send {}) to start a running timer at the current server time (201 Created). An empty string is rejected with 400.
- `tagIds` (`string[]`, optional)
- `taskId` (`string`, optional)
- `type` (`"REGULAR" \| "BREAK"`, optional)

### `startTimer`

**Request fields** (`StartTimerTimeEntriesRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `userId` (`string`, required) — Represents a user identifier across the system.
- `hydrated` (`boolean`, optional) — If set to true, results will contain additional information about the time entry.
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — Time view mode used to compute and display time entries and dates: TIME_SENSITIVE_VIEW (the server default when omitted) or AGGREGATED_TIME_VIEW. AGGREGATED_TIME_VIEW returns 400 code 501 "Action cannot be performed because Original time view is disabled on workspace." unless the workspace enables Original time view; any other value returns 400.
- `body` (`ClockifyApi.BulkEditTimeEntryRequest[]`, required)

### `updateForUser`

**Request fields** (`UpdateForUserTimeEntriesRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `userId` (`string`, required) — Represents a user identifier across the system.
- `end` (`string`, required)
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `userId` (`string`, required) — Represents a user identifier across the system.
- `body` (`UpdateForUserTimeEntriesRequestBody`, required)
- `end` (`string`, required)

### `deleteMany`

**Request fields** (`DeleteManyTimeEntriesRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `userId` (`string`, required) — Represents a user identifier across the system.
- `time-entry-ids` (`string[]`, required) — Represents a list of time entry ids to delete.

### `duplicate`

**Request fields** (`DuplicateTimeEntriesRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `userId` (`string`, required) — Represents a user identifier across the system.
- `timeEntryId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — Time view mode used to compute and display time entries and dates: TIME_SENSITIVE_VIEW (the server default when omitted) or AGGREGATED_TIME_VIEW. AGGREGATED_TIME_VIEW returns 400 code 501 "Action cannot be performed because Original time view is disabled on workspace." unless the workspace enables Original time view; any other value returns 400.

