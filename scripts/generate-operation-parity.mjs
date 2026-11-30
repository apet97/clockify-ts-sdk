#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { exactOperationName } from "./lib/exact-operation-name.mjs";
import {
    buildOperationEvidenceAudit,
    buildOperationDisposition,
    validateOperationDisposition,
} from "./lib/operation-parity-contract.mjs";
import {
    buildOperationEvidenceSemanticExpectations,
    extractCanonicalPaginatedRoutes,
} from "./lib/operation-evidence-semantics.mjs";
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
const evidenceMapPath = path.join(root, "docs", "operation-evidence-map.json");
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
const canonicalGeneratorPath = path.join(root, "..", "GOCLMCP", "scripts", "gen-clockify-openapi");
const discrepancyLedgerPath = path.join(root, "spec", "evidence", "discrepancies.md");
const dispositionPath = path.join(root, "docs", "operation-dispositions.json");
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

// W5: when the sibling GOCLMCP checkout is absent (CI is sibling-less by
// design), the generator falls back to the values already committed in
// docs/operation-parity.json. Left unmarked, that fallback is circular --
// the artifact becomes both this run's output AND its own input, and goMcp
// values can be carried forward indefinitely with nothing recording that
// they were never re-verified. This reads the PREVIOUSLY STAMPED
// verification date (not "now") so repeated sibling-less runs keep
// propagating the true last-verified date instead of resetting it on every
// carry-forward.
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

// W1: leaves whose action handler makes no client.<resource>.<method> call
// at all (an SDK escape hatch, a diagnostics tool, a pure renderer, ...)
// cannot be auto-derived, so they are curated explicitly by leaf path
// rather than by operationId. Validated below against the LIVE scan --
// a new CLI leaf added with zero client calls and no matching entry here
// fails closed instead of silently vanishing from the parity artifact.
function readCliLeafExclusions() {
    if (!fs.existsSync(overridesPath)) return new Map();
    const raw = readJson(overridesPath);
    return new Map((raw.cliLeafExclusions ?? []).map((item) => [item.path, item]));
}

// V6: resourceAliases, methodAliases, and candidateTools live in
// ./lib/operation-parity-aliases.mjs so both alias maps are directly
// unit-testable (see generate-operation-parity.test.mjs) without staging
// this generator's full input set.

// An override without a curated tool names the exact operation tool instead
// of repeating that no MCP tool exists.
function exactOnlyReason(override, tsMcp, exactOperation) {
    if (!override.useExactOperation) return null;
    if (tsMcp) throw new Error(`${override.operationId}: useExactOperation applies only without a curated tool`);
    return `No curated tool; served by the exact operation tool ${exactOperation}.`;
}

