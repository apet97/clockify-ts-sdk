#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = {
    wrapper: { consumer: "sdk", installs: ["wrapper"], use: async (project) => { useSdk(project); useSdkTypes(project); await useBehavior(project); } },
    cli: { consumer: "cli", installs: ["wrapper", "cli"], use: useCli },
    mcp: { consumer: "mcp", installs: ["wrapper", "mcp"], use: useMcp },
};
const tarballs = new Map();
const tempRoots = [];

let selectedPackageId = null;
for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--package=")) {
        selectedPackageId = arg.slice("--package=".length);
        continue;
    }
    console.error(`pack-consumer-smoke: unknown argument ${arg} (allowed: --package=wrapper|cli|mcp)`);
    process.exit(2);
}
if (selectedPackageId !== null && !Object.hasOwn(PACKAGES, selectedPackageId)) {
    console.error(`pack-consumer-smoke: unknown package id ${selectedPackageId} (allowed: wrapper, cli, mcp)`);
    process.exit(2);
}

function run(command, args, options = {}) {
    const result = spawnSync(command, args, {
        cwd: options.cwd ?? root,
        stdio: options.capture ? "pipe" : "inherit",
        encoding: "utf8",
    });
    if (result.status !== 0) {
        if (options.capture && result.stderr) process.stderr.write(result.stderr);
        throw new Error(`${command} ${args.join(" ")} failed`);
    }
    return result.stdout ?? "";
}

function pack(packageId) {
    const cwd = path.join(root, packageId);
    const [{ name, filename }] = JSON.parse(run("npm", ["pack", "--silent", "--json"], { cwd, capture: true }));
    const file = path.resolve(cwd, filename);
    tarballs.set(packageId, file);
    const integrity = `sha512-${createHash("sha512").update(fs.readFileSync(file)).digest("base64")}`;
    console.log(`exact-artifact ${packageId} (${name}): ${filename} ${integrity}`);
}

function installConsumer({ consumer, installs }) {
    const project = fs.mkdtempSync(path.join(os.tmpdir(), `clockify-${consumer}-consumer-`));
    tempRoots.push(project);
    run("npm", ["init", "-y"], { cwd: project, capture: true });
    run("npm", ["install", "--silent", ...installs.map((id) => tarballs.get(id))], { cwd: project });
    return project;
}

function writeAndRun(cwd, fileName, content) {
    const file = path.join(cwd, fileName);
    fs.writeFileSync(file, content);
    run("node", [file], { cwd });
}

function useSdk(project) {
    writeAndRun(project, "sdk-esm.mjs", `
import assert from "node:assert/strict";
import * as sdk from "@apet97/clockify115-sdk";
import * as iter from "@apet97/clockify115-sdk/iter";
import { majorToMinor, parseMajorUnits } from "@apet97/clockify115-sdk/domain";
import { reportAmounts } from "@apet97/clockify115-sdk/report-query";
assert.equal(majorToMinor(parseMajorUnits("12.34")), 1234);
assert.equal(reportAmounts([{ totalAmountByCurrency: [{ currency: "USD", amount: 12.5 }] }]).byCurrency[0].amounts.TOTAL, 12.5);
import * as webhooks from "@apet97/clockify115-sdk/webhooks";
import { operations } from "@apet97/clockify115-sdk/operations";
import { projectUpdate } from "@apet97/clockify115-sdk/updates";
assert.equal(operations().get("tags.create").method, "POST");
assert.equal(typeof projectUpdate.apply, "function");
assert.equal(typeof sdk.createClockifyClient, "function");
assert.equal(typeof iter.iterAll, "function");
assert.equal(typeof webhooks.verifyClockifyWebhook, "function");
`);
    writeAndRun(project, "sdk-cjs.cjs", `
const assert = require("node:assert/strict");
const sdk = require("@apet97/clockify115-sdk");
const errors = require("@apet97/clockify115-sdk/errors");
const domain = require("@apet97/clockify115-sdk/domain");
assert.equal(domain.roundDuration(domain.parseDuration("1h 7m 30s"), domain.durationSeconds(900)), 4500);
assert.throws(() => domain.projectId("short"), TypeError);
assert.equal(typeof sdk.createClockifyClient, "function");
assert.equal(typeof errors.promoteApiError, "function");
`);
}

