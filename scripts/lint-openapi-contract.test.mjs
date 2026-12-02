import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const COVERAGE = "scripts/contracts/operation-coverage-contract.json";
const INVENTORY = "spec/surface/openapi-operations.json";
const SCRIPT = "scripts/lint-openapi-contract.mjs";

function lint(file, edit) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openapi-lint-"));
    try {
        for (const copied of [COVERAGE, INVENTORY, SCRIPT]) fs.cpSync(path.join(root, copied), path.join(dir, copied));
        // Link the rest of the repository the script reads, next to the copies it edits.
        const linkMissing = (rel) => {
            for (const entry of fs.readdirSync(path.join(root, rel))) {
                const target = path.join(rel, entry);
                if (fs.existsSync(path.join(dir, target))) continue;
                fs.symlinkSync(path.join(root, target), path.join(dir, target));
            }
        };
        for (const rel of ["spec/surface", "spec", "scripts/contracts", "scripts"]) linkMissing(rel);
        const value = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
        edit(value);
        fs.writeFileSync(path.join(dir, file), JSON.stringify(value));
        return spawnSync(process.execPath, [path.join(dir, SCRIPT)], { encoding: "utf8" });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const paged = ({ operations }) => operations.find(({ parameters }) => parameters.some(({ name }) => name === "page-size"));

test("the committed inventory passes", () => {
    const { status, stderr } = lint(INVENTORY, () => {});
    assert.equal(status, 0, stderr);
});

for (const [name, file, edit, message] of [
    [
        "a page size without a page number",
        INVENTORY,
        (inventory) => { paged(inventory).parameters = [{ name: "page-size" }]; },
        /pagination must include both page and page-size/,
    ],
    [
        "an operation that lost its SDK name",
        INVENTORY,
        ({ operations }) => { Object.assign(operations.find(({ sdkMethod }) => sdkMethod), { sdkGroup: null, sdkMethod: null }); },
        /expected exactly \d+ explicitly named SDK operations, got \d+/,
    ],
    [
        "a removed operation",
        INVENTORY,
        (inventory) => { inventory.operationCount -= 1; },
        /expected \d+ operations, got \d+/,
    ],
    [
        "a missing operation count",
        COVERAGE,
        ({ thresholds }) => { delete thresholds.operations; },
        /thresholds\.operations\.value must be an integer/,
    ],
    [
        "a missing count of named operations",
        COVERAGE,
        ({ thresholds }) => { delete thresholds.sdkExplicitlyNamed; },
        /thresholds\.sdkExplicitlyNamed\.value must be an integer/,
    ],
]) {
    test(`${name} fails`, () => {
        const { status, stderr } = lint(file, edit);
        assert.equal(status, 1);
        assert.match(stderr, message);
    });
}
