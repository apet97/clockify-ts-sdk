import { describe, expect, it } from "vitest";

import {
    CLOCKIFY_AMOUNT_UNITS,
    INVOICE_ITEM_UNIT_PRICE_WIRE_SCALE,
    expenseAmountToWire,
    invoiceItemFromWire,
    invoiceItemToWire,
    invoiceItemUnitPriceFromWire,
    invoiceItemUnitPriceToWire,
    toMajor,
    toMinor,
} from "../money.js";

describe("toMinor", () => {
    it("scales a major amount to integer minor units", () => {
        expect(toMinor(125, "major")).toBe(12500);
        expect(toMinor(125.5, "major")).toBe(12550);
    });

    it("passes a minor amount through, rounded to an integer", () => {
        expect(toMinor(12500, "minor")).toBe(12500);
        expect(toMinor(12500.4, "minor")).toBe(12500);
    });

    it("rounds AFTER the ×100 so float dust never under-bills (19.99 → 1999)", () => {
        expect(toMinor(19.99, "major")).toBe(1999);
    });

    it("maps zero to zero in both units (no bogus empty→0 surprises)", () => {
        expect(toMinor(0, "major")).toBe(0);
        expect(toMinor(0, "minor")).toBe(0);
    });
});

describe("toMajor", () => {
    it("converts integer minor units to a major-unit number", () => {
        expect(toMajor(12500)).toBe(125);
        expect(toMajor(1999)).toBe(19.99);
    });

    it("round-trips through toMinor", () => {
        expect(toMinor(toMajor(12500), "major")).toBe(12500);
    });
});

