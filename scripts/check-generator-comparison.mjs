#!/usr/bin/env node
// The generated client has the operations of the inventory, the READMEs call methods that exist, and model
// problems that were fixed in the corrected spec stay fixed.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const resources = "wrapper/src/api/resources";
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const exists = (file) => fs.existsSync(path.join(root, file));
const failures = [];
const fail = (message) => failures.push(message);

if (!exists(resources)) {
    console.error(`generator comparison: no generated client at ${resources}; run \`make sdk-codegen\``);
    process.exit(1);
}

const methods = new Map();
for (const group of fs.readdirSync(path.join(root, resources))) {
    const file = `${resources}/${group}/client/Client.ts`;
    if (!exists(file)) continue;
    const names = [...read(file).matchAll(/public\s+(?:async\s+)?([A-Za-z_]\w*)\s*\(/g)].map(([, name]) => name);
    methods.set(group, new Set(names));
}

const { operationCount, operations } = JSON.parse(read("docs/openapi-operations.json"));
for (const { operationId, sdkGroup, sdkMethod } of operations) {
    if (sdkGroup && sdkMethod && !methods.get(sdkGroup)?.has(sdkMethod)) {
        fail(`${operationId}: the generated client has no ${sdkGroup}.${sdkMethod}`);
    }
}
const methodCount = [...methods.values()].reduce((total, names) => total + names.size, 0);
if (methodCount !== operationCount) {
    fail(`the inventory has ${operationCount} operations, the generated client has ${methodCount} methods`);
}

// These belong to the client itself, not to a resource group.
const CLIENT_MEMBERS = new Set(["fetch", "health", "workspace", "bind"]);
for (const file of ["README.md", "wrapper/README.md", "mcp/README.md", "mcp/src/tools/agent-docs.ts"]) {
    for (const [, group, member] of read(file).matchAll(/(?:clockify|client)\.([A-Za-z_]\w*)\.([A-Za-z_]\w*)/g)) {
        if (CLIENT_MEMBERS.has(group) || CLIENT_MEMBERS.has(member)) continue;
        if (!methods.get(group)?.has(member)) fail(`${file}: the generated client has no ${group}.${member}`);
    }
}

if (read("spec/corrected/clockify.corrected.openapi.yaml").includes("Type_42")) {
    fail("the corrected spec has the anonymous schema name Type_42 again");
}
const tagCreate = read(`${resources}/tags/client/requests/TagCreate.ts`);
if (!tagCreate.includes("export interface TagCreate") || !tagCreate.includes("name")) fail("TagCreate has no name");
if (/page(?:Size)?\?:/.test(tagCreate)) fail("TagCreate has the list operation's page fields again");
if (!read(`${resources}/timeOff/client/requests/SubmitTimeOffRequest.ts`).includes("export interface SubmitTimeOffRequest")) {
    fail("SubmitTimeOffRequest is missing");
}

const ledger = read("spec/evidence/discrepancies.md");
for (const id of [
    "time-off.request.status.schema-collision",
    "time-off.request.missing-top-level-fields",
    "gen-clockify-openapi.merge_parameters.destructive-concat",
    "routes.literal-vs-parameterized.collisions",
]) {
    if (!ledger.includes(id)) fail(`spec/evidence/discrepancies.md: ${id} is missing`);
}

if (failures.length > 0) {
    console.error("generator comparison failed");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}
console.log(`generator comparison passed (${operationCount} operations)`);
