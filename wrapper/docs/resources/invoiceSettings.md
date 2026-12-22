# invoiceSettings

`client.invoiceSettings`: 2 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `get`

`GetInvoiceSettingsRequest`:

- `workspaceId` (`string`, required)

## `update`

`UpdateInvoiceSettingsRequest`:

- `workspaceId` (`string`, required)
- `defaults` (`ClockifyApi.InvoiceDefaultSettingsRequestV1`, optional)
- `exportFields` (`ClockifyApi.InvoiceExportFieldsRequest`, optional)
- `labels` (`ClockifyApi.LabelsCustomizationRequest`, required)
