# Invoices, payments and expenses

- Only owners and admins can use invoices. Members, Project managers and Team managers cannot list them.
- Ask for the client, currency, period and number. Never copy a currency from another invoice.
- `clockify_invoice_client_work` creates an empty draft. Follow its `next` to add time, then read the invoice before quoting a total.
- `clockify_invoices_items_add` takes `quantity` in units or hours and `unitPrice` in minor units: 1 hour at 50.00 is `quantity: 1, unitPrice: 5000`. Read back, `quantity` is in hundredths, so `amount` = `quantity` × `unitPrice` / 100. Other invoice and payment amounts are minor units.
- A create ignores `note` and `subject`. Set them with `clockify_invoices_update`.
- An update with `taxPercent` sets the first tax on every item. Set taxes before adding items, or check the items after.
- A manual `PAID` was refused in the measured workspace. Record a payment with `clockify_invoices_payments_create`. It answers with the invoice.
- A read immediately after a create can answer 404 for a short time. Read again. Never create it again.
- An expense read back has `total` in minor units.
