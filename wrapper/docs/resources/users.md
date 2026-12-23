# users

`client.users`: 7 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `getCurrentUser`

Get currently logged-in user's info

## `list`

Find all users on a workspace

`ListUsersRequest`:

- `workspaceId` (`string`, required)
- `email` (`string`, optional) — Filters users by email substring.
- `project-id` (`string`, optional) — If provided, returns users that have access to the project.
- `status` (`"PENDING" | "ACTIVE" | "DECLINED" | "INACTIVE" | "ALL"`, optional) — Filters users with the corresponding status.
- `account-statuses` (`string`, optional) — Filters users with the corresponding account status filter.
- `name` (`string`, optional) — Filters users by name substring.
- `sort-column` (`"ID" | "EMAIL" | "NAME" | "NAME_LOWERCASE" | "ACCESS" | "HOURLYRATE" | "COSTRATE"`, optional) — Sorting column criteria. Default value: EMAIL
- `sort-order` (`"ASCENDING" | "DESCENDING"`, optional) — Sorting mode. Default value: ASCENDING
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `memberships` (`"ALL" | "NONE" | "WORKSPACE" | "PROJECT" | "USERGROUP"`, optional) — If provided, returns users along with workspaces, groups, or projects they have access to. Default value is NONE.
- `include-roles` (`boolean`, required) — If true, each user's detailed manager roles are included.

## `updateUserCustomFieldValue`

Update a user's custom field

`UpdateUserCustomFieldValueUsersRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `customFieldId` (`string`, required)
- `value` (`unknown | null`, required) — Represents custom field value.

## `findUserTeamManagers`

Find user's team manager

`FindUserTeamManagersUsersRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `sort-column` (`"ID" | "EMAIL" | "NAME" | "NAME_LOWERCASE" | "ACCESS" | "HOURLYRATE" | "COSTRATE"`, optional) — Sorting column criteria.
- `sort-order` (`"ASCENDING" | "DESCENDING"`, optional) — Sorting mode.
- `page` (`number`, optional)
- `page-size` (`number`, optional)

## `giveRole`

Give manager role to a user

`GiveRoleUsersRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `entityId` (`string`, required)
- `role` (`"WORKSPACE_ADMIN" | "TEAM_MANAGER" | "PROJECT_MANAGER"`, required) — Represents a valid role.
- `sourceType` (`"USER_GROUP"`, optional) — Optional field used to indicate that the target of the operation is a user group.

## `removeRole`

Remove user's manager role

`RemoveRoleUsersRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `entityId` (`string`, required)
- `role` (`"WORKSPACE_ADMIN" | "TEAM_MANAGER" | "PROJECT_MANAGER"`, required) — Represents a valid role.
- `sourceType` (`"USER_GROUP"`, optional) — Optional field used to indicate that the target of the operation is a user group.

## `filterWorkspaceUsers`

Filter workspace users

`FilterWorkspaceUsersUsersRequest`:

- `workspaceId` (`string`, required)
- `accountStatuses` (`ClockifyApi.AccountStatus[]`, optional) — Filters users with the corresponding account status filter.
- `email` (`string`, optional) — Filters users by email substring.
- `includeRoles` (`boolean`, optional) — If true, each user's detailed manager roles are included.
- `memberships` (`"ALL" | "NONE" | "WORKSPACE" | "PROJECT" | "USERGROUP"`, optional) — Returns users along with workspaces, groups, or projects they have access to.
- `name` (`string`, optional) — Filters users by name substring.
- `page` (`number`, optional)
- `pageSize` (`number`, optional)
- `projectId` (`string`, optional) — If provided, returns users that have access to the project.
- `roles` (`("WORKSPACE_ADMIN" | "OWNER" | "TEAM_MANAGER" | "PROJECT_MANAGER")[]`, optional) — Filters users that have any of the specified roles.
- `sortColumn` (`"ID" | "EMAIL" | "NAME" | "NAME_LOWERCASE" | "ACCESS" | "HOURLYRATE" | "COSTRATE"`, optional) — Sorting criteria.
- `sortOrder` (`"ASCENDING" | "DESCENDING"`, optional) — Sorting mode.
- `status` (`"PENDING" | "ACTIVE" | "DECLINED" | "INACTIVE" | "ALL"`, optional) — Filters users with the corresponding status.
- `userGroups` (`string[]`, optional) — Filters users that belong to the specified user group IDs.
