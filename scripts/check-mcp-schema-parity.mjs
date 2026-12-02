#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

import { buildModel } from "./sdk-codegen/model.mjs";
import { toCamel } from "./sdk-codegen/naming.mjs";
import { deref } from "./sdk-codegen/schema.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UNIVERSAL_MCP_PARAMS = new Set(["dry_run", "confirm_token"]);
const failures = [];

function fail(message) {
    failures.push(message);
}

async function readRoot(relativePath) {
    return readFile(path.join(root, relativePath), "utf8");
}

function runNode(args, cwd) {
    return spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
}

const schemasResult = runNode(
    ["--import", "tsx", "scripts/generate-mcp-tool-schemas.mjs", "--check"],
    path.join(root, "mcp"),
);
if (schemasResult.status !== 0) {
    fail(
        `spec/surface/mcp-tool-schemas.json is stale or the generator failed: ${schemasResult.stdout}${schemasResult.stderr}`,
    );
}

const manifestResult = runNode(
    ["--import", "tsx", "scripts/generate-tool-manifest.mjs", "--check"],
    path.join(root, "mcp"),
);
if (manifestResult.status !== 0) {
    fail(
        `spec/surface/mcp-tool-manifest.json is stale (tools/list surface changed?): ${manifestResult.stdout}${manifestResult.stderr}`,
    );
}

const licenses = JSON.parse(await readRoot("spec/surface/surface-divergence-licenses.json"));
if (!Array.isArray(licenses.entries)) {
    fail("spec/surface/surface-divergence-licenses.json entries must be an array");
} else {
    const widenedTypeEntries = licenses.entries.filter((entry) => entry.kind === "widened-type");
    if (widenedTypeEntries.length === 0) {
        fail("spec/surface/surface-divergence-licenses.json has no widened-type entry for the coercion family");
    }
    const argShapesSource = await readRoot("mcp/src/arg-shapes.ts").catch(() => null);
    const discoveredHelpers = new Set();
    if (argShapesSource == null) {
        fail("mcp/src/arg-shapes.ts does not exist");
    } else {
        const exportedFunctionNames = [...argShapesSource.matchAll(/export function (\w+)/g)].map((m) => m[1]);
        for (let i = 0; i < exportedFunctionNames.length; i += 1) {
            const name = exportedFunctionNames[i];
            const startIndex = argShapesSource.indexOf(`export function ${name}`);
            const nextName = exportedFunctionNames[i + 1];
            const endIndex = nextName
                ? argShapesSource.indexOf(`export function ${nextName}`, startIndex)
                : argShapesSource.length;
            if (argShapesSource.slice(startIndex, endIndex).includes("z.preprocess")) {
                discoveredHelpers.add(name);
            }
        }
    }

    for (const entry of widenedTypeEntries) {
        if (typeof entry.evidenceAnchor !== "string" || !entry.evidenceAnchor.includes(":")) {
            fail(`widened-type entry "${entry.operationOrFamily}" needs an evidenceAnchor of the form path:symbol[,symbol...]`);
            continue;
        }
        const [anchorPath, symbolList] = entry.evidenceAnchor.split(":");
        const anchorSource = await readRoot(anchorPath).catch(() => null);
        if (anchorSource == null) {
            fail(`widened-type entry "${entry.operationOrFamily}" evidenceAnchor names missing file ${anchorPath}`);
            continue;
        }
        const symbols = symbolList.split(",").map((symbol) => symbol.trim()).filter(Boolean);
        if (symbols.length === 0) {
            fail(`widened-type entry "${entry.operationOrFamily}" evidenceAnchor names no symbols`);
        }
        for (const symbol of symbols) {
            const exportPattern = new RegExp(`export function ${symbol}\\b`);
            if (!exportPattern.test(anchorSource)) {
                fail(
                    `widened-type entry "${entry.operationOrFamily}" claims ${symbol} is exported from ${anchorPath}, but it is not -- delete the entry or fix the anchor (rot)`,
                );
            }
        }
    }

    const licensedHelpers = new Set(
        widenedTypeEntries.flatMap((entry) => (entry.evidenceAnchor ?? "").split(":")[1]?.split(",").map((s) => s.trim()) ?? []),
    );

    const unlicensedHelpers = [...discoveredHelpers].filter((helper) => !licensedHelpers.has(helper));
    for (const helper of unlicensedHelpers) {
        fail(
            `mcp/src/arg-shapes.ts exports z.preprocess-based helper ${helper}, but no widened-type license covers it -- add a license entry or remove the coercion`,
        );
    }

    const toolsFiles = await collectToolsFiles(path.join(root, "mcp", "src", "tools"));
    const callSiteCounts = new Map();
    for (const file of toolsFiles) {
        const text = await readFile(file, "utf8");
        for (const helper of licensedHelpers) {
            const matches = text.match(new RegExp(`\\b${helper}\\(`, "g"));
            if (matches) callSiteCounts.set(helper, (callSiteCounts.get(helper) ?? 0) + matches.length);
        }
    }
    for (const helper of licensedHelpers) {
        if ((callSiteCounts.get(helper) ?? 0) === 0) {
            fail(
                `widened-type license claims ${helper} is used in mcp/src/tools/**, but no call site was found (rot -- helper usage deleted)`,
            );
        }
    }
}

