# userGroups

`client.userGroups`: 6 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

Find all groups on a workspace

`ListUserGroupsRequest`:

- `workspaceId` (`string`, required)
- `project-id` (`string`, optional) — If provided, you'll get a filtered list of groups that matches the string provided in their project id.
- `name` (`string`, optional) — If provided, you'll get a filtered list of groups that matches the string provided in their name.
- `sort-column` (`ClockifyApi.UserGroupSortColumn`, optional) — Column to be used as the sorting criteria.
- `sort-order` (`ClockifyApi.UserGroupsSortOrder`, optional) — Sorting mode.
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `includeTeamManagers` (`boolean`, optional) — If provided, you'll get a list of team managers assigned to this user group.

## `create`

Add a new group

`UserGroupRequest`:

- `workspaceId` (`string`, required)
- `name` (`string`, required) — Represents a user group name.

## `update`

Update a group

`UpdateUserGroupsRequest`:

- `workspaceId` (`string`, required)
- `groupId` (`string`, required)
- `name` (`string`, required) — Represents a user group name.

## `delete`

Delete a group

`DeleteUserGroupsRequest`:

- `workspaceId` (`string`, required)
- `groupId` (`string`, required)

## `addMembers`

Add users to a group

`AddMembersUserGroupsRequest`:

- `workspaceId` (`string`, required)
- `groupId` (`string`, required)
- `userId` (`string`, required)

## `removeMember`

Remove a user from a group

`RemoveMemberUserGroupsRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `groupId` (`string`, required)
