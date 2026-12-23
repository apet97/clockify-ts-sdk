# schedulingDeprecated

`client.schedulingDeprecated`: 1 method. [Full types](https://apet97.github.io/clockify-ts-sdk/).

## `getProjectTotals`

Get all scheduled assignments per project

`GetProjectTotalsSchedulingDeprecatedRequest`:

- `workspaceId` (`string`, required)
- `search` (`string`, optional) — Represents a term for searching projects and clients by name.
- `start` (`string`, required) — Represents a start date in the yyyy-MM-ddThh:mm:ssZ format.
- `end` (`string`, required) — Represents an end date in the yyyy-MM-ddThh:mm:ssZ format.
- `page` (`number`, optional)
- `page-size` (`number`, optional)
