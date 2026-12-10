# Invoices, payments and expenses

## Who can

The invoice tools are for owners and admins, and their descriptions start with `Admins only.` For any other role,
say so and stop. A Member, a Project manager and a Team manager cannot even list invoices.

## Ask first

Ask for the client, the currency, the period to bill and the invoice number when the user did not give them. Do not
take a currency from another invoice.

## Bill a client

1. Call `clockify_invoice_client_work` with `dry_run: true`, show the preview, and confirm.
2. Follow the `next` of the receipt. It names the tool that adds the client's time, with the new `invoiceId`.
   `clockify_invoices_import_time` takes `from`, `to` and `projectFilter.ids`, the client's projects.
3. Read the result with `clockify_invoices_get` before you tell the user the total.

Every write in this list asks for a preview.

## Amounts and fields

- Invoice and payment amounts are minor units. An item's `unitPrice` is minor units times 100, because the amount is
  `unitPrice` times `quantity` divided by 100.
- A create ignores `note` and `subject`. Set them with `clockify_invoices_update`.
- An update with `taxPercent` sets the first tax on every item. Set taxes before you add an item that needs another
  tax setting, or check the items after the update.
- A record read right after its create can briefly answer 404. Read again after a few seconds. Do not create it again.

## Status and payments

`clockify_invoices_update_status` moves an invoice between statuses, such as to `SENT`. Clockify refused a manual
`PAID` in the measured workspace. Record the payment with `clockify_invoices_payments_create` instead. That call answers with the
invoice, not the payment.

## Expenses

`clockify_record_expense` takes the amount in major units: 19.99 is 19.99 of the currency. An expense read back holds
`total` in minor units. Recording an expense for another user needs a Team manager with Edit time and expenses for
others, for the users they manage, or an admin.
