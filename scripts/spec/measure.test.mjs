import { inventory } from "./decompose.mjs";
import { wireForm } from "./wire-form.mjs";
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

function compare(official,local,rows) {
    const docs=[official,local].map(responses=>({openapi:"3.0.1",paths:{
        "/":{post:{operationId:"create",responses}},
    }}));
    const [a,b]=docs.map(doc=>[...wireForm(doc).operations.values()][0].wire);
    return measure(inventory(...docs),new Map([["create",{official:a,local:b}]]),corpus(rows))
        .differences.flatMap(d=>d.uses);
}
const media=(type,key="application/json")=>({content:{[key]:{schema:{type}}}});
test("whole media replacements compare selected schemas in a real inventory",()=>{
    for(const official of ["*/*","application/x$&+json"]) {
        const uses=compare({201:media("boolean",official),400:media("integer")},{201:body,400:media("string")},[row]);
        const selected=uses.filter(u=>u.wire.startsWith("/responses/201/"));
        assert.equal(selected.length,2);
        for(const use of selected){
            assert.equal(use.counts.official,1);
            assert.equal(use.witnesses.official[0].official.reason,"type");
            assert.match(use.witnesses.official[0].official.at,/schema\/type$/);
            assert.equal(use.unseen,0);
        }
        assert.equal(uses.find(u=>u.wire.startsWith("/responses/400/")).unseen,1);
    }
});
test("a replaced status considers only its own descendants and reports unvisited variants",()=>{
    const uses=compare({"2XX":body,404:media("string")},{201:media("string"),404:body},[row,{...row,status:null}]);
    for(const path of ["/responses/2XX","/responses/201"]) {
        const use=uses.find(u=>u.wire===path);
        assert.equal(use.counts.local,1);
        assert.equal(use.unseen,1);
        assert.equal(use.witnesses.local[0].local.reason,"type");
    }
    assert.ok(uses.filter(u=>u.wire.startsWith("/responses/404/")).every(u=>u.unseen===2));
    assert.ok(compare({201:body},{201:media("string")},[]).every(u=>u.unseen===0 && u.noRows));
});
test("aggregate a changed property without borrowing the failure of a sibling",()=>{
    const current=structuredClone(body);
    Object.assign(current.content["application/json"].schema.properties,{other:{type:"integer"},absent:{type:"boolean"}});
    const uses=compare({201:body},{201:current},[{...row,response:{billable:123,other:2}}]);
    assert.equal(uses.find(u=>u.wire.endsWith("/other")).counts.consistent,1);
    assert.equal(uses.find(u=>u.wire.endsWith("/absent")).unseen,1);
});


test("a higher precedence status cannot lend its observations to the fallback schema",()=>{
    const uses=compare({default:media("boolean")},{default:media("string"),201:body},[row,{...row,status:500}]);
    const added=uses.find(u=>u.wire==="/responses/201");
    const fallback=uses.find(u=>u.wire.endsWith("/type"));
    assert.deepEqual([added.counts.official,added.unseen],[1,1]);
    assert.deepEqual([fallback.counts.both,fallback.unseen],[1,1]);
    assert.equal(added.witnesses.official[0].selectors.official.status,"default");
    assert.equal(added.witnesses.official[0].selectors.local.status,"201");
});
test("an added status is not sufficient when the local response also disagrees",()=>{
    const uses=compare({201:body},{201:body,404:media("integer"),418:body},[{...row,status:404,response:{code:501}}]);
    const added=uses.find(u=>u.wire==="/responses/404");
    assert.equal(added.counts.both,1);
    assert.equal(added.witnesses.both[0].official.reason,"status");
    assert.equal(added.witnesses.both[0].local.reason,"type");
    assert.equal(uses.find(u=>u.wire==="/responses/418").unseen,1);
});
test("asymmetric statuses include an undeclared sibling without borrowing a different status",()=>{
    const uses=compare({"2XX":body},{201:body},[row,{...row,status:202}]);
    const range=uses.find(u=>u.wire==="/responses/2XX");
    assert.deepEqual([range.counts.local,range.counts.consistent],[1,1]);
    assert.equal(uses.find(u=>u.wire==="/responses/201").unseen,1);
});
test("selected media collisions, ambiguous media and unavailable payloads",()=>{
    const a=media("integer","*/*"),b=media("object","*/*"),c=media("integer");
    for(const [from,to,result] of [[a,body,"official"],[b,c,"local"],[a,c,"both"],[b,body,"consistent"],
        [a,{content:{...body.content,...media("number","application/x+json").content}},"indeterminate"]]) {
        const use=compare({201:from},{201:to},[row,{...row,response:null}]).find(u=>u.wire.endsWith("*~1*"));
        assert.equal(use.counts[result],result==="indeterminate"?2:1);
        assert.equal(use.counts.indeterminate,result==="indeterminate"?2:1);
    }
});
test("renamed query keys are independent, including projection and ambiguous spelling",()=>{
    const docs=["page-size","pageSize"].map(name=>({openapi:"3.0.1",paths:{"/":{post:{operationId:"create",
        parameters:[{in:"query",name,required:true,schema:{type:"integer",maximum:5}}],responses:{201:body}}}}}));
    const [a,b]=docs.map(doc=>[...wireForm(doc).operations.values()][0].wire);
    const rows=["abc","10"].map(pageSize=>({...row,request:{...row.request,query:{pageSize}}}));
    const read=source=>measure(inventory(...docs),new Map([["create",{official:a,local:b}]]),source).differences.flatMap(d=>d.uses);
    const both=read(corpus(rows));
    const current=both.find(u=>u.wire.endsWith(":pageSize"));
    assert.deepEqual([current.counts.local,current.counts.indeterminate],[1,1]);
    assert.equal(both.find(u=>u.wire.endsWith(":page-size")).counts.official,2);
    const early=read({*runs(pools){for(const x of corpus(rows).runs(pools)){
        x.run.recordedAt="2025-01-01T00:00:00Z";yield x;
    }}});
    assert.equal(early.find(u=>u.wire.endsWith(":page-size")).counts.indeterminate,2);
});
test("an ambiguous alternative is unavailable at its counterpart and unseen on either unselected branch",()=>{
    const both={content:{...body.content,...media("number","application/x+json").content}};
    const uses=compare({201:media("integer","*/*")},{201:both},[row]);
    assert.equal(uses.find(u=>u.wire.endsWith("*~1*")).counts.indeterminate,1);
    assert.deepEqual(uses.filter(u=>u.wire.includes("application~1")).map(u=>u.unseen),[1,1]);
});
test("retain the first consistent row so a regularity has a checkable example",()=>{
    const use=compare({201:body},{201:{content:{"application/json":{schema:{
        type:"object",required:["billable"],properties:{billable:{type:"boolean"}},
    }}}}},[{...row,status:500},row,row]).find(u=>u.wire.endsWith("/required"));
    assert.equal(use.counts.consistent,2);
    assert.deepEqual(use.witnesses.consistent,[{row:"example.json#rows/1"}]);
});

