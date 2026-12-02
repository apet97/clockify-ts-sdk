import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

test("checks one distinct coverage summary for each package", t => {
    const root = mkdtempSync(path.join(tmpdir(), "coverage-floor-"));
    t.after(() => rmSync(root, { recursive: true }));
    const manifest = JSON.parse(readFileSync(new URL("../scripts/contracts/coverage-contract.json", import.meta.url)));
    mkdirSync(path.join(root, "scripts"));
    mkdirSync(path.join(root, "scripts/contracts"));
    const script = path.join(root, "scripts/check-coverage-floor.mjs");
    copyFileSync(new URL("./check-coverage-floor.mjs", import.meta.url), script);
    for (const pkg of manifest.packages) {
        const dest = path.join(root, pkg.summary);
        mkdirSync(path.dirname(dest), { recursive: true });
        const total = Object.fromEntries(Object.keys(pkg.floors).map(key => [key, { pct: 100 }]));
        writeFileSync(dest, JSON.stringify({ total }));
    }
    const check = (packages, args = []) => {
        writeFileSync(path.join(root, "scripts/contracts/coverage-contract.json"), JSON.stringify({ ...manifest, packages }));
        return spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
    };
    assert.equal(check(manifest.packages).status, 0);
    const summary = path.join(root, manifest.packages[1].summary);
    const valid = readFileSync(summary);
    const { lines, ...threeMetrics } = JSON.parse(valid).total;
    for (const [evidence, problem] of [
        ["null", /cli\.summary: .* must contain a JSON object/],
        ["[]", /cli\.summary: .* must contain a JSON object/],
        ["100", /cli\.summary: .* must contain a JSON object/],
        ["{", /cli\.summary: invalid JSON/],
        ["{}", /cli\.lines: coverage summary missing/],
        ['{"total":null}', /cli\.lines: coverage summary missing/],
        [JSON.stringify({ total: threeMetrics }), /cli\.lines: coverage summary missing/],
        [JSON.stringify({ total: { ...threeMetrics, lines: { pct: "100" } } }), /cli\.lines: coverage summary missing/],
        [JSON.stringify({ total: { ...threeMetrics, lines: { pct: 0 } } }), /cli\.lines: measured 0\.00% is below/],
    ]) {
        writeFileSync(summary, evidence);
        const result = check(manifest.packages);
        assert.equal(result.status, 1, `${evidence}: ${result.stdout}`);
        assert.match(result.stderr, problem);
        assert.doesNotMatch(result.stderr, /wrapper\.|mcp\./);
        assert.equal(result.stdout, "");
    }
    writeFileSync(summary, valid);
    writeFileSync(path.join(root, "scripts/contracts/coverage-contract.json"), "null");
    const noContract = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
    assert.equal(noContract.status, 1, noContract.stdout);
    assert.match(noContract.stderr, /contract: .* must contain a JSON object/);
    assert.match(check(manifest.packages).stdout, /passed \(wrapper, cli, mcp; 4 metrics each\)/);
    const duplicate = check(manifest.packages.map(() => manifest.packages[0]));
    assert.equal(duplicate.status, 1, duplicate.stdout);
    const wrongPath = check(manifest.packages.map(pkg => ({ ...pkg, summary: manifest.packages[0].summary })));
    assert.equal(wrongPath.status, 1, wrongPath.stdout);
});

test("--package checks only that package's summary, as each CI test leg does", t => {
    const root = mkdtempSync(path.join(tmpdir(), "coverage-floor-package-"));
    t.after(() => rmSync(root, { recursive: true }));
    const manifest = JSON.parse(readFileSync(new URL("../scripts/contracts/coverage-contract.json", import.meta.url)));
    mkdirSync(path.join(root, "scripts/contracts"), { recursive: true });
    writeFileSync(path.join(root, "scripts/contracts/coverage-contract.json"), JSON.stringify(manifest));
    const script = path.join(root, "scripts/check-coverage-floor.mjs");
    copyFileSync(new URL("./check-coverage-floor.mjs", import.meta.url), script);
    const cli = manifest.packages.find(pkg => pkg.id === "cli");
    const summary = path.join(root, cli.summary);
    mkdirSync(path.dirname(summary), { recursive: true });
    const writeSummary = pct => writeFileSync(summary, JSON.stringify({ total: Object.fromEntries(Object.keys(cli.floors).map(key => [key, { pct }])) }));
    const run = args => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });

    writeSummary(100);
    const only = run(["--package", "cli"]);
    assert.equal(only.status, 0, only.stderr);
    assert.match(only.stdout, /passed \(cli; 4 metrics each\)/);
    const all = run([]);
    assert.equal(all.status, 1, all.stdout);
    assert.match(all.stderr, /wrapper\.summary: missing file/);

    writeSummary(0);
    const below = run(["--package", "cli"]);
    assert.equal(below.status, 1, below.stdout);
    assert.match(below.stderr, /cli\.lines: measured 0\.00% is below/);

    const unknown = run(["--package", "docs"]);
    assert.equal(unknown.status, 1, unknown.stdout);
    assert.match(unknown.stderr, /--package: must be one of wrapper, cli, mcp/);
});
