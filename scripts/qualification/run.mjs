#!/usr/bin/env node
// Operational qualification runner: local loopback measurements of the SDK under faults and load.
// Each case runs in its own child process against a fault server on 127.0.0.1. See README.md.
import { execFileSync, fork, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { closedPortUrl, startFaultServer } from "./fault-server.mjs";
import { WORKLOADS } from "./workloads.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
export const DEFAULT_SDK = path.join(repoRoot, "wrapper", "dist");
const CHILD = path.join(here, "child.mjs");
const SDK_PACKAGE = "@apet97/clockify115-sdk";
const VARIANT_FLAGS = { default: [], heap128: ["--max-old-space-size=128"] };
const CHILD_EXIT_GRACE_MS = 10_000;

/**
 * The SDK under test must load the way the published package does: esm/index.js under the SDK's
 * own package.json. Identical dist bytes measured differently without it: outside a "type":
 * "module" scope Node re-parses every file, and a manifest without the "exports" map gave a
 * ~9 MiB lower RSS after import (measured, Node 26). Copy wrapper/package.json beside a dist copy.
 */
export function assertLoadableSdk(sdk) {
    const entry = path.join(sdk, "esm", "index.js");
    if (!existsSync(entry)) throw new Error(`no SDK build at ${entry}; build it (make sdk-wrapper-build) or pass --sdk <dist dir>`);
    for (let dir = path.dirname(entry); ; dir = path.dirname(dir)) {
        const manifest = path.join(dir, "package.json");
        if (existsSync(manifest)) {
            const { name, type } = JSON.parse(readFileSync(manifest, "utf8"));
            if (name === SDK_PACKAGE && type === "module") return;
            break;
        }
        if (path.dirname(dir) === dir) break;
    }
    throw new Error(`${entry} is not under the ${SDK_PACKAGE} package.json; copy wrapper/package.json beside its esm/ and cjs/ so it loads like the published package`);
}

/** Runs one workload case once in a fresh child process and merges child and server counters. */
export async function runCase({ workload, caseName, size = "tiny", variant = "default", sdk = DEFAULT_SDK, label = "current", deadlineMs = 600_000, childModule = CHILD }) {
    const workloadCase = WORKLOADS[workload]?.cases[caseName];
    if (!workloadCase) throw new Error(`unknown case ${workload}/${caseName}`);
    if (!VARIANT_FLAGS[variant]) throw new Error(`unknown variant ${variant}`);
    assertLoadableSdk(sdk);
    const server = await startFaultServer(workloadCase.server(workloadCase.params(size)));
    const url = workloadCase.refused ? await closedPortUrl() : server.url;
    const child = fork(childModule, [JSON.stringify({ sdk, workload, caseName, size, url })], {
        execArgv: ["--expose-gc", ...VARIANT_FLAGS[variant]],
        env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "", CLOCKIFY_ADDON_TOKEN: "" },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    let output = "";
    const keep = (chunk) => { output = (output + chunk).slice(-4000); };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    let result;
    let serverAtResult;
    let resultAt;
    let killedAtDeadline = false;
    let killed = false;
    const kill = () => {
        killed = true;
        child.kill("SIGKILL");
    };
    child.on("message", (message) => {
        if (message?.type !== "result") return;
        result = message.result;
        resultAt = performance.now();
        serverAtResult = server.stats();
    });
    // The deadline holds whether or not the child reported: a child that never sends a result is
    // killed and reaped like one that does not exit after it.
    const exit = await new Promise((resolve) => {
        const timer = setTimeout(() => {
            killedAtDeadline = resultAt === undefined;
            kill();
        }, deadlineMs);
        child.on("exit", (code, signal) => {
            clearTimeout(timer);
            resolve({ code, signal });
        });
        child.on("message", () => setTimeout(kill, CHILD_EXIT_GRACE_MS).unref());
    });
    const exitDelayMs = resultAt === undefined ? null : performance.now() - resultAt;
    const serverStats = serverAtResult ?? server.stats();
    await server.close();
    const base = { workload, case: caseName, size, variant, sdk: label, exit, exitDelayMs };
    if (!result) {
        const error = killedAtDeadline ? `no result within ${deadlineMs} ms; the child was killed` : "child exited without a result";
        return { ...base, error, output };
    }
    // A child that reported and then had to be killed, or exited abnormally, is a failed run. What it reported is
    // kept for diagnosis.
    const exitError = exit.code === 0 && exit.signal === null ? undefined
        : killed ? `the child sent its result but did not exit; it was killed (${exit.signal})`
        : `the child sent its result, then exited with ${exit.signal ?? `code ${exit.code}`}`;
    return {
        ...base,
        ...result,
        server: serverStats,
        ...(exitError && { error: exitError }),
        output: result.runError || exitError ? output : undefined,
    };
}

function median(values) {
    const sorted = values.filter((v) => typeof v === "number").sort((a, b) => a - b);
    if (sorted.length === 0) return null;
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const HEADLINE = {
    wallMs: (r) => r.wallMs,
    p50Ms: (r) => r.latencyMs?.p50,
    p99Ms: (r) => r.latencyMs?.p99,
    perS: (r) => r.throughputPerS,
    rssMb: (r) => r.maxRssMb,
    heapMb: (r) => r.heapPeakMb,
    cpuMs: (r) => (r.cpuUserMs ?? 0) + (r.cpuSystemMs ?? 0),
    eldP99: (r) => r.eventLoopDelayP99Ms,
    req: (r) => r.server?.requests,
    retries: (r) => r.retries,
    notDisp: (r) => r.notDispatched,
    r429: (r) => r.server?.rateLimited,
    done: (r) => r.completionRate,
    sockets: (r) => r.socketsOpenAfter,
    conns: (r) => r.server?.connectionsOpened,
    importMs: (r) => r.importMs,
};

export function summarize(results) {
    const groups = new Map();
    for (const r of results) {
        const key = [r.workload, r.case, r.variant, r.sdk].join(" ");
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(r);
    }
    return [...groups].map(([key, runs]) => {
        const metrics = {};
        for (const [name, read] of Object.entries(HEADLINE)) {
            const values = runs.map(read).filter((v) => typeof v === "number");
            metrics[name] = values.length === 0 ? null : { median: median(values), min: Math.min(...values), max: Math.max(...values) };
        }
        return { key, runs: runs.length, failedRuns: runs.filter((r) => r.error || r.runError).length, metrics };
    });
}

function formatSummary(summary) {
    const fmt = (m) => (m === null ? "-" : m.min === m.max ? round(m.median) : `${round(m.median)} [${round(m.min)}..${round(m.max)}]`);
    const round = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(1) : v.toFixed(3));
    return summary.map(({ key, runs, failedRuns, metrics }) =>
        `${key}  (n=${runs}${failedRuns ? `, ${failedRuns} failed` : ""})\n    ` +
        Object.entries(metrics).filter(([, m]) => m !== null).map(([name, m]) => `${name}=${fmt(m)}`).join("  "),
    ).join("\n");
}

/** npm pack --dry-run sizes of this checkout's three packages (the same call pack-snapshot.mjs makes). */
export function packSizes(root = repoRoot) {
    return Object.fromEntries(["wrapper", "cli", "mcp"].map((pkg) => {
        try {
            const [entry] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], {
                cwd: path.join(root, pkg), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 2 ** 20,
            }));
            return [pkg, { tarballBytes: entry.size, unpackedBytes: entry.unpackedSize, files: entry.entryCount }];
        } catch (error) {
            return [pkg, { error: String(error?.message ?? error).slice(0, 200) }];
        }
    }));
}

