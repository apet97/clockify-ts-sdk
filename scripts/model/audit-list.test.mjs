import assert from "node:assert/strict";
import test from "node:test";
import {reviewList} from "./audit-list.mjs";

const write={operationId:"one",official:{method:"PUT"}},read={operationId:"two",official:{method:"GET"}};
const empty={operationId:"three",official:{method:"GET"}};
const ops=new Map([write,read,empty].map(op=>[op.operationId,op]));
const resources=new Map([["one",{match:["a","b","h"]}]]);
const facts=[
    ["a",write,"effect","echo","observed"],["b",write,"effect","echo","unknown"],
    ["c",read,"errors","outcome","observed",{conflict:[{},{}]}],
    ["d",read,"errors","applied","inferred"],["e",empty,"errors","status","unknown",{wanted:"try",evidence:[{kind:"report"}]}],
    ["f",write,"effect","note","documented"],["g",undefined,"errors","applied","unknown"],
    ["h",write,"effect","default","unknown"],
];
const index=new Map(facts.map(([id,op,family,subject,label,rest])=>[id,
    {op,claim:{id,family,label,subject,evidence:[],...rest}}]));
const model={index,resources,ops,unknownOnly:["local"]};
const sources=[{targets:[{pointer:"/unit",operation:"one"},{pointer:"/unit",operation:"two"}],dependency:{wanted:"read"}},
    {targets:[{pointer:"/type"}],document:{}}];

test("the evidence judge can enumerate open questions, all required claim sets and every competing local variant",()=>{
    const summary=reviewList(model,sources,1);
    const {judge,totals}=summary;
    assert.deepEqual(totals.labels,{observed:2,documented:1,inferred:1,"owner-stated":0,unknown:4});
    assert.equal(totals.families.effect,4);
    assert.equal(totals.families.errors,4);
    assert.equal(totals.byFamily.effect.unknown,2);
    assert.equal(totals.byFamily.lag.observed,0);
    assert.deepEqual(summary.unknownOnlyPolicies,["local"]);
    assert.deepEqual(summary.unknownOnlyOperations,["three"]);
    assert.deepEqual(summary.conflicts,["c"]);
    assert.deepEqual(summary.unknown,["b","e","g","h"]);
    assert.deepEqual(judge.observedWrites,["a"]);
    assert.deepEqual(judge.match,["a","b","h"]);
    assert.deepEqual(judge.applied,["d","g"]);
    assert.deepEqual(judge.inferred,["d"]);
    assert.deepEqual(judge.effectNotes,["f"]);
    assert.deepEqual(judge.reports,[{id:"e",wanted:"try"}]);
    assert.deepEqual(judge.deviations,sources[0].targets);
    assert.throws(()=>reviewList(model,sources,2),/deviation/);
    assert.throws(()=>reviewList(model,[...sources,sources[0]],1),/deviation/);
});
