import test from "node:test";
import assert from "node:assert/strict";
import { aggregate, sealedInventory } from "./recordings.mjs";

const file={cassette:"secret/another.json",pool:"heldOut"};
const fixture=status=>[{record:file,run:{rows:[{operationId:"hiddenOperation",status,body:{hiddenKey:123}}]}}];
const counter=({row},count)=>{
    if(row.status===null) count("unsupported");
    else if(typeof row.status!=="number") throw new Error(JSON.stringify(row));
    else count(row.status===200?"supports":"contradicts");
};

test("an aggregate can change without exposing the observation",()=>{
    const classify=status=>aggregate(fixture(status),"decompose",counter);
    const original=classify(200),violation=classify(403),unsupported=classify(null);
    assert.equal(original.heldOut.supports,1);
    assert.equal(violation.heldOut.contradicts,1);
    assert.equal(unsupported.heldOut.unsupported,1);
    assert.deepEqual(Object.keys(original),["heldOut","other"]);
    for(const result of [original,violation,unsupported]) {
        assert.deepEqual(Object.keys(result.heldOut),["supports","contradicts","unsupported"]);
        assert.ok(Object.values(result.heldOut).every(Number.isSafeInteger));
        assert.doesNotMatch(JSON.stringify(result),/hidden|another|secret|403|123/);
    }
    assert.throws(()=>classify("invalid"),{message:"Invalid sealed input (heldOut)"});
    assert.throws(()=>aggregate(fixture(403),"decompose",(_,add)=>add("hiddenKey")),{message:"Invalid sealed input (heldOut)"});
});
test("audit counts only by family, without a per-operation or per-claim breakdown",()=>{
    const counts=aggregate(fixture(400),"audit",(_,add)=>add("contradicts","errors"));
    assert.deepEqual(Object.keys(counts.heldOut),["effect","clears","lag","pageSize","errors","nullability","repeatSafe"]);
    assert.deepEqual(counts.heldOut.errors,{supports:0,contradicts:1,unsupported:0});
    assert.throws(()=>aggregate(fixture(400),"audit",(_,add)=>add("supports","nonFamily")),/Invalid sealed input/);
    assert.throws(()=>aggregate(fixture(400),"audit",(_,add)=>add("constructor","errors")),/Invalid sealed input/);
});
test("the independent pass accounts for all held-out and other records, and verifies synthetic controls",()=>{
    const counts=sealedInventory();
    assert.deepEqual(counts,{heldOut:{http:61828,missing:1},other:{http:2067,missing:1}});
});
