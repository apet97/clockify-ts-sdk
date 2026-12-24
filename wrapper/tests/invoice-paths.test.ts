import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { invoiceUpdateBodyFromExisting } from "../invoice-body.js";
import { invoiceUpdate, UnsafeUpdateError } from "../updates.js";

const INVOICE = {
    id: "x", clientId: "c", currency: "USD", dueDate: "2026-01-31T00:00:00Z", issuedDate: "2026-01-01T00:00:00Z",
    number: "1", discount: 0, tax: 1500, tax2: 0,
};

describe("invoiceUpdateBodyFromExisting and invoiceUpdate", () => {
    it("both leave a tax uncharged that the record does not list among its zero fields", () => {
        const helper = invoiceUpdateBodyFromExisting(INVOICE, { note: "x" });
        const update = invoiceUpdate.body(INVOICE, { note: "x" });
        expect(helper).not.toHaveProperty("visibleZeroFields");
        expect(helper).toEqual(update);
    });

    it("both refuse to show a stored tax when Clockify would add it to an item without it", () => {
        const invoice = { ...INVOICE, items: [{ applyTaxes: "NONE" }] }, patch = { visibleZeroFields: ["TAX" as const] };
        expect(() => invoiceUpdate.body(invoice, patch)).toThrow(new UnsafeUpdateError("invoice", "items.applyTaxes"));
        expect(() => invoiceUpdateBodyFromExisting(invoice, patch)).toThrow(TypeError);
        expect(() => invoiceUpdateBodyFromExisting(invoice, patch)).toThrow(/items\.applyTaxes/);
    });

    it("both let an explicit tax change through", () => {
        const invoice = { ...INVOICE, items: [{ applyTaxes: "NONE" }] };
        expect(invoiceUpdateBodyFromExisting(invoice, { taxPercent: 0 })).toEqual(invoiceUpdate.body(invoice, { taxPercent: 0 }));
    });

    it("both let an explicit nonzero tax through over an untaxed item, and show it", () => {
        const invoice = { ...INVOICE, items: [{ applyTaxes: "NONE" }] };
        const update = invoiceUpdate.body(invoice, { taxPercent: 10 });
        expect(update.taxPercent).toBe(10);
        expect(update.visibleZeroFields).toEqual(["TAX"]);
        expect(invoiceUpdateBodyFromExisting(invoice, { taxPercent: 10 })).toEqual(update);
    });

    it("the cookbook example builds its body with the checked path, which refuses a record without its client", () => {
        const example = readFileSync(new URL("../examples/invoice-client.ts", import.meta.url), "utf8");
        expect(example).toMatch(/import \{ invoiceUpdate \} from "@apet97\/clockify115-sdk\/updates"/);
        expect(example).toMatch(/invoiceUpdate\.body\(existingInvoice/);
        expect(example).not.toMatch(/invoiceUpdateBodyFromExisting/);
        const { clientId: _clientId, ...withoutClient } = INVOICE;
        expect(() => invoiceUpdate.body(withoutClient, { note: "x" })).toThrow(new UnsafeUpdateError("invoice", "clientId"));
        expect(readFileSync(new URL("../invoice-body.ts", import.meta.url), "utf8")).toMatch(/@deprecated Use `invoiceUpdate\.body/);
    });
});
