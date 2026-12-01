import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { specProvenanceIssues } from "./spec-provenance.mjs";

const files = { "corrected.yaml": Buffer.from("corrected"), "official.yaml": Buffer.from("official") };
const describe = (path) => ({
    path,
    sha256: createHash("sha256").update(files[path]).digest("hex"),
    bytes: files[path].length,
});
const record = { correctedLocal: describe("corrected.yaml"), officialSnapshot: describe("official.yaml") };
const read = (path) => files[path];

test("the committed specs are the ones the provenance record names", () => {
    const root = new URL("../../", import.meta.url);
    const committed = JSON.parse(readFileSync(new URL("spec/corrected/local-spec-provenance.json", root), "utf8"));
    assert.equal(committed.correctedLocal.path, "spec/corrected/clockify.corrected.openapi.yaml");
    assert.equal(committed.officialSnapshot.path, "spec/official/clockify.official.openapi.yaml");
    assert.deepEqual(specProvenanceIssues(committed, (path) => readFileSync(new URL(path, root))), []);
});

test("a recorded spec that matches has no issues", () => {
    assert.deepEqual(specProvenanceIssues(record, read), []);
});

for (const key of ["correctedLocal", "officialSnapshot"]) {
    test(`${key}: an edited spec is reported with what the record should say`, () => {
        const edited = Buffer.from("edited!!!");
        const issues = specProvenanceIssues(record, (path) => (path === record[key].path ? edited : read(path)));
        assert.equal(issues.length, 1);
        assert.match(issues[0], new RegExp(`^${record[key].path} is sha256 ${createHash("sha256").update(edited).digest("hex")}, 9 bytes; ${key} records`));
    });

    test(`${key}: a wrong byte count is reported`, () => {
        const issues = specProvenanceIssues({ ...record, [key]: { ...record[key], bytes: 1 } }, read);
        assert.equal(issues.length, 1);
    });

    for (const [name, damage] of Object.entries({
        "a missing entry": undefined,
        "a missing path": { ...record[key], path: undefined },
        "an uppercase hash": { ...record[key], sha256: record[key].sha256.toUpperCase() },
        "a truncated hash": { ...record[key], sha256: record[key].sha256.slice(1) },
        "a byte count in text": { ...record[key], bytes: String(record[key].bytes) },
    })) {
        test(`${key}: ${name} fails closed`, () => {
            assert.deepEqual(specProvenanceIssues({ ...record, [key]: damage }, read), [
                `${key} must record path, sha256 and bytes`,
            ]);
        });
    }
}
