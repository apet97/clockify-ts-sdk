#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { exactOperationName } from "./lib/exact-operation-name.mjs";
import { anchorProblems, clientPath, explicitlyNamed, namingProblems } from "./lib/operation-parity-contract.mjs";
import { buildOperationEvidenceSemanticExpectations } from "./lib/operation-evidence-semantics.mjs";
import { withoutGoMcpProvenance } from "./lib/operation-parity-provenance.mjs";
import { candidateTools } from "./lib/operation-parity-aliases.mjs";
import { scanCliLeafCallSites, cliLeafByClientPath } from "./lib/operation-parity-cli.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const openapiPath = path.join(root, "docs", "openapi-operations.json");
const receiptPath = path.join(root, "output", "ts-sdk", "codegen-receipt.json");
const goCatalogPath = path.join(root, "..", "GOCLMCP", "docs", "tool-catalog.json");
const overridesPath = path.join(root, "docs", "operation-parity-overrides.json");
const classificationsPath = path.join(root, "docs", "sdk-operation-naming-classifications.json");
const evidenceAnchorInventoryPath = path.join(
    root,
    "docs",
    "operation-evidence-anchor-inventory.json",
);
const evidenceSemanticContractPath = path.join(
    root,
    "docs",
    "operation-evidence-semantic-contract.json",
);
const correctedOpenapiPath = path.join(
    root,
    "spec",
    "corrected",
    "clockify.corrected.openapi.yaml",
);
const discrepancyLedgerPath = path.join(root, "spec", "evidence", "discrepancies.md");
const jsonPath = path.join(root, "docs", "operation-parity.json");
const mdPath = path.join(root, "docs", "operation-parity.md");

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

function readTsMcpTools() {
    const manifest = readJson(path.join(root, "docs", "mcp-tool-manifest.json"));
    return new Set((manifest.tools ?? []).map((tool) => tool.name).filter(Boolean));
}

function readExistingGoMcpByOperation() {
    if (!fs.existsSync(jsonPath)) return new Map();
    const current = readJson(jsonPath);
    return new Map(
        (current.operations ?? [])
            .filter((op) => op.operationId && op.goMcp)
            .map((op) => [op.operationId, op.goMcp]),
    );
}

function readExistingGoMcpVerifiedAt() {
    if (!fs.existsSync(jsonPath)) return null;
    const current = readJson(jsonPath);
    const existing = current.sources?.goMcp;
    if (existing && typeof existing === "object" && typeof existing.carriedFromVerifiedAt === "string") {
        return existing.carriedFromVerifiedAt;
    }
    return null;
}

