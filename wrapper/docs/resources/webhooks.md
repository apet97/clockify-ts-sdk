# webhooks

`client.webhooks`: 9 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `listForAddon`

`ListForAddonWebhooksRequest`:

- `workspaceId` (`string`, required)
- `addonId` (`string`, required)

## `list`

`ListWebhooksRequest`:

- `workspaceId` (`string`, required)
- `type` (`ClockifyApi.WebhookType`, optional) — Represents a webhook type.

## `create`

`WebhookRequest`:

- `workspaceId` (`string`, required)
- `name` (`string`, required) — Represents a webhook name.
- `triggerSource` (`string[]`, required) — Represents a list of trigger sources. USER_EMAIL_CHANGED and USER_UPDATED require at least one user id.
- `triggerSourceType` (`ClockifyApi.WebhookEventTriggerSourceType`, required) — USER_EMAIL_CHANGED and USER_UPDATED require USER_ID.
- `url` (`string`, required) — Represents a webhook target url.
- `webhookEvent` (`ClockifyApi.WebhookEventType`, required)

## `get`

`GetWebhooksRequest`:

- `workspaceId` (`string`, required)
- `webhookId` (`string`, required)

## `update`

`UpdateWebhooksRequest`:

- `workspaceId` (`string`, required)
- `webhookId` (`string`, required)
- `name` (`string`, required) — Represents a webhook name.
- `triggerSource` (`string[]`, required) — Represents a list of trigger sources. USER_EMAIL_CHANGED and USER_UPDATED require at least one user id.
- `triggerSourceType` (`ClockifyApi.WebhookEventTriggerSourceType`, required) — USER_EMAIL_CHANGED and USER_UPDATED require USER_ID.
- `url` (`string`, required) — Represents a webhook target url.
- `webhookEvent` (`ClockifyApi.WebhookEventType`, required)

## `delete`

`DeleteWebhooksRequest`:

- `workspaceId` (`string`, required)
- `webhookId` (`string`, required)

## `searchLogs`

`SearchLogsWebhooksRequest`:

- `workspaceId` (`string`, required)
- `webhookId` (`string`, required)
- `page` (`number`, optional) — 1-based page index. Default 1.
- `size` (`number`, optional)
- `from` (`string | null`, optional) — Represents date and time in yyyy-MM-ddThh:mm:ssZ format. If provided, results will include logs which occurred after this value.
- `sortByNewest` (`boolean | null`, optional) — true lists the newest attempt first, false the oldest. Without it the newest comes first.
- `status` (`"ALL" | "SUCCEEDED" | "FAILED" | null`, optional) — Filters logs by status.
- `to` (`string | null`, optional) — Represents date and time in yyyy-MM-ddThh:mm:ssZ format. If provided, results will include logs which occurred before this value.

## `getWebhookEventStatusesWithLatestLog`

`GetWebhookEventStatusesWithLatestLogWebhooksRequest`:

- `workspaceId` (`string`, required)
- `webhookId` (`string`, required)
- `page` (`number`, optional) — 1-based page index. Default 1.
- `size` (`number`, optional)
- `statuses` (`"SUCCEEDED" | "RETRYING" | "FAILED"`, optional) — Represents a filter for webhook event status.

## `updateToken`

`UpdateTokenWebhooksRequest`:

- `workspaceId` (`string`, required)
- `webhookId` (`string`, required)
