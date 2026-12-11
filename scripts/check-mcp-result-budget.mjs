import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** The largest content[0].text, in bytes, that one call of each tool returned across the receipt's runs. */
export function largestResults(receipt) {
    const largest = new Map();
    for (const run of receipt.runs) {
        for (const { tool, textBytes } of run.metrics.calls) {
            assert.ok(Number.isFinite(textBytes) && textBytes >= 0, `${run.id} ${run.surface} ${tool}: result size missing`);
            largest.set(tool, Math.max(largest.get(tool) ?? 0, textBytes));
        }
    }
    return largest;
}

export function checkResultBudget(receipt, limits) {
    const largest = largestResults(receipt);
    assert.ok(largest.size > 0, "The receipt has no tool calls");
    for (const [tool, bytes] of largest) {
        const max = limits.tools[tool];
        assert.ok(Number.isFinite(max), `${tool} has no result ceiling in scripts/contracts/mcp-result-budget.json`);
        assert.ok(bytes <= max, `${tool}: a ${bytes}-byte result exceeds its ${max}-byte ceiling`);
    }
    return largest;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const receiptPath = process.argv[2] ?? "output/agent-qualification/receipt.json";
    const limits = JSON.parse(await readFile(new URL("contracts/mcp-result-budget.json", import.meta.url)));
    const largest = checkResultBudget(JSON.parse(await readFile(receiptPath)), limits);
    console.log(`MCP result budget passed: ${largest.size} tools within their ceilings.`);
}
