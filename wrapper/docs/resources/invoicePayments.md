# invoicePayments

`client.invoicePayments`: 3 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

Get payments for an invoice

`ListInvoicePaymentsRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `page` (`number`, optional)
- `page-size` (`number`, optional)

## `create`

Add payment to an invoice

`AddInvoicePaymentRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `amount` (`number`, required) — Minor units (5000 = 50.00).
- `note` (`string | null`, optional) — Represents an invoice payment note.
- `paymentDate` (`string`, optional) — Represents an invoice payment date in yyyy-MM-ddThh:mm:ssZ format.

## `delete`

Delete payment from an invoice

`DeleteInvoicePaymentsRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `paymentId` (`string`, required)
