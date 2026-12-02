#!/usr/bin/env node
// No surface covers fewer operations than scripts/contracts/operation-coverage-contract.json says. An exact value changes only
// together with the contract, a floor may be exceeded.
import { readFileSync } from "node:fs";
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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const { thresholds } = readJson("scripts/contracts/operation-coverage-contract.json");
const { operations, summary } = readJson("spec/surface/operation-parity.json");
const problems = [];

for (const [key, [label, kind]] of Object.entries(METRICS)) {
    const { value } = thresholds[key];
    const enough = kind === "exact" ? summary[key] === value : summary[key] >= value;
    if (!enough) problems.push(`${label}: ${summary[key]}, but the ${kind} threshold is ${value}`);
}

for (const { operationId, overrideReason, tsMcp } of operations) {
    if (tsMcp === null && !overrideReason?.trim()) problems.push(`${operationId}: no curated MCP tool and no reason`);
}

if (problems.length > 0) {
    console.error(`Operation coverage failed:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
}
console.log(`Operation coverage passed (${Object.entries(summary).map(([key, value]) => `${key} ${value}`).join(", ")}).`);
