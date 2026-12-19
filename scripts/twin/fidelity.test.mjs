import assert from "node:assert/strict";
import test from "node:test";
import { fidelity, render } from "./fidelity.mjs";

const group = (rows, matched, mismatched, reasons, same, extra = {}) => ({
    rows, http: rows, matched, mismatched, "not-comparable": rows - matched - mismatched, reasons, status: { same }, ...extra,
});

const report = () => ({
    fingerprint: "f".repeat(64),
    totals: group(10, 4, 4, { same: 4, unknown: 2, "missing-key": 2, "no-http": 1, "body-not-retained": 1 }, 6),
    pools: {
        historical: group(1, 0, 0, { "request-withheld": 1 }, 0, { sealed: false }),
        derive: group(6, 3, 2, {}, 4, { sealed: false }),
        heldOut: group(3, 1, 2, {}, 2, { sealed: true }),
    },
    families: {
        tags: group(5, 3, 1, { same: 3, "missing-key": 1 }, 4),
        projects: group(5, 1, 3, { same: 1, unknown: 2, "missing-key": 1 }, 2),
    },
    recordings: [{ file: "sealed-name-must-not-appear.json", rows: [] }],
});

test("the score counts only comparable exchanges and keeps unavailable evidence apart", () => {
    const result = fidelity(report());
    assert.equal(result.score, 0.5);
    assert.deepEqual(result.exchanges, { recorded: 10, http: 10, dispatched: 9, compared: 8, matched: 4, mismatched: 4, unavailable: 2 });
    assert.deepEqual(result.unavailable, { "no-http": 1, "body-not-retained": 1 });
    assert.deepEqual(Object.keys(result.mismatches), ["unknown", "missing-key"]);
    assert.equal(result.coverage.abstained, 2);
    assert.deepEqual(result.topFamilies.map(row => row.family), ["projects", "tags"]);
    assert.deepEqual(result.topFamilies[0].reasons, [["unknown", 2], ["missing-key", 1]]);
});

test("the report shows sealed pools as counts and never names a recording", () => {
    const text = render(fidelity(report()));
    assert.match(text, /Fidelity score: 50\.00%/);
    assert.match(text, /\| heldOut \(sealed\) \| 3 \| 1 \| 2 \|/);
    assert.doesNotMatch(text, /sealed-name-must-not-appear/);
    assert.doesNotMatch(JSON.stringify(fidelity(report())), /sealed-name-must-not-appear/);
});

test("a planted regression lowers the score", () => {
    const worse = report();
    worse.totals.matched = 2;
    worse.totals.mismatched = 6;
    assert.ok(fidelity(worse).score < fidelity(report()).score);
});
