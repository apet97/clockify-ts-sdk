import { invoiceUpdateBodyFromExisting, type ClockifyApi } from "@apet97/clockify115-sdk";

const existingInvoice: ClockifyApi.InvoiceDtoFull = {
    id: "invoice_123",
    number: "INV-2026-001",
    note: "Thanks for your business",
    tax: 2000,
    tax2: 0,
    discount: 1000,
    currency: "USD",
    issuedDate: "2026-08-01T00:00:00Z",
    dueDate: "2026-08-31T00:00:00Z",
};

const body = invoiceUpdateBodyFromExisting(existingInvoice, {
    note: "Updated note — net 30",
});

console.log("PUT body preserves tax/discount:", body);
if (body.taxPercent !== 20 || body.discountPercent !== 10) {
    console.error("tax/discount were not preserved — this would over/under-bill the client");
    process.exit(1);
}
