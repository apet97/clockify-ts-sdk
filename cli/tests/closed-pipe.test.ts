import { describe, expect, it } from "vitest";

import { isClosedPipeError } from "../src/closed-pipe.js";

describe("isClosedPipeError", () => {
    it.each(["EPIPE", "ENOTCONN"])("treats %s from a closed reader as a clean exit", (code) => {
        expect(isClosedPipeError(Object.assign(new Error("write failed"), { code }))).toBe(true);
    });

    it.each([["EACCES"], ["ENOSPC"], [undefined]])("rethrows any other stream error (%s)", (code) => {
        expect(isClosedPipeError(Object.assign(new Error("write failed"), { code }))).toBe(false);
        expect(isClosedPipeError(null)).toBe(false);
    });
});