describe("expenseAmountToWire", () => {
    it("preserves the major-unit request amount without a 100× conversion", () => {
        expect(expenseAmountToWire(100)).toBe(100);
        expect(expenseAmountToWire(19.99)).toBe(19.99);
    });

    it("keeps fractional and boundary major amounts", () => {
        expect(expenseAmountToWire(-19.99)).toBe(-19.99);
        expect(expenseAmountToWire(0)).toBe(0);
        expect(expenseAmountToWire(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
        expect(expenseAmountToWire(-Number.MAX_SAFE_INTEGER)).toBe(-Number.MAX_SAFE_INTEGER);
    });

    it.each([
        ["past the positive envelope", Number.MAX_SAFE_INTEGER + 2],
        ["past the negative envelope", -(Number.MAX_SAFE_INTEGER + 2)],
        ["infinite", Number.POSITIVE_INFINITY],
        ["NaN", Number.NaN],
    ])("throws RangeError for an amount that is %s", (_label, amount) => {
        expect(() => expenseAmountToWire(amount)).toThrow(RangeError);
        expect(() => expenseAmountToWire(amount)).toThrow(/^expenseAmountToWire:/);
        expect(() => expenseAmountToWire(amount)).toThrow(
            /Clockify money fields must serialize to an exact wire amount\.$/,
        );
    });
});

describe("deprecated invoiceItemUnitPrice helpers keep their behaviour", () => {
    it("scale a unit price by 100", () => {
        expect(INVOICE_ITEM_UNIT_PRICE_WIRE_SCALE).toBe(100);
        expect(invoiceItemUnitPriceToWire(12500)).toBe(1_250_000);
        expect(invoiceItemUnitPriceFromWire(1_250_000)).toBe(12500);
    });

    it("round-trips a unit price through the wire scale", () => {
        expect(invoiceItemUnitPriceFromWire(invoiceItemUnitPriceToWire(500))).toBe(500);
    });

    it("give the same total as the item encoding, because amount = quantity × unitPrice / 100", () => {
        const amount = (item: { quantity: number; unitPrice: number }) => (item.quantity * item.unitPrice) / 100;
        expect(amount({ quantity: 3, unitPrice: invoiceItemUnitPriceToWire(5000) })).toBe(15000);
        expect(amount(invoiceItemToWire({ quantity: 3, unitPrice: 5000 }))).toBe(15000);
    });
});

// Measured 2026-12-10: {quantity: 100, unitPrice: 5000} prints QUANTITY 1.00, UNIT PRICE 50.00, AMOUNT 50.00 on the invoice,
// and {quantity: 150, unitPrice: 123456} has amount 185184.
describe("invoice item wire encoding", () => {
    it("sends the quantity ×100 and the unit price in minor units unchanged", () => {
        expect(invoiceItemToWire({ quantity: 3, unitPrice: 5000 })).toEqual({ quantity: 300, unitPrice: 5000 });
        expect(invoiceItemToWire({ quantity: 1, unitPrice: 5000 })).toEqual({ quantity: 100, unitPrice: 5000 });
    });

    it("sends a fractional quantity such as 1.5 hours as an integer", () => {
        expect(invoiceItemToWire({ quantity: 1.5, unitPrice: 123456 })).toEqual({ quantity: 150, unitPrice: 123456 });
        expect(invoiceItemToWire({ quantity: 0.1, unitPrice: 100 }).quantity).toBe(10);
        expect(invoiceItemToWire({ quantity: 1.005, unitPrice: 100 }).quantity).toBe(101);
    });

    it("reads a wire item back in units and minor units", () => {
        expect(invoiceItemFromWire({ quantity: 150, unitPrice: 123456 })).toEqual({ quantity: 1.5, unitPrice: 123456 });
        expect(invoiceItemFromWire({ quantity: 100, unitPrice: 5000 })).toEqual({ quantity: 1, unitPrice: 5000 });
    });

    it("keeps the other fields of the item in both directions", () => {
        const line = { description: "Consulting", itemType: "Service", applyTaxes: "NONE", quantity: 3, unitPrice: 5000 };
        const wire = invoiceItemToWire(line);
        expect(wire).toEqual({ ...line, quantity: 300 });
        expect(invoiceItemFromWire({ ...wire, amount: 15000 })).toEqual({ ...line, amount: 15000 });
    });

    it("refuses a unit price that is not whole minor units and a quantity outside the exact-integer envelope", () => {
        expect(() => invoiceItemToWire({ quantity: 1, unitPrice: 50.5 })).toThrow(RangeError);
        expect(() => invoiceItemToWire({ quantity: Number.MAX_SAFE_INTEGER, unitPrice: 1 })).toThrow(RangeError);
        expect(() => invoiceItemToWire({ quantity: Number.NaN, unitPrice: 1 })).toThrow(RangeError);
        expect(() => invoiceItemToWire({ quantity: "3" as unknown as number, unitPrice: 1 })).toThrow(TypeError);
        expect(() => invoiceItemFromWire({ quantity: 1.5, unitPrice: 1 })).toThrow(RangeError);
    });

    // 2^46 × 100: below it every whole number of hundredths survives the ÷100 to units and the ×100 back.
    const EXACT_WIRE_QUANTITY = 2 ** 46 * 100;

    it("reads back and resends every wire quantity below 2^46 × 100 unchanged", () => {
        for (const quantity of [0, 1, -1, 150, 9_999, EXACT_WIRE_QUANTITY, EXACT_WIRE_QUANTITY - 1, -(EXACT_WIRE_QUANTITY - 1), EXACT_WIRE_QUANTITY - 99]) {
            expect(invoiceItemToWire(invoiceItemFromWire({ quantity, unitPrice: 1 })).quantity, String(quantity)).toBe(quantity);
        }
    });

    it("refuses a wire quantity that units cannot hold exactly instead of changing it", () => {
        // 9007199254740991 / 100 is the same number as 90071992547409.9, which would go back as 9007199254740990.
        for (const quantity of [Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER, EXACT_WIRE_QUANTITY + 1]) {
            expect(() => invoiceItemFromWire({ quantity, unitPrice: 1 }), String(quantity)).toThrow(RangeError);
            expect(() => invoiceItemFromWire({ quantity, unitPrice: 1 })).toThrow(/^invoiceItemFromWire: quantity /);
        }
    });

    it("names the helper and the field in every refusal", () => {
        const message = (run: () => unknown) => {
            try {
                run();
            } catch (error) {
                return (error as Error).message;
            }
            throw new Error("did not throw");
        };
        expect(message(() => invoiceItemToWire({ quantity: "3" as unknown as number, unitPrice: 1 }))).toBe(
            "invoiceItemToWire: amount must be a number, got string",
        );
        expect(message(() => invoiceItemToWire({ quantity: 3, unitPrice: null as unknown as number }))).toBe(
            "invoiceItemToWire: amount must be a number, got null",
        );
        expect(message(() => invoiceItemToWire({ quantity: Number.MAX_SAFE_INTEGER, unitPrice: 1 }))).toMatch(
            /^invoiceItemToWire: quantity 900719925474099100 on the wire is outside the exact envelope \(±7036874417766400\); /,
        );
        expect(message(() => invoiceItemToWire({ quantity: 1, unitPrice: 50.5 }))).toMatch(/^invoiceItemToWire: 50\.5 is outside /);
        expect(message(() => invoiceItemFromWire({ quantity: 100, unitPrice: 50.5 }))).toMatch(/^invoiceItemFromWire: 50\.5 is outside /);
        expect(message(() => invoiceItemFromWire({ quantity: 1.5, unitPrice: 1 }))).toBe(
            "invoiceItemFromWire: quantity 1.5 on the wire is outside the exact envelope (±7036874417766400); " +
                "Clockify sends and stores an invoice item quantity as a whole number of hundredths.",
        );
    });
});

describe("CLOCKIFY_AMOUNT_UNITS", () => {
    it("separates expense write amounts from read totals without breaking the legacy key", () => {
        expect(CLOCKIFY_AMOUNT_UNITS.expenseAmount).toBe("major");
        expect(CLOCKIFY_AMOUNT_UNITS.expenseTotal).toBe("minor");
        expect(CLOCKIFY_AMOUNT_UNITS.invoice).toBe("minor");
        expect(CLOCKIFY_AMOUNT_UNITS.invoicePayment).toBe("minor");
        expect(CLOCKIFY_AMOUNT_UNITS.rate).toBe("minor");
    });
});

describe("money helpers reject inputs they would otherwise silently corrupt", () => {
    it.each([
        ["an uppercase unit", "MINOR"],
        ["a synonym", "cents"],
        ["a missing unit", undefined],
    ])("toMinor refuses %s instead of treating it as major (a silent 100x)", (_label, unit) => {
        expect(() => toMinor(1999, unit as unknown as "minor")).toThrow(TypeError);
        expect(() => toMinor(1999, unit as unknown as "minor")).toThrow(
            'toMinor: unit must be "minor" or "major"',
        );
    });

    it.each([
        ["null", null],
        ["an empty string", ""],
        ["a numeric string", "19.99"],
        ["a boolean", true],
        ["an array", []],
    ])("toMinor and invoiceItemUnitPriceToWire refuse %s instead of coercing it", (_label, value) => {
        expect(() => toMinor(value as unknown as number, "major")).toThrow(TypeError);
        expect(() => toMinor(value as unknown as number, "minor")).toThrow(TypeError);
        expect(() => invoiceItemUnitPriceToWire(value as unknown as number)).toThrow(TypeError);
    });

    it.each([
        ["null", null],
        ["undefined", undefined],
        ["string", "19.99"],
        ["object", []],
    ])("names the helper and the %s it was given", (kind, value) => {
        const amount = value as unknown as number;
        expect(() => toMinor(amount, "minor")).toThrow(
            new TypeError(`toMinor: amount must be a number, got ${kind}`),
        );
        expect(() => invoiceItemUnitPriceToWire(amount)).toThrow(
            new TypeError(`invoiceItemUnitPriceToWire: amount must be a number, got ${kind}`),
        );
    });

    it("scales an amount written in exponent notation up, never down", () => {
        expect(() => toMinor(1e21, "major")).toThrow(/^toMinor: 1e\+23 is outside/);
        expect(() => invoiceItemUnitPriceToWire(1e21)).toThrow(
            /^invoiceItemUnitPriceToWire: 1e\+23 is outside/,
        );
    });

    it("keeps the RangeError contract for non-finite numbers", () => {
        expect(() => toMinor(Number.NaN, "major")).toThrow(RangeError);
        expect(() => toMinor(Number.POSITIVE_INFINITY, "minor")).toThrow(RangeError);
    });

    it("rounds invoice item unit prices symmetrically in both directions", () => {
        expect(invoiceItemUnitPriceFromWire(150)).toBe(2);
        expect(invoiceItemUnitPriceFromWire(-150)).toBe(-2);
        expect(invoiceItemUnitPriceToWire(12.345)).toBe(1235);
        expect(invoiceItemUnitPriceToWire(-12.345)).toBe(-1235);
        expect(invoiceItemUnitPriceToWire(1.005)).toBe(101);
    });
});
