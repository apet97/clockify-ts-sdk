# invoiceItems

`client.invoiceItems`: 3 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `create`

Add item to an invoice

`AddInvoiceItemRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `applyTaxes` (`ClockifyApi.ApplyTaxes`, required)
- `description` (`string`, required) — Represents an invoice item description.
- `itemType` (`string`, required) — Represents an item type.
- `quantity` (`number`, required) — Quantity x100 (100 = 1.00).
- `unitPrice` (`number`, required) — Minor units (5000 = 50.00).

## `delete`

Delete item from an invoice

`DeleteInvoiceItemsRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `order` (`number`, required) — Represents an invoice item order.

## `import`

Import time entries and expenses to an invoice

`ImportInvoiceItemsRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `expenseFieldsForDetailedGroup` (`ClockifyApi.ExpenseFieldsForDetailedGroup[] | null`, optional) — A set of expense fields to include when using the DETAILED expense grouping type.
- `expensesGroupBy` (`ClockifyApi.ExpensesGroupBy | null`, optional) — Represents a group field when using the GROUPED expense group type.
- `expensesGroupType` (`ClockifyApi.ExpensesGroupType | null`, optional) — Represents an expense group type.
- `from` (`string`, required) — The first moment to import, by the start of an entry. Clockify ignores the Z and reads the date and time on the clock of the calling user, so an instant from another time zone bills the wrong hours. For all of November write 2026-11-01T00:00:00Z.
- `importExpenses` (`boolean`, required) — Indicates if billable expenses should be imported alongside time entries.
- `projectFilter` (`ClockifyApi.ContainsArchivedFilterRequest`, required)
- `roundTimeEntryDuration` (`boolean | null`, optional) — Indicates if imported time entry durations should be rounded to the nearest 15 minute interval.
- `timeEntryFieldsForDetailedGroup` (`ClockifyApi.TimeEntryFieldsForDetailedGroup[] | null`, optional) — A set of time entry fields to include when using DETAILED time entry grouping type.
- `timeEntryGroupType` (`ClockifyApi.TimeEntryGroupType`, required)
- `timeEntryPrimaryGroupBy` (`ClockifyApi.TimeEntryPrimaryGroupBy | null`, optional)
- `timeEntrySecondaryGroupBy` (`ClockifyApi.TimeEntrySecondaryGroupBy | null`, optional)
- `to` (`string`, required) — The end of the time to import, which is left out itself. Clockify reads it as it reads from. For all of November write 2026-12-01T00:00:00Z.

## Types

### `ContainsArchivedFilterRequest`

- `contains` (`ClockifyApi.ContainsOperator`, optional)
- `ids` (`string[]`, optional) — Represents a list of filter identifiers.
- `status` (`ClockifyApi.EntityStatus`, optional)