// The types as a library, a browser app and an older CommonJS project see them: only an installed package shows these errors.
function useSdkTypes(project) {
    fs.writeFileSync(path.join(project, "library.ts"), `
import { createClockifyClient } from "@apet97/clockify115-sdk";
import type { ChangeFeed } from "@apet97/clockify115-sdk/changes";
const client = createClockifyClient({ apiKey: "offline" });
const workspaceId = "0123456789abcdef01234567";
// A library exports what these calls return without a type of its own.
export const projects = () => client.projects.list({ workspaceId });
export const workspace = () => client.workspaces.get({ workspaceId });
export const start = (time: string) => client.workspace(workspaceId).timeEntries.create({ start: time });
export async function follow(feed: ChangeFeed) { for await (const change of feed) return change.kind; }
export const image = (request: Request) => request.blob().then((file) => client.files.uploadImage({ file }));
// @ts-expect-error a stream is not an upload, also without @types/node
export const stream = (request: Request) => client.files.uploadImage({ file: request.body });
`);
    fs.writeFileSync(path.join(project, "older.cts"), `
import { createClockifyClient } from "@apet97/clockify115-sdk";
import type { Project } from "@apet97/clockify115-sdk/api";
import { projectId } from "@apet97/clockify115-sdk/domain";
import operations from "@apet97/clockify115-sdk/helper-operations.json";
import { findSharedReport } from "@apet97/clockify115-sdk/lookup";
// The root and a subpath must share one declaration of the client: two copies of a class with a protected member are not assignable.
const client = createClockifyClient({ apiKey: "offline" });
const name = (project: Project): string => project.name;
export = { projectId, operations, name, report: (id: string) => findSharedReport(client, { workspaceId: id, sharedReportId: id }) };
`);
    const tsc = (name, compilerOptions, file) => {
        fs.writeFileSync(path.join(project, name), JSON.stringify({ files: [file],
            compilerOptions: { target: "ES2022", lib: ["ES2023", "DOM", "DOM.Iterable"], strict: true, skipLibCheck: true, types: [], ...compilerOptions } }));
        run(process.execPath, [path.join(root, "node_modules", "typescript", "bin", "tsc"), "-p", name], { cwd: project });
    };
    tsc("tsconfig.library.json", { module: "NodeNext", declaration: true, emitDeclarationOnly: true, outDir: "types" }, "library.ts");
    tsc("tsconfig.older.json", { module: "CommonJS", moduleResolution: "node10", resolveJsonModule: true, esModuleInterop: true, noEmit: true }, "older.cts");
    console.log("types ok: declarations of a library, uploads without @types/node and node10 resolution");
}

