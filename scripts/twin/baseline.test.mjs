import test from "node:test";
import assert from "node:assert/strict";
import { measure, rowsAccounted } from "./baseline.mjs";
import { emulatorSettings } from "../../testkit/emulator.mjs";

const stub = { role: "owner", plan: "TRIAL", region: "global", tokenType: "apiKey", settings: "first",
    operationId: "createTag", method: "POST", status: 201,
    request: { path: "/workspaces/000000000000000000000001/tags", query: {}, body: { name: "Never included" } },
    response: { id: "recorded", workspaceId: "workspace", name: "Never included", archived: false },
};
const training = { feature: "capabilities", cassette: "test.json", calls: 3 };
const historical = { feature: "matrix", cassette: "spec/evidence/role-access-matrix.json", calls: 2 };
const fixture = { records: new Map([["one", training],["two", historical]]), fingerprint: "test",
    deliveries: {}, scopes: [], synthetic: [], actionFor: () => "tags.create",
    load: source => source === historical ? {rows: [{status:200}, {status:null}]} : {
        recordedAt:"2026-12-01T00:00:00Z",settings:{first:emulatorSettings()},
        rows:[stub, { ...stub, status:202 }, { ...stub, status:null, response:null }],
    } };
test("every pool, family and row is counted without outputting the raw reply or request", async () => {
    const result = await measure(fixture);
    assert.equal(result.fidelityPass, false);
    assert.equal(result.totals.rows, 5);
    assert.equal(result.totals.http, 3);
    assert.equal(result.totals.matched, 1);
    assert.equal(result.totals.mismatched, 1);
    assert.equal(result.totals["not-comparable"], 3);
    assert.equal(result.pools.historical.reasons["no-request"], 1);
    assert.equal(result.families.tags.rows, 5);
    assert.equal(result.recordings[0].rows.length, 3);
    assert.equal(JSON.stringify(result).includes("Never included"), false);
    assert.deepEqual(result, await measure(fixture));
    assert.throws(() => rowsAccounted({...result.totals,rows: 6}), /account/);
});

test("an unexpected harness error or a changed row count fails the measurement", async () => {
    await assert.rejects(measure({...fixture, load() {throw new Error("broken");}}), /broken/);
    await assert.rejects(measure({...fixture, records:new Map([["one",{...training,calls:4}]])}), /count/);
});

test("sealed pools reveal aggregate counts only, even when there is a mismatch", async () => {
    for (const [feature,pool] of [["validation","heldOut"],["lists","other"]]) {
        const file = { ...training, feature, cassette: "sealed-ref.json" };
        const result = await measure({ ...fixture, records: new Map([["one",file]]) });
        assert.equal(result.pools[pool].rows,3);
        assert.ok(result.pools[pool].mismatched >= 1);
        assert.equal(result.families.tags.rows,3);
        assert.equal(result.recordings.length,0);
        assert.equal(JSON.stringify(result).includes("sealed-ref"),false);
    }
});
