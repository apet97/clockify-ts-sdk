import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { contextOf } from "./context.mjs";
import { measuredUnits, recordings } from "./recordings.mjs";

const file = "spec/evidence/recordings/settings-variation.json";
const data = () => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url)));

test("a settings-variation row carries its role and changed settings into the claim context", () => {
    const { record, row } = recordings().cite(file + "#rows/0", "outcomes");
    assert.deepEqual(contextOf({ row, record }), { role: row.role, plan: "ENTERPRISE", tokenType: "apiKey",
        environment: "developer", settings: { forceDescription: true } });
});

test("a changed setting must hold in the snapshot the row names", () => {
    const run = data();
    assert.equal(measuredUnits(run).length, run.rows.length);
    run.rows[0] = { ...run.rows[0], setting: { forceDescription: false } };
    assert.throws(() => measuredUnits(run), /disagrees with its snapshot/);
    run.rows[0] = { ...run.rows[0], setting: { forceDescription: true }, snapshot: "missing" };
    assert.throws(() => measuredUnits(run), /disagrees with its snapshot/);
});

test("a measured row needs a known role", () => {
    const run = data();
    run.rows[0] = { ...run.rows[0], role: "auditor" };
    assert.throws(() => measuredUnits(run), /Invalid measured row/);
});