function readGoMcpSurface() {
    const catalogPresent = fs.existsSync(goCatalogPath);
    if (!catalogPresent) {
        const byOperation = readExistingGoMcpByOperation();
        const verifiedAt = readExistingGoMcpVerifiedAt();
        if (verifiedAt) {
            const ageDays = Math.floor((Date.now() - Date.parse(`${verifiedAt}T00:00:00Z`)) / 86_400_000);
            console.warn(
                `generate-operation-parity: GOCLMCP sibling not present; carrying forward existing goMcp ` +
                    `values (last verified ${verifiedAt}, ${ageDays} day(s) ago).`,
            );
        } else {
            console.warn(
                "generate-operation-parity: GOCLMCP sibling not present; carrying forward existing goMcp " +
                    "values (verification date unknown -- never stamped by a sibling-present run).",
            );
        }
        return {
            tools: new Set(byOperation.values()),
            byOperation,
            catalogPresent: false,
            verifiedAt,
        };
    }
    const catalog = readJson(goCatalogPath);
    return {
        tools: new Set((catalog.tools ?? []).map((tool) => tool.name).filter(Boolean)),
        byOperation: new Map(),
        catalogPresent: true,
        verifiedAt: new Date().toISOString().slice(0, 10),
    };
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
    const goSurface = readGoMcpSurface();
    const overrides = readOverrides();
    const cliLeafExclusions = readCliLeafExclusions();
    const cliRows = scanCliLeafCallSites({ root });
    for (const row of cliRows) {
        if (row.calls.length === 0 && !cliLeafExclusions.has(row.path)) {
            console.error(
                `CLI leaf "${row.path}" makes no client.<resource>.<method> call and has no ` +
                    `docs/operation-parity-overrides.json cliLeafExclusions entry -- ` +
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
        const inferredGoMcp =
            goSurface.byOperation.get(op.operationId) ??
            candidates.find((name) => goSurface.tools.has(name)) ??
            null;
        const sdk = sdkByOperation.get(op.operationId);
        const exactOperation = exactOperationName(sdk);
        const tsMcp = Object.prototype.hasOwnProperty.call(override, "tsMcp") ? override.tsMcp : inferredTsMcp;
        const goMcp = Object.prototype.hasOwnProperty.call(override, "goMcp") ? override.goMcp : inferredGoMcp;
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
            openapi: "docs/openapi-operations.json",
            sdkCodegenReceipt: "output/ts-sdk/codegen-receipt.json",
            sdkNamingClassifications: "docs/sdk-operation-naming-classifications.json",
            operationEvidenceAnchors: "docs/operation-evidence-anchor-inventory.json",
            tsMcp: "docs/mcp-tool-manifest.json",
            goMcp: {
                path: "../GOCLMCP/docs/tool-catalog.json",
                catalogPresent: goSurface.catalogPresent,
                carriedForward: !goSurface.catalogPresent,
                carriedFromVerifiedAt: goSurface.verifiedAt,
            },
            cli: "cli/src/commands/*.ts (live-introspected via scripts/lib/operation-parity-cli.mjs)",
            overrides: "docs/operation-parity-overrides.json",
        },
        summary,
        operations,
    };
}

function jsonFor(value) {
    return `${JSON.stringify(value, null, 2)}\n`;
}

function cell(value) {
    if (Array.isArray(value)) return value.length ? value.map((item) => `\`${item}\``).join("<br>") : "-";
    if (value === null || value === undefined || value === false || value === "") return "-";
    if (value === true) return "yes";
    return `\`${String(value).replaceAll("|", "\\|")}\``;
}

function markdownFor(value) {
    const lines = [];
    lines.push("<!-- Generated by scripts/generate-operation-parity.mjs. Run `make operation-parity` after OpenAPI, SDK naming, CLI, or MCP tool changes. -->");
    lines.push("");
    lines.push("# Operation Parity Matrix");
    lines.push("");
    lines.push(value.purpose);
    lines.push("");
    lines.push("## Summary");
    lines.push("");
    lines.push("| Metric | Count |");
    lines.push("|---|---:|");
    for (const [key, count] of Object.entries(value.summary)) lines.push(`| ${key} | ${count} |`);
    lines.push("");
    lines.push("## Operations");
    lines.push("");
    lines.push("| Method | Path | Operation ID | Generated SDK | SDK naming | Curated TS MCP | Exact operation tool | Go MCP exact | CLI exact | Curated reason | Candidate tools |");
    lines.push("|---|---|---|---|---|---|---|---|---|---|---|");
    for (const op of value.operations) {
        lines.push(`| ${op.method} | \`${op.path}\` | ${cell(op.operationId)} | ${cell(op.sdk)} | ${cell(op.sdkNaming)} | ${cell(op.tsMcp)} | ${cell(op.exactOperation)} | ${cell(op.goMcp)} | ${cell(op.cli)} | ${op.overrideReason ? op.overrideReason.replaceAll("|", "\\|") : "-"} | ${cell(op.candidateTools)} |`);
    }
    lines.push("");
    return `${lines.join("\n")}\n`;
}

const inventory = readJson(openapiPath);
const receipt = readJson(receiptPath);
const { classifications } = readJson(classificationsPath);
const { anchors } = readJson(evidenceAnchorInventoryPath);
const ledger = fs.readFileSync(discrepancyLedgerPath, "utf8");
const problems = [
    ...namingProblems({ classifications, inventory, receipt }),
    ...anchorProblems({
        anchors,
        inventory,
        ledgerIds: new Set([...ledger.matchAll(/^### `([^`]+)`/gm)].map(([, id]) => id)),
        semanticExpectations: buildOperationEvidenceSemanticExpectations({
            inventory,
            openapi: parse(fs.readFileSync(correctedOpenapiPath, "utf8")),
            semanticContract: readJson(evidenceSemanticContractPath),
        }),
    }),
];
if (problems.length > 0) {
    console.error(`Operation parity failed:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
}

const parity = build({ inventory, receipt });
const expectedJson = jsonFor(parity);
const expectedMd = markdownFor(parity);

if (args.has("--write")) {
    fs.writeFileSync(jsonPath, expectedJson);
    fs.writeFileSync(mdPath, expectedMd);
    console.log("wrote docs/operation-parity.{json,md}");
    process.exit(0);
}

if (args.has("--check")) {
    const currentJson = fs.existsSync(jsonPath) ? fs.readFileSync(jsonPath, "utf8") : "";
    const currentMd = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, "utf8") : "";
    const stale = [];
    if (withoutGoMcpProvenance(currentJson) !== withoutGoMcpProvenance(expectedJson)) {
        stale.push("docs/operation-parity.json");
    }
    if (currentMd !== expectedMd) stale.push("docs/operation-parity.md");
    if (stale.length > 0) {
        console.error(`Operation parity drift: ${stale.join(", ")}. Run make operation-parity.`);
        process.exit(1);
    }
    console.log("operation parity is current");
    process.exit(0);
}

process.stdout.write(expectedJson);
