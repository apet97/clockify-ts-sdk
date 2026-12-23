# scheduling

`client.scheduling`: 11 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `copy`

Copy a scheduled assignment

`CopySchedulingRequest`:

- `workspaceId` (`string`, required)
- `assignmentId` (`string`, required)
- `seriesUpdateOption` (`ClockifyApi.SeriesUpdateOption | null`, required)
- `userId` (`string`, required)

## `list`

Get all assignments

`ListSchedulingRequest`:

- `workspaceId` (`string`, required)
- `name` (`string`, optional) — If provided, assignments will be filtered by name.
- `start` (`string`, required) — Represents a start date in the yyyy-MM-ddThh:mm:ssZ format.
- `end` (`string`, required) — Represents an end date in the yyyy-MM-ddThh:mm:ssZ format.
- `sort-column` (`ClockifyApi.AssignmentSortColumn`, optional) — Represents the column as the sorting criteria.
- `sort-order` (`ClockifyApi.SortOrder`, optional) — Represents the sorting mode.
- `page` (`number`, optional)
- `page-size` (`number`, optional)

## `listPerProject`

Get all scheduled assignments per project

`ListPerProjectSchedulingRequest`:

- `workspaceId` (`string`, required)
- `end` (`string`, required) — Represents an end date in the yyyy-MM-ddThh:mm:ssZ format.
- `page` (`number | null`, optional)
- `pageSize` (`number | null`, optional)
- `search` (`string | null`, optional) — Represents a term for searching projects and clients by name.
- `start` (`string`, required) — Represents a start date in the yyyy-MM-ddThh:mm:ssZ format.
- `statusFilter` (`ClockifyApi.StatusFilter | null`, optional)

## `listOnProject`

Get all scheduled assignments on project

`ListOnProjectSchedulingRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `start` (`string`, required) — Required by live Clockify; the single-project schedule-totals GET 400s without an ISO-8601 start.
- `end` (`string`, required) — Required by live Clockify; the single-project schedule-totals GET 400s without an ISO-8601 end.

## `publish`

Publish assignments

`PublishSchedulingRequest`:

- `workspaceId` (`string`, required)
- `end` (`string`, required) — Represents end date in yyyy-MM-ddThh:mm:ssZ format.
- `notifyUsers` (`boolean`, optional) — Indicates whether to notify users when assignment is published.
- `search` (`string | null`, optional) — Represents a search string.
- `start` (`string`, required) — Represents start date in yyyy-MM-ddThh:mm:ssZ format.
- `userFilter` (`ClockifyApi.ContainsUsersFilterRequestV1`, optional) — Whose drafts are published. Without a filter, and when the filters find nobody (an unknown ID or an empty group), Clockify publishes the drafts of everybody.
- `userGroupFilter` (`ClockifyApi.ContainsUserGroupFilterRequestV1 | null`, optional)
- `viewType` (`ClockifyApi.SchedulingViewType`, optional)

## `createRecurring`

Create a recurring assignment

`CreateRecurringSchedulingRequest`:

- `workspaceId` (`string`, required)
- `billable` (`boolean | null`, optional) — Indicates whether assignment is billable or not.
- `end` (`string`, required) — Represents an end date in the yyyy-MM-ddThh:mm:ssZ format.
- `hoursPerDay` (`number`, required) — Represents assignment total hours per day.
- `includeNonWorkingDays` (`boolean | null`, optional) — Indicates whether to include non-working days or not.
- `note` (`string | null`, optional) — Represents an assignment note.
- `projectId` (`string`, required)
- `recurringAssignment` (`ClockifyApi.RecurringAssignmentRequestV1 | null`, optional)
- `start` (`string`, required) — Represents a start date in the yyyy-MM-ddThh:mm:ssZ format.
- `startTime` (`string | null`, optional) — Represents a start time in the hh:mm:ss format.
- `taskId` (`string | null`, optional)
- `userId` (`string`, required)

## `updateRecurring`

Update a recurring assignment

Clockify can clear or reset what the request leaves out. `recurringAssignmentUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateRecurringSchedulingRequest`:

- `workspaceId` (`string`, required)
- `assignmentId` (`string`, required)
- `billable` (`boolean`, optional) — Indicates whether assignment is billable or not.
- `end` (`string`, required) — Represents an end date in the yyyy-MM-ddThh:mm:ssZ format.
- `hoursPerDay` (`number | null`, optional) — Represents assignment total hours per day. Clockify takes null and stores an assignment without hours.
- `includeNonWorkingDays` (`boolean`, optional) — Indicates whether to include non-working days or not.
- `note` (`string | null`, optional) — Represents an assignment note.
- `seriesUpdateOption` (`ClockifyApi.SeriesUpdateOption`, optional)
- `start` (`string`, required) — Represents start date in yyyy-MM-ddThh:mm:ssZ format.
- `startTime` (`string | null`, optional) — Represents a start time in the hh:mm:ss format.
- `taskId` (`string | null`, optional)

## `deleteRecurring`

Delete a recurring assignment

`DeleteRecurringSchedulingRequest`:

- `workspaceId` (`string`, required)
- `assignmentId` (`string`, required)
- `seriesUpdateOption` (`ClockifyApi.SeriesUpdateOption`, optional) — Represents a series option.

## `changeRecurringPeriod`

Change the recurring period

`ChangeRecurringPeriodSchedulingRequest`:

- `workspaceId` (`string`, required)
- `assignmentId` (`string`, required)
- `repeat` (`boolean`, required) — Indicates whether assignment is recurring or not.
- `weeks` (`number`, required) — Indicates number of weeks for assignment.

## `getUsersCapacityFiltered`

Get total of users' capacity on workspace

`GetUsersCapacityFilteredSchedulingRequest`:

- `workspaceId` (`string`, required)
- `end` (`string`, required) — Represents an end date in the yyyy-MM-ddThh:mm:ssZ format.
- `page` (`number | null`, optional)
- `pageSize` (`number | null`, optional)
- `search` (`string | null`, optional) — Represents the keyword for searching users by name or email.
- `start` (`string`, required) — Represents a start date in the yyyy-MM-ddThh:mm:ssZ format.
- `statusFilter` (`ClockifyApi.StatusFilter | null`, optional)
- `userFilter` (`ClockifyApi.ContainsUsersFilterRequestV1 | null`, optional)
- `userGroupFilter` (`ClockifyApi.ContainsUserGroupFilterRequestV1 | null`, optional)

## `getUserCapacity`

Get total capacity of a user

`GetUserCapacitySchedulingRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `start` (`string`, required) — Represents a start date in the yyyy-MM-ddThh:mm:ssZ format.
- `end` (`string`, required) — Represents an end date in the yyyy-MM-ddThh:mm:ssZ format.

## Types

### `ContainsUsersFilterRequestV1`

- `contains` (`ClockifyApi.ContainsFilterType`, optional)
- `ids` (`string[]`, optional) — Represents a list of filter identifiers.
- `sourceType` (`"USER_GROUP"`, optional) — Valid authorization source type.
- `status` (`ClockifyApi.MembershipStatus`, optional)
- `statuses` (`ClockifyApi.MembershipStatus[]`, optional) — Valid array of membership statuses.

### `ContainsUserGroupFilterRequestV1`

- `contains` (`ClockifyApi.ContainsFilterType`, optional)
- `ids` (`string[]`, optional) — Represents a list of filter identifiers.
- `status` (`ClockifyApi.MembershipStatus`, optional)

### `RecurringAssignmentRequestV1`

- `repeat` (`boolean`, optional) — Indicates whether assignment is recurring or not.
- `weeks` (`number`, required) — Indicates number of weeks for assignment.
