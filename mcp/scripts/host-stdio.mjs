// Host benchmark bridge. Only tool names, target names and outcome flags enter
// the trace. Neither credentials, call arguments nor results are persisted.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const [port, surface, trace] = process.argv.slice(2);
if (!/^\d+$/.test(port) || !["lean", "full"].includes(surface))
    throw new Error("Invalid mock configuration");
const base = "http://127.0.0.1:" + port + "/api/v1";
const response = await fetch(base + "/workspaces", { redirect: "error" });
if (!response.ok) throw new Error("Mock initialization failed");
const [workspace] = await response.json();
const child = spawn(process.execPath, [fileURLToPath(new URL("../dist/index.js", import.meta.url))], {
    env: {
        PATH: process.env.PATH,
        CLOCKIFY_API_KEY: crypto.randomUUID(),
        CLOCKIFY_WORKSPACE_ID: workspace.id,
        CLOCKIFY_BASE_URL: base,
        CLOCKIFY_MCP_TOOLS: surface,
    },
    stdio: ["pipe", "pipe", "inherit"],
});
const pending = new Map();
const nameOf = (value) =>
    typeof value === "string" && /^clockify_[a-z_]{1,80}$/.test(value) ? value : undefined;
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === "tools/call") {
        const name = nameOf(params.name);
        const delegated = name === "clockify_tools_read" || name === "clockify_tools_write";
        pending.set(id, { name, target: delegated ? nameOf(params.arguments?.tool) : name });
    }
    child.stdin.write(line + "\n");
});
input.on("close", () => child.stdin.end());
createInterface({ input: child.stdout }).on("line", (line) => {
    const { id, result } = JSON.parse(line);
    const call = pending.get(id);
    if (call) {
        const data = result?.structuredContent;
        appendFileSync(
            trace,
            JSON.stringify({
                ...call,
                ok: data?.ok === true && !data.clarification,
                preview: data?.entity === "confirmation",
            }) + "\n",
        );
        pending.delete(id);
    }
    process.stdout.write(line + "\n");
});
process.on("SIGTERM", () => child.kill());
child.on("close", (code) => {
    input.close();
    process.exitCode = code ?? 1;
});
