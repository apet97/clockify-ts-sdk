#!/usr/bin/env node
// Register new workspace-only captures with --register. With no arguments this is an offline check.
// The historic approval is bound to its own manifest and receipt. Never rewrite it for a partial run.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { scanForSecretLikeData, sha256Hex, validateApprovalReceipt, writeFileAtomic } from "./live-evidence-attestation.mjs";
import { ROLES } from "./role-access-probe.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const evidenceDir = path.join(root, "spec/evidence");
const directory = "cassettes/elevation";
const workspace = "000000000000000000000001";
const placeholder = /^0{20}\d{4}$/;
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const label = (value) => typeof value === "string" && /^[\w.+:/-]+$/.test(value);
const fields = (object, keys) => record(object) && Object.keys(object).every((key) => keys.includes(key));

function parse(bytes) {
    try {
        return JSON.parse(bytes);
    } catch {
        // SyntaxError messages can contain excerpts from the rejected file.
        throw new Error("invalid evidence JSON");
    }
}

const catalog = parse(readFileSync(path.join(root, "spec/surface/openapi-operations.json")));
const operations = new Map(catalog.operations.map((op) => [op.operationId, op]));
const policy = parse(readFileSync(path.join(root, "scripts/contracts/secret-hygiene.json")));
const secretPatterns = policy.patterns.map(({ regex }) => new RegExp(regex));

function checkFields(value) {
    if (value === null || typeof value !== "object") return;
    for (const [name, child] of Object.entries(value)) {
        const key = name.replace(/[^a-z0-9]/gi, "").toLowerCase();
        if (key === "tokentype" && child === "apiKey") continue;
        if (/header|apikey|token|authorization|signature|cookie|secret|password|privatekey|email/.test(key)) {
            throw new Error("sensitive field in cassette");
        }
        if (key === "workspaceid" && child !== workspace) throw new Error("unexpected workspace reference");
        checkFields(child);
    }
}

function checkHygiene(value) {
    checkFields(value);
    const text = JSON.stringify(value);
    // Preserve the original cassettes' synthetic ID convention while applying the attestation scanner.
    const normalized = text.replace(/(?<![a-f0-9])0{20}\d{4}(?![a-f0-9])/gi, "placeholder");
    if (secretPatterns.some((pattern) => pattern.test(text)) || scanForSecretLikeData(normalized).length
        || /(?<![a-f0-9])[a-f0-9]{24}(?![a-f0-9])/i.test(normalized)) {
        throw new Error("unredacted data in cassette");
    }
}

function matchesPath(template, actual) {
    if (typeof actual !== "string" || !template.startsWith("/workspaces/{workspaceId}")) return false;
    const segments = template.split("/");
    const parts = actual.split("/");
    return segments.length === parts.length && segments.every((segment, index) => {
        if (segment === "{workspaceId}") return parts[index] === workspace;
        if (segment.endsWith("Id}")) return placeholder.test(parts[index]);
        if (segment.startsWith("{")) return /^[a-zA-Z0-9_-]+$/.test(parts[index]);
        return segment === parts[index];
    });
}

function validQuery(row) {
    const query = row.request.query;
    if (!record(query)) return false;
    if (Array.isArray(query.type) && ["getCreatedEntityInfo", "getUpdatedEntityInfo", "getDeletedEntityInfo"].includes(row.operationId)) {
        // Only the measured repeated type filter, in its original wire order.
        return query.type.length === 2 && isDeepStrictEqual([...query.type].sort(), ["PROJECTS", "TAGS"]) &&
            ["1", "2"].includes(query.limit) && Object.keys(query).length === 4 &&
            [query.start, query.end].every((instant) => typeof instant === "string" &&
                /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(instant) && Number.isFinite(Date.parse(instant))) &&
            Date.parse(query.end) > Date.parse(query.start) && Date.parse(query.end) - Date.parse(query.start) <= 60_000;
    }
    if (row.operationId !== "deleteMany") return Object.values(query).every((item) => typeof item === "string");
    // Clockify encodes a bulk delete with repeated time-entry-ids keys. This
    // lane permits exactly one distinct pair of synthetic identifiers.
    const ids = query["time-entry-ids"];
    return Object.keys(query).length === 1 && Array.isArray(ids) && ids.length === 2 && ids[0] !== ids[1] &&
        ids.every((value) => typeof value === "string" && placeholder.test(value) && value !== workspace);
}

function pinnedFingerprint() {
    const pins = ["live-sandbox", "role-test-workspace"].map((name) =>
        parse(readFileSync(path.join(evidenceDir, name + "-fingerprint.json"))));
    const digest = pins[0].workspaceIdSha256;
    if (!/^[0-9a-f]{64}$/.test(digest) || pins.some((pin) =>
        pin.schemaVersion !== 1 || pin.algorithm !== "sha256" || pin.workspaceIdSha256 !== digest)) {
        throw new Error("inconsistent sandbox fingerprints");
    }
    return digest;
}

