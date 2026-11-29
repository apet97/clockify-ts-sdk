import assert from "node:assert/strict";
import test from "node:test";
import { benchmarkHost, parseHost } from "./host-benchmark.mjs";
test("fresh fake hosts prove selection, upstream success and failed completion independently", async () => {
    const tasks = [
        { task: "List all tags", expected: ["clockify_tags_list"] },
        { task: "Delete a tag", expected: ["clockify_tags_delete"] },
    ];
    const receipt = await benchmarkHost({ host: "fake", surface: "lean", tasks });
    assert.deepEqual(
        receipt.rows.map((row) => [row.correctSelection, row.upstream, row.completed]),
        [
            [true, true, true],
            [true, false, false],
        ],
    );
    assert.deepEqual(receipt.rows[0].hostCalls, ["clockify_tools_search", "clockify_tools_read"]);
    assert.equal(receipt.rows[0].inputTokens, null);
    assert.doesNotMatch(JSON.stringify(receipt), /Bearer |confirm_token|CLOCKIFY_API_KEY/);
});

test("reads completed MCP events and total usage from both CLI output formats", () => {
    const claude = [
        {
            type: "assistant",
            message: { content: [{ type: "tool_use", name: "mcp__clockify__clockify_tools_read" }] },
        },
        {
            type: "result",
            usage: {
                input_tokens: 6,
                cache_creation_input_tokens: 3,
                cache_read_input_tokens: 1,
                output_tokens: 2,
            },
        },
    ];
    assert.deepEqual(parseHost("claude", JSON.stringify(claude)), {
        hostCalls: ["mcp__clockify__clockify_tools_read"],
        inputTokens: 10,
        outputTokens: 2,
        hostFailure: false,
        reportedModel: null,
    });
    const item = { type: "mcp_tool_call", tool: "clockify_tools_read" };
    const codex = [
        { type: "item.started", item },
        { type: "item.completed", item },
        { type: "turn.completed", usage: { input_tokens: 9, cached_input_tokens: 4, output_tokens: 3 } },
    ];
    assert.deepEqual(parseHost("codex", codex.map((row) => JSON.stringify(row)).join("\n")), {
        hostCalls: ["clockify_tools_read"],
        inputTokens: 9,
        outputTokens: 3,
        hostFailure: false,
        reportedModel: null,
    });
});

test("samples the same tasks independently of host and fixture order", async () => {
    const { sampleTasks } = await import("./host-benchmark.mjs");
    const tasks = Array.from({ length: 20 }, (_, i) => ({ task: "task " + i }));
    const sample = sampleTasks(tasks, 5);
    assert.equal(sample.length, 5);
    assert.deepEqual(sampleTasks([...tasks].reverse(), 5), sample);
    assert.notDeepEqual(sample, tasks.slice(0, 5));
    assert.throws(() => sampleTasks(tasks, 0));
});

test("reports the model the host emitted and counts final usage once", () => {
    const usage = { input_tokens: 11, output_tokens: 2 };
    const rows = [
        { type: "assistant", message: { model: "model-from-host", content: [] }, usage },
        { type: "result", usage },
    ];
    const parsed = parseHost("claude", JSON.stringify(rows));
    assert.equal(parsed.reportedModel, "model-from-host");
    assert.equal(parsed.inputTokens, 11);
    assert.equal(parseHost("codex", '{"type":"thread.started"}').reportedModel, null);
});

test("compares baseline, lean and full with both Claude search settings", async () => {
    const { configurations } = await import("./host-benchmark.mjs");
    assert.deepEqual(configurations("claude", undefined, "/previous/dist", true).map(
        ({ surface, toolSearch }) => [surface, toolSearch]),
        ["baseline", "lean", "full"].flatMap((surface) => [[surface, "default"], [surface, "disabled"]]));
});

