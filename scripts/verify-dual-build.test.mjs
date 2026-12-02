import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { before } from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const copied = [
    "wrapper/dist",
    "wrapper/package.json",
    "wrapper/scripts/verify-dual-build.mjs",
    "spec/surface/sdk-public-api.json",
    "spec/surface/openapi-operations.json",
];

before(() => {
    if (existsSync(path.join(root, "wrapper/dist/esm/index.js")) && existsSync(path.join(root, "wrapper/dist/cjs/index.js"))) return;
    const built = spawnSync("npm", ["run", "build", "-w", "@apet97/clockify115-sdk"], { cwd: root, stdio: "inherit" });
    assert.equal(built.status, 0);
});

function smoke(edit = () => undefined) {
    const fixture = mkdtempSync(path.join(tmpdir(), "verify-dual-build-"));
    try {
        for (const file of copied) cpSync(path.join(root, file), path.join(fixture, file), { recursive: true });
        edit((file, change) => {
            const target = path.join(fixture, file);
            const text = readFileSync(target, "utf8");
            const next = change(text);
            assert.notEqual(next, text, `the edit of ${file} changed nothing`);
            writeFileSync(target, next);
        }, fixture);
        return spawnSync(process.execPath, ["wrapper/scripts/verify-dual-build.mjs"], { cwd: fixture, encoding: "utf8" });
    } finally {
        rmSync(fixture, { recursive: true, force: true });
    }
}

const contract = (change) => (edit) =>
    edit("spec/surface/sdk-public-api.json", (text) => {
        const value = JSON.parse(text);
        change(value);
        return JSON.stringify(value);
    });

test("the real build passes", () => {
    const { status, stdout, stderr } = smoke();
    assert.equal(status, 0, stderr);
    assert.match(stdout, /^Dual-build smoke passed: \d+ entry points and \d+ names, ESM and CJS\.$/m);
});

for (const [name, edit, expected] of [
    ["an ESM root export is missing", (edit) => { edit("wrapper/dist/esm/index.js", (text) => text.replace('export { createClockifyClient, } from "./create-client.js";', "")); }, /^import \. does not export createClockifyClient$/m],
    ["a CJS subpath export is missing", (edit) => { edit("wrapper/dist/cjs/timer.js", (text) => `${text}\ndelete exports.stopRunningEntry;\n`); }, /^require \.\/timer does not export stopRunningEntry$/m],
    ["an ESM subpath exports an unlisted name", (edit) => { edit("wrapper/dist/esm/bulk.js", (text) => `${text}\nexport const leaked = 1;\n`); }, /^import \.\/bulk exports names .*: leaked$/m],
    ["a CJS root exports an unlisted name", (edit) => { edit("wrapper/dist/cjs/index.js", (text) => `${text}\nexports.leaked = 1;\n`); }, /^require \. exports names .*: leaked$/m],
    ["the contract lists a name nothing exports", contract((value) => value.subpaths["./timer"].push("absent")), /^import \.\/timer does not export absent$/m],
    ["a type is missing from the declarations", contract((value) => value.typeExports["./requests"].push("AbsentType")), /requests\.d\.ts does not export the type AbsentType$/m],
    ["an operation is missing from the catalog", (edit) => { edit("spec/surface/openapi-operations.json", (text) => text.replace(/("operationCount":\s*)(\d+)/, (_match, key, count) => key + (Number(count) + 1))); }, /^require \.\/operations has \d+ operations, expected \d+$/m],
    ["a build is absent", (_edit, fixture) => { rmSync(path.join(fixture, "wrapper/dist/cjs"), { recursive: true }); }, /dist\/esm or dist\/cjs is missing/],
]) {
    test(`fails when ${name}`, () => {
        const { status, stderr } = smoke(edit);
        assert.equal(status, 1);
        assert.match(stderr, expected);
    });
}