/** A local node:22+ image, or why the Docker variant cannot run. Never pulls. */
export function localNodeImage() {
    const listed = spawnSync("docker", ["images", "--format", "{{.Repository}}:{{.Tag}}"], { encoding: "utf8", timeout: 15_000 });
    if (listed.status !== 0) return { unavailable: `docker images failed: ${(listed.stderr || listed.error?.message || "").trim().slice(0, 200)}` };
    const image = listed.stdout.split("\n").find((line) => {
        const [repo, tag = ""] = line.split(":");
        return (repo === "node" || repo.endsWith("/node")) && Number.parseInt(tag, 10) >= 22;
    });
    return image ? { image } : { unavailable: "no local node:22+ image (images are never pulled)" };
}

function runInDocker({ image, sdk, workload, size }) {
    const args = [
        "run", "--rm", "--memory=256m", "--cpus=1",
        "-v", `${repoRoot}:/repo:ro`, "-v", `${path.dirname(sdk)}:/sdk-package:ro`, "-w", "/repo",
        "-e", "CLOCKIFY_API_KEY=", "-e", "CLOCKIFY_WORKSPACE_ID=",
        image, "node", "scripts/qualification/run.mjs",
        "--sdk", `docker=/sdk-package/${path.basename(sdk)}`, "--workload", workload, "--size", size, "--runs", "1", "--variants", "default", "--json",
    ];
    const run = spawnSync("docker", args, { encoding: "utf8", timeout: 600_000, maxBuffer: 64 * 2 ** 20 });
    if (run.status !== 0) return [{ workload, variant: "docker", error: (run.stderr || run.error?.message || "").slice(-2000) }];
    return JSON.parse(run.stdout).results.map((r) => ({ ...r, variant: "docker-256m-1cpu" }));
}