if (Array.isArray(licenses.entries)) {
    const extraParamEntries = licenses.entries.filter((entry) => entry.kind === "extra-param");

    const entryByOperation = new Map();
    for (const entry of extraParamEntries) {
        if (!Array.isArray(entry.operationIds) || entry.operationIds.length === 0) {
            fail(`extra-param entry "${entry.operationOrFamily}" needs a non-empty operationIds array`);
            continue;
        }
        if (!Array.isArray(entry.extraParams) || entry.extraParams.length === 0) {
            fail(`extra-param entry "${entry.operationOrFamily}" needs a non-empty extraParams array`);
            continue;
        }
        entry.extraParamsSet = new Set(entry.extraParams);
        entry.observedByOperation = new Map(entry.operationIds.map((operationId) => [operationId, new Set()]));
        for (const operationId of entry.operationIds) {
            if (entryByOperation.has(operationId)) {
                fail(`operationId "${operationId}" is licensed by more than one extra-param entry`);
                continue;
            }
            entryByOperation.set(operationId, entry);
        }
    }

    const specText = await readRoot("spec/corrected/clockify.corrected.openapi.yaml").catch(() => null);
    const parityText = await readRoot("spec/surface/operation-parity.json").catch(() => null);
    const schemasText = await readRoot("spec/surface/mcp-tool-schemas.json").catch(() => null);

    if (specText == null || parityText == null || schemasText == null) {
        fail("W2b extra-param diff: missing spec, operation-parity, or mcp-tool-schemas input");
    } else {
        const doc = YAML.parse(specText);
        const model = buildModel(doc);
        const parityByOperation = new Map(
            JSON.parse(parityText).operations.map((operation) => [operation.operationId, operation]),
        );
        const toolByName = new Map(JSON.parse(schemasText).tools.map((tool) => [tool.name, tool]));

        for (const operation of model.operations) {
            const toolName = parityByOperation.get(operation.operationId)?.tsMcp;
            if (!toolName) continue;
            const tool = toolByName.get(toolName);
            if (!tool) continue;

            const sdkParams = new Set([
                ...operation.pathParams.map((parameter) => toCamel(parameter.name)),
                ...operation.queryParams.map((parameter) => toCamel(parameter.name)),
                ...bodyParamNames(operation.requestBody, model.doc),
            ]);
            const mcpParams = new Set(Object.keys(tool.inputSchema?.properties ?? {}));
            for (const universal of UNIVERSAL_MCP_PARAMS) mcpParams.delete(universal);

            const entry = entryByOperation.get(operation.operationId);
            for (const param of mcpParams) {
                if (sdkParams.has(param)) continue;
                if (entry?.extraParamsSet.has(param)) {
                    entry.observedByOperation.get(operation.operationId).add(param);
                    continue;
                }
                fail(
                    `${operation.operationId} -> ${toolName}: MCP param "${param}" is not in the SDK ` +
                        `path/query/body param set and has no extra-param license -- add one to ` +
                        `spec/surface/surface-divergence-licenses.json or remove the param`,
                );
            }
        }

        for (const entry of extraParamEntries) {
            if (!entry.observedByOperation) continue;
            const observedParamsAcrossEntry = new Set();
            for (const [operationId, observedParams] of entry.observedByOperation) {
                for (const param of observedParams) observedParamsAcrossEntry.add(param);
                if (observedParams.size === 0) {
                    fail(
                        `extra-param entry "${entry.operationOrFamily}" names operationId "${operationId}", ` +
                            `but it no longer measures as divergent on any licensed param (rot -- narrow the ` +
                            `license or delete the entry)`,
                    );
                }
            }
            for (const param of entry.extraParamsSet) {
                if (!observedParamsAcrossEntry.has(param)) {
                    fail(
                        `extra-param entry "${entry.operationOrFamily}" licenses param "${param}", but no ` +
                            `member operation still measures it as divergent (rot -- narrow the license or ` +
                            `delete the entry)`,
                    );
                }
            }
        }
    }
}

function bodyParamNames(requestBody, doc) {
    if (!requestBody) return [];
    const resolved = deref(requestBody.schema, { doc });
    if (!resolved || typeof resolved !== "object") return [];
    const branches = Array.isArray(resolved.allOf)
        ? resolved.allOf.map((branch) => deref(branch, { doc }))
        : [resolved];
    const names = new Set();
    for (const branch of branches) {
        for (const key of Object.keys(branch?.properties ?? {})) names.add(key);
    }
    return [...names];
}

async function collectToolsFiles(dir) {
    const { readdir } = await import("node:fs/promises");
    const results = [];
    const walk = async (current) => {
        const entries = await readdir(current, { withFileTypes: true });
        for (const entry of entries) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) await walk(full);
            else if (entry.isFile() && entry.name.endsWith(".ts")) results.push(full);
        }
    };
    await walk(dir);
    return results;
}

if (failures.length > 0) {
    console.error("MCP schema parity check failed:");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}

console.log(
    "MCP schema parity check passed (schema artifact fresh, widened-type coercion family source-anchored, " +
        "extra-param diff licensed both directions).",
);
