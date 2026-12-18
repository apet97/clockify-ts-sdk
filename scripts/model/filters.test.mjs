import assert from "node:assert/strict";
import test from "node:test";
import {documentedFilters,checkFilter,filterControl} from "./filters.mjs";
import {documents} from "./sources.mjs";
import {routes} from "./operations.mjs";
import {projectEvidence} from "../../testkit/cassettes.mjs";

const docs=documents(),catalog=routes(docs);
const find=action=>catalog.find(op=>op.action===action);
test("name matching depends on an explicit flag, with the exact quote from the same operation",()=>{
    const project=find("projects.list"),task=find("tasks.list"),client=find("clients.list");
    const filters=documentedFilters(project,docs);
    const strict=filters.find(c=>c.value.match==="equal");
    assert.equal(strict.context.request.query["strict-name-search"],"true");
    assert.equal(strict.value.option,"name");
    assert.equal(filters.find(c=>c.value.match==="contains").context.request.query["strict-name-search"],"false");
    assert.ok(!documentedFilters(client,docs).some(c=>c.value.option==="name"));
    for(const op of [project,task,client,find("tags.list")])for(const c of documentedFilters(op,docs)) {
        checkFilter(op,c,docs);
    }
    for(const change of [
        c=>c.context={},c=>c.context.request.query["strict-name-search"]="false",
        c=>c.value.match="contains",c=>c.value.field="id",c=>c.evidence[0].quote="exact",
    ]) {
        const c=structuredClone(strict);
        change(c);
        assert.throws(()=>checkFilter(project,c,docs),/filter/);
    }
    assert.throws(()=>checkFilter(task,strict,docs),/filter/);
});
test("an observed filter needs a difference from an unfiltered control, unmasked text and the whole list",()=>{
    const op=find("projects.list");
    const query={name:"trial"};
    const a={id:"a",name:"my-trial-value"},b={id:"b",name:"other"};
    const row=(query,response)=>({method:"GET",operationId:op.operationId,status:200,lastPage:true,
        request:{path:"/projects",query},response});
    const record={cassette:"spec/evidence/example.json",pool:"derive",feature:"testkit"};
    const run={recordedAt:"2026-12-16T10:00:00Z",rows:[row({},[a,b]),row(query,[a])]};
    const check=()=>filterControl(...run.rows.map((row,index)=>({row,record,run,index})),op,
        {option:"name",field:"name",match:"contains"});
    assert.ok(check());
    a.name="trial-value";assert.ok(!check());a.name="my-trial-value";
    run.rows[1].lastPage=false;assert.ok(!check());run.rows[1].lastPage=true;
    run.rows[0].response=[a];assert.ok(!check());
    run.rows[0].response=[a,b];a.name="trial";assert.ok(!check());
    a.name="Example";query.name="Example";assert.ok(!check());
    a.name="zz-sdk-test-a";query.name="redacted";assert.ok(!check());
});

test("an inconsistent first page neither proves nor disproves search behavior",()=>{
    const op=find("projects.list"),term="zz-sdk-test-pin";
    const {clean,query}=projectEvidence("1".repeat(24));
    const [one,two,other]=clean([term,"zz-sdk-test-x-"+term+"-y","zz-sdk-test-out"].map((name,i)=>
        ({id:String(i+2).repeat(24),name})));
    function check(params,all=[one,two,other],selected=[two,one]) {
        const rows=[all,selected].map((response,i)=>({
            method:"GET",operationId:op.operationId,status:200,lastPage:true,response,
            request:{path:"/projects",query:query([...params,...(i?[["name",term]]:[])])},
        }));
        const record={pool:"derive",feature:"testkit",cassette:"spec/evidence/example.json"};
        const run={recordedAt:"2026-12-17T10:00:00Z",rows};
        const at=index=>({row:rows[index],record,run,index});
        return filterControl(at(0),at(1),op,{field:"name",option:"name",match:"contains"});
    }
    const size=n=>[["page-size",n]];
    assert.equal(check([["page","1"],...size("3")]),true);
    assert.equal(check(size("3"),[two,other],[other]),false);
    assert.equal(check(size("2")),undefined);
    assert.equal(check(size("2"),[two,other],[two,one,other]),undefined);
    for(const options of [size("0"),size("unknown"),[...size("3"),...size("4")],[["page","01"]]])
        assert.equal(check(options),undefined,JSON.stringify(options));
});

import {verifyAuthored} from "./evidence.mjs";
import {aggregate} from "./recordings.mjs";
import {tally} from "./counter.mjs";

test("an observed filter must apply to the filtered request and survive all other controlled pairs",()=>{
    const op=find("projects.list");
    const a={id:"a",name:"foo-trial-bar"},b={id:"b",name:"other"},term={name:"trial"};
    const row=(query,response)=>({method:"GET",operationId:op.operationId,status:200,lastPage:true,
        request:{path:"/projects",query},response});
    const record={cassette:"spec/evidence/example.json",pool:"derive",feature:"testkit"};
    const run={recordedAt:"2026-12-16T10:00:00Z",rows:[row({},[a,b]),row(term,[a])]};
    const corpus={*runs(pools){if(pools.includes(record.pool))yield {record,run};},
        cite(loc){const index=Number(loc.split("/").at(-1));return {record,run,index,row:run.rows[index],location:loc};}};
    const context={environment:"production",request:{query:term}};
    const claim={id:"filter.name",label:"observed",family:"effect",subject:"filter",context,
        statement:"The filtered list retained names containing the supplied text.",
        value:{rule:"filter",match:"contains",field:"name",option:"name"},
        evidence:[{kind:"recording",rows:[0,1].map(i=>record.cassette+"#rows/"+i)}]};
    const resources=new Map([["project",{generated:[],match:[],omission:[],rates:[],search:{filters:[claim.id]}}]]);
    const check=(c=claim)=>verifyAuthored({resources,corpus},new Map(),op,c);
    assert.equal(check().scan.rows,1);
    assert.throws(()=>check({...claim,statement:"The query performed an exact match."}),/statement/);
    const absent={...context,request:{query:{name:{$exists:false}}}};
    assert.throws(()=>check({...claim,context:absent}),/context|filter/);
    run.rows.push(row({},[a,b]),row(term,[b]));
    assert.throws(()=>check(),/counterexample/);
    run.rows[3].lastPage=false;
    assert.equal(check().scan.rows,1);
    record.pool="heldOut";
    const reserved=()=>{
        const {compare,totals}=tally(new Map([[op.operationId,[claim]]]),[]);
        aggregate([{record,run}],"audit",compare);
        return totals().heldOut.effect;
    };
    assert.equal(reserved().supports,1);
    run.rows[3].lastPage=true;
    assert.equal(reserved().contradicts,1);
    assert.throws(()=>check(),/filter witness/);
});