test("reads model IDs and selections in Claude's verbose event stream", () => {
    const stream = [
        { type: "system", subtype: "init", model: "init-model" },
        { type: "assistant", message: { model: "resolved-model", content: [
            { type: "tool_use", name: "mcp__clockify__clockify_status" },
        ] } },
        { type: "result", usage: { input_tokens: 5, output_tokens: 3 } },
    ].map((row) => JSON.stringify(row)).join("\n");
    assert.deepEqual(parseHost("claude", stream), {
        hostCalls: ["mcp__clockify__clockify_status"], reportedModel: "resolved-model",
        inputTokens: 5, outputTokens: 3, hostFailure: false,
    });
});

test("Claude adapter preserves native ToolSearch, labels overrides and passes the baseline entry", async () => {
    const { mkdtemp, writeFile, rm, rmdir } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const dir = await mkdtemp(path.join(tmpdir(), "clockify-host-test-"));
    const executable = path.join(dir, "claude");
    const entry = path.join(dir, "index.js");
    const previousPath = process.env.PATH;
    try {
        // This stand-in for the previous build exposes tags directly by default.
        const current = new URL("../dist/index.js", import.meta.url);
        await writeFile(entry, `if (process.env.CLOCKIFY_MCP_TOOLS) process.exit(2);
process.env.CLOCKIFY_MCP_TOOLS = "full";
import(${JSON.stringify(current.href)}).then(({ main }) => main());`);
        const tasks = [{ task: "List tags", expected: ["clockify_tags_list"] }];
        const baseline = await benchmarkHost({ host: "fake", surface: "baseline", baselineDist: dir, tasks });
        assert.deepEqual(baseline.rows[0].hostCalls, ["clockify_tags_list"]);
        assert.equal(baseline.rows[0].completed, true);
        await writeFile(executable, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("--version")) console.log("fixture-host 1");
else if (args.at(-1) === "Timeout fixture") setInterval(() => {}, 1000);
else {
    const value = flag => args[args.indexOf(flag) + 1];
    const config = JSON.parse(require("node:fs").readFileSync(value("--mcp-config"))).mcpServers.clockify;
    if (value("--tools") !== "ToolSearch" || config.args.at(-1) !== ${JSON.stringify(entry)}) process.exit(2);
    console.log(JSON.stringify({ type: "assistant", message: { model: "fixture-" + (process.env.ENABLE_TOOL_SEARCH ?? "default") } }));
    console.log(JSON.stringify({ type: "result", usage: {input_tokens: 8, output_tokens: 1} }));
}
`, { mode: 0o700 });
        process.env.PATH = dir + path.delimiter + previousPath;
        for (const toolSearch of ["default", "disabled"]) {
            const receipt = await benchmarkHost({
                host: "claude", surface: "baseline", baselineDist: dir, model: "requested", toolSearch,
                tasks,
            });
            assert.equal(receipt.hostVersion, "fixture-host 1");
            assert.equal(receipt.toolSearch, toolSearch);
            assert.equal(receipt.rows[0].reportedModel, toolSearch === "disabled" ? "fixture-false" : "fixture-default");
            assert.equal(receipt.rows[0].completed, false);
            assert.equal(receipt.rows[0].inputTokens, 8);
        }
        const timed = await benchmarkHost({
            host: "claude", surface: "baseline", baselineDist: dir, model: "requested", timeoutMs: 50,
            tasks: [{ ...tasks[0], task: "Timeout fixture" }],
        });
        assert.equal(timed.rows[0].failure, "timeout");
        assert.equal(timed.rows[0].completed, false);
    } finally {
        process.env.PATH = previousPath;
        await rm(executable, { force: true });
        await rm(entry, { force: true });
        await rmdir(dir);
    }
});

test("leaves an unreported token count null", () => {
    const stats = parseHost("codex", '{"type":"turn.completed","usage":{"output_tokens":4}}');
    assert.equal(stats.inputTokens, null);
    assert.equal(stats.outputTokens, 4);
});
