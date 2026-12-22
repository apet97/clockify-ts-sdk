import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { specProvenanceIssues } from "./spec-provenance.mjs";

const official = Buffer.from("official");
const entry = { path: "official.yaml", sha256: createHash("sha256").update(official).digest("hex"), bytes: official.length };
const issues = (officialSnapshot, content = official) => specProvenanceIssues({ officialSnapshot }, () => content);

test("the committed official document is the one that the provenance record names", () => {
    const root = new URL("../../", import.meta.url);
    const committed = JSON.parse(readFileSync(new URL("spec/corrected/local-spec-provenance.json", root), "utf8"));
    assert.equal(committed.correctedLocal.path, "spec/corrected/clockify.corrected.openapi.yaml");
    assert.equal(committed.officialSnapshot.path, "spec/official/clockify.official.openapi.yaml");
    assert.deepEqual(specProvenanceIssues(committed, (path) => readFileSync(new URL(path, root))), []);
});

test("an edited document is reported with what the record should say, and a wrong byte count too", () => {
    assert.deepEqual(issues(entry), []);
    const edited = Buffer.from("edited!!!");
    assert.match(issues(entry, edited).join(), new RegExp(`^official.yaml is sha256 ${createHash("sha256").update(edited).digest("hex")}, 9 bytes; officialSnapshot records`));
    assert.equal(issues({ ...entry, bytes: 1 }).length, 1);
});

for (const [name, damage] of Object.entries({
    "a missing entry": undefined,
    "a missing path": { ...entry, path: undefined },
    "an uppercase hash": { ...entry, sha256: entry.sha256.toUpperCase() },
    "a truncated hash": { ...entry, sha256: entry.sha256.slice(1) },
    "a byte count in text": { ...entry, bytes: String(entry.bytes) },
})) {
    test(`${name} fails closed`, () => {
        assert.deepEqual(issues(damage), ["officialSnapshot must record path, sha256 and bytes"]);
    });
}
