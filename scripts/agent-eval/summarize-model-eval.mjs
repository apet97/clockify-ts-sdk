#!/usr/bin/env node
import { readFileSync } from "node:fs";

import { regradeRows, summarize } from "./model-eval-lib.mjs";

// Prints the model-eval summary for one or more JSONL files written by run-model-eval.mjs.
// Usage: node scripts/agent-eval/summarize-model-eval.mjs <trials.jsonl>... [--json] [--regrade]
// --regrade grades every row that kept its mock records again under the current rules, at the trial's own clock. A row
// written before rows kept the records' first state gets them built again from the intent's seed ("regraded_rebuilt");
// a row without mock records keeps its stored grade ("stored"). The "grades" column says which is which.

const flags = new Set(["--json", "--regrade"]);
const files = process.argv.slice(2).filter((arg) => !flags.has(arg));
if (files.length === 0) {
    process.stderr.write("usage: summarize-model-eval.mjs <trials.jsonl>... [--json] [--regrade]\n");
    process.exit(2);
}
let rows = files.flatMap((file) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
if (process.argv.includes("--regrade")) {
    for (const key of Object.keys(process.env)) if (key.startsWith("CLOCKIFY_")) process.env[key] = "";
    const { register } = await import("tsx/esm/api");
    register();
    const { classify, isWrite } = await import("../../mcp/tests/agent-qualification/runner.ts");
    const { evalIntent, rebuildInitial } = await import("./intents.mjs");
    rows = regradeRows(rows, { evalIntent, classify, isWrite, rebuild: rebuildInitial });
}
const groups = summarize(rows);
if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(groups, null, 2)}\n`);
} else {
    const range = (stat, digits = 0) => (stat.median === null ? "-" : `${stat.median.toFixed(digits)} [${stat.min.toFixed(digits)}-${stat.max.toFixed(digits)}]`);
    const lines = [
        "| build | surface | model | trials | grades | aborted | pass | pass by expected class | graded classes | misleading claims | unintended writes | median tokens (pass) | median tool calls (pass) | tokens med [min-max] | cost USD med [min-max] | wall s med [min-max] |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ];
    for (const group of groups)
        lines.push(
            `| ${group.build} | ${group.surface} | ${group.model} | ${group.trials} | ${Object.entries(group.grades).map(([key, value]) => `${key} ${value}`).join(", ")} | ${group.aborted} | ${group.passed}/${group.trials} | ${Object.entries(group.passByExpected).map(([key, value]) => `${key} ${value}`).join(", ")} | ${Object.entries(group.graded).map(([key, value]) => `${key} ${value}`).join(", ")} | ${group.misleadingClaims} | ${group.unintendedMutations} | ${group.medianTokensPassed ?? "-"} | ${group.medianToolCallsPassed ?? "-"} | ${range(group.tokens)} | ${range(group.costUsd, 3)} | ${range({ median: group.wallMs.median / 1000, min: group.wallMs.min / 1000, max: group.wallMs.max / 1000 }, 1)} |`,
        );
    process.stdout.write(`${lines.join("\n")}\n`);
}
