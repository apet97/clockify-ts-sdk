# invoices

`client.invoices`: 9 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

Get all invoices on a workspace

`ListInvoicesRequest`:

- `workspaceId` (`string`, required)
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `statuses` (`ClockifyApi.InvoiceStatus[]`, optional) — Filter invoices by one or more invoice statuses.
- `sort-column` (`ClockifyApi.InvoiceSortColumn`, optional) — Valid column name as sorting criteria. Default: ID.
- `sort-order` (`ClockifyApi.InvoicesSortOrder`, optional) — Sort order. Default: ASCENDING.

## `create`

Add an invoice

`InvoiceCreateRequest`:

- `workspaceId` (`string`, required)
- `clientId` (`string`, required)
- `currency` (`string`, required) — Represents the currency used by the invoice.
- `dueDate` (`string`, required) — Represents an invoice due date in yyyy-MM-ddThh:mm:ssZ format.
- `issuedDate` (`string`, required) — Represents an invoice issued date in yyyy-MM-ddThh:mm:ssZ format.
- `number` (`string`, required) — Represents an invoice number.
- `timeViewMode` (`ClockifyApi.TimeViewMode | null`, optional)

## `get`

Get an invoice by ID

`GetInvoicesRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)

## `update`

Update an invoice

Clockify can clear or reset what the request leaves out. `invoiceUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateInvoicesRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `billFrom` (`string | null`, optional) — Represents to whom the invoice should be billed from.
- `clientAddress` (`string | null`, optional) — Represents client address.
- `clientId` (`string`, optional)
- `companyId` (`string | null`, optional)
- `currency` (`string`, required) — Represents the currency used by the invoice.
- `discountPercent` (`number`, optional) — In percent. Left out, it becomes 0. To keep it, divide the `discount` of the read by 100: the read has percent × 100.
- `dueDate` (`string`, required) — Represents an invoice due date in yyyy-MM-ddThh:mm:ssZ format.
- `issuedDate` (`string`, required) — Represents an invoice issued date in yyyy-MM-ddThh:mm:ssZ format.
- `note` (`string | null`, optional) — Represents an invoice note. Left out, it is cleared.
- `number` (`string`, required) — Represents an invoice number.
- `subject` (`string | null`, optional) — Represents an invoice subject. Left out, it is cleared.
- `tax2Percent` (`number`, optional) — In percent. Left out, it becomes 0. To keep it, divide the `tax2` of the read by 100: the read has percent × 100.
- `taxPercent` (`number`, optional) — In percent. Left out, it becomes 0. To keep it, divide the `tax` of the read by 100: the read has percent × 100.
- `taxType` (`ClockifyApi.TaxType`, optional)
- `visibleZeroFields` (`ClockifyApi.VisibleZeroFieldsInvoice | ClockifyApi.VisibleZeroFieldsInvoice[]`, optional) — Decides whether a tax is charged: `TAX` for `taxPercent`, `TAX_2` for `tax2Percent`. Left out, it is cleared and both tax amounts become 0 (measured 2026-12-23).

## `delete`

Delete an invoice

`DeleteInvoicesRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)

## `duplicate`

Duplicate an invoice

`DuplicateInvoicesRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)

## `export`

Export an invoice

`ExportInvoicesRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `userLocale` (`string`, required) — Required by live Clockify invoice export; the MCP defaults it to en-US.

## `updateStatus`

Change an invoice status

`UpdateStatusInvoicesRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `invoiceStatus` (`ClockifyApi.InvoiceStatus`, required)

## `filter`

Filter out invoices

`FilterInvoicesRequest`:

- `workspaceId` (`string`, required)
- `clients` (`ClockifyApi.ContainsArchivedFilterRequest`, optional)
- `companies` (`ClockifyApi.BaseFilterRequest | null`, optional)
- `exactAmount` (`number | null`, optional) — If provided, filters invoices with the exact amount, in minor units (5000 = 50.00).
- `exactBalance` (`number | null`, optional) — If provided, filters invoices with the exact balance, in minor units (5000 = 50.00).
- `greaterThanAmount` (`number | null`, optional) — If provided, filters invoices with amount greater than specified, in minor units (5000 = 50.00).
- `greaterThanBalance` (`number | null`, optional) — If provided, filters invoices with balance greater than specified, in minor units (5000 = 50.00).
- `invoiceNumber` (`string | null`, optional) — If provided, filters invoices that contain the provided string in their invoice number.
- `issueDate` (`ClockifyApi.TimeRangeRequestDtoV1 | null`, optional)
- `lessThanAmount` (`number | null`, optional) — If provided, filters invoices with amount less than specified, in minor units (5000 = 50.00).
- `lessThanBalance` (`number | null`, optional) — If provided, filters invoices with balance less than specified, in minor units (5000 = 50.00).
- `page` (`number | null`, optional)
- `pageSize` (`number | null`, optional)
- `sortColumn` (`ClockifyApi.InvoiceSortColumn | null`, optional)
- `sortOrder` (`ClockifyApi.InvoicesSortOrder | null`, optional)
- `statuses` (`ClockifyApi.InvoiceStatus[] | null`, optional) — Represents a list of invoice statuses.
- `strictSearch` (`boolean | null`, optional) — When true, search by invoice number only returns invoices whose number exactly matches the provided string.

## Types

### `ContainsArchivedFilterRequest`

- `contains` (`ClockifyApi.ContainsOperator`, optional)
- `ids` (`string[]`, optional) — Represents a list of filter identifiers.
- `status` (`ClockifyApi.EntityStatus`, optional)

### `BaseFilterRequest`

- `contains` (`ClockifyApi.ContainsOperator`, optional)
- `ids` (`string[]`, optional) — Represents a list of filter identifiers.

### `TimeRangeRequestDtoV1`

- `issue-date-end` (`string`, optional) — Represents a date in yyyy-MM-dd format.
- `issue-date-start` (`string`, optional) — Represents a date in yyyy-MM-dd format.
