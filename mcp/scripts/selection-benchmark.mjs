// Evaluate the actual discovery response; each label belongs to exactly one split.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defaultDist, stdio, rpc, initialize, measure } from "./benchmark-transport.mjs";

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
            const samples = [];
            const selected = tasks.filter((row) => row.split === split && (!baseline || !row.cohort));
            for (const { task, expected, cohort } of selected) {
                const all = rankedNames(task);
                const position = all.findIndex((name) => expected.includes(name));
                const sizes = {};
                let defaultHit = false;
                for (const limit of baseline ? [5] : [3, 5, undefined]) {
                    const reply = await call("tools/call", {
                        name: "clockify_tools_search",
                        arguments: { query: task, limit },
                    });
                    const data = reply.result.structuredContent.data;
                    const names = (baseline ? data.loaded : data.matches).map((match) => match.tool);
                    if (limit === undefined) defaultHit = names.some((name) => expected.includes(name));
                    else {
                        assert.deepEqual(all.slice(0, limit), names);
                        sizes[limit] = measure(reply.result);
                    }
                }
                if (verbose && position !== 0) console.error(task, position + 1, all.slice(0, 3));
                samples.push({ rank: position + 1, defaultHit, sizes, cohort });
            }
            result[split] = summarize(samples.filter((row) => !row.cohort), baseline);
            if (!baseline) result[split + "Expanded"] = summarize(samples, false);
        }
        return result;
    } finally {
        await transport.close();
        await server.close();
    }
}
function summarize(samples, baseline) {
    const mean = (values) => values.reduce((sum, n) => sum + n, 0) / values.length;
    const recall = (k) => mean(samples.map(({ rank }) => Number(rank > 0 && rank <= k)));
    const responseSize = {};
    for (const k of baseline ? [5] : [3, 5]) {
        responseSize[k] = {};
        for (const metric of ["bytes", "proxyTokens"]) {
            const values = samples.map(({ sizes }) => sizes[k][metric]).sort((a, b) => a - b);
            responseSize[k][metric] = {
                mean: Math.round(mean(values)),
                p95: values[Math.ceil(values.length * 0.95) - 1],
            };
        }
    }
    return {
        tasks: samples.length,
        recall1: recall(1),
        recall3: recall(3),
        recall5: recall(5),
        ...(baseline ? {} : { recallDefault: mean(samples.map(({ defaultHit }) => Number(defaultHit))) }),
        mrr: mean(samples.map(({ rank }) => rank ? 1 / rank : 0)),
        responseSize,
    };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    console.log(await evaluateSelection(process.argv.slice(2), true));
}
