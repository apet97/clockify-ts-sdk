# customFields

`client.customFields`: 7 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `listForWorkspace`

Get custom fields on a workspace

`ListForWorkspaceCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `name` (`string`, optional) — Filters custom fields by a string contained in the custom field name.
- `status` (`ClockifyApi.CustomFieldStatus`, optional) — Filters custom fields by custom field status.
- `entity-type` (`ClockifyApi.CustomFieldEntityType[]`, optional) — see [Common fields](#common-fields)
- `page` (`number`, optional) — Ignored: Clockify returns the whole list in one answer.
- `page-size` (`number`, optional) — Ignored: Clockify returns the whole list in one answer.

## `createForWorkspace`

Create custom field on a workspace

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

Update custom field on workspace

Updates a custom field on a workspace.

Clockify can clear or reset what the request leaves out. `customFieldUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateForWorkspaceCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `customFieldId` (`string`, required)
- `allowedValues` (`string[]`, optional) — Represents a list of custom field allowed values.
- `description` (`string | null`, optional) — Represents a custom field description.
- `name` (`string`, required) — Represents a custom field name.
- `onlyAdminCanEdit` (`boolean`, optional) — Flag to set whether custom field is modifiable only by admin users.
- `placeholder` (`string | null`, optional) — Represents a custom field placeholder value.
- `required` (`boolean`, optional) — Flag to set whether custom field is mandatory or not.
- `status` (`ClockifyApi.CustomFieldStatus`, optional) — Left out, the field becomes INACTIVE.
- `type` (`ClockifyApi.CustomFieldType`, required)
- `workspaceDefaultValue` (`ClockifyApi.CustomFieldValue | null`, optional)

## `deleteForWorkspace`

Delete a custom field

`DeleteForWorkspaceCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `customFieldId` (`string`, required)

## `listForProject`

Get custom fields on a project

`ListForProjectCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `status` (`ClockifyApi.CustomFieldStatus`, optional) — Filters custom fields by custom field status.
- `entity-type` (`ClockifyApi.CustomFieldEntityType[]`, optional) — see [Common fields](#common-fields)
- `page` (`number`, optional) — Ignored: Clockify returns the whole list in one answer.
- `page-size` (`number`, optional) — Ignored: Clockify returns the whole list in one answer.

## `updateForProject`

Update custom field on a project

Updates a custom field's default value and/or status on a project.

Clockify can clear or reset what the request leaves out. `projectCustomFieldUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateForProjectCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `customFieldId` (`string`, required)
- `defaultValue` (`ClockifyApi.CustomFieldValue | null`, optional)
- `status` (`ClockifyApi.CustomFieldStatus`, optional)

## `removeFromProject`

Remove custom field from a project

`RemoveFromProjectCustomFieldsRequest`:

- `workspaceId` (`string`, required)
- `projectId` (`string`, required)
- `customFieldId` (`string`, required)

## Common fields

- `entity-type`: Filters custom fields by custom field entity type. Use repeated query parameters for more than one value, for example entity-type=TIMEENTRY&entity-type=USER.
