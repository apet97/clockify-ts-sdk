// Child process for one workload case. It imports the SDK under test, runs the case
// against the fault server URL it was given, and sends its own resource counters to run.mjs.
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

import { idFor } from "./fault-server.mjs";
import { WORKLOADS } from "./workloads.mjs";

const spec = JSON.parse(process.argv[2]);
if (new URL(spec.url).hostname !== "127.0.0.1") {
    throw new Error("qualification: the workload URL must be loopback (127.0.0.1); refusing to run");
}

const importStart = performance.now();
const sdk = await import(pathToFileURL(path.join(spec.sdk, "esm", "index.js")).href);
const importMs = performance.now() - importStart;
const constructStart = performance.now();
sdk.createClockifyClient({ apiKey: "loopback", environment: spec.url });
const constructMs = performance.now() - constructStart;

const workloadCase = WORKLOADS[spec.workload].cases[spec.caseName];
const params = workloadCase.params(spec.size);
const latencies = [];
const dispatchTimes = [];
const errors = {};
let sdkCalls = 0;
let logicalOk = 0;
let logicalFailed = 0;

const countingFetch = (input, init) => {
    dispatchTimes.push(performance.now());
    return fetch(input, init);
};

const ctx = {
    sdk,
    idFor,
    dispatchTimes,
    // The counting fetch, for a case that wraps it (W4 puts a request pacer around it).
    fetch: countingFetch,
    client: (options = {}) => sdk.createClockifyClient({ apiKey: "loopback", environment: spec.url, fetch: countingFetch, ...options }),
    countCall: () => { sdkCalls += 1; },
    // Times one logical call; sdkOps is how many SDK operations it stands for (0 = the run counts them).
    async timed(fn, sdkOps = 1) {
        sdkCalls += sdkOps;
        const start = performance.now();
        try {
            const value = await fn();
            logicalOk += 1;
            return value;
        } catch (error) {
            logicalFailed += 1;
            const key = error?.constructor?.name ?? typeof error;
            errors[key] = (errors[key] ?? 0) + 1;
            throw error;
        } finally {
            latencies.push(performance.now() - start);
        }
    },
    // Heap after a full collection, so retained data is measured rather than garbage.
    settledHeap() {
        globalThis.gc?.();
        globalThis.gc?.();
        return process.memoryUsage().heapUsed;
    },
};

let heapPeak = process.memoryUsage().heapUsed;
const sampler = setInterval(() => { heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed); }, 10);
const loopDelay = monitorEventLoopDelay({ resolution: 10 });
loopDelay.enable();
const cpuStart = process.cpuUsage();
const wallStart = performance.now();
let extra;
let runError;
try {
    extra = await workloadCase.run(ctx, params);
} catch (error) {
    runError = String(error?.stack ?? error);
}
const wallMs = performance.now() - wallStart;
const cpu = process.cpuUsage(cpuStart);
loopDelay.disable();
clearInterval(sampler);
heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);

const sorted = [...latencies].sort((a, b) => a - b);
const quantile = (q) => (sorted.length === 0 ? null : sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]);
const logicalCalls = logicalOk + logicalFailed;
const { held: _held, ...extraOut } = extra ?? {};

process.send({
    type: "result",
    result: {
        params,
        importMs,
        constructMs,
        wallMs,
        logicalCalls,
        logicalOk,
        logicalFailed,
        completionRate: logicalCalls === 0 ? null : logicalOk / logicalCalls,
        throughputPerS: logicalCalls === 0 ? null : logicalCalls / (wallMs / 1000),
        latencyMs: { p50: quantile(0.5), p95: quantile(0.95), p99: quantile(0.99), max: sorted.at(-1) ?? null },
        sdkCalls,
        dispatches: dispatchTimes.length,
        retries: dispatchTimes.length - sdkCalls,
        errors,
        maxRssMb: process.resourceUsage().maxRSS / 1024,
        heapPeakMb: heapPeak / 2 ** 20,
        cpuUserMs: cpu.user / 1000,
        cpuSystemMs: cpu.system / 1000,
        eventLoopDelayP99Ms: loopDelay.percentile(99) / 1e6,
        socketsOpenAfter: process.getActiveResourcesInfo().filter((name) => name === "TCPSocketWrap").length,
        extra: extraOut,
        runError,
    },
}, () => process.disconnect());
