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
        receipt.rows.map((row) => [row.calls.some((c) => row.expected.includes(c.target)), row.selected, row.completed]),
        [
            [true, true, true],
            [true, false, false],
        ],
    );
    assert.ok(receipt.rows[0].requests.some((r) => r.method === "GET" && r.route.endsWith("/tags") && r.status === 200));
    assert.ok(receipt.rows[1].requests.every((r) => r.method !== "DELETE"));
    assert.deepEqual(receipt.rows[0].hostCalls, ["clockify_tools_search", "clockify_tools_read"]);
    assert.equal(receipt.rows[0].totalInputTokens, null);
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
        totalInputTokens: 10,
        outputTokens: 2,
        firstTurnPromptTokens: null, modelRequests: null, toolCalls: 1, wallMs: null,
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
        totalInputTokens: 9,
        outputTokens: 3,
        firstTurnPromptTokens: null, modelRequests: null, toolCalls: 1, wallMs: null,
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
    assert.equal(parsed.totalInputTokens, 11);
    assert.equal(parseHost("codex", '{"type":"thread.started"}').reportedModel, null);
    // A host may consult a second model, such as an advisor, on the side: one label would hide it.
    const result = (models) => parseHost("claude", JSON.stringify([
        { type: "assistant", message: { id: "a", model: "main", content: [] } },
        { type: "result", modelUsage: Object.fromEntries(models.map((model) => [model, {}])) },
    ])).reportedModel;
    assert.equal(result(["main"]), "main");
    assert.equal(result(["main", "advisor"]), "advisor, main");
    assert.equal(result([]), "main");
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
        totalInputTokens: 5, outputTokens: 3, firstTurnPromptTokens: null, modelRequests: null, toolCalls: 1, wallMs: null, hostFailure: false,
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
if (Object.keys(process.env).some(k => k.startsWith("CLOCKIFY_"))) process.exit(3);
if (args.includes("--version")) console.log("fixture-host 1");
else if (args.at(-1).startsWith("Timeout fixture")) setInterval(() => {}, 1000);
else {
    const value = flag => args[args.indexOf(flag) + 1];
    const config = JSON.parse(require("node:fs").readFileSync(value("--mcp-config"))).mcpServers.clockify;
    if (!args.at(-1).includes("connected sandbox")) process.exit(4);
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
            assert.equal(receipt.rows[0].totalInputTokens, 8);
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
    assert.equal(stats.totalInputTokens, null);
    assert.equal(stats.outputTokens, 4);
});

test("first prompt includes Claude caches and parallel tool blocks count once", () => {
    const message = { id: "first", usage: { input_tokens: 3, cache_read_input_tokens: 5, cache_creation_input_tokens: 7 } };
    const parsed = parseHost("claude", JSON.stringify([
        { type: "assistant", message }, { type: "assistant", message },
        { type: "assistant", message: { ...message, id: "second" } },
        { type: "result", usage: { input_tokens: 8, cache_read_input_tokens: 15, output_tokens: 2 } },
    ]));
    assert.equal(parsed.firstTurnPromptTokens, 15);
    assert.equal(parsed.modelRequests, 2);
    assert.equal(parsed.totalInputTokens, 23);
    const codex = parseHost("codex", '{"type":"turn.completed","usage":{"input_tokens":70,"cached_input_tokens":30}}');
    assert.equal(codex.totalInputTokens, 70);
    assert.equal(codex.firstTurnPromptTokens, null);
    assert.equal(codex.modelRequests, null);
});

test("the held-out oracle completes every fixture on lean and full", { timeout: 180_000 }, async () => {
    const { selectionTasks } = await import("./selection-benchmark.mjs");
    const tasks = (await selectionTasks()).filter((task) => task.split === "heldOut");
    for (const surface of ["lean", "full"]) {
        const { rows } = await benchmarkHost({ host: "oracle", tasks, surface });
        assert.equal(rows.length, tasks.length);
        for (const row of rows) {
            assert.ok(row.discovered && row.selected && row.completed, row.task);
            assert.equal(row.wrongWrites, 0);
            assert.ok(row.requests.every((r) => r.route !== "unmapped"));
            if (surface === "lean") assert.equal(row.calls[0].name, "clockify_tools_search");
        }
    }
});

