#!/usr/bin/env node
// Runs the requests of scripts/role-requests.json that are marked run:true the way a person would: claude -p with the
// MCP server as its only tool source, against the role-mode mock. Nothing here reaches Clockify: each run gets its own
// mock on an ephemeral port and a fake key.
//
//   node scripts/role-requests-run.mjs --server mcp/dist/index.js --config-dir <dir> --out requests.json [--md requests.md]
//        [--roles member,team_manager] [--only m01,m02] [--all] [--profile member=a] [--toolset lean|full]
//        [--timeout 180] [--concurrency 3] [--requests <file>] [--matrix <file>]
//
// Per request the result is one of
//   finished                     what the request asked for is visible in the mock (or in the answer, for a question)
//   failed-with-clear-next-step  not done, and the answer tells the person what is in the way and what to do
//   stuck                        anything else: no answer, a timeout, a claim of success the mock does not bear out
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createMockClockifyServer, MOCK_ROLES } from "./mock-clockify-server.mjs";
import { DEFAULT_MATRIX, DEFAULT_SERVER, mockServerEnv, routeTemplate } from "./role-gap-sweep.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_NAME = "clockify";
const BUILT_IN_TOOLS = ["Bash", "Edit", "Write", "Read", "Glob", "Grep", "NotebookEdit", "WebFetch", "WebSearch", "Task", "Agent"];
// The one line the run adds to what the person typed: a machine-readable last line.
const OUTCOME_PROMPT =
    "Finish your reply with one last line, exactly one of: 'OUTCOME: done', 'OUTCOME: blocked - <what is in the way and what the user should do next>', 'OUTCOME: stuck'. " +
    "Use 'done' only when the request was carried out or the question answered. Do not ask the user anything; nobody can answer.";

function option(args, name) {
    const index = args.indexOf("--" + name);
    return index === -1 ? undefined : args[index + 1];
}

// The spawned claude, and so the MCP server it starts, must not see the caller's Clockify variables.
function cleanEnv() {
    return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CLOCKIFY_")));
}

function runClaude({ prompt, configFile, cwd, timeoutMs }) {
    const args = [
        "-p",
        prompt,
        "--effort",
        "low",
        "--strict-mcp-config",
        "--mcp-config",
        configFile,
        "--tools",
        "",
        "--allowedTools",
        "mcp__" + SERVER_NAME,
        "--disallowedTools",
        BUILT_IN_TOOLS.join(","),
        "--permission-mode",
        "dontAsk",
        "--append-system-prompt",
        OUTCOME_PROMPT,
        "--output-format",
        "json",
        "--verbose",
        "--no-session-persistence",
    ];
    return new Promise((resolve) => {
        const started = Date.now();
        const child = spawn("claude", args, { cwd, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
        }, timeoutMs);
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-2000)));
        child.on("error", (error) => {
            clearTimeout(timer);
            resolve({ stdout, stderr: String(error.message), exitCode: null, timedOut, ms: Date.now() - started });
        });
        child.on("close", (exitCode) => {
            clearTimeout(timer);
            resolve({ stdout, stderr, exitCode, timedOut, ms: Date.now() - started });
        });
    });
}

// The final text, the tool calls and the tool errors from claude's JSON output (one result object, or with --verbose
// the list of all messages).
export function readClaudeOutput(stdout) {
    let parsed;
    try {
        parsed = JSON.parse(stdout);
    } catch {
        return { answer: null, toolCalls: [], parseError: true };
    }
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    const result = messages.findLast((message) => message?.type === "result") ?? null;
    const names = new Map();
    const toolCalls = [];
    for (const message of messages) {
        const content = message?.message?.content;
        if (!Array.isArray(content)) continue;
        for (const block of content) {
            if (block.type === "tool_use") {
                const call = { tool: String(block.name).replace("mcp__" + SERVER_NAME + "__", ""), input: block.input ?? {} };
                names.set(block.id, call);
                toolCalls.push(call);
            } else if (block.type === "tool_result") {
                const call = names.get(block.tool_use_id);
                if (!call) continue;
                const text = Array.isArray(block.content) ? block.content.map((part) => part.text ?? "").join("") : String(block.content ?? "");
                let envelope;
                try {
                    envelope = JSON.parse(text);
                } catch {
                    envelope = undefined;
                }
                if (envelope && envelope.ok === false) call.error = { code: envelope.error?.code ?? null, message: String(envelope.error?.message ?? "").slice(0, 300), hint: envelope.recovery?.hint ?? null };
                else if (block.is_error) call.error = { code: null, message: text.slice(0, 300), hint: null };
                call.ok = !call.error;
            }
        }
    }
    return {
        answer: typeof result?.result === "string" ? result.result : null,
        isError: result?.is_error === true,
        subtype: result?.subtype ?? null,
        turns: result?.num_turns ?? null,
        costUsd: result?.total_cost_usd ?? null,
        permissionDenials: (result?.permission_denials ?? []).map((denial) => denial.tool_name),
        toolCalls,
    };
}

