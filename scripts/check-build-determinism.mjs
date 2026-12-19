#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { treeDigest } from "./lib/tree-digest.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageName = "@apet97/clockify115-sdk";
const artifactTree = "wrapper/dist";
const dist = path.join(root, artifactTree);

function buildWrapper() {
    execFileSync("npm", ["run", "build", "-w", packageName], {
        cwd: root,
        env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "" },
        stdio: ["ignore", "ignore", "inherit"],
    });
}

buildWrapper();
const { hash: firstHash, count: firstCount } = await treeDigest(dist);
buildWrapper();
const { hash: secondHash, count: secondCount } = await treeDigest(dist);

if (firstHash !== secondHash || firstCount !== secondCount) {
    console.error(
        `build-determinism: two ${packageName} builds produced different ${artifactTree} output.`,
    );
    console.error(`  build 1: ${firstHash} (${firstCount} files)`);
    console.error(`  build 2: ${secondHash} (${secondCount} files)`);
    process.exit(1);
}

console.log(`build-determinism: ${artifactTree} stable across two builds (${firstCount} files).`);
