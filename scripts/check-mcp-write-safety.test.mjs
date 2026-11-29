// Proves check-mcp-write-safety.mjs's own annotation checks are real: it
// must pass on the unmodified manifest and fail when a manifest is mutated
// to forget a destructiveHint or carry inconsistent risk metadata.
//
// Points MCP_WRITE_SAFETY_MANIFEST at a mutated copy instead of rewriting the
// tracked docs/mcp-tool-manifest.json in place: the previous version wrote
// the real file and restored it with a `writeFileSync` safety net, but a
// crash or SIGINT before that ran left a dirty tracked file, which docs-
// drift's `git diff --check` / generated-edit-check would then red for the
// wrong reason. check-mcp-write-safety.mjs already honors
// MCP_WRITE_SAFETY_MANIFEST as an override (repo-relative only --
// safeRelativePath rejects absolute paths and `..` traversal), resolved
// against the real repo root via import.meta.url regardless of cwd. Writing
// the mutated fixture into scripts/live/.manifest-work/ (already gitignored
// as "local scratch only") means a crash leaves only an untracked file no
// git-diff gate reds on.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = path.join(root, "scripts/check-mcp-write-safety.mjs");
const originalManifest = readFileSync(path.join(root, "docs/mcp-tool-manifest.json"), "utf8");

const workDir = "scripts/live/.manifest-work";
const fixtureRelPath = `${workDir}/write-safety-test-manifest.json`;
const fixtureAbsPath = path.join(root, fixtureRelPath);
mkdirSync(path.join(root, workDir), { recursive: true });

after(() => {
    rmSync(fixtureAbsPath, { force: true });
});

function runGate(manifest) {
    writeFileSync(fixtureAbsPath, `${JSON.stringify(manifest, null, 2)}\n`);
    return spawnSync(process.execPath, [scriptPath], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, MCP_WRITE_SAFETY_MANIFEST: fixtureRelPath },
    });
}

test("gate passes on the unmodified repo manifest (via the override path)", () => {
    const result = runGate(JSON.parse(originalManifest));
    assert.equal(
        result.status,
        0,
        `expected exit 0, got ${result.status}\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
    );
});

test("gate fails a _delete tool that forgot destructiveHint:true", () => {
    const manifest = JSON.parse(originalManifest);
    manifest.tools.push({
        name: "clockify_zzz_delete",
        title: "Forgotten destructive tool",
        group: "domain",
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
        destructiveHint: false,
    });
    const result = runGate(manifest);
    assert.notEqual(
        result.status,
        0,
        "expected the gate to FAIL on a forgotten destructiveHint annotation",
    );
    assert.match(result.stderr, /clockify_zzz_delete: must publish risk destructive/);
});

test("gate derives counts from the manifest instead of a hand-typed copy", () => {
    // Before 2026-08-09 the counts lived in docs/mcp-write-safety-contract.json
    // and every tool addition hand-moved them in lockstep. A consistently
    // changed manifest (one read tool removed, summary recounted) must now
    // pass: the manifest is the count source, and exactness is anchored in
    // mcp/tests. This test fails against the old hand-copy design.
    const manifest = JSON.parse(originalManifest);
    const index = manifest.tools.findIndex((entry) => entry.risk === "read");
    const [removed] = manifest.tools.splice(index, 1);
    manifest.summary.totalTools -= 1;
    manifest.summary.riskDistribution.read -= 1;
    if (removed.group === "workflow") manifest.summary.workflowTools -= 1;
    else manifest.summary.domainTools -= 1;
    const result = runGate(manifest);
    assert.equal(
        result.status,
        0,
        `expected the gate to follow the manifest, got ${result.status}\nSTDERR:\n${result.stderr}`,
    );
});

test("gate fails when the manifest summary disagrees with its own tool rows", () => {
    const manifest = JSON.parse(originalManifest);
    manifest.summary.guardedTools += 1;
    const result = runGate(manifest);
    assert.notEqual(result.status, 0, "expected the gate to reject a padded summary count");
    assert.match(result.stderr, /guardedTools/);
});

test("gate fails when runtime risk metadata is missing or inconsistent", () => {
    const manifest = JSON.parse(originalManifest);
    const tool = manifest.tools.find((entry) => entry.name === "clockify_approvals_list");
    tool.risk = "routine_write";
    tool.confirmation = "preview_token";
    const result = runGate(manifest);
    assert.notEqual(result.status, 0, "expected the gate to reject inconsistent risk metadata");
    assert.match(result.stderr, /clockify_approvals_list/);
    assert.match(result.stderr, /risk|confirmation/i);
});

test("gate refuses a destructive or open-world hint on an unguarded tool", () => {
    // Hints are raise-only, and only for confirmation-guarded tools
    // (TOOL_HINT_ESCALATIONS): an unguarded tool claiming destructiveHint
    // would advertise a destructive effect with no preview/confirm step.
    for (const key of ["destructiveHint", "openWorldHint"]) {
        const manifest = JSON.parse(originalManifest);
        const tool = manifest.tools.find((entry) => entry.risk === "routine_write");
        tool.annotations[key] = true;
        if (key === "destructiveHint") {
            tool.destructiveHint = true;
            manifest.summary.destructiveTools += 1;
        }
        const result = runGate(manifest);
        assert.notEqual(result.status, 0, `expected the gate to reject an unguarded ${key}`);
        assert.match(result.stderr, new RegExp(`${tool.name}: ${key}:true requires a confirmation-guarded risk`));
    }
});

test("gate refuses lowering a risk-derived hint", () => {
    const manifest = JSON.parse(originalManifest);
    const tool = manifest.tools.find((entry) => entry.risk === "external_side_effect");
    tool.annotations.openWorldHint = false;
    const result = runGate(manifest);
    assert.notEqual(result.status, 0, "expected the gate to reject a lowered openWorldHint");
    assert.match(result.stderr, new RegExp(`${tool.name}: openWorldHint must be true`));
});

test("only a reviewed executor may delegate confirmation or expose open-world execution", () => {
    for (const [name, mutate] of [
        ["clockify_tools_write", tool => { tool.annotations.openWorldHint = false; }],
        ["clockify_tools_read", tool => { tool.confirmation = "none"; }],
        ["clockify_tags_delete", tool => { tool.confirmation = "target"; }],
    ]) {
        const manifest = JSON.parse(originalManifest);
        mutate(manifest.tools.find(tool => tool.name === name));
        const result = runGate(manifest);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, new RegExp(name));
    }
});
