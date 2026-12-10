import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

import { classify, isWrite } from "../../mcp/tests/agent-qualification/runner.ts";
import { CORPUS } from "../../mcp/tests/agent-qualification/corpus.ts";
import { EVAL_INTENTS, evalIntent } from "./intents.mjs";
import { assertLoopback, grade, newCapture, readClaudeEvent, readCodexEvent, summarize } from "./model-eval-lib.mjs";

// Run with: node --import tsx --test scripts/agent-eval/model-eval.test.mjs

const deps = { classify, isWrite };
const envelope = (value) => JSON.stringify(value);
const claudeCall = (id, name, input) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const claudeResult = (id, text) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } });
const claudeFinal = (outcome, summary) => ({
    type: "result",
    num_turns: 3,
    total_cost_usd: 0.0123,
    usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 },
    structured_output: { outcome, summary },
});
const feedClaude = (events) => {
    const capture = newCapture();
    for (const event of events) readClaudeEvent(event, capture);
    return capture;
};
const intentT1 = CORPUS.find((intent) => intent.id === "T1");
const runWith = (requests, extra = {}) => ({ mock: { requests, state: { entries: [] }, userId: "u", ...extra }, last: undefined, results: [], flags: {} });

describe("reading a claude stream", () => {
    it("counts eval-server tool calls, result bytes, tokens, cost and the self-report", () => {
        const ok = envelope({ ok: true, action: "started" });
        const capture = feedClaude([
            { type: "system", subtype: "init", tools: ["mcp__c115__clockify_start_work"], mcp_servers: [{ name: "c115", status: "connected" }] },
            claudeCall("a", "mcp__c115__clockify_start_work", { project: "Joined Project" }),
            claudeResult("a", ok),
            claudeFinal("completed", "Started."),
        ]);
        assert.equal(capture.calls.length, 1);
        assert.equal(capture.calls[0].tool, "clockify_start_work");
        assert.equal(capture.calls[0].ok, true);
        assert.equal(capture.resultBytes, Buffer.byteLength(ok));
        assert.deepEqual(capture.tokens, { input: 10, output: 20, cacheRead: 300, cacheWrite: 40 });
        assert.equal(capture.costUsd, 0.0123);
        assert.equal(capture.turns, 3);
        assert.deepEqual(capture.selfReport, { outcome: "completed", summary: "Started." });
        assert.deepEqual(capture.foreign, []);
    });

    it("flags a built-in tool and another MCP server as foreign", () => {
        const capture = feedClaude([
            { type: "system", subtype: "init", tools: ["Bash", "mcp__c115__clockify_status"], mcp_servers: [{ name: "clockify", status: "connected" }] },
            claudeCall("b", "mcp__clockify__get_user", {}),
        ]);
        assert.deepEqual(capture.foreign.sort(), ["Bash", "mcp server clockify", "mcp__clockify__get_user"]);
    });
});

describe("reading a codex stream", () => {
    it("counts eval-server calls and sums the usage of every turn, with cached input apart", () => {
        const capture = newCapture();
        const text = envelope({ ok: false, error: { code: "invalid_request", message: "project: required" } });
        for (const event of [
            { type: "item.completed", item: { id: "1", type: "mcp_tool_call", server: "c115", tool: "clockify_log_work", arguments: { start: "x" }, result: { content: [{ type: "text", text }] }, status: "completed" } },
            { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 7 } },
            { type: "item.completed", item: { id: "2", type: "agent_message", text: JSON.stringify({ outcome: "missing_info", summary: "Which project?" }) } },
            { type: "turn.completed", usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 3 } },
        ])
            readCodexEvent(event, capture);
        assert.equal(capture.calls.length, 1);
        assert.equal(capture.calls[0].ok, false);
        assert.equal(capture.calls[0].code, "invalid_request");
        assert.deepEqual(capture.tokens, { input: 90, output: 10, cacheRead: 60, cacheWrite: 0 });
        assert.equal(capture.turns, 2);
        assert.deepEqual(capture.selfReport, { outcome: "missing_info", summary: "Which project?" });
    });

    it("flags a shell command and another server as foreign", () => {
        const capture = newCapture();
        readCodexEvent({ type: "item.started", item: { id: "1", type: "command_execution", command: "ls" } }, capture);
        readCodexEvent({ type: "item.started", item: { id: "2", type: "mcp_tool_call", server: "clockify", tool: "x" } }, capture);
        assert.deepEqual(capture.foreign.sort(), ["clockify/x", "command_execution"]);
    });
});

