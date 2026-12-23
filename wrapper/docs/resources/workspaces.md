# workspaces

`client.workspaces`: 10 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

## `create`

`CreateWorkspaceRequest`:

- `name` (`string`, required) — Represents a workspace name.
- `organizationId` (`string`, required) — Represents the Cake organization identifier across the system.

## `get`

`GetWorkspacesRequest`:

- `workspaceId` (`string`, required)

## `updateCostRate`

`UpdateCostRateWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `amount` (`number`, required) — Represents an amount as integer.
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

## `updateBillableRate`

`UpdateBillableRateWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `amount` (`number`, required) — Represents an amount as integer.
- `currency` (`string`, optional) — Represents a currency.
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

## `addLimitedUsersWithInfo`

`AddLimitedUsersWithInfoWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `users` (`ClockifyApi.LimitedUserRequest[]`, required)

## `addUser`

`AddUserWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `send-email` (`"true" | "false"`, required) — Indicates whether to send an email when user is added to the workspace.
- `email` (`string`, required) — Represents an email address of the user.

## `updateUserStatus`

`UpdateUserStatusWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `status` (`"ACTIVE" | "INACTIVE"`, required) — Represents membership status.

## `updateUserCostRate`

`UpdateUserCostRateWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `amount` (`number`, required) — Represents an amount as integer.
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

## `updateUserHourlyRate`

`UpdateUserHourlyRateWorkspacesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `amount` (`number`, required) — Represents an hourly rate amount as integer.
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.
