import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
    majorToMinor, majorUnits, minorToMajor, minorUnits, parseMajorUnits, parseMinorUnits,
    reportedMinorUnits, roundMinorUnits,
} from "../domain.js";

describe("branded money", () => {
    it("preserves signed integer amounts across parsing and every available cent round trip", () => {
        fc.assert(fc.property(fc.maxSafeInteger(), cents => {
            const amount = minorUnits(cents);
            expect(parseMinorUnits(String(cents))).toBe(cents);
            expect(parseMinorUnits(cents)).toBe(cents);
            let major;
            try {
                major = minorToMajor(amount);
            } catch (error) {
                expect(error).toBeInstanceOf(RangeError);
                expect(Math.abs(cents)).toBeGreaterThan(2 ** 46 * 100);
                return;
            }
            expect(majorToMinor(major)).toBe(cents);
            expect(majorToMinor(parseMajorUnits(String(major)))).toBe(cents);
        }), { numRuns: 1_000 });
    });

    it("rounds decimal millionths and exact half-cent ties using an independent integer oracle", () => {
        const base = fc.integer({ min: -1_000_000_000, max: 1_000_000_000 });
        const millionths = fc.oneof(base, base.map(n => n * 10_000 + 5_000));
        fc.assert(fc.property(millionths, n => {
            const digits = String(Math.abs(n)).padStart(7, "0");
            const text = (n < 0 ? "-" : "") + digits.slice(0, -6) + "." + digits.slice(-6);
            const expected = Number((BigInt(n) + (n < 0 ? -5_000n : 5_000n)) / 10_000n);
            expect(parseMajorUnits(text)).toBe(n / 1_000_000);
            expect(majorToMinor(parseMajorUnits(text))).toBe(expected);
            expect(majorToMinor(majorUnits(n / 1_000_000))).toBe(expected);
        }), { numRuns: 1_000 });
    });

    it("keeps fractional reports intact until explicit symmetric rounding", () => {
        const reported = reportedMinorUnits(40055.555555555555);
        expect(reported).toBe(40055.555555555555);
        expect(roundMinorUnits(reported)).toBe(40056);
        expect(() => minorUnits(40055.555555555555)).toThrow(RangeError);
        fc.assert(fc.property(fc.integer(), twice => {
            const amount = reportedMinorUnits(twice / 2);
            expect(amount).toBe(twice / 2);
            expect(roundMinorUnits(amount)).toBe(Math.trunc((twice + Math.sign(twice)) / 2));
        }));
    });

    it("accepts exact decimal strings with trailing zeros, including tiny values and signed zero", () => {
        expect(parseMajorUnits("-19.9900")).toBe(-19.99);
        expect(parseMajorUnits("1.000")).toBe(1);
        expect(parseMajorUnits("-0.000000012300")).toBe(-1.23e-8);
        expect(parseMajorUnits(0.005)).toBe(0.005);
        expect(parseMajorUnits("-0.000")).toBe(0);
        expect(parseMinorUnits("-0")).toBe(0);
        expect(roundMinorUnits(reportedMinorUnits(-0.1))).toBe(0);
    });

    it("refuses decimal precision loss, half-cent drift and unsafe conversions at the upper limit", () => {
        for (const sign of ["", "-"]) {
            expect(() => parseMajorUnits(sign + "90071992547409.91")).toThrow(RangeError);
            expect(() => parseMajorUnits(sign + "1.0049999999999999999999")).toThrow(RangeError);
            expect(() => parseMajorUnits(sign + "0." + "0".repeat(400) + "1")).toThrow(RangeError);
            expect(() => parseMajorUnits(sign + "0.024999999999999998")).toThrow(RangeError);
            expect(() => parseMajorUnits(sign + "90071992547410")).toThrow(RangeError);
            expect(() => parseMinorUnits(sign + "9007199254740992")).toThrow(RangeError);
            const max = parseMinorUnits(sign + "9007199254740991");
            expect(Math.abs(max)).toBe(Number.MAX_SAFE_INTEGER);
            expect(() => minorToMajor(max)).toThrow(RangeError);
        }
    });

    it("rejects unsafe numbers and non-decimal syntax without implicit coercion", () => {
        for (const value of [Infinity, -Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1]) {
            expect(() => parseMinorUnits(value)).toThrow(RangeError);
            expect(() => parseMajorUnits(value)).toThrow(RangeError);
            expect(() => reportedMinorUnits(value)).toThrow(RangeError);
        }
        for (const value of [true, null, undefined, [], {}, "", "+1", " 1", "1 ", "00", "1e2", "0x10", "1.", ".5", "1,00"]) {
            expect(() => parseMinorUnits(value)).toThrow(TypeError);
            expect(() => parseMajorUnits(value)).toThrow(TypeError);
        }
        expect(() => parseMinorUnits("1.0")).toThrow(TypeError);
        expect(() => parseMinorUnits(0.5)).toThrow(RangeError);
        expect(() => majorUnits("10" as unknown as number)).toThrow(TypeError);
    });
});
