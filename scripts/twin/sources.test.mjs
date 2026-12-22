import assert from "node:assert/strict";
import test from "node:test";

import pinned from "./baseline-inputs.json" with { type: "json" };
import { baselinePaths, baselineSources, checkInputs, measureDeliveries } from "./sources.mjs";

test("every registered file has the pinned contents and number of rows", () => {
    const sources = baselineSources();
    assert.equal(sources.records.size, 919);
    assert.match(sources.fingerprint, /^[a-f0-9]{64}$/);
    let elevation = 0, missing = 0;
    for (const record of sources.records.values()) {
        const run = sources.load(record);
        if (record.feature === "matrix") {
            assert.equal(run.rows.length, 1211);
            assert.equal(run.rows.filter(row => row.status === null).length, 27);
            continue;
        }
        elevation += run.rows.length;
        missing += run.rows.filter(row => row.status === null).length;
        for (const row of run.rows) assert.ok(sources.actionFor(row));
    }
    assert.equal(elevation, 210949);
    assert.equal(missing, 7);
    assert.equal(sources.scopes.length, 311);
    assert.equal(sources.scopes.filter(item => item.mode === "granted").length, 136);
    assert.equal(sources.synthetic.length, 10);
    assert.equal(Object.keys(sources.deliveries).length, 2);
    assert.throws(() => sources.load({ ...[...sources.records.values()][1], sha256: "0" }), /changed/);
    assert.throws(() => sources.load({ ...[...sources.records.values()][1], calls: 0 }), /registration/);
});

test("every pinned baseline input is in the computed input list, and nothing else is", () => {
    const computed = new Set(baselinePaths());
    assert.deepEqual(Object.keys(pinned).filter(file => !computed.has(file)), []);
    assert.deepEqual([...computed].filter(file => !Object.hasOwn(pinned, file)), []);
});

test("missing, extra, changed and duplicated inputs fail before scoring", () => {
    const inputs = new Map([["one", "hash"]]);
    for (const sample of [[], [["two", "hash"]], [["one", "x"]], [...inputs, ...inputs],
        [...inputs, ["two", "hash"]]]) assert.throws(() => checkInputs(inputs, sample), /input/);
    checkInputs(inputs, inputs);
});

test("recorded deliveries are exercised separately from REST and the results contain no payloads", async () => {
    const { deliveries } = baselineSources();
    const events = await measureDeliveries(deliveries);
    assert.equal(events.length, 2);
    for (const event of events) {
        assert.equal(event.checks.once, true);
        assert.equal(event.matched, Object.values(event.checks).every(Boolean));
        assert.deepEqual(Object.keys(event).sort(), ["checks", "file", "matched"]);
    }
    const tag = Object.keys(deliveries).find(name => name.endsWith("new-tag.json"));
    deliveries[tag].payload.newField = true;
    const changed = (await measureDeliveries(deliveries)).find(event => event.file === tag);
    assert.equal(changed.checks.payloadKeys, false);
    assert.equal(changed.matched, false);
});
