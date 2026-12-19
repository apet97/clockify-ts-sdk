#!/usr/bin/env node
// Build one workspace package, or skip the build when VERIFY_BUILD_CACHE=1
// and nothing it is built from changed since its last build here.
//
// Usage: node scripts/cached-build.mjs <workspace name>
// The key covers, for the package's folder and everything its build reads
// (spec/, scripts/, the SDK in wrapper/, the lockfile and base tsconfig):
// the committed tree, the uncommitted diff and the untracked files. Without
// VERIFY_BUILD_CACHE=1 this is exactly `npm run build -w <name>`.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = {
    "@apet97/clockify115-sdk": "wrapper",
    "@apet97/clockify115-cli": "cli",
    "@apet97/clockify115-mcp": "mcp",
    "@apet97/clockify115-testkit": "testkit",
};
const name = process.argv[2];
const dir = PACKAGES[name];
if (!dir) { console.error(`usage: node scripts/cached-build.mjs <${Object.keys(PACKAGES).join("|")}>`); process.exit(2); }

const git = (...args) => execFileSync("git", args, { cwd: ROOT, maxBuffer: 1 << 30 });
function key() {
    const paths = [...new Set([dir, "wrapper", "spec", "scripts", "package-lock.json", "tsconfig.base.json"])];
    const hash = createHash("sha256");
    hash.update(git("rev-parse", "HEAD^{tree}"));
    hash.update(git("diff", "--binary", "HEAD", "--", ...paths));
    for (const file of git("ls-files", "-z", "--others", "--exclude-standard", "--", ...paths).toString().split("\0").filter(Boolean)) {
        hash.update(file + "\0");
        try { hash.update(readFileSync(join(ROOT, file))); } catch { /* removed meanwhile */ }
    }
    return hash.digest("hex");
}

const cache = process.env.VERIFY_BUILD_CACHE === "1";
const stamp = join(ROOT, "node_modules/.cache/verify-build", dir + ".key");
// In the concurrent lanes of verify:full (VERIFY_CODEGEN_DONE=1) the first
// stage has just built every package; a rebuild would delete dist/ under the
// tests that read it, so a lane never rebuilds.
if (cache && process.env.VERIFY_CODEGEN_DONE === "1" && existsSync(join(ROOT, dir, "dist")) && existsSync(stamp)) {
    console.log(`cached-build: ${name} was built by the first stage of verify:full, build skipped`);
    process.exit(0);
}
if (cache && existsSync(join(ROOT, dir, "dist")) && existsSync(stamp) && readFileSync(stamp, "utf8") === key()) {
    console.log(`cached-build: ${name} is current (inputs unchanged since its last build), build skipped`);
    process.exit(0);
}
const result = spawnSync("npm", ["run", "build", "-w", name], { cwd: ROOT, stdio: "inherit" });
if (result.status !== 0) process.exit(result.status ?? 1);
mkdirSync(dirname(stamp), { recursive: true });
writeFileSync(stamp, key());