// The behaviour subpath: ESM, CommonJS and NodeNext consumers of the real
// tarball, on the newest and the minimum supported Node, with no network at
// import; the browser build; and the packed bundle checked against its schema.
async function useBehavior(project) {
    const esm = `
import assert from "node:assert/strict";
import net from "node:net";
globalThis.fetch = () => { throw new Error("network at import"); };
net.connect = net.createConnection = () => { throw new Error("network at import"); };
const { behavior, policy, weakestLabel, inContext } = await import("@apet97/clockify115-sdk/behavior");
const { default: bundle } = await import("@apet97/clockify115-sdk/behavior-model.json", { with: { type: "json" } });
const { default: schema } = await import("@apet97/clockify115-sdk/behavior-model.schema.json", { with: { type: "json" } });
assert.equal(behavior("tags.update").operationId, "putWorkspacesWorkspaceIdTagsTagId");
assert.throws(() => behavior("tags.nope"), TypeError);
assert.equal(weakestLabel("observed", "inferred"), "inferred");
assert.equal(inContext({ id: "a", label: "observed", seen: [{ plan: "TRIAL" }] }, { plan: "ENTERPRISE" }).label, "inferred");
assert.ok(Object.isFrozen(policy.lag) && Object.isFrozen(behavior("tags.update").effect[0]));
assert.equal(policy.lag.notFoundPause, bundle.policies.policies.find((p) => p.id === "lag.notFoundPause").value);
assert.equal(schema.$id, bundle.model);
`;
    const cjs = `
const assert = require("node:assert/strict");
const { behavior, policy } = require("@apet97/clockify115-sdk/behavior");
const bundle = require("@apet97/clockify115-sdk/behavior-model.json");
assert.equal(behavior("tags.update").operationId, "putWorkspacesWorkspaceIdTagsTagId");
assert.equal(policy.paging.start, bundle.policies.policies.find((p) => p.id === "paging.start").value);
`;
    writeAndRun(project, "behavior-esm.mjs", esm);
    writeAndRun(project, "behavior-cjs.cjs", cjs);
    const node22 = process.env.CLOCKIFY_MINIMUM_NODE;
    if (node22) {
        run(node22, [path.join(project, "behavior-esm.mjs")], { cwd: project });
        run(node22, [path.join(project, "behavior-cjs.cjs")], { cwd: project });
        console.log(`behavior subpath ok on ${run(node22, ["--version"], { capture: true }).trim()}`);
    }
    fs.writeFileSync(path.join(project, "behavior-types.ts"), `
import { behavior, policy, type BehaviorPolicy, type OperationBehavior } from "@apet97/clockify115-sdk/behavior";
const view: OperationBehavior = behavior("tags.update");
const lag: BehaviorPolicy["lag"] = policy.lag;
// @ts-expect-error an unknown operation is a compile error
behavior("tags.nope");
// @ts-expect-error policies are read-only
policy.lag.notFoundPause = 1;
export { view, lag };
`);
    fs.writeFileSync(path.join(project, "tsconfig.json"), JSON.stringify({ compilerOptions: {
        module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true, skipLibCheck: false, types: [] },
        files: ["behavior-types.ts"] }));
    run(process.execPath, [path.join(root, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json"], { cwd: project });
    const installed = path.join(project, "node_modules", "@apet97", "clockify115-sdk");
    const { checkBundle } = await import(path.join(root, "wrapper", "scripts", "copy-behavior-model.mjs"));
    checkBundle(JSON.parse(fs.readFileSync(path.join(installed, "dist", "behavior-model.json"), "utf8")),
        JSON.parse(fs.readFileSync(path.join(installed, "dist", "behavior-model.schema.json"), "utf8")),
        (file) => fs.readFileSync(file.startsWith("spec/model/model.schema.json")
            ? path.join(installed, "dist", "behavior-model.schema.json") : path.join(root, file)));
    const { build } = await import("esbuild");
    await build({ entryPoints: [path.join(installed, "dist", "esm", "behavior.js")], bundle: true, platform: "browser",
        format: "esm", write: false, logLevel: "silent" });
    console.log("behavior subpath ok: ESM, CommonJS, NodeNext types, browser build and the packed bundle");
}

function useCli(project) {
    run("node", [path.join(project, "node_modules", "@apet97", "clockify115-cli", "dist", "index.js"), "--version"], { cwd: project });
    const clk115 = (...args) => JSON.parse(run(path.join(project, "node_modules", ".bin", "clk115"), ["--json", ...args], { cwd: project, capture: true }));
    if (clk115("operations", "show", "tags.create").name !== clk115("operations", "list", "tags.create")[0].name) {
        throw new Error("the packed CLI does not find tags.create");
    }
    for (const { name, state, file } of clk115("skill", "install")) {
        if (state !== "created" || !fs.readFileSync(file, "utf8").includes(`name: ${name}`)) throw new Error(`skill ${name} was not installed`);
    }
}

function useMcp(project) {
    writeAndRun(project, "mcp-imports.mjs", `
import assert from "node:assert/strict";
const server = await import("@apet97/clockify115-mcp/server");
const client = await import("@apet97/clockify115-mcp/client");
const http = await import("@apet97/clockify115-mcp/http");
assert.equal(typeof server.buildServer, "function");
assert.equal(typeof client.loadContext, "function");
assert.equal(typeof http.createClockifyMcpHttpHandler, "function");
assert.equal(typeof http.ingressRequestIdFromAuth, "function");
assert.equal(typeof http.PrincipalNotProvisionedError, "function");
assert.equal(new http.PrincipalNotProvisionedError().name, "PrincipalNotProvisionedError");
`);
    for (const binary of ["clockify115-mcp-http", "clockify115-mcp-admin"]) {
        const help = run(path.join(project, "node_modules", ".bin", binary), ["--help"], {
            cwd: project,
            capture: true,
        });
        if (!help.includes(binary)) {
            throw new Error(`${binary} did not execute through its packed npm bin symlink`);
        }
    }
    writeAndRun(project, "mcp-stdio.mjs", `
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const server = spawn(process.execPath, ["node_modules/@apet97/clockify115-mcp/dist/index.js"], {
    cwd: process.cwd(),
    env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "", CLOCKIFY_BASE_URL: "" },
    stdio: ["pipe", "pipe", "ignore"],
});
let exited = null;
server.on("exit", (code, signal) => { exited = { code, signal }; });
const responses = new Map();
let buffer = "";
server.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let newlineIndex;
    while ((newlineIndex = buffer.indexOf("\\n")) !== -1) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (line === "") continue;
        const message = JSON.parse(line);
        if (message.id !== undefined) responses.set(message.id, message);
    }
});
function send(message) {
    server.stdin.write(JSON.stringify(message) + "\\n");
}
function waitFor(id, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
        const startedAt = Date.now();
        const tick = () => {
            if (responses.has(id)) return resolve(responses.get(id));
            if (exited !== null) return reject(new Error("mcp stdio server exited early: " + JSON.stringify(exited)));
            if (Date.now() - startedAt > timeoutMs) return reject(new Error("timed out waiting for response " + id));
            setTimeout(tick, 50);
        };
        tick();
    });
}
try {
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "pack-consumer-smoke", version: "0.0.0" } } });
    const initialized = await waitFor(1);
    assert.equal(typeof initialized.result.serverInfo.name, "string");
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const toolsList = await waitFor(2);
    assert.equal(Array.isArray(toolsList.result.tools), true);
    assert.equal(toolsList.result.tools.length > 0, true);
    assert.ok(toolsList.result.tools.some((tool) => tool.name === "clockify_tools_search"));
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "clockify_tools_search", arguments: { query: "list projects", limit: 1 } } });
    const search = await waitFor(3);
    const envelope = JSON.parse(search.result.content[0].text);
    assert.equal(envelope.data.matches[0].tool, "clockify_projects_list");
    assert.ok(toolsList.result.tools.some((tool) => tool.name === envelope.data.matches[0].entryPoint));
    console.log("mcp stdio smoke ok: " + toolsList.result.tools.length + " tools listed over stdio");
} finally {
    server.kill();
}
`);
}

const selected = selectedPackageId === null ? Object.values(PACKAGES) : [PACKAGES[selectedPackageId]];
try {
    for (const packageId of new Set(selected.flatMap(({ installs }) => installs))) pack(packageId);
    for (const entry of selected) await entry.use(installConsumer(entry));
    console.log(`packed consumer smoke passed for ${selectedPackageId ?? "SDK, CLI, and MCP"}`);
} finally {
    if (process.env.KEEP_CLOCKIFY_PACK_SMOKE_TEMP !== "1") {
        for (const file of tarballs.values()) fs.rmSync(file, { force: true });
        for (const project of tempRoots) fs.rmSync(project, { recursive: true, force: true });
    }
}
