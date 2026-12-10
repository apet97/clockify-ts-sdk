import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkBudget } from "./check-mcp-context-budget.mjs";

const load = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url)));
const limits = load("scripts/contracts/mcp-context-budget.json");

/** A measurement that is exactly at every limit. */
function atLimits() {
    const rows = ["2025-11-25", "2026-07-28"].flatMap((era) =>
        ["stdio", "http"].flatMap((transport) =>
            Object.entries(limits.surfaces).map(([surface, limit]) => ({
                era,
                transport,
                surface,
                toolCount: limit.tools,
                model: { proxyTokens: limit.proxyTokens, bytes: limit.modelBytes },
                wireBytes: limit.wireBytes,
                listMs: { min: 10_000, median: 20_000 },
                top10: Array.from({ length: 10 }, () => ({ name: "tool", proxyTokens: limit.toolProxyTokens })),
            })),
        ),
    );
    const workflows = Object.entries(limits.workflows).map(([surface, budgets]) => [
        surface,
        Object.entries(budgets).map(([job, budget]) => ({ job, ...budget })),
    ]);
    const responseSize = Object.fromEntries(
        Object.entries(limits.searchResultP95ProxyTokens).map(([limit, p95]) => [limit, { proxyTokens: { p95 } }]),
    );
    const selection = Object.fromEntries(
        Object.entries(limits.selection).map(([split, floors]) => [split, { ...floors, responseSize }]),
    );
    return structuredClone({ rows, selection, workflows: Object.fromEntries(workflows) });
}

test("accepts a measurement at every limit, however slow the machine is", () => {
    checkBudget(atLimits(), limits);
});

const below = (scores, metric) => (scores[metric] -= 0.001);
for (const [name, regress] of [
    ["missing transport", (r) => r.rows.pop()],
    ["duplicated transport", (r) => r.rows.push(r.rows[0])],
    ["unknown surface", (r) => (r.rows[0].surface = "other")],
    ["tool count", (r) => r.rows[0].toolCount--],
    ["definition tokens", (r) => r.rows[0].model.proxyTokens++],
    ["missing definition tokens", (r) => delete r.rows[0].model.proxyTokens],
    ["definition bytes", (r) => r.rows[0].model.bytes++],
    ["wire bytes", (r) => r.rows[0].wireBytes++],
    ["per-tool ceiling", (r) => r.rows[0].top10[9].proxyTokens++],
    ["missing heavy tool", (r) => r.rows[0].top10.pop()],
    ["selection count", (r) => r.selection.heldOut.tasks--],
    ["missing recall", (r) => delete r.selection.heldOut.recall1],
    ["actual default recall", (r) => below(r.selection.heldOut, "recallDefault")],
    ["recall of three", (r) => below(r.selection.heldOut, "recall3")],
    ["held-out recall", (r) => below(r.selection.heldOut, "recall5")],
    ["development recall", (r) => below(r.selection.development, "recall5")],
    ["reciprocal rank", (r) => below(r.selection.development, "mrr")],
    ["search result size", (r) => r.selection.heldOut.responseSize[5].proxyTokens.p95++],
    ["missing search result size", (r) => delete r.selection.development.responseSize[3]],
    ["missing workflow", (r) => r.workflows.lean.pop()],
    ["discovery overhead", (r) => r.workflows.lean[0].discoveryProxyTokens++],
    ["unexpected round trip", (r) => r.workflows.full[0].roundTrips++],
]) {
    test("rejects " + name, () => {
        const result = atLimits();
        regress(result);
        assert.throws(() => checkBudget(result, limits), assert.AssertionError);
    });
}

test("the packaged listing cache contains the exact live schema contract for every tool", () => {
    const built = JSON.parse(
        readFileSync(new URL("../mcp/dist/generated/tool-inputs.json", import.meta.url)),
    );
    const expected = Object.fromEntries(
        load("spec/surface/mcp-tool-schemas.json").tools.map(({ name, inputSchema }) => [name, inputSchema]),
    );
    assert.deepEqual(built, expected);
});

test("source fallback and built cache produce byte-identical full listings", async () => {
    const { stdio, initialize, legacy, modern, rpc } = await import("../mcp/scripts/benchmark-transport.mjs");
    const entry = fileURLToPath(new URL("../mcp/src/index.ts", import.meta.url));
    const env = { CLOCKIFY_MCP_TOOLS: "full" };
    for (const era of [legacy, modern]) {
        const list = async (args) => {
            const transport = stdio(env, undefined, args);
            try {
                const call = rpc(transport, era);
                await initialize(call, transport, era);
                return JSON.stringify((await call("tools/list")).response);
            } finally {
                await transport.close();
            }
        };
        assert.equal(await list(["--import", "tsx", entry]), await list());
    }
});
