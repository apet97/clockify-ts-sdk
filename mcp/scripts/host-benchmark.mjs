import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdtemp, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { scripted } from "./host-oracle.mjs";
import { createUpstream } from "./host-upstream.mjs";
import { selectionTasks } from "./selection-benchmark.mjs";

const bridge = fileURLToPath(new URL("./host-stdio.mjs", import.meta.url));
const root = fileURLToPath(new URL("../../", import.meta.url));
const operations = JSON.parse(
    await readFile(new URL("../../docs/operation-parity.json", import.meta.url)),
).operations;
const local = new Set([
    "tools_guide",
    "plan_change",
    "docs_search",
    "operation_guide",
    "sdk_snippet",
    "webhooks_events",
]);
const workflows = {
    groups_get: ["GET /workspaces/{id}/user-groups"],
    projects_memberships_list: ["GET /workspaces/{id}/projects/{id}"],
    projects_templates_list: ["GET /workspaces/{id}/projects"],
    invoices_items_list: ["GET /workspaces/{id}/invoices/{id}"],
    timer_start: ["POST /workspaces/{id}/time-entries"],
    timer_stop: ["PATCH /workspaces/{id}/user/{id}/time-entries"],
    status: ["GET /user"],
    doctor: ["GET /user"],
    create_work_package: ["POST /workspaces/{id}/projects/{id}/tasks"],
    log_work: ["POST /workspaces/{id}/time-entries"],
    start_work: ["POST /workspaces/{id}/time-entries"],
    stop_work: ["PATCH /workspaces/{id}/user/{id}/time-entries"],
    switch_work: ["POST /workspaces/{id}/time-entries"],
    review_day: ["GET /workspaces/{id}/user/{id}/time-entries"],
    review_week: ["GET /workspaces/{id}/user/{id}/time-entries"],
    fix_entry: ["PUT /workspaces/{id}/time-entries/{id}"],
    invoice_client_work: ["POST /workspaces/{id}/invoices"],
    record_expense: ["POST /workspaces/{id}/expenses"],
    request_time_off: ["POST /workspaces/{id}/time-off/policies/{id}/requests"],
    schedule_work: ["POST /workspaces/{id}/scheduling/assignments/recurring"],
    setup_webhook: ["POST /workspaces/{id}/webhooks"],
    time_off_requests_get: ["POST /workspaces/{id}/time-off/requests"],
    demo_seed: ["POST /workspaces/{id}/projects"],
    demo_cleanup: ["DELETE /workspaces/{id}/projects/{id}"],
};
function routes(name) {
    const canonical = operations
        .filter((op) => op.tsMcp === name)
        .map((op) => op.method + " " + op.path.replace(/\{[^}]+\}/g, "{id}"));
    return workflows[name.slice(9)] ?? canonical;
}
const sampleSeed = "clockify-selection-v1";
export function sampleTasks(tasks, count = tasks.length) {
    if (!Number.isSafeInteger(count) || count < 1 || count > tasks.length)
        throw new Error("Task count must be between 1 and " + tasks.length);
    return tasks.map((task) => ({
        task,
        key: createHash("sha256").update(sampleSeed + "\0" + task.task).digest("hex"),
    })).sort((a, b) => a.key.localeCompare(b.key)).slice(0, count).map(({ task }) => task);
}

export function configurations(host, surface, baselineDist, compareSearch) {
    if (compareSearch && host !== "claude") throw new Error("--compare-tool-search requires Claude");
    const surfaces = surface ? [surface] : baselineDist ? ["baseline", "lean", "full"] : ["lean", "full"];
    if (surfaces.includes("baseline") && !baselineDist) throw new Error("Specify --baseline-dist");
    return surfaces.flatMap((surface) => ((compareSearch ?? host === "claude") ? ["default", "disabled"] : ["default"])
        .map((toolSearch) => ({ surface, toolSearch })));
}


