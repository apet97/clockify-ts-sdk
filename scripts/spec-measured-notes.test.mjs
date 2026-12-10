import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parse } from "yaml";

const text = readFileSync(new URL("../spec/corrected/clockify.corrected.openapi.yaml", import.meta.url), "utf8");
const spec = parse(text);
const { schemas } = spec.components;

test("no note repeats the unmeasured invoice item encoding", () => {
    const stale = text.split("\n").filter((line) => /unitPrice is minor units x100|hundredths of a cent/.test(line));
    assert.deepEqual(stale, []);
});

test("every invoice raw-unit note states the measured item encoding", () => {
    const notes = Object.values(spec.paths)
        .flatMap((item) => Object.values(item))
        .flatMap((op) => op?.["x-clockify-raw-unit-notes"] ?? [])
        .filter((note) => /invoice item/i.test(note));
    assert.ok(notes.length >= 15, `found ${notes.length} invoice item notes`);
    for (const note of notes) assert.match(note, /quantity is x100.*unitPrice.*plain minor units.*measured 2026-12-10/);
});

for (const name of ["AddInvoiceItemRequest", "InvoiceItemDto"]) {
    test(`${name} states quantity x100 and unitPrice in minor units`, () => {
        const { quantity, unitPrice } = schemas[name].properties;
        assert.match(quantity.description, /x100 \(100 = 1\.00\)/);
        assert.match(unitPrice.description, /minor units \(5000 = 50\.00\)/i);
    });
}

test("the user time-entry list reads start and end as wall-clock time in the user's zone", () => {
    const params = spec.paths["/workspaces/{workspaceId}/user/{userId}/time-entries"].get.parameters;
    for (const name of ["start", "end"]) {
        const { description } = params.find((param) => param.name === name);
        assert.match(description, /wall-clock .* in user's zone; Z ignored/i);
    }
});
