#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { COMPILED_IN_PACKAGE } from "./mcpb-artifacts.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = ["wrapper", "cli", "mcp", "testkit"];
const HEADING = "[Unreleased]";
const ZERO_SHA = "0000000000000000000000000000000000000000";

function git(...args) {
    const result = spawnSync("git", args, { encoding: "utf8" });
    if (result.status !== 0) {
        console.error(`changelog coverage: \`git ${args.join(" ")}\` failed: ${String(result.stderr || result.error).trim()}`);
        process.exit(1);
    }
    return result.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
}

const { CHANGELOG_BASE_REF, GITHUB_BASE_REF, GITHUB_EVENT_BEFORE } = process.env;
const baseRef =
    CHANGELOG_BASE_REF ||
    (GITHUB_BASE_REF && `origin/${GITHUB_BASE_REF}`) ||
    (GITHUB_EVENT_BEFORE !== ZERO_SHA && GITHUB_EVENT_BEFORE);
const changed = [
    ...git("diff", "--name-only"),
    ...git("diff", "--name-only", "--cached"),
    ...git("ls-files", "--others", "--exclude-standard"),
    ...(baseRef ? git("diff", "--name-only", `${baseRef}...HEAD`) : []),
];

/** Nobody who installs a package gets its development dependencies, except the one that is compiled into a shipped page. */
function onlyDevDependenciesChanged(manifest) {
    const base = baseRef ? git("merge-base", baseRef, "HEAD")[0] : "HEAD";
    const before = spawnSync("git", ["show", `${base}:${manifest}`], { encoding: "utf8" });
    const file = path.join(git("rev-parse", "--show-toplevel")[0], manifest);
    if (before.status !== 0 || !fs.existsSync(file)) return false;
    const [was, is] = [before.stdout, fs.readFileSync(file, "utf8")].map((text) => {
        const { devDependencies, ...shipped } = JSON.parse(text);
        return { ...shipped, compiledIn: devDependencies?.[COMPILED_IN_PACKAGE] };
    });
    return isDeepStrictEqual(was, is);
}

const failures = [];
for (const name of PACKAGES) {
    const changelog = `${name}/CHANGELOG.md`;
    const manifest = `${name}/package.json`;
    const touched = changed.some(
        (file) => file.startsWith(`${name}/`) && file !== changelog && !(file === manifest && onlyDevDependenciesChanged(manifest)),
    );
    if (touched && !changed.includes(changelog)) {
        failures.push(`${name}: user-visible package files changed but ${changelog} did not`);
    }
    if (!fs.readFileSync(path.join(root, changelog), "utf8").includes(HEADING)) {
        failures.push(`${name}: ${changelog} missing ${HEADING}`);
    }
}

if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    process.exit(1);
}
console.log("changelog coverage is current for touched package scopes");
