# auditLogReport

`client.auditLogReport`: 1 method. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `search`

`SearchAuditLogReportRequest`:

- `workspaceId` (`string`, required) — Clockify workspace identifier.
- `actions` (`ClockifyApi.AuditLogAction[]`, required)
- `authors` (`ClockifyApi.AuditLogAuthorsFilter`, required)
- `end` (`string`, required) — Audit window end.
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `start` (`string`, required) — Audit window start.
