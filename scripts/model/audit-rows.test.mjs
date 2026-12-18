import test from "node:test";
import assert from "node:assert/strict";
import {support,observe} from "./outcomes.mjs";
import {summarize} from "./audit-rows.mjs";

const source=i=>"spec/evidence/example-"+i+".json";
const row=i=>source(i)+"#rows/0";
const sample=i=>({record:{pool:i===2?"timing":"derive",cassette:source(i)},
    row:{role:i===1?"member":"owner"},run:{recordedAt:"2026-12-1"+(i===2?6:5)+"T01:00:00Z"},location:row(i)});
const evidence=i=>[{kind:"recording",rows:[row(i)]}];
const outcome={id:"one",label:"observed",subject:"outcome",family:"errors",
    conflict:[{value:{status:403},evidence:evidence(0)},{value:{status:200},evidence:evidence(1)}]};
function data() {
    const scan=support();
    for(const i of [0,1,2])observe(scan,sample(i));
    const unknown={id:"two",label:"unknown",family:"nullability",subject:"presence",evidence:[{kind:"scan"}]};
    const inferred={id:"three",label:"inferred",family:"errors",subject:"applied",rule:"no-counter-example",
        derivedFrom:["one"],evidence:[{kind:"recording",rows:[row(0),row(1),row(2)]},{kind:"scan"}]};
    const claims=[outcome,unknown,inferred];
    const index=new Map(claims.map(claim=>[claim.id,{claim}]));
    const proofs=new Map(claims.map(claim=>[claim.id,{claim,scan}]));
    return {index,proofs};
}
test("an audit distinguishes actual supporting rows, alternative witnesses, distinct sources and unresolved scans",()=>{
    const {index,proofs}=data();
    const audit=summarize(index,proofs);
    const {one,two,three}=audit.claims;
    const scope=audit.scans[one.scan];
    assert.equal(scope.rows,3);
    assert.equal(scope.fileCount,3);
    assert.equal(scope.dayCount,2);
    assert.deepEqual(scope.files.map(i=>audit.files[i]),[source(0),source(1),source(2)]);
    assert.deepEqual(scope.contexts.map(i=>audit.contexts[i].role).sort(),["member","owner"]);
    assert.deepEqual(scope.pools.derive,{supports:2,contradicts:0,unresolved:0});
    assert.equal(scope.pools.timing.supports,1);
    assert.deepEqual(one.witnesses,[{alternative:0,row:row(0),result:"matches"},{alternative:1,row:row(1),result:"matches"}]);
    assert.deepEqual(audit.scans[two.scan].pools.derive,{supports:0,contradicts:0,unresolved:2});
    assert.equal(two.result,"unresolved");
    assert.equal(three.rule,"no-counter-example");
    assert.deepEqual(three.parents,["one"]);
    assert.equal(three.witnesses.length,3);
    assert.ok(three.witnesses.every(x=>x.result==="sequence"));
    assert.deepEqual(summarize(index,new Map([...proofs].reverse())),audit);
});
test("a missing or crossed proof, unearned row, reserved support or contradiction blocks the receipt",()=>{
    for(const [cause,change] of [
        [/proof/,m=>m.delete("two")],
        [/proof/,m=>m.set("one",m.get("two"))],
        [/pool/,m=>m.get("one").scan.pools.heldOut=1],
        [/row/,m=>m.get("one").scan.rows++],
        [/contradiction/,m=>m.get("three").counts={contradictions:1}],
        [/proof/,m=>m.set("extra",m.get("two"))],
    ]) {
        const {index,proofs}=data();
        change(proofs);
        assert.throws(()=>summarize(index,proofs),cause);
    }
});
