# projects

`client.projects`: 12 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

Get all projects on a workspace

`ListProjectsRequest`:

- `workspaceId` (`string`, required)
- `name` (`string`, optional) — If provided, returns projects whose name contains the provided string.
- `strict-name-search` (`boolean`, optional) — When true, search by name returns only projects whose name exactly matches the name parameter.
- `archived` (`boolean`, optional) — If true, returns only archived projects. If omitted, returns both archived and non-archived projects.
- `billable` (`boolean`, optional) — If true, returns only billable projects. If omitted, returns both billable and non-billable projects.
- `clients` (`string[]`, optional) — If provided, returns projects that contain clients matching any provided ids.
- `contains-client` (`boolean`, optional) — Controls whether the clients filter includes or excludes matching client ids.
- `client-status` (`"ACTIVE" | "ARCHIVED" | "ALL"`, optional) — Filters projects based on client status.
- `users` (`string[]`, optional) — If provided, returns projects that contain users matching any provided ids.
- `contains-user` (`boolean`, optional) — Controls whether the users filter includes or excludes matching user ids.
- `user-status` (`"PENDING" | "ACTIVE" | "DECLINED" | "INACTIVE" | "ALL"`, optional) — Filters projects based on user status.
- `is-template` (`boolean`, optional) — Filters projects based on whether they are used as a template or not.
- `sort-column` (`"ID" | "NAME" | "CLIENT_NAME" | "DURATION" | "BUDGET" | "PROGRESS"`, optional) — Sorts the results by the given column/field.
- `sort-order` (`"ASCENDING" | "DESCENDING"`, optional) — Sorting mode.
- `hydrated` (`boolean`, optional) — If true, results contain additional information about the project.
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `access` (`"PUBLIC" | "PRIVATE"`, optional) — Clockify ignores it (measured). Filter the rows by `public`.
- `expense-limit` (`number`, optional) — Represents the maximum number of expenses to fetch.
- `expense-date` (`string`, optional) — If provided, returns expenses dated before the provided yyyy-MM-dd date.
- `userGroups` (`string[]`, optional) — If provided, returns projects that contain groups matching any provided ids.
- `contains-group` (`boolean`, optional) — Controls whether the userGroups filter includes or excludes matching group ids.

## `create`

Add a new project

`CreateProjectRequest`:

- `workspaceId` (`string`, required)
- `billable` (`boolean | null`, optional) — Indicates whether project is billable or not.
- `clientId` (`string | null`, optional)
- `color` (`string | null`, optional) — Color value in standard RGB hexadecimal format.
- `costRate` (`ClockifyApi.RateRequest | null`, optional)
- `estimate` (`ClockifyApi.EstimateRequest | null`, optional)
- `hourlyRate` (`ClockifyApi.RateRequest | null`, optional)
- `isPublic` (`boolean | null`, optional) — Indicates whether project is public or not.
- `memberships` (`ClockifyApi.MembershipRequest[] | null`, optional) — Represents a list of membership request objects.
- `name` (`string`, required) — Represents a project name.
- `note` (`string | null`, optional) — Represents project note.
- `tasks` (`ClockifyApi.TaskRequest[] | null`, optional) — Represents a list of task request objects.

## `get`

Find a project by ID

`GetProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `hydrated` (`boolean`, optional) — If true, results contain additional information about the project.
- `custom-field-entity-type` (`string`, optional) — Filters custom fields by custom field entity type.
- `expense-limit` (`number`, optional) — Represents the maximum number of expenses to fetch.
- `expense-date` (`string`, optional) — If provided, returns expenses dated before the provided yyyy-MM-dd date.

## `update`

Update a project on a workspace

Clockify can clear or reset what the request leaves out. `projectUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `archived` (`boolean`, optional) — Indicates whether project is archived or not.
- `billable` (`boolean`, optional) — Indicates whether project is billable or not. Left out, it becomes false.
- `clientId` (`string | null`, optional) — Represents client identifier across the system. null removes the client from the project.
- `color` (`string`, optional) — Color value in standard RGB hexadecimal format.
- `costRate` (`ClockifyApi.RateRequest | null`, optional)
- `hourlyRate` (`ClockifyApi.RateRequest | null`, optional)
- `isPublic` (`boolean`, optional) — Indicates whether project is public or not. Left out, it becomes false.
- `name` (`string`, optional) — Represents a project name.
- `note` (`string`, optional) — Represents project note.

## `delete`

Delete a project from a workspace

`DeleteProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)

## `updateEstimate`

Update project estimate

Clockify can clear or reset what the request leaves out. `projectEstimateBody` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateEstimateProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `budgetEstimate` (`ClockifyApi.EstimateWithOptionsRequest`, optional)
- `estimateReset` (`ClockifyApi.EstimateResetRequest`, optional)
- `timeEstimate` (`ClockifyApi.TimeEstimateRequest`, optional)

## `setMembers`

Assign/remove users to/from the project

`SetMembersProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `remove` (`boolean | null`, optional) — Setting this flag to true will remove the given users from the project.
- `userGroups` (`ClockifyApi.ProjectsUserGroupIdsSchema | null`, optional)
- `userIds` (`string[] | null`, optional) — Represents array of user ids which should be added/removed.

