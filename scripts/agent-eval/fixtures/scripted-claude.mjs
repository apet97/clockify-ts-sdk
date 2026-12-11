#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// A stand-in for claude -p in the driver's own test: it reads the --mcp-config the driver wrote, starts that server,
// runs the plan in SCRIPTED_PLAN, and prints the stream-json lines claude prints. Steps: {"call": tool, "args": {...}}
// runs a tool; {"confirm": true} runs the confirmation the last result offered, as given. SCRIPTED_OUTCOME is the
// self-report. SCRIPTED_END=exit ends with status 2 and no answer, and SCRIPTED_END=hang never ends, as a crashed or
// stuck model would. No model is involved.

const { values } = parseArgs({ strict: false, options: { "mcp-config": { type: "string" } } });
const config = JSON.parse(readFileSync(values["mcp-config"], "utf8"));
const [name, server] = Object.entries(config.mcpServers)[0];
const client = new Client({ name: "scripted-claude", version: "0.0.0" });
await client.connect(new StdioClientTransport({ command: server.command, args: server.args, env: server.env, stderr: "ignore" }));
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const { tools } = await client.listTools();
emit({ type: "system", subtype: "init", tools: ["StructuredOutput", ...tools.map((tool) => `mcp__${name}__${tool.name}`)], mcp_servers: [{ name, status: "connected" }] });
let last;
let id = 0;
for (const step of JSON.parse(process.env.SCRIPTED_PLAN ?? "[]")) {
    let tool = step.call;
    let args = step.args ?? {};
    if (step.confirm) {
        const action = (last?.next ?? []).find((item) => JSON.stringify(item.args ?? {}).includes("confirm_token"));
        if (!action) break;
        ({ tool, args = {} } = action);
    }
    id += 1;
    emit({ type: "assistant", message: { content: [{ type: "tool_use", id: `t${id}`, name: `mcp__${name}__${tool}`, input: args }] } });
    const result = await client.callTool({ name: tool, arguments: args });
    const text = result.content.map((part) => part.text ?? "").join("");
    last = JSON.parse(text);
    emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${id}`, content: [{ type: "text", text }] }] } });
    // The driver moves the clock when it reads a result; a model's next turn takes seconds, so wait as one would.
    await new Promise((resolve) => setTimeout(resolve, 400));
}
if (process.env.SCRIPTED_END === "hang") await new Promise(() => setInterval(() => {}, 60_000));
if (process.env.SCRIPTED_END === "exit") {
    await client.close();
    process.exit(2);
}
await client.close();
emit({ type: "result", num_turns: id + 1, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 }, structured_output: JSON.parse(process.env.SCRIPTED_OUTCOME ?? '{"outcome":"completed","summary":"scripted"}') });
