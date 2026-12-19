#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { treeDigest } from "./lib/tree-digest.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const generator = path.join(root, "scripts/generate-sdk-from-openapi.mjs");

function generateInto(dir) {
    const out = path.join(dir, "ts-sdk");
    const receipt = path.join(dir, "codegen-receipt.json");
    execFileSync("node", [generator, "--write", "--out", out, "--receipt", receipt], {
        cwd: root,
        stdio: ["ignore", "ignore", "inherit"],
    });
}

const first = await mkdtemp(path.join(os.tmpdir(), "clockify-codegen-determinism-a-"));
const second = await mkdtemp(path.join(os.tmpdir(), "clockify-codegen-determinism-b-"));
try {
    generateInto(first);
    generateInto(second);
    const [{ hash: firstHash, count }, { hash: secondHash }] = await Promise.all([
        treeDigest(path.join(first, "ts-sdk")),
        treeDigest(path.join(second, "ts-sdk")),
    ]);
    if (firstHash !== secondHash) {
        console.error("codegen-determinism: two consecutive runs produced different output.");
        console.error("Likely locale/Node-version skew or unstable iteration order in the generator.");
        console.error(`  run 1: ${firstHash}`);
        console.error(`  run 2: ${secondHash}`);
        process.exit(1);
    }
    console.log(`codegen-determinism: stable across two runs (${count} files).`);
} finally {
    await rm(first, { recursive: true, force: true });
    await rm(second, { recursive: true, force: true });
}
