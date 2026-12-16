import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { firstMissingFragment, generatedRequestMatches, missingCoverageNames, syncIssues } from "./sync.mjs";

test("anchors match distinct ordered source fragments verbatim", () => {
    const source = 'if (message === "Too many requests!") {\n    retry();\n}';
    assert.equal(firstMissingFragment(source, ['"Too many requests!"', "retry();"]), undefined);
    assert.equal(firstMissingFragment(source, ["retry();", "if ("]), "if (");
    assert.equal(firstMissingFragment(source, ["retry();", "retry();"]), "retry();");
    assert.equal(firstMissingFragment(source, ["Too  many requests!"]), "Too  many requests!");
});

test("coverage must name current source symbols and model definitions", () => {
    const source = "async function* iterPages() {\n    oldRead();\n}\nclass Client {\n    async load() {}\n}";
    const model = "Read(n) == n > 0\nNext == Read(1) \\/ OldRead";
    assert.deepEqual(missingCoverageNames(source, "iterPages, load", model, "Read, Next"), []);
    assert.deepEqual(missingCoverageNames(source, "oldRead", model, "OldRead"),
        ["source symbol oldRead", "TLA+ operator OldRead"]);
});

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
    const baseline = git("write-tree");
    const check = (files = ["source.ts"]) => syncIssues(root, baseline, `Sync commit: \`${baseline}\``, files);
    assert.deepEqual(check(), []);
    writeFileSync(source, "function covered() { return 2; }\n");
    assert.ok(check().some(issue => issue.includes("source.ts")));
    git("add", "source.ts");
    assert.ok(check().some(issue => issue.includes("source.ts")));
    writeFileSync(source, "function covered() { return 1; }\n");
    assert.ok(check().some(issue => issue.includes("source.ts")));
    writeFileSync(path.join(root, "new.ts"), "export const added = true;\n");
    assert.ok(check(["new.ts"]).some(issue => issue.includes("new.ts")));
    assert.ok(syncIssues(root, "aaaaaaaa", "Sync commit: `aaaaaaaa`", ["source.ts"]).length);
});

test("generated request code between anchors must match the tracked emitter", () => {
    const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
    const source = read("../wrapper/src/core/request.ts");
    const emitter = read("../scripts/sdk-codegen/emitter.mjs");
    assert.equal(generatedRequestMatches(source, emitter), true);
    for (const changed of [
        source.slice(source.indexOf("import ")),
        source.replace("new URL(String(value))", "new URL(String(value).toLowerCase())"),
        source.replace("bytes > limit", "bytes >= limit"),
        source.trimEnd(),
        source + "\n",
    ]) {
        assert.equal(generatedRequestMatches(changed, emitter), false);
    }
    assert.equal(generatedRequestMatches(source, emitter.replace('"core/request.ts"', '"other.ts"')), false);
    assert.equal(generatedRequestMatches(source, emitter.replace("return String.raw", "return ")), false);
});
