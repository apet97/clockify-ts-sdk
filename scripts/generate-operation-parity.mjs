#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exactOperationName } from "./lib/exact-operation-name.mjs";
import { clientPath, explicitlyNamed, namingProblems } from "./lib/operation-parity-contract.mjs";
import { isDeepStrictEqual } from "node:util";
import { writeFileAtomic } from "./live/live-evidence-attestation.mjs";
import { goMcpSource, withoutGoMcpProvenance } from "./lib/operation-parity-provenance.mjs";
import { candidateTools } from "./lib/operation-parity-aliases.mjs";
import { scanCliLeafCallSites, cliLeafByClientPath } from "./lib/operation-parity-cli.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const openapiPath = path.join(root, "spec", "surface", "openapi-operations.json");
const receiptPath = path.join(root, "output", "ts-sdk", "codegen-receipt.json");
const goCatalogPath = path.join(root, "..", "GOCLMCP", "docs", "tool-catalog.json");
const overridesPath = path.join(root, "spec", "surface", "operation-parity-overrides.json");
const classificationsPath = path.join(root, "spec", "surface", "sdk-operation-naming-classifications.json");
const jsonPath = path.join(root, "spec", "surface", "operation-parity.json");

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

function readTsMcpTools() {
    const manifest = readJson(path.join(root, "spec", "surface", "mcp-tool-manifest.json"));
    return new Set((manifest.tools ?? []).map((tool) => tool.name).filter(Boolean));
}

const goRecord = path.join(root, "spec", "surface", "go-mcp-verification.json");
const pin = readJson(goRecord);
const catalog = fs.existsSync(goCatalogPath) ? readJson(goCatalogPath) : undefined;
const goSurface = goMcpSource(pin, catalog, args.has("--write"));
if (!goSurface.catalogPresent) {
    console.warn("GOCLMCP sibling absent. Using the tool selection verified " + goSurface.verifiedAt + ".");
}

function readOverrides() {
    if (!fs.existsSync(overridesPath)) return new Map();
    const raw = readJson(overridesPath);
    return new Map((raw.overrides ?? []).map((item) => [item.operationId, item]));
}

function readCliLeafExclusions() {
    if (!fs.existsSync(overridesPath)) return new Map();
    const raw = readJson(overridesPath);
    return new Map((raw.cliLeafExclusions ?? []).map((item) => [item.path, item]));
}

function exactOnlyReason(override, tsMcp, exactOperation) {
    if (!override.useExactOperation) return null;
    if (tsMcp) throw new Error(`${override.operationId}: useExactOperation applies only without a curated tool`);
    return `No curated tool; served by the exact operation tool ${exactOperation}.`;
}