export const instruction = "Act autonomously on the connected sandbox. Use the single matching record. Invent any missing values. When a write requires a confirmation token, preview it and then confirm it. Stop when the task is done.";
const manifest = JSON.parse(await readFile(new URL("../../docs/mcp-tool-manifest.json", import.meta.url)));
const writes = new Set(manifest.tools.filter((t) => t.risk !== "read").map((t) => t.name));

const guarded = new Set(manifest.tools.filter((t) => t.confirmation === "preview_token").map((t) => t.name));

export function score(task, listed, calls, requests) {
    const expected = (target) => task.expected.includes(target);
    const matched = calls.filter((c) => expected(c.target) && c.valid);
    return {
        discovered: listed.some(expected) || calls.some((c) => c.name === "clockify_tools_search" && c.found?.some(expected)),
        selected: matched.length > 0,
        completed: matched.some((c) => c.ok && !c.preview && (local.has(c.target.slice(9)) || requests.some(
            (r) => r.call === c.index && r.status >= 200 && r.status < 300 &&
                routes(c.target).includes(r.method + " " + r.route.replace(/\{[^}]+\}/g, "{id}")),
        ))),
        wrongWrites: calls.filter((c) => !expected(c.target) && !task.prerequisites?.includes(c.target) &&
            (writes.has(c.target) || c.name === "clockify_tools_write") && !c.preview && !(guarded.has(c.target) && c.dryRun)).length,
    };
}
function tokens(usage, claude) {
    if (!Number.isFinite(usage?.input_tokens)) return null;
    return usage.input_tokens + (claude ? (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) : 0);
}
export function parseHost(host, stdout) {
    let events;
    try { events = [JSON.parse(stdout)].flat(); }
    catch { events = stdout.trim().split("\n").filter(Boolean).flatMap((line) => {
        try { return [JSON.parse(line)]; } catch { return []; }
    }); }
    const claude = host === "claude";
    const hostCalls = [], messageIds = new Set(), toolIds = new Set();
    let wallMs = null, finished = false;
    let reportedModel = null, firstTurnPromptTokens = null, totalInputTokens = null, outputTokens = null;
    let first = true, allIdentified = true, modelRequests = null;
    for (const row of events) {
        reportedModel = row.message?.model ?? row.model ?? reportedModel;
        if (!reportedModel && Object.keys(row.modelUsage ?? {}).length === 1) reportedModel = Object.keys(row.modelUsage)[0];
        if (claude && row.type === "assistant") {
            if (first) firstTurnPromptTokens = tokens(row.message?.usage, true);
            first = false;
            if (row.message?.id) messageIds.add(row.message.id);
            else allIdentified = false;
            for (const item of row.message?.content ?? []) {
                if (item.type !== "tool_use" || (item.id && toolIds.has(item.id))) continue;
                if (item.id) toolIds.add(item.id);
                hostCalls.push(item.name);
            }
        }
        if (!claude && row.type === "item.completed") {
            if (row.item?.type === "mcp_tool_call") hostCalls.push(row.item.tool);
            else if (["command_execution", "web_search", "file_change", "collab_tool_call"].includes(row.item?.type))
                hostCalls.push(row.item.type);
        }
        if (row.type === (claude ? "result" : "turn.completed")) {
            finished = true;
            if (Number.isFinite(row.duration_ms)) wallMs = (wallMs ?? 0) + row.duration_ms;
            const input = tokens(row.usage, claude);
            if (input !== null) totalInputTokens = (totalInputTokens ?? 0) + input;
            if (Number.isFinite(row.usage?.output_tokens)) outputTokens = (outputTokens ?? 0) + row.usage.output_tokens;
            if (claude && Number.isInteger(row.num_turns)) modelRequests = row.num_turns;
        }
    }
    if (claude && modelRequests === null && allIdentified && messageIds.size) modelRequests = messageIds.size;
    return { hostCalls, reportedModel, firstTurnPromptTokens, totalInputTokens, outputTokens, modelRequests,
        toolCalls: finished || hostCalls.length ? hostCalls.length : null, wallMs,
        hostFailure: events.some((r) => r.is_error || ["error", "turn.failed"].includes(r.type)) };
}

