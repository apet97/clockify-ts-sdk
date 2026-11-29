#!/usr/bin/env node
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const contract = await readJson("docs/mcp-write-safety-contract.json", "contractPath");
const manifest = await readJson(
    process.env.MCP_WRITE_SAFETY_MANIFEST ??
        contract.sources?.toolManifest ??
        "docs/mcp-tool-manifest.json",
    "toolManifest",
);

const risks = [
    "read",
    "routine_write",
    "business_write",
    "external_side_effect",
    "privileged",
    "destructive",
];
const guardedRisks = new Set([
    "business_write",
    "external_side_effect",
    "privileged",
    "destructive",
]);
const destructiveNamePattern = /_(delete|remove)(?![a-z])/;

function fail(label, message) {
    failures.push(`${label}: ${message}`);
}

function safeRelativePath(label, relPath) {
    if (typeof relPath !== "string" || relPath.trim().length === 0) {
        fail(label, "must be a non-empty string");
        return null;
    }
    const normalized = path.normalize(relPath);
    if (path.isAbsolute(relPath) || normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
        fail(label, "must be a repo-relative path without parent traversal");
        return null;
    }
    return normalized;
}

async function readRel(relPath, label = relPath) {
    const safePath = safeRelativePath(label, relPath);
    if (safePath == null) return "";
    try {
        return await readFile(path.join(root, safePath), "utf8");
    } catch {
        fail(safePath, "missing file");
        return "";
    }
}

async function readJson(relPath, label = relPath) {
    const text = await readRel(relPath, label);
    if (!text) return {};
    try {
        return JSON.parse(text);
    } catch (error) {
        fail(label, `invalid JSON: ${error.message}`);
        return {};
    }
}

function sameRecord(left, right) {
    const keys = new Set([...Object.keys(left ?? {}), ...Object.keys(right ?? {})]);
    return [...keys].every((key) => left?.[key] === right?.[key]);
}

function validateContract() {
    if (contract.schemaVersion !== 2) fail("schemaVersion", "must be 2");
    if (typeof contract.purpose !== "string" || contract.purpose.trim().length === 0) {
        fail("purpose", "must be a non-empty string");
    }
    for (const [key, value] of Object.entries({
        riskMetaKey: "io.github.apet97.clockify115/risk",
        confirmationMetaKey: "io.github.apet97.clockify115/confirmation",
        guardedConfirmation: "preview_token",
        unguardedConfirmation: "none",
        executorConfirmation: "target",
    })) {
        if (contract.metadata?.[key] !== value) {
            fail(`metadata.${key}`, `must be ${JSON.stringify(value)}`);
        }
    }
    safeRelativePath("sources.toolManifest", contract.sources?.toolManifest);
    safeRelativePath("sources.toolsDirectory", contract.sources?.toolsDirectory);
    safeRelativePath("sources.registrationModule", contract.sources?.registrationModule);
}

