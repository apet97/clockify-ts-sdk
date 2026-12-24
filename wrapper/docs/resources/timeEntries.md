# timeEntries

`client.timeEntries`: 13 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `create`

Add a new time entry

`CreateTimeEntryRequest`:

- `workspaceId` (`string`, required)
- `billable` (`boolean | null`, optional) — see [Common fields](#common-fields)
- `customFields` (`{ customFieldId?: string; sourceType?: "WORKSPACE" | "PROJECT"; value?: unknown }[] | null`, optional)
- `description` (`string | null`, optional)
- `end` (`string | null`, optional)
- `projectId` (`string | null`, optional)
- `start` (`string`, optional) — see [Common fields](#common-fields)
- `tagIds` (`string[] | null`, optional)
- `taskId` (`string | null`, optional)
- `type` (`"REGULAR" | "BREAK" | null`, optional)

## `get`

Get time entry

`GetTimeEntriesRequest`:

- `workspaceId` (`string`, required)
- `timeEntryId` (`string`, required)
- `hydrated` (`boolean`, optional) — Flag to set whether to include additional information of a time entry or not.
- `consider-duration-format` (`boolean`, optional)

## `update`

Update time entry

Send the `end` of a finished entry: without it, Clockify starts its timer again.

Clockify can clear or reset what the request leaves out. `timeEntryUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateTimeEntriesRequest`:

- `workspaceId` (`string`, required)
- `timeEntryId` (`string`, required)
- `billable` (`boolean`, optional)
- `customFields` (`{ customFieldId?: string; sourceType?: "WORKSPACE" | "PROJECT"; value?: unknown }[]`, optional)
- `description` (`string | null`, optional)
- `end` (`string | null`, optional) — An entry without an end is a running timer. null starts the timer of a finished entry again.
- `projectId` (`string | null`, optional)
- `start` (`string`, required) — Start timestamp in yyyy-MM-ddThh:mm:ssZ format. Required: a PUT replaces the entry, and the live API answers 400 when start is omitted.
- `tagIds` (`string[]`, optional)
- `taskId` (`string | null`, optional)
- `type` (`"REGULAR" | "BREAK"`, optional)

## `delete`

Delete time entry

`DeleteTimeEntriesRequest`:

- `workspaceId` (`string`, required)
- `timeEntryId` (`string`, required)

## `getMultipleTimeEntries`

Get multiple time entries on a workspace

`GetMultipleTimeEntriesTimeEntriesRequest`:

- `workspaceId` (`string`, required)
- `hydrated` (`boolean | null`, optional) — Flag to set whether to include additional information of time entries or not.
- `timeEntryIds` (`string[]`, required) — Represents time entry identifiers across the system.

## `markInvoiced`

Mark time entries as invoiced

`MarkInvoicedTimeEntriesRequest`:

- `workspaceId` (`string`, required)
- `invoiced` (`boolean`, required)
- `timeEntryIds` (`string[]`, required)

## `listInProgress`

Get all in progress time entries

`ListInProgressTimeEntriesRequest`:

- `workspaceId` (`string`, required) — 24-character hex identifier of the Clockify workspace.
- `page` (`number`, optional) — 1-based page number for in-progress time entries pagination (integer, default 1).
- `page-size` (`number`, optional) — Number of in-progress time entries per page (integer, default 50, max 5000).

## `listForUser`

List time entries for a user

`ListForUserTimeEntriesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `description` (`string`, optional) — Represents a term for searching time entries by description.
- `start` (`string`, optional) — Converted to UTC, then read as wall-clock time in the caller's time zone (measured).
- `end` (`string`, optional) — Converted to UTC, then read as wall-clock time in the caller's time zone (measured).
- `project` (`string`, optional) — If provided, you'll get a filtered list of time entries that matches the provided string in their project id.
- `task` (`string`, optional) — If provided, you'll get a filtered list of time entries that matches the provided string in their task id.
- `tags` (`string[]`, optional) — If provided, you'll get a filtered list of time entries that matches the provided string(s) in their tag id(s).
- `project-required` (`boolean`, optional) — Flag to set whether to only get time entries which have a project.
- `task-required` (`boolean`, optional) — Flag to set whether to only get time entries which have tasks.
- `hydrated` (`boolean`, optional) — Flag to set whether to include additional information on time entries or not.
- `in-progress` (`boolean`, optional) — Flag to set whether to filter only in progress time entries.
- `get-week-before` (`string`, optional) — Valid yyyy-MM-ddThh:mm:ssZ format date. If provided, filters results within the week before the datetime provided and only those entries with assigned project or task.
- `page` (`number`, optional) — 1-based page number (integer, default 1).
- `page-size` (`number`, optional) — Hyphenated `page-size` is the documented spelling for v1 listing endpoints. Note: shared-reports uses `pageSize` (camelCase); the hyphenated form is silently ignored there.
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)

## `createForUser`

Create time entry for a user

`CreateForUserTimeEntriesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `from-entry` (`string`, optional)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `billable` (`boolean | null`, optional) — see [Common fields](#common-fields)
- `customFields` (`{ customFieldId?: string; sourceType?: "WORKSPACE" | "PROJECT"; value?: unknown }[] | null`, optional)
- `description` (`string | null`, optional)
- `end` (`string | null`, optional) — Omit to start a running timer
- `projectId` (`string | null`, optional)
- `start` (`string`, optional) — see [Common fields](#common-fields)
- `tagIds` (`string[] | null`, optional)
- `taskId` (`string | null`, optional)
- `type` (`"REGULAR" | "BREAK" | null`, optional)

## `startTimer`

Bulk replace time entries, no timer

Clockify can clear or reset what the request leaves out. `timeEntriesBulkUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`StartTimerTimeEntriesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `hydrated` (`boolean`, optional) — If set to true, results will contain additional information about the time entry.
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `body` (`ClockifyApi.BulkEditTimeEntryRequest[]`, required)

## `updateForUser`

Stop running timer

`UpdateForUserTimeEntriesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `end` (`string`, required)

## `deleteMany`

Delete all time entries for a user on a workspace

`DeleteManyTimeEntriesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `time-entry-ids` (`string[]`, required) — Represents a list of time entry ids to delete.

## `duplicate`

Duplicate time entry

`DuplicateTimeEntriesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `timeEntryId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)

## Common fields

- `billable`: Left out or null, the entry is saved as not billable, also on a billable project. Only a member's own entry takes the flag of the project, where only administrators may change it. `isBillableWork` from `/timer` reads the flag for new time.
- `start`: Start timestamp in yyyy-MM-ddThh:mm:ssZ format. Optional: omit it (or send {}) to start a running timer at the current server time (201 Created). An empty string is rejected with 400.
- `timeViewMode`: How times and dates are computed and displayed: TIME_SENSITIVE_VIEW (the server default when omitted) or AGGREGATED_TIME_VIEW. AGGREGATED_TIME_VIEW returns 400 code 501 "Action cannot be performed because Original time view is disabled on workspace." unless the workspace enables Original time view; any other value returns 400.

## Types

### `BulkEditTimeEntryRequest`

- `billable` (`boolean`, optional)
- `customFields` (`{ customFieldId?: string; sourceType?: "WORKSPACE" | "PROJECT"; value?: unknown }[]`, optional)
- `description` (`string | null`, optional) — Clockify clears the description of an entry that is sent without one.
- `end` (`string`, required)
- `id` (`string`, required)
- `projectId` (`string`, optional)
- `start` (`string`, required)
- `tagIds` (`string[]`, optional) — Clockify removes the tags of an entry that is sent without this field.
- `taskId` (`string | null`, optional) — Clockify clears the task of an entry that is sent without this field.
- `type` (`"REGULAR" | "BREAK"`, optional)
