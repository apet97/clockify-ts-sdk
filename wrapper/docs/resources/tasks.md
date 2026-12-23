# tasks

`client.tasks`: 7 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

Find tasks on a project

`ListTasksRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `name` (`string`, optional) — If provided, you'll get a filtered list of tasks that matches the provided string in their name.
- `strict-name-search` (`boolean`, optional) — Flag to toggle strict search mode. When true, search by name returns only exact matches.
- `is-active` (`boolean`, optional) — Filters search results whether task is active or not.
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `sort-column` (`"ID" | "NAME"`, optional) — Represents the column as criteria for sorting tasks.
- `sort-order` (`"ASCENDING" | "DESCENDING"`, optional) — Sorting mode.

## `create`

Add a new task on a project

`TaskCreateRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `contains-assignee` (`boolean`, optional) — Flag to set whether task will have assignee or none.
- `assigneeId` (`string | null`, optional) — Deprecated task assignee identifier.
- `assigneeIds` (`string[] | null`, optional) — Represents list of assignee ids for the task.
- `billable` (`boolean | null`, optional) — Indicates whether a task is billable or not.
- `budgetEstimate` (`number | null`, optional) — Represents a task budget estimate as long.
- `estimate` (`string | null`, optional) — Represents a task duration estimate in ISO-8601 format.
- `id` (`string | null`, optional)
- `name` (`string`, required) — Represents task name.
- `status` (`ClockifyApi.TaskStatus | null`, optional)
- `userGroupIds` (`string[] | null`, optional) — Represents list of user group ids for the task.

## `get`

Get a task by id

`GetTasksRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `taskId` (`string`, required)

## `update`

Update a task on a project

Send the `assigneeIds` of the task: without them, Clockify removes the assignees.

Clockify can clear or reset what the request leaves out. `taskUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateTasksRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `taskId` (`string`, required)
- `contains-assignee` (`boolean`, optional) — Flag to set whether task will have assignee or none.
- `membership-status` (`"PENDING" | "ACTIVE" | "DECLINED" | "INACTIVE" | "ALL"`, optional) — Represents a membership status.
- `assigneeId` (`string | null`, optional) — Deprecated task assignee identifier.
- `assigneeIds` (`string[]`, optional) — Represents list of assignee ids for the task. Left out, the task loses its assignees.
- `billable` (`boolean`, optional) — Indicates whether a task is billable or not.
- `budgetEstimate` (`number`, optional) — Represents a task budget estimate as integer.
- `estimate` (`string`, optional) — Represents a task duration estimate.
- `name` (`string`, required) — Represents task name.
- `status` (`ClockifyApi.TaskStatus`, optional)
- `userGroupIds` (`string[]`, optional) — Represents list of user group ids for the task.

## `delete`

Delete a task from a project

`DeleteTasksRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `taskId` (`string`, required)

## `updateCostRate`

Update a task's cost rate

`UpdateCostRateTasksRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `taskId` (`string`, required)
- `amount` (`number`, required) — Minor units (5000 = 50.00).
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.

## `updateBillableRate`

Update a task's billable rate

`UpdateBillableRateTasksRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `taskId` (`string`, required)
- `amount` (`number`, required) — Minor units (5000 = 50.00).
- `includeApproved` (`boolean`, optional) — Represents if approved time entries' rates should be updated.
- `since` (`string`, optional) — Represents a date and time in yyyy-MM-ddThh:mm:ssZ format.
