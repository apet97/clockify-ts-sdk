import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
/** The lines of the plan for these changed files. */
const plan = async (...args) => (await promisify(execFile)(process.execPath, ["scripts/verify-quick.mjs", "--dry-run", ...args], { cwd: root })).stdout.split("\n");
const has = (lines, text) => assert.ok(lines.some(line => line.includes(text)), text + " is not in the plan:\n" + lines.join("\n"));

test("a recording selects the checks that read it, and the replay of this recording only", async () => {
    const recordings = "spec/evidence/recordings/";
    const lines = await plan("--", recordings + "live-settings-billable.json", recordings + "deleted.json");
    for (const check of ["scripts/model/register.mjs --check", "scripts/model/role-matrix.mjs", "scripts/model/measured-refusals.mjs"]) has(lines, check);
    assert.ok(lines.some(line => line.endsWith("scripts/twin/live-agreement.mjs --check live-settings-billable.json")), lines.join("\n"));
    const sample = await plan("--", "spec/evidence/samples/" + "write-refusals-repeat-people.json");
    has(sample, "scripts/model/measured-refusals.mjs");
    assert.ok(!sample.some(line => line.includes("live-agreement")));
});

test("a rule of the twin selects each testkit test that reaches it, as --deep does", async () => {
    assert.ok(existsSync(root + "testkit/emulator-timeoff.mjs"));
    const [quick, deep] = await Promise.all([plan("--", "testkit/emulator-timeoff.mjs"), plan("--deep", "--", "testkit/emulator-timeoff.mjs")]);
    const tests = lines => /node --test testkit \((\d+) files\)/.exec(lines.join("\n"))?.[1];
    assert.ok(Number(tests(deep)) > 40);
    assert.equal(tests(quick), tests(deep));
});

test("a changed file selects the gate that fails on it", async () => {
    const gates = { "mcp/src/tools/projects.ts": "scripts/check-mcp-schema-parity.mjs", "wrapper/bulk.ts": "formal/verify.mjs --pins",
        "spec/corrected/local-spec-provenance.json": "scripts/lint-openapi-contract.mjs", "cli/src/interrupts.ts": "scripts/check-changelog-entry.mjs",
        "spec/evidence/live-agreement.json": "scripts/twin/live-agreement.mjs --check", "docs/api-behavior.md": "scripts/generate/docs-claims.test.mjs" };
    await Promise.all(Object.entries(gates).map(async ([file, gate]) => {
        assert.ok(existsSync(root + file), file);
        has(await plan("--", file), gate);
    }));
});
