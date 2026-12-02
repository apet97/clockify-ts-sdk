#!/usr/bin/env node
// Two builds of the SDK from the same sources must give the same bytes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageName = "@apet97/clockify115-sdk";
const artifactTree = "wrapper/dist";
const dist = path.join(root, artifactTree);

async function listFiles(dir) {
    const files = [];
    async function walk(current) {
        for (const entry of (await readdir(current)).sort()) {
            const absolute = path.join(current, entry);
            const info = await stat(absolute);
            if (info.isDirectory()) await walk(absolute);
            else if (info.isFile()) files.push(path.relative(dir, absolute).replace(/\\/g, "/"));
        }
    }
    await walk(dir);
    return files.sort();
}

async function hashTree(dir) {
    const hash = createHash("sha256");
    for (const file of await listFiles(dir)) {
        hash.update(file);
        hash.update("\0");
        hash.update(await readFile(path.join(dir, file)));
        hash.update("\0");
    }
    return hash.digest("hex");
}

function buildWrapper() {
    execFileSync("npm", ["run", "build", "-w", packageName], {
        cwd: root,
        env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "" },
        stdio: ["ignore", "ignore", "inherit"],
    });
}

buildWrapper();
const firstHash = await hashTree(dist);
const firstCount = (await listFiles(dist)).length;

buildWrapper();
const secondHash = await hashTree(dist);
const secondCount = (await listFiles(dist)).length;

if (firstHash !== secondHash || firstCount !== secondCount) {
    console.error(
        `build-determinism: two ${packageName} builds produced different ${artifactTree} output.`,
    );
    console.error(`  build 1: ${firstHash} (${firstCount} files)`);
    console.error(`  build 2: ${secondHash} (${secondCount} files)`);
    process.exit(1);
}

console.log(`build-determinism: ${artifactTree} stable across two builds (${firstCount} files).`);
