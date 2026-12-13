import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { durationSeconds, parseDuration, roundDuration, type DurationSeconds } from "../internal/domain-duration.js";
import { workInterval } from "../internal/intent-time.js";

const max = Number.MAX_SAFE_INTEGER;
const seconds = fc.integer({ min: 0, max });
const options = { seed: 20_261_213, numRuns: 500 };

describe("duration values", () => {
    it("recovers an exact second count from equivalent human and ISO representations", () => {
        fc.assert(fc.property(seconds, (value) => {
            const whole = BigInt(value);
            const hours = Number(whole / 3600n);
            const minutes = Number(whole / 60n % 60n);
            const rest = Number(whole % 60n);
            const days = Number(whole / 86400n);
            expect(parseDuration(`PT${hours}H${minutes}M${rest}S`)).toBe(value);
            expect(parseDuration(`${days}d ${hours % 24}h ${minutes}m ${rest}s`)).toBe(value);
            expect(parseDuration(value)).toBe(value);
        }), options);
    });

    it("accepts a fractional component only when it resolves to whole seconds", () => {
        fc.assert(fc.property(fc.integer({ min: 0, max: 999 }), (part) => {
            const text = `PT0.${String(part).padStart(3, "0")}H`;
            // Five thousandths of an hour are exactly 18 seconds.
            if (part % 5 === 0) expect(parseDuration(text)).toBe(part / 5 * 18);
            else expect(() => parseDuration(text)).toThrow(RangeError);
        }), options);
    });

    it("accepts explicit zero totals and preserves the positive work interval rule", () => {
        for (const value of [0, -0, "0s", "0h 0m", "pt0.000000000s", "PT0H0M0S"]) {
            expect(parseDuration(value)).toBe(0);
            expect(() => workInterval({ duration: value })).toThrow(RangeError);
        }
        expect(durationSeconds(-0)).toBe(0);
        expect(parseDuration(" 1.5 h ")).toBe(5400);
        expect(parseDuration("9007199254740991s")).toBe(max);
    });

    it("rejects input that is incomplete, unordered, ambiguous or outside exact seconds", () => {
        for (const invalid of ["", " ", "pt", "0", "0.0", "0.5s", "-0s", "PT1D", "1s 2m", "0h0h", "1.5h0s",
            "1h text", "PT1H 2M", "0.0000000000h", "9007199254740991.1s", "9007199254740992s"]) {
            expect(() => parseDuration(invalid)).toThrow(RangeError);
        }
        for (const invalid of [-1, 0.5, NaN, -Infinity, Infinity, max + 1]) {
            expect(() => parseDuration(invalid)).toThrow(RangeError);
            expect(() => durationSeconds(invalid)).toThrow(RangeError);
        }
        for (const invalid of [null, undefined, 1n, false, ["1h"], { toString: () => "1h" }]) {
            expect(() => parseDuration(invalid)).toThrow(TypeError);
        }
        expect(() => durationSeconds("1s" as unknown as number)).toThrow(TypeError);
    });
});

describe("duration rounding", () => {
    it("agrees with exact integer quotients for all modes and rejects overflowing multiples", () => {
        fc.assert(fc.property(seconds, fc.integer({ min: 1, max }), (value, step) => {
            const n = BigInt(value), d = BigInt(step);
            const expected = {
                down: n / d * d,
                nearest: (2n * n + d) / (2n * d) * d,
                up: (n + d - 1n) / d * d,
            };
            for (const mode of ["nearest", "down", "up"] as const) {
                const rounded = () => roundDuration(durationSeconds(value), durationSeconds(step), mode);
                if (expected[mode] > BigInt(max)) expect(rounded).toThrow(RangeError);
                else expect(rounded()).toBe(Number(expected[mode]));
            }
        }), options);
    });

    it("rounds midpoint ties up and preserves exact multiples and near-boundary remainders", () => {
        const step = parseDuration("15m");
        expect(roundDuration(durationSeconds(449), step)).toBe(0);
        expect(roundDuration(durationSeconds(450), step)).toBe(900);
        expect(roundDuration(durationSeconds(1350), step)).toBe(1800);
        expect(roundDuration(step, step, "up")).toBe(900);
        expect(roundDuration(durationSeconds(0), step, "up")).toBe(0);
        expect(roundDuration(durationSeconds(max), durationSeconds(3))).toBe(max - 1);
        expect(() => roundDuration(durationSeconds(max), durationSeconds(2))).toThrow(RangeError);
    });

    it("revalidates JavaScript inputs, including the mode when no rounding is necessary", () => {
        const one = durationSeconds(1);
        for (const invalid of [-1, 0.5, Infinity, NaN, max + 1, "1", null]) {
            expect(() => roundDuration(invalid as DurationSeconds, one)).toThrow();
            expect(() => roundDuration(one, invalid as DurationSeconds)).toThrow();
        }
        expect(() => roundDuration(one, durationSeconds(0))).toThrow(RangeError);
        expect(() => roundDuration(one, one, "floor" as "down")).toThrow(TypeError);
    });
});
