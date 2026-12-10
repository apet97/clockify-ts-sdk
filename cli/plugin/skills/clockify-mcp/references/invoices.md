# Invoices, payments and expenses

- Invoices are for owners and admins. Members, Project managers and Team managers cannot even list them.
- Ask for the client, currency, period and number. Never copy a currency from another invoice.
- `clockify_invoice_client_work` creates an empty draft. Follow its `next` to add time, then read the invoice before quoting a total.
- An item's `unitPrice` is minor units times 100: amount equals `unitPrice` times `quantity` divided by 100. Other invoice and payment amounts are minor units.
- A create ignores `note` and `subject`. Set them with `clockify_invoices_update`.
- An update with `taxPercent` sets the first tax on every item. Set taxes before adding items, or check the items after.
- A manual `PAID` was refused in the measured workspace. Record a payment with `clockify_invoices_payments_create`. It answers with the invoice.
- A read right after a create can briefly answer 404. Read again. Never create it again.
- An expense read back holds `total` in minor units.
