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

test("a transient 404 cannot conceal the first successful read after a write",()=>{
    const ref=scenario(),changed=scenario();
    const rows=changed.rows;
    rows[1].response.name="not-the-sent-value";
    rows.splice(1,0,{...rows[1],response:{code:501},status:404});
    const corpus={*runs(){yield* ref.runs();for(const data of changed.runs()){
        data.record.cassette="spec/evidence/other.json";
        yield data;
    }}};
    assert.throws(()=>run(corpus),/counterexample/);
    rows[2].response.name=rows[0].request.body.name;
    assert.equal(run(corpus).counts.checked,2);
    rows.splice(2,0,{...rows[3]});
    rows[3].response.name="another value";
    assert.equal(run(corpus).counts.checked,1);
});

test("an unrelated reader cannot consume the pending write before its matching read",()=>{
    const data=scenario();
    data.rows.splice(1,0,{...data.rows[1],role:"admin"});
    const c={...claim,evidence:[{kind:"recording",rows:[key+0,key+2]}]};
    assert.equal(run(data,c).counts.checked,1);
    data.rows[2].response.name="divergent";
    assert.throws(()=>run(data,c),/counterexample/);
});

test("a missing or failed read remains in the incomplete count even when another pair qualifies",()=>{
    const ref=scenario(),failed=scenario(),absent=scenario();
    failed.rows.length=2;
    failed.rows[1].status=404;
    absent.rows.length=1;
    const corpus={*runs(){for(const item of [ref,failed,absent])yield* item.runs();}};
    assert.deepEqual(run(corpus).counts,{checked:1,incomplete:2,contradictions:0});
});

test("project visibility supplied as isPublic is not an omission of public",()=>{
    const data=scenario();
    const visibility={...claim,family:"clears",value:{field:"public",onOmit:"reset",to:true},
        evidence:[{kind:"recording",rows:[1,2,3].map(i=>key+i)}]};
    data.rows[1].response.public=false;
    data.rows[3].response.public=true;
    assert.equal(run(data,visibility,"change").scan.rows,1);
    for(const isPublic of [true,false,null]) {
        data.rows[2].request.body={isPublic};
        assert.throws(()=>run(data,visibility,"change"),/witness/);
    }
});

import {projectEvidence} from "../../testkit/cassettes.mjs";

test("omission proofs cannot use dropped custom values or a projected null",()=>{
    const {clean}=projectEvidence("aaaaaaaaaaaaaaaaaaaaaaaa");
    for(const field of ["customFields","customFieldValues"]) {
        const capture=value=>clean({[field]:value})[field];
        const item={customFieldId:"bbbbbbbbbbbbbbbbbbbbbbbb",value:"old"};
        const prior=capture([item]);
        const next=capture([{...item,value:"new"}]);
        const invalid=capture("unavailable");
        assert.deepEqual(prior,next);
        assert.equal(invalid,null);
        for(const [onOmit,seen] of [["kept",next],["cleared",invalid]]) {
            const data=scenario();
            data.rows[1].response[field]=prior;
            data.rows[3].response[field]=seen;
            const omission={...claim,family:"clears",value:{field,onOmit},
                evidence:[{kind:"recording",rows:[1,2,3].map(i=>key+i)}]};
            assert.throws(()=>run(data,omission,"change"),/witness/,field+" "+onOmit);
        }
    }
});

test("a partial first GET does not conceal a decisive read of the same field",()=>{
    const ref=scenario(),partial=scenario(),rows=partial.rows;
    rows.splice(1,0,{...rows[1],response:{id}});
    const later={...claim,evidence:[{kind:"recording",rows:[key+0,key+2]}]};
    assert.equal(run(partial,later).scan.rows,1);
    assert.throws(()=>run(partial),/witness/);
    rows[2].response.name="different";
    const pair={*runs(){yield* ref.runs();for(const item of partial.runs()){
        item.record.cassette="spec/evidence/later.json";
        yield item;
    }}};
    assert.throws(()=>run(pair),/counterexample/);
    rows.splice(2,0,{...rows[3]});
    assert.deepEqual(run(pair).counts,{checked:1,incomplete:1,contradictions:0});
});

test("a clearance cannot cite project state contradicted by its own prior read",()=>{
    const project={...resource,resource:"project"};
    const update={...claim,family:"clears",value:{field:"billable",onOmit:"reset",to:false},
        evidence:[{kind:"recording",rows:[1,2,3].map(i=>key+i)}]};
    for(const state of [{archived:true},{visibility:"public"}]) {
        const x=scenario();
        x.rows[1].response={...x.rows[1].response,archived:false,public:false};
        x.rows[2].entity=state;
        const c={...update,context:{...claim.context,state}};
        const check=()=>checkTransition(c,"change",project,transitionIndex(x,[project]));
        assert.throws(check,/witness/);
        x.rows[1].response={...x.rows[1].response,archived:true,public:true};
        assert.equal(check().scan.rows,1);
    }
});

test("a task omission uses the task's prior status, independent of parent flags",()=>{
    const task={...resource,resource:"task"},x=scenario();
    const state={taskStatus:"ACTIVE",archived:true,visibility:"private"};
    const update={...claim,family:"clears",value:{field:"billable",onOmit:"reset",to:false},
        context:{...claim.context,state},evidence:[{kind:"recording",rows:[1,2,3].map(i=>key+i)}]};
    x.rows[2].entity=state;
    Object.assign(x.rows[1].response,{status:"ACTIVE",archived:false,public:true});
    const check=()=>checkTransition(update,"change",task,transitionIndex(x,[task]));
    assert.equal(check().scan.rows,1);
    x.rows[1].response.status="DONE";
    assert.throws(check,/witness/);
});

import {aggregate} from "./recordings.mjs";
import {counter} from "./counter.mjs";
test("the same field-specific rule applies to anonymous comparison totals",()=>{
    const data=scenario(),rows=data.rows;
    rows.splice(1,0,{...rows[1],response:{id}});
    const count=()=>{
        const [{run}]=data.runs();
        const rules=new Map([["add",[claim]],["change",[]],["find",[]]]);
        const result=aggregate([{record:{pool:"other",feature:"testkit",cassette:"fixture.json"},run}],"audit",
            counter(rules,[{...resource,rates:[]}]));
        return result.other.effect;
    };
    assert.deepEqual(count(),{supports:1,contradicts:0,unsupported:4});
    rows[2].response.name="different";
    assert.deepEqual(count(),{supports:0,contradicts:1,unsupported:4});
    rows.splice(2,0,{...rows[3]});
    assert.deepEqual(count(),{supports:0,contradicts:0,unsupported:6});
});

test("equal boolean reads around an omission cannot witness a kept field",()=>{
    const data=scenario();
    const kept={...claim,family:"clears",value:{field:"billable",onOmit:"kept"},
        evidence:[{kind:"recording",rows:[1,2,3].map(i=>key+i)}]};
    data.rows[2].request.body={name:data.rows[0].request.body.name};
    data.rows[3].response.billable=true;
    assert.throws(()=>run(data,kept,"change"),/witness/);
});
