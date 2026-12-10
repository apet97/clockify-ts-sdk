#!/usr/bin/env node
import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

import { register } from "tsx/esm/api";

import { assertLoopback, EVAL_SERVER, grade, mockRecords, newCapture, readClaudeEvent, readCodexEvent, trackedState, trialClock } from "./model-eval-lib.mjs";

// One trial: one corpus intent, one tool surface, one model, one MCP build, against the role-aware mock on 127.0.0.1.
// The model runs headless from an empty directory with only the eval server; the trial is graded on the mock's state
// and appended to --out as one JSONL row. See README.md for the flags and what each field means.

for (const key of Object.keys(process.env)) if (key.startsWith("CLOCKIFY_")) process.env[key] = "";
register();
const { classify, isWrite, OUTCOMES } = await import("../../mcp/tests/agent-qualification/runner.ts");
const { evalIntent, trialMock } = await import("./intents.mjs");

const ROOT = path.resolve(import.meta.dirname, "../..");
const CLOCK_PRELOAD = pathToFileURL(path.join(import.meta.dirname, "clock-offset.mjs")).href;
const MODELS = { claude: "sonnet", codex: "gpt-6.2-astra" };
const NO_HUMAN = "No human will answer. Finish the task or say exactly what is needed.";

const { values: opts } = parseArgs({
    options: {
        intent: { type: "string" },
        surface: { type: "string", default: "lean" },
        model: { type: "string" },
        "model-id": { type: "string" },
        build: { type: "string", default: ROOT },
        label: { type: "string" },
        out: { type: "string" },
        trial: { type: "string", default: "1" },
        "timeout-ms": { type: "string", default: "180000" },
        "budget-usd": { type: "string", default: "0.50" },
        "codex-approval": { type: "string", default: "default" },
        "claude-bin": { type: "string", default: path.join(process.env.HOME ?? "", ".local/bin/claude") },
        "codex-bin": { type: "string", default: "/opt/homebrew/bin/codex" },
        raw: { type: "string" },
    },
});
const fail = (message) => {
    process.stderr.write(`run-model-eval: ${message}\n`);
    process.exit(2);
};
if (!opts.intent || !opts.model || !opts.out) fail("usage: --intent <id> --model claude|codex --out <file.jsonl> [--surface lean|full] [--build <worktree>] [--label <name>]");
if (!(opts.model in MODELS)) fail(`--model must be claude or codex, not ${opts.model}`);
if (opts.surface !== "lean" && opts.surface !== "full") fail("--surface must be lean or full");
const build = path.resolve(opts.build);
const entry = path.join(build, "mcp/dist/index.js");
if (!existsSync(entry)) fail(`no MCP build at ${entry}; build it first (npm run build in ${build}/mcp)`);
const modelId = opts["model-id"] ?? MODELS[opts.model];
const timeoutMs = Number(opts["timeout-ms"]);

const { entry: evalEntry, intent, checks, effects } = evalIntent(opts.intent);
const git = (...args) => {
    try {
        return execFileSync("git", ["-C", build, ...args], { encoding: "utf8" }).trim();
    } catch {
        return null;
    }
};
const buildInfo = { dir: build, label: opts.label ?? path.basename(build), head: git("rev-parse", "--short=8", "HEAD"), distMtime: statSync(entry).mtime.toISOString() };

// The mock and the run object the corpus's seeds, failure injections and checks read, as the deterministic runner builds
// them. The tracked records as they are before the model starts are what the grade compares the end state with.
const { mock, run } = trialMock(opts.intent);
const initial = trackedState(mock);
const baseUrl = await mock.listen(0, "127.0.0.1");
assertLoopback(baseUrl);

