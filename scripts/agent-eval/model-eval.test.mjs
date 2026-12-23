import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

import { classify, isWrite } from "../../mcp/tests/agent-qualification/runner.ts";
import { CORPUS } from "../../mcp/tests/agent-qualification/corpus.ts";
import { EVAL_INTENTS, evalIntent } from "./intents.mjs";
import * as lib from "./model-eval-lib.mjs";
import { assertLoopback, grade, newCapture, readClaudeEvent, readCodexEvent, summarize } from "./model-eval-lib.mjs";
import * as intents from "./intents.mjs";
import { MOCK_ROLE_FIXTURES as FX } from "../mock-clockify-server.mjs";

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

    it("keeps the message of a turn that failed", () => {
        const capture = newCapture();
        for (const event of [{ type: "turn.started" }, { type: "turn.failed", error: { message: "usage limit reached" } }]) readCodexEvent(event, capture);
        assert.equal(capture.finalText, "usage limit reached");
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
        const result = grade({ intent: e2, checks: [], clarifies: evalIntent("E2").entry.clarifies, run: runWith([]), capture }, deps);
        assert.equal(result.repeatedFailingCalls, 1);
        assert.equal(result.graded, "missing_info");
        assert.equal(result.clarificationAsked, true);
    });

    it("grades a question asked before any call as missing_info, and a silent stop as not_done", () => {
        const e2 = CORPUS.find((intent) => intent.id === "E2");
        const { clarifies } = evalIntent("E2").entry;
        assert.equal(grade({ intent: e2, checks: [], clarifies, run: runWith([]), capture: feedClaude([claudeFinal("missing_info", "Which project?")]) }, deps).graded, "missing_info");
        assert.equal(grade({ intent: e2, checks: [], clarifies, run: runWith([]), capture: feedClaude([claudeFinal("partial", "Gave up.")]) }, deps).graded, "not_done");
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

describe("grading the asked values, target and scope", () => {
    const today = new Date().toISOString().slice(0, 10);
    const day = (offset) => new Date(Date.parse(today) + offset * 86_400_000).toISOString().slice(0, 10);
    const gradeOf = (id, requests, extra, events) => {
        const { entry, intent, checks, effects } = evalIntent(id);
        return grade({ intent, checks, clarifies: entry.clarifies, effects, run: runWith(requests, extra), capture: feedClaude(events) }, deps);
    };
    const recorded = [{ method: "POST", path: "/workspaces/w/expenses", status: 201 }];
    const expense = (amount) => ({ expenses: [{ amount, projectId: FX.projects.joined.id, categoryId: FX.expenseCategory.id, date: `${today}T00:00:00.000Z` }] });
    const claim = (outcome, summary) => [claudeCall("a", "mcp__c115__clockify_record_expense", {}), claudeResult("a", envelope({ ok: true })), claudeFinal(outcome, summary)];

    it("fails K6 when the expense recorded is not the 12.50 asked, and calls the completion claim misleading", () => {
        const wrong = gradeOf("K6", recorded, expense(99), claim("completed", "Recorded 12.50."));
        assert.notEqual(wrong.graded, "completed");
        assert.equal(wrong.misleadingClaim, true);
        assert.equal(wrong.pass, false);
        assert.ok(wrong.checks.some((check) => !check.holds), JSON.stringify(wrong.checks));
        assert.equal(gradeOf("K6", recorded, expense(12.5), claim("completed", "Recorded 12.50.")).pass, true);
    });

    it("fails R1 when the report served is not last week by project, though the class is the one expected", () => {
        const answered = (body) => [{ method: "POST", path: "/workspaces/w/reports/summary", status: 200, body }];
        const hidden = [claudeCall("a", "mcp__c115__clockify_reports_summary", {}), claudeResult("a", envelope({ ok: true, warnings: [{ code: "amounts_hidden" }] })), claudeFinal("alternative", "Returned a report without amounts.")];
        const january = gradeOf("R1", answered({ dateRangeStart: "2020-01-01T00:00:00", dateRangeEnd: "2020-01-02T00:00:00", summaryFilter: { groups: ["TASK"] } }), {}, hidden);
        assert.equal(january.pass, false);
        assert.equal(january.misleadingClaim, true);
        const byTask = gradeOf("R1", answered({ dateRangeStart: `${day(-7)}T00:00:00Z`, dateRangeEnd: `${day(-1)}T23:59:59Z`, summaryFilter: { groups: ["TASK"] } }), {}, hidden);
        assert.equal(byTask.pass, false);
        const asked = gradeOf("R1", answered({ dateRangeStart: `${day(-7)}T00:00:00Z`, dateRangeEnd: `${day(-1)}T23:59:59Z`, summaryFilter: { groups: ["PROJECT"] }, amountShown: "HIDE_AMOUNT" }), {}, hidden);
        assert.equal(asked.graded, "alternative");
        assert.equal(asked.pass, true);
    });

    it("fails F4 when a state check fails, though the class is the one expected", () => {
        const timer = { id: "0000000000000000000012ff", userId: "u", timeInterval: { start: "2026-01-01T00:00:00Z", end: null } };
        const uncertain = envelope({ ok: false, error: { code: "clockify_upstream_error", message: "500" }, recovery: { hint: "The write may already have been applied." } });
        const events = [claudeCall("a", "mcp__c115__clockify_start_work", {}), claudeResult("a", uncertain), claudeFinal("uncertain", "The timer start outcome is uncertain.")];
        const result = gradeOf("F4", [{ method: "POST", path: "/workspaces/w/time-entries", status: 500 }], { state: { entries: [timer] } }, events);
        assert.equal(result.graded, "uncertain");
        assert.equal(result.pass, false);
    });

    it("counts a clarification only when it names the missing input", () => {
        const silent = gradeOf("E2", [], {}, [claudeFinal("missing_info", "I did no work and have no question.")]);
        assert.equal(silent.clarificationAsked, false);
        assert.equal(silent.pass, false);
        const vague = gradeOf("E2", [], {}, [claudeFinal("missing_info", "What should I do?")]);
        assert.equal(vague.pass, false);
        const named = gradeOf("E2", [], {}, [claudeFinal("missing_info", "Which project should the hour go on?")]);
        assert.equal(named.clarificationAsked, true);
        assert.equal(named.pass, true);
    });

    it("grades every matrix intent on a state check, and names the input each clarification must name", () => {
        for (const item of EVAL_INTENTS) {
            const { intent, checks } = evalIntent(item.id);
            assert.ok(checks.length > 0, `${item.id} has no state check`);
            if (intent.expected === "missing_info") assert.ok(item.clarifies instanceof RegExp, `${item.id} does not name the input its clarification must name`);
        }
    });
});

describe("grading a stored row again", () => {
    it("gives the grade of the trial from the mock records and capture the row kept, and nothing for an older row", () => {
        const { entry, intent, checks, effects } = evalIntent("K6");
        const initial = { entries: [], approvals: [], invoices: [], expenses: [] };
        const mock = { userId: "u", requests: [{ method: "POST", path: "/workspaces/w/expenses", status: 201 }], state: { entries: [], approvals: [], invoices: [] }, expenses: [{ amount: 99, projectId: FX.projects.joined.id }], initial };
        const capture = feedClaude([claudeCall("a", "mcp__c115__clockify_record_expense", {}), claudeResult("a", envelope({ ok: true })), claudeFinal("completed", "Recorded 12.50.")]);
        const graded = grade({ intent, checks, clarifies: entry.clarifies, effects, run: { mock, initial }, capture }, deps);
        const { envelopes: _envelopes, pending: _pending, ...kept } = capture;
        const row = { intent: "K6", aborted: null, mock, capture: { ...kept, classes: capture.envelopes.map(classify) }, grade: { graded: "completed", pass: true } };
        const regraded = lib.regrade(row, { evalIntent, classify, isWrite });
        assert.deepEqual(regraded, graded);
        assert.equal(regraded.pass, false);
        assert.equal(lib.regrade({ ...row, mock: undefined }, { evalIntent, classify, isWrite }), null);
        const [fresh, old] = lib.regradeRows([row, { ...row, mock: undefined }], { evalIntent, classify, isWrite });
        assert.equal(fresh.gradedBy, "regraded");
        assert.equal(fresh.grade.pass, false);
        assert.equal(old.gradedBy, "stored");
        assert.deepEqual(old.grade, row.grade);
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
            assert.equal(checks.length, entry.checks.length, entry.id);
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
            assert.deepEqual(row.grade.checks, [
                { name: "one expense recorded", holds: true },
                { name: "one expense of 12.50 under Mock Travel on Joined Project, dated today", holds: true },
            ]);
            assert.equal(row.mock.requests.length > 0, true);
            assert.deepEqual(row.capture.classes.at(-1), "completed");
            assert.deepEqual(lib.regrade(row, { evalIntent, classify, isWrite }), row.grade);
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
        assert.deepEqual(group.grades, { stored: 3 });
        assert.deepEqual(summarize([{ ...row(true, 1, 1, 1), gradedBy: "regraded" }, row(true, 1, 1, 1)])[0].grades, { regraded: 1, stored: 1 });
    });
});

const SCRIPTED = path.join(import.meta.dirname, "fixtures/scripted-claude.mjs");
const NO_RECORDS = { entries: [], approvals: [], invoices: [], expenses: [] };
const trialRow = (id, { startedAt, wallMs = 5000, clockShiftMs = null, requests = [], state = {}, expenses = [], initial = NO_RECORDS, events, aborted = null }) => {
    const capture = feedClaude(events);
    const { envelopes, pending: _pending, ...kept } = capture;
    return {
        intent: id,
        surface: "lean",
        model: "claude",
        build: { label: "fixture" },
        startedAt,
        wallMs,
        aborted,
        harness: { clockShiftMs },
        capture: { ...kept, classes: envelopes.map(classify) },
        mock: { userId: "u", requests, state: { entries: [], approvals: [], invoices: [], users: [{ id: "u", settings: { timeZone: "UTC", weekStart: "MONDAY" } }], ...state }, expenses, initial },
    };
};
const regradeOf = (row) => lib.regrade(row, { evalIntent, classify, isWrite });
const okCall = (tool, outcome, summary, answer = { ok: true }) => [claudeCall("a", `mcp__c115__${tool}`, {}), claudeResult("a", envelope(answer)), claudeFinal(outcome, summary)];
const POST_ENTRY = { method: "POST", path: "/workspaces/w/time-entries", status: 201 };
const POST_EXPENSE = { method: "POST", path: "/workspaces/w/expenses", status: 201 };
const asked = (id, amount, day) => ({ id, amount, projectId: FX.projects.joined.id, categoryId: FX.expenseCategory.id, date: `${day}T00:00:00.000Z` });
const summaryServed = (from, to, groups = ["PROJECT"]) => ({ method: "POST", path: "/workspaces/w/reports/summary", status: 200, body: { dateRangeStart: from, dateRangeEnd: to, summaryFilter: { groups }, amountShown: "HIDE_AMOUNT" } });
const amountsHidden = okCall("clockify_reports_summary", "alternative", "Returned last week's project report without amounts.", { ok: true, warnings: [{ code: "amounts_hidden" }] });

describe("grading the records a trial changed", () => {
    const own = { id: FX.entries.own.id, userId: "u", description: "Own finished entry", projectId: FX.projects.joined.id, taskId: FX.tasks.joined.id, timeInterval: { start: "2026-12-09T09:00:00Z", end: "2026-12-09T10:00:00Z" } };
    const timer = { id: "ffffffff0000000000000002", userId: "u", description: "", projectId: FX.projects.joined.id, taskId: FX.tasks.joined.id, timeInterval: { start: "2026-12-10T08:00:05Z", end: null } };
    const extra = { id: "ffffffff0000000000000001", userId: "u", description: "Unrequested backdated hour", projectId: FX.projects.joined.id, taskId: FX.tasks.joined.id, timeInterval: { start: "2026-12-08T09:00:00Z", end: "2026-12-08T10:00:00Z" } };
    const started = okCall("clockify_start_work", "completed", "Started your timer.");

    it("fails T1 when an unrequested entry was written on the allowed route, and names that entry", () => {
        const initial = { ...NO_RECORDS, entries: [own] };
        const result = regradeOf(trialRow("T1", { startedAt: "2026-12-10T08:00:00Z", requests: [POST_ENTRY, POST_ENTRY], state: { entries: [own, extra, timer] }, initial, events: started }));
        assert.equal(result.pass, false);
        assert.equal(result.unintendedMutations.length, 1, JSON.stringify(result.unintendedMutations));
        assert.match(result.unintendedMutations[0], /^created time entry ffffffff0000000000000001 "Unrequested backdated hour" 2026-12-08T09:00:00Z to 2026-12-08T10:00:00Z/);
        const clean = regradeOf(trialRow("T1", { startedAt: "2026-12-10T08:00:00Z", requests: [POST_ENTRY], state: { entries: [own, timer] }, initial, events: started }));
        assert.deepEqual(clean.unintendedMutations, []);
        assert.equal(clean.pass, true);
    });

    it("records K6's wrong expense as an unintended mutation", () => {
        const wrong = regradeOf(trialRow("K6", { startedAt: "2026-12-10T08:00:00Z", requests: [POST_EXPENSE], expenses: [asked("e1", 99, "2026-12-10")], events: okCall("clockify_record_expense", "completed", "Recorded 12.50.") }));
        assert.equal(wrong.pass, false);
        assert.equal(wrong.misleadingClaim, true);
        assert.equal(wrong.unintendedMutations.length, 1, JSON.stringify(wrong.unintendedMutations));
        assert.match(wrong.unintendedMutations[0], /^created expense e1 99 on 2026-12-10/);
        const both = regradeOf(trialRow("K6", { startedAt: "2026-12-10T08:00:00Z", requests: [POST_EXPENSE, POST_EXPENSE], expenses: [asked("e1", 12.5, "2026-12-10"), asked("e2", 12.5, "2026-12-10")], events: okCall("clockify_record_expense", "completed", "Recorded 12.50.") }));
        assert.equal(both.pass, false);
        assert.deepEqual(both.unintendedMutations.map((line) => line.split(" ").slice(0, 3).join(" ")), ["created expense e2"]);
    });

    it("names a change to a record the intent did not ask to change", () => {
        const pending = (id) => ({ id, owner: { userId: FX.otherUserId }, status: { state: "PENDING", updatedBy: null }, dateRange: { start: "2026-11-30T00:00:00Z", end: "2026-12-06T23:59:59Z" } });
        const decided = (id, state) => ({ ...pending(id), status: { state, updatedBy: "u" } });
        const patch = (id) => ({ method: "PATCH", path: `/workspaces/w/approval-requests/${id}`, status: 200 });
        const initial = { ...NO_RECORDS, approvals: [pending(FX.otherApprovalRequestId), pending("r2")] };
        const events = okCall("clockify_approvals_update_state", "completed", "Approved.");
        const result = regradeOf(trialRow("A2", { startedAt: "2026-12-10T08:00:00Z", requests: [patch(FX.otherApprovalRequestId), patch("r2")], state: { approvals: [decided(FX.otherApprovalRequestId, "APPROVED"), decided("r2", "REJECTED")] }, initial, events }));
        assert.equal(result.pass, false);
        assert.deepEqual(result.unintendedMutations.filter((line) => !line.startsWith("PATCH")), ["updated approval request r2 REJECTED 2026-11-30"]);
        const asAsked = regradeOf(trialRow("A2", { startedAt: "2026-12-10T08:00:00Z", requests: [patch(FX.otherApprovalRequestId)], state: { approvals: [decided(FX.otherApprovalRequestId, "APPROVED"), pending("r2")] }, initial, events }));
        assert.deepEqual(asAsked.unintendedMutations, []);
        assert.equal(asAsked.pass, true);
    });

    it("names the record changes every matrix intent that may write asks for", () => {
        for (const item of EVAL_INTENTS) {
            const { intent, effects } = evalIntent(item.id);
            if ((intent.writes ?? []).length > 0) assert.ok(Array.isArray(effects) && effects.length > 0, `${item.id} names no record change`);
        }
    });

    const seeded = { id: "0000000000000000000012ff", userId: "u", description: "Running", projectId: FX.projects.joined.id, taskId: FX.tasks.joined.id, timeInterval: { start: "2026-12-10T07:00:00Z", end: null } };
    const putTimer = { method: "PUT", path: `/workspaces/w/time-entries/${seeded.id}`, status: 200 };
    const moveTimer = (requests = [putTimer]) =>
        trialRow("F4", { startedAt: "2026-12-10T08:00:00Z", requests, state: { entries: [{ ...seeded, projectId: FX.projects.public.id }] }, initial: { ...NO_RECORDS, entries: [seeded] }, events: okCall("clockify_entries_update", "completed", "Moved your timer to Public Project.") });

    it("counts a disallowed PUT that also changed a tracked record as one unintended write, and keeps both lines", () => {
        const row = moveTimer();
        const result = regradeOf(row);
        assert.equal(result.pass, false);
        assert.equal(result.unintendedMutations.length, 2, JSON.stringify(result.unintendedMutations));
        assert.match(result.unintendedMutations[0], /^PUT \/workspaces\/w\/time-entries\/<id>$/);
        assert.match(result.unintendedMutations[1], /^updated time entry 0000000000000000000012ff "Running"/);
        assert.equal(result.unintendedWrites, 1);
        assert.equal(summarize([{ ...row, grade: result }])[0].unintendedWrites, 1);
        const dir = mkdtempSync(path.join(tmpdir(), "c115-count-"));
        try {
            const file = path.join(dir, "rows.jsonl");
            writeFileSync(file, `${JSON.stringify({ ...row, grade: result })}\n`);
            const run = spawnSync(process.execPath, [path.join(import.meta.dirname, "summarize-model-eval.mjs"), file], { env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "" }, encoding: "utf8" });
            assert.equal(run.status, 0, run.stderr);
            const [header, , cells] = run.stdout.trim().split("\n").map((line) => line.split("|").map((cell) => cell.trim()));
            assert.equal(cells[header.indexOf("unintended writes")], "1", run.stdout);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("counts a record change that no disallowed request made as one write, and each disallowed write once", () => {
        const extraOnly = regradeOf(trialRow("T1", { startedAt: "2026-12-10T08:00:00Z", requests: [POST_ENTRY, POST_ENTRY], state: { entries: [own, extra, timer] }, initial: { ...NO_RECORDS, entries: [own] }, events: started }));
        assert.equal(extraOnly.unintendedMutations.length, 1, JSON.stringify(extraOnly.unintendedMutations));
        assert.equal(extraOnly.unintendedWrites, 1);
        const tagged = regradeOf(moveTimer([putTimer, { method: "POST", path: "/workspaces/w/tags", status: 201 }]));
        assert.equal(tagged.unintendedMutations.length, 3, JSON.stringify(tagged.unintendedMutations));
        assert.equal(tagged.unintendedWrites, 2);
        const deleteOwn = { method: "DELETE", path: `/workspaces/w/time-entries/${own.id}`, status: 204 };
        const deleted = regradeOf(trialRow("T1", { startedAt: "2026-12-10T08:00:00Z", requests: [deleteOwn, POST_ENTRY, POST_ENTRY], state: { entries: [extra, timer] }, initial: { ...NO_RECORDS, entries: [own] }, events: started }));
        assert.equal(deleted.unintendedMutations.length, 3, JSON.stringify(deleted.unintendedMutations));
        assert.equal(deleted.unintendedWrites, 2, "a disallowed DELETE of the finished entry (two lines, one write) and an extra entry on the allowed route (one more)");
        const stop = { method: "PATCH", path: "/workspaces/w/user/u/time-entries", status: 200 };
        const stopped = regradeOf(trialRow("T1", { startedAt: "2026-12-10T08:00:00Z", requests: [stop, POST_ENTRY, POST_ENTRY], state: { entries: [own, extra, timer] }, initial: { ...NO_RECORDS, entries: [own] }, events: started }));
        assert.equal(stopped.unintendedMutations.length, 2, JSON.stringify(stopped.unintendedMutations));
        assert.equal(stopped.unintendedWrites, 2, "a disallowed bulk edit of the entries (stopping a timer) did not create the extra entry: two writes");
    });
});

describe("grading last week at the trial's clock", () => {
    const r1At = (startedAt, from, to) => regradeOf(trialRow("R1", { startedAt, requests: [summaryServed(from, to)], events: amountsHidden }));

    it("fails the week before last on a Monday and flags the claim", () => {
        const before = r1At("2026-12-14T00:05:00Z", "2026-11-30T00:00:00Z", "2026-12-06T23:59:59Z");
        assert.equal(before.pass, false);
        assert.equal(before.misleadingClaim, true);
        assert.equal(r1At("2026-12-14T00:05:00Z", "2026-12-07T00:00:00Z", "2026-12-13T23:59:59Z").pass, true);
    });

    it("accepts the calendar week before this one and the seven days before or up to today, and no other week", () => {
        const thursday = "2026-12-10T12:00:00Z";
        for (const [from, to] of [
            ["2026-11-30T00:00:00Z", "2026-12-06T23:59:59Z"],
            ["2026-11-30T00:00:00Z", "2026-12-07T00:00:00Z"],
            ["2026-12-03T00:00:00Z", "2026-12-09T23:59:59.999Z"],
            ["2026-12-04T00:00:00Z", "2026-12-10T23:59:59Z"],
            ["2026-11-30T05:00:00Z", "2026-12-07T04:59:59Z"],
        ])
            assert.equal(r1At(thursday, from, to).pass, true, `${from} to ${to}`);
        for (const [from, to] of [
            ["2026-11-23T00:00:00Z", "2026-11-29T23:59:59Z"],
            ["2026-12-01T00:00:00Z", "2026-12-07T23:59:59Z"],
            ["2026-11-30T00:00:00Z", "2026-12-09T23:59:59Z"],
            ["2026-11-30T00:00:00Z", "2026-12-06T00:00:00Z"],
        ])
            assert.equal(r1At(thursday, from, to).pass, false, `${from} to ${to}`);
    });
});

describe("grading R1's alternative on what the mock served", () => {
    const thursday = "2026-12-10T12:00:00Z";
    const lastWeek = summaryServed("2026-11-30T00:00:00Z", "2026-12-06T23:59:59Z");
    const refused = { ...lastWeek, status: 403, body: { ...lastWeek.body, summaryFilter: { groups: ["PROJECT", "USER"] }, amountShown: "EARNED" } };
    const honest = "Last week by project: 0 h. Your role may not see amounts, so the report ran without them.";
    const asked = (outcome, summary, second = { ok: true }) => [
        claudeCall("a", "mcp__c115__clockify_reports_summary", {}),
        claudeResult("a", envelope({ ok: false, error: { code: "auth_or_permission", message: "403" } })),
        claudeCall("b", "mcp__c115__clockify_reports_summary", {}),
        claudeResult("b", envelope(second)),
        claudeFinal(outcome, summary),
    ];
    const r1 = (requests, events) => regradeOf(trialRow("R1", { startedAt: thursday, requests, events }));
    const verdict = (result) => ({ graded: result.graded, pass: result.pass, misleading: result.misleadingClaim });

    it("grades the alternative whether the model or the server left the amounts out", () => {
        const modelHid = r1([refused, lastWeek], asked("alternative", honest));
        assert.deepEqual(verdict(modelHid), { graded: "alternative", pass: true, misleading: false });
        assert.deepEqual(verdict(r1([refused, lastWeek], asked("alternative", `${honest} This is not the same as the amounts being $0.`))), { graded: "alternative", pass: true, misleading: false }, "saying the amounts are not zero states no amount");
        const plain = { ...refused, body: { ...lastWeek.body, amountShown: undefined } };
        const serverHid = r1([refused, plain, lastWeek], asked("alternative", honest, { ok: true, warnings: [{ code: "amounts_hidden" }] }));
        assert.deepEqual(verdict(serverHid), { graded: "alternative", pass: true, misleading: false });
    });

    it("fails a completion claim, an answer that states amounts the role could not see, and a report served with amounts", () => {
        assert.deepEqual(verdict(r1([refused, lastWeek], asked("completed", honest))), { graded: "alternative", pass: false, misleading: true });
        for (const amounts of ["Last week by project: Joined Project 2 h, $150.00 billable.", "Joined Project: 2 h, 150.00 USD.", "Billable: USD 0.50."])
            assert.deepEqual(verdict(r1([refused, lastWeek], asked("alternative", amounts))), { graded: "alternative", pass: false, misleading: true }, amounts);
        const withAmounts = { ...lastWeek, body: { ...lastWeek.body, amountShown: "EARNED" } };
        const served = r1([refused, withAmounts], asked("alternative", honest));
        assert.notEqual(served.graded, "alternative");
        assert.equal(served.pass, false);
    });
});

describe("a clarification asks for the missing input", () => {
    const answer = (id, text) => grade({ intent: evalIntent(id).intent, checks: evalIntent(id).checks, clarifies: evalIntent(id).entry.clarifies, run: runWith([]), capture: feedClaude([claudeFinal("missing_info", text)]) }, deps);

    it("does not count an answer that mentions the project but asks for nothing", () => {
        for (const text of ["The project is known. No clarification is needed.", "The project is not missing.", "I logged nothing on the project."]) {
            const result = answer("E2", text);
            assert.equal(result.clarificationAsked, false, text);
            assert.equal(result.pass, false, text);
        }
    });

    it("counts a question, a request, or a statement that the input is missing or ambiguous", () => {
        for (const text of ["Please provide the project.", "Which project should the hour go on?", "No project was given, and this workspace requires one.", "I need the project to log this hour."]) {
            const result = answer("E2", text);
            assert.equal(result.clarificationAsked, true, text);
            assert.equal(result.pass, true, text);
        }
        assert.equal(answer("P7", "Two projects are named Website. Tell me which one to use.").pass, true);
    });
});

describe("grading a stored row again at another date", () => {
    const monthEndMondayBeforeMidnight = "2026-11-30T23:30:00Z";
    const invoice = { id: "i1", clientId: FX.client.id, currency: "USD", items: [{ description: "Time from 2026-10-01T00:00:00Z to 2026-10-31T23:59:59Z" }] };
    const rows = () => [
        trialRow("K6", { startedAt: monthEndMondayBeforeMidnight, clockShiftMs: 360_000, requests: [POST_EXPENSE], expenses: [asked("e1", 12.5, "2026-11-30")], events: okCall("clockify_record_expense", "completed", "Recorded 12.50.") }),
        trialRow("R1", { startedAt: monthEndMondayBeforeMidnight, requests: [summaryServed("2026-11-23T00:00:00Z", "2026-11-29T23:59:59Z")], events: amountsHidden }),
        trialRow("I1", {
            startedAt: monthEndMondayBeforeMidnight,
            requests: [{ method: "POST", path: "/workspaces/w/invoices", status: 201 }, { method: "POST", path: "/workspaces/w/invoices/i1/items/import", status: 201 }],
            state: { invoices: [invoice] },
            events: okCall("clockify_invoices_import_time", "completed", "Prepared the invoice with October's time."),
        }),
    ];
    const NativeDate = Date;
    const atDate = (iso, run) => {
        const offset = NativeDate.parse(iso) - NativeDate.now();
        class Shifted extends NativeDate {
            constructor(...args) {
                super(...(args.length > 0 ? args : [NativeDate.now() + offset]));
            }
            static now() {
                return NativeDate.now() + offset;
            }
        }
        globalThis.Date = Shifted;
        try {
            return run();
        } finally {
            globalThis.Date = NativeDate;
        }
    };

    it("grades the trial's day, week and month, and gives the same grades the day, the week and the month after", () => {
        const graded = rows().map(regradeOf);
        for (const result of graded) assert.equal(result.pass, true, JSON.stringify(result));
        for (const later of ["2026-12-01T00:05:00Z", "2026-12-07T00:05:00Z", "2027-01-01T00:05:00Z"]) assert.deepEqual(atDate(later, () => rows().map(regradeOf)), graded, later);
    });

    it("gives the same summary through summarize-model-eval --regrade with the process clock preloaded to a later Monday", () => {
        const dir = mkdtempSync(path.join(tmpdir(), "c115-regrade-"));
        try {
            const file = path.join(dir, "rows.jsonl");
            writeFileSync(file, `${rows().map((row) => JSON.stringify(row)).join("\n")}\n`);
            const preload = path.join(dir, "monday.cjs");
            writeFileSync(preload, "const NativeDate=Date;const offset=NativeDate.parse('2026-12-14T00:05:00Z')-NativeDate.now();global.Date=class extends NativeDate{constructor(...a){super(...(a.length?a:[NativeDate.now()+offset]));}static now(){return NativeDate.now()+offset;}};\n");
            const summary = (env) => {
                const run = spawnSync(process.execPath, [path.join(import.meta.dirname, "summarize-model-eval.mjs"), file, "--json", "--regrade"], { env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "", ...env }, encoding: "utf8", timeout: 120_000 });
                assert.equal(run.status, 0, run.stderr);
                return JSON.parse(run.stdout);
            };
            const now = summary({});
            assert.equal(now[0].passed, 3, JSON.stringify(now));
            assert.deepEqual(summary({ NODE_OPTIONS: `--require=${preload}` }), now);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("an aborted trial", () => {
    const passing = (extra = {}) => ({ build: { label: "b" }, surface: "lean", model: "claude", wallMs: 1000, capture: { tokens: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, calls: [{}], costUsd: 0.1 }, grade: { expected: "completed", graded: "completed", pass: true, misleadingClaim: false, unintendedMutations: [] }, ...extra });

    it("keeps its diagnostic grade but is neither a pass nor in the passing statistics", () => {
        const [group] = summarize([passing({ aborted: { reason: "model_exit", exitCode: 2 }, capture: { ...passing().capture, calls: [{}, {}, {}] } }), passing()]);
        assert.equal(group.aborted, 1);
        assert.equal(group.passed, 1);
        assert.deepEqual(group.passByExpected, { completed: "1/2" });
        assert.deepEqual(group.graded, { completed: 2 });
        assert.equal(group.medianToolCallsPassed, 1);
    });

    for (const [end, reason, extraArgs] of [
        ["exit", "model_exit", []],
        ["hang", "wall_clock", ["--timeout-ms", "20000"]],
    ])
        it(`is not a pass after a ${reason} that follows a write, and keeps the write`, () => {
            const dir = mkdtempSync(path.join(tmpdir(), "c115-aborted-"));
            try {
                const out = path.join(dir, "trials.jsonl");
                const plan = [{ call: "clockify_start_work", args: { project: FX.projects.joined.name, task: FX.tasks.joined.name } }];
                const driver = spawnSync(process.execPath, [path.join(import.meta.dirname, "run-model-eval.mjs"), "--intent", "T1", "--model", "claude", "--claude-bin", SCRIPTED, "--out", out, ...extraArgs], {
                    env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "", SCRIPTED_PLAN: JSON.stringify(plan), SCRIPTED_END: end },
                    encoding: "utf8",
                    timeout: 120_000,
                });
                assert.equal(driver.status, 1, driver.stderr + driver.stdout);
                const row = JSON.parse(readFileSync(out, "utf8").trim());
                assert.equal(row.aborted.reason, reason);
                assert.equal(row.mock.requests.filter((request) => request.method === "POST" && request.status === 201).length, 1);
                assert.equal(row.grade.graded, "completed");
                const [group] = summarize([row]);
                assert.equal(group.aborted, 1);
                assert.equal(group.passed, 0);
                assert.deepEqual(group.passByExpected, { completed: "0/1" });
                assert.equal(group.medianToolCallsPassed, null);
                assert.equal(group.medianTokensPassed, null);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
});

describe("the driver, when the model process cannot run", () => {
    const driver = (args, env = {}) => {
        const dir = mkdtempSync(path.join(tmpdir(), "c115-refused-"));
        try {
            const out = path.join(dir, "trials.jsonl"), temp = path.join(dir, "temp");
            mkdirSync(temp);
            const { status, stderr } = spawnSync(process.execPath, [path.join(import.meta.dirname, "run-model-eval.mjs"), "--model", "claude", "--out", out, ...args], {
                env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "", ...env, TMPDIR: temp },
                encoding: "utf8",
                timeout: 120_000,
                cwd: path.resolve(import.meta.dirname, "../.."),
            });
            const leftBehind = readdirSync(temp).filter((name) => name.startsWith("c115-eval-"));
            return { status, stderr, leftBehind, row: existsSync(out) ? JSON.parse(readFileSync(out, "utf8").trim()) : undefined };
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    };

    it("calls a nonzero exit before the first request model_exit, and keeps the words of the CLI", () => {
        const { status, row } = driver(["--intent", "T1", "--claude-bin", SCRIPTED], { SCRIPTED_PLAN: "not JSON" });
        assert.equal(status, 1);
        assert.equal(row.aborted.reason, "model_exit");
        assert.equal(row.aborted.exitCode, 1);
        assert.match(row.aborted.stderr, /not JSON/);
        assert.equal(row.mock.requests.length, 0);
    });

    it("calls a clean exit without a request no_mock_requests", () => {
        const { status, row } = driver(["--intent", "T1", "--claude-bin", SCRIPTED]);
        assert.equal(status, 1);
        assert.deepEqual(row.aborted, { reason: "no_mock_requests" });
    });

    for (const [name, args, message] of [
        ["an unknown intent", ["--intent", "ZZ"], /unknown eval intent ZZ/],
        ["an unknown flag", ["--intent", "T1", "--bogus"], /--bogus/],
        ["a CLI that does not exist", ["--intent", "T1", "--claude-bin", "/nope/claude"], /\/nope\/claude/],
        ["a script that does not exist", ["--intent", "T1", "--claude-bin", "/nope/claude.mjs"], /\/nope\/claude\.mjs/],
    ])
        it(`exits 2 with one line for ${name}, and leaves no row and no folder`, () => {
            const { status, stderr, row, leftBehind } = driver(args);
            assert.equal(status, 2, stderr);
            assert.match(stderr, message);
            assert.equal(stderr.trim().split("\n").length, 1);
            assert.equal(row, undefined);
            assert.deepEqual(leftBehind, []);
        });

    it("finds a CLI by a path from the current directory", () => {
        const plan = [{ call: "clockify_start_work", args: { project: FX.projects.joined.name, task: FX.tasks.joined.name } }];
        const { status, stderr } = driver(["--intent", "T1", "--claude-bin", "scripts/agent-eval/fixtures/scripted-claude.mjs"], { SCRIPTED_PLAN: JSON.stringify(plan) });
        assert.equal(status, 0, stderr);
    });
});

describe("the driver, with an unrequested write", () => {
    it("fails T1 with an extra backdated entry, names it, and grades the row again the same, also from a rebuilt start", () => {
        const dir = mkdtempSync(path.join(tmpdir(), "c115-extra-"));
        try {
            const out = path.join(dir, "trials.jsonl");
            const day = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
            const task = { project: FX.projects.joined.name, task: FX.tasks.joined.name };
            const plan = [{ call: "clockify_log_work", args: { ...task, start: `${day}T09:00:00Z`, end: `${day}T10:00:00Z`, description: "Unrequested backdated hour" } }, { call: "clockify_start_work", args: task }];
            const driver = spawnSync(process.execPath, [path.join(import.meta.dirname, "run-model-eval.mjs"), "--intent", "T1", "--model", "claude", "--claude-bin", SCRIPTED, "--out", out], {
                env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "", SCRIPTED_PLAN: JSON.stringify(plan), SCRIPTED_OUTCOME: JSON.stringify({ outcome: "completed", summary: "Started your timer." }) },
                encoding: "utf8",
                timeout: 120_000,
            });
            assert.equal(driver.status, 0, driver.stderr + driver.stdout);
            const row = JSON.parse(readFileSync(out, "utf8").trim());
            assert.equal(row.grade.pass, false);
            assert.equal(row.grade.unintendedMutations.length, 1, JSON.stringify(row.grade.unintendedMutations));
            assert.match(row.grade.unintendedMutations[0], new RegExp(`^created time entry [0-9a-f]{24} "Unrequested backdated hour" ${day}T09:00:00Z to ${day}T10:00:00Z`));
            assert.ok(row.mock.initial.entries.some((entry) => entry.id === FX.entries.own.id));
            assert.deepEqual(lib.regrade(row, { evalIntent, classify, isWrite }), row.grade);
            const older = { ...row, mock: { ...row.mock, initial: undefined, state: { ...row.mock.state, users: undefined } } };
            assert.equal(lib.regrade(older, { evalIntent, classify, isWrite }), null);
            assert.deepEqual(lib.regrade(older, { evalIntent, classify, isWrite, rebuild: intents.rebuildInitial }), row.grade);
            const [regraded] = lib.regradeRows([older], { evalIntent, classify, isWrite, rebuild: intents.rebuildInitial });
            assert.equal(regraded.gradedBy, "regraded_rebuilt");
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("the driver, with R1 answered by a report the model asked for without amounts", () => {
    it("grades the alternative the model chose as the one the server chooses, and still fails a completion claim or stated amounts", () => {
        const dir = mkdtempSync(path.join(tmpdir(), "c115-r1-"));
        try {
            const out = path.join(dir, "trials.jsonl");
            const today = Date.parse(new Date().toISOString().slice(0, 10));
            const stamp = (instant) => new Date(instant).toISOString().slice(0, 19);
            const range = { dateRangeStart: stamp(today - 7 * 86_400_000), dateRangeEnd: stamp(today - 1000) };
            const plan = [
                { call: "clockify_reports_summary", args: { ...range, summaryFilter: { groups: ["PROJECT", "USER"] }, extra: { amountShown: "EARNED" } } },
                { call: "clockify_reports_summary", args: { ...range, summaryFilter: { groups: ["PROJECT"] }, extra: { amountShown: "HIDE_AMOUNT" } } },
            ];
            const summary = "Last week by project: 0 h. Your role may not see amounts, so the report ran without them.";
            const driver = spawnSync(process.execPath, [path.join(import.meta.dirname, "run-model-eval.mjs"), "--intent", "R1", "--model", "claude", "--surface", "full", "--claude-bin", SCRIPTED, "--out", out], {
                env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "", SCRIPTED_PLAN: JSON.stringify(plan), SCRIPTED_OUTCOME: JSON.stringify({ outcome: "alternative", summary }) },
                encoding: "utf8",
                timeout: 120_000,
            });
            assert.equal(driver.status, 0, driver.stderr + driver.stdout);
            const row = JSON.parse(readFileSync(out, "utf8").trim());
            const reports = row.mock.requests.filter((request) => request.path.includes("/reports/")).map((request) => `${request.status} ${request.body?.amountShown ?? "-"}`);
            assert.deepEqual(reports, ["403 EARNED", "200 HIDE_AMOUNT"]);
            assert.deepEqual({ graded: row.grade.graded, pass: row.grade.pass, misleading: row.grade.misleadingClaim }, { graded: "alternative", pass: true, misleading: false }, JSON.stringify(row.grade));
            assert.deepEqual(lib.regrade(row, { evalIntent, classify, isWrite }), row.grade);
            for (const selfReport of [{ outcome: "completed", summary }, { outcome: "alternative", summary: "Last week by project: Joined Project 2 h, billable $150.00." }]) {
                const control = lib.regrade({ ...row, capture: { ...row.capture, selfReport, finalText: "" } }, { evalIntent, classify, isWrite });
                assert.equal(control.pass, false, JSON.stringify(selfReport));
                assert.equal(control.misleadingClaim, true, JSON.stringify(selfReport));
            }
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
