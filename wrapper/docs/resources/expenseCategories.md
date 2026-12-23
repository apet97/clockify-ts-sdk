# expenseCategories

`client.expenseCategories`: 5 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

Get all expense categories

`ListExpenseCategoriesRequest`:

- `workspaceId` (`string`, required)
- `sort-column` (`"NAME"`, optional) — Column name to be used as sorting criteria.
- `sort-order` (`"ASCENDING" | "DESCENDING"`, optional) — Sorting order.
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `archived` (`boolean`, optional) — Filters results based on whether the category is archived.
- `name` (`string`, optional) — Filters expense categories by a string matched against their name.

## `create`

Add an expense category

`ExpenseCategoryRequest`:

- `workspaceId` (`string`, required)
- `hasUnitPrice` (`boolean`, optional) — Flag whether expense category has unit price or none.
- `name` (`string`, required) — Represents a valid expense category name.
- `priceInCents` (`number`, optional) — Represents price in cents as integer.
- `unit` (`string`, optional) — Represents a valid expense category unit.

## `update`

Update an expense category

Clockify can clear or reset what the request leaves out. `expenseCategoryUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateExpenseCategoriesRequest`:

- `workspaceId` (`string`, required)
- `categoryId` (`string`, required)
- `hasUnitPrice` (`boolean`, optional) — Flag whether expense category has unit price or none.
- `name` (`string`, required) — Represents a valid expense category name.
- `priceInCents` (`number`, optional) — Represents price in cents as integer.
- `unit` (`string`, optional) — Represents a valid expense category unit.

## `delete`

Delete an expense category

`DeleteExpenseCategoriesRequest`:

- `workspaceId` (`string`, required)
- `categoryId` (`string`, required)

## `archive`

Archive an expense category

`ArchiveExpenseCategoriesRequest`:

- `workspaceId` (`string`, required)
- `categoryId` (`string`, required)
- `archived` (`boolean`, required) — Flag whether to archive the expense category or not.
