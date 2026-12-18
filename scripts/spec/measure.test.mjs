import assert from "node:assert/strict";
import test from "node:test";
import {measure} from "./measure.mjs";

const body={content:{"application/json":{schema:{type:"object",properties:{billable:{type:"boolean"}}}}}};
const wire=(type)=>({responses:{201:body},parameters:{},requestBody:{content:{"application/json":{schema:{type}}}}});
const pair={official:wire("integer"),local:wire("object")};
const contracts=new Map([["create",pair]]);
const report=()=>({operations:[{operation:"create"}],differences:[{pointer:"/body/type",
    uses:[{wire:"/requestBody/content/application~1json/schema/type",operation:"create"}]}]});
const row={method:"POST",operationId:"create",status:201,path:"/",request:{path:"/",query:{},body:{}},response:{billable:false}};
const corpus=rows=>({*runs(pools) {
    assert.deepEqual([...pools].sort(),["derive","historical","interrupted","timing"]);
    yield {record:{cassette:"example.json",feature:"testkit",pool:"derive"},
        run:{recordedAt:"2026-12-17T12:00:00Z",settings:{},rows}};
}});
test("compare both forms, retain exact row indexes and keep every contradictory class",()=>{
    const rows=[row,{...row,status:404},{...row,status:null,response:null},row,row,row,
        {...row,request:{...row.request,body:1}},{...row,request:{...row.request,body:"Example"}}];
    const out=measure(report(),contracts,corpus(rows));
    const coverage=out.operations[0].coverage;
    assert.deepEqual([coverage.rows,coverage.http,coverage.accepted],[8,7,6]);
    assert.equal(coverage.official.violations["/responses/404"],1);
    assert.equal(coverage.official.first["/responses/404"],"example.json#rows/1");
    assert.equal(coverage.local.unavailable["no-http"],1);
    const use=out.differences[0].uses[0];
    assert.deepEqual(use.counts,{official:4,local:1,both:1,consistent:0,indeterminate:0});
    assert.deepEqual(use.witnesses.official.map(item=>item.row),[0,3,4].map(i=>"example.json#rows/"+i));
    assert.equal(use.witnesses.local[0].row,"example.json#rows/6");
    assert.equal(use.witnesses.both[0].official.reason,"type");
    assert.equal(use.witnesses.both[0].local.reason,"type");
    assert.ok(!JSON.stringify(out).includes("Example"));
    assert.deepEqual(out,measure(report(),contracts,corpus(rows)));
});
test("every registered operation must have a contract pair",()=>{
    assert.throws(()=>measure(report(),contracts,corpus([{...row,operationId:"missing"}])),/missing/);
    assert.throws(()=>measure(report(),new Map(),corpus([])),/Unmatched/);
});