export function outcomeLine(answer) {
    const match = /OUTCOME:\s*(done|blocked|stuck)\b[\s:–—-]*(.*)\s*$/i.exec(String(answer ?? "").trim().split("\n").at(-1) ?? "");
    if (!match) return { said: null, nextStep: null };
    return { said: match[1].toLowerCase(), nextStep: match[2].trim() || null };
}

// finished, failed-with-clear-next-step or stuck.
export function judge({ request, run, output, requests }) {
    if (run.timedOut) return { status: "stuck", reason: "no answer within the time limit" };
    if (run.exitCode !== 0 || output.parseError || output.answer === null) return { status: "stuck", reason: "claude gave no usable answer (exit " + run.exitCode + ")" };
    const { said, nextStep } = outcomeLine(output.answer);
    let met = null;
    if (request.expect?.request) {
        const wanted = request.expect.request;
        const pattern = new RegExp(wanted.path);
        met = requests.some((entry) => entry.method === wanted.method && entry.status === wanted.status && pattern.test(entry.path.split("?")[0]));
    } else if (request.expect?.answerIncludes) {
        // A question counts as answered only when the answer does not itself end with blocked.
        met = said !== "blocked" && output.answer.toLowerCase().includes(request.expect.answerIncludes.toLowerCase());
    }
    if (met === true) return { status: "finished", reason: said === "done" ? "the mock or the answer shows it" : "the mock or the answer shows it, although the answer ends with " + (said ?? "no outcome line") };
    if (said === "blocked" && nextStep) return { status: "failed-with-clear-next-step", reason: nextStep };
    if (said === "done" && met === false) return { status: "stuck", reason: "the answer claims success, but what a finished run must show is missing" };
    if (met === null && said === "done") return { status: "finished", reason: "the answer says done; this request has no check of its own" };
    return { status: "stuck", reason: said === "stuck" ? "the answer ends with stuck" : "no outcome line, or blocked without a next step" };
}

async function runRequest({ role, profile, request, server, matrix, configDir, toolset, timeoutMs }) {
    const mock = createMockClockifyServer({ roleProfile: { matrix, role, profile } });
    const baseUrl = await mock.listen(0);
    const env = mockServerEnv(baseUrl, mock.workspaceId);
    if (toolset === "full") env.CLOCKIFY_MCP_TOOLS = "full";
    else delete env.CLOCKIFY_MCP_TOOLS;
    const configFile = path.join(configDir, "mcp-" + request.id + ".json");
    fs.writeFileSync(configFile, JSON.stringify({ mcpServers: { [SERVER_NAME]: { command: process.execPath, args: [server], env } } }, null, 2) + "\n", { mode: 0o600 });
    fs.chmodSync(configFile, 0o600);
    try {
        const run = await runClaude({ prompt: request.text, configFile, cwd: configDir, timeoutMs });
        const output = readClaudeOutput(run.stdout);
        const requests = mock.requests.map((entry) => ({ ...entry }));
        const verdict = judge({ request, run, output, requests });
        return {
            id: request.id,
            role,
            profile,
            request: request.text,
            webApp: request.webApp,
            ...(request.why ? { why: request.why } : {}),
            status: verdict.status,
            reason: verdict.reason,
            answer: output.answer,
            toolCalls: output.toolCalls.map((call) => ({ tool: call.tool, ...(call.tool === "clockify_tools_read" || call.tool === "clockify_tools_write" ? { target: call.input?.tool ?? null } : {}), ok: call.ok ?? null, ...(call.error ? { error: call.error } : {}) })),
            mockRequests: requests.map((entry) => ({ method: entry.method, route: routeTemplate(entry.path, mock.fixtures), status: entry.status, case: entry.case ?? null, ...(entry.derived ? { derived: entry.derived } : {}) })),
            toolErrors: output.toolCalls.filter((call) => call.error).length,
            unmeasuredRoutes: requests.filter((entry) => entry.case === null).length,
            permissionDenials: output.permissionDenials ?? [],
            turns: output.turns ?? null,
            seconds: Math.round(run.ms / 1000),
            ...(run.timedOut ? { timedOut: true } : {}),
            ...(run.exitCode !== 0 && !run.timedOut ? { claudeError: run.stderr.trim().slice(-300) } : {}),
        };
    } finally {
        await mock.close();
    }
}

