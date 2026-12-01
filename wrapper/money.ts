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

export const INVOICE_ITEM_UNIT_PRICE_WIRE_SCALE = 100;

export function invoiceItemUnitPriceToWire(minor: number): number {
    assertNumber(minor, "invoiceItemUnitPriceToWire");
    return assertSafeMinorUnits(roundHalfAwayFromZero(scaleByHundred(minor)), "invoiceItemUnitPriceToWire");
}

export function invoiceItemUnitPriceFromWire(wire: number): number {
    return roundHalfAwayFromZero(
        assertSafeMinorUnits(wire, "invoiceItemUnitPriceFromWire") / INVOICE_ITEM_UNIT_PRICE_WIRE_SCALE,
    );
}

export const CLOCKIFY_AMOUNT_UNITS = {
    invoice: "minor",
    invoicePayment: "minor",
    expenseAmount: "major",
    expenseTotal: "minor",
    rate: "minor",
} as const satisfies Record<string, AmountUnit>;
