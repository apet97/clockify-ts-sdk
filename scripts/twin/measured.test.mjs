import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { measuredFiles, measuredPattern, measureRecorded, summarize } from "./measured.mjs";

const root = new URL("../../", import.meta.url);

test("every measured recording and repeat sample is replayed, none skipped", () => {
    const files = measuredFiles();
    const recordings = readdirSync(new URL("spec/evidence/recordings/", root)).filter(name => measuredPattern.test(name));
    const samples = readdirSync(new URL("spec/evidence/samples/", root)).filter(name => name.startsWith("write-refusals-repeat-"));
    assert.equal(files.length, recordings.length + samples.length);
    for (const name of ["write-errors-admin.json", "reads-worker-r1-member.json", "repeats-entries.json", "lag-core-admin.json",
        "omissions-expense-admin.json", "effects-w-e1.json", "input-limits-member.json", "settings-variation.json"]) {
        assert.ok(files.includes("spec/evidence/recordings/" + name), name);
    }
});

test("every recorded HTTP row is either scored or counted as unbound", async () => {
    const files = measuredFiles();
    let recorded = 0;
    for (const file of files) {
        const { rows = [] } = JSON.parse(readFileSync(new URL(file, root), "utf8"));
        recorded += rows.filter(row => Number.isInteger(row.status) && row.method).length;
    }
    const results = await measureRecorded(files);
    const summary = summarize(results);
    assert.equal(summary.rows, recorded);
    assert.equal(summary.rows, summary.scored + summary.unbound);
    assert.equal(summary.scored, results.filter(r => !r.unbound).length);
    assert.equal(summary.matched, results.filter(r => !r.unbound && r.matched).length);
});
