#!/usr/bin/env node
// scripts/contracts/cli-write-safety-contract.json is the reviewed risk class of every command. The suites prove what the classes
// promise. mutation-leaves.test.ts has a case for every command that writes.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { inspectCli, withoutCredentials } from "./lib/cli-program.mjs";

const SUITES = ["command-risk", "mutation-leaves", "exit-contract", "operations", "batch", "auth", "changes"];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { riskPaths } = JSON.parse(readFileSync(path.join(root, "scripts/contracts/cli-write-safety-contract.json"), "utf8"));
const { leaves } = inspectCli();

const reviewed = Object.entries(riskPaths).flatMap(([risk, paths]) => paths.map((leaf) => `${leaf}: ${risk}`));
const actual = leaves.map((leaf) => `${leaf.path}: ${leaf.risk}`);
const without = (lines, others) => lines.filter((line) => !others.includes(line));
const problems = [
    ...without(actual, reviewed).map((line) => `not reviewed: ${line}`),
    ...without(reviewed, actual).map((line) => `reviewed, but the CLI differs: ${line}`),
];
if (problems.length > 0) {
    console.error(`CLI write safety failed:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
}

const suites = SUITES.map((name) => `tests/${name}.test.ts`);
const { status } = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--root", "cli", ...suites], {
    cwd: root,
    env: withoutCredentials,
    stdio: "inherit",
});
process.exit(status ?? 1);
