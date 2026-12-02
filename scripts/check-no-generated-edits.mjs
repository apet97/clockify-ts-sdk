#!/usr/bin/env node
// output/ts-sdk is the generator's output and wrapper/src is its copy. Git ignores both, so a hand edit
// shows only as a difference from a fresh generator run, or between the copy and its source.
// --generated and --synced name other trees to check. The tests pass copies, so they never write to the real ones.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function option(name, fallback) {
    const index = process.argv.indexOf(name);
    return index === -1 ? fallback : path.resolve(process.argv[index + 1]);
}
const generated = option("--generated", path.join(root, "output/ts-sdk"));
const synced = option("--synced", path.join(root, "wrapper/src"));
const BYPASS = "CLOCKIFY_ALLOW_GENERATED_DIFF";

// wrapper/scripts/sync-sdk.mjs leaves these files out of the copy.
const SYNC_EXCLUDES = new Set([
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "tsconfig.json",
    "codegen-receipt.json",
    ".npmignore",
    ".gitignore",
]);

function isSyncExcluded(file) {
    const base = path.posix.basename(file);
    return SYNC_EXCLUDES.has(base) || /^tsconfig\..*\.json$/.test(base);
}

function listFiles(dir) {
    return fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
        .filter((file) => !file.split("/").some((segment) => segment === "node_modules" || segment === ".git"));
}

function compareTrees() {
    const expected = new Set(listFiles(generated).filter((file) => !isSyncExcluded(file)));
    const actual = new Set(listFiles(synced));
    const read = (dir, file) => fs.readFileSync(path.join(dir, file), "utf8");
    return [
        ...[...expected].filter((file) => !actual.has(file)).map((file) => `missing ${file}`),
        ...[...expected]
            .filter((file) => actual.has(file) && read(generated, file) !== read(synced, file))
            .map((file) => `changed ${file}`),
        ...[...actual].filter((file) => !expected.has(file)).map((file) => `extra ${file}`),
    ];
}

if (process.env[BYPASS] === "1") {
    console.log(`generated edit guard bypassed by ${BYPASS}=1`);
    process.exit(0);
}

const problems = [];
if (fs.existsSync(generated)) {
    const check = spawnSync("node", ["scripts/generate-sdk-from-openapi.mjs", "--check", "--out", generated], {
        cwd: root,
        encoding: "utf8",
    });
    if (check.status !== 0) {
        problems.push("output/ts-sdk/ diverges from a fresh codegen (hand-edit or stale snapshot):");
        problems.push(`${check.stdout ?? ""}${check.stderr ?? ""}`.trim());
    }
    const drift = fs.existsSync(synced) ? compareTrees() : [];
    if (drift.length > 0) {
        problems.push("wrapper/src/ diverges from output/ts-sdk/ (hand-edit — re-run `cd wrapper && npm run sync`):");
        problems.push(...drift.slice(0, 50).map((entry) => `  - ${entry}`));
    }
}

if (problems.length > 0) {
    console.error("Generated or snapshot surfaces changed:");
    for (const problem of problems) console.error(problem);
    console.error("");
    console.error("Do not hand-edit these paths. Change the corrected spec or the generator, then run make sdk-codegen.");
    console.error(`If this is a deliberate generated-chain diff, rerun via make perfect-full and set ${BYPASS}=1 only for this guard.`);
    process.exit(1);
}

console.log("no guarded generated/snapshot edits detected");
