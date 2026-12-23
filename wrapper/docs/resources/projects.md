# projects

`client.projects`: 12 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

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
- `access` (`"PUBLIC" | "PRIVATE"`, optional) — If provided, returns projects that match the provided access.
- `expense-limit` (`number`, optional) — Represents the maximum number of expenses to fetch.
- `expense-date` (`string`, optional) — If provided, returns expenses dated before the provided yyyy-MM-dd date.
- `userGroups` (`string[]`, optional) — If provided, returns projects that contain groups matching any provided ids.
- `contains-group` (`boolean`, optional) — Controls whether the userGroups filter includes or excludes matching group ids.

## `create`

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

`GetProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `hydrated` (`boolean`, optional) — If true, results contain additional information about the project.
- `custom-field-entity-type` (`string`, optional) — Filters custom fields by custom field entity type.
- `expense-limit` (`number`, optional) — Represents the maximum number of expenses to fetch.
- `expense-date` (`string`, optional) — If provided, returns expenses dated before the provided yyyy-MM-dd date.

## `update`

`UpdateProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `archived` (`boolean`, optional) — Indicates whether project is archived or not.
- `billable` (`boolean`, optional) — Indicates whether project is billable or not.
- `clientId` (`string | null`, optional) — Represents client identifier across the system. null removes the client from the project.
- `color` (`string`, optional) — Color value in standard RGB hexadecimal format.
- `costRate` (`ClockifyApi.RateRequest | null`, optional)
- `hourlyRate` (`ClockifyApi.RateRequest | null`, optional)
- `isPublic` (`boolean`, optional) — Indicates whether project is public or not.
- `name` (`string`, optional) — Represents a project name.
- `note` (`string`, optional) — Represents project note.

## `delete`

`DeleteProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)

## `updateEstimate`

`UpdateEstimateProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `budgetEstimate` (`ClockifyApi.EstimateWithOptionsRequest`, optional)
- `estimateReset` (`ClockifyApi.EstimateResetRequest`, optional)
- `timeEstimate` (`ClockifyApi.TimeEstimateRequest`, optional)

## `setMembers`

`SetMembersProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `remove` (`boolean | null`, optional) — Setting this flag to true will remove the given users from the project.
- `userGroups` (`ClockifyApi.ProjectsUserGroupIdsSchema | null`, optional)
- `userIds` (`string[] | null`, optional) — Represents array of user ids which should be added/removed.

## `updateMemberships`

`UpdateMembershipsProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `memberships` (`ClockifyApi.UserIdWithRatesRequest[]`, required)
- `userGroups` (`ClockifyApi.ProjectsUserGroupIdsSchema`, optional)

## `updateTemplate`

`UpdateTemplateProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `isTemplate` (`boolean | null`, required) — Indicates whether project is a template or not.

## `updateUserCostRate`

`UpdateUserCostRateProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `userId` (`string`, required)
- `amount` (`number`, required) — Represents an amount as integer.
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

## `updateUserHourlyRate`

`UpdateUserHourlyRateProjectsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `userId` (`string`, required)
- `amount` (`number`, required) — Represents an amount as integer.
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

## `createFromTemplate`

`CreateFromTemplateProjectsRequest`:

- `workspaceId` (`string`, required)
- `clientId` (`string | null`, optional)
- `color` (`string | null`, optional) — Color value in standard RGB hexadecimal format.
- `isPublic` (`boolean | null`, optional) — Indicates whether the project is public or not.
- `name` (`string`, required) — Represents a project name.
- `templateProjectId` (`string`, required)
