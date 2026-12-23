# invoiceSettings

`client.invoiceSettings`: 2 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `get`

Get invoice settings

`GetInvoiceSettingsRequest`:

- `workspaceId` (`string`, required)

## `update`

Change an invoice language

`UpdateInvoiceSettingsRequest`:

- `workspaceId` (`string`, required)
- `defaults` (`ClockifyApi.InvoiceDefaultSettingsRequestV1`, optional)
- `exportFields` (`ClockifyApi.InvoiceExportFieldsRequest`, optional)
- `labels` (`ClockifyApi.LabelsCustomizationRequest`, required)

## Types

### `InvoiceDefaultSettingsRequestV1`

- `companyId` (`string`, optional)
- `dueDays` (`number`, optional) — Represents an invoice number of due days.
- `itemTypeId` (`string`, optional)
- `notes` (`string`, required) — Represents an invoice note.
- `subject` (`string`, required) — Represents an invoice subject.
- `tax2Percent` (`number`, optional) — Represents a tax amount in percentage.
- `taxPercent` (`number`, optional) — Represents a tax amount in percentage.
- `taxType` (`ClockifyApi.TaxType`, optional)

### `InvoiceExportFieldsRequest`

- `itemType` (`boolean`, optional) — Indicates whether to export item type.
- `quantity` (`boolean`, optional) — Indicates whether to export quantity.
- `rtl` (`boolean`, optional) — Indicates whether to export RTL.
- `tax` (`boolean`, optional) — Indicates whether to export tax.
- `tax2` (`boolean`, optional) — Indicates whether to export tax2.
- `unitPrice` (`boolean`, optional) — Indicates whether to export unit price.

### `LabelsCustomizationRequest`

- `amount` (`string`, required) — Represents invoice amount label.
- `billFrom` (`string`, required) — Represents invoice billFrom label.
- `billTo` (`string`, required) — Represents invoice billTo label.
- `description` (`string`, required) — Represents invoice description label.
- `discount` (`string`, required) — Represents invoice discount label.
- `dueDate` (`string`, required) — Represents invoice dueDate label.
- `issueDate` (`string`, required) — Represents invoice issueDate label.
- `itemType` (`string`, required) — Represents invoice itemType label.
- `notes` (`string`, required) — Represents invoice notes label.
- `paid` (`string`, required) — Represents invoice paid label.
- `quantity` (`string`, required) — Represents invoice quantity label.
- `subtotal` (`string`, required) — Represents invoice subtotal label.
- `tax` (`string`, required) — Represents invoice tax label.
- `tax2` (`string`, required) — Represents invoice tax2 label.
- `total` (`string`, required) — Represents invoice total label.
- `totalAmountDue` (`string`, optional) — Represents invoice totalAmountDue label.
- `unitPrice` (`string`, required) — Represents invoice unitPrice label.
