# tags

5 methods on `client.tags`.

> Compact reference auto-generated from the synced SDK. For full type expansions, see the [TypeDoc reference](../../../docs/api/).

## Methods

### `list`

**Request fields** (`ListTagsRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `name` (`string`, optional) — If provided, you'll get a filtered list of tags that matches the provided string in their name.
- `strict-name-search` (`boolean`, optional) — Flag to toggle on/off strict search mode. When set to true, search by name will only return tags whose name exactly matches the string value given for the 'name' parameter. When set to false, results will also include tags whose name contain the string value, but could be longer than the string value itself. For example, if there is a tag with the name 'applications', and the search value is 'app', setting strict-name-search to true will not return that tag in the results, whereas setting it to false will.
- `excluded-ids` (`string`, optional) — Represents a list of excluded ids
- `archived` (`boolean`, optional) — Filters the result whether tags are archived or not.
- `sort-column` (`"ID" \| "NAME"`, optional) — Represents a column to be used as sorting criteria.
- `sort-order` (`"ASCENDING" \| "DESCENDING"`, optional) — Represents a sorting mode.
- `page` (`number`, optional) — 1-based page number for shared report pagination (integer, default 1).
- `page-size` (`number`, optional)

### `create`

**Request fields** (`TagCreate`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `name` (`string`, required)
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `body` (`TagCreateBody`, required)
- `name` (`string`, required)

### `get`

**Request fields** (`GetTagsRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `tagId` (`string`, required)

### `update`

**Request fields** (`UpdateTagsRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `tagId` (`string`, required)
- `archived` (`boolean`, optional)
- `name` (`string`, optional) — Tag name. The live API returns 400 when it is omitted or empty, so always send the current name (a PUT replaces the tag).
- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `tagId` (`string`, required)
- `body` (`UpdateTagsRequestBody`, required)
- `archived` (`boolean`, optional)
- `name` (`string`, optional) — Tag name. The live API returns 400 when it is omitted or empty, so always send the current name (a PUT replaces the tag).

### `delete`

**Request fields** (`DeleteTagsRequest`):

- `workspaceId` (`string`, required) — Represents a workspace identifier across the system.
- `tagId` (`string`, required)