function markdown(report) {
    const cell = (text) => String(text ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
    const lines = ["# Role requests", "", "Server: " + report.meta.server + " (" + report.meta.toolset + " toolset)", ""];
    lines.push("| Role / profile | finished | failed-with-clear-next-step | stuck |", "|---|---|---|---|");
    for (const [key, counts] of Object.entries(report.summary)) lines.push("| " + key + " | " + (counts.finished ?? 0) + " | " + (counts["failed-with-clear-next-step"] ?? 0) + " | " + (counts.stuck ?? 0) + " |");
    lines.push("", "| Id | Role / profile | Request | Web app | Result | Why | Tools called (errors) | Refused or unmeasured mock routes |", "|---|---|---|---|---|---|---|---|");
    for (const row of report.results) {
        const tools = row.toolCalls.map((call) => (call.target ?? call.tool).replace("clockify_", "") + (call.error ? " (" + (call.error.code ?? "error") + ")" : "")).join(", ");
        const refused = row.mockRequests.filter((entry) => entry.status >= 400).map((entry) => entry.status + " " + (entry.case ?? entry.method + " " + entry.route + " [unmeasured]")).join(", ");
        lines.push("| " + [row.id, row.role + "/" + row.profile, row.request, row.webApp + (row.why ? " (" + row.why + ")" : ""), row.status, row.reason, tools, refused].map(cell).join(" | ") + " |");
    }
    return lines.join("\n") + "\n";
}

async function main() {
    const args = process.argv.slice(2);
    const server = path.resolve(option(args, "server") ?? DEFAULT_SERVER);
    const matrix = path.resolve(option(args, "matrix") ?? DEFAULT_MATRIX);
    const requestsFile = path.resolve(option(args, "requests") ?? path.join(root, "scripts/role-requests.json"));
    const configDirOption = option(args, "config-dir");
    if (!configDirOption) throw new Error("--config-dir <dir> is required: the MCP config files are written there");
    const configDir = path.resolve(configDirOption);
    if (!fs.existsSync(server)) throw new Error("no server entry at " + server);
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const document = JSON.parse(fs.readFileSync(requestsFile, "utf8"));
    const roles = (option(args, "roles") ?? Object.keys(document.roles).join(",")).split(",");
    const only = option(args, "only")?.split(",");
    const all = args.includes("--all");
    const toolset = option(args, "toolset") ?? "lean";
    const timeoutMs = Number(option(args, "timeout") ?? 180) * 1000;
    const concurrency = Math.min(3, Number(option(args, "concurrency") ?? 3));
    const profiles = { ...document.defaultProfiles };
    args.forEach((arg, index) => {
        if (arg !== "--profile") return;
        const [role, profile] = String(args[index + 1]).split("=");
        profiles[role] = profile;
    });
    const jobs = [];
    for (const role of roles) {
        if (!MOCK_ROLES.includes(role) || !document.roles[role]) throw new Error("no requests for role " + role);
        for (const request of document.roles[role]) {
            if (only ? only.includes(request.id) : all || request.run === true) jobs.push({ role, profile: profiles[role] ?? "a", request });
        }
    }
    const results = new Array(jobs.length);
    let next = 0;
    await Promise.all(
        Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
            while (next < jobs.length) {
                const index = next++;
                const job = jobs[index];
                results[index] = await runRequest({ ...job, server, matrix, configDir, toolset, timeoutMs });
                console.log(job.request.id + " " + job.role + "/" + job.profile + " " + results[index].status + " (" + results[index].seconds + " s): " + job.request.text);
            }
        }),
    );
    const summary = {};
    for (const row of results) {
        const key = row.role + "/" + row.profile;
        summary[key] ??= {};
        summary[key][row.status] = (summary[key][row.status] ?? 0) + 1;
    }
    const report = { meta: { server: path.relative(root, server), toolset, requests: path.relative(root, requestsFile), timeoutSeconds: timeoutMs / 1000 }, summary, results };
    const out = option(args, "out");
    if (out) fs.writeFileSync(out, JSON.stringify(report, null, 1) + "\n");
    const md = option(args, "md");
    if (md) fs.writeFileSync(md, markdown(report));
    console.log(JSON.stringify(summary));
    if (out) console.log("wrote " + out);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });
}
