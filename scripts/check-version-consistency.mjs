#!/usr/bin/env node
// Each package version is the newest heading of its changelog, the secondary manifests carry the
// same version, and the SDK peer ranges are the ones spec/surface/version-policy.json names.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");
const failures = [];
const versions = [];

for (const pkg of JSON.parse(read("spec/surface/version-policy.json")).versionConsistency.packages) {
    const { version, peerDependencies = {} } = JSON.parse(read(pkg.manifest));
    versions.push(`${pkg.id}=${version}`);
    for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) {
        if (peerDependencies[name] !== range) {
            failures.push(`${pkg.id}: peer dependency ${name} is ${peerDependencies[name] ?? "missing"}, policy requires ${range}`);
        }
    }
    for (const other of pkg.additionalVersionManifests ?? []) {
        const otherVersion = JSON.parse(read(other)).version;
        if (otherVersion !== version) failures.push(`${pkg.id}: ${other} version ${otherVersion} is not ${pkg.manifest} ${version}`);
    }
    const changelog = read(pkg.changelog);
    if (!changelog.includes("## [Unreleased]")) failures.push(`${pkg.id}: ${pkg.changelog} has no ## [Unreleased] heading`);
    const newest = /^## \[(?!Unreleased\])([^\]]+)\]/m.exec(changelog)?.[1];
    if (newest !== version) {
        failures.push(`${pkg.id}: the newest heading of ${pkg.changelog} must be ## [${version}], got ${newest === undefined ? "none" : `## [${newest}]`}`);
    }
}

if (failures.length > 0) {
    console.error(`version-consistency failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
    process.exit(1);
}
console.log(`version-consistency passed (${versions.join(", ")})`);
