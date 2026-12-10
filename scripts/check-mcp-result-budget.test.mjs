import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { checkResultBudget, largestResults } from "./check-mcp-result-budget.mjs";

const limits = JSON.parse(readFileSync(new URL("contracts/mcp-result-budget.json", import.meta.url)));

/** A receipt whose largest result per tool is exactly at its ceiling. */
function atLimits() {
    const calls = Object.entries(limits.tools).map(([tool, max]) => ({ tool, kind: "call", textBytes: max }));
    return { runs: [{ id: "A", surface: "lean", metrics: { calls } }, { id: "B", surface: "full", metrics: { calls: calls.map((call) => ({ ...call, textBytes: 1 })) } }] };
}

test("accepts a corpus whose largest results sit at their ceilings", () => {
    checkResultBudget(atLimits(), limits);
});

test("keeps the largest result of each tool across runs", () => {
    const receipt = atLimits();
    receipt.runs[1].metrics.calls.push({ tool: "clockify_status", kind: "follow", textBytes: 7 });
    assert.equal(largestResults(receipt).get("clockify_status"), limits.tools.clockify_status);
});

for (const [name, regress] of [
    ["a result above its ceiling", (r) => r.runs[1].metrics.calls[0].textBytes = limits.tools[r.runs[1].metrics.calls[0].tool] + 1],
    ["a tool with no ceiling", (r) => r.runs[0].metrics.calls.push({ tool: "clockify_new_tool", kind: "call", textBytes: 1 })],
    ["a call without a size", (r) => delete r.runs[0].metrics.calls[0].textBytes],
    ["an empty corpus", (r) => (r.runs = [])],
]) {
    test("rejects " + name, () => {
        const receipt = atLimits();
        regress(receipt);
        assert.throws(() => checkResultBudget(receipt, limits), assert.AssertionError);
    });
}
