import assert from "node:assert/strict";
import test from "node:test";
import {documentedFilters,checkFilter,filterControl} from "./filters.mjs";
import {documents} from "./sources.mjs";
import {routes} from "./operations.mjs";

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
