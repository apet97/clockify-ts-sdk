#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import YAML from "yaml";

import { diffOperation, responseSchemaFor } from "../lib/live-differential.mjs";
import { validateLiveEnvironment } from "./orchestrator.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONTRACT_PATH = "spec/evidence/live-differential-contract.json";
const contract = JSON.parse(fs.readFileSync(path.join(root, CONTRACT_PATH), "utf8"));

const apiKey = process.env.CLOCKIFY_API_KEY ?? "";
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID ?? "";
// Exit codes: 0 no drift, 1 drift, 2 inconclusive. Missing credentials prove nothing.
if (!apiKey || !workspaceId) {
    console.log("live-differential: INCONCLUSIVE (blank credentials). Nothing was compared.");
    process.exit(2);
}

validateLiveEnvironment(process.env);

const BASE = (process.env.CLOCKIFY_BASE_URL ?? "https://api.clockify.me/api/v1").replace(/\/$/, "");
const spec = YAML.parse(
    fs.readFileSync(path.join(root, contract.sources.correctedOpenApi), "utf8"),
);
const manifest = JSON.parse(
    fs.readFileSync(path.join(root, contract.sources.liveEvidenceManifest), "utf8"),
);

const operationsById = new Map();
for (const [pathKey, item] of Object.entries(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(item ?? {})) {
        if (operation?.operationId)
            operationsById.set(operation.operationId, { method, pathKey, operation });
    }
}

async function request(url) {
    const res = await fetch(url, { headers: { "X-Api-Key": apiKey, Accept: "application/json" } });
    const text = await res.text();
    let body = null;
    try {
        body = text ? JSON.parse(text) : null;
    } catch {
        body = null;
    }
    return { status: res.status, body };
}

const ids = { workspaceId };
const me = await request(`${BASE}/user`);
if (me.status === 200 && me.body?.id) ids.userId = me.body.id;
const projects = await request(`${BASE}/workspaces/${workspaceId}/projects?page-size=1`);
if (projects.status === 200 && Array.isArray(projects.body) && projects.body[0]?.id) {
    ids.projectId = projects.body[0].id;
}

const rows = manifest.operations.filter(
    (row) => row.status === "live-success" && row.proofKind === "read-only",
);

const findings = [];
const checked = [];
const skipped = [];
const inconclusive = [];
const knownDriftById = new Map(
    (contract.knownDrift ?? []).map((entry) => [entry.operationId, entry]),
);
const observedKnownDrift = new Set();

for (const row of rows) {
    const entry = operationsById.get(row.operationId);
    if (!entry) {
        skipped.push({ operationId: row.operationId, reason: "not-in-corrected-spec" });
        continue;
    }
    if (entry.method !== "get") {
        skipped.push({ operationId: row.operationId, reason: "not-a-get" });
        continue;
    }
    const schema = responseSchemaFor(entry.operation);
    if (!schema) {
        skipped.push({ operationId: row.operationId, reason: "no-json-2xx-schema" });
        continue;
    }

    const placeholders = [...entry.pathKey.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
    const unresolved = placeholders.filter((name) => !ids[name]);
    if (unresolved.length > 0) {
        skipped.push({
            operationId: row.operationId,
            reason: `unresolved-id:${unresolved.join(",")}`,
        });
        continue;
    }
    const url = BASE + entry.pathKey.replace(/\{(\w+)\}/g, (_, name) => ids[name]);

    const { status, body } = await request(url);
    if (status < 200 || status >= 300 || body == null) {
        inconclusive.push({ operationId: row.operationId, reason: `non-2xx-or-empty:${status}` });
        continue;
    }
    if (Array.isArray(body) && body.length === 0) {
        inconclusive.push({ operationId: row.operationId, reason: "empty-collection" });
        continue;
    }

    const diff = diffOperation({ spec, schema, body });
    checked.push({
        operationId: row.operationId,
        operationKey: `${entry.method.toUpperCase()} ${entry.pathKey}`,
        schemaPathCount: diff.schemaPathCount,
        wirePathCount: diff.wirePathCount,
        schemaOnlyCount: diff.schemaOnly.length,
    });
    if (diff.missingFromSchema.length > 0) {
        const known = knownDriftById.get(row.operationId);
        const knownFields = new Set(known?.missingFromSchema ?? []);
        const fresh = diff.missingFromSchema.filter((field) => !knownFields.has(field));
        observedKnownDrift.add(row.operationId);
        if (fresh.length > 0) {
            findings.push({
                operationId: row.operationId,
                operationKey: `${entry.method.toUpperCase()} ${entry.pathKey}`,
                missingFromSchema: fresh,
                previouslyRecorded: known ? diff.missingFromSchema.length - fresh.length : 0,
            });
        }
    }
    await new Promise((resolve) => setTimeout(resolve, contract.requestDelayMs ?? 120));
}

const receipt = {
    schemaVersion: 1,
    gate: "live-differential",
    valuesCaptured: false,
    workspaceScoped: true,
    checkedCount: checked.length,
    skippedCount: skipped.length,
    inconclusiveCount: inconclusive.length,
    findingCount: findings.length,
    checked: checked.sort((a, b) => a.operationId.localeCompare(b.operationId)),
    skipped: skipped.sort((a, b) => a.operationId.localeCompare(b.operationId)),
    inconclusive: inconclusive.sort((a, b) => a.operationId.localeCompare(b.operationId)),
    findings: findings.sort((a, b) => a.operationId.localeCompare(b.operationId)),
};
const receiptPath = path.join(root, contract.receiptPath);
fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
fs.writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);

console.log(
    `live-differential: checked ${checked.length}, skipped ${skipped.length}, ` +
        `inconclusive ${inconclusive.length}, findings ${findings.length}`,
);
console.log(`receipt: ${contract.receiptPath} (field names only, no values)`);

if (checked.length < (contract.minimumCheckedOperations ?? 1)) {
    console.error(
        `live-differential: only ${checked.length} operations were comparable, ` +
            `below the contract minimum ${contract.minimumCheckedOperations}. ` +
            "A collapsing probe surface would make this gate silently vacuous.",
    );
    process.exit(1);
}

const staleDrift = [...knownDriftById.keys()].filter(
    (operationId) =>
        checked.some((entry) => entry.operationId === operationId) &&
        !observedKnownDrift.has(operationId),
);
if (staleDrift.length > 0) {
    console.error(
        "\nlive-differential FAILED: recorded drift no longer reproduces (fixed upstream?).",
    );
    for (const operationId of staleDrift) {
        console.error(`- ${operationId}: remove its knownDrift entry from ${CONTRACT_PATH}`);
    }
    process.exit(1);
}

if (findings.length > 0) {
    console.error("\nlive-differential FAILED: the wire carries fields the generated types drop.");
    for (const finding of findings) {
        console.error(`- ${finding.operationKey} (${finding.operationId})`);
        for (const field of finding.missingFromSchema) console.error(`    + ${field}`);
    }
    console.error("\nFix the schema in spec/corrected, then run make sdk-codegen.");
    process.exit(1);
}

if (inconclusive.length > 0) {
    console.error("\nlive-differential INCONCLUSIVE: these operations returned no comparable reply.");
    for (const entry of inconclusive) console.error(`- ${entry.operationId}: ${entry.reason}`);
    process.exit(2);
}

console.log(
    `live-differential passed: no new drift (${observedKnownDrift.size} recorded drift ` +
        `operation(s) still open, tracked in ${CONTRACT_PATH}).`,
);
