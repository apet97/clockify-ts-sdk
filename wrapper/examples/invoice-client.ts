import { type ClockifyApi } from "@apet97/clockify115-sdk";
import { invoiceUpdate } from "@apet97/clockify115-sdk/updates";

const existingInvoice: ClockifyApi.InvoiceDtoFull = {
    id: "invoice_123",
    clientId: "client_123",
    number: "INV-2026-001",
    note: "Thanks for your business",
    tax: 2000,
    tax2: 0,
    discount: 1000,
    currency: "USD",
    issuedDate: "2026-08-01T00:00:00Z",
    dueDate: "2026-08-31T00:00:00Z",
};

// Builds the replacement without sending it; invoiceUpdate.apply reads, builds and sends.
const body = invoiceUpdate.body(existingInvoice, {
    note: "Updated note — net 30",
});

console.log("PUT body preserves tax/discount:", body);
if (body.taxPercent !== 20 || body.discountPercent !== 10) {
    console.error("tax/discount were not preserved — this would over/under-bill the client");
    process.exit(1);
}
