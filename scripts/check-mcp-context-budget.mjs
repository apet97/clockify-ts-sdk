// The gate measures the live built server. The historical receipt is used only
// by the mutation-style unit fixtures and for human-readable comparisons.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export function checkBudget(result, limits) {
    const finite = (n, label) => assert.ok(Number.isFinite(n) && n >= 0, label + " missing or invalid");
    const ceiling = (n, max, label) => {
        finite(n, label);
        finite(max, label + " ceiling");
        assert.ok(n <= max, `${label}: ${n} exceeds ${max}`);
    };
    const expected = new Set();
    for (const era of ["2025-11-25", "2026-07-28"])
        for (const transport of ["stdio", "http"]) {
            for (const surface of ["lean", "lean,reports", "full"])
                expected.add([era, transport, surface].join("/"));
        }
    for (const row of result.rows) {
        const key = [row.era, row.transport, row.surface].join("/");
        assert.ok(expected.delete(key), "Unexpected or duplicate " + key);
        const limit = limits.surfaces[row.surface];
        assert.ok(row.samples >= 9, key + " latency sample count");
        assert.equal(row.toolCount, limit.tools, key + " tool count");
        ceiling(row.model.proxyTokens, limit.proxyTokens, key + " model tokens");
        ceiling(row.model.bytes, limit.modelBytes, key + " model bytes");
        ceiling(row.wireBytes, limit.wireBytes, key + " wire bytes");
        ceiling(row.listMs.min, limit.listMinMs, key + " min latency ms");
        assert.equal(row.top10.length, 10, key + " heaviest tools");
        for (const tool of row.top10)
            ceiling(tool.proxyTokens, limit.toolProxyTokens, key + " " + tool.name);
    }
    assert.equal(expected.size, 0, "Missing transport/era/surface");
    for (const [split, floors] of Object.entries(limits.selection)) {
        const scored = result.selection[split];
        assert.ok(scored.tasks >= floors.tasks, split + " selection count");
        for (const metric of ["recall1", "recall3", "recall5", "mrr"]) {
            finite(scored[metric], split + " " + metric);
            assert.ok(
                scored[metric] >= floors[metric],
                `${split} ${metric}: ${scored[metric]} below ${floors[metric]}`,
            );
        }
    }
    for (const [surface, budgets] of Object.entries(limits.workflows)) {
        const actual = result.workflows[surface];
        assert.deepEqual(
            actual.map((row) => row.job).sort(),
            Object.keys(budgets).sort(),
            surface + " workflow inventory",
        );
        for (const row of actual) {
            ceiling(
                row.roundTrips,
                budgets[row.job].roundTrips,
                surface + " " + row.job + " round trips",
            );
            ceiling(
                row.discoveryProxyTokens,
                budgets[row.job].discoveryProxyTokens,
                surface + " " + row.job + " discovery tokens",
            );
        }
    }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const limits = JSON.parse(
        await readFile(new URL("../docs/mcp-context-budget.json", import.meta.url)),
    );
    const { benchmark } = await import("../mcp/scripts/context-benchmark.mjs");
    checkBudget(await benchmark(), limits);
    console.log(
        "MCP context budget passed: 12 transport profiles, both selection splits, 27 workflow runs.",
    );
}
