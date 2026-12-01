#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];

function fail(message) {
    failures.push(message);
}

function readRelative(relativePath, label = relativePath) {
    const abs = path.join(root, relativePath);
    if (!fs.existsSync(abs)) {
        fail(`${label}: missing`);
        return "";
    }
    return fs.readFileSync(abs, "utf8");
}

function readJson(relativePath, label = relativePath) {
    const text = readRelative(relativePath, label);
    if (text === "") return null;
    try {
        return JSON.parse(text);
    } catch (error) {
        fail(`${label}: invalid JSON (${error.message})`);
        return null;
    }
}

function assertNonEmptyString(label, value) {
    if (typeof value !== "string" || value.trim() === "") fail(`${label}: must be a non-empty string`);
}

function assertStringArray(label, value, { min = 1 } = {}) {
    if (!Array.isArray(value) || value.length < min) {
        fail(`${label}: must be an array with at least ${min} item(s)`);
        return [];
    }
    return value;
}

const contract = readJson("docs/official-openapi-drift-contract.json", "contract") ?? {};

if (contract.schemaVersion !== 1) fail("schemaVersion: must be 1");
assertNonEmptyString("purpose", contract.purpose);
assertNonEmptyString("generatedBanner", contract.generatedBanner);
assertNonEmptyString("reportLibrary", contract.reportLibrary);
assertNonEmptyString("driver", contract.driver);

const generatedSurfaces = assertStringArray("generatedTruthSurfaces", contract.generatedTruthSurfaces, { min: 1 });

if (failures.length > 0) {
    console.error("Official OpenAPI drift contract shape failed:");
    for (const f of failures) console.error(`- ${f}`);
    process.exit(1);
}

for (const surface of generatedSurfaces) {
    const text = readRelative(surface);
    if (text && !text.includes(contract.generatedBanner)) {
        fail(`${surface}: missing generator banner ${JSON.stringify(contract.generatedBanner)}`);
    }
}

readRelative(contract.reportLibrary);
readRelative(contract.driver);

const DEAD_ROUTE_METHODS = {
    "scheduling.update": "PUT /scheduling/assignments/{id} dead — use scheduling.updateRecurring",
    "scheduling.delete": "DELETE /scheduling/assignments/{id} dead — use scheduling.deleteRecurring",
    "timeOff.get": "GET /time-off/requests/{id} flat route dead",
    "timeOff.delete": "DELETE /time-off/requests/{id} flat dead — use timeOff.withdraw (policy-scoped)",
    "timeOff.updateStatus": "PATCH /time-off/requests/{id}/status flat dead — use changeTimeOffRequestStatus",
    "userGroups.listMembers": "GET /user-groups/{id}/users is 405 — use users.filterWorkspaceUsers",
    "projects.archive": "PUT /projects/{id}/archive dead — archive via projects.update body-envelope",
    "projects.updateHourlyRate": "PUT /projects/{id}/hourly-rate project-default route absent",
    "projects.updateCostRate": "PUT /projects/{id}/cost-rate project-default route absent",
    "clients.archive": "PUT /clients/{id}/archive dead — archive via clients.update body-envelope",
};
function consumerTsFiles(relDir) {
    const abs = path.join(root, relDir);
    if (!fs.existsSync(abs)) return [];
    const out = [];
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
        const rel = `${relDir}/${entry.name}`;
        if (entry.isDirectory()) out.push(...consumerTsFiles(rel));
        else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(rel);
    }
    return out;
}
const consumerFiles = ["mcp/src", "cli/src"].flatMap(consumerTsFiles);
for (const file of consumerFiles) {
    const lines = readRelative(file).split("\n");
    for (const [dead, why] of Object.entries(DEAD_ROUTE_METHODS)) {
        const [resource, method] = dead.split(".");
        const re = new RegExp(`\\bclient\\.${resource}\\.${method}\\s*\\(`);
        lines.forEach((line, i) => {
            if (re.test(line)) fail(`${file}:${i + 1}: consumer calls dead-route SDK method ${dead} (${why})`);
        });
    }
}

if (failures.length > 0) {
    console.error("Official OpenAPI drift contract failed:");
    for (const f of failures) console.error(`- ${f}`);
    process.exit(1);
}

console.log("official-openapi-drift contract passed");
