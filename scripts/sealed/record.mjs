#!/usr/bin/env node
// Records a sealed set: one generated walk on the developer workspace, written outside the repositories.
//
// Usage: node scripts/sealed/record.mjs --out <new folder> --steps <count> [--seed <text>]
// Without --seed the seed is random and is written to the folder only, so nobody can rebuild the requests of a
// sealed set from the repository. The folder gets walk.json before the first call: when a run ends without a complete
// cleanup, "node scripts/sealed/clean.mjs <folder>/walk.json" deletes the rest. Then it gets rows.json (the recording, redacted like every other one) and
// set.json (seed, counts, roles, cleanup result). The output shows counts only. Nobody reads a sealed set:
// see the sealed-set rule in AGENTS.md. To debug this script, give a --seed and a scratch folder.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { evidenceText } from "../live/developer-recording.mjs";
import { cleanupLine, noteWalk, roleKeys, runWalk, stopSignal } from "./live-walk.mjs";
import { generateWalk } from "./walk.mjs";

const { values } = parseArgs({ options: { out: { type: "string" }, steps: { type: "string" }, seed: { type: "string" } } });
const count = Number(values.steps);
if (!values.out || !Number.isSafeInteger(count) || count < 1) throw new Error("usage: record.mjs --out <new folder> --steps <count> [--seed <text>]");
const out = resolve(values.out);
mkdirSync(out, { recursive: false });

const seed = values.seed ?? randomBytes(16).toString("hex");
const signal = stopSignal();
const walk = generateWalk({ seed, steps: count });
noteWalk(out + "/walk.json", walk);
const result = await runWalk({ walk, keys: roleKeys(), feature: "developer-walk", signal });
const { run, roles, excluded, skipped, withheld, cleanup, stopped } = result;

console.log(cleanupLine(cleanup));
for (const [role, reason] of Object.entries(excluded)) console.log("recorded without " + role + ": " + reason);
if (stopped) {
    console.error("the run stopped (" + stopped + ") after " + run.rows.length + " calls; no set was written");
    process.exitCode = 1;
} else {
    const text = evidenceText(run, result.secrets);
    const sha256 = createHash("sha256").update(text).digest("hex");
    writeFileSync(out + "/rows.json", text, { flag: "wx" });
    writeFileSync(out + "/set.json", JSON.stringify({ seed, steps: count, calls: run.rows.length, recordedAt: run.recordedAt, roles, excluded,
        skipped, withheld, cleanup, sha256 }, null, 2) + "\n", { flag: "wx" });
    console.log("recorded " + run.rows.length + " calls as " + roles.join(", ") + "; " +
        Object.entries(skipped).map(([why, n]) => n + " steps skipped (" + why + ")").join(", "));
    console.log("request fields left out because the recording does not retain them: " +
        (Object.entries(withheld).map(([name, n]) => name + " " + n).join(", ") || "none"));
    console.log("rows.json SHA-256 " + sha256);
}
if (cleanup.left) process.exitCode = 1;
