import {recordings} from "./recordings.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fieldScans } from "./fields.mjs";

function file(response,day=17,status=200) {
    return {record:{pool:"derive",feature:"reports",cassette:"case-"+day+".json"},
        run:{settings:{},recordedAt:"2026-12-"+day+"T00:00:00Z",
            rows:[{operationId:"list",status,response,role:"owner"}]}};
}
function fields(...sources) {
    const results=fieldScans({*runs(pools){
        assert.deepEqual([...pools].sort(),["derive","interrupted","timing"]);
        yield* sources;
    }});
    return Object.fromEntries(results.map(item=>[item.field,item]));
}
test("every retained nested member is counted at its own parent, including later heterogeneous items",()=>{
    const data=fields(file([{tasks:[{},null,{name:"Example"}]},{tasks:[]},{}],12),
        file([{tasks:[{name:null},{name:"Example"},{id:"Example"}]},{}]),
        file({missing:true},18,400));
    assert.deepEqual(Object.keys(data).sort(),["response[].tasks","response[].tasks[].id","response[].tasks[].name"]);
    const key=data["response[].tasks[].name"],id=data["response[].tasks[].id"];
    assert.deepEqual([key.parents,key.present,key.absent,key.incomplete,key.nulls],[5,3,1,1,1]);
    assert.deepEqual([key.seen.rows,key.nullable.rows,key.complete.rows],[2,1,1]);
    assert.deepEqual([id.parents,id.present,id.absent,id.incomplete],[5,1,2,2]);
    assert.equal(key.nullable.first,"case-17.json#rows/0");
});
test("a masked custom-field summary is not proof of null or absence",()=>{
    const data=fields(file([{customFields:null},{customFields:[null,{customFieldId:"Example"}]}]));
    assert.equal(data["response[].customFields"].nulls,0);
    assert.equal(data["response[].customFields"].projectedNulls,1);
    const nested=data["response[].customFields[].customFieldId"];
    assert.equal(nested.parents,1);
    assert.equal(nested.retained,0);
});
test("an identifier or ambiguous key cannot silently become a field name",()=>{
    for(const key of ["a.b","0".repeat(24)])assert.throws(()=>fields(file({[key]:false})),/field name/);
});
test("a non-report recording cannot prove an omitted member under a report-only path",()=>{
    const input=file({tasks:[{name:"Example"},{}]});
    input.record.feature="testkit";
    const entry=fields(input)["response.tasks[].name"];
    assert.deepEqual([entry.absent,entry.incomplete],[0,1]);
});
test("all field witnesses survive reversing two source files",()=>{
    const a=file([[{name:null}]],16),b=file([[{name:null}]],17);
    for(const list of [[b,a],[a,b]]) {
        const entry=fields(...list)["response[][].name"];
        for(const group of [entry.seen,entry.nullable,entry.complete,entry.comparable]) {
            assert.equal(group.first,"case-16.json#rows/0");
            assert.equal(group.rows,2);
        }
    }
});
test("pinned field scan reconciles every occurrence with its parent",()=>{
    const data=fieldScans(recordings());
    const sum=k=>data.reduce((n,item)=>n+item[k],0);
    assert.deepEqual([data.length,new Set(data.map(x=>x.operation)).size],[1696,120]);
    assert.deepEqual([sum("parents"),sum("present"),sum("absent"),sum("incomplete"),sum("nulls")],
        [1635198,1535422,4040,95736,146769]);
    for(const x of data)assert.equal(x.parents,x.present+x.absent+x.incomplete);
});
