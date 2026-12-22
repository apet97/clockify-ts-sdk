# invoicePayments

`client.invoicePayments`: 3 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

`ListInvoicePaymentsRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `page` (`number`, optional)
- `page-size` (`number`, optional)

## `create`

`AddInvoicePaymentRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `amount` (`number`, required) — Represents an invoice payment amount as long.
- `note` (`string | null`, optional) — Represents an invoice payment note.
- `paymentDate` (`string`, optional) — Represents an invoice payment date in yyyy-MM-ddThh:mm:ssZ format.

## `delete`

`DeleteInvoicePaymentsRequest`:

- `workspaceId` (`string`, required)
- `invoiceId` (`string`, required)
- `paymentId` (`string`, required)
