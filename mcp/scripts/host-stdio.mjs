// Host benchmark bridge. Only tool names, target names and outcome flags enter
// the trace. Neither credentials, call arguments nor results are persisted.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [port, surface, trace, entry] = process.argv.slice(2);
if (!/^\d+$/.test(port) || !["lean", "full", "baseline"].includes(surface))
    throw new Error("Invalid mock configuration");
const base = "http://127.0.0.1:" + port + "/api/v1";
const response = await fetch(base + "/workspaces", { redirect: "error" });
if (!response.ok) throw new Error("Mock initialization failed");
const [workspace] = await response.json();
const connection = String(process.pid);
const child = spawn(process.execPath, ["--import", new URL("./host-loopback.mjs", import.meta.url).href, entry], {
    env: {
        PATH: process.env.PATH,
        BENCH_CONNECTION: connection,
        CLOCKIFY_API_KEY: crypto.randomUUID(),
        CLOCKIFY_WORKSPACE_ID: workspace.id,
        CLOCKIFY_BASE_URL: base,
        ...(surface === "baseline" ? {} : { CLOCKIFY_MCP_TOOLS: surface }),
    },
    stdio: ["pipe", "pipe", "inherit"],
});
const pending = new Map();
const nameOf = (value) =>
    typeof value === "string" && /^clockify_[a-z_]{1,80}$/.test(value) ? value : undefined;
let index = 0;
const write = (event) => appendFileSync(trace, JSON.stringify(event) + "\n");
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === "tools/list") pending.set(id, { list: true });
    if (method === "tools/call") {
        const name = nameOf(params.name);
        const delegated = name === "clockify_tools_read" || name === "clockify_tools_write";
        const args = delegated ? params.arguments?.arguments : params.arguments;
        // The search query and limit are the only arguments recorded: without them a
        // missed selection cannot be told apart from a ranking defect.
        const search = name === "clockify_tools_search" && typeof args?.query === "string"
            ? { query: args.query.slice(0, 200), ...(Number.isInteger(args.limit) ? { limit: args.limit } : {}) } : {};
        const call = { index: connection + "/" + ++index, name, target: delegated ? nameOf(params.arguments?.tool) : name,
            dryRun: args?.dry_run === true, ...search };
        pending.set(id, call);
        write(call);
    }
    child.stdin.write(line + "\n");
});
input.on("close", () => child.stdin.end());
createInterface({ input: child.stdout }).on("line", (line) => {
    const { id, result } = JSON.parse(line);
    const call = pending.get(id);
    if (call?.list) write({ listed: (result?.tools ?? []).map((t) => nameOf(t.name)).filter(Boolean) });
    else if (call) {
        let data = result?.structuredContent;
        if (!data && result?.content?.[0]?.type === "text") {
            try { data = JSON.parse(result.content[0].text); } catch { /* Protocol-level error */ }
        }
        // A target handler emits an action envelope. So does the server's own
        // argument validation (code invalid_request, "Input validation error: ..."),
        // which must not count as a validated target call; nor do executor
        // dispatch failures, whose action is the executor's name.
        const rejectedArguments = data?.ok === false && data.error?.code === "invalid_request" &&
            /^Input validation error\b/.test(data.error?.message ?? "");
        write({ index: call.index, valid: !!data && data.action === call.target && !rejectedArguments,
            ok: data?.ok === true && !data.clarification && !result.isError,
            preview: data?.entity === "confirmation" || !!data?.data?.confirm_token,
            ...(call.name === "clockify_tools_search" ? { found: (data?.data?.matches ?? data?.data?.loaded ?? [])
                .map((match) => nameOf(match.tool)).filter(Boolean) } : {}) });
    }
    pending.delete(id);
    process.stdout.write(line + "\n");
});
process.on("SIGTERM", () => child.kill());
child.on("close", (code) => {
    input.close();
    process.exitCode = code ?? 1;
});