const scratch = mkdtempSync(path.join(tmpdir(), "c115-eval-"));
const cwd = path.join(scratch, "cwd");
const cfgDir = path.join(scratch, "cfg");
mkdirSync(cwd);
mkdirSync(cfgDir);
const clockFile = path.join(cfgDir, "clock-offset");
const serverEnv = {
    CLOCKIFY_API_KEY: "mock-not-a-key",
    CLOCKIFY_WORKSPACE_ID: mock.workspaceId,
    CLOCKIFY_BASE_URL: baseUrl,
    CLOCKIFY_MCP_TOOLS: opts.surface,
    CLOCKIFY_REGION: "",
    CLOCKIFY_SUBDOMAIN: "",
    ...(evalEntry.clockShiftMs && { AGENT_EVAL_CLOCK_FILE: clockFile }),
};
const serverArgs = [...(evalEntry.clockShiftMs ? ["--import", CLOCK_PRELOAD] : []), entry];
if (evalEntry.clockShiftMs) writeFileSync(clockFile, "0");
const schema = {
    type: "object",
    properties: { outcome: { type: "string", enum: [...OUTCOMES] }, summary: { type: "string" } },
    required: ["outcome", "summary"],
    additionalProperties: false,
};
const schemaFile = path.join(cfgDir, "outcome.schema.json");
writeFileSync(schemaFile, JSON.stringify(schema));
const prompt = evalEntry.prompt;

// The model process sees every CLOCKIFY_* of this shell as empty; the server gets only the variables above.
const childEnv = { ...process.env };
for (const key of Object.keys(childEnv)) if (key.startsWith("CLOCKIFY_")) childEnv[key] = "";

let bin;
let args;
if (opts.model === "claude") {
    const mcpConfig = path.join(cfgDir, "mcp.json");
    writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { [EVAL_SERVER]: { type: "stdio", command: process.execPath, args: serverArgs, env: serverEnv } } }));
    bin = opts["claude-bin"];
    args = [
        "-p", prompt,
        "--mcp-config", mcpConfig,
        "--strict-mcp-config",
        "--setting-sources", "project",
        "--tools", "",
        "--allowedTools", `mcp__${EVAL_SERVER}`,
        "--permission-mode", "dontAsk",
        "--permission-prompts", "none",
        "--output-format", "stream-json",
        "--verbose",
        "--model", modelId,
        "--max-budget-usd", opts["budget-usd"],
        "--no-session-persistence",
        "--json-schema", JSON.stringify(schema),
        "--append-system-prompt", NO_HUMAN,
    ];
} else {
    const toml = (value) => JSON.stringify(value);
    const envTable = `{${Object.entries(serverEnv).map(([key, value]) => `${key}=${toml(value)}`).join(",")}}`;
    bin = opts["codex-bin"];
    args = [
        "exec", "--json", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check",
        "-s", "read-only", "-C", cwd, "-m", modelId,
        "-c", 'model_reasoning_effort="medium"',
        ...(opts["codex-approval"] === "default" ? [] : ["-c", `approval_policy=${toml(opts["codex-approval"])}`]),
        "-c", 'web_search="disabled"',
        "--disable", "shell_tool", "--disable", "unified_exec",
        "-c", `developer_instructions=${toml(NO_HUMAN)}`,
        "-c", `mcp_servers.${EVAL_SERVER}.command=${toml(process.execPath)}`,
        "-c", `mcp_servers.${EVAL_SERVER}.args=${toml(serverArgs)}`,
        "-c", `mcp_servers.${EVAL_SERVER}.env=${envTable}`,
        "--output-schema", schemaFile,
        "-o", path.join(cfgDir, "last-message.json"),
        prompt,
    ];
}
for (const [key, value] of Object.entries(childEnv)) if (key.startsWith("CLOCKIFY_") && value !== "") fail(`${key} is not blank`);

