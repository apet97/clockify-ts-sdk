# holidays

`client.holidays`: 5 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

`ListHolidaysRequest`:

- `workspaceId` (`string`, required)
- `assigned-to` (`string`, optional) — If provided, returns a filtered list of holidays assigned to the user.
- `page` (`number`, optional) — 1-based page index. Default 1.
- `page-size` (`number`, optional) — Page size (number of items per page). Default 50; maximum 200.

## `create`

`CreateHolidayRequest`:

- `workspaceId` (`string`, required)
- `automaticTimeEntryCreation` (`ClockifyApi.AutomaticTimeEntryCreationRequest | null`, optional)
- `color` (`string | null`, optional) — Color value in standard RGB hexadecimal format.
- `datePeriod` (`ClockifyApi.DatePeriodRequest`, required)
- `everyoneIncludingNew` (`boolean | null`, optional) — Indicates whether the holiday is shown to new users.
- `name` (`string`, required) — Provide the name of the holiday.
- `occursAnnually` (`boolean | null`, optional) — Indicates whether the holiday occurs annually.
- `userGroups` (`ClockifyApi.UserGroupIdsSchema | null`, optional)
- `users` (`ClockifyApi.UserIdsSchema`, optional)

## `update`

`UpdateHolidaysRequest`:

- `workspaceId` (`string`, required)
- `holidayId` (`string`, required)
- `automaticTimeEntryCreation` (`ClockifyApi.AutomaticTimeEntryCreationRequest | null`, optional)
- `color` (`string`, optional) — Color value in standard RGB hexadecimal format.
- `datePeriod` (`ClockifyApi.DatePeriodRequest`, required)
- `everyoneIncludingNew` (`boolean`, optional) — Indicates whether the holiday is shown to new users.
- `name` (`string`, required) — Provide the name you would like to use for updating the holiday.
- `occursAnnually` (`boolean`, optional) — Indicates whether the holiday occurs annually.
- `userGroups` (`ClockifyApi.ContainsUserGroupFilterRequest`, optional)
- `users` (`ClockifyApi.ContainsUsersFilterRequestForHoliday`, optional)

## `delete`

`DeleteHolidaysRequest`:

- `workspaceId` (`string`, required)
- `holidayId` (`string`, required)

## `listInPeriod`

`ListInPeriodHolidaysRequest`:

- `workspaceId` (`string`, required)
- `assigned-to` (`string`, required) — Filter list of holidays assigned to user. This value is a user ID; user-group IDs are not supported and may produce a misleading 403. Required by live Clockify for in-period holiday lookup.
- `start` (`string`, required) — Filter list of holidays starting from start date. Expected date format yyyy-MM-ddThh:mm:ssZ.
- `end` (`string`, required) — Filter list of holidays ending by end date. Expected date format yyyy-MM-ddThh:mm:ssZ.
