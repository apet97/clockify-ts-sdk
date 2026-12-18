import test from "node:test";
import assert from "node:assert/strict";
import { checkPools, measure, rowsAccounted } from "./baseline.mjs";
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
        // A second success status retains the same vocabulary while testing a status mismatch.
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

test("count the potential ceiling, pin pool sizes and reject unknown groups", async () => {
    const result=await measure(fixture);
    assert.equal(result.totals.ceiling,2);
    assert.equal(result.pools.training.files,1);
    assert.equal(result.pools.training.families.tags.rows,3);
    assert.throws(()=>checkPools(result),/inventory/);
    const counts={historical:[1211,27,1],heldOut:[61829,1,441],other:[2068,1,36],timing:[783,0,3],
        training:[115170,2,384],interrupted:[28064,3,43]};
    const pools=Object.fromEntries(Object.entries(counts).map(([p,[rows,missing,files]])=>[p,{rows,http:rows-missing,files}]));
    const report={pools,totals:{rows:209125,http:209091}};
    checkPools(report);
    assert.throws(()=>checkPools({...report,pools:{...pools,external:{rows:0}}}),/inventory/);
    pools.heldOut.rows++;
    assert.throws(()=>checkPools(report),/heldOut/);
});

test("reject invalid shapes before dispatch and flag a rewritten request in the measured report",async()=>{
    const record={...training,cassette:"capabilities-audit-owner-001.json",calls:1};
    const sample={ ...fixture,records:new Map([["audit",record]]) };
    const rows=(row)=>({...sample,load:()=>({...fixture.load(record),rows:[row]})});
    await assert.rejects(measure(rows({...stub,response:{outsideVocabulary:42}})),/audit-owner.*createTag/);
    const result=await measure(rows({...stub,operationId:"searchAuditLogs"}));
    assert.equal(result.recordings[0].rows[0][result.columns.indexOf("requestRewrittenByProbe")],true);
});