export function validateElevationCassette(run) {
    if (!fields(run, ["schemaVersion", "workspaceIdSha256", "feature", "recordedAt", "settings", "rows"])
        || run.schemaVersion !== 1 || run.workspaceIdSha256 !== pinnedFingerprint()) {
        throw new Error("invalid cassette or workspace fingerprint");
    }
    if (typeof run.feature !== "string" || !/^[a-z0-9-]+$/.test(run.feature)
        || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(run.recordedAt)
        || !Number.isFinite(Date.parse(run.recordedAt)) || Date.parse(run.recordedAt) > Date.now() + 300_000
        || !record(run.settings) || !Array.isArray(run.rows) || run.rows.length === 0) {
        throw new Error("invalid cassette metadata or empty capture");
    }
    for (const [index, row] of run.rows.entries()) {
        if (["testkit-timing", "testkit-timing-incomplete"].includes(run.feature) && row.status !== null) {
            const value = row.observed;
            if (!fields(value, ["sentMs", "receivedMs"]) || !Number.isSafeInteger(value.sentMs) ||
                !Number.isSafeInteger(value.receivedMs) || value.sentMs < 0 || value.receivedMs < value.sentMs ||
                (index && value.sentMs < run.rows[index - 1].observed?.receivedMs)) {
                throw new Error("invalid measurement time");
            }
        }
        const operation = operations.get(row?.operationId);
        if (!operation || row.method !== operation.method || row.path !== operation.path
            || !matchesPath(row.path, row.request?.path)) {
            throw new Error(`row ${index}: request does not match a workspace operation`);
        }
        if (!fields(row, ["operationId", "role", "plan", "settings", "method", "path", "status", "request",
            "response", "case", "region", "tokenType", "code", "entity", "observed", "lastPage"])
            || (row.lastPage !== undefined && typeof row.lastPage !== "boolean")
            || !ROLES.includes(row.role) || !label(row.plan) || !label(row.case)
            || !label(row.settings) || !Object.hasOwn(run.settings, row.settings) || !record(run.settings[row.settings])
            || row.region !== "global" || row.tokenType !== "apiKey") {
            throw new Error(`row ${index}: missing or invalid observation context`);
        }
        if (!fields(row.request, ["path", "query", "body"]) || !validQuery(row)
            || !Object.hasOwn(row, "response") || (row.code != null && !Number.isSafeInteger(row.code))
            || (row.status === null ? row.response !== null
                : !Number.isInteger(row.status) || row.status < 100 || row.status > 599)) {
            throw new Error(`row ${index}: invalid request or response`);
        }
    }
    checkHygiene(run);
}

function historicalApproval(read) {
    const receipt = read("live-evidence-campaign-receipt.json");
    const approval = read("live-evidence-approval.json");
    const errors = validateApprovalReceipt(parse(approval), {
        manifestSha256: sha256Hex(read("live-evidence-manifest.json")),
        campaignReceiptSha256: sha256Hex(receipt),
        campaignCompletedAt: parse(receipt).completedAt,
    });
    if (errors.length) throw new Error("historical approval does not match the original campaign");
    return sha256Hex(approval);
}

export function checkElevationEvidence({ dir = evidenceDir, register = false } = {}) {
    const read = (file) => readFileSync(path.join(dir, file));
    const ledger = parse(read("live-probe-ledger.json"));
    const approval = historicalApproval(read);
    const existing = ledger.elevation?.runs ?? [];
    const runs = [];
    const entries = readdirSync(path.join(dir, directory), { withFileTypes: true });
    for (const file of entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)) {
        if (!file.isFile() || !/^[a-z0-9][a-z0-9._-]*\.json$/.test(file.name)) {
            throw new Error("unexpected file in elevation cassettes");
        }
        const bytes = read(`${directory}/${file.name}`);
        const run = parse(bytes);
        validateElevationCassette(run);
        runs.push({
            cassette: `spec/evidence/${directory}/${file.name}`,
            sha256: sha256Hex(bytes),
            workspaceIdSha256: run.workspaceIdSha256,
            feature: run.feature,
            recordedAt: run.recordedAt,
            calls: run.rows.length,
        });
    }
    if (!runs.length) throw new Error("no elevation runs to verify");
    const elevation = {
        scope: "Owner-authorized sandbox runs. Each cassette contains one row per call with its role, plan and settings. The historical approval covers only its original manifest and receipt.",
        historicalApprovalSha256: approval,
        runs,
    };
    // --register only adds new captures. Existing proof can never be re-stamped by this command.
    if (ledger.elevation !== undefined) {
        const names = new Set(existing.map((run) => run.cassette));
        const preserved = { ...elevation, runs: runs.filter((run) => names.has(run.cassette)) };
        if (!isDeepStrictEqual(ledger.elevation, preserved)) throw new Error("registered elevation proof changed or missing");
    }
    if (!isDeepStrictEqual(ledger.elevation, elevation)) {
        if (!register) throw new Error("unregistered capture: run node scripts/live/elevation-evidence.mjs --register");
        writeFileAtomic(path.join(dir, "live-probe-ledger.json"), JSON.stringify({ ...ledger, elevation }, null, 2) + "\n");
    }
    return { runs: runs.length, calls: runs.reduce((total, run) => total + run.calls, 0) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length && args[0] !== "--register")) {
        throw new Error("usage: node scripts/live/elevation-evidence.mjs [--register]");
    }
    const { runs, calls } = checkElevationEvidence({ register: args.length === 1 });
    console.log(`Elevation evidence verified (${runs} runs, ${calls} calls).`);
}
