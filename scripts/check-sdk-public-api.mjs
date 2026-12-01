#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";


const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const contract = readJson("docs/sdk-public-api.json", "contract") ?? {};

function fail(message) {
    failures.push(message);
}

function isObject(value) {
    return value != null && typeof value === "object" && !Array.isArray(value);
}

function safeRelativePath(label, relativePath) {
    if (typeof relativePath !== "string" || relativePath.trim() === "") {
        fail(`${label}: must be a non-empty repo-relative path`);
        return "";
    }

    const normalized = path.normalize(relativePath).replace(/\\/g, "/");
    const segments = relativePath.split(/[\\/]+/);
    if (path.isAbsolute(relativePath) || segments.includes("..") || normalized.startsWith("../")) {
        fail(`${label}: must not escape the repository root: ${relativePath}`);
        return "";
    }

    return normalized;
}

function safePackageRelativePath(label, relativePath) {
    if (typeof relativePath !== "string" || relativePath.trim() === "") {
        fail(`${label}: must be a non-empty package-relative path`);
        return "";
    }
    if (path.isAbsolute(relativePath) || relativePath.split(/[\\/]+/).includes("..")) {
        fail(`${label}: must not escape the package root: ${relativePath}`);
        return "";
    }
    return path.normalize(relativePath).replace(/\\/g, "/");
}

function readRelative(relativePath, label = relativePath) {
    const safePath = safeRelativePath(label, relativePath);
    if (safePath === "") return "";

    const absolutePath = path.join(root, safePath);
    if (!fs.existsSync(absolutePath)) {
        fail(`${label}: missing`);
        return "";
    }

    return fs.readFileSync(absolutePath, "utf8");
}

function readJson(relativePath, label = relativePath) {
    const text = readRelative(relativePath, label);
    if (text === "") return null;

    try {
        return JSON.parse(text);
    } catch (error) {
        fail(`${label}: invalid JSON: ${error.message}`);
        return null;
    }
}

function assertObject(label, value) {
    if (!isObject(value)) {
        fail(`${label}: must be an object`);
        return false;
    }
    return true;
}

function assertNonEmptyString(label, value) {
    if (typeof value !== "string" || value.trim() === "") {
        fail(`${label}: must be a non-empty string`);
        return false;
    }
    return true;
}

function assertUnique(label, values) {
    const duplicates = values.filter((value, index) => values.indexOf(value) !== index);
    if (duplicates.length > 0) fail(`${label}: must be unique; duplicates: ${[...new Set(duplicates)].join(", ")}`);
}

function assertStringArray(label, values, { min = 0 } = {}) {
    if (!Array.isArray(values)) {
        fail(`${label}: must be an array`);
        return [];
    }
    if (values.length < min) fail(`${label}: must contain at least ${min} item(s)`);
    for (const [index, value] of values.entries()) {
        if (typeof value !== "string" || value.trim() === "") {
            fail(`${label}[${index}]: must be a non-empty string`);
        }
    }
    assertUnique(label, values);
    return values.filter((value) => typeof value === "string" && value.trim() !== "");
}

function validateStringArrayMap(label, value, { packageRelativeValues = false } = {}) {
    if (!assertObject(label, value)) return;
    for (const [key, values] of Object.entries(value)) {
        assertNonEmptyString(`${label}.${key}.key`, key);
        const strings = assertStringArray(`${label}.${key}`, values, { min: 1 });
        if (packageRelativeValues) {
            for (const [index, target] of strings.entries()) {
                safePackageRelativePath(`${label}.${key}[${index}]`, target);
            }
        }
    }
}

