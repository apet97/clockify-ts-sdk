import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { checkManifest } from "./check-mcp-write-safety.mjs";

const originalManifest = readFileSync(new URL("../spec/surface/mcp-tool-manifest.json", import.meta.url), "utf8");

test("gate passes on the unmodified repo manifest", () => {
    assert.deepEqual(checkManifest(JSON.parse(originalManifest)), []);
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
    assert.match(checkManifest(manifest).join("\n"), /clockify_zzz_delete: must publish risk destructive/);
});

test("gate derives counts from the manifest instead of a hand-typed copy", () => {
    const manifest = JSON.parse(originalManifest);
    const index = manifest.tools.findIndex((entry) => entry.risk === "read");
    const [removed] = manifest.tools.splice(index, 1);
    manifest.summary.totalTools -= 1;
    manifest.summary.riskDistribution.read -= 1;
    if (removed.group === "workflow") manifest.summary.workflowTools -= 1;
    else manifest.summary.domainTools -= 1;
    assert.deepEqual(checkManifest(manifest), []);
});

test("gate fails when the manifest summary disagrees with its own tool rows", () => {
    const manifest = JSON.parse(originalManifest);
    manifest.summary.guardedTools += 1;
    assert.match(checkManifest(manifest).join("\n"), /guardedTools/);
});

test("gate fails when runtime risk metadata is missing or inconsistent", () => {
    const manifest = JSON.parse(originalManifest);
    const tool = manifest.tools.find((entry) => entry.name === "clockify_approvals_list");
    tool.risk = "routine_write";
    tool.confirmation = "preview_token";
    assert.match(checkManifest(manifest).join("\n"), /clockify_approvals_list: risk routine_write requires confirmation none/);
});

test("gate refuses a destructive or open-world hint on an unguarded tool", () => {
    for (const key of ["destructiveHint", "openWorldHint"]) {
        const manifest = JSON.parse(originalManifest);
        const tool = manifest.tools.find((entry) => entry.risk === "routine_write");
        tool.annotations[key] = true;
        if (key === "destructiveHint") {
            tool.destructiveHint = true;
            manifest.summary.destructiveTools += 1;
        }
        assert.match(checkManifest(manifest).join("\n"), new RegExp(`${tool.name}: ${key}:true requires a confirmation-guarded risk`));
    }
});

test("gate refuses lowering a risk-derived hint", () => {
    const manifest = JSON.parse(originalManifest);
    const tool = manifest.tools.find((entry) => entry.risk === "external_side_effect");
    tool.annotations.openWorldHint = false;
    assert.match(checkManifest(manifest).join("\n"), new RegExp(`${tool.name}: openWorldHint must be true`));
});

test("only a reviewed executor may delegate confirmation or expose open-world execution", () => {
    for (const [name, mutate] of [
        ["clockify_tools_write", tool => { tool.annotations.openWorldHint = false; }],
        ["clockify_tools_read", tool => { tool.confirmation = "none"; }],
        ["clockify_tags_delete", tool => { tool.confirmation = "target"; }],
    ]) {
        const manifest = JSON.parse(originalManifest);
        mutate(manifest.tools.find(tool => tool.name === name));
        assert.match(checkManifest(manifest).join("\n"), new RegExp(name));
    }
});

for (const [name, change, expected] of [
    ["a repeated tool", (tools) => tools.push(tools[0]), "duplicate tool registration"],
    ["a write that is read-only", (tools) => { tools.find(({ risk }) => risk === "routine_write").annotations.readOnlyHint = true; }, "readOnlyHint must be false"],
    ["an executor with another risk", (tools) => { tools.find(({ name }) => name === "clockify_tools_write").risk = "privileged"; }, "clockify_tools_write: invalid delegating executor risk or hints"],
    ["an unknown risk", (tools) => { tools[0].risk = "harmless"; }, "invalid or missing risk \"harmless\""],
    ["a top-level destructive hint that differs from the annotation", (tools) => { tools[0].destructiveHint = !tools[0].annotations.destructiveHint; }, "destructiveHint must equal annotations.destructiveHint"],
    ["an idempotent hint that is not a boolean", (tools) => { tools[0].annotations.idempotentHint = "yes"; }, "idempotentHint must be a boolean"],
    ["another schema version", (tools, manifest) => { manifest.schemaVersion = 3; }, "schemaVersion: must be 2"],
    ["an empty tool list", (tools) => { tools.splice(0); }, "tools: must not be empty"],
]) {
    test(`gate refuses ${name}`, () => {
        const manifest = JSON.parse(originalManifest);
        change(manifest.tools, manifest);
        assert.match(checkManifest(manifest).join("\n"), new RegExp(expected));
    });
}
