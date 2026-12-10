// Child process for one workload case. It imports the SDK under test, runs the case
// against the fault server URL it was given, and sends its own resource counters to run.mjs.
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

import { idFor } from "./fault-server.mjs";
import { loopbackFetch, loopbackUrl } from "./loopback-fetch.mjs";
import { WORKLOADS } from "./workloads.mjs";

const spec = JSON.parse(process.argv[2]);
loopbackUrl(spec.url);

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
let logicalOk = 0;
let logicalFailed = 0;

// Each SDK operation counts its own attempts, so a retry (a further attempt of one operation) and
// a call that settled without reaching fetch (an abort before dispatch) are counted apart.
const operation = new AsyncLocalStorage();
let sdkCalls = 0;
let retries = 0;
let notDispatched = 0;
let unattributedDispatches = 0;
let refusedRequests = 0;

// Every request the SDK makes goes through here; a destination off 127.0.0.1 is refused unsent.
const countingFetch = loopbackFetch((input, init) => {
    dispatchTimes.push(performance.now());
    const attempts = operation.getStore();
    if (attempts) attempts.count += 1;
    else unattributedDispatches += 1;
    return fetch(input, init);
}, () => { refusedRequests += 1; });

async function op(fn) {
    const attempts = { count: 0 };
    sdkCalls += 1;
    try {
        return await operation.run(attempts, fn);
    } finally {
        if (attempts.count === 0) notDispatched += 1;
        else retries += attempts.count - 1;
    }
}

const ctx = {
    sdk,
    idFor,
    dispatchTimes,
    // The counting fetch, for a case that wraps it (W4 puts a request pacer around it).
    fetch: countingFetch,
    client: (options = {}) => sdk.createClockifyClient({ apiKey: "loopback", environment: spec.url, fetch: countingFetch, ...options }),
    // One SDK operation that is not timed on its own (W1's warm-up page, each step of a W8 workflow).
    op,
    // Times one logical call. sdkOps 1: fn is one SDK operation; 0: fn runs ctx.op for each one it makes.
    async timed(fn, sdkOps = 1) {
        const start = performance.now();
        try {
            const value = await (sdkOps === 1 ? op(fn) : fn());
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
        retries,
        notDispatched,
        unattributedDispatches,
        refusedRequests,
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
