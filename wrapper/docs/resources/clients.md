# clients

`client.clients`: 5 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

List clients

`ListClientsRequest`:

- `workspaceId` (`string`, required)
- `name` (`string`, optional) — Filters client results that matches with the string provided in their client name.
- `archived` (`boolean`, optional) — Filter whether to include archived clients or not.
- `address` (`string`, optional)
- `note` (`string`, optional)
- `sort-column` (`"NAME" | "EMAIL" | "NOTE"`, optional) — Column name that will be used as criteria for sorting results.
- `sort-order` (`"ASCENDING" | "DESCENDING"`, optional) — Sorting mode
- `page` (`number`, optional) — 1-based page number (integer, default 1).
- `page-size` (`number`, optional) — Hyphenated `page-size` is the documented spelling for v1 listing endpoints. Note: shared-reports uses `pageSize` (camelCase); the hyphenated form is silently ignored there.

## `create`

Create client

`ClientCreate`:

- `workspaceId` (`string`, required)
- `address` (`string | null`, optional)
- `email` (`string | null`, optional)
- `name` (`string`, required)
- `note` (`string | null`, optional)

## `get`

Get client

`GetClientsRequest`:

- `workspaceId` (`string`, required)
- `clientId` (`string`, required)

## `update`

Update client

`archive-projects` and `mark-tasks-as-done` take effect when the body archives the client.

Clockify can clear or reset what the request leaves out. `clientUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateClientsRequest`:

- `workspaceId` (`string`, required)
- `clientId` (`string`, required)
- `archive-projects` (`boolean`, optional) — If true, also archives all projects belonging to this client when the client is archived.
- `mark-tasks-as-done` (`boolean`, optional) — If true, also marks all tasks under the client's projects as DONE when archiving projects.
- `address` (`string | null`, optional) — Left out, it is cleared.
- `archived` (`boolean`, optional) — Left out, it becomes false: an archived client is active again.
- `ccEmails` (`string[] | null`, optional) — Additional invoice recipients. Honoured on PUT only; a create ignores it. At most three addresses — a fourth returns 400 `{"message":"Number of additional emails must be less than 3","code":501}`, whose wording is off by one. Omitting the field on an update clears the stored list.
- `currencyId` (`string | null`, optional) — Id of one of the workspace's currencies. Honoured on PUT only; a create ignores it and falls back to the workspace default. Sticky when omitted from an update.
- `email` (`string | null`, optional) — Left out, it is cleared.
- `name` (`string`, required)
- `note` (`string | null`, optional) — Left out, it is cleared.

## `delete`

Delete client

`DeleteClientsRequest`:

- `workspaceId` (`string`, required)
- `clientId` (`string`, required)
