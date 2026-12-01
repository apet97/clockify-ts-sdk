#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { reportGateFailure, reportGateSuccess } from "./lib/gate-failure-footer.mjs";

const rootArgIndex = process.argv.indexOf("--root");
const root = rootArgIndex === -1
    ? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
    : path.resolve(process.argv[rootArgIndex + 1] ?? "");
const failures = [];

function fail(message) {
    failures.push(message);
}
function readRelative(rel, label = rel) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) {
        fail(`${label}: missing`);
        return "";
    }
    return fs.readFileSync(abs, "utf8");
}
function readJson(rel) {
    const text = readRelative(rel);
    if (text === "") return null;
    try {
        return JSON.parse(text);
    } catch (error) {
        fail(`${rel}: invalid JSON (${error.message})`);
        return null;
    }
}

function resolvePointer(obj, pointer) {
    const [dotted, op] = pointer.split("#");
    let value = obj;
    for (const key of dotted.split(".").filter(Boolean)) {
        value = value?.[key];
    }
    if (op === "length") return Array.isArray(value) ? value.length : undefined;
    if (op === "keys") return value && typeof value === "object" ? Object.keys(value).length : undefined;
    return value;
}

const contract = readJson("docs/docs-counts-contract.json") ?? {};
if (contract.schemaVersion !== 1) fail("schemaVersion: must be 1");
if (typeof contract.purpose !== "string" || !contract.purpose.trim()) fail("purpose: required");

if (failures.length > 0) {
    reportGateFailure({
        label: "docs counts contract shape",
        failures,
        makeTarget: "docs-counts",
        contractPath: "docs/docs-counts-contract.json",
    });
}

const openapiOps = readJson("docs/openapi-operations.json") ?? {};
const parity = readJson("docs/operation-parity.json") ?? {};
const dispositions = readJson("docs/operation-dispositions.json") ?? {};
const mcpTools = readJson("docs/mcp-tools.json") ?? {};
const productSurface = readJson("docs/product-surface.json") ?? {};
const cliCommands = readJson("docs/cli-commands.json") ?? {};
const sdkApi = readJson("docs/sdk-public-api.json") ?? {};

function eq(label, a, b) {
    if (a !== b) fail(`consistency: ${label} (${a} != ${b})`);
}
const tsMcp = productSurface?.packages?.tsMcp ?? {};
const domainSum = Array.isArray(mcpTools?.domainGroups)
    ? mcpTools.domainGroups.reduce((acc, g) => acc + (g?.count ?? 0), 0)
    : NaN;

eq("operations openapi-operations vs operation-parity", openapiOps.operationCount, parity?.summary?.operations);
eq("SDK generated vs operations", parity?.summary?.sdkGenerated, parity?.summary?.operations);
eq("SDK generated parity vs dispositions", parity?.summary?.sdkGenerated, dispositions?.summary?.sdkGenerated);
eq(
    "SDK explicit+derived vs generated",
    (parity?.summary?.sdkExplicitlyNamed ?? NaN) + (parity?.summary?.sdkOperationIdDerived ?? NaN),
    parity?.summary?.sdkGenerated,
);
eq("mcp totalTools vs workflow+domain", mcpTools?.summary?.totalTools, (mcpTools?.summary?.workflowTools ?? NaN) + (mcpTools?.summary?.domainTools ?? NaN));
eq("mcp workflowTools count vs array", mcpTools?.summary?.workflowTools, Array.isArray(mcpTools?.workflowTools) ? mcpTools.workflowTools.length : NaN);
eq("mcp domainTools vs domainGroups sum", mcpTools?.summary?.domainTools, domainSum);
eq("product-surface declaredToolCount vs mcp totalTools", tsMcp.declaredToolCount, mcpTools?.summary?.totalTools);
eq("product-surface declaredWorkflowToolCount vs mcp workflowTools", tsMcp.declaredWorkflowToolCount, mcpTools?.summary?.workflowTools);
eq("product-surface declaredDomainToolCount vs mcp domainTools", tsMcp.declaredDomainToolCount, mcpTools?.summary?.domainTools);

