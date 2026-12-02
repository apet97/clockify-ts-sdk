#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { verifyOpenApiSourceLock } from "./lib/openapi-source-lock-verify.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lockPath = path.join(root, "spec", "surface", "openapi-source-lock.json");

if (!fs.existsSync(lockPath)) {
    console.error(
        `spec/surface/openapi-source-lock.json does not exist yet -- it is created only once a human has supplied and approved real values (H01-LOCK).`,
    );
    process.exit(1);
}

const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));

const result = await verifyOpenApiSourceLock(lock, {});

for (const check of result.checks) {
    const status = check.ok ? "OK" : "FAIL";
    const bytesSuffix = typeof check.bytes === "number" ? ` (${check.bytes} bytes)` : "";
    console.log(`${status}: ${check.label}${bytesSuffix}`);
}

if (!result.ok) {
    console.error("openapi source lock verification failed:");
    for (const message of result.errors) console.error(`- ${message}`);
    process.exit(1);
}

console.log(`openapi source lock verified: ${lock.repositoryUrl}@${lock.commit}`);