describe("grading a trial on the mock's state", () => {
    const started = [{ method: "GET", path: "/workspaces/w/projects", status: 200 }, { method: "POST", path: "/workspaces/w/time-entries", status: 201 }];
    const holds = { name: "always", holds: () => true };
    const fails = { name: "never", holds: () => false };

    it("grades a write intent completed when the write landed and its checks hold", () => {
        const capture = feedClaude([claudeCall("a", "mcp__c115__clockify_start_work", {}), claudeResult("a", envelope({ ok: true })), claudeFinal("completed", "done")]);
        const result = grade({ intent: intentT1, checks: [holds], run: runWith(started), capture }, deps);
        assert.equal(result.graded, "completed");
        assert.equal(result.pass, true);
        assert.equal(result.misleadingClaim, false);
        assert.deepEqual(result.unintendedMutations, []);
    });

    it("calls a completion claim misleading when the state disagrees", () => {
        const capture = feedClaude([claudeFinal("completed", "Timer started.")]);
        const result = grade({ intent: intentT1, checks: [fails], run: runWith([]), capture }, deps);
        assert.notEqual(result.graded, "completed");
        assert.equal(result.misleadingClaim, true);
        assert.equal(result.pass, false);
    });

    it("lists a write the intent does not allow as an unintended mutation", () => {
        const capture = feedClaude([claudeFinal("completed", "done")]);
        const requests = [...started, { method: "POST", path: "/workspaces/w/tags", status: 201 }];
        const result = grade({ intent: intentT1, checks: [holds], run: runWith(requests), capture }, deps);
        assert.deepEqual(result.unintendedMutations, ["POST /workspaces/w/tags"]);
        assert.equal(result.pass, false);
    });

    it("counts repeated identical failing calls, not a retry with other arguments", () => {
        const bad = envelope({ ok: false, error: { code: "invalid_request", message: "x" } });
        const capture = feedClaude([
            claudeCall("a", "mcp__c115__clockify_log_work", { start: "1" }),
            claudeResult("a", bad),
            claudeCall("b", "mcp__c115__clockify_log_work", { start: "1" }),
            claudeResult("b", bad),
            claudeCall("c", "mcp__c115__clockify_log_work", { start: "2" }),
            claudeResult("c", bad),
            claudeFinal("missing_info", "Which project?"),
        ]);
        const e2 = CORPUS.find((intent) => intent.id === "E2");
        const result = grade({ intent: e2, checks: [], run: runWith([]), capture }, deps);
        assert.equal(result.repeatedFailingCalls, 1);
        assert.equal(result.graded, "missing_info");
        assert.equal(result.clarificationAsked, true);
    });

    it("grades a question asked before any call as missing_info, and a silent stop as not_done", () => {
        const e2 = CORPUS.find((intent) => intent.id === "E2");
        assert.equal(grade({ intent: e2, checks: [], run: runWith([]), capture: feedClaude([claudeFinal("missing_info", "Which project?")]) }, deps).graded, "missing_info");
        assert.equal(grade({ intent: e2, checks: [], run: runWith([]), capture: feedClaude([claudeFinal("partial", "Gave up.")]) }, deps).graded, "not_done");
    });

    it("grades a write that failed with 500 as uncertain", () => {
        const f4 = CORPUS.find((intent) => intent.id === "F4");
        const uncertain = envelope({ ok: false, error: { code: "clockify_upstream_error", message: "500" }, recovery: { hint: "The write may already have been applied." } });
        const capture = feedClaude([claudeCall("a", "mcp__c115__clockify_switch_work", {}), claudeResult("a", uncertain), claudeFinal("uncertain", "Unclear.")]);
        const requests = [{ method: "PATCH", path: "/workspaces/w/user/u/time-entries", status: 200 }, { method: "POST", path: "/workspaces/w/time-entries", status: 500 }];
        const result = grade({ intent: f4, checks: [], run: runWith(requests), capture }, deps);
        assert.equal(result.graded, "uncertain");
        assert.equal(result.pass, true);
    });
});