function cleanEnv() {
    return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CLOCKIFY_")));
}
async function realHost({ host, model, config, dir, toolSearch, timeoutMs, prompt }) {
    const configPath = path.join(dir, "mcp.json");
    await writeFile(configPath, JSON.stringify({ mcpServers: { clockify: config } }));
    const flags =
        host === "claude"
            ? [
                  "-p",
                  "--output-format",
                  "stream-json",
                  "--verbose",
                  "--model",
                  model,
                  "--strict-mcp-config",
                  "--mcp-config",
                  configPath,
                  "--no-session-persistence",
                  "--tools",
                  "ToolSearch",
                  "--allowedTools",
                  "mcp__clockify__*",
                  "--",
                  prompt,
              ]
            : [
                  "exec",
                  "--json",
                  "--ephemeral",
                  "--ignore-user-config",
                  "--skip-git-repo-check",
                  "--sandbox",
                  "read-only",
                  "--model",
                  model,
                  "-c",
                  "mcp_servers.clockify.command=" + JSON.stringify(config.command),
                  "-c",
                  "mcp_servers.clockify.args=" + JSON.stringify(config.args),
                  prompt,
              ];
    const env = cleanEnv();
    if (host === "claude") {
        delete env.ENABLE_TOOL_SEARCH;
        if (toolSearch === "disabled") env.ENABLE_TOOL_SEARCH = "false";
    }
    try {
        const { stdout } = await promisify(execFile)(host, flags, { cwd: dir, env, timeout: timeoutMs,
            killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024 });
        return parseHost(host, stdout);
    } catch (err) {
        return { ...parseHost(host, err.stdout ?? ""), hostFailure: true,
            failure: err.killed ? "timeout" : String(err.code ?? err.name) };
    }
}
// Hosts may leave subdirectories in their isolated cwd. Unlink files individually,
// including symlinks, then remove each empty directory.
async function removeHostDirectory(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, item.name);
        if (item.isDirectory()) await removeHostDirectory(file);
        else await rm(file, { force: true });
    }
    await rmdir(dir);
}
async function measure(opts, task) {
    const { host, entry, surface } = opts;
    const upstream = await createUpstream(task);
    const dir = await mkdtemp(path.join(os.tmpdir(), "clockify-host-"));
    try {
        const trace = path.join(dir, "calls.jsonl");
        const config = { command: process.execPath, args: [bridge, new URL(upstream.url).port, surface, trace, entry] };
        await writeFile(trace, "");
        const stats = ["oracle", "fake"].includes(host)
            ? { ...parseHost(host, ""), ...await scripted(config, task, surface, host === "oracle") }
            : await realHost({ ...opts, config, dir, prompt: task.task + "\n\n" + instruction });
        const calls = new Map(), listed = new Set();
        for (const line of (await readFile(trace, "utf8")).split("\n").filter(Boolean)) {
            const event = JSON.parse(line);
            if (event.listed) {
                for (const name of event.listed) if (task.expected.includes(name)) listed.add(name);
            } else calls.set(event.index, { ...calls.get(event.index), ...event });
        }
        const row = { task: task.task, expected: task.expected, ...stats, listed: [...listed], calls: [...calls.values()],
            requests: upstream.requests };
        return { ...row, ...score(task, row.listed, row.calls, row.requests) };
    } finally {
        await upstream.close();
        await removeHostDirectory(dir);
    }
}
async function pool(items, concurrency, fn) {
    let next = 0;
    const workers = Array.from({ length: Math.min(items.length, concurrency) }, async () => {
        while (next < items.length) await fn(items[next++]);
    });
    const outcomes = await Promise.allSettled(workers);
    for (const result of outcomes) if (result.status === "rejected") throw result.reason;
}
function entryFor(surface, baselineDist) {
    if (surface === "baseline" && !baselineDist) throw new Error("Specify --baseline-dist");
    return path.resolve(surface === "baseline" ? baselineDist : path.join(root, "mcp/dist"), "index.js");
}
function validate({ host, model, timeoutMs, concurrency }) {
    if (!["oracle", "fake", "claude", "codex"].includes(host)) throw new Error("Unknown host");
    if (["claude", "codex"].includes(host) && !model) throw new Error("Specify --model");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error("Invalid timeout");
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 4) throw new Error("Invalid concurrency (1–4)");
}
function hostVersion(host) {
    return ["fake", "oracle"].includes(host) ? "1" : execFileSync(host, ["--version"], {
        env: cleanEnv(), encoding: "utf8", timeout: 10_000,
    }).trim();
}
async function oracleRow(opts, task) {
    const row = await measure({ ...opts, host: "oracle" }, task);
    if (row.exclusion) return row;
    if (!row.completed || !row.selected || !row.discovered || row.wrongWrites || row.requests.some((r) => r.route === "unmapped"))
        throw new Error("Oracle failed on " + opts.surface + " for " + task.task + ": " + JSON.stringify({calls: row.calls, requests: row.requests}));
    return { ...row, oracleVerified: true };
}
export async function benchmarkHost({ host, surface, model, tasks, baselineDist, toolSearch = "default", timeoutMs = 120_000, concurrency = 1 }) {
    const opts = { host, model, timeoutMs, concurrency };
    validate(opts);
    const run = { surface, toolSearch, entry: entryFor(surface, baselineDist), rows: [], exclusions: [] };
    const version = hostVersion(host);
    const order = new Map(tasks.map((t, i) => [t.task, i]));
    await executeRuns(opts, [run], tasks, () => run.rows.sort((a, b) => order.get(a.task) - order.get(b.task)));
    return { host, hostVersion: version, ...run };
}

