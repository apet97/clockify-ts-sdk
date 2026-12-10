import { describe, expect, it } from "vitest";

import { invoiceUpdateBodyFromExisting } from "../invoice-body.js";
import { invoiceUpdate, UnsafeUpdateError } from "../updates.js";

// The two public ways to build an invoice replacement give the same guarantees for the same record.
const INVOICE = {
    id: "x", clientId: "c", currency: "USD", dueDate: "2026-01-31T00:00:00Z", issuedDate: "2026-01-01T00:00:00Z",
    number: "1", discount: 0, tax: 1500, tax2: 0,
};

describe("invoiceUpdateBodyFromExisting and invoiceUpdate", () => {
    it("both keep the tax shown when the record does not list TAX among its zero fields", () => {
        const helper = invoiceUpdateBodyFromExisting(INVOICE, { note: "x" });
        const update = invoiceUpdate.body(INVOICE, { note: "x" });
        expect(helper.visibleZeroFields).toEqual(["TAX"]);
        expect(helper).toEqual(update);
    });

    it("both refuse a record whose items a replacement would re-tax", () => {
        const invoice = { ...INVOICE, items: [{ applyTaxes: "NONE" }] };
        expect(() => invoiceUpdate.body(invoice, { note: "x" })).toThrow(new UnsafeUpdateError("invoice", "items.applyTaxes"));
        expect(() => invoiceUpdateBodyFromExisting(invoice, { note: "x" })).toThrow(TypeError);
        expect(() => invoiceUpdateBodyFromExisting(invoice, { note: "x" })).toThrow(/items\.applyTaxes/);
    });

    it("both let an explicit tax change through", () => {
        const invoice = { ...INVOICE, items: [{ applyTaxes: "NONE" }] };
        expect(invoiceUpdateBodyFromExisting(invoice, { taxPercent: 0 })).toEqual(invoiceUpdate.body(invoice, { taxPercent: 0 }));
    });
});
