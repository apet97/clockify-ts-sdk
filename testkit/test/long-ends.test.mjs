import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";

import { tsImport } from "tsx/esm/api";

import { stamp, storedName } from "../emulator-values.mjs";

const LONG = 100_000;

/** The same texts in each run: up to 12 characters of the alphabet. */
function shortTexts(alphabet, count = 500) {
    let seed = 7;
    const next = limit => (seed = (seed * 48_271) % 2_147_483_647) % limit;
    return Array.from({ length: count }, () => Array.from({ length: next(13) }, () => alphabet[next(alphabet.length)]).join(""));
}

function milliseconds(run) {
    const start = performance.now();
    run();
    return performance.now() - start;
}

test("a long run of spaces in a name takes linear time, and short names are stored as before and as the SDK reads them", async () => {
    assert.ok(milliseconds(() => storedName("a" + "\u00a0".repeat(LONG) + "b")) < 500);
    const before = name => name.replace(/[^\S\u00a0\u2007\u202f\ufeff]+/gu, " ").replace(/\u00a0/gu, " ").replace(/^ +| +$/gu, "");
    const names = shortTexts([" ", "\u00a0", "\u202f", "\u2007", "\ufeff", "\t", "\n", "a", "é"]);
    assert.deepEqual(names.map(storedName), names.map(before));
    // The SDK has a copy of this rule, because the twin is no part of it.
    const sdk = await tsImport("../../wrapper/internal/name-key.ts", import.meta.url);
    assert.deepEqual(names.map(storedName), names.map(sdk.storedName));
});

test("a long run of zeros in a time takes linear time, and short times are written as before", () => {
    const time = digits => "2026-12-01T08:00:00.120" + digits + "Z";
    assert.ok(milliseconds(() => stamp(time("0".repeat(LONG) + "1"))) < 500);
    const before = digits => ("120" + digits).padEnd(9, "0").replace(/(?:000)+$/, "");
    const digits = shortTexts(["0", "0", "0", "4"]);
    assert.deepEqual(digits.map(text => stamp(time(text))), digits.map(text => "2026-12-01T08:00:00." + before(text) + "Z"));
    assert.equal(stamp("2026-12-01T08:00:00Z"), "2026-12-01T08:00:00Z");
});