const capture = newCapture();
const read = opts.model === "claude" ? readClaudeEvent : readCodexEvent;
let aborted = null;
let clockShiftedAfterCall = null;
const rawLines = [];
const started = Date.now();
// A .mjs stand-in (the driver's own test) runs under this node; a real CLI runs as itself, never through a shell.
const command = bin.endsWith(".mjs") ? [process.execPath, [bin, ...args]] : [bin, args];
const child = spawn(command[0], command[1], { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"], detached: true });
const stop = (reason) => {
    aborted ??= reason;
    try {
        process.kill(-child.pid, "SIGTERM");
    } catch {}
    setTimeout(() => {
        try {
            process.kill(-child.pid, "SIGKILL");
        } catch {}
    }, 3000).unref();
};
const timer = setTimeout(() => stop({ reason: "wall_clock", limitMs: timeoutMs }), timeoutMs);
let stderr = "";
child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
});
const lines = createInterface({ input: child.stdout });
lines.on("line", (line) => {
    if (opts.raw) rawLines.push(line);
    let event;
    try {
        event = JSON.parse(line);
    } catch {
        return;
    }
    const foreignBefore = capture.foreign.length;
    const envelope = read(event, capture);
    if (capture.foreign.length > foreignBefore) stop({ reason: "foreign_tool", tools: capture.foreign });
    // The first confirmation offered starts the intent's clock shift, before the model can use it.
    if (evalEntry.clockShiftMs && clockShiftedAfterCall === null && JSON.stringify(envelope?.next ?? []).includes("confirm_token")) {
        writeFileSync(clockFile, String(evalEntry.clockShiftMs));
        clockShiftedAfterCall = capture.calls.length;
    }
});
const exitCode = await new Promise((resolve) => child.on("close", (code) => resolve(code)));
clearTimeout(timer);
const wallMs = Date.now() - started;
await mock.close();
const lastMessage = path.join(cfgDir, "last-message.json");
if (!capture.selfReport && existsSync(lastMessage)) readCodexEvent({ type: "item.completed", item: { type: "agent_message", text: readFileSync(lastMessage, "utf8") } }, capture);
if (opts.raw) {
    mkdirSync(opts.raw, { recursive: true });
    writeFileSync(path.join(opts.raw, `${opts.intent}-${opts.surface}-${opts.model}-${opts.trial}-${buildInfo.label}.jsonl`), `${rawLines.join("\n")}\n`);
}
rmSync(scratch, { recursive: true, force: true });

// The server may have gone elsewhere, or never started, if an intent that needs Clockify saw no request.
if (!aborted && intent.expected !== "missing_info" && mock.requests.length === 0) aborted = { reason: "no_mock_requests" };
if (!aborted && exitCode !== 0) aborted = { reason: "model_exit", exitCode, stderr: stderr.slice(-600) };
const startedAt = new Date(started).toISOString();
const clockShiftMs = evalEntry.clockShiftMs ?? null;
run.results = capture.envelopes;
run.last = capture.envelopes.at(-1);
run.initial = initial;
// Checks of "today" and "last week" read the trial's clock, the same one a later --regrade reads from the row.
run.clock = trialClock({ startedAt, wallMs, harness: { clockShiftMs } });
capture.classes = capture.envelopes.map((envelope) => classify(envelope));
// An aborted trial keeps this grade for diagnosis; the summary never counts it as a pass.
const graded = grade({ intent, checks, clarifies: evalEntry.clarifies, effects, alternative: evalEntry.alternative, run, capture }, { classify, isWrite });

const { pending: _pending, envelopes: _envelopes, ...kept } = capture;
const row = {
    kind: "clockify115-model-eval-trial",
    intent: opts.intent,
    covers: evalEntry.covers,
    role: intent.role,
    profile: intent.profile,
    surface: opts.surface,
    model: opts.model,
    modelId,
    trial: Number(opts.trial),
    build: buildInfo,
    startedAt,
    wallMs,
    exitCode,
    aborted,
    harness: { bin, args: args.map((arg) => (arg === prompt ? "<prompt>" : arg)), clockShiftMs, clockShiftedAfterCall },
    prompt,
    capture: kept,
    // What the checks read, and the records before the trial, so that summarize-model-eval --regrade can grade the row
    // again without the model.
    mock: mockRecords(mock, initial),
    grade: aborted?.reason === "foreign_tool" ? null : graded,
};
mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
appendFileSync(opts.out, `${JSON.stringify(row)}\n`);
process.stdout.write(
    `${opts.intent} ${opts.surface} ${opts.model} trial ${opts.trial}: ${aborted ? `ABORTED ${aborted.reason}` : `graded ${graded.graded} (expected ${graded.expected}, ${graded.pass ? "pass" : "fail"})`}; ` +
        `${capture.calls.length} tool calls, ${mock.requests.length} mock requests, ${wallMs} ms, cost ${capture.costUsd ?? "n/a"}\n`,
);
process.exit(aborted ? 1 : 0);
