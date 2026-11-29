// Evaluate the actual discovery response; each label belongs to exactly one split.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defaultDist, stdio, rpc, initialize } from "./benchmark-transport.mjs";

export async function selectionTasks() {
    return JSON.parse(
        await readFile(new URL("../tests/fixtures/tool-selection-tasks.json", import.meta.url)),
    );
}

export async function evaluateSelection(splits, verbose = false, dist = defaultDist, baseline = false) {
    const { loadContext } = await import(new URL("client.js", dist));
    const { buildServer, registeredToolsFor } = await import(new URL("server.js", dist));
    const discovery = await import(new URL("tools/discovery.js", dist));
    const env = baseline ? { CLOCKIFY_MCP_DISCOVERY: "1" } : {};
    const server = buildServer(loadContext({}), { discoveryEnv: env });
    const targets = new Map(registeredToolsFor(server));
    for (const name of ["clockify_tools_search", "clockify_tools_write", "clockify_tools_read"])
        targets.delete(name);
    // The old progressive search indexed only domain tools. Its public ranker
    // takes documents; check its first five names against the actual wire response.
    const { rankDocuments } = await import(new URL("agent-docs/search.js", dist));
    const oldDocuments = [...targets]
        .filter(([name]) => !discovery.ALWAYS_ADVERTISED_TOOLS.includes(name))
        .map(([name, tool]) => ({
            key: name,
            name,
            text: `${name} ${tool.title ?? ""} ${tool.description ?? tool.title ?? ""}`.toLowerCase(),
        }));
    const rankedNames = baseline
        ? (query) => rankDocuments(oldDocuments, query).map((item) => item.key)
        : (query) => discovery.rankTools(targets, query);
    const transport = stdio(env, dist);
    const call = rpc(transport, "2025-11-25");
    try {
        await initialize(call, transport, "2025-11-25");
        const result = {};
        const tasks = await selectionTasks();
        for (const split of splits) {
            const ranks = [];
            let reciprocalSum = 0;
            for (const { task, expected } of tasks.filter((row) => row.split === split)) {
                const reply = await call("tools/call", {
                    name: "clockify_tools_search",
                    arguments: { query: task, limit: 5 },
                });
                const data = reply.result.structuredContent.data;
                const names = (baseline ? data.loaded : data.matches).map((match) => match.tool);
                const all = rankedNames(task);
                assert.deepEqual(all.slice(0, 5), names);
                const position = all.findIndex((name) => expected.includes(name));
                if (position >= 0) reciprocalSum += 1 / (position + 1);
                const rank = names.findIndex((name) => expected.includes(name)) + 1;
                if (verbose && !rank) console.error(task, names.join(", "));
                ranks.push(rank);
            }
            const recall = (k) => ranks.filter((rank) => rank && rank <= k).length / ranks.length;
            result[split] = {
                tasks: ranks.length,
                recall1: recall(1),
                recall3: recall(3),
                recall5: recall(5),
                mrr: reciprocalSum / ranks.length,
            };
        }
        return result;
    } finally {
        await transport.close();
        await server.close();
    }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    console.log(await evaluateSelection(process.argv.slice(2), true));
}
