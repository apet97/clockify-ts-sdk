#!/usr/bin/env node
// Every tool of the generated manifest has a risk and the confirmation and annotations that the risk requires, and only
// the helpers of mcp/src/result.ts register tools (docs/mcp-write-safety-policy.md).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const GUARDED_RISKS = ["business_write", "external_side_effect", "privileged", "destructive"];
const RISKS = ["read", "routine_write", ...GUARDED_RISKS];
// The executors take their confirmation from the tool that they call.
const EXECUTORS = {
    clockify_tools_read: { risk: "read", openWorldHint: false, idempotentHint: true },
    clockify_tools_write: { risk: "destructive", openWorldHint: true, idempotentHint: false },
};

export function checkManifest({ schemaVersion, summary = {}, tools = [] }) {
    const failures = [];
    const fail = (label, message) => failures.push(`${label}: ${message}`);
    if (schemaVersion !== 2) fail("schemaVersion", "must be 2");

    const names = new Set();
    const riskDistribution = Object.fromEntries(RISKS.map((risk) => [risk, 0]));
    let guardedTools = 0;
    let destructiveTools = 0;
    for (const { name, risk, confirmation, destructiveHint, annotations = {} } of tools) {
        if (names.has(name)) fail(name, "duplicate tool registration");
        names.add(name);

        if (RISKS.includes(risk)) riskDistribution[risk] += 1;
        else fail(name, `invalid or missing risk ${JSON.stringify(risk)}`);
        const guarded = GUARDED_RISKS.includes(risk);
        const executor = EXECUTORS[name];
        if (
            executor &&
            (risk !== executor.risk ||
                annotations.openWorldHint !== executor.openWorldHint ||
                annotations.idempotentHint !== executor.idempotentHint)
        ) {
            fail(name, "invalid delegating executor risk or hints");
        }
        const expectedConfirmation = executor ? "target" : guarded ? "preview_token" : "none";
        if (confirmation !== expectedConfirmation) {
            fail(name, `risk ${risk} requires confirmation ${expectedConfirmation}, found ${JSON.stringify(confirmation)}`);
        }
        if (guarded && !executor) guardedTools += 1;

        if (annotations.readOnlyHint !== (risk === "read")) fail(name, `readOnlyHint must be ${risk === "read"} for risk ${risk}`);
        for (const [hint, requiredByRisk] of [
            ["destructiveHint", risk === "destructive"],
            ["openWorldHint", risk === "external_side_effect"],
        ]) {
            if (typeof annotations[hint] !== "boolean") {
                fail(name, `${hint} must be a boolean`);
            } else if (requiredByRisk && !annotations[hint]) {
                fail(name, `${hint} must be true for risk ${risk}`);
            } else if (annotations[hint] && !requiredByRisk && !guarded) {
                fail(name, `${hint}:true requires a confirmation-guarded risk, found ${risk}`);
            }
        }
        if (typeof annotations.idempotentHint !== "boolean") fail(name, "idempotentHint must be a boolean");
        if (destructiveHint !== annotations.destructiveHint) fail(name, "destructiveHint must equal annotations.destructiveHint");
        if (annotations.destructiveHint === true) destructiveTools += 1;
        if (/_(delete|remove)(?![a-z])/.test(name) && risk !== "destructive") {
            fail(name, "must publish risk destructive and destructiveHint:true");
        }
    }

    const counted = { totalTools: tools.length, riskDistribution, guardedTools, destructiveTools };
    for (const [field, value] of Object.entries(counted)) {
        if (!isDeepStrictEqual(summary[field], value)) {
            fail(`summary.${field}`, `is ${JSON.stringify(summary[field])}, the tools have ${JSON.stringify(value)}`);
        }
    }
    if (tools.length === 0) fail("tools", "must not be empty");
    return failures;
}

function checkRegistration(root) {
    const failures = [];
    const toolsDirectory = path.join(root, "mcp/src/tools");
    for (const file of fs.readdirSync(toolsDirectory, { recursive: true }).filter((name) => name.endsWith(".ts"))) {
        if (/\bserver\.registerTool\s*\(/.test(fs.readFileSync(path.join(toolsDirectory, file), "utf8"))) {
            failures.push(`mcp/src/tools/${file}: tool modules must use defineTool, defineGuardedTool or defineDelegatingTool`);
        }
    }
    const result = fs.readFileSync(path.join(root, "mcp/src/result.ts"), "utf8");
    for (const helper of ["defineTool", "defineGuardedTool", "defineDelegatingTool"]) {
        if (!result.includes(`export function ${helper}`)) failures.push(`mcp/src/result.ts: ${helper} is missing`);
    }
    if (!result.includes("server.registerTool(")) failures.push("mcp/src/result.ts: no helper registers the tool");
    return failures;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "docs/mcp-tool-manifest.json"), "utf8"));
    const failures = [...checkManifest(manifest), ...checkRegistration(root)];
    if (failures.length > 0) {
        console.error("MCP write-safety contract failed:");
        for (const failure of failures) console.error(`- ${failure}`);
        process.exit(1);
    }
    const { totalTools, guardedTools, destructiveTools } = manifest.summary;
    console.log(`MCP write-safety contract passed (${totalTools} tools, ${guardedTools} guarded, ${destructiveTools} destructive).`);
}
