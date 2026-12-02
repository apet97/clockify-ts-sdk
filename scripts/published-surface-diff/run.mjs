#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { fetchPublishedArtifact, PublishedArtifactError } from "../lib/published-artifact.mjs";
import { PACKAGES } from "./packages.mjs";
import { buildDeltas } from "./compare-package.mjs";
import { deriveBumpClass, evaluatePolicy } from "./diff-engine.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = new Set(process.argv.slice(2));

function linkNodeModules(packageDir) {
    fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(packageDir, "node_modules"), "dir");
}
const DIST_MARKERS = {
    sdk: "dist/esm/index.js",
    cli: "dist/index.js",
    mcp: "dist/server.js",
};
const BUILD_COMMANDS = {
    sdk: ["run", "build", "-w", "@apet97/clockify115-sdk"],
    cli: ["run", "build", "-w", "@apet97/clockify115-cli"],
    mcp: ["run", "build", "-w", "@apet97/clockify115-mcp"],
};

function ensureBuilt(pkg) {
    const marker = `${pkg.candidateRoot}/${DIST_MARKERS[pkg.id]}`;
    if (fs.existsSync(marker)) return;
    const result = spawnSync("npm", BUILD_COMMANDS[pkg.id], {
        cwd: repoRoot,
        encoding: "utf8",
        stdio: "inherit",
    });
    if (result.status !== 0) {
        throw new Error(`published-surface-diff: failed to build ${pkg.id} candidate (npm ${BUILD_COMMANDS[pkg.id].join(" ")}).`);
    }
}

export async function evaluatePackage(pkg, deps = {}) {
    const fetchArtifact = deps.fetchPublishedArtifact ?? fetchPublishedArtifact;
    const extract = deps.extract ?? (await import(pkg.extractorModule))[pkg.extractorExport];
    const ensure = deps.ensureBuilt ?? ensureBuilt;

    ensure(pkg);

    let artifact;
    try {
        artifact = await fetchArtifact(pkg.registrySpec);
    } catch (err) {
        if (err instanceof PublishedArtifactError && err.code === "not-published") {
            return { id: pkg.id, ok: true, firstRelease: true, violations: [] };
        }
        if (err instanceof PublishedArtifactError) {
            return {
                id: pkg.id,
                ok: false,
                fetchError: err.message,
            };
        }
        throw err;
    }

    try {
        const link = deps.linkNodeModules ?? linkNodeModules;
        link(artifact.packageDir);
        const [published, candidate] = await Promise.all([
            extract(artifact.packageDir),
            extract(pkg.candidateRoot),
        ]);
        const bumpClass = deriveBumpClass(published.version, candidate.version);
        const deltas = buildDeltas(pkg.id, published, candidate);
        const verdict = evaluatePolicy({ bumpClass, deltas });
        return {
            id: pkg.id,
            ok: true,
            publishedVersion: published.version,
            candidateVersion: candidate.version,
            ...verdict,
        };
    } finally {
        fs.rmSync(artifact.unpackedDir, { recursive: true, force: true });
    }
}

export async function runAll(deps = {}) {
    const results = [];
    for (const pkg of PACKAGES) {
        results.push(await evaluatePackage(pkg, deps));
    }
    return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const results = await runAll();
    let blocked = false;
    for (const result of results) {
        if (!result.ok) {
            blocked = true;
            console.error(`FAIL: ${result.id}: could not establish a published baseline -- ${result.fetchError}`);
            continue;
        }
        if (result.firstRelease) {
            console.log(`${result.id}: not on npm yet (${PACKAGES.find((pkg) => pkg.id === result.id).registrySpec}); first release, nothing to compare`);
            continue;
        }
        console.log(
            `${result.id}: published=${result.publishedVersion} candidate=${result.candidateVersion} ` +
                `bump=${result.bumpClass} ${result.blocked ? "BLOCKED" : "ok"}`,
        );
        for (const violation of result.violations) {
            console.error(`  - ${violation}`);
            blocked = true;
        }
    }
    if (args.has("--json")) {
        console.log(JSON.stringify(results, null, 2));
    }
    process.exit(blocked ? 1 : 0);
}
