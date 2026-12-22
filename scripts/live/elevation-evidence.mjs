#!/usr/bin/env node
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { sha256Hex, writeFileAtomic } from "../lib/script-files.mjs";
import { assignmentHash, registrationPool, verifyPools } from "../model/pools.mjs";
import { matchesPath, placeholder, workspace } from "../model/recorded-path.mjs";
import { ROLES } from "./role-access-probe.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const evidenceDir = path.join(root, "spec/evidence");
const directory = "cassettes/elevation";
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const temporaryRoles = ["admin", "team_manager+project_manager"];
const label = (value) => typeof value === "string" && /^[\w.+:/-]+$/.test(value);
const fields = (object, keys) => record(object) && Object.keys(object).every((key) => keys.includes(key));

function parse(bytes) {
    try {
        return JSON.parse(bytes);
    } catch {
        throw new Error("invalid evidence JSON");
    }
}

const catalog = parse(readFileSync(path.join(root, "spec/surface/openapi-operations.json")));
const operations = new Map(catalog.operations.map((op) => [op.operationId, op]));
const policy = parse(readFileSync(path.join(root, "scripts/contracts/secret-hygiene.json")));
const secretPatterns = policy.patterns.map(({ regex }) => new RegExp(regex));
/** An ID that was not replaced, an address, a link, and what looks like a credential. */
const privatePatterns = [
    /\b[0-9a-f]{24}\b/i,
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
    /https?:\/\//i,
    /\b(?:basic|bearer)\s+[A-Za-z0-9._~+/-]+=*/i,
    /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /\b(?:api[_-]?key|authorization|cookie|password|secret|token)\s*[:=]\s*\S+/i,
];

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
    const normalized = text.replace(/(?<![a-f0-9])0{20}\d{4}(?![a-f0-9])/gi, "placeholder");
    if (secretPatterns.some((pattern) => pattern.test(text)) || privatePatterns.some((pattern) => pattern.test(normalized))
        || /(?<![a-f0-9])[a-f0-9]{24}(?![a-f0-9])/i.test(normalized)) {
        throw new Error("unredacted data in cassette");
    }
}

