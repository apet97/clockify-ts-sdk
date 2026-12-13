import { toMajor, toMinor } from "../money.js";

import type { UnbrandedNumber, Unit } from "./domain-brand.js";

export type MinorUnits = Unit<"minor">;
export type MajorUnits = Unit<"major">;
/** Reports can include fractions of a minor unit. Keep these until the caller chooses to round. */
export type ReportedMinorUnits = MinorUnits | Unit<"fractional-minor">;

function numeric(value: unknown): number {
    if (typeof value !== "number") throw new TypeError("Expected a numeric amount.");
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
        throw new RangeError("Amount exceeds the safe numeric range.");
    }
    return value;
}

export function minorUnits(value: UnbrandedNumber): MinorUnits {
    const amount = numeric(value);
    if (!Number.isInteger(amount)) throw new RangeError("Minor units must be a whole number.");
    return (amount + 0) as MinorUnits;
}

export function reportedMinorUnits(value: UnbrandedNumber): ReportedMinorUnits {
    return numeric(value) as ReportedMinorUnits;
}

export function roundMinorUnits(value: ReportedMinorUnits): MinorUnits {
    return toMinor(value, "minor") as MinorUnits;
}

// A second check on the original decimal catches values just below a half cent that
// become an exact tie during scaling (e.g. 0.024999999999999998 × 100 becomes 2.5).
function checkedMinor(value: number): MinorUnits {
    const minor = toMinor(value, "major");
    const [whole = "0", fraction = ""] = magnitude(value).split(".");
    if (fraction.length > 2) {
        const floor = Number(whole + fraction.slice(0, 2));
        if (Math.abs(minor) !== floor + Number(fraction.charAt(2) >= "5")) {
            throw new RangeError("Major units lose precision at the half-cent boundary.");
        }
    }
    return minor as MinorUnits;
}

/** Validate the amount and its eventual conversion without rounding the stored major units. */
export function majorUnits(value: UnbrandedNumber): MajorUnits {
    const amount = numeric(value);
    checkedMinor(amount);
    return (amount + 0) as MajorUnits;
}

export function majorToMinor(value: MajorUnits): MinorUnits {
    return checkedMinor(value);
}

export function minorToMajor(value: MinorUnits): MajorUnits {
    const major = toMajor(value);
    if (checkedMinor(major) !== value) throw new RangeError("Converting to major units would lose a cent.");
    return (major + 0) as MajorUnits;
}

/** Parse a safe integer or a signed base-ten integer string. */
export function parseMinorUnits(value: unknown): MinorUnits {
    if (typeof value === "number") return minorUnits(value);
    if (typeof value !== "string" || !/^-?(?:0|[1-9]\d*)$/u.test(value)) {
        throw new TypeError("Expected a base-ten integer amount.");
    }
    return minorUnits(Number(value));
}

// Tiny numbers use scientific notation in String(number). Expand those exponents
// for comparison with incoming decimal text, without rounding to a fixed precision.
function magnitude(value: number): string {
    const [digits = "", exponent] = String(Math.abs(value)).split("e-");
    if (!exponent) return digits;
    return "0." + "0".repeat(Number(exponent) - 1) + digits.replace(".", "");
}

/** Parse signed decimal text only if its digits survive conversion to a JavaScript number. */
export function parseMajorUnits(value: unknown): MajorUnits {
    if (typeof value === "number") return majorUnits(value);
    if (typeof value !== "string" || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) {
        throw new TypeError("Expected a base-ten decimal amount.");
    }
    const amount = majorUnits(Number(value));
    const text = value.startsWith("-") ? value.slice(1) : value;
    const decimal = magnitude(amount);
    const prefix = decimal.includes(".") ? decimal : decimal + ".";
    if (text !== decimal && !(text.startsWith(prefix) && /^0+$/u.test(text.slice(prefix.length)))) {
        throw new RangeError("Decimal amount cannot be preserved as a number.");
    }
    return amount;
}
