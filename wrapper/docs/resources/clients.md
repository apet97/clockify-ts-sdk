# clients

5 methods on `client.clients`.

> Compact reference auto-generated from the synced SDK. For full type expansions, see the [TypeDoc reference](../../../docs/api/).

## Methods

### `list`

**Request fields** (`ListClientsRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `name` (`string`, optional) — Filters client results that matches with the string provided in their client name.
- `archived` (`boolean`, optional) — Filter whether to include archived clients or not.
- `address` (`string`, optional)
- `note` (`string`, optional)
- `sort-column` (`"NAME" \| "EMAIL" \| "NOTE"`, optional) — Column name that will be used as criteria for sorting results.
- `sort-order` (`"ASCENDING" \| "DESCENDING"`, optional) — Sorting mode
- `page` (`number`, optional) — 1-based page number for shared report pagination (integer, default 1).
- `page-size` (`number`, optional)

### `create`

**Request fields** (`ClientCreate`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `address` (`string`, optional)
- `email` (`string`, optional)
- `name` (`string`, required)
- `note` (`string`, optional)
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `body` (`ClientCreateBody`, required)
- `address` (`string`, optional)
- `email` (`string`, optional)
- `name` (`string`, required)
- `note` (`string`, optional)

### `get`

**Request fields** (`GetClientsRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `clientId` (`string`, required)

### `update`

**Request fields** (`UpdateClientsRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `clientId` (`string`, required)
- `archive-projects` (`boolean`, optional) — If true, also archives all projects belonging to this client when the client is archived.
- `mark-tasks-as-done` (`boolean`, optional) — If true, also marks all tasks under the client's projects as DONE when archiving projects.
- `address` (`string`, optional)
- `email` (`string`, optional)
- `name` (`string`, required)
- `note` (`string`, optional)
- `archived` (`boolean`, optional) — Indicates if client will be archived or not.
- `ccEmails` (`string[]`, optional) — Additional invoice recipients. Honoured on PUT only; a create ignores it. At most three addresses — a fourth returns 400 `{"message":"Number of additional emails must be less than 3","code":501}`, whose wording is off by one. Omitting the field on an update clears the stored list.
- `currencyId` (`string`, optional) — Id of one of the workspace's currencies. Honoured on PUT only; a create ignores it and falls back to the workspace default. Sticky when omitted from an update.
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `clientId` (`string`, required)
- `archive-projects` (`boolean`, optional) — If true, also archives all projects belonging to this client when the client is archived.
- `mark-tasks-as-done` (`boolean`, optional) — If true, also marks all tasks under the client's projects as DONE when archiving projects.
- `body` (`UpdateClientsRequestBody`, required)
- `address` (`string`, optional)
- `email` (`string`, optional)
- `name` (`string`, required)
- `note` (`string`, optional)
- `archived` (`boolean`, optional) — Indicates if client will be archived or not.
- `ccEmails` (`string[]`, optional) — Additional invoice recipients. Honoured on PUT only; a create ignores it. At most three addresses — a fourth returns 400 `{"message":"Number of additional emails must be less than 3","code":501}`, whose wording is off by one. Omitting the field on an update clears the stored list.
- `currencyId` (`string`, optional) — Id of one of the workspace's currencies. Honoured on PUT only; a create ignores it and falls back to the workspace default. Sticky when omitted from an update.

### `delete`

**Request fields** (`DeleteClientsRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `clientId` (`string`, required)

