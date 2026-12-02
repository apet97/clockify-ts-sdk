import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runProcess } from "./lib/run-process.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const guard = path.join(root, "scripts", "check-no-generated-edits.mjs");
const PROBE = "\n// __generated_edit_guard_probe__\n";

// A failing codegen check leaves its temporary tree behind, so each guard run gets its own TMPDIR, removed after it.
async function runGuard(env = {}, trees = []) {
    const { CLOCKIFY_ALLOW_GENERATED_DIFF: _ignored, ...clean } = process.env;
    const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), "generated-edit-guard-tmp-"));
    try {
        return await runProcess("node", [guard, ...trees], {
            cwd: root,
            env: { ...clean, TMPDIR: tmpdir, ...env },
        });
    } finally {
        fs.rmSync(tmpdir, { recursive: true, force: true });
    }
}

// A probe goes into copies of the two trees, so a killed run or a parallel reader never meets it in the real ones.
async function withStagedTrees(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "generated-edit-guard-"));
    try {
        const generated = path.join(dir, "ts-sdk");
        const synced = path.join(dir, "src");
        fs.cpSync(path.join(root, "output", "ts-sdk"), generated, { recursive: true });
        fs.cpSync(path.join(root, "wrapper", "src"), synced, { recursive: true });
        return await fn({ generated, synced }, ["--generated", generated, "--synced", synced]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function pickTsFile(dir) {
    const stack = [dir];
    while (stack.length > 0) {
        const current = stack.pop();
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            if (entry.name === "node_modules" || entry.name === ".git") continue;
            const absolute = path.join(current, entry.name);
            if (entry.isDirectory()) stack.push(absolute);
            else if (entry.isFile() && absolute.endsWith(".ts")) return absolute;
        }
    }
    return undefined;
}

describe("generated edit guard", { concurrency: true }, () => {
    test("clean generated trees pass the guard", async () => {
        if (!fs.existsSync(path.join(root, "output", "ts-sdk"))) return;
        if (process.env.CLOCKIFY_ALLOW_GENERATED_DIFF === "1") {
            const result = await runGuard({ CLOCKIFY_ALLOW_GENERATED_DIFF: "1" });
            assert.equal(result.status, 0, result.stdout + result.stderr);
            assert.match(result.stdout, /generated edit guard bypassed by CLOCKIFY_ALLOW_GENERATED_DIFF=1/);
            return;
        }
        const result = await runGuard();
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.match(result.stdout, /no guarded generated\/snapshot edits detected/);
    });

    test("a hand-edit to gitignored output/ts-sdk is flagged", async () => {
        if (!fs.existsSync(path.join(root, "output", "ts-sdk"))) return;
        await withStagedTrees(async ({ generated }, trees) => {
            const target = pickTsFile(generated);
            assert.ok(target, "expected at least one generated .ts file");
            fs.appendFileSync(target, PROBE);
            const result = await runGuard({}, trees);
            assert.equal(result.status, 1, result.stdout + result.stderr);
            assert.match(result.stderr, /Generated or snapshot surfaces changed:/);
            assert.match(result.stderr, /output\/ts-sdk\/ diverges from a fresh codegen/);
        });
    });

    test("a hand-edit to gitignored wrapper/src is flagged", async () => {
        if (!fs.existsSync(path.join(root, "wrapper", "src")) || !fs.existsSync(path.join(root, "output", "ts-sdk"))) return;
        await withStagedTrees(async ({ synced }, trees) => {
            const target = pickTsFile(synced);
            assert.ok(target, "expected at least one synced .ts file");
            fs.appendFileSync(target, PROBE);
            const result = await runGuard({}, trees);
            assert.equal(result.status, 1, result.stdout + result.stderr);
            assert.match(result.stderr, /Generated or snapshot surfaces changed:/);
            assert.match(result.stderr, /wrapper\/src\/ diverges from output\/ts-sdk\//);
        });
    });

    test("the documented bypass suppresses the guard only when explicitly set to 1", async () => {
        if (!fs.existsSync(path.join(root, "output", "ts-sdk"))) return;
        await withStagedTrees(async ({ generated }, trees) => {
            const target = pickTsFile(generated);
            assert.ok(target, "expected at least one generated .ts file");
            fs.appendFileSync(target, PROBE);

            const values = ["1", "true", "0", ""];
            const [bypassed, ...honored] = await Promise.all(values.map((value) => runGuard({ CLOCKIFY_ALLOW_GENERATED_DIFF: value }, trees)));
            assert.equal(bypassed.status, 0, bypassed.stdout + bypassed.stderr);
            assert.match(bypassed.stdout, /generated edit guard bypassed by CLOCKIFY_ALLOW_GENERATED_DIFF=1/);

            honored.forEach((result, index) => {
                assert.equal(result.status, 1, `bypass wrongly honored for ${JSON.stringify(values[index + 1])}`);
            });
        });
    });
});
