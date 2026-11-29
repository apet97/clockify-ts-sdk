import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { generatedRequestMatches, syncIssues } from "./sync.mjs";

test("the skill must identify exactly the runner's sync revision", () => {
    for (const skill of ["Sync commit: `cccccccc`", "", "Sync commit: `aaaaaaaa`\nSync commit: `aaaaaaaa`"]) {
        assert.ok(syncIssues(process.cwd(), "aaaaaaaa", skill, []).some(issue => issue.includes("skill")));
    }
});

test("an edit outside the anchors still invalidates the reviewed source", (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "formal-sync-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    const source = path.join(root, "source.ts");
    git("init", "--quiet");
    writeFileSync(source, "function covered() { return 1; }\n");
    git("add", "source.ts");
    // A tree object gives git diff a real baseline without creating a commit.
    const baseline = git("write-tree");
    const check = () => syncIssues(root, baseline, `Sync commit: \`${baseline}\``, ["source.ts"]);
    assert.deepEqual(check(), []);
    writeFileSync(source, "function covered() { return 2; }\n");
    assert.ok(check().some(issue => issue.includes("source.ts")));
    git("add", "source.ts");
    assert.ok(check().some(issue => issue.includes("source.ts")));
    assert.ok(syncIssues(root, "aaaaaaaa", "Sync commit: `aaaaaaaa`", ["source.ts"]).length);
});

test("generated request code between anchors must match the tracked emitter", () => {
    const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
    const source = read("../wrapper/src/core/request.ts");
    const emitter = read("../scripts/sdk-codegen/emitter.mjs");
    assert.equal(generatedRequestMatches(source, emitter), true);
    assert.equal(generatedRequestMatches(source.replace("new URL(String(value))", "new URL(String(value).toLowerCase())"), emitter), false);
});
