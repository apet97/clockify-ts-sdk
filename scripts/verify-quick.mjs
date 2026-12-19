#!/usr/bin/env node
// verify:quick — run only what the changed files can affect.
//
// Changed files: the working tree against HEAD plus untracked files, or
// `--base <ref>` for everything since <ref>, or explicit paths after `--`.
// For each changed file it finds every test that imports it, directly or
// through other files (a regex import graph over the tracked sources, so
// relative imports and `new URL("…", import.meta.url)` count; imports of a
// built package such as `@apet97/clockify115-sdk` from cli/ or mcp/ do not),
// runs those tests with their package's runner, type-checks each touched
// package incrementally, and runs the cheap checks the changed paths select.
//
// It is the edit loop, not the push gate: `npm run verify:full` stays the
// pre-push check. `--dry-run` prints the plan without running it.
import { spawnSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = join(ROOT, "node_modules/.cache/verify-quick");

// ---- repository configuration -------------------------------------------
const tsc = (pkg, project) => ({
    label: `type-check ${pkg}/${project}`,
    cwd: pkg,
    cmd: "npx",
    args: ["tsc", "-p", project, "--noEmit", "--incremental", "--tsBuildInfoFile",
        join(CACHE, `${pkg}-${project.replace(/[^\w]/g, "_")}.tsbuildinfo`)],
});
const vitestUnit = (pkg, typecheck) => ({
    name: pkg,
    owns: f => f.startsWith(pkg + "/"),
    isTest: f => f.startsWith(pkg + "/tests/") && /\.test\.ts$/.test(f),
    run: tests => ({ label: `vitest ${pkg} (${tests.length} files)`, cwd: pkg, cmd: "npx",
        args: ["vitest", "run", "--reporter=dot", ...tests.map(t => relative(pkg, t))] }),
    typecheck: typecheck.map(p => tsc(pkg, p)),
});
const UNITS = [
    vitestUnit("wrapper", ["tsconfig.json"]),
    vitestUnit("cli", ["tsconfig.json"]),
    vitestUnit("mcp", ["tsconfig.json", "tsconfig.app.json"]),
    {
        name: "testkit",
        owns: f => f.startsWith("testkit/"),
        isTest: f => /^testkit\/test\/.*\.test\.mjs$/.test(f),
        run: tests => nodeTest("testkit", tests),
        typecheck: [tsc("testkit", "tsconfig.json")],
    },
    {
        name: "scripts",
        owns: () => true,
        isTest: f => /\.test\.mjs$/.test(f) && !f.startsWith("testkit/"),
        run: tests => nodeTest("scripts", tests),
        typecheck: [],
    },
];
// Cheap checks selected by path. Each runs at most once.
const CHECKS = [
    { when: f => /^(spec\/(model|corrected)|scripts\/(model|spec|generate)\/)/.test(f) || f === "docs/api-behavior.md" || f.startsWith("wrapper/generated/"),
        label: "model:check", cmd: "npm", args: ["run", "--silent", "model:check"] },
    { when: f => /^(spec\/(model|corrected)|scripts\/(model|spec|generate)\/)/.test(f) || f.startsWith("wrapper/generated/") || f === "docs/api-behavior.md",
        label: "model:drift", cmd: "npm", args: ["run", "--silent", "model:drift"] },
    { when: f => f.startsWith("spec/corrected/") || f === "scripts/generate-sdk-from-openapi.mjs" || f.startsWith("wrapper/src/"),
        label: "sdk-codegen-drift", cmd: "node", args: ["scripts/generate-sdk-from-openapi.mjs", "--check"] },
    { when: f => /\.md$/.test(f) && !f.startsWith("spec/evidence/"),
        label: "doc links", cmd: "node", args: ["scripts/check-doc-links.mjs"] },
    { when: f => /\.md$/.test(f) || f.startsWith("scripts/generate-llms") || f === "llms.txt",
        label: "llms drift", cmd: "node", args: ["scripts/generate-llms.mjs", "--check"] },
    { when: f => /(^|\/)README\.md$/.test(f) || f.startsWith("scripts/update-readme-tables"),
        label: "readme tables drift", cmd: "node", args: ["scripts/update-readme-tables.mjs", "--check"] },
];
function nodeTest(name, tests) {
    const tsx = tests.some(t => /from\s+["'][^"']+\.ts["']|--import tsx|\btsx\b/.test(readFileSync(join(ROOT, t), "utf8")));
    return { label: `node --test ${name} (${tests.length} files)`, cwd: ".", cmd: "node",
        args: [...(tsx ? ["--import", "tsx"] : []), "--test", "--test-reporter=dot", ...tests] };
}
// --------------------------------------------------------------------------

const SOURCE = /\.(m|c)?(j|t)sx?$/;
const IGNORE = /(^|\/)(node_modules|dist|coverage|output)\//;
const git = (...args) => {
    const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.split("\n").filter(Boolean);
};

function changedFiles(argv) {
    const sep = argv.indexOf("--");
    if (sep >= 0 && argv.length > sep + 1) return argv.slice(sep + 1).map(f => relative(ROOT, resolve(f)));
    const base = argv.includes("--base") ? argv[argv.indexOf("--base") + 1] : "HEAD";
    return [...new Set([...git("diff", "--name-only", base), ...git("ls-files", "--others", "--exclude-standard")])];
}

// Reverse import graph: file -> files that import it.
function importers() {
    const all = git("ls-files", "--cached", "--others", "--exclude-standard").filter(f => !IGNORE.test(f));
    const files = all.filter(f => SOURCE.test(f));
    const known = new Set(all);
    const resolveSpec = (from, spec) => {
        if (!spec.startsWith(".")) return null;
        const base = posix.normalize(posix.join(posix.dirname(from), spec));
        const stem = base.replace(/\.(m|c)?js$/, "");
        for (const c of [base, stem + ".ts", stem + ".mts", stem + ".tsx", base + ".ts", base + ".mjs", base + ".js",
            base + "/index.ts", base + "/index.mjs", base + "/index.js"]) if (known.has(c)) return c;
        return null;
    };
    const rev = new Map();
    const pattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|new URL\(\s*)["'`]([^"'`\n]+)["'`]/g;
    for (const f of files) {
        let text;
        try { text = readFileSync(join(ROOT, f), "utf8"); } catch { continue; }
        for (const m of text.matchAll(pattern)) {
            const target = resolveSpec(f, m[1]);
            if (!target || target === f) continue;
            if (!rev.has(target)) rev.set(target, new Set());
            rev.get(target).add(f);
        }
    }
    return rev;
}

// Breadth-first over importers. Tests within `depth` hops of a changed file
// are selected; a barrel such as wrapper/index.ts makes nearly every test a
// distant importer, so the rest are only counted unless --deep is given.
function affectedTests(changed, rev, depth) {
    const dist = new Map(changed.map(f => [f, 0])), queue = [...changed];
    while (queue.length) {
        const f = queue.shift(), d = dist.get(f);
        for (const by of rev.get(f) ?? []) if (!dist.has(by)) { dist.set(by, d + 1); queue.push(by); }
    }
    const live = [...dist].filter(([f]) => existsSync(join(ROOT, f)));
    return { near: live.filter(([, d]) => d <= depth).map(([f]) => f), far: live.filter(([, d]) => d > depth).map(([f]) => f) };
}

function plan(changed, deep) {
    const rev = importers();
    const { near: reach, far } = affectedTests(changed, rev, deep ? Infinity : 2);
    const farTests = far.filter(f => UNITS.some(u => u.isTest(f)));
    if (farTests.length) console.log(`verify:quick: ${farTests.length} more test file(s) reach the change only through re-exports; --deep runs them, verify:full always does`);
    const steps = [], touched = new Set();
    for (const unit of UNITS) {
        const tests = reach.filter(f => unit.isTest(f) && !UNITS.slice(0, UNITS.indexOf(unit)).some(u => u.isTest(f)));
        if (tests.length) steps.push({ ...unit.run(tests.sort()), kind: "test" });
    }
    for (const f of changed) {
        const unit = UNITS.find(u => u.name !== "scripts" && u.owns(f));
        if (unit && /\.(m|c)?tsx?$|\.mjs$/.test(f)) touched.add(unit);
    }
    for (const unit of touched) for (const t of unit.typecheck) steps.push({ ...t, kind: "type-check" });
    for (const check of CHECKS) if (changed.some(check.when)) steps.push({ label: check.label, cwd: ".", cmd: check.cmd, args: check.args, kind: "check" });
    return steps;
}

function runStep(step) {
    return new Promise(done => {
        const started = Date.now();
        const child = spawn(step.cmd, step.args, { cwd: join(ROOT, step.cwd), env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "", FORCE_COLOR: "0" } });
        let out = "";
        child.stdout.on("data", d => { out += d; });
        child.stderr.on("data", d => { out += d; });
        child.on("close", code => done({ step, code, out, seconds: (Date.now() - started) / 1000 }));
    });
}

const argv = process.argv.slice(2);
const started = Date.now();
const changed = changedFiles(argv).filter(f => !IGNORE.test(f));
if (!changed.length) { console.log("verify:quick: no changed files"); process.exit(0); }
const steps = plan(changed, argv.includes("--deep"));
console.log(`verify:quick: ${changed.length} changed file(s): ${changed.slice(0, 8).join(", ")}${changed.length > 8 ? ", …" : ""}`);
for (const s of steps) console.log(`  - ${s.label}${s.kind === "test" ? ": " + s.args.filter(a => /test/.test(a) && !a.startsWith("-")).slice(0, 6).join(" ") : ""}`);
if (!steps.length) console.log("  (nothing selected: no test imports these files and no check covers them)");
if (argv.includes("--dry-run")) process.exit(0);
mkdirSync(CACHE, { recursive: true });
// Tests and type-checks run concurrently; vitest and node --test parallelise inside.
const results = await Promise.all(steps.map(runStep));
let failed = 0;
for (const r of results) {
    const ok = r.code === 0;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${r.step.label} (${r.seconds.toFixed(1)}s)`);
    if (!ok) console.log(r.out.split("\n").slice(-60).join("\n"));
}
console.log(`verify:quick: ${failed ? failed + " failed" : "OK"} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
process.exit(failed ? 1 : 0);