## `updateMemberships`

Update project memberships

Replaces the member list: a member left out loses the project.

Clockify can clear or reset what the request leaves out. `projectMembershipsBody` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateMembershipsProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `memberships` (`ClockifyApi.UserIdWithRatesRequest[]`, required)
- `userGroups` (`ClockifyApi.ProjectsUserGroupIdsSchema`, optional)

## `updateTemplate`

Update a project template

`UpdateTemplateProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `isTemplate` (`boolean | null`, required) — Indicates whether project is a template or not.

## `updateUserCostRate`

Update project user's cost rate

`UpdateUserCostRateProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `userId` (`string`, required)
- `amount` (`number`, required) — Minor units (5000 = 50.00).
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

## `updateUserHourlyRate`

Update a project user's billable rate

`UpdateUserHourlyRateProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `userId` (`string`, required)
- `amount` (`number`, required) — Minor units (5000 = 50.00).
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

## `createFromTemplate`

Create project from a template

`CreateFromTemplateProjectsRequest`:

- `workspaceId` (`string`, required)
- `clientId` (`string | null`, optional)
- `color` (`string | null`, optional) — Color value in standard RGB hexadecimal format.
- `isPublic` (`boolean | null`, optional) — Indicates whether the project is public or not.
- `name` (`string`, required) — Represents a project name.
- `templateProjectId` (`string`, required)

## Types

### `RateRequest`

- `amount` (`number`, required) — Minor units (5000 = 50.00).
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

### `EstimateRequest`

- `estimate` (`string`, optional) — Represents a time duration in ISO-8601 format.
- `type` (`"AUTO" | "MANUAL"`, optional) — Represents an estimate type enum.

### `MembershipRequest`

- `hourlyRate` (`ClockifyApi.RateRequest`, optional)
- `membershipStatus` (`"PENDING" | "ACTIVE" | "DECLINED" | "INACTIVE" | "ALL"`, optional)
- `membershipType` (`"WORKSPACE" | "PROJECT" | "USERGROUP"`, optional)
- `userId` (`string`, optional)

### `TaskRequest`

- `assigneeId` (`string`, optional)
- `assigneeIds` (`string[]`, optional) — Represents list of assignee ids for the task.
- `billable` (`boolean`, optional) — Flag to set whether task is billable or not.
- `budgetEstimate` (`number`, optional)
- `costRate` (`ClockifyApi.RateRequest`, optional)
- `estimate` (`string`, optional) — Represents a task duration estimate.
- `hourlyRate` (`ClockifyApi.RateRequest`, optional)
- `id` (`string`, optional)
- `name` (`string`, required) — Represents task name.
- `projectId` (`string`, optional)
- `status` (`"ACTIVE" | "DONE" | "ALL"`, optional) — Represents task status.
- `userGroupIds` (`string[]`, optional) — Represents list of user group ids for the task.

### `EstimateWithOptionsRequest`

- `active` (`boolean`, optional) — Flag whether to set estimate as active or not.
- `estimate` (`number`, optional) — Represents an estimate as long.
- `includeExpenses` (`boolean`, optional) — Flag whether to include billable expenses.
- `resetOption` (`"WEEKLY" | "MONTHLY" | "YEARLY" | null`, optional) — Represents a reset option enum.
- `type` (`"AUTO" | "MANUAL"`, optional) — Represents an estimate type enum.

### `EstimateResetRequest`

- `active` (`boolean`, optional)
- `dayOfMonth` (`number`, optional) — Represents a day of the month.
- `dayOfWeek` (`"MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY" | "SATURDAY" | "SUNDAY"`, optional) — Represents a day of the week.
- `hour` (`number`, optional) — Represents an hour of the day in 24-hour time format.
- `interval` (`"WEEKLY" | "MONTHLY" | "YEARLY"`, optional) — Represents a reset option enum.
- `isActive` (`boolean`, optional)
- `month` (`"JANUARY" | "FEBRUARY" | "MARCH" | "APRIL" | "MAY" | "JUNE" | "JULY" | "AUGUST" | "SEPTEMBER" | "OCTOBER" | "NOVEMBER" | "DECEMBER"`, optional) — Represents a month enum.

### `TimeEstimateRequest`

- `active` (`boolean`, optional) — Flag whether to include only active or inactive estimates.
- `estimate` (`string`, optional) — Represents a time duration in ISO-8601 format.
- `includeNonBillable` (`boolean`, optional) — Flag whether to include non-billable expenses.
- `resetOption` (`"WEEKLY" | "MONTHLY" | "YEARLY" | null`, optional)
- `type` (`"AUTO" | "MANUAL"`, optional)

### `ProjectsUserGroupIdsSchema`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN"`, optional)
- `ids` (`string[]`, optional) — Represents ids upon which filtering is performed.
- `status` (`"ALL" | "ACTIVE" | "INACTIVE"`, optional) — Represents user status.

### `UserIdWithRatesRequest`

- `costRate` (`ClockifyApi.RateRequest | null`, optional)
- `hourlyRate` (`ClockifyApi.RateRequest | null`, optional)
- `userId` (`string`, required)