function validateContractShape() {
    if (contract.schemaVersion !== 1) fail("schemaVersion: must be 1");
    assertNonEmptyString("packageName", contract.packageName);
    assertNonEmptyString("purpose", contract.purpose);


    if (assertObject("files", contract.files)) {
        for (const key of ["wrapperPackage", "wrapperTsconfig"]) {
            safeRelativePath(`files.${key}`, contract.files[key]);
        }
    }

    assertStringArray("rootSymbols", contract.rootSymbols, { min: 1 });
    assertStringArray("rootPlumbing", contract.rootPlumbing, { min: 1 });
    validateStringArrayMap("subpaths", contract.subpaths);
    validateStringArrayMap("typeExports", contract.typeExports);
    for (const subpath of Object.keys(contract.typeExports ?? {})) {
        if (!contract.subpaths?.[subpath]) fail(`typeExports.${subpath}: is not a subpath`);
    }
    validateStringArrayMap("tsconfigAliases", contract.tsconfigAliases, {
        packageRelativeValues: true,
    });

    if (assertObject("packageMarkerScan", contract.packageMarkerScan)) {
        assertNonEmptyString("packageMarkerScan.forbiddenRegex", contract.packageMarkerScan.forbiddenRegex);
        try {
            new RegExp(contract.packageMarkerScan.forbiddenRegex, "g");
        } catch (error) {
            fail(`packageMarkerScan.forbiddenRegex: invalid regex: ${error.message}`);
        }
        for (const [index, scanPath] of assertStringArray("packageMarkerScan.paths", contract.packageMarkerScan.paths, {
            min: 1,
        }).entries()) {
            safeRelativePath(`packageMarkerScan.paths[${index}]`, scanPath);
        }
    }
}

function sorted(value) {
    return [...value].sort((a, b) => a.localeCompare(b));
}

function sameArray(left, right) {
    return JSON.stringify(sorted(left)) === JSON.stringify(sorted(right));
}

validateContractShape();

if (failures.length > 0) {
    console.error("SDK public API contract shape failed");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}

const pkg = readJson(contract.files.wrapperPackage, "files.wrapperPackage") ?? {};
const tsconfig = readJson(contract.files.wrapperTsconfig, "files.wrapperTsconfig") ?? {};

if (pkg.name !== contract.packageName) {
    fail(`expected wrapper package ${contract.packageName}, got ${pkg.name}`);
}

const rootSymbols = contract.rootSymbols ?? [];
const governed = rootSymbols.filter((symbol) => contract.rootPlumbing.includes(symbol));
if (governed.length > 0) fail(`rootPlumbing repeats root symbols: ${sorted(governed).join(", ")}`);

const expectedSubpaths = sorted(Object.keys(contract.subpaths ?? {}));
const actualSubpaths = sorted(Object.keys(pkg.exports ?? {}));
if (!sameArray(expectedSubpaths, actualSubpaths)) {
    fail(`package exports drift: expected ${expectedSubpaths.join(", ")}, got ${actualSubpaths.join(", ")}`);
}

const expectedAliases = Object.entries(contract.tsconfigAliases ?? {});
const actualAliases = tsconfig.compilerOptions?.paths ?? {};
const expectedAliasNames = sorted(expectedAliases.map(([alias]) => alias));
const actualAliasNames = sorted(Object.keys(actualAliases));

if (!sameArray(expectedAliasNames, actualAliasNames)) {
    fail(`tsconfig package aliases drift: expected ${expectedAliasNames.join(", ")}, got ${actualAliasNames.join(", ")}`);
}

for (const [alias, expectedTargets] of expectedAliases) {
    const actualTargets = actualAliases[alias] ?? [];
    if (!sameArray(expectedTargets, actualTargets)) {
        fail(`${alias} path alias drift: expected ${expectedTargets.join(", ")}, got ${actualTargets.join(", ")}`);
    }
}

const markerScan = contract.packageMarkerScan;
if (markerScan?.forbiddenRegex) {
    const forbidden = new RegExp(markerScan.forbiddenRegex, "g");
    for (const relativePath of markerScan.paths ?? []) {
        const text = readRelative(relativePath);
        const matches = [...text.matchAll(forbidden)];
        for (const match of matches) {
            const line = text.slice(0, match.index).split("\n").length;
            fail(`${relativePath}:${line} contains stale SDK package marker ${match[0]}`);
        }
    }
}

if (failures.length > 0) {
    console.error("SDK public API contract failed");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}

console.log(
    `SDK public API contract passed (${rootSymbols.length} root symbols, ${expectedSubpaths.length} subpaths, ${expectedAliasNames.length} aliases)`,
);
