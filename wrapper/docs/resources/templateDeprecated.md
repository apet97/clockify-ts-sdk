# templateDeprecated

`client.templateDeprecated`: 5 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `getTemplates`

Get all templates on a workspace

`GetTemplatesTemplateDeprecatedRequest`:

- `workspaceId` (`string`, required)
- `name` (`string`, optional) — If provided, you'll get a filtered list of templates that contain the provided string in their name.
- `cleansed` (`boolean`, optional) — If set to true will filter out inactive template projects and tasks.
- `hydrated` (`boolean`, optional) — If set to true will return hydrated template projects and tasks.
- `page` (`number`, optional) — 1-based page number for template pagination (integer, default 1).
- `page-size` (`number`, optional) — Number of templates per page (integer, default 50).

## `createMany`

Create templates on a workspace

`CreateManyTemplateDeprecatedRequest`:

- `workspaceId` (`string`, required)
- `body` (`ClockifyApi.TemplateRequest[]`, required)

## `getTemplate`

Get template by ID on a workspace

`GetTemplateTemplateDeprecatedRequest`:

- `workspaceId` (`string`, required)
- `templateId` (`string`, required)
- `cleansed` (`boolean`, optional) — If set to true will filter out inactive template projects and tasks.
- `hydrated` (`boolean`, optional) — If set to true will return hydrated template projects and tasks.

## `update`

Update a template

`UpdateTemplateDeprecatedRequest`:

- `workspaceId` (`string`, required)
- `templateId` (`string`, required)
- `name` (`string`, required) — Represents a template name.

## `delete1`

Delete a template

`Delete1TemplateDeprecatedRequest`:

- `workspaceId` (`string`, required)
- `templateId` (`string`, required)

## Types

### `TemplateRequest`

- `name` (`string`, required) — Represents a template name.
- `projectsAndTasks` (`ClockifyApi.ProjectTaskTupleRequest[]`, required) — Represents a list of template's projects and tasks.
- `timeEntryIds` (`string[]`, optional) — Represents a set of template time entry ids.
- `timeViewMode` (`string`, optional)
- `weekStart` (`string`, optional) — Represents a date of the starting day of the week in the yyyy-MM-dd format.

### `ProjectTaskTupleRequest`

- `projectId` (`string`, required)
- `taskId` (`string`, optional)
- `type` (`string`, optional)
