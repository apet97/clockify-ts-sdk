import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// A checkout path with a space is percent-encoded in import.meta.url, so a `file://${argv[1]}` entry check never
// matched and the script exited 0 having checked nothing.
for (const [script, inputs, passed] of [
    ["check-container-hardening.mjs",
        ["deploy/mcp-remote/compose.yaml", "deploy/mcp-remote/oauth/compose.yaml", "mcp/Dockerfile.remote"],
        "container hardening contract passed"],
    ["check-pagination-coverage.mjs",
        ["wrapper/iter.ts", "spec/surface/sdk-operation-naming-classifications.json",
            "spec/corrected/clockify.corrected.openapi.yaml"],
        "pagination-coverage passed"],
]) {
    test(`${script} checks from a checkout path with a space`, (t) => {
        const parent = mkdtempSync(path.join(tmpdir(), "spaced checkout-"));
        t.after(() => rmSync(parent, { recursive: true, force: true }));
        const copy = path.join(parent, "clockify ts sdk");
        for (const file of [`scripts/${script}`, ...inputs]) {
            mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
            cpSync(path.join(root, file), path.join(copy, file));
        }
        symlinkSync(path.join(root, "node_modules"), path.join(copy, "node_modules"), "junction");
        const output = execFileSync(process.execPath, [path.join(copy, "scripts", script)], { encoding: "utf8" });
        assert.match(output, new RegExp(passed));
    });
}