import { decide } from "./decisions.mjs";

test("Last-Page proves presence, not a server requirement, even when recorded as false",()=>{
    const header=(required,description={})=>({201:{...body,headers:{"Last-Page":{required,schema:{type:"boolean",...description}}}}});
    for(const lastPage of [true,false]) {
        for(const prior of [header(false),{201:{...body,headers:{}}},{201:body}]) {
            const [use]=compare(prior,header(true),[{...row,lastPage}]);
            assert.equal(use.counts.consistent,1,use.wire);
            assert.equal(decide(use,{document:{}}),"regularity",use.wire);
        }
    }
    const [unknown]=compare(header(false),header(true),[row]);
    assert.equal(unknown.counts.indeterminate,1);
    assert.equal(decide(unknown,{document:{}}),"provisional-drop");
    const [optional]=compare({201:body},header(false),[row]);
    assert.equal(decide(optional,{document:{}}),"documented-correction");
    const [large]=compare({201:body},header(true,{type:"string",pattern:"a".repeat(520)}),[row]);
    assert.ok(large.to.sha256);
    assert.equal(decide(large,{document:{}}),"provisional-drop");
});

test("a recorded page flag loses string spelling even in an array enum",()=>{
    for(const lastPage of [true,false]) {
        const header=(type,item)=>({201:{...body,headers:{"Last-Page":{
            schema:{type:"array",items:{type},...(item!==undefined&&{enum:[[item]]})},
        }}}});
        const compareEnum=(type,item)=>compare(header(type),header(type,item),[{...row,lastPage}])[0];
        for(const text of [String(lastPage),String(lastPage).toUpperCase()]) {
            const use=compareEnum("string",text);
            assert.equal(use.counts.indeterminate,1,text);
            assert.equal(decide(use),"provisional-drop");
        }
        assert.equal(decide(compareEnum("boolean",lastPage)),"regularity");
        assert.equal(decide(compareEnum("boolean",!lastPage)),"local-repair");
    }
});

function requestUses(official,local,value) {
    const docs=[official,local].map(schema=>{
        const post={operationId:"create",responses:{201:body}};
        if(schema)post.requestBody={content:{"application/json":{schema}}};
        return {openapi:"3.0.1",paths:{"/":{post}}};
    });
    const [a,b]=docs.map(doc=>[...wireForm(doc).operations.values()][0].wire);
    const recording={...row,request:{...row.request,body:value}};
    return measure(inventory(...docs),new Map([["create",{official:a,local:b}]]),corpus([recording]))
        .differences.flatMap(d=>d.uses);
}
test("a missing local request contract cannot justify a relaxation",()=>{
    const official={type:"string"};
    const [missing]=requestUses(official,undefined,123);
    assert.equal(missing.wire,"/requestBody");
    assert.equal(decide(missing),"provisional-drop");
    assert.equal(missing.counts.indeterminate,1);
    const [wider]=requestUses(official,{type:"integer"},123);
    assert.equal(decide(wider),"observed-relaxation");
    const [broken]=requestUses(undefined,official,123);
    assert.equal(decide(broken),"local-repair");
});

test("a type violation does not hide a second, independent numeric violation",()=>{
    const from={type:"number",minimum:2},to={type:"integer",minimum:1};
    const cases=requestUses(from,to,0.5);
    const bound=cases.find(u=>u.wire.endsWith("/minimum"));
    assert.equal(decide(cases.find(u=>u.wire.endsWith("/type"))),"local-repair");
    assert.equal(decide(bound),"local-repair");
    assert.equal(bound.counts.both,1);
    assert.equal(bound.witnesses.both[0].local.reason,"minimum");
    const actual=requestUses(from,to,1).find(u=>u.wire.endsWith("/minimum"));
    assert.equal(decide(actual),"observed-relaxation");
});

test("a retained array falls outside a scalar enum independently of the type change",()=>{
    const scalar={type:"string",enum:["PROJECT","TEAM","REPORTS"]};
    const list={type:"array",items:scalar,uniqueItems:true};
    for(const value of [[],["TEAM"]]) {
        const uses=requestUses(scalar,list,value);
        for(const key of ["type","enum"]) {
            const use=uses.find(u=>u.wire.endsWith("/"+key));
            assert.equal(use.counts.official,1);
            assert.equal(decide(use),"observed-relaxation");
        }
    }
});
