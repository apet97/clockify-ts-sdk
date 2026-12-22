import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import ledger from "../../spec/evidence/live-probe-ledger.json" with {type:"json"};
import pinned from "../twin/baseline-inputs.json" with {type:"json"};
import { verifyPools } from "./pools.mjs";

// The complete pre-migration assignment rule. Kept outside production code.
// C 9440e8fd scripts/emulator-agreement-recordings.mjs:21–29.
function partition({ cassette, feature }) {
    // Developer-workspace sessions postdate the migration: variant a derives, variant b is held out.
    if (feature.startsWith("developer-")) return /-b-\d+\.json$/.test(cassette) ? "heldOut" : "training";
    // live-roles (3791d2b4): the same matrix re-recorded in the developer workspace is historical too.
    if (cassette === "spec/evidence/role-access-matrix.json" || cassette === "spec/evidence/role-access-matrix-developer.json") return "historical";
    if (feature.includes("validation") || /-holdout-|\/(?:capabilities-validation-|reports-measures-subjects-verify-)/.test(cassette)) {
        return "heldOut";
    }
    if (/^testkit-(?:timing|totals)(?:-incomplete)?$/.test(feature)) return "timing";
    if (feature === "capabilities-incomplete") return "interrupted";
    return ["capabilities", "testkit", "reports"].includes(feature) ? "training" : "other";
}

const {runs}=ledger.elevation;
test("every assignment agrees with the pre-migration partition by file",()=>{
    verifyPools(ledger.elevation);
    const tally={};
    for(const row of [...runs,...ledger.additional]) {
        const {cassette,pool,sha256,calls}=row;
        if (pool==="supplemental" || pool==="synthetic" || pool==="measured") {
            assert.equal(pinned[cassette],sha256);
        } else {
            const expected=partition(row);
            assert.equal(pool,expected==="training"?"derive":expected,cassette);
        }
        const pair=tally[pool]??=[0,0];
        pair[0]++;
        pair[1]+=calls;
    }
    // A registration adds to the last two, and register.test.mjs compares their entries with the files. The others are frozen.
    const {supplemental,measured,...frozen}=tally;
    assert.ok(supplemental[0] && measured[0]);
    assert.deepEqual(frozen,{derive:[390,118050],heldOut:[446,61984],timing:[3,783],
        historical:[2,2086],other:[36,2068],interrupted:[43,28064],synthetic:[10,0]});
    const path="spec/evidence/live-probe-ledger.json";
    assert.equal(createHash("sha256").update(readFileSync(new URL("../../"+path,import.meta.url))).digest("hex"),pinned[path]);
});
test("no pool movement without a new, independently verified assignment",()=>{
    const a=runs.findIndex(item=>item.pool==="derive" && runs.some(b=>b.pool==="heldOut" && b.calls===item.calls));
    const b=runs.findIndex(item=>item.pool==="heldOut" && item.calls===runs[a].calls);
    assert.ok(a>=0 && b>=0);
    const changed=(...items)=>{
        const data=structuredClone(ledger.elevation);
        for(const [i,pool] of items) data.runs[i].pool=pool;
        assert.throws(()=>verifyPools(data),/pool/);
    };
    changed([a,"heldOut"]);
    changed([b,"derive"]);
    changed([a,"heldOut"],[b,"derive"]);
    changed([a,"bad"]);
    changed([a,undefined]);
    for(const runs2 of [runs.slice(1),[...runs,runs[0]]]) {
        assert.throws(()=>verifyPools({...ledger.elevation,runs:runs2}),/pool/);
    }
});
