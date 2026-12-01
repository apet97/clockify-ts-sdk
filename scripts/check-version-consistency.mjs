#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { reportGateFailure, reportGateSuccess } from "./lib/gate-failure-footer.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const SEMVER = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+.][0-9A-Za-z-]+)*$/;

function fail(id, message) {
    failures.push(`${id}: ${message}`);
}

function readJson(relativePath, id) {
    const absolutePath = path.join(root, relativePath);
    if (!fs.existsSync(absolutePath)) {
        fail(id, `${relativePath} is missing`);
        return null;
    }
    return JSON.parse(fs.readFileSync(absolutePath, "utf8"));
}

function readText(relativePath, id) {
    const absolutePath = path.join(root, relativePath);
    if (!fs.existsSync(absolutePath)) {
        fail(id, `${relativePath} is missing`);
        return null;
    }
    return fs.readFileSync(absolutePath, "utf8");
}

const versionPolicy = readJson("docs/version-policy.json", "version-policy") ?? {};
const policy = versionPolicy.versionConsistency;
if (policy == null || typeof policy !== "object" || Array.isArray(policy)) {
    reportGateFailure({
        label: "version-consistency",
        failures: ["docs/version-policy.json missing versionConsistency block"],
        makeTarget: "version-consistency",
        contractPath: "docs/version-policy.json",
    });
}

if (!Array.isArray(policy.packages) || policy.packages.length === 0) {
    fail("version-policy", "versionConsistency.packages must be non-empty");
}
const versions = {};
for (const pkg of policy.packages ?? []) {
    if (
        typeof pkg?.id !== "string" ||
        typeof pkg?.manifest !== "string" ||
        typeof pkg?.packageName !== "string" ||
        typeof pkg?.runtimeVersionFile !== "string"
    ) {
        fail(
            "version-policy",
            "each versionConsistency package needs id, manifest, packageName, and runtimeVersionFile",
        );
        continue;
    }
    const manifest = readJson(pkg.manifest, pkg.id);
    if (!manifest) continue;
    if (manifest.name !== pkg.packageName) {
        fail(
            pkg.id,
            `${pkg.manifest} name ${JSON.stringify(manifest.name)} does not match policy ${JSON.stringify(pkg.packageName)}`,
        );
    }
    if (typeof manifest.version !== "string" || !SEMVER.test(manifest.version)) {
        fail(pkg.id, `version ${JSON.stringify(manifest.version)} is not a clean semver string`);
        continue;
    }
    versions[pkg.id] = manifest.version;

    const expectedPeers = pkg.peerDependencies ?? {};
    if (
        typeof expectedPeers !== "object" ||
        expectedPeers === null ||
        Array.isArray(expectedPeers)
    ) {
        fail("version-policy", `${pkg.id}.peerDependencies must be an object when set`);
    } else {
        for (const [name, expectedRange] of Object.entries(expectedPeers)) {
            const actualRange = manifest.peerDependencies?.[name];
            if (typeof actualRange !== "string") {
                fail(
                    pkg.id,
                    `peer dependency ${JSON.stringify(name)} is missing; policy requires ${expectedRange}`,
                );
            } else if (actualRange !== expectedRange) {
                fail(
                    pkg.id,
                    `peer dependency ${JSON.stringify(name)} is ${actualRange} but policy requires ${expectedRange}`,
                );
            }
        }
    }

    const runtimeVersion = readText(pkg.runtimeVersionFile, `${pkg.id}-runtime-version`);
    if (runtimeVersion !== null) {
        const match = runtimeVersion.match(/export const PACKAGE_VERSION = "([^"]+)" as const;/);
        const generatedVersion = match?.[1];
        if (generatedVersion !== manifest.version) {
            fail(
                `${pkg.id}-runtime-version`,
                `${pkg.runtimeVersionFile} declares ${JSON.stringify(generatedVersion)} but ${pkg.manifest} is ${manifest.version}`,
            );
        }
    }

    if (
        pkg.additionalVersionManifests !== undefined &&
        !Array.isArray(pkg.additionalVersionManifests)
    ) {
        fail("version-policy", `${pkg.id}.additionalVersionManifests must be an array when set`);
    } else {
        for (const versionManifestPath of pkg.additionalVersionManifests ?? []) {
            if (typeof versionManifestPath !== "string") {
                fail(
                    "version-policy",
                    `${pkg.id}.additionalVersionManifests entries must be strings`,
                );
                continue;
            }
            const versionManifest = readJson(versionManifestPath, `${pkg.id}-version-manifest`);
            if (!versionManifest) continue;
            if (typeof versionManifest.version !== "string") {
                fail(pkg.id, `${versionManifestPath} version is missing`);
            } else if (versionManifest.version !== manifest.version) {
                fail(
                    pkg.id,
                    `${versionManifestPath} version ${versionManifest.version} does not match ${pkg.manifest} ${manifest.version}`,
                );
            }
        }
    }

    if (pkg.changelog !== undefined) {
        const changelog = typeof pkg.changelog === "string" ? readText(pkg.changelog, `${pkg.id}-changelog`) : null;
        if (typeof pkg.changelog !== "string") {
            fail("version-policy", `${pkg.id}.changelog must be a path when set`);
        } else if (changelog !== null) {
            if (!changelog.includes("## [Unreleased]")) {
                fail(`${pkg.id}-changelog`, `${pkg.changelog} is missing the ## [Unreleased] heading`);
            }
            const newest = /^## \[(?!Unreleased\])([^\]]+)\]/m.exec(changelog)?.[1];
            if (newest !== manifest.version) {
                fail(
                    `${pkg.id}-changelog`,
                    `${pkg.changelog}: the newest heading must be ## [${manifest.version}] for the manifest version, got ${newest === undefined ? "none" : `## [${newest}]`}`,
                );
            }
        }
    }
}

if (failures.length > 0) {
    reportGateFailure({
        label: "version-consistency check",
        failures,
        makeTarget: "version-consistency",
        contractPath: "docs/version-policy.json",
    });
}

const summary = Object.entries(versions)
    .map(([id, version]) => `${id}=${version}`)
    .join(", ");
console.log(`version-consistency passed (${summary})`);

const checksExecuted =
    1 +
    Object.keys(versions).length * 3 +
    (policy.packages ?? []).reduce(
        (total, pkg) =>
            total +
            Object.keys(pkg?.peerDependencies ?? {}).length +
            (Array.isArray(pkg?.additionalVersionManifests) ? pkg.additionalVersionManifests.length : 0) +
            (typeof pkg?.changelog === "string" ? 2 : 0),
        0,
    );
reportGateSuccess({ checksExecuted, makeTarget: "version-consistency", extra: summary });
