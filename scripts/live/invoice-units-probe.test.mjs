import test from "node:test";
import assert from "node:assert/strict";
import { project, redactor } from "./invoice-units-probe.mjs";

test("the probe numbers live IDs from the workspace and keeps only the unit fields", () => {
    const ws = "69bda6b317a0c5babe34b4ff", other = "6b267d7abe307653d69e958f";
    const redact = redactor(ws);
    redact(ws);
    assert.deepEqual(redact({ path: `/workspaces/${ws}/invoices/${other}`, ids: [other] }),
        { path: "/workspaces/000000000000000000000001/invoices/000000000000000000000002", ids: ["000000000000000000000002"] });
    const invoice = project("addInvoiceItem", { id: other, amount: 7500, clientName: "Acme", userId: ws,
        items: [{ quantity: 150, unitPrice: 5000, amount: 7500, description: "secret", importType: "NOT_IMPORTED" }] });
    assert.deepEqual(invoice, { id: other, amount: 7500,
        items: [{ quantity: 150, unitPrice: 5000, amount: 7500, importType: "NOT_IMPORTED" }] });
    assert.equal(project("deleteInvoice", { id: other }), null, "a response the claims do not read is dropped");
});