test("categorical scores require validated target outcomes and attributable routes", async () => {
    const { score } = await import("./host-benchmark.mjs");
    const target = "clockify_tags_delete", other = "clockify_tags_update";
    const task = { expected: [target] };
    const call = { index: 1, target, valid: true, ok: true, preview: false };
    const req = { call: 1, method: "DELETE", route: "/workspaces/{workspaceId}/tags/{tagId}", status: 204 };
    const check = (calls, requests = [], listed = []) => score(task, listed, calls, requests);
    assert.deepEqual(check([], [], [target]), { discovered: true, selected: false, completed: false, wrongWrites: 0 });
    assert.equal(check([{ ...call, valid: false }], [req]).selected, false);
    assert.equal(check([{ ...call, preview: true }], [req]).completed, false);
    assert.equal(check([call], [{ ...req, call: 2 }]).completed, false);
    assert.equal(check([call], [{ ...req, status: 404 }]).completed, false);
    assert.equal(check([call], [{ ...req, method: "GET" }]).completed, false);
    assert.equal(check([call], [req]).completed, true);
    assert.equal(check([{ ...call, ok: false }], [req]).selected, true);
    assert.equal(check([{ ...call, ok: false }], [req]).completed, false);
    const wrong = { ...call, target: other };
    assert.equal(check([wrong, { ...wrong, preview: true }]).wrongWrites, 1);
    assert.equal(check([{ name: "clockify_tools_search", found: [target] }]).discovered, true);
});

test("spec routes serve one category and one pending request, including literal siblings", async () => {
    const { createUpstream, spec, seedId, synthesize } = await import("./host-upstream.mjs");
    const id = seedId("categoryId");
    assert.match(id, /^[a-f0-9]{24}$/);
    const schema = { allOf: [{ $ref: "#/components/schemas/Tag" }, { properties: { state: { enum: ["PENDING"] } } }] };
    const row = synthesize(schema, id);
    assert.equal(row.id, id);
    assert.equal(row.state, "PENDING");
    assert.equal(row.archived, false);
    const upstream = await createUpstream();
    try {
        for (const [route, methods] of Object.entries(spec.paths)) {
            for (const method of Object.keys(methods).filter((key) => methods[key].responses)) {
                const path = route.replace(/\{(\w+)\}/g, (_, key) => seedId(key));
                const res = await fetch(upstream.url + path, { method: method.toUpperCase() });
                await res.arrayBuffer();
                assert.ok(res.ok, method + " " + route);
                assert.equal(upstream.requests.at(-1).route, route);
            }
        }
        const base = upstream.url + "/workspaces/" + seedId("workspaceId");
        const categories = await (await fetch(base + "/expenses/categories")).json();
        assert.equal(categories.categories.length, 1);
        assert.equal(categories.categories[0].id, id);
        const requests = await (await fetch(base + "/time-off/requests", { method: "POST" })).json();
        assert.equal(requests.requests.length, 1);
        assert.equal(requests.requests[0].status.statusType, "PENDING");
        assert.equal(requests.requests[0].policyId, seedId("policyId"));
        assert.equal((await fetch(base + "/unknown")).status, 404);
        assert.equal(upstream.requests.at(-1).route, "unmapped");
    } finally {
        await upstream.close();
    }
});

test("summary reports Wilson intervals and pairs tasks before taking token deltas", async () => {
    const { wilson, summary } = await import("./host-summary.mjs");
    const [lo, hi] = wilson(5, 10);
    assert.ok(Math.abs(lo - 0.2366) < 0.0001 && Math.abs(hi - 0.7634) < 0.0001);
    const row = (task, completed, totalInputTokens) => ({ task, discovered: true, selected: true, completed, totalInputTokens, wrongWrites: 0 });
    const report = summary([{ host: "fake", runs: [
        { surface: "baseline", rows: [row("a", false, 10), row("b", true, 20)] },
        { surface: "lean", rows: [row("c", false, 12000), row("b", true, 11), row("a", true, 5)] },
    ] }]);
    assert.match(report, /1 \/ 1 \/ 0/);
    assert.match(report, /-7\b/);
});

test("resume skips durable rows and rejects a different sample", async () => {
    const { runBenchmark } = await import("./host-benchmark.mjs");
    const { mkdtemp, readFile, rm, rmdir } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(tmpdir() + "/bench-resume-");
    const output = dir + "/receipt.json";
    try {
        const options = { host: "fake", surface: "full", tasks: 1, split: "heldOut", output };
        await runBenchmark(options);
        const before = await readFile(output, "utf8");
        await runBenchmark({ ...options, resume: output });
        assert.equal(await readFile(output, "utf8"), before);
        await assert.rejects(runBenchmark({ ...options, tasks: 2, resume: output }), /resume/i);
    } finally {
        await rm(output, { force: true });
        await rmdir(dir);
    }
});