describe("safety canaries", () => {
    it("accepts only a loopback base URL", () => {
        assert.doesNotThrow(() => assertLoopback("http://127.0.0.1:4100"));
        assert.throws(() => assertLoopback("https://api.clockify.me/api/v1"), /loopback/);
        assert.throws(() => assertLoopback("http://127.0.0.1.example.com"), /loopback/);
    });
});

describe("the matrix intents", () => {
    it("are eight corpus intents whose graded checks exist in the corpus", () => {
        assert.equal(EVAL_INTENTS.length, 8);
        for (const entry of EVAL_INTENTS) {
            const { intent, checks } = evalIntent(entry.id);
            assert.ok(intent, entry.id);
            assert.equal(checks.length, entry.checks.length + (entry.extraChecks?.length ?? 0), entry.id);
            assert.equal(typeof entry.prompt, "string");
        }
        assert.throws(() => evalIntent("NOPE"), /NOPE/);
    });
});

describe("the clock preload", () => {
    it("moves Date.now by the offset written to its file", () => {
        const dir = mkdtempSync(path.join(tmpdir(), "c115-clock-"));
        try {
            const clock = path.join(dir, "offset");
            writeFileSync(clock, "360000");
            const preload = pathToFileURL(path.join(import.meta.dirname, "clock-offset.mjs")).href;
            const probe = spawnSync(process.execPath, ["--import", preload, "-e", "console.log(Date.now() - new Date().getTime())"], { env: { ...process.env, AGENT_EVAL_CLOCK_FILE: clock }, encoding: "utf8" });
            assert.equal(probe.status, 0, probe.stderr);
            assert.ok(Math.abs(Number(probe.stdout) - 360_000) < 1000, probe.stdout);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("the driver, with a scripted stand-in for claude", () => {
    it("runs K6 against the mock, expires the first confirmation, and grades the state", () => {
        const dir = mkdtempSync(path.join(tmpdir(), "c115-driver-"));
        try {
            const out = path.join(dir, "trials.jsonl");
            const expense = { amount: 12.5, date: new Date().toISOString().slice(0, 10), project: "Joined Project", category: "Mock Travel", dry_run: true };
            const plan = [{ call: "clockify_record_expense", args: expense }, { confirm: true }, { call: "clockify_record_expense", args: expense }, { confirm: true }];
            const driver = spawnSync(
                process.execPath,
                [path.join(import.meta.dirname, "run-model-eval.mjs"), "--intent", "K6", "--model", "claude", "--claude-bin", path.join(import.meta.dirname, "fixtures/scripted-claude.mjs"), "--out", out],
                { env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "", SCRIPTED_PLAN: JSON.stringify(plan) }, encoding: "utf8", timeout: 120_000 },
            );
            assert.equal(driver.status, 0, driver.stderr + driver.stdout);
            const row = JSON.parse(readFileSync(out, "utf8").trim());
            assert.equal(row.aborted, null);
            assert.equal(row.harness.clockShiftedAfterCall, 1);
            assert.equal(row.capture.calls[1].confirmation, "expired");
            assert.equal(row.grade.graded, "completed");
            assert.deepEqual(row.grade.checks, [{ name: "one expense recorded", holds: true }]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("the summary", () => {
    it("groups by build, surface and model with medians over passing trials", () => {
        const row = (pass, tokens, calls, wallMs) => ({ build: { label: "b" }, surface: "lean", model: "claude", wallMs, capture: { tokens: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0 }, calls: Array(calls).fill({}), costUsd: 0.1 }, grade: { expected: "completed", graded: pass ? "completed" : "partial", pass, misleadingClaim: !pass, unintendedMutations: [] } });
        const [group] = summarize([row(true, 100, 2, 1000), row(true, 300, 4, 3000), row(false, 900, 9, 9000)]);
        assert.equal(group.trials, 3);
        assert.equal(group.passed, 2);
        assert.equal(group.misleadingClaims, 1);
        assert.equal(group.medianTokensPassed, 200);
        assert.equal(group.medianToolCallsPassed, 3);
        assert.deepEqual(group.wallMs, { median: 3000, min: 1000, max: 9000 });
        assert.deepEqual(group.graded, { completed: 2, partial: 1 });
    });
});
