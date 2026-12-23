# tags

`client.tags`: 5 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

List tags

`ListTagsRequest`:

- `workspaceId` (`string`, required)
- `name` (`string`, optional) — If provided, you'll get a filtered list of tags that matches the provided string in their name.
- `strict-name-search` (`boolean`, optional) — Flag to toggle on/off strict search mode. When set to true, search by name will only return tags whose name exactly matches the string value given for the 'name' parameter. When set to false, results will also include tags whose name contain the string value, but could be longer than the string value itself. For example, if there is a tag with the name 'applications', and the search value is 'app', setting strict-name-search to true will not return that tag in the results, whereas setting it to false will.
- `excluded-ids` (`string`, optional) — Represents a list of excluded ids
- `archived` (`boolean`, optional) — Filters the result whether tags are archived or not.
- `sort-column` (`"ID" | "NAME"`, optional) — Represents a column to be used as sorting criteria.
- `sort-order` (`"ASCENDING" | "DESCENDING"`, optional) — Represents a sorting mode.
- `page` (`number`, optional) — 1-based page number (integer, default 1).
- `page-size` (`number`, optional) — Hyphenated `page-size` is the documented spelling for v1 listing endpoints. Note: shared-reports uses `pageSize` (camelCase); the hyphenated form is silently ignored there.

## `create`

Create tag

`TagCreate`:

- `workspaceId` (`string`, required)
- `name` (`string`, required)

## `get`

Get tag

`GetTagsRequest`:

- `workspaceId` (`string`, required)
- `tagId` (`string`, required)

## `update`

Update tag

Clockify can clear or reset what the request leaves out. `tagUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateTagsRequest`:

- `workspaceId` (`string`, required)
- `tagId` (`string`, required)
- `archived` (`boolean | null`, optional) — Left out, it becomes false: an archived tag is active again.
- `name` (`string`, required) — Tag name. The live API returns 400 when it is omitted or empty, so always send the current name (a PUT replaces the tag).

## `delete`

Delete tag

`DeleteTagsRequest`:

- `workspaceId` (`string`, required)
- `tagId` (`string`, required)
