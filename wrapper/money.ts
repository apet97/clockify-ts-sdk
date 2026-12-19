import { money as moneyPolicy } from "./generated/behavior-policy.js";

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

// Shifts the decimal point for a power-of-ten factor, so 1.15 × 100 is 115 and not 114.99999999999999.
function scaleBy(value: number, factor: number): number {
    const digits = Math.log10(factor);
    const text = String(value);
    return text.includes("e") || !Number.isInteger(digits) ? value * factor : Number(`${text}e${digits}`);
}

function scaleByHundred(value: number): number {
    return scaleBy(value, 100);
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

// The wire scales are the behaviour model's: addInvoiceItem.scale.quantity and addInvoiceItem.scale.unitPrice.
const MAX_WIRE_QUANTITY = 2 ** 46 * moneyPolicy.invoiceQuantity;

function assertWireQuantity(value: number, context: string): number {
    if (!Number.isInteger(value) || Math.abs(value) > MAX_WIRE_QUANTITY) {
        throw new RangeError(
            `${context}: quantity ${value} on the wire is outside the exact envelope (±${MAX_WIRE_QUANTITY}); ` +
                "Clockify sends and stores an invoice item quantity as a whole number of hundredths.",
        );
    }
    return value;
}

type RescaledQuantity<Item> = { [Key in keyof Item]: Key extends "quantity" ? number : Item[Key] };

/**
 * Encodes an invoice item for the wire: the quantity (units or hours, 1.5 for an hour and a half) is sent ×100 and
 * rounded to an integer, the unit price (minor units) is sent unchanged. Other fields are kept. Both scales come from
 * the behaviour model (policies `money.invoiceQuantity` and `money.invoiceUnitPrice`, claims
 * `addInvoiceItem.scale.*`): a 1.5-hour entry at hourly rate 5000 imports as quantity 150, unit price 5000, and Clockify
 * computes amount = quantity × unitPrice / 100. Throws a RangeError for a unit price that is not
 * whole minor units or a quantity past 2^46 in magnitude.
 */
export function invoiceItemToWire<Item extends InvoiceItemAmounts>(item: Item): RescaledQuantity<Item> {
    assertNumber(item.quantity, "invoiceItemToWire");
    assertNumber(item.unitPrice, "invoiceItemToWire");
    const quantity = assertWireQuantity(roundHalfAwayFromZero(scaleBy(item.quantity, moneyPolicy.invoiceQuantity)), "invoiceItemToWire");
    const minor = assertSafeMinorUnits(item.unitPrice, "invoiceItemToWire");
    const unitPrice = assertSafeMinorUnits(minor * moneyPolicy.invoiceUnitPrice, "invoiceItemToWire");
    return { ...item, quantity, unitPrice } as RescaledQuantity<Item>;
}

/**
 * Reads an invoice item from the wire back in units (quantity ÷ 100) and minor units (unit price unchanged). Throws a
 * RangeError for a wire quantity past 2^46 × 100 in magnitude, which units cannot always hold exactly:
 * 9007199254740991 ÷ 100 is the same number as 90071992547409.9, which goes back as 9007199254740990.
 */
export function invoiceItemFromWire<Item extends InvoiceItemAmounts>(wire: Item): RescaledQuantity<Item> {
    const quantity = assertWireQuantity(wire.quantity, "invoiceItemFromWire") / moneyPolicy.invoiceQuantity;
    const unitPrice = assertSafeMinorUnits(wire.unitPrice, "invoiceItemFromWire") / moneyPolicy.invoiceUnitPrice;
    return { ...wire, quantity, unitPrice } as RescaledQuantity<Item>;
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
