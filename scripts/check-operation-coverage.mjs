#!/usr/bin/env node
// No surface covers fewer operations than docs/operation-coverage-contract.json says. An exact value changes only
// together with the contract, a floor may be exceeded. The table in the policy shows the thresholds and today's values.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const METRICS = {
    operations: ["OpenAPI operations", "exact"],
    sdkGenerated: ["Generated SDK operations", "exact"],
    sdkExplicitlyNamed: ["Explicitly named SDK operations", "exact"],
    sdkOperationIdDerived: ["OperationId-derived SDK operations", "exact"],
    mcpOperationTools: ["MCP operation tools", "exact"],
    tsMcpExact: ["TS MCP exact operation/tool matches", "floor"],
    goMcpExact: ["GOCLMCP exact operation/tool matches", "floor"],
    cliExact: ["CLI exact command/operation matches", "exact"],
    curated: ["Curated parity overrides", "floor"],
};
const GO_CATALOG_DAYS = 90;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const policyFile = path.join(root, "docs/operation-coverage-policy.md");
const readJson = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const { thresholds } = readJson("docs/operation-coverage-contract.json");
const { operations, sources, summary } = readJson("docs/operation-parity.json");
const problems = [];

const rows = Object.entries(METRICS).map(([key, [label, kind]]) => {
    const { value } = thresholds[key];
    const enough = kind === "exact" ? summary[key] === value : summary[key] >= value;
    if (!enough) problems.push(`${label}: ${summary[key]}, but the ${kind} threshold is ${value}`);
    return `| ${label} | ${kind} | ${value} | ${summary[key]} |`;
});

if (process.argv.includes("--write-table")) {
    const table = /^\| OpenAPI operations .*?^\| Curated parity overrides [^\n]+/ms;
    writeFileSync(policyFile, readFileSync(policyFile, "utf8").replace(table, rows.join("\n")));
}
const policy = readFileSync(policyFile, "utf8");
for (const row of rows) {
    if (!policy.includes(row)) problems.push(`docs/operation-coverage-policy.md: run make operation-parity, the table lacks ${row}`);
}

for (const { operationId, overrideReason, tsMcp } of operations) {
    if (tsMcp === null && !overrideReason?.trim()) problems.push(`${operationId}: no curated MCP tool and no reason`);
}

// Without a GOCLMCP checkout beside this one the generator keeps the matches that it finds in the committed file.
const { carriedForward, carriedFromVerifiedAt } = sources.goMcp;
const age = Math.floor((Date.now() - Date.parse(`${carriedFromVerifiedAt}T00:00:00Z`)) / 86_400_000);
if (carriedForward && !(age >= 0 && age <= GO_CATALOG_DAYS)) {
    problems.push(
        `GOCLMCP matches were verified ${carriedFromVerifiedAt ?? "never"}, the limit is ${GO_CATALOG_DAYS} days: ` +
            "run generate-operation-parity.mjs --write with the GOCLMCP sibling checked out",
    );
}

if (problems.length > 0) {
    console.error(`Operation coverage failed:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
}
console.log(`Operation coverage passed (${Object.entries(summary).map(([key, value]) => `${key} ${value}`).join(", ")}).`);
