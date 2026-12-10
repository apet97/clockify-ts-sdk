import { expectTypeOf, test } from "vitest";

import { invoiceItemFromWire, invoiceItemToWire, type InvoiceItemAmounts } from "@apet97/clockify115-sdk/money";

// The helpers rescale the quantity (×100 to the wire, ÷100 back), so its result type is a number, whatever literal
// went in. Every other field, the unit price included, comes back as it went in and keeps its type.
const line = { description: "Consulting", applyTaxes: "NONE", quantity: 3, unitPrice: 5000 } as const;
const wire = { description: "Consulting", applyTaxes: "NONE", quantity: 300, unitPrice: 5000 } as const;

test("invoiceItemToWire types the sent quantity as a number and keeps the other fields' types", () => {
    const sent = invoiceItemToWire(line);
    expectTypeOf(sent.quantity).toEqualTypeOf<number>();
    expectTypeOf(sent.quantity).not.toEqualTypeOf<3>();
    expectTypeOf(sent.unitPrice).toEqualTypeOf<5000>();
    expectTypeOf(sent.description).toEqualTypeOf<"Consulting">();
    expectTypeOf(sent.applyTaxes).toEqualTypeOf<"NONE">();
});

test("invoiceItemFromWire types the read quantity as a number and keeps the other fields' types", () => {
    const read = invoiceItemFromWire(wire);
    expectTypeOf(read.quantity).toEqualTypeOf<number>();
    expectTypeOf(read.quantity).not.toEqualTypeOf<300>();
    expectTypeOf(read.unitPrice).toEqualTypeOf<5000>();
    expectTypeOf(read.description).toEqualTypeOf<"Consulting">();
    expectTypeOf(read.applyTaxes).toEqualTypeOf<"NONE">();
});

test("an item typed with plain numbers keeps its own type in both directions", () => {
    interface Line extends InvoiceItemAmounts {
        description: string;
        amount?: number;
    }
    const item: Line = { description: "Consulting", quantity: 1.5, unitPrice: 123456 };
    expectTypeOf(invoiceItemToWire(item)).toEqualTypeOf<{ description: string; amount?: number; quantity: number; unitPrice: number }>();
    expectTypeOf(invoiceItemFromWire(invoiceItemToWire(item))).toExtend<Line>();
});