async function main() {
    const { values } = parseArgs({
        options: {
            sdk: { type: "string", multiple: true },
            workload: { type: "string" },
            case: { type: "string" },
            size: { type: "string", default: "tiny" },
            runs: { type: "string", default: "1" },
            variants: { type: "string", default: "default" },
            docker: { type: "string" },
            out: { type: "string" },
            json: { type: "boolean", default: false },
            list: { type: "boolean", default: false },
        },
    });
    if (values.list) {
        for (const [id, w] of Object.entries(WORKLOADS)) console.log(`${id}  ${w.title}: ${Object.keys(w.cases).join(", ")}`);
        return;
    }
    const sdks = (values.sdk ?? [`current=${DEFAULT_SDK}`]).map((entry) => {
        const at = entry.indexOf("=");
        return at > 0 ? { label: entry.slice(0, at), dir: path.resolve(entry.slice(at + 1)) } : { label: path.basename(path.resolve(entry)), dir: path.resolve(entry) };
    });
    const workloadIds = values.workload ? values.workload.split(",") : Object.keys(WORKLOADS);
    const cases = workloadIds.flatMap((id) => {
        if (!WORKLOADS[id]) throw new Error(`unknown workload ${id}; try --list`);
        const names = Object.keys(WORKLOADS[id].cases).filter((name) => !values.case || values.case.split(",").includes(name));
        return names.map((caseName) => ({ workload: id, caseName }));
    });
    const variants = values.variants.split(",");
    const runs = Number.parseInt(values.runs, 10);
    const results = [];
    const log = (line) => { if (!values.json) console.error(line); };
    // Interleave: every case runs each SDK back to back, and the SDK order flips each round,
    // so drift and machine noise land on both sides.
    for (let round = 0; round < runs; round += 1) {
        for (const { workload, caseName } of cases) {
            for (const variant of variants) {
                for (const { label, dir } of round % 2 ? [...sdks].reverse() : sdks) {
                    const result = await runCase({ workload, caseName, size: values.size, variant, sdk: dir, label });
                    results.push({ round, ...result });
                    log(`[${round + 1}/${runs}] ${workload} ${caseName} ${variant} ${label}: ${result.error ?? result.runError?.split("\n")[0] ?? `${result.wallMs.toFixed(0)} ms, done ${result.completionRate}`}`);
                }
            }
        }
    }
    const report = {
        kind: "clockify115 operational qualification (local loopback measurements)",
        startedFrom: repoRoot,
        node: process.version,
        size: values.size,
        runs,
        sdks,
        summary: summarize(results),
        results,
    };
    if (workloadIds.includes("W9")) report.packSizes = packSizes();
    if (values.docker) {
        const found = localNodeImage();
        report.docker = found.image
            ? { image: found.image, results: runInDocker({ image: found.image, sdk: sdks[0].dir, workload: values.docker, size: values.size }) }
            : found;
    }
    if (values.out) writeFileSync(values.out, JSON.stringify(report, null, 2) + "\n");
    if (values.json) {
        process.stdout.write(JSON.stringify(report) + "\n");
        return;
    }
    console.log(formatSummary(report.summary));
    if (report.packSizes) console.log(`pack sizes: ${JSON.stringify(report.packSizes)}`);
    if (report.docker) console.log(`docker: ${JSON.stringify(report.docker.unavailable ?? report.docker.image)}`);
    if (values.out) console.log(`full results: ${values.out}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main();
}
