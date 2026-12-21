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

// The spec and its provenance still carry the first reading (the listed user's zone, inferred). The live measurement of
// 2026-12-21 (spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json) showed the caller's zone decides; the API
// behaviour page says so. Bringing the spec text and the provenance line into step is recorded as open work.
test("the list-window rule is the measured caller-zone rule on the API behaviour page, which gives one recipe", () => {
    const params = spec.paths["/workspaces/{workspaceId}/user/{userId}/time-entries"].get.parameters;
    for (const name of ["start", "end"]) assert.match(params.find((param) => param.name === name).description, /Z ignored \(inferred\)\.$/);
    const provenance = JSON.parse(readFileSync(new URL("../spec/corrected/local-spec-provenance.json", import.meta.url), "utf8"));
    const entry = provenance.correctedLocal.appliedFixCategories.find((line) => /wall-clock/.test(line));
    assert.match(entry, /inferred from 7 Z-suffixed windows for one user in one zone/);
    assert.match(entry, /numeric offsets not measured/);
    const page = readFileSync(new URL("../docs/api-behavior.md", import.meta.url), "utf8");
    const section = page.slice(page.indexOf("## Dates and time zones"), page.indexOf("## Reports")).replace(/\s+/g, " ");
    assert.match(section, /wall clock in the \*\*caller's\*\* time zone and ignores the `Z`/);
    assert.match(section, /The listed user's time zone has no effect/);
    assert.match(section, /installation token is read in the time zone of the user who installed the add-on/);
    assert.match(section, /A bound with a numeric offset follows the same rule after it is turned into UTC/);
    assert.match(section, /\[72 lists\]\(\.\.\/spec\/evidence\/drift\/time-entry-list-caller-zone-2026-12-21\.json\)/);
    assert.match(section, /\]\(\.\.\/spec\/evidence\/cassettes\/elevation\/lists-readonly-\d{17}\.json\)/);
    assert.doesNotMatch(section, /Other users and other zones were not measured/);
    assert.doesNotMatch(section, /ignores `Z` or an offset|one day more|back to the member's local midnight/);
});

test("a time entry description can be null, and each time interval has a start", () => {
    for (const name of ["TimeEntry", "TimeEntriesTimeEntry"]) assert.equal(schemas[name].properties.description.nullable, true, name);
    assert.deepEqual(schemas.DateTimeInterval.required, ["start"]);
});

test("an empty 404 from the limited-users POST marks the write as ambiguous", () => {
    assert.equal(spec.paths["/workspaces/{workspaceId}/limited-users"].post["x-clockify-empty-not-found-is-ambiguous"], true);
});
