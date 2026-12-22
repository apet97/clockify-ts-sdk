# templateDeprecated

`client.templateDeprecated`: 5 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `getTemplates`

`GetTemplatesTemplateDeprecatedRequest`:

- `workspaceId` (`string`, required)
- `name` (`string`, optional) — If provided, you'll get a filtered list of templates that contain the provided string in their name.
- `cleansed` (`boolean`, optional) — If set to true will filter out inactive template projects and tasks.
- `hydrated` (`boolean`, optional) — If set to true will return hydrated template projects and tasks.
- `page` (`number`, optional) — 1-based page number for template pagination (integer, default 1).
- `page-size` (`number`, optional) — Number of templates per page (integer, default 50).

## `createMany`

`CreateManyTemplateDeprecatedRequest`:

- `workspaceId` (`string`, required)
- `body` (`ClockifyApi.TemplateRequest[]`, required)

## `getTemplate`

`GetTemplateTemplateDeprecatedRequest`:

- `workspaceId` (`string`, required)
- `templateId` (`string`, required)
- `cleansed` (`boolean`, optional) — If set to true will filter out inactive template projects and tasks.
- `hydrated` (`boolean`, optional) — If set to true will return hydrated template projects and tasks.

## `update`

`UpdateTemplateDeprecatedRequest`:

- `workspaceId` (`string`, required)
- `templateId` (`string`, required)
- `name` (`string`, required) — Represents a template name.

## `delete1`

`Delete1TemplateDeprecatedRequest`:

- `workspaceId` (`string`, required)
- `templateId` (`string`, required)
