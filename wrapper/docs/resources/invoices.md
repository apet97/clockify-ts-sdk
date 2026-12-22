# invoices

`client.invoices`: 9 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

`ListInvoicesRequest`:

- `workspaceId` (`string`, required)
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `statuses` (`ClockifyApi.InvoiceStatus[]`, optional) — Filter invoices by one or more invoice statuses.
- `sort-column` (`ClockifyApi.InvoiceSortColumn`, optional) — Valid column name as sorting criteria. Default: ID.
- `sort-order` (`ClockifyApi.InvoicesSortOrder`, optional) — Sort order. Default: ASCENDING.

## `create`

`InvoiceCreateRequest`:

- `workspaceId` (`string`, required)
- `clientId` (`string`, required)
- `currency` (`string`, required) — Represents the currency used by the invoice.
- `dueDate` (`string`, required) — Represents an invoice due date in yyyy-MM-ddThh:mm:ssZ format.
- `issuedDate` (`string`, required) — Represents an invoice issued date in yyyy-MM-ddThh:mm:ssZ format.
- `number` (`string`, required) — Represents an invoice number.
- `timeViewMode` (`ClockifyApi.TimeViewMode | null`, optional)

## `get`

`GetInvoicesRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)

## `update`

`UpdateInvoicesRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `billFrom` (`string | null`, optional) — Represents to whom the invoice should be billed from.
- `clientAddress` (`string | null`, optional) — Represents client address.
- `clientId` (`string`, optional)
- `companyId` (`string | null`, optional)
- `currency` (`string`, required) — Represents the currency used by the invoice.
- `discountPercent` (`number`, optional) — Represents an invoice discount percent as double. Optional on the wire (omission is accepted); an invoice PUT replaces the stored invoice, so send the current value to keep it.
- `dueDate` (`string`, required) — Represents an invoice due date in yyyy-MM-ddThh:mm:ssZ format.
- `issuedDate` (`string`, required) — Represents an invoice issued date in yyyy-MM-ddThh:mm:ssZ format.
- `note` (`string | null`, optional) — Represents an invoice note.
- `number` (`string`, required) — Represents an invoice number.
- `subject` (`string | null`, optional) — Represents an invoice subject.
- `tax2Percent` (`number`, optional) — Represents an invoice tax 2 percent as double. Optional on the wire (omission is accepted); an invoice PUT replaces the stored invoice, so send the current value to keep it.
- `taxPercent` (`number`, optional) — Represents an invoice tax percent as double. Optional on the wire (omission is accepted); an invoice PUT replaces the stored invoice, so send the current value to keep it.
- `taxType` (`ClockifyApi.TaxType`, optional)
- `visibleZeroFields` (`ClockifyApi.VisibleZeroFieldsInvoice | ClockifyApi.VisibleZeroFieldsInvoice[]`, optional) — Represents one or more zero value invoice fields that will be visible.

## `delete`

`DeleteInvoicesRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)

## `duplicate`

`DuplicateInvoicesRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)

## `export`

`ExportInvoicesRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `userLocale` (`string`, required) — Required by live Clockify invoice export; the MCP defaults it to en-US.

## `updateStatus`

`UpdateStatusInvoicesRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `invoiceStatus` (`ClockifyApi.InvoiceStatus`, required)

## `filter`

`FilterInvoicesRequest`:

- `workspaceId` (`string`, required)
- `clients` (`ClockifyApi.ContainsArchivedFilterRequest`, optional)
- `companies` (`ClockifyApi.BaseFilterRequest | null`, optional)
- `exactAmount` (`number | null`, optional) — If provided, filters invoices with the exact amount.
- `exactBalance` (`number | null`, optional) — If provided, filters invoices with the exact balance.
- `greaterThanAmount` (`number | null`, optional) — If provided, filters invoices with amount greater than specified.
- `greaterThanBalance` (`number | null`, optional) — If provided, filters invoices with balance greater than specified.
- `invoiceNumber` (`string | null`, optional) — If provided, filters invoices that contain the provided string in their invoice number.
- `issueDate` (`ClockifyApi.TimeRangeRequestDtoV1 | null`, optional)
- `lessThanAmount` (`number | null`, optional) — If provided, filters invoices with amount less than specified.
- `lessThanBalance` (`number | null`, optional) — If provided, filters invoices with balance less than specified.
- `page` (`number | null`, optional)
- `pageSize` (`number | null`, optional)
- `sortColumn` (`ClockifyApi.InvoiceSortColumn | null`, optional)
- `sortOrder` (`ClockifyApi.InvoicesSortOrder | null`, optional)
- `statuses` (`ClockifyApi.InvoiceStatus[] | null`, optional) — Represents a list of invoice statuses.
- `strictSearch` (`boolean | null`, optional) — When true, search by invoice number only returns invoices whose number exactly matches the provided string.
