import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkBudget } from "./check-mcp-context-budget.mjs";

const load = (name) => JSON.parse(readFileSync(new URL("../docs/" + name, import.meta.url)));
const limits = load("mcp-context-budget.json");
const { after } = load("mcp-context-benchmark.json");
for (const [name, regress] of [
    ["missing transport", (r) => r.rows.pop()],
    ["duplicated transport", (r) => r.rows.push(r.rows[0])],
    ["definition tokens", (r) => (r.rows[0].model.proxyTokens *= 2)],
    ["wire bytes", (r) => (r.rows[0].wireBytes *= 2)],
    ["per-tool ceiling", (r) => (r.rows[0].top10[0].proxyTokens *= 5)],
    ["actual default recall", (r) => (r.selection.heldOut.recallDefault = 0)],
    ["held-out recall", (r) => (r.selection.heldOut.recall5 = 0)],
    ["development recall", (r) => (r.selection.development.recall5 = 0)],
    ["discovery overhead", (r) => (r.workflows.lean[0].discoveryProxyTokens += 10000)],
    ["unexpected round trip", (r) => (r.workflows.full[0].roundTrips += 3)],
]) {
    test("rejects " + name, () => {
        const result = structuredClone(after);
        regress(result);
        assert.throws(() => checkBudget(result, limits));
    });
}

test("the packaged listing cache contains the exact live schema contract for every tool", () => {
    const built = JSON.parse(
        readFileSync(new URL("../mcp/dist/generated/tool-inputs.json", import.meta.url)),
    );
    const expected = Object.fromEntries(
        load("mcp-tool-schemas.json").tools.map(({ name, inputSchema }) => [name, inputSchema]),
    );
    assert.deepEqual(built, expected);
});

test("the benchmark receipt retains nine cold samples per latency profile", () => {
    for (const row of after.rows) {
        assert.equal(row.samples, 9);
        assert.ok(row.listMs.median >= row.listMs.min && row.listMs.min >= 0);
    }
});

test("shared-runner delays leave deterministic contract checks green", () => {
    const slow = structuredClone(after);
    for (const row of slow.rows) row.listMs = { min: 10000, median: 20000 };
    checkBudget(slow, limits);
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
