import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defaultDist, stdio, rpc, initialize, measure } from "./benchmark-transport.mjs";

export async function selectionTasks() {
    return JSON.parse(
        await readFile(new URL("../tests/fixtures/tool-selection-tasks.json", import.meta.url)),
    );
}

export async function evaluateSelection(splits, verbose = false, dist = defaultDist) {
    const { loadContext } = await import(new URL("client.js", dist));
    const { buildServer, registeredToolsFor } = await import(new URL("server.js", dist));
    const discovery = await import(new URL("tools/discovery.js", dist));
    const server = buildServer(loadContext({}), { discoveryEnv: {} });
    const targets = new Map(registeredToolsFor(server));
    for (const name of ["clockify_tools_search", "clockify_tools_write", "clockify_tools_read"])
        targets.delete(name);
    const transport = stdio({}, dist);
    const call = rpc(transport, "2025-11-25");
    try {
        await initialize(call, transport, "2025-11-25");
        const result = {};
        const tasks = await selectionTasks();
        for (const split of splits) {
            const samples = [];
            for (const { task, expected, cohort } of tasks.filter((row) => row.split === split)) {
                const all = discovery.rankTools(targets, task);
                const position = all.findIndex((name) => expected.includes(name));
                const sizes = {};
                let defaultHit = false;
                for (const limit of [3, 5, undefined]) {
                    const reply = await call("tools/call", {
                        name: "clockify_tools_search",
                        arguments: { query: task, limit },
                    });
                    const data = reply.result.structuredContent.data;
                    const names = data.matches.map((match) => match.tool);
                    if (limit === undefined) defaultHit = names.some((name) => expected.includes(name));
                    else {
                        assert.deepEqual(all.slice(0, limit), names);
                        sizes[limit] = measure(reply.result);
                    }
                }
                if (verbose && position !== 0) console.error(task, position + 1, all.slice(0, 3));
                samples.push({ rank: position + 1, defaultHit, sizes, cohort });
            }
            result[split] = summarize(samples.filter((row) => !row.cohort));
            result[split + "Expanded"] = summarize(samples);
        }
        return result;
    } finally {
        await transport.close();
        await server.close();
    }
}
function summarize(samples) {
    const mean = (values) => values.reduce((sum, n) => sum + n, 0) / values.length;
    const recall = (k) => mean(samples.map(({ rank }) => Number(rank > 0 && rank <= k)));
    const responseSize = {};
    for (const k of [3, 5]) {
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
        recallDefault: mean(samples.map(({ defaultHit }) => Number(defaultHit))),
        mrr: mean(samples.map(({ rank }) => rank ? 1 / rank : 0)),
        responseSize,
    };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    console.log(await evaluateSelection(process.argv.slice(2), true));
}