function validQuery(row) {
    const query = row.request.query;
    if (!record(query)) return false;
    if (Array.isArray(query.type) && ["getCreatedEntityInfo", "getUpdatedEntityInfo", "getDeletedEntityInfo"].includes(row.operationId)) {
        return query.type.length === 2 && isDeepStrictEqual([...query.type].sort(), ["PROJECTS", "TAGS"]) &&
            ["1", "2"].includes(query.limit) && Object.keys(query).length === 4 &&
            [query.start, query.end].every((instant) => typeof instant === "string" &&
                /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(instant) && Number.isFinite(Date.parse(instant))) &&
            Date.parse(query.end) > Date.parse(query.start) && Date.parse(query.end) - Date.parse(query.start) <= 60_000;
    }
    if (row.operationId !== "deleteMany") {
        // The recording shows a repeated parameter as a list. Only a parameter that the operation declares as a list repeats.
        const lists = operations.get(row.operationId).parameters.filter((item) => item.in === "query" && item.schemaType === "array");
        return Object.entries(query).every(([name, item]) => typeof item === "string" || (Array.isArray(item) && item.length > 1 &&
            item.every((value) => typeof value === "string") && lists.some((list) => list.name === name)));
    }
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

function developerFingerprint() {
    const pin = parse(readFileSync(path.join(evidenceDir, "developer-workspace-fingerprint.json")));
    if (pin.schemaVersion !== 1 || pin.algorithm !== "sha256" || !/^[0-9a-f]{64}$/.test(pin.workspaceIdSha256)) {
        throw new Error("inconsistent developer fingerprint");
    }
    return pin.workspaceIdSha256;
}

export function validateElevationCassette(run) {
    // Developer-workspace sessions (scripts/live/developer-sessions.mjs) name their environment and carry its own pin.
    const developer = run?.environment === "developer";
    const keys = ["schemaVersion", "workspaceIdSha256", "feature", "recordedAt", "settings", "rows", ...(developer ? ["environment"] : [])];
    if (!fields(run, keys) || run.schemaVersion !== 1
        || run.workspaceIdSha256 !== (developer ? developerFingerprint() : pinnedFingerprint())) {
        throw new Error("invalid cassette or workspace fingerprint");
    }
    if (typeof run.feature !== "string" || !/^[a-z0-9-]+$/.test(run.feature)
        || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(run.recordedAt)
        || !Number.isFinite(Date.parse(run.recordedAt)) || Date.parse(run.recordedAt) > Date.now() + 300_000
        || !record(run.settings) || !Array.isArray(run.rows) || run.rows.length === 0) {
        throw new Error("invalid cassette metadata or empty capture");
    }
    const start = run.rows[0];
    const confirmedStart = start?.role === "owner" && start.operationId === "getWorkspaceInfo" && start.status === 200;
    // The developer workspace has an admin account with its own key. In the pinned workspace an admin is a role the
    // owner grants for the run, so it counts only after the owner's workspace read.
    const keyed = developer ? ROLES : ROLES.filter((role) => role !== "admin");
    const accepted = confirmedStart ? [...keyed, ...temporaryRoles] : keyed;
    for (const [index, row] of run.rows.entries()) {
        if (/^testkit-(?:timing|totals)(?:-incomplete)?$/.test(run.feature) && row.status !== null) {
            const value = row.observed;
            if (!fields(value, ["sentMs", "receivedMs"]) || !Number.isSafeInteger(value.sentMs) ||
                !Number.isSafeInteger(value.receivedMs) || value.sentMs < 0 || value.receivedMs < value.sentMs ||
                (index && value.sentMs < run.rows[index - 1].observed?.receivedMs)) {
                throw new Error("invalid measurement time");
            }
        }
        const operation = operations.get(row?.operationId);
        if (!operation || row.method !== operation.method || row.path !== operation.path
            || !matchesPath(row.path, row.request?.path, row.operationId)) {
            throw new Error(`row ${index}: request does not match a workspace operation`);
        }
        if (!fields(row, ["operationId", "role", "plan", "settings", "method", "path", "status", "request",
            "response", "case", "region", "tokenType", "code", "entity", "observed", "lastPage"])
            || (row.lastPage !== undefined && typeof row.lastPage !== "boolean")
            || !accepted.includes(row.role) || !label(row.plan) || !label(row.case)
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

/** The hash of the approval of 2 December 2026, which names the manifest and the receipt that it approved by their hashes. */
function historicalApproval(read) {
    const bytes = read("live-evidence-approval.json"), approval = parse(bytes);
    if (approval.manifestSha256 !== sha256Hex(read("live-evidence-manifest.json"))
        || approval.campaignReceiptSha256 !== sha256Hex(read("live-evidence-campaign-receipt.json"))) {
        throw new Error("historical approval does not match the original campaign");
    }
    return sha256Hex(bytes);
}

export function checkElevationEvidence({ dir = evidenceDir, register = false, pool } = {}) {
    const read = (file) => readFileSync(path.join(dir, file));
    const ledger = parse(read("live-probe-ledger.json"));
    const approval = historicalApproval(read);
    const existing = ledger.elevation?.runs ?? [];
    if (register) registrationPool(pool);
    if (ledger.elevation) verifyPools(ledger.elevation);
    const assignments = new Map(existing.map(entry => [entry.cassette,entry.pool]));
    const runs = [];
    const entries = readdirSync(path.join(dir, directory), { withFileTypes: true });
    for (const file of entries.filter((entry) => !entry.name.startsWith(".")).sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)) {
        if (!file.isFile() || !/^[a-z0-9][a-z0-9._-]*\.json$/.test(file.name)) {
            throw new Error("unexpected file in elevation cassettes");
        }
        const bytes = read(`${directory}/${file.name}`);
        const run = parse(bytes);
        validateElevationCassette(run);
        const cassette = `spec/evidence/${directory}/${file.name}`;
        if (!assignments.has(cassette) && !register) throw new Error("unregistered capture: use --register <pool>");
        runs.push({
            cassette,
            sha256: sha256Hex(bytes),
            workspaceIdSha256: run.workspaceIdSha256,
            feature: run.feature,
            recordedAt: run.recordedAt,
            calls: run.rows.length,
            pool: assignments.get(cassette) ?? pool,
        });
    }
    if (!runs.length) throw new Error("no elevation runs to verify");
    const elevation = {
        scope: "Owner-authorized sandbox runs. Each cassette contains one row per call with its role, plan and settings. The historical approval covers only its original manifest and receipt.",
        historicalApprovalSha256: approval,
        runs,
        assignmentsSha256: assignmentHash(runs),
    };
    if (ledger.elevation !== undefined) {
        const names = new Set(existing.map((run) => run.cassette));
        const preserved = { ...elevation, runs: runs.filter((run) => names.has(run.cassette)) };
        preserved.assignmentsSha256 = assignmentHash(preserved.runs);
        if (!isDeepStrictEqual(ledger.elevation, preserved)) throw new Error("registered elevation proof changed or missing");
    }
    if (!isDeepStrictEqual(ledger.elevation, elevation)) {
        if (!register) throw new Error("unregistered capture: run node scripts/live/elevation-evidence.mjs --register <pool>");
        writeFileAtomic(path.join(dir, "live-probe-ledger.json"), JSON.stringify({ ...ledger, elevation }, null, 2) + "\n");
    }
    return { runs: runs.length, calls: runs.reduce((total, run) => total + run.calls, 0) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== "--register")) {
        throw new Error("usage: node scripts/live/elevation-evidence.mjs [--register <pool>]");
    }
    const { runs, calls } = checkElevationEvidence({ register: args.length === 2, pool: args[1] });
    console.log(`Elevation evidence verified (${runs} runs, ${calls} calls).`);
}
