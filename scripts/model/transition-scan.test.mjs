import test from "node:test";
import assert from "node:assert/strict";
import {checkTransition,transitionIndex} from "./transition-scan.mjs";

const id="000000000000000000000017";
const key="spec/evidence/sample.json#rows/";
const resource={operations:{create:"add",get:"find",update:"change"}};
const claim={id:"project.echo",context:{role:"owner"},family:"effect",label:"observed",
    value:{rule:"echo",from:"body.name",to:"name"},evidence:[{kind:"recording",rows:[key+0,key+1]}]};
function scenario() {
    const request={path:"/projects",body:{name:"zz-sdk-test-unusual"}};
    const response={id,name:request.body.name,billable:true};
    const read=()=>({method:"GET",operationId:"find",status:200,request:{path:request.path+"/"+id},response:{...response}});
    const rows=[
        {method:"POST",operationId:"add",status:201,request,response},read(),
        {method:"PUT",operationId:"change",status:200,request:{...read().request,body:request.body},response:{id}},
        {...read(),response:{...response,billable:false}},
    ].map(row=>({...row,role:"owner"}));
    const run={rows,recordedAt:"2026-12-16T00:00:00Z"};
    const record={pool:"derive",feature:"testkit",cassette:"spec/evidence/sample.json"};
    return {rows,*runs(){yield {record,run};}};
}
const run=(corpus,c=claim,op="add")=>checkTransition(c,op,resource,transitionIndex(corpus,[resource]));
test("only the named operation and context can use an echo or generated ID witness",()=>{
    const data=scenario();
    assert.equal(run(data).scan.rows,1);
    assert.equal(run(data,{...claim,value:{rule:"generated",to:"id"}}).scan.rows,1);
    for(const change of [
        {value:{rule:"generated",to:"other"}},{value:{...claim.value,to:"id"}},{context:{role:"member"}},
        {evidence:[{kind:"recording",rows:[key+0,key+3]}]},
    ])assert.throws(()=>run(data,{...claim,...change}),/witness/);
    assert.throws(()=>run(data,claim,"other"),/witness/);
    const second=scenario();
    second.rows[1].response.name="different";
    const sources={*runs(){yield* data.runs();for(const item of second.runs()) {
        item.record.cassette="spec/evidence/another.json";
        yield item;
    }}};
    assert.throws(()=>run(sources),/counterexample/);
});
test("omitted, explicitly sent and intervening writes remain distinct in a real transition scan",()=>{
    const data=scenario();
    const update={...claim,family:"clears",value:{field:"billable",onOmit:"reset",to:false},
        evidence:[{kind:"recording",rows:[1,2,3].map(i=>key+i)}]};
    assert.equal(run(data,update,"change").scan.rows,1);
    assert.throws(()=>run(data,{...update,value:{field:"billable",onOmit:"kept"}},"change"),/witness|counterexample/);
    data.rows[2].request.body.billable=false;
    assert.throws(()=>run(data,update,"change"),/witness/);
    const another=scenario();
    another.rows.splice(3,0,another.rows[2]);
    assert.throws(()=>run(another,update,"change"),/witness/);
});
test("a field already at the proposed reset value cannot decide a reset in either direction",()=>{
    const change={...claim,family:"clears",value:{field:"billable",onOmit:"reset",to:false},
        evidence:[{kind:"recording",rows:[1,2,3].map(i=>key+i)}]};
    const baseline=scenario(),same=scenario();
    same.rows[1].response.billable=false;
    const sources={*runs(){yield* baseline.runs();for(const item of same.runs()) {
        item.record.cassette="spec/evidence/second.json";
        yield item;
    }}};
    const {counts}=run(sources,change,"change");
    assert.deepEqual(counts,{checked:1,incomplete:1,contradictions:0});
    assert.throws(()=>run(same,change,"change"),/witness/);
    same.rows[3].response.billable=true;
    assert.throws(()=>run(sources,change,"change"),/counterexample/);
});
