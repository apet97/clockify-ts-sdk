export type AmountUnit = "minor" | "major";

function assertSafeMinorUnits(value: number, context: string): number {
    if (!Number.isSafeInteger(value)) {
        throw new RangeError(
            `${context}: ${value} is outside the exact-integer envelope (±${Number.MAX_SAFE_INTEGER}); ` +
                "Clockify money fields must fit an exact integer number of minor units.",
        );
    }
    return value;
}

function assertNumber(value: unknown, context: string): asserts value is number {
    if (typeof value !== "number") {
        throw new TypeError(`${context}: amount must be a number, got ${value === null ? "null" : typeof value}`);
    }
}

function roundHalfAwayFromZero(value: number): number {
    return Math.sign(value) * Math.round(Math.abs(value)) + 0;
}

function scaleByHundred(value: number): number {
    const text = String(value);
    return text.includes("e") ? value * 100 : Number(`${text}e2`);
}

export function toMinor(amount: number, unit: AmountUnit): number {
    assertNumber(amount, "toMinor");
    const requestedUnit: unknown = unit;
    if (requestedUnit !== "minor" && requestedUnit !== "major") {
        throw new TypeError('toMinor: unit must be "minor" or "major"');
    }
    const minor = roundHalfAwayFromZero(unit === "minor" ? amount : scaleByHundred(amount));
    return assertSafeMinorUnits(minor, "toMinor");
}

export function toMajor(minor: number): number {
    return assertSafeMinorUnits(minor, "toMajor") / 100;
}

function assertSafeMajorAmount(value: number, context: string): number {
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
        throw new RangeError(
            `${context}: ${value} is outside the exact-integer envelope (±${Number.MAX_SAFE_INTEGER}); ` +
                "Clockify money fields must serialize to an exact wire amount.",
        );
    }
    return value;
}

export function expenseAmountToWire(major: number): number {
    return assertSafeMajorAmount(major, "expenseAmountToWire");
}

/** The quantity and unit price of an invoice item: the quantity in units or hours, the unit price in minor units. */
export interface InvoiceItemAmounts {
    quantity: number;
    unitPrice: number;
}

// Up to 2^46 × 100 in magnitude, every whole number of hundredths survives the ÷100 to units and the ×100 back. Past
// it some do not: 9007199254740991 ÷ 100 is the same number as 90071992547409.9, which goes back as 9007199254740990.
const MAX_WIRE_QUANTITY = 2 ** 46 * 100;

function assertWireQuantity(value: number, context: string): number {
    if (!Number.isInteger(value) || Math.abs(value) > MAX_WIRE_QUANTITY) {
        throw new RangeError(
            `${context}: quantity ${value} on the wire is outside the exact envelope (±${MAX_WIRE_QUANTITY}); ` +
                "Clockify sends and stores an invoice item quantity as a whole number of hundredths.",
        );
    }
    return value;
}

/** An invoice item whose quantity was rescaled: the quantity is a number, every other field keeps its type. */
type RescaledQuantity<Item> = { [Key in keyof Item]: Key extends "quantity" ? number : Item[Key] };

/**
 * Encodes an invoice item for the wire: the quantity (units or hours, 1.5 for an hour and a half) is sent ×100 and
 * rounded to an integer, the unit price (minor units) is sent unchanged. Other fields are kept. Measured on
 * 2026-12-10: `{quantity: 100, unitPrice: 5000}` prints QUANTITY 1.00, UNIT PRICE 50.00 and AMOUNT 50.00 on the
 * invoice, and Clockify computes amount = quantity × unitPrice / 100. Throws a RangeError for a unit price that is not
 * whole minor units or a quantity past 2^46 in magnitude.
 */
export function invoiceItemToWire<Item extends InvoiceItemAmounts>(item: Item): RescaledQuantity<Item> {
    assertNumber(item.quantity, "invoiceItemToWire");
    assertNumber(item.unitPrice, "invoiceItemToWire");
    const quantity = assertWireQuantity(roundHalfAwayFromZero(scaleByHundred(item.quantity)), "invoiceItemToWire");
    assertSafeMinorUnits(item.unitPrice, "invoiceItemToWire");
    return { ...item, quantity } as RescaledQuantity<Item>;
}

/**
 * Reads an invoice item from the wire back in units (quantity ÷ 100) and minor units (unit price unchanged). Throws a
 * RangeError for a wire quantity past 2^46 × 100 in magnitude, which units cannot always hold exactly.
 */
export function invoiceItemFromWire<Item extends InvoiceItemAmounts>(wire: Item): RescaledQuantity<Item> {
    const quantity = assertWireQuantity(wire.quantity, "invoiceItemFromWire") / 100;
    assertSafeMinorUnits(wire.unitPrice, "invoiceItemFromWire");
    return { ...wire, quantity } as RescaledQuantity<Item>;
}

/**
 * @deprecated Use `invoiceItemToWire`. Measured on 2026-12-10, Clockify reads an item's `unitPrice` in plain minor
 * units and its `quantity` ×100. This scale is kept for callers that send the quantity unscaled: the amount stays
 * right, but the invoice prints 3 × 50.00 as 0.03 × 5,000.00.
 */
export const INVOICE_ITEM_UNIT_PRICE_WIRE_SCALE = 100;

/**
 * @deprecated Use `invoiceItemToWire`, which sends the quantity ×100 and the unit price unchanged. This helper
 * multiplies the unit price by 100; with an unscaled quantity the amount is right, but the invoice prints 3 × 50.00
 * as 0.03 × 5,000.00 (measured 2026-12-10).
 */
export function invoiceItemUnitPriceToWire(minor: number): number {
    assertNumber(minor, "invoiceItemUnitPriceToWire");
    return assertSafeMinorUnits(roundHalfAwayFromZero(scaleByHundred(minor)), "invoiceItemUnitPriceToWire");
}

/**
 * @deprecated Use `invoiceItemFromWire`. Clockify returns an item's `unitPrice` in minor units already (measured
 * 2026-12-10), so this helper reads it 100 times too small.
 */
export function invoiceItemUnitPriceFromWire(wire: number): number {
    return roundHalfAwayFromZero(
        assertSafeMinorUnits(wire, "invoiceItemUnitPriceFromWire") / 100,
    );
}

export const CLOCKIFY_AMOUNT_UNITS = {
    invoice: "minor",
    invoicePayment: "minor",
    expenseAmount: "major",
    expenseTotal: "minor",
    rate: "minor",
} as const satisfies Record<string, AmountUnit>;
