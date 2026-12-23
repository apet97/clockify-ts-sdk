# timeOff

`client.timeOff`: 5 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `submit`

Create a time off request

`SubmitTimeOffRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `note` (`string`, optional) — Provide the note you would like to use for creating the time off request.
- `timeOffPeriod` (`ClockifyApi.TimeOffRequestPeriodV1Request`, required)

## `changeTimeOffRequestStatus`

Change a time off request status

`ChangeTimeOffRequestStatusTimeOffRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `requestId` (`string`, required) — Represents a time off request identifier across the system.
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `note` (`string`, optional) — Provide the note you would like to use for changing the time off request.
- `status` (`"APPROVED" | "REJECTED"`, required) — Provide the status you would like to use for changing the time off request.

## `withdraw`

Delete a time off request

`WithdrawTimeOffRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `requestId` (`string`, required) — Represents a time off request identifier across the system.
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)

## `submitForUser`

Create a time off request for a user

`SubmitForUserTimeOffRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `userId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `note` (`string`, optional) — Provide the note you would like to use for creating the time off request.
- `timeOffPeriod` (`ClockifyApi.TimeOffRequestPeriodV1Request`, required)

## `list`

Get all time off requests on a workspace

`ListTimeOffRequest`:

- `workspaceId` (`string`, required)
- `end` (`string`, optional) — The end of the range that the time off overlaps. Format YYYY-MM-DDTHH:MM:SS.ssssssZ.
- `page` (`number | null`, optional)
- `pageSize` (`number | null`, optional)
- `start` (`string | null`, optional) — The list holds the requests whose time off overlaps `start` to `end`. A `start` without an `end` answers 400. Format YYYY-MM-DDTHH:MM:SS.ssssssZ.
- `statuses` (`ClockifyApi.RequestStatusType[] | null`, optional) — Left out, the list holds only PENDING requests. ALL gives every status.
- `userGroups` (`string[] | null`, optional) — Provide the user group ids of time off requests.
- `users` (`string[] | null`, optional) — Provide the user ids of time off requests. If empty, will return time off requests of all users (with a maximum of 5000 users).

## Common fields

- `timeViewMode`: Time view mode used to compute and display time entries and dates: TIME_SENSITIVE_VIEW (the server default when omitted) or AGGREGATED_TIME_VIEW. AGGREGATED_TIME_VIEW returns 400 code 501 "Action cannot be performed because Original time view is disabled on workspace." unless the workspace enables Original time view; any other value returns 400.

## Types

### `TimeOffRequestPeriodV1Request`

- `halfDayPeriod` (`ClockifyApi.HalfDayPeriod`, optional)
- `isHalfDay` (`boolean`, optional) — Indicates whether time off is half day.
- `period` (`ClockifyApi.PeriodV1Request`, required)
- `timeOffHalfDayPeriod` (`ClockifyApi.HalfDayPeriod`, optional)

### `PeriodV1Request`

- `days` (`number`, optional) — Provide number of days.
- `end` (`string`, optional) — Provide end date in YYYY-MM-DD format.
- `start` (`string`, optional) — Provide start date in YYYY-MM-DD format.
