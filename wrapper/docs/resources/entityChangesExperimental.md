# entityChangesExperimental

`client.entityChangesExperimental`: 3 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

## `listCreated`

Created entities (Experimental)

`ListCreatedEntityChangesExperimentalRequest`:

- `workspaceId` (`string`, required)
- `type` (`ClockifyApi.ChangeTrackerDocumentType[]`, required) — see [Common fields](#common-fields)
- `start` (`string`, optional) — see [Common fields](#common-fields)
- `end` (`string`, optional) — see [Common fields](#common-fields)
- `page` (`number`, optional) — 1-based page index. Default 1.
- `limit` (`number`, optional) — Maximum number of entity change records per page (default 50, max 5000).

## `listDeleted`

Deleted entities (Experimental)

`ListDeletedEntityChangesExperimentalRequest`:

- `workspaceId` (`string`, required) — Represents workspace identifier across the system (Experimental)
- `type` (`ClockifyApi.ChangeTrackerDocumentType[]`, required) — Entity-change document type. Accepted values: APPROVAL_REQUESTS, BALANCE, CLIENTS, CUSTOM_FIELDS, HOLIDAYS, INVOICES, PROJECTS, PTO_POLICY, SCHEDULED_ASSIGNMENT, TAGS, TASKS, TIME_ENTRY, TIME_ENTRY_CUSTOM_FIELD_VALUE, TIME_ENTRY_RATE, TIME_OFF_REQUEST, USER, USER_GROUPS. TIME_ENTRY gives no deleted time entry (measured until 40 hours after the deletion): use the webhook TIME_ENTRY_DELETED, or compare full lists as `createSync` does.
- `start` (`string`, optional) — see [Common fields](#common-fields)
- `end` (`string`, optional) — see [Common fields](#common-fields)
- `page` (`number`, optional) — 1-based page index. Default 1.
- `limit` (`number`, optional) — Maximum number of entity change records per page (default 50, max 5000).

## `listUpdated`

Updated entities (Experimental)

`ListUpdatedEntityChangesExperimentalRequest`:

- `workspaceId` (`string`, required)
- `type` (`ClockifyApi.ChangeTrackerDocumentType[]`, required) — see [Common fields](#common-fields)
- `start` (`string`, optional) — see [Common fields](#common-fields)
- `end` (`string`, optional) — see [Common fields](#common-fields)
- `page` (`number`, optional) — 1-based page index. Default 1.
- `limit` (`number`, optional) — Maximum number of entity change records per page (default 50, max 5000).

## Common fields

- `type`: Entity-change document type. Accepted values: APPROVAL_REQUESTS, BALANCE, CLIENTS, CUSTOM_FIELDS, HOLIDAYS, INVOICES, PROJECTS, PTO_POLICY, SCHEDULED_ASSIGNMENT, TAGS, TASKS, TIME_ENTRY, TIME_ENTRY_CUSTOM_FIELD_VALUE, TIME_ENTRY_RATE, TIME_OFF_REQUEST, USER, USER_GROUPS.
- `start`: Represents the start date in yyyy-MM-ddThh:mm:ssZ format. This parameter is optional; if no start date is provided, the application will set a default start date that matches the end date to create a date range of 30 days. If the end date is not specified either, the default behavior will apply from the current date.
- `end`: Represents the end date in yyyy-MM-ddThh:mm:ssZ format. This parameter is optional; if no end date is provided, the application will set a default end date that matches the start date to create a date range of 30 days.
