# workspaces

`client.workspaces`: 10 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

Get all my workspaces

## `create`

Add a workspace

`CreateWorkspaceRequest`:

- `name` (`string`, required) — Represents a workspace name.
- `organizationId` (`string`, required) — Represents the Cake organization identifier across the system.

## `get`

Get workspace info

`GetWorkspacesRequest`:

- `workspaceId` (`string`, required)

## `updateCostRate`

Update workspace cost rate

`UpdateCostRateWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `amount` (`number`, required) — Minor units (5000 = 50.00).
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

## `updateBillableRate`

Update workspace billable rate

`UpdateBillableRateWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `amount` (`number`, required) — Minor units (5000 = 50.00).
- `currency` (`string`, optional) — Represents a currency.
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

## `addLimitedUsersWithInfo`

`AddLimitedUsersWithInfoWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `users` (`ClockifyApi.LimitedUserRequest[]`, required)

## `addUser`

Add user to a workspace

`AddUserWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `send-email` (`"true" | "false"`, required) — Indicates whether to send an email when user is added to the workspace.
- `email` (`string`, required) — Represents an email address of the user.

## `updateUserStatus`

Update a user's status

`UpdateUserStatusWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `status` (`"ACTIVE" | "INACTIVE"`, required) — Represents membership status.

## `updateUserCostRate`

Update a user's cost rate

`UpdateUserCostRateWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `amount` (`number`, required) — Minor units (5000 = 50.00).
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

## `updateUserHourlyRate`

Update a user's hourly rate

`UpdateUserHourlyRateWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `amount` (`number`, required) — Minor units (5000 = 50.00).
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

## Types

### `LimitedUserRequest`

- `costRate` (`number`, optional)
- `hourlyRate` (`number`, optional)
- `name` (`string`, required)
- `userCustomFields` (`ClockifyApi.UpsertUserCustomFieldRequest[]`, optional)
- `userGroups` (`string[]`, optional)
- `weekStart` (`"MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY" | "SATURDAY" | "SUNDAY"`, optional)
- `workCapacity` (`string`, optional)
- `workingDays` (`("MONDAY" | "TUESDAY" | "WEDNESDAY" | "THURSDAY" | "FRIDAY" | "SATURDAY" | "SUNDAY")[]`, optional)

### `UpsertUserCustomFieldRequest`

- `customFieldId` (`string`, required)
- `value` (`unknown | null`, optional) — Represents custom field value.
