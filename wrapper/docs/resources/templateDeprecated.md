# templateDeprecated

4 methods on `client.templateDeprecated`.

> Compact reference auto-generated from the synced SDK. For full type expansions, see the [TypeDoc reference](../../../docs/api/).

## Methods

### `getTemplates`

**Request fields** (`GetTemplatesTemplateDeprecatedRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `name` (`string`, optional) — If provided, you'll get a filtered list of templates that contain the provided string in their name.
- `cleansed` (`boolean`, optional) — If set to true will filter out inactive template projects and tasks.
- `hydrated` (`boolean`, optional) — If set to true will return hydrated template projects and tasks.
- `page` (`number`, optional) — 1-based page number for template pagination (integer, default 1).
- `page-size` (`number`, optional) — Number of templates per page (integer, default 50).

### `createMany`

**Request fields** (`CreateManyTemplateDeprecatedRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `body` (`ClockifyApi.TemplateRequest[]`, required)

### `getTemplate`

**Request fields** (`GetTemplateTemplateDeprecatedRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `templateId` (`string`, required) — Represents a template identifier across the system.
- `cleansed` (`boolean`, optional) — If set to true will filter out inactive template projects and tasks.
- `hydrated` (`boolean`, optional) — If set to true will return hydrated template projects and tasks.

### `update`

**Request fields** (`UpdateTemplateDeprecatedRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `templateId` (`string`, required) — Represents a template identifier across the system.
- `name` (`string`, required) — Represents a template name.
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `templateId` (`string`, required) — Represents a template identifier across the system.
- `body` (`UpdateTemplateDeprecatedRequestBody`, required)
- `name` (`string`, required) — Represents a template name.