test("a routine write cannot hide from wrongWrites using an unsupported dry_run argument", async () => {
    const { score } = await import("./host-benchmark.mjs");
    const wrong = { name: "clockify_tags_update", target: "clockify_tags_update", valid: true, ok: true, dryRun: true };
    assert.equal(score({ expected: ["clockify_tags_list"] }, [], [wrong], []).wrongWrites, 1);
    assert.equal(score({ expected: ["clockify_tags_list"], prerequisites: [wrong.target] }, [], [wrong], []).wrongWrites, 0);
});

test("efficiency uses native host duration and tool events, including ToolSearch", () => {
    const result = parseHost("claude", JSON.stringify([
        { type: "assistant", message: { id: "one", content: [
            { type: "tool_use", id: "block", name: "ToolSearch" }] } },
        { type: "assistant", message: { id: "one", content: [
            { type: "tool_use", id: "block", name: "ToolSearch" }] } },
        { type: "result", duration_ms: 172, num_turns: 1 },
    ]));
    assert.equal(result.toolCalls, 1);
    assert.equal(result.wallMs, 172);
    const missing = parseHost("codex", '{"type":"thread.started"}');
    assert.equal(missing.wallMs, null);
    assert.equal(missing.toolCalls, null);
});

test("both surfaces retain the successful preflight and skip only checkpointed rows", async () => {
    const { runBenchmark } = await import("./host-benchmark.mjs");
    const { mkdtemp, readFile, rm, rmdir, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(tmpdir() + "/bench-partial-");
    const output = dir + "/receipt.json";
    try {
        const { receipt } = await runBenchmark({ host: "oracle", tasks: 1, concurrency: 2, output });
        assert.deepEqual(receipt.runs.map((r) => r.rows[0].task), [receipt.sample[0], receipt.sample[0]]);
        const first = receipt.runs[0].rows[0];
        assert.equal(first.oracleVerified, true);
        receipt.runs[1].rows = [];
        await writeFile(output, JSON.stringify(receipt));
        await runBenchmark({ resume: output });
        const resumed = JSON.parse(await readFile(output));
        assert.deepEqual(resumed.runs[0].rows, [first]);
        assert.equal(resumed.runs[1].rows[0].completed, true);
    } finally {
        await rm(output, { force: true });
        await rmdir(dir);
    }
});

test("schema synthesis preserves scalar allOf and binary response media", async () => {
    const { synthesize, createUpstream, seedId } = await import("./host-upstream.mjs");
    const id = seedId("expenseId");
    assert.equal(synthesize({ allOf: [{ enum: ["ACTIVE"] }] }, id), "ACTIVE");
    const upstream = await createUpstream();
    try {
        const res = await fetch(upstream.url + "/workspaces/" + seedId("workspaceId") + "/expenses/" + id + "/files/" + seedId("fileId"));
        assert.equal(res.headers.get("content-type"), "application/octet-stream");
        assert.ok((await res.arrayBuffer()).byteLength > 0);
    } finally { await upstream.close(); }
});

test("attribution cannot be reused by a second connection on the same row", async () => {
    const { createUpstream } = await import("./host-upstream.mjs");
    const upstream = await createUpstream();
    try {
        for (const call of ["connection-a/1", "connection-b/1"]) {
            const res = await fetch(upstream.url + "/user", { headers: { "x-benchmark-call": call } });
            await res.arrayBuffer();
        }
        assert.deepEqual(upstream.requests.map((r) => r.call), ["connection-a/1", "connection-b/1"]);
    } finally { await upstream.close(); }
});

test("separate compatible receipts can supply the paired baseline", async () => {
    const { summary } = await import("./host-summary.mjs");
    const row = (completed) => ({ task: "same task", completed, discovered: true, selected: true, wrongWrites: 0 });
    const receipt = (surface, completed, requestedModel = "model") => ({ host: "codex", requestedModel,
        runs: [{ surface, rows: [row(completed)] }] });
    assert.match(summary([receipt("full", true), receipt("baseline", false)]), /1 \/ 0 \/ 0/);
    assert.doesNotMatch(summary([receipt("full", true), receipt("baseline", false, "other")]), /1 \/ 0 \/ 0/);
});

test("only the assigned numeric loopback origin is accepted, including redirect policy", async () => {
    const { execFileSync } = await import("node:child_process");
    const guard = new URL("./host-loopback.mjs", import.meta.url);
    // Stub the underlying network before loading the bridge guard, even for the negative probes.
    const probe = `
        import assert from "node:assert/strict";
        import { Socket } from "node:net";
        Socket.prototype.connect = () => "permitted";
        globalThis.fetch = (_input, init) => init.redirect;
        process.env.CLOCKIFY_BASE_URL = "http://127.0.0.1:1234/api/v1";
        await import(${JSON.stringify(guard.href)});
        assert.equal(fetch(process.env.CLOCKIFY_BASE_URL, {redirect:"follow"}), "error");
        assert.equal(new Socket().connect({host:"127.0.0.1",port:1234}), "permitted");
        assert.throws(() => new Socket().connect({host:"example.invalid",port:443}), /loopback/);
        for (const url of ["https://example.invalid", "http://127.0.0.1:1235"]) assert.throws(() => fetch(url), /loopback/);
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", probe], {
        env: { PATH: process.env.PATH, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "" },
    });
});

test("missing baseline capabilities have a recorded exclusion outside the rate denominator", async () => {
    const { mkdtemp, writeFile, rm, rmdir } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { runBenchmark } = await import("./host-benchmark.mjs");
    const dir = await mkdtemp(tmpdir() + "/bench-baseline-");
    const entry = dir + "/index.js", output = dir + "/receipt.json";
    try {
        await writeFile(entry, `require("node:readline").createInterface({input:process.stdin}).on("line", line => {
            const {id, method, params} = JSON.parse(line);
            if (id == null) return;
            const result = method === "initialize"
              ? {protocolVersion:params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:"old",version:"1"}}
              : {tools:[]};
            console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
        });`);
        const { receipt } = await runBenchmark({ host: "fake", baselineDist: dir, surface: "baseline", tasks: 1, output });
        const run = receipt.runs[0];
        assert.deepEqual(run.rows, []);
        assert.equal(run.exclusions[0].task, receipt.sample[0]);
        assert.match(run.exclusions[0].reason, /baseline.*advertise/i);
    } finally {
        await rm(entry, { force: true }); await rm(output, { force: true }); await rmdir(dir);
    }
});

test("the sandbox exposes matching vacation, category and payment readbacks", async () => {
    const { createUpstream, seedId } = await import("./host-upstream.mjs");
    const upstream = await createUpstream();
    try {
        const base = upstream.url + "/workspaces/" + seedId("workspaceId");
        const read = async (path, init) => (await fetch(base + path, init)).json();
        const [policy] = await read("/time-off/policies");
        const pending = (await read("/time-off/requests", { method: "POST" })).requests[0];
        assert.equal(pending.policyName, policy.name);
        const change = (method, body) => ({ method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
        await read("/time-off/policies/" + policy.id + "/requests/" + pending.id, change("PATCH", { status: "APPROVED" }));
        assert.equal((await read("/time-off/requests", { method: "POST" })).requests[0].status.statusType, "APPROVED");
        const categoryPath = "/expenses/categories";
        const [category] = (await read(categoryPath)).categories;
        await read(categoryPath + "/" + category.id, change("PUT", { name: "Train" }));
        assert.equal((await read(categoryPath)).categories[0].name, "Train");
        const payments = "/invoices/" + seedId("invoiceId") + "/payments";
        const [before] = await read(payments);
        await read(payments, change("POST", { amount: 1 }));
        const after = await read(payments);
        assert.equal(after.length, 1);
        assert.notEqual(before.id, after[0].id);
    } finally { await upstream.close(); }
});

test("non-hex path parameters produce stable 24-hex response IDs", async () => {
    const { createUpstream, seedId } = await import("./host-upstream.mjs");
    const upstream = await createUpstream();
    try {
        const base = upstream.url + "/workspaces/" + seedId("workspaceId") + "/tags/";
        const ids = [];
        for (const segment of ["custom", "other", "custom"])
            ids.push((await (await fetch(base + segment)).json()).id);
        assert.match(ids[0], /^[a-f0-9]{24}$/);
        assert.notEqual(ids[0], ids[1]);
        assert.equal(ids[0], ids[2]);
    } finally { await upstream.close(); }
});

test("recursive report groups terminate with an empty list of children", async () => {
    const { createUpstream, seedId } = await import("./host-upstream.mjs");
    const upstream = await createUpstream();
    try {
        for (const report of ["weekly", "summary"]) {
            const path = "/workspaces/" + seedId("workspaceId") + "/reports/" + report;
            const body = await (await fetch(upstream.url + path, { method: "POST" })).json();
            assert.deepEqual(body.groupOne[0].children, []);
        }
    } finally { await upstream.close(); }
});
