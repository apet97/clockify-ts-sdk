#!/usr/bin/env node
// What may depend on what: the runtime dependencies of each package and its lockfile entry, the generators that this
// repository does not use, and the generated code that only the wrapper package may reach.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { forbiddenMarkerFindings } from "./lib/dependency-boundary-markers.mjs";

const SDK = "@apet97/clockify115-sdk";
const PACKAGES = {
    testkit: { runtime: [], development: [] },
    wrapper: { runtime: [], development: ["typescript"] },
    cli: { runtime: ["cli-table3", "commander", "picocolors", "zod"], development: ["typescript"] },
    mcp: {
        runtime: ["@modelcontextprotocol/node", "@modelcontextprotocol/server", "jose", "pg", "zod"],
        development: [
            "@modelcontextprotocol/client",
            "@modelcontextprotocol/conformance",
            "@modelcontextprotocol/ext-apps",
            "@modelcontextprotocol/sdk",
            "@types/pg",
            "happy-dom",
            "typescript",
        ],
    },
};
// The root declares the tools that every package uses, once. typescript stays per package: the packages build with
// TypeScript 7, and typescript-eslint at the root needs TypeScript 5.
const SHARED_DEVELOPMENT = ["@types/node", "@vitest/coverage-v8", "eslint", "eslint-plugin-import-x", "tsx", "typescript-eslint", "vitest"];
const HOSTED_GENERATOR = /^(?:fern-api|@fern-api\/(?:cli|core|cloud)|stainless|@stainless-api\/sdk|speakeasy|@speakeasy-api\/sdk)$/;
const GENERATED_CODE = ["output/ts-sdk", "wrapper/src"];
const SOURCE_ROOTS = ["cli/src", "cli/tests", "mcp/src", "mcp/tests", "wrapper", "testkit"];
const IGNORED_DIRECTORIES = [".stryker-tmp", "coverage", "dist", "node_modules", "reports", "src"];
// wrapper/scripts/sync-sdk.mjs is the only script that changes generated files.
const SCRIPT_ROOTS = ["scripts", "wrapper/scripts", "cli/scripts", "mcp/scripts"];
const GENERATED_CODE_EDITOR = /postgen|post-generation|(?:fix|patch|manual)-generated/i;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const readJson = (file) => JSON.parse(read(file));
const failures = [];
const fail = (file, message) => failures.push(`${file}: ${message}`);

function* listFiles(directory, ignored = []) {
    if (!fs.existsSync(path.join(root, directory))) return;
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
        const name = `${directory}/${entry.name}`;
        if (!entry.isDirectory()) yield name;
        else if (!ignored.includes(entry.name)) yield* listFiles(name, ignored);
    }
}

const lockfile = readJson("package-lock.json");
if (lockfile.lockfileVersion !== 3) fail("package-lock.json", `lockfileVersion must be 3, got ${lockfile.lockfileVersion}`);
for (const [id, expected] of Object.entries(PACKAGES)) {
    const file = `${id}/package.json`;
    const { name, version, dependencies = {}, devDependencies = {} } = readJson(file);
    const locked = lockfile.packages[id];
    if (locked.name !== name || locked.version !== version) {
        fail("package-lock.json", `${id} is ${locked.name}@${locked.version}, not ${name}@${version}`);
    }
    const runtime = Object.keys(dependencies).sort();
    if (runtime.join() !== expected.runtime.join()) {
        fail(file, `the runtime dependencies must be ${expected.runtime.join(", ")}, got ${runtime.join(", ")}`);
    }
    for (const dependency of expected.development) {
        if (typeof devDependencies[dependency] !== "string") fail(file, `the dev dependency ${dependency} is missing`);
    }
    if ((id === "cli" || id === "mcp") && devDependencies[SDK] !== "*") fail(file, `the dev dependency ${SDK} must be "*"`);
    for (const dependency of SHARED_DEVELOPMENT) {
        if (devDependencies[dependency] !== undefined) fail(file, `${dependency} is declared in the root package.json, not here`);
    }
}
const rootDevelopment = readJson("package.json").devDependencies ?? {};
for (const dependency of SHARED_DEVELOPMENT) {
    if (typeof rootDevelopment[dependency] !== "string") fail("package.json", `the dev dependency ${dependency} is missing`);
}
for (const file of ["package.json", ...Object.keys(PACKAGES).map((id) => `${id}/package.json`)]) {
    const { dependencies, devDependencies, peerDependencies, optionalDependencies } = readJson(file);
    for (const name of Object.keys({ ...dependencies, ...devDependencies, ...peerDependencies, ...optionalDependencies })) {
        if (HOSTED_GENERATOR.test(name)) fail(file, `${name} is a hosted generator`);
    }
}

const wrapper = readJson("wrapper/package.json");
if (wrapper.files.some((file) => file === "src" || file.startsWith("src/"))) fail("wrapper/package.json", "ships the generated source");
for (const [subpath, target] of Object.entries(wrapper.exports)) {
    if (JSON.stringify(target).includes("./src/")) fail("wrapper/package.json", `the export ${subpath} points at the generated source`);
}
for (const file of SOURCE_ROOTS.flatMap((directory) => [...listFiles(directory, IGNORED_DIRECTORIES)])) {
    if (!/\.[mc]?[jt]sx?$/.test(file)) continue;
    for (const { marker, line } of forbiddenMarkerFindings(read(file), GENERATED_CODE)) fail(`${file}:${line}`, `uses ${marker}`);
}
for (const file of SCRIPT_ROOTS.flatMap((directory) => [...listFiles(directory)])) {
    if (GENERATED_CODE_EDITOR.test(file)) fail(file, "its name says that it edits generated files");
}

if (failures.length > 0) {
    console.error("dependency boundary check failed");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}
console.log(`dependency boundary passed (${Object.keys(PACKAGES).length} packages)`);
