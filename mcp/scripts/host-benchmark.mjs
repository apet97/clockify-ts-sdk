import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, rmdir } from "node:fs/promises";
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
export function parseHost(host, stdout) {
    const rows =
        host === "codex"
            ? stdout
                  .trim()
                  .split("\n")
                  .filter(Boolean)
                  .map((line) => JSON.parse(line))
            : [JSON.parse(stdout)].flat();
    const calls = [];
    let inputTokens = 0,
        outputTokens = 0,
        hasUsage = false;
    for (const row of rows) {
        if (row.usage) {
            inputTokens += row.usage.input_tokens ?? 0;
            if (host === "claude")
                inputTokens +=
                    (row.usage.cache_creation_input_tokens ?? 0) +
                    (row.usage.cache_read_input_tokens ?? 0);
            outputTokens += row.usage.output_tokens ?? 0;
            hasUsage = true;
        }
        if (row.item?.type === "mcp_tool_call" && row.type === "item.completed")
            calls.push(row.item.tool);
        for (const item of row.message?.content ?? [])
            if (item.type === "tool_use") calls.push(item.name);
    }
    return {
        hostCalls: calls,
        inputTokens: hasUsage ? inputTokens : null,
        outputTokens: hasUsage ? outputTokens : null,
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
export async function benchmarkHost({ host, surface, model, tasks }) {
    if (!["claude", "codex", "fake"].includes(host) || !["lean", "full"].includes(surface))
        throw new Error("Unknown host or surface");
    if (host !== "fake" && !model)
        throw new Error("Specify --model to identify the model in the receipt");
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
            const config = { command: process.execPath, args: [bridge, url.port, surface, trace] };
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
                              "json",
                              "--verbose",
                              "--model",
                              model,
                              "--strict-mcp-config",
                              "--mcp-config",
                              configPath,
                              "--no-session-persistence",
                              "--tools",
                              "",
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
                try {
                    const { stdout } = await promisify(execFile)(host, flags, {
                        cwd: dir,
                        env,
                        timeout: 120_000,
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
                ...stats,
                calls,
                requests,
                expectedRoutes,
                upstream,
                correctSelection: matched.length > 0,
                completed: matched.some(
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
        model: model ?? "scripted",
        surface,
        serverCommit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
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
        },
    });
    const tasks = await selectionTasks();
    const receipt = await benchmarkHost({
        ...values,
        tasks: values.limit ? tasks.slice(0, Number(values.limit)) : tasks,
    });
    await writeFile(
        values.output ??
            `host-${values.host}-${values.surface}-${receipt.date.replaceAll(":", "-")}.json`,
        JSON.stringify(receipt, null, 2) + "\n",
    );
}
