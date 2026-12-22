# timeOff

`client.timeOff`: 5 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `submit`

`SubmitTimeOffRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `note` (`string`, optional) — Provide the note you would like to use for creating the time off request.
- `timeOffPeriod` (`ClockifyApi.TimeOffRequestPeriodV1Request`, required)

## `changeTimeOffRequestStatus`

`ChangeTimeOffRequestStatusTimeOffRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `requestId` (`string`, required) — Represents a time off request identifier across the system.
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `note` (`string`, optional) — Provide the note you would like to use for changing the time off request.
- `status` (`"APPROVED" | "REJECTED"`, required) — Provide the status you would like to use for changing the time off request.

## `withdraw`

`WithdrawTimeOffRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `requestId` (`string`, required) — Represents a time off request identifier across the system.
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)

## `submitForUser`

`SubmitForUserTimeOffRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `userId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `note` (`string`, optional) — Provide the note you would like to use for creating the time off request.
- `timeOffPeriod` (`ClockifyApi.TimeOffRequestPeriodV1Request`, required)

## `list`

`ListTimeOffRequest`:

- `workspaceId` (`string`, required)
- `end` (`string`, optional) — Return time off requests created before the specified time in requester's time zone. Provide end in format YYYY-MM-DDTHH:MM:SS.ssssssZ
- `page` (`number | null`, optional)
- `pageSize` (`number | null`, optional)
- `start` (`string | null`, optional) — Return time off requests created after the specified time in requester's time zone. Provide start in format YYYY-MM-DDTHH:MM:SS.ssssssZ
- `statuses` (`ClockifyApi.RequestStatusType[] | null`, optional) — Filters time off requests by status.
- `userGroups` (`string[] | null`, optional) — Provide the user group ids of time off requests.
- `users` (`string[] | null`, optional) — Provide the user ids of time off requests. If empty, will return time off requests of all users (with a maximum of 5000 users).

## Common fields

- `timeViewMode`: Time view mode used to compute and display time entries and dates: TIME_SENSITIVE_VIEW (the server default when omitted) or AGGREGATED_TIME_VIEW. AGGREGATED_TIME_VIEW returns 400 code 501 "Action cannot be performed because Original time view is disabled on workspace." unless the workspace enables Original time view; any other value returns 400.
