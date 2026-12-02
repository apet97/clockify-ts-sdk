import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const peer = { "@apet97/clockify115-sdk": "^2.0.0" };

function stage(edit = () => {}) {
    const files = {
        "spec/surface/version-policy.json": {
            versionConsistency: {
                packages: [
                    { id: "wrapper", manifest: "wrapper/package.json", changelog: "wrapper/CHANGELOG.md" },
                    { id: "mcp", manifest: "mcp/package.json", changelog: "mcp/CHANGELOG.md", peerDependencies: peer, additionalVersionManifests: ["mcp/manifest.json"] },
                ],
            },
        },
        "wrapper/package.json": { version: "2.1.0" },
        "wrapper/CHANGELOG.md": "## [Unreleased]\n\n## [2.1.0] — 2026-01-01\n",
        "mcp/package.json": { version: "3.0.0", peerDependencies: { ...peer } },
        "mcp/manifest.json": { version: "3.0.0" },
        "mcp/CHANGELOG.md": "## [Unreleased]\n\n## [3.0.0] — 2026-01-01\n\n## [2.0.0] — 2025-01-01\n",
    };
    edit(files);
    const dir = mkdtempSync(path.join(os.tmpdir(), "version-consistency-"));
    mkdirSync(path.join(dir, "scripts"));
    copyFileSync(path.join(root, "scripts/check-version-consistency.mjs"), path.join(dir, "scripts/check.mjs"));
    for (const [file, value] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        writeFileSync(path.join(dir, file), typeof value === "string" ? value : JSON.stringify(value));
    }
    const result = spawnSync(process.execPath, [path.join(dir, "scripts/check.mjs")], { encoding: "utf8" });
    rmSync(dir, { recursive: true, force: true });
    return result;
}

test("passes when versions, changelogs, secondary manifests and peer ranges agree", () => {
    const result = stage();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /wrapper=2\.1\.0, mcp=3\.0\.0/);
});

for (const [name, edit, message] of [
    ["the peer range is missing", (f) => delete f["mcp/package.json"].peerDependencies, /peer dependency @apet97\/clockify115-sdk is missing/],
    ["the peer range is stale", (f) => (f["mcp/package.json"].peerDependencies["@apet97/clockify115-sdk"] = "^1.0.0"), /is \^1\.0\.0, policy requires \^2\.0\.0/],
    ["the secondary manifest is stale", (f) => (f["mcp/manifest.json"].version = "2.0.0"), /mcp\/manifest\.json version 2\.0\.0/],
    ["a bump has no changelog heading", (f) => (f["wrapper/package.json"].version = "2.2.0"), /must be ## \[2\.2\.0\], got ## \[2\.1\.0\]/],
    ["the changelog has no Unreleased heading", (f) => (f["mcp/CHANGELOG.md"] = "## [3.0.0]\n"), /no ## \[Unreleased\] heading/],
]) {
    test(`fails when ${name}`, () => {
        const result = stage(edit);
        assert.equal(result.status, 1);
        assert.match(result.stderr, message);
    });
}