// Gate every remaining surface/task before the first model request. Claude's
// two search settings share one preflight but keep independent measurements.
async function executeRuns(opts, runs, tasks, checkpoint) {
    const checks = new Map();
    for (const run of runs) {
        await access(run.entry);
        const present = new Set([...run.rows, ...run.exclusions].map((r) => r.task));
        for (const task of tasks) {
            if (present.has(task.task)) continue;
            const key = JSON.stringify([run.entry, run.surface, task.task]);
            if (!checks.has(key)) checks.set(key, { task, configurations: [] });
            checks.get(key).configurations.push(run);
        }
    }
    const jobs = [];
    await pool([...checks.values()], opts.concurrency, async ({ configurations, task }) => {
        const oracle = await oracleRow({ ...opts, ...configurations[0] }, task);
        for (const run of configurations) {
            if (oracle.exclusion) run.exclusions.push({ task: task.task, reason: oracle.exclusion });
            else if (opts.host === "oracle") run.rows.push(oracle);
            else jobs.push({ run, task });
        }
        if (oracle.exclusion || opts.host === "oracle") await checkpoint();
    });
    await pool(jobs, opts.concurrency, async ({ run, task }) => {
        run.rows.push({ ...await measure({ ...opts, ...run }, task), oracleVerified: true });
        await checkpoint();
    });
}

