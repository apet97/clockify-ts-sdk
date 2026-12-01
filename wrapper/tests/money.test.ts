import { describe, expect, it } from "vitest";

import {
    CLOCKIFY_AMOUNT_UNITS,
    INVOICE_ITEM_UNIT_PRICE_WIRE_SCALE,
    expenseAmountToWire,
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
        // 19.99 * 100 === 1998.9999999999998 in IEEE-754; a truncating
        // conversion would bill 1998. The single helper rounds correctly.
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

    // The pass-through used to skip the module's precision envelope entirely,
    // so a summed amount past 2^53 serialized to a silently rounded wire value
    // while every other money helper threw. Fractional majors stay legal --
    // integrality is the minor-unit rule, not the major-unit one.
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
        // Assert BOTH halves of the message: the calling context and the rule.
        // Checking only the context left the rule text free to be emptied
        // without any test noticing.
        expect(() => expenseAmountToWire(amount)).toThrow(/^expenseAmountToWire:/);
        expect(() => expenseAmountToWire(amount)).toThrow(
            /Clockify money fields must serialize to an exact wire amount\.$/,
        );
    });
});

describe("invoice item unitPrice wire scale", () => {
    it("is minor×100 (hundredths of a cent) on the wire", () => {
        expect(INVOICE_ITEM_UNIT_PRICE_WIRE_SCALE).toBe(100);
        // A $125.00 unit price is 12500 minor → 1_250_000 on the wire,
        // because Clockify computes amount = unitPrice × quantity / 100.
        expect(invoiceItemUnitPriceToWire(12500)).toBe(1_250_000);
        expect(invoiceItemUnitPriceFromWire(1_250_000)).toBe(12500);
    });

    it("round-trips a unit price through the wire scale", () => {
        expect(invoiceItemUnitPriceFromWire(invoiceItemUnitPriceToWire(500))).toBe(500);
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
        // Regression: any unit other than "minor" fell through to the major
        // branch, so toMinor(1999, "MINOR") returned 199900.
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
        // Regression: Math.round coerced these: null/""/[] -> 0 (a missing
        // amount silently became $0) and true -> 100.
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