const proseDocs = Array.isArray(contract.proseDocs) ? contract.proseDocs : [];
const forbidden = Array.isArray(contract.forbiddenStrings) ? contract.forbiddenStrings : [];
for (const doc of proseDocs) {
    const text = readRelative(doc);
    for (const stale of forbidden) {
        if (text.includes(stale)) fail(`${doc}: contains stale count string ${JSON.stringify(stale)}`);
    }
}

for (const entry of Array.isArray(contract.derivedClaims) ? contract.derivedClaims : []) {
    const text = readRelative(entry.path);
    for (const claim of Array.isArray(entry.claims) ? entry.claims : []) {
        let value;
        if (typeof claim.sourceDir === "string") {
            const dirAbs = path.join(root, claim.sourceDir);
            if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) {
                fail(`${entry.path}: derived claim sourceDir ${claim.sourceDir} is not a directory`);
                continue;
            }
            value = fs.readdirSync(dirAbs).filter((name) => name.endsWith(".md")).length;
        } else {
            const source = readJson(claim.source) ?? {};
            value = resolvePointer(source, claim.pointer);
            if (value === undefined) {
                fail(`${entry.path}: derived claim source ${claim.source} has no ${claim.pointer}`);
                continue;
            }
        }
        for (const template of Array.isArray(claim.templates) ? claim.templates : []) {
            const marker = String(template).replaceAll("{value}", String(value));
            if (!text.includes(marker)) {
                fail(`${entry.path}: missing derived current claim ${JSON.stringify(marker)}`);
            }
        }
    }
}

let liveSuccessHeadline = null;
const liveCfg = contract.liveSuccessProse;
if (liveCfg && typeof liveCfg === "object") {
    const specText = readRelative(liveCfg.specPath);
    const marker = liveCfg.marker ?? "x-clockify-live-status: live-success";
    const live = specText === "" ? NaN : specText.split(marker).length - 1;
    const total = resolvePointer(openapiOps, liveCfg.totalPointer ?? "operationCount");
    liveSuccessHeadline = `${live}/${total}`;
    for (const doc of Array.isArray(liveCfg.mustAppearIn) ? liveCfg.mustAppearIn : []) {
        const text = readRelative(doc);
        if (!text.includes(liveSuccessHeadline)) {
            fail(
                `${doc}: missing the current derived live-success headline ${JSON.stringify(liveSuccessHeadline)} ` +
                    `(spec live-success markers = ${live}, operationCount = ${total})`,
            );
        }
    }
}

if (failures.length > 0) {
    reportGateFailure({
        label: "docs counts contract",
        failures,
        makeTarget: "docs-counts",
        contractPath: "docs/docs-counts-contract.json",
    });
}

const sources = {
    "docs/openapi-operations.json": openapiOps,
    "docs/operation-parity.json": parity,
    "docs/mcp-tools.json": mcpTools,
    "docs/cli-commands.json": cliCommands,
    "docs/sdk-public-api.json": sdkApi,
};
const printed = (contract.authoritativeCounts ?? [])
    .map((c) => `${c.label}=${resolvePointer(sources[c.source] ?? {}, c.pointer)}`)
    .join(", ");
const liveNote = liveSuccessHeadline ? `, live-success=${liveSuccessHeadline}` : "";
console.log(`docs counts contract passed (${printed}${liveNote})`);

const checksExecuted =
    9 +
    proseDocs.length * forbidden.length +
    (Array.isArray(contract.derivedClaims) ? contract.derivedClaims : []).reduce(
        (total, entry) =>
            total +
            (Array.isArray(entry.claims) ? entry.claims : []).reduce(
                (claimTotal, claim) => claimTotal + (Array.isArray(claim.templates) ? claim.templates.length : 0),
                0,
            ),
        0,
    ) +
    (liveCfg && typeof liveCfg === "object" ? (Array.isArray(liveCfg.mustAppearIn) ? liveCfg.mustAppearIn.length : 0) : 0);
reportGateSuccess({ checksExecuted, makeTarget: "docs-counts", extra: printed });