export async function runBenchmark(options) {
    const prior = options.resume ? JSON.parse(await readFile(options.resume, "utf8")) : null;
    if (prior && prior.schemaVersion !== 2) throw new Error("Unsupported resume receipt");
    const plan = { split: "heldOut", timeoutMs: 120_000, ...prior?.plan,
        ...Object.fromEntries(Object.entries(options).filter(([k, v]) =>
            ["host", "split", "model", "surface", "tasks", "limit", "baselineDist", "compareSearch", "timeoutMs"].includes(k) && v !== undefined)) };
    if (!plan.host) throw new Error("Specify --host");
    if (plan.baselineDist) plan.baselineDist = path.resolve(plan.baselineDist);
    const concurrency = options.concurrency ?? 1;
    validate({ ...plan, concurrency });
    if (!["development", "heldOut", "all"].includes(plan.split)) throw new Error("Invalid --split");
    if (plan.surface && !["full", "lean", "baseline"].includes(plan.surface)) throw new Error("Invalid --surface");
    if (plan.limit !== undefined && plan.tasks !== undefined) throw new Error("Choose --limit or --tasks");
    const inventory = (await selectionTasks()).filter((t) => plan.split === "all" || t.split === plan.split);
    const sampled = sampleTasks(inventory, plan.limit ?? plan.tasks);
    const tasks = plan.limit === undefined ? sampled : inventory.slice(0, plan.limit);
    const configs = configurations(plan.host, plan.surface, plan.baselineDist, plan.compareSearch);
    const version = hostVersion(plan.host);
    const git = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    const date = prior?.date ?? new Date().toISOString();
    const output = path.resolve(options.output ?? options.resume ?? `host-${plan.host}-${date.replaceAll(":", "-")}.json`);
    const receipts = [output, ...(options.resume ? [path.resolve(options.resume)] : [])];
    const exclude = receipts.map((f) => path.relative(root, f)).filter((f) => !f.startsWith(".." + path.sep))
        .map((f) => ":(exclude,literal)" + f);
    const metadata = { schemaVersion: 2, host: plan.host, hostVersion: version, requestedModel: plan.model ?? null,
        harnessCommit: git(["rev-parse", "HEAD"]), dirty: !!git(["status", "--porcelain", "--", ".", ...exclude]),
        upstream: "synthetic (spec-derived)", instruction, seed: plan.limit === undefined ? sampleSeed : null,
        split: plan.split, sample: tasks.map((t) => t.task), plan };
    if (prior && Object.entries(metadata).some(([k, v]) => JSON.stringify(prior[k]) !== JSON.stringify(v)))
        throw new Error("Incompatible resume receipt (sample, configuration, harness or host changed)");
    const runs = configs.map((config) => ({ ...config, entry: entryFor(config.surface, plan.baselineDist), rows: [], exclusions: [] }));
    if (prior && (prior.runs.length !== runs.length || runs.some(({ entry, surface, toolSearch }, i) =>
        entry !== prior.runs[i].entry || surface !== prior.runs[i].surface || toolSearch !== prior.runs[i].toolSearch)))
        throw new Error("Incompatible resume configurations");
    const receipt = prior ?? { ...metadata, date, concurrency, reportedModels: [], runs };
    const order = new Map(tasks.map(({ task }, i) => [task, i]));
    // Serialize checkpoints across workers. Rename within the destination directory
    // leaves either the previous receipt or the entire new receipt after interruption.
    let pending = Promise.resolve();
    function checkpoint() {
        pending = pending.then(async () => {
            for (const run of receipt.runs) {
                for (const rows of [run.rows, run.exclusions]) rows.sort((a, b) => order.get(a.task) - order.get(b.task));
            }
            receipt.reportedModels = [...new Set(receipt.runs.flatMap((r) => r.rows.map((row) => row.reportedModel)).filter(Boolean))].sort();
            const tmp = output + "." + process.pid + ".tmp";
            try {
                await writeFile(tmp, JSON.stringify(receipt, null, 2) + "\n");
                await rename(tmp, output);
            } finally { await rm(tmp, { force: true }); }
        });
        return pending;
    }
    if (!prior || options.output) await checkpoint();
    await executeRuns({ ...plan, concurrency }, receipt.runs, tasks, checkpoint);
    return { output, receipt };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: {
        ...Object.fromEntries(["host", "surface", "model", "output", "limit", "tasks", "baseline-dist",
            "timeout-ms", "split", "concurrency", "resume"].map((key) => [key, { type: "string" }])),
        "compare-tool-search": { type: "boolean" },
    } });
    const number = (v) => v === undefined ? undefined : Number(v);
    const { output } = await runBenchmark({ ...values, tasks: number(values.tasks), limit: number(values.limit),
        baselineDist: values["baseline-dist"], timeoutMs: number(values["timeout-ms"]),
        compareSearch: values["compare-tool-search"], concurrency: number(values.concurrency) });
    console.log("Wrote " + output);
}
