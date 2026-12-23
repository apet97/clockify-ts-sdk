# holidays

`client.holidays`: 5 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

Get holidays on a workspace

`ListHolidaysRequest`:

- `workspaceId` (`string`, required)
- `assigned-to` (`string`, optional) — If provided, returns a filtered list of holidays assigned to the user.
- `page` (`number`, optional) — Ignored: Clockify returns the whole list in one answer.
- `page-size` (`number`, optional) — Ignored: Clockify returns the whole list in one answer.

## `create`

Create a holiday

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

Update a holiday

Clockify can clear or reset what the request leaves out. `holidayUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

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

Delete a holiday

`DeleteHolidaysRequest`:

- `workspaceId` (`string`, required)
- `holidayId` (`string`, required)

## `listInPeriod`

Get holidays in a specific period

`ListInPeriodHolidaysRequest`:

- `workspaceId` (`string`, required)
- `assigned-to` (`string`, required) — Filter list of holidays assigned to user. This value is a user ID; user-group IDs are not supported and may produce a misleading 403. Required by live Clockify for in-period holiday lookup.
- `start` (`string`, required) — Filter list of holidays starting from start date. Expected date format yyyy-MM-ddThh:mm:ssZ.
- `end` (`string`, required) — Filter list of holidays ending by end date. Expected date format yyyy-MM-ddThh:mm:ssZ.

## Types

### `AutomaticTimeEntryCreationRequest`

- `defaultEntities` (`ClockifyApi.PoliciesDefaultEntitiesRequest`, required)
- `enabled` (`boolean`, optional) — Indicates that automatic time entry creation is enabled.

### `PoliciesDefaultEntitiesRequest`

- `projectId` (`string | null`, optional) — Default project for automatically created time entries.
- `taskId` (`string | null`, optional) — Default task for automatically created time entries.

### `DatePeriodRequest`

- `endDate` (`string`, required) — yyyy-MM-dd format date.
- `startDate` (`string`, required) — yyyy-MM-dd format date.

### `UserGroupIdsSchema`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN"`, optional)
- `ids` (`string[]`, optional) — Represents ids upon which filtering is performed.
- `status` (`"ALL" | "ACTIVE" | "INACTIVE"`, optional) — Represents user status.

### `UserIdsSchema`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN"`, optional)
- `ids` (`string[]`, optional) — Represents ids upon which filtering is performed.
- `status` (`"ALL" | "ACTIVE" | "INACTIVE"`, optional) — Represents user status.

### `ContainsUserGroupFilterRequest`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN" | "CONTAINS_ONLY"`, optional) — Filter type.
- `ids` (`string[]`, optional) — Represents a list of filter identifiers.
- `status` (`"PENDING" | "ACTIVE" | "DECLINED" | "INACTIVE" | "ALL"`, optional) — Filters entities by status.

### `ContainsUsersFilterRequestForHoliday`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN" | "CONTAINS_ONLY"`, optional) — Filter type.
- `ids` (`string[]`, optional) — Represents a list of filter identifiers.
- `status` (`"ALL" | "ACTIVE" | "INACTIVE"`, optional) — Filters entities by status.
- `statuses` (`string[]`, optional)
