#!/usr/bin/env node
// verify:full — the pre-push suite, run as stages of concurrent lanes.
//
// Every command here also runs in the serial form (`npm test`, `make
// contract-gates`, ...); this file only orders them. Lanes in one stage do not
// write what another lane of the stage reads: builds happen in the first
// stage, and the later builds inside `make contract-gates` are skipped by
// scripts/cached-build.mjs when the package's inputs have not changed since
// the build of the first stage (VERIFY_BUILD_CACHE=1).
//
// `--only <lane,...>` runs a subset; `--list` prints the plan.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LOGS = join(ROOT, "node_modules/.cache/verify-full");
const sh = command => ({ cmd: "sh", args: ["-c", command] });

// The prerequisites of `contract-gates`, read from the Makefile so the lanes
// cannot fall behind it. Its recipe must stay `npm run proofs:check`.
function contractGates() {
    const text = readFileSync(join(ROOT, "Makefile"), "utf8").replace(/\\\n/g, " ");
    const rule = text.match(/^contract-gates:([^\n]*)\n((?:\t[^\n]*\n)*)/m);
    if (!rule || rule[2].trim() !== "npm run proofs:check") throw new Error("verify:full: the contract-gates rule changed; update scripts/verify-full.mjs");
    return rule[1].trim().split(/\s+/);
}

// ---- repository configuration -------------------------------------------
const STAGES = [
    { "codegen+build": sh("make --no-print-directory sdk-codegen && " + ["sdk", "cli", "mcp", "testkit"].map(p => `node scripts/cached-build.mjs @apet97/clockify115-${p}`).join(" && ")) },
    {
        "wrapper tests": sh("cd wrapper && npm test"),
        "cli tests": sh("cd cli && npm test"),
        "mcp tests": sh("cd mcp && npm test"),
        "model:test": sh("npm run model:test"),
        "type-check": sh("npm run type-check"),
        lint: sh("make --no-print-directory lint"),
        // make contract-gates, split in two lanes: the behaviour-model gates
        // (the longest) and every other prerequisite plus its recipe. Its
        // testkit-check runs the testkit tests, so they have no lane of their own.
        // changelog-drift compares with origin/main: the push has the committed changes too.
        "model-gates": sh("make --no-print-directory model-gates"),
        "contract-gates (rest)": sh(`export CHANGELOG_BASE_REF="\${CHANGELOG_BASE_REF:-$(git rev-parse --quiet --verify origin/main)}"; make --no-print-directory ${contractGates().filter(t => t !== "model-gates").join(" ")} && npm run proofs:check && rm -rf output`),
        "formal-verify": sh("make --no-print-directory formal-verify"),
    },
    // Alone, because `npm pack` runs the testkit's prepack script, which builds the dist that the other lanes read.
    { "pack snapshots": sh("make --no-print-directory pack-snapshot-check") },
];
// --------------------------------------------------------------------------

const argv = process.argv.slice(2);
const only = argv.includes("--only") ? new Set(argv[argv.indexOf("--only") + 1].split(",")) : null;
if (argv.includes("--list")) {
    STAGES.forEach((stage, i) => { for (const [name, { args }] of Object.entries(stage)) console.log(`stage ${i + 1}  ${name}: ${args.at(-1)}`); });
    process.exit(0);
}

function trackedState() {
    const r = spawnSync("git", ["diff", "--binary", "HEAD"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 30 });
    return createHash("sha256").update(r.stdout).digest("hex");
}

function lane(name, { cmd, args }, extraEnv) {
    return new Promise(done => {
        const started = Date.now();
        const log = join(LOGS, name.replace(/[^\w.-]+/g, "_") + ".log");
        const chunks = [];
        const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, VERIFY_BUILD_CACHE: "1", CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "", CLOCKIFY_ADDON_TOKEN: "", FORCE_COLOR: "0", ...extraEnv } });
        child.stdout.on("data", d => chunks.push(d));
        child.stderr.on("data", d => chunks.push(d));
        child.on("close", code => {
            const out = Buffer.concat(chunks).toString();
            writeFileSync(log, out);
            const seconds = (Date.now() - started) / 1000;
            console.log(`${code === 0 ? "ok  " : "FAIL"} ${name} (${seconds.toFixed(1)}s)${code === 0 ? "" : "  log: " + log}`);
            if (code !== 0) console.log(out.split("\n").slice(-40).join("\n"));
            done({ name, code, seconds });
        });
    });
}

rmSync(LOGS, { recursive: true, force: true });
mkdirSync(LOGS, { recursive: true });
const started = Date.now(), before = trackedState();
const failed = [];
for (const [i, stage] of STAGES.entries()) {
    const lanes = Object.entries(stage).filter(([name]) => !only || only.has(name));
    if (!lanes.length) continue;
    console.log(`verify:full stage ${i + 1}: ${lanes.map(([n]) => n).join(", ")}`);
    const results = await Promise.all(lanes.map(([name, command]) => lane(name, command, i > 0 ? { VERIFY_CODEGEN_DONE: "1" } : {})));
    failed.push(...results.filter(r => r.code !== 0).map(r => r.name));
    if (i === 0 && failed.length) break;
}
if (trackedState() !== before) { console.log("verify:full: the run changed tracked files (git diff HEAD differs)"); failed.push("tracked files"); }
console.log(`verify:full: ${failed.length ? "FAILED: " + failed.join(", ") : "OK"} in ${((Date.now() - started) / 1000).toFixed(1)}s (logs: ${LOGS})`);
process.exit(failed.length ? 1 : 0);
