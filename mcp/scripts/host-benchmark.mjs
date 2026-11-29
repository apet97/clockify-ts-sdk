import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm, writeFile, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createMockClockifyServer } from "../../scripts/mock-clockify-server.mjs";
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
    request_time_off: ["POST /workspaces/{id}/time-off/requests"],
    schedule_work: ["POST /workspaces/{id}/scheduling/assignments"],
    setup_webhook: ["POST /workspaces/{id}/webhooks"],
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
    return surfaces.flatMap((surface) => (compareSearch ? ["default", "disabled"] : ["default"])
        .map((toolSearch) => ({ surface, toolSearch })));
}

export function parseHost(host, stdout) {
    let rows;
    try {
        rows = [JSON.parse(stdout)].flat();
    } catch {
        rows = stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    }
    const calls = [];
    let inputTokens = null;
    let outputTokens = null;
    let reportedModel = null;
    for (const row of rows) {
        const model = row.message?.model ?? row.model;
        if (typeof model === "string") reportedModel = model;
        if (!reportedModel && row.modelUsage && Object.keys(row.modelUsage).length === 1)
            reportedModel = Object.keys(row.modelUsage)[0];
        if (row.usage && (host === "claude" ? row.type === "result" : row.type === "turn.completed")) {
            if (Number.isFinite(row.usage.input_tokens)) {
                inputTokens = (inputTokens ?? 0) + row.usage.input_tokens;
                if (host === "claude") inputTokens +=
                    (row.usage.cache_creation_input_tokens ?? 0) + (row.usage.cache_read_input_tokens ?? 0);
            }
            if (Number.isFinite(row.usage.output_tokens))
                outputTokens = (outputTokens ?? 0) + row.usage.output_tokens;
        }
        if (row.item?.type === "mcp_tool_call" && row.type === "item.completed")
            calls.push(row.item.tool);
        for (const item of row.message?.content ?? [])
            if (item.type === "tool_use") calls.push(item.name);
    }
    return {
        hostCalls: calls,
        reportedModel,
        inputTokens,
        outputTokens,
        hostFailure: rows.some(
            (row) => row.is_error || row.type === "error" || row.type === "turn.failed",
        ),
    };
}
async function fake(config, task) {
    const client = new Client({ name: "fake-host", version: "1" });
    const hostCalls = [];
    try {
        await client.connect(new StdioClientTransport(config));
        const tools = (await client.listTools()).tools;
        const name = task.expected[0];
        let entry = name;
        if (!tools.some((tool) => tool.name === name)) {
            hostCalls.push("clockify_tools_search");
            const search = await client.callTool({
                name: "clockify_tools_search",
                arguments: { query: task.task, limit: 5 },
            });
            entry = search.structuredContent.data.matches.find(
                (match) => match.tool === name,
            )?.entryPoint;
        }
        if (entry) {
            hostCalls.push(entry);
            await client.callTool({
                name: entry,
                arguments: entry === name ? {} : { tool: name, arguments: {} },
            });
        }
        return { hostCalls, inputTokens: null, outputTokens: null, hostFailure: false };
    } finally {
        await client.close();
    }
}
export async function benchmarkHost({ host, surface, model, tasks, baselineDist, toolSearch = "default", timeoutMs = 120_000 }) {
    if (!["claude", "codex", "fake"].includes(host) || !["baseline", "lean", "full"].includes(surface))
        throw new Error("Unknown host or surface");
    if (host !== "fake" && !model)
        throw new Error("Specify --model to identify the model in the receipt");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error("Invalid per-task timeout");
    if (surface === "baseline" && !baselineDist) throw new Error("Specify --baseline-dist");
    const entry = path.resolve(surface === "baseline" ? baselineDist : path.join(root, "mcp/dist"), "index.js");
    await access(entry);
    const hostVersion = host === "fake" ? "1" : execFileSync(host, ["--version"], {
        encoding: "utf8", timeout: 10_000,
    }).trim();
    const rows = [];
    for (const task of tasks) {
        const mock = createMockClockifyServer();
        const dir = await mkdtemp(path.join(os.tmpdir(), "clockify-host-"));
        const trace = path.join(dir, "calls.jsonl"),
            configPath = path.join(dir, "mcp.json");
        const started = performance.now(),
            requests = [];
        try {
            const url = new URL(await mock.listen());
            const config = { command: process.execPath, args: [bridge, url.port, surface, trace, entry] };
            await writeFile(trace, "");
            const known = operations.map((op) => op.path.replace(/\{[^}]+\}/g, "{id}"));
            mock.server.on("request", (req, res) =>
                res.once("finish", () => {
                    const pathname = new URL(req.url, url).pathname.replace(/^\/api\/v1/, "");
                    const route = known.find((pattern) => {
                        const segments = pattern.split("/"),
                            parts = pathname.split("/");
                        return (
                            segments.length === parts.length &&
                            segments.every((s, i) => s === "{id}" || s === parts[i])
                        );
                    });
                    requests.push({
                        route: req.method + " " + (route ?? "(unmapped)"),
                        status: res.statusCode,
                    });
                }),
            );
            let stats;
            if (host === "fake") stats = await fake(config, task);
            else {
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
                              task.task,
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
                              task.task,
                          ];
                const env = Object.fromEntries(
                    Object.entries(process.env).filter(([key]) => !key.startsWith("CLOCKIFY_")),
                );
                if (host === "claude") {
                    delete env.ENABLE_TOOL_SEARCH;
                    if (toolSearch === "disabled") env.ENABLE_TOOL_SEARCH = "false";
                }
                try {
                    const { stdout } = await promisify(execFile)(host, flags, {
                        cwd: dir,
                        env,
                        timeout: timeoutMs,
                        killSignal: "SIGKILL",
                        maxBuffer: 8 * 1024 * 1024,
                    });
                    stats = parseHost(host, stdout);
                } catch (error) {
                    stats = { hostCalls: [], inputTokens: null, outputTokens: null };
                    if (error.stdout) {
                        try {
                            stats = parseHost(host, error.stdout);
                        } catch {
                            /* The CLI may have stopped mid-event. */
                        }
                    }
                    stats.hostFailure = true;
                    stats.failure = error.killed ? "timeout" : String(error.code ?? error.name);
                }
            }
            const calls = (await readFile(trace, "utf8"))
                .trim()
                .split("\n")
                .filter(Boolean)
                .map((line) => JSON.parse(line));
            const matched = calls.filter((call) => task.expected.includes(call.target));
            const expectedRoutes = task.expected.flatMap(routes);
            const upstream = requests.some(
                (req) => req.status < 300 && expectedRoutes.includes(req.route),
            );
            rows.push({
                task: task.task,
                reportedModel: null,
                ...stats,
                calls,
                requests,
                expectedRoutes,
                upstream,
                correctSelection: matched.length > 0,
                completed: !stats.hostFailure && matched.some(
                    (call) =>
                        call.ok &&
                        !call.preview &&
                        (local.has(call.target.slice(9)) ||
                            requests.some(
                                (req) => req.status < 300 && routes(call.target).includes(req.route),
                            )),
                ),
                wallMs: Math.round(performance.now() - started),
            });
        } catch (error) {
            rows.push({
                task: task.task,
                reportedModel: null,
                hostCalls: [],
                calls: [],
                inputTokens: null,
                outputTokens: null,
                failure: error.killed ? "timeout" : String(error.code ?? error.name),
                correctSelection: false,
                completed: false,
                wallMs: Math.round(performance.now() - started),
            });
        } finally {
            await mock.close();
            for (const file of [trace, configPath]) await rm(file, { force: true });
            await rmdir(dir);
        }
    }
    return {
        date: new Date().toISOString(),
        host,
        hostVersion,
        requestedModel: model ?? null,
        sampleSeed,
        timeoutMs,
        toolSearch: host === "claude" ? toolSearch : null,
        entry,
        reportedModels: [...new Set(rows.map((row) => row.reportedModel).filter(Boolean))],
        surface,
        harnessCommit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
        dirty: !!execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim(),
        rows,
    };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({
        options: {
            host: { type: "string" },
            surface: { type: "string" },
            model: { type: "string" },
            output: { type: "string" },
            limit: { type: "string" },
            tasks: { type: "string" },
            "baseline-dist": { type: "string" },
            "timeout-ms": { type: "string", default: "120000" },
            "compare-tool-search": { type: "boolean" },
        },
    });
    const inventory = await selectionTasks();
    if (values.limit && values.tasks) throw new Error("Choose --tasks or --limit");
    const tasks = values.limit
        ? inventory.slice(0, Number(values.limit))
        : sampleTasks(inventory, values.tasks === undefined ? undefined : Number(values.tasks));
    const runs = [];
    for (const config of configurations(values.host, values.surface, values["baseline-dist"], values["compare-tool-search"])) {
        runs.push(await benchmarkHost({
            host: values.host, model: values.model, tasks, ...config,
            baselineDist: values["baseline-dist"], timeoutMs: Number(values["timeout-ms"]),
        }));
    }
    const output = values.output ?? `host-${values.host}-${runs[0].date.replaceAll(":", "-")}.json`;
    if (values.limit) for (const run of runs) run.sampleSeed = null;
    const receipt = runs.length === 1 ? runs[0] : { runs };
    await writeFile(output, JSON.stringify(receipt, null, 2) + "\n");
    console.log("Wrote " + output);
}
