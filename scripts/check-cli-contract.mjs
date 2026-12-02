#!/usr/bin/env node
// spec/surface/cli-commands.json is the reviewed list of global flags and commands, and the README table is generated from it.
// It must name every command with all of its flags, and every command must show examples in its help.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { inspectCli } from "./lib/cli-program.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");
const documented = JSON.parse(read("spec/surface/cli-commands.json"));
const readme = read("cli/README.md");
const { globalFlags, leaves } = inspectCli();
const problems = [];

const longFlags = globalFlags.map(({ long }) => long).filter((long) => long !== "--version");
for (const flag of longFlags) {
    if (!documented.globalFlags.includes(flag)) problems.push(`spec/surface/cli-commands.json: ${flag} is missing from globalFlags`);
    if (!readme.includes(flag)) problems.push(`cli/README.md does not mention ${flag}`);
}
for (const flag of documented.globalFlags) {
    if (!longFlags.includes(flag)) problems.push(`spec/surface/cli-commands.json: the CLI has no global flag ${flag}`);
}

// Commander adds these two itself.
const BUILT_IN = ["clk115 --version", "clk115 help [command]"];
const rows = documented.commands.map(({ command }) => command).filter((command) => !BUILT_IN.includes(command));
const pathOf = (row) => /^clk115((?: [a-z][a-z0-9-]*(?= |$))+)/i.exec(row)?.[1].slice(1);
for (const row of rows) {
    const leaf = leaves.find((candidate) => candidate.path === pathOf(row));
    if (!leaf) {
        problems.push(`spec/surface/cli-commands.json: the CLI has no command "${row}"`);
        continue;
    }
    for (const { long, short } of leaf.flags) {
        if (!row.includes(long) && !(short && row.includes(short))) problems.push(`spec/surface/cli-commands.json: "${row}" lacks ${long}`);
    }
    for (const [flag] of row.matchAll(/--[a-z][a-z-]*/gi)) {
        if (!leaf.flags.some(({ long }) => long === flag)) problems.push(`spec/surface/cli-commands.json: "${row}" has no flag ${flag}`);
    }
}
const paths = rows.map(pathOf);
for (const leaf of leaves) {
    if (!paths.includes(leaf.path)) problems.push(`spec/surface/cli-commands.json: no row for "${leaf.path}"`);
    if (!leaf.hasExamples) problems.push(`"${leaf.path}" shows no examples: add addHelpText("after", …)`);
}

if (problems.length > 0) {
    console.error(`CLI contract failed:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
}
console.log(`CLI contract passed (${leaves.length} commands, ${longFlags.length} global flags).`);
