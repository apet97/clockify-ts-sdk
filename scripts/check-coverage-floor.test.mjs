import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

test("checks one distinct coverage summary for each package", t => {
    const root = mkdtempSync(path.join(tmpdir(), "coverage-floor-"));
    t.after(() => rmSync(root, { recursive: true }));
    const manifest = JSON.parse(readFileSync(new URL("../docs/coverage-contract.json", import.meta.url)));
    mkdirSync(path.join(root, "scripts"));
    mkdirSync(path.join(root, "docs"));
    const script = path.join(root, "scripts/check-coverage-floor.mjs");
    copyFileSync(new URL("./check-coverage-floor.mjs", import.meta.url), script);
    for (const pkg of manifest.packages) {
        const dest = path.join(root, pkg.summary);
        mkdirSync(path.dirname(dest), { recursive: true });
        const total = Object.fromEntries(Object.keys(pkg.floors).map(key => [key, { pct: 100 }]));
        writeFileSync(dest, JSON.stringify({ total }));
    }
    const check = packages => {
        writeFileSync(path.join(root, "docs/coverage-contract.json"), JSON.stringify({ ...manifest, packages }));
        return spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
    };
    assert.equal(check(manifest.packages).status, 0);
    const duplicate = check(manifest.packages.map(() => manifest.packages[0]));
    assert.equal(duplicate.status, 1, duplicate.stdout);
    const wrongPath = check(manifest.packages.map(pkg => ({ ...pkg, summary: manifest.packages[0].summary })));
    assert.equal(wrongPath.status, 1, wrongPath.stdout);
});