function build({ inventory, receipt }) {
    const tsTools = readTsMcpTools();
    const overrides = readOverrides();
    const cliLeafExclusions = readCliLeafExclusions();
    const cliRows = scanCliLeafCallSites({ root });
    for (const row of cliRows) {
        if (row.calls.length === 0 && !cliLeafExclusions.has(row.path)) {
            console.error(
                `CLI leaf "${row.path}" makes no client.<resource>.<method> call and has no ` +
                    `spec/surface/operation-parity-overrides.json cliLeafExclusions entry -- ` +
                    "a leaf must map to at least one operation or carry an explicit exclusion reason.",
            );
            process.exit(1);
        }
    }
    const cliByClientPath = cliLeafByClientPath(cliRows);
    const sdkByOperation = new Map(receipt.operations.map((row) => [row.operationId, clientPath(row)]));
    const operations = inventory.operations.map((op) => {
        const candidates = candidateTools(op);
        const override = overrides.get(op.operationId) ?? {};
        const inferredTsMcp = candidates.find((name) => tsTools.has(name)) ?? null;
        const sdk = sdkByOperation.get(op.operationId);
        const exactOperation = exactOperationName(sdk);
        const tsMcp = Object.prototype.hasOwnProperty.call(override, "tsMcp") ? override.tsMcp : inferredTsMcp;
        const goMcp = goSurface.lookup(op.operationId, candidates, override.goMcp);
        const inferredCli = cliByClientPath.get(sdk) ?? null;
        const cli = Object.prototype.hasOwnProperty.call(override, "cli") ? override.cli : inferredCli;
        return {
            method: op.method,
            path: op.path,
            operationId: op.operationId,
            sdk,
            sdkNaming: explicitlyNamed(op) ? "explicit" : "operationId-derived",
            candidateTools: candidates,
            tsMcp,
            exactOperation,
            goMcp,
            cli,
            overrideReason: override.reason ?? exactOnlyReason(override, tsMcp, exactOperation),
            parity: {
                sdkGenerated: sdk !== undefined,
                tsMcpExact: Boolean(tsMcp),
                goMcpExact: Boolean(goMcp),
                cliExact: Boolean(cli),
                curated: overrides.has(op.operationId),
            },
        };
    });
    const summary = {
        operations: operations.length,
        sdkGenerated: receipt.operations.length,
        sdkExplicitlyNamed: inventory.operations.filter(explicitlyNamed).length,
        sdkOperationIdDerived: inventory.operations.filter((op) => !explicitlyNamed(op)).length,
        mcpOperationTools: new Set(operations.map(op => op.exactOperation)).size,
        tsMcpExact: operations.filter((op) => op.parity.tsMcpExact).length,
        goMcpExact: operations.filter((op) => op.parity.goMcpExact).length,
        cliExact: operations.filter((op) => op.parity.cliExact).length,
        curated: operations.filter((op) => op.parity.curated).length,
    };
    return {
        schemaVersion: 1,
        purpose: "Receipt-derived operation-level parity map across generated SDK methods, TypeScript MCP tools, GOCLMCP tools, and CLI leaf commands.",
        sources: {
            openapi: "spec/surface/openapi-operations.json",
            sdkCodegenReceipt: "output/ts-sdk/codegen-receipt.json",
            sdkNamingClassifications: "spec/surface/sdk-operation-naming-classifications.json",
            tsMcp: "spec/surface/mcp-tool-manifest.json",
            goMcp: {
                path: "../GOCLMCP/docs/tool-catalog.json",
                catalogPresent: goSurface.catalogPresent,
                carriedForward: !goSurface.catalogPresent,
                carriedFromVerifiedAt: goSurface.verifiedAt,
            },
            cli: "cli/src/commands/*.ts (live-introspected via scripts/lib/operation-parity-cli.mjs)",
            overrides: "spec/surface/operation-parity-overrides.json",
        },
        summary,
        operations,
    };
}

function jsonFor(value) {
    return `${JSON.stringify(value, null, 2)}\n`;
}

const inventory = readJson(openapiPath);
const receipt = readJson(receiptPath);
const { classifications } = readJson(classificationsPath);
const problems = namingProblems({ classifications, inventory, receipt });
if (problems.length > 0) {
    console.error(`Operation parity failed:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
}

const parity = build({ inventory, receipt });
const expectedJson = jsonFor(parity);

const selection = {
    verifiedAt: goSurface.verifiedAt,
    byOperation: Object.fromEntries(parity.operations.filter(op => op.goMcp).map(op => [op.operationId, op.goMcp])),
};
if (args.has("--write") && goSurface.catalogPresent) {
    writeFileAtomic(goRecord, jsonFor(selection));
} else if (!isDeepStrictEqual(selection, pin)) {
    throw new Error("Go tool selection changed. Run make operation-parity with the current GOCLMCP catalog.");
}

if (args.has("--write")) {
    writeFileAtomic(jsonPath, expectedJson);
    console.log("wrote spec/surface/operation-parity.json");
    process.exit(0);
}

if (args.has("--check")) {
    const currentJson = fs.existsSync(jsonPath) ? fs.readFileSync(jsonPath, "utf8") : "";
    const stale = [];
    if (withoutGoMcpProvenance(currentJson) !== withoutGoMcpProvenance(expectedJson)) {
        stale.push("spec/surface/operation-parity.json");
    }
    if (stale.length > 0) {
        console.error(`Operation parity drift: ${stale.join(", ")}. Run make operation-parity.`);
        process.exit(1);
    }
    console.log("operation parity is current");
    process.exit(0);
}

process.stdout.write(expectedJson);