function build({ disposition, inventory }) {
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
    const dispositionByOperation = new Map(
        disposition.operations.map((operation) => [operation.operationId, operation]),
    );
    const operations = inventory.operations.map((op) => {
        const candidates = candidateTools(op);
        const override = overrides.get(op.operationId) ?? {};
        const generatedDisposition = dispositionByOperation.get(op.operationId);
        const inferredTsMcp = candidates.find((name) => tsTools.has(name)) ?? null;
        const inferredGoMcp =
            goSurface.byOperation.get(op.operationId) ??
            candidates.find((name) => goSurface.tools.has(name)) ??
            null;
        const sdk = generatedDisposition?.generated?.clientPath ?? null;
        const exactOperation = exactOperationName(sdk);
        const tsMcp = Object.prototype.hasOwnProperty.call(override, "tsMcp") ? override.tsMcp : inferredTsMcp;
        const goMcp = Object.prototype.hasOwnProperty.call(override, "goMcp") ? override.goMcp : inferredGoMcp;
        const inferredCli = sdk ? cliByClientPath.get(sdk) ?? null : null;
        const cli = Object.prototype.hasOwnProperty.call(override, "cli") ? override.cli : inferredCli;
        return {
            method: op.method,
            path: op.path,
            operationId: op.operationId,
            sdk,
            sdkNaming: generatedDisposition?.sdkNaming ?? null,
            candidateTools: candidates,
            tsMcp,
            exactOperation,
            goMcp,
            cli,
            overrideReason: override.reason ?? exactOnlyReason(override, tsMcp, exactOperation),
            parity: {
                sdkGenerated: generatedDisposition?.generated?.reachable === true,
                tsMcpExact: Boolean(tsMcp),
                goMcpExact: Boolean(goMcp),
                cliExact: Boolean(cli),
                curated: overrides.has(op.operationId),
            },
        };
    });
    const summary = {
        operations: operations.length,
        ...disposition.summary,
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
            operationEvidence: "docs/operation-evidence-map.json",
            operationEvidenceAnchors: "docs/operation-evidence-anchor-inventory.json",
            operationDispositions: "docs/operation-dispositions.json",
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
const classificationDocument = readJson(classificationsPath);
if (
    classificationDocument.schemaVersion !== 1 ||
    typeof classificationDocument.purpose !== "string" ||
    !Array.isArray(classificationDocument.classifications)
) {
    console.error("SDK operation naming classifications must have schemaVersion 1, purpose, and classifications");
    process.exit(1);
}
const classifications = classificationDocument.classifications ?? [];
const evidenceAnchorDocument = readJson(evidenceAnchorInventoryPath);
if (
    evidenceAnchorDocument.schemaVersion !== 1 ||
    typeof evidenceAnchorDocument.purpose !== "string" ||
    !Array.isArray(evidenceAnchorDocument.anchors)
) {
    console.error("Operation evidence anchor inventory must have schemaVersion 1, purpose, and anchors");
    process.exit(1);
}
const evidenceAnchors = evidenceAnchorDocument.anchors;
const evidenceSemanticContract = readJson(evidenceSemanticContractPath);
if (
    evidenceSemanticContract.schemaVersion !== 1 ||
    typeof evidenceSemanticContract.purpose !== "string" ||
    !Array.isArray(evidenceSemanticContract.canonicalPaginatedRoutes)
) {
    console.error("Operation evidence semantic contract must have schemaVersion 1, purpose, and canonicalPaginatedRoutes");
    process.exit(1);
}
if (fs.existsSync(canonicalGeneratorPath)) {
    const generatorRoutes = extractCanonicalPaginatedRoutes(
        fs.readFileSync(canonicalGeneratorPath, "utf8"),
    );
    if (
        JSON.stringify(generatorRoutes) !==
        JSON.stringify(evidenceSemanticContract.canonicalPaginatedRoutes)
    ) {
        console.error("Operation evidence semantic pagination routes differ from GOCLMCP PAGINATED_LIST_OPS");
        process.exit(1);
    }
}
const semanticEvidenceExpectations = buildOperationEvidenceSemanticExpectations({
    inventory,
    openapi: parse(fs.readFileSync(correctedOpenapiPath, "utf8")),
    semanticContract: evidenceSemanticContract,
});
const evidenceAudit = buildOperationEvidenceAudit({ evidenceAnchors, inventory });
const evidenceDocument = {
    schemaVersion: 1,
    purpose: "Explicit evidence audit for every corrected OpenAPI operation, derived from the separately reviewed complete discrepancy-anchor inventory.",
    sources: {
        openapi: "docs/openapi-operations.json",
        anchorInventory: "docs/operation-evidence-anchor-inventory.json",
        semanticContract: "docs/operation-evidence-semantic-contract.json",
        discrepancyLedger: "spec/evidence/discrepancies.md",
    },
    summary: {
        operations: evidenceAudit.length,
        applicable: evidenceAudit.filter((row) => row.status === "applicable").length,
        auditedNoApplicableEvidence: evidenceAudit.filter(
            (row) => row.status === "audited-no-applicable-evidence",
        ).length,
    },
    operations: evidenceAudit,
};
const discrepancyLedger = fs.readFileSync(discrepancyLedgerPath, "utf8");
const knownEvidenceIds = new Set(
    [...discrepancyLedger.matchAll(/^### `([^`]+)`/gm)].map((match) => match[1]),
);
const dispositionCore = buildOperationDisposition({
    evidenceAudit,
    inventory,
    receipt,
});
const disposition = {
    schemaVersion: dispositionCore.schemaVersion,
    purpose: "All corrected OpenAPI operations mapped to codegen-receipt reachability and governed SDK naming classification.",
    sources: {
        openapi: "docs/openapi-operations.json",
        sdkCodegenReceipt: "output/ts-sdk/codegen-receipt.json",
        sdkNamingClassifications: "docs/sdk-operation-naming-classifications.json",
        operationEvidence: "docs/operation-evidence-map.json",
        operationEvidenceAnchors: "docs/operation-evidence-anchor-inventory.json",
        operationEvidenceSemantics: "docs/operation-evidence-semantic-contract.json",
        discrepancyLedger: "spec/evidence/discrepancies.md",
    },
    summary: dispositionCore.summary,
    operations: dispositionCore.operations,
};
const dispositionFailures = validateOperationDisposition({
    artifact: disposition,
    classifications,
    evidenceAnchors,
    evidenceAudit,
    inventory,
    knownEvidenceIds,
    receipt,
    semanticEvidenceExpectations,
});
if (dispositionFailures.length > 0) {
    console.error("Operation disposition validation failed:");
    for (const failure of dispositionFailures) console.error(`- ${failure}`);
    process.exit(1);
}

const parity = build({ disposition, inventory });
const expectedDisposition = jsonFor(disposition);
const expectedEvidence = jsonFor(evidenceDocument);
const expectedJson = jsonFor(parity);
const expectedMd = markdownFor(parity);

if (args.has("--write")) {
    fs.writeFileSync(evidenceMapPath, expectedEvidence);
    fs.writeFileSync(dispositionPath, expectedDisposition);
    fs.writeFileSync(jsonPath, expectedJson);
    fs.writeFileSync(mdPath, expectedMd);
    console.log("wrote docs/operation-evidence-map.json, docs/operation-dispositions.json, and docs/operation-parity.{json,md}");
    process.exit(0);
}

// W5/W5-fix: withoutGoMcpProvenance lives in ./lib/operation-parity-provenance.mjs
// so its drift-comparison behavior is directly unit-testable (see
// generate-operation-parity.test.mjs) without staging this generator's full
// input set. See that module for the catalogPresent/carriedForward/
// carriedFromVerifiedAt rationale.

if (args.has("--check")) {
    const currentEvidence = fs.existsSync(evidenceMapPath)
        ? fs.readFileSync(evidenceMapPath, "utf8")
        : "";
    const currentDisposition = fs.existsSync(dispositionPath)
        ? fs.readFileSync(dispositionPath, "utf8")
        : "";
    const currentJson = fs.existsSync(jsonPath) ? fs.readFileSync(jsonPath, "utf8") : "";
    const currentMd = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, "utf8") : "";
    const stale = [];
    if (currentEvidence !== expectedEvidence) stale.push("docs/operation-evidence-map.json");
    if (currentDisposition !== expectedDisposition) stale.push("docs/operation-dispositions.json");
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