function validateManifest() {
    if (manifest.schemaVersion !== 2) fail("toolManifest.schemaVersion", "must be 2");
    if (!Array.isArray(manifest.tools)) {
        fail("toolManifest.tools", "must be an array");
        return;
    }
    // The manifest is the single count source: runtime introspection writes
    // it and mcp-tool-manifest-drift keeps it honest, so this gate checks the
    // manifest's own summary against a recount of its tool rows instead of a
    // hand-typed contract copy. Exact tool-count anchors live in
    // mcp/tests/server.test.ts and mcp/tests/tool-manifest.test.ts.
    if (manifest.tools.length !== manifest.summary?.totalTools) {
        fail(
            "toolManifest.summary.totalTools",
            `summary says ${manifest.summary?.totalTools}, tools[] has ${manifest.tools.length}`,
        );
    }

    const names = new Set();
    const distribution = Object.fromEntries(risks.map((risk) => [risk, 0]));
    let guardedCount = 0;
    let destructiveCount = 0;
    for (const tool of manifest.tools) {
        const name = typeof tool?.name === "string" ? tool.name : "(unnamed tool)";
        if (names.has(name)) fail(name, "duplicate tool registration");
        names.add(name);

        if (!risks.includes(tool?.risk)) {
            fail(name, `invalid or missing risk ${JSON.stringify(tool?.risk)}`);
        } else {
            distribution[tool.risk] += 1;
        }
        const guarded = guardedRisks.has(tool?.risk);
        const delegated = name === "clockify_tools_read" || name === "clockify_tools_write";
        if (delegated) {
            const read = name === "clockify_tools_read";
            if (tool.risk !== (read ? "read" : "destructive") ||
                tool.annotations?.openWorldHint !== !read || tool.annotations?.idempotentHint !== read) {
                fail(name, "invalid delegating executor risk or hints");
            }
        }
        const expectedConfirmation = delegated ? "target" : guarded ? "preview_token" : "none";
        if (tool?.confirmation !== expectedConfirmation) {
            fail(
                name,
                `risk ${JSON.stringify(tool?.risk)} requires confirmation ${expectedConfirmation}, found ${JSON.stringify(tool?.confirmation)}`,
            );
        }
        if (guarded && !delegated) guardedCount += 1;

        const annotations = tool?.annotations ?? {};
        if (annotations.readOnlyHint !== (tool?.risk === "read")) {
            fail(name, `readOnlyHint must be ${tool?.risk === "read"} for risk ${JSON.stringify(tool?.risk)}`);
        }
        // destructiveHint/openWorldHint are risk-derived and raise-only
        // (TOOL_HINT_ESCALATIONS in mcp/src/tool-risk.ts): the risk class sets
        // the floor, and only a confirmation-guarded tool may claim more.
        for (const [key, requiredByRisk] of [
            ["destructiveHint", tool?.risk === "destructive"],
            ["openWorldHint", tool?.risk === "external_side_effect"],
        ]) {
            if (typeof annotations[key] !== "boolean") {
                fail(name, `${key} must be a boolean`);
            } else if (requiredByRisk && !annotations[key]) {
                fail(name, `${key} must be true for risk ${JSON.stringify(tool?.risk)}`);
            } else if (annotations[key] && !requiredByRisk && !guarded) {
                fail(name, `${key}:true requires a confirmation-guarded risk, found ${JSON.stringify(tool?.risk)}`);
            }
        }
        if (typeof annotations.idempotentHint !== "boolean") {
            fail(name, "idempotentHint must be a boolean");
        }
        if (tool?.destructiveHint !== annotations.destructiveHint) {
            fail(name, `destructiveHint must equal annotations.destructiveHint (${annotations.destructiveHint})`);
        }
        if (annotations.destructiveHint === true) destructiveCount += 1;

        if (destructiveNamePattern.test(name) && tool?.risk !== "destructive") {
            fail(name, "must publish risk destructive and destructiveHint:true");
        }
    }

    if (!sameRecord(manifest.summary?.riskDistribution, distribution)) {
        fail(
            "toolManifest.summary.riskDistribution",
            `summary says ${JSON.stringify(manifest.summary?.riskDistribution)}, tools[] recount is ${JSON.stringify(distribution)}`,
        );
    }
    if (manifest.summary?.guardedTools !== guardedCount) {
        fail(
            "toolManifest.summary.guardedTools",
            `summary says ${manifest.summary?.guardedTools}, tools[] recount is ${guardedCount}`,
        );
    }
    if (manifest.summary?.destructiveTools !== destructiveCount) {
        fail(
            "toolManifest.summary.destructiveTools",
            `summary says ${manifest.summary?.destructiveTools}, tools[] recount is ${destructiveCount}`,
        );
    }
}

async function validateRegistrationBoundary() {
    const toolsDirectory = safeRelativePath(
        "sources.toolsDirectory",
        contract.sources?.toolsDirectory,
    );
    if (toolsDirectory) {
        const files = await listTypeScriptFiles(path.join(root, toolsDirectory));
        for (const file of files) {
            const text = await readFile(file, "utf8");
            if (/\bserver\.registerTool\s*\(/.test(text)) {
                fail(
                    path.relative(root, file),
                    "tool modules must use defineTool, defineGuardedTool or defineDelegatingTool",
                );
            }
        }
    }
    const registrationModule = await readRel(contract.sources?.registrationModule);
    for (const marker of [
        "export function defineTool",
        "export function defineGuardedTool",
        "export function defineDelegatingTool",
        "server.registerTool(",
    ]) {
        if (!registrationModule.includes(marker)) {
            fail(contract.sources?.registrationModule ?? "registrationModule", `missing ${marker}`);
        }
    }
}

async function listTypeScriptFiles(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) files.push(...(await listTypeScriptFiles(absolute)));
        else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(absolute);
    }
    return files.sort((a, b) => a.localeCompare(b));
}

validateContract();
validateManifest();
await validateRegistrationBoundary();

if (failures.length > 0) {
    console.error("MCP write-safety contract failed:");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}

console.log(
    `MCP write-safety contract passed (${manifest.summary?.totalTools} tools, ` +
        `${manifest.summary?.guardedTools} guarded, ${manifest.summary?.destructiveTools} destructive).`,
);
