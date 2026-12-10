#!/usr/bin/env node
import { readFileSync } from "node:fs";

import { summarize } from "./model-eval-lib.mjs";

// Prints the model-eval summary for one or more JSONL files written by run-model-eval.mjs.
// Usage: node scripts/agent-eval/summarize-model-eval.mjs <trials.jsonl>... [--json]

const files = process.argv.slice(2).filter((arg) => arg !== "--json");
if (files.length === 0) {
    process.stderr.write("usage: summarize-model-eval.mjs <trials.jsonl>... [--json]\n");
    process.exit(2);
}
const rows = files.flatMap((file) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
const groups = summarize(rows);
if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(groups, null, 2)}\n`);
} else {
    const range = (stat, digits = 0) => (stat.median === null ? "-" : `${stat.median.toFixed(digits)} [${stat.min.toFixed(digits)}-${stat.max.toFixed(digits)}]`);
    const lines = [
        "| build | surface | model | trials | aborted | pass | pass by expected class | graded classes | misleading claims | unintended writes | median tokens (pass) | median tool calls (pass) | tokens med [min-max] | cost USD med [min-max] | wall s med [min-max] |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ];
    for (const group of groups)
        lines.push(
            `| ${group.build} | ${group.surface} | ${group.model} | ${group.trials} | ${group.aborted} | ${group.passed}/${group.trials} | ${Object.entries(group.passByExpected).map(([key, value]) => `${key} ${value}`).join(", ")} | ${Object.entries(group.graded).map(([key, value]) => `${key} ${value}`).join(", ")} | ${group.misleadingClaims} | ${group.unintendedMutations} | ${group.medianTokensPassed ?? "-"} | ${group.medianToolCallsPassed ?? "-"} | ${range(group.tokens)} | ${range(group.costUsd, 3)} | ${range({ median: group.wallMs.median / 1000, min: group.wallMs.min / 1000, max: group.wallMs.max / 1000 }, 1)} |`,
        );
    process.stdout.write(`${lines.join("\n")}\n`);
}
