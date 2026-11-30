import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import {
    stdio,
    http,
    httpRuntime,
    defaultDist,
    rpc,
    initialize,
    measure,
    legacy,
    modern,
} from "./benchmark-transport.mjs";
import { evaluateSelection } from "./selection-benchmark.mjs";
import { workflows } from "./workflow-benchmark.mjs";

function latencies(samples) {
    samples.sort((a, b) => a - b);
    return { min: Math.round(samples[0]), median: Math.round(samples[Math.floor(samples.length / 2)]) };
}
const surfaces = [
    ["lean", {}, undefined],
    ["full", { CLOCKIFY_MCP_TOOLS: "full" }, "all"],
    ["full,group:api", { CLOCKIFY_MCP_TOOLS: "full,group:api" }, "all,group:api"],
    ["lean,reports", { CLOCKIFY_MCP_TOOLS: "lean,reports" }, "reports"],
    ["lean,group:reports", { CLOCKIFY_MCP_TOOLS: "lean,group:reports" }, "group:reports"],
];

async function profile(kind, surface, env, categories, era, dist, runtime, mode) {
    const initTimes = [],
        listTimes = [];
    let metrics;
    const samples = mode === "contract" ? 1 : mode === "latency" ? 3 : 9;
    for (let i = 0; i < samples; i++) {
        const start = performance.now();
        const transport = kind === "stdio" ? stdio(env, dist) : http(categories, runtime);
        try {
            const call = rpc(transport, era);
            const init = await initialize(call, transport, era);
            const initialized = performance.now();
            initTimes.push(initialized - start);
            const { response, result } = await call("tools/list");
            listTimes.push(performance.now() - initialized);
            if (mode === "latency" || metrics) continue;
            const tools = result.tools;
            const modelTools = tools.map(({ name, description, inputSchema }) => ({
                name,
                description,
                inputSchema,
            }));
            metrics = {
                transport: kind,
                surface,
                era,
                toolCount: tools.length,
                wireBytes: Buffer.byteLength(JSON.stringify(response)),
                tools: measure(tools),
                model: measure(modelTools),
                top10: modelTools
                    .map((tool) => ({ name: tool.name, ...measure(tool) }))
                    .sort((a, b) => b.proxyTokens - a.proxyTokens)
                    .slice(0, 10),
                instructionsProxyTokens: encode(init.result.instructions ?? "").length,
                prompts: measure((await call("prompts/list")).result),
                resources: measure((await call("resources/list")).result),
            };
        } finally {
            await transport.close();
        }
    }
    return { ...metrics, samples, initMs: latencies(initTimes), listMs: latencies(listTimes) };
}
export async function benchmark(baseline = false, dist = defaultDist, mode = "receipt") {
    const runtime = await httpRuntime(dist);
    const rows = [];
    for (const era of [legacy, modern]) {
        for (const kind of ["stdio", "http"]) {
            const modes = baseline
                ? kind === "stdio"
                    ? [
                          ["full", {}, undefined],
                          ["progressive", { CLOCKIFY_MCP_DISCOVERY: "1" }, undefined],
                      ]
                    : [
                          ["full", {}, undefined],
                          ["workflow", {}, "workflow"],
                          ["reports", {}, "reports"],
                      ]
                : surfaces;
            for (const [surface, env, categories] of modes) {
                const row = await profile(kind, surface, env, categories, era, dist, runtime, mode);
                if (baseline && row.surface === "full" && row.toolCount !== 162)
                    throw new Error(
                        "The baseline requires the original 162-tool default. Supply --baseline-dist.",
                    );
                rows.push(row);
            }
        }
    }
    if (mode === "latency") return Math.max(...rows.map((row) => row.listMs.median));
    const result = { measuredAt: new Date().toISOString(), tokenizer: "o200k_base proxy", rows };
    result.selection = await evaluateSelection(["development", "heldOut"], false, dist, baseline);
    result.workflows = {};
    for (const surface of baseline ? ["full", "progressive"] : surfaces.map(([name]) => name))
        result.workflows[surface] = await workflows(surface, dist);
    return result;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({
        options: {
            baseline: { type: "boolean" },
            "list-latency": { type: "boolean" },
            "baseline-dist": { type: "string" },
            output: { type: "string" },
        },
    });
    const dist = values["baseline-dist"]
        ? pathToFileURL(path.resolve(values["baseline-dist"]) + path.sep)
        : defaultDist;
    const output =
        JSON.stringify(
            await benchmark(values.baseline || Boolean(values["baseline-dist"]), dist, values["list-latency"] ? "latency" : "receipt"),
            null,
            2,
        ) + "\n";
    if (values.output) await writeFile(values.output, output);
    else process.stdout.write(output);
}
