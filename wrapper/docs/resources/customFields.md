# customFields

`client.customFields`: 7 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `listForWorkspace`

`ListForWorkspaceCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `name` (`string`, optional) — Filters custom fields by a string contained in the custom field name.
- `status` (`ClockifyApi.CustomFieldStatus`, optional) — Filters custom fields by custom field status.
- `entity-type` (`ClockifyApi.CustomFieldEntityType[]`, optional) — see [Common fields](#common-fields)
- `page` (`number`, optional) — 1-based page index. Default 1.
- `page-size` (`number`, optional) — Page size (number of items per page). Default 50; maximum 200.

## `createForWorkspace`

`CreateForWorkspaceCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `allowedValues` (`string[] | null`, optional) — Represents a list of custom field allowed values.
- `description` (`string | null`, optional) — Represents custom field description.
- `entityType` (`ClockifyApi.CustomFieldEntityType | null`, optional)
- `name` (`string`, required) — Represents custom field name.
- `onlyAdminCanEdit` (`boolean | null`, optional) — Flag to set whether custom field is modifiable only by admin users.
- `placeholder` (`string | null`, optional) — Represents custom field placeholder value.
- `required` (`boolean | null`, optional) — Flag to set whether custom field is mandatory or not.
- `status` (`ClockifyApi.CustomFieldStatus | null`, optional)
- `type` (`ClockifyApi.CustomFieldType`, required)
- `workspaceDefaultValue` (`ClockifyApi.CustomFieldValue | null`, optional)

## `updateForWorkspace`

`UpdateForWorkspaceCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `customFieldId` (`string`, required)
- `allowedValues` (`string[]`, optional) — Represents a list of custom field allowed values.
- `description` (`string | null`, optional) — Represents a custom field description.
- `name` (`string`, required) — Represents a custom field name.
- `onlyAdminCanEdit` (`boolean`, optional) — Flag to set whether custom field is modifiable only by admin users.
- `placeholder` (`string | null`, optional) — Represents a custom field placeholder value.
- `required` (`boolean`, optional) — Flag to set whether custom field is mandatory or not.
- `status` (`ClockifyApi.CustomFieldStatus`, optional)
- `type` (`ClockifyApi.CustomFieldType`, required)
- `workspaceDefaultValue` (`ClockifyApi.CustomFieldValue | null`, optional)

## `deleteForWorkspace`

`DeleteForWorkspaceCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `customFieldId` (`string`, required)

## `listForProject`

`ListForProjectCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `status` (`ClockifyApi.CustomFieldStatus`, optional) — Filters custom fields by custom field status.
- `entity-type` (`ClockifyApi.CustomFieldEntityType[]`, optional) — see [Common fields](#common-fields)
- `page` (`number`, optional) — 1-based page index. Default 1.
- `page-size` (`number`, optional) — Page size (number of items per page). Default 50; maximum 200.

## `updateForProject`

`UpdateForProjectCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `customFieldId` (`string`, required)
- `defaultValue` (`ClockifyApi.CustomFieldValue | null`, optional)
- `status` (`ClockifyApi.CustomFieldStatus`, optional)

## `removeFromProject`

`RemoveFromProjectCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `customFieldId` (`string`, required)

## Common fields

- `entity-type`: Filters custom fields by custom field entity type. Use repeated query parameters for more than one value, for example entity-type=TIMEENTRY&entity-type=USER.
