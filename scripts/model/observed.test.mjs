import test from "node:test";
import assert from "node:assert/strict";
import {single,constrained,checkScan} from "./observed.mjs";
import {observe,support} from "./outcomes.mjs";

const record={pool:"derive",cassette:"spec/evidence/file.json",feature:"testkit"};
const run={recordedAt:"2026-12-16T00:00:00Z"};
const row={operationId:"op",status:403,code:501,role:"member",response:{code:501}};
const obs={record,run,row,index:0,location:record.cassette+"#rows/0"};
const claim={id:"op.errors",subject:"outcome",context:{environment:"production",role:"member"}};
const testValue=(c,value,x=obs)=>single("op",c,x,value);
test("the HTTP response and context must match independently, with no credit for inferred message text",()=>{
    assert.ok(testValue(claim,{status:403,code:501}));
    assert.ok(!testValue(claim,{status:403}));
    assert.ok(!testValue(claim,{status:404,code:501}));
    assert.ok(!testValue({...claim,context:{role:"owner"}},{status:403,code:501}));
    assert.ok(!single("other",claim,obs,{status:403,code:501}));
    assert.ok(!testValue({...claim,subject:"message"},{template:"blocked"},{...obs,row:{...row,message:"blocked"}}));
    const shared={id:"rest.error.numeric-code",subject:"code",context:{environment:"production"}};
    assert.ok(single(undefined,shared,obs,{bodyCode:"number"}));
    assert.ok(!single(undefined,shared,obs,{code:501}));
    assert.ok(!single(undefined,shared,{...obs,row:{...row,response:{code:"501"}}},{bodyCode:"number"}));
    assert.throws(()=>constrained(claim,{status:403},()=>true),/does not constrain/);
    assert.throws(()=>constrained(claim,{status:403},()=>false),/disagrees/);
});
test("null is a retained value, never an absent key, synthetic replacement or nearby path",()=>{
    const c={...claim,subject:"nullable",field:"response[].children[].name",context:{}};
    const match=response=>testValue(c,{nullable:"yes",field:c.field},{...obs,row:{...row,status:200,response}});
    assert.ok(match([{children:[{}, {name:null}]}]));
    assert.ok(!match([{children:[{}, {other:null}]}]));
    assert.ok(!match([{children:[null],name:null}]));
    assert.ok(!match([{children:{name:null}}]));
    assert.ok(!match([{children:[{name:"Example"}]}]));
    const custom={...c,field:"response.customFields"};
    assert.ok(!testValue(custom,{nullable:"yes",field:custom.field},{...obs,row:{...row,status:200,response:{customFields:null}}}));
});
test("nonempty scans count files, rows, contexts and pools separately and reject negative evidence with no coverage",()=>{
    const scan=support(),c={...claim,value:{field:"response.name",presence:"always"},rule:"no-counter-example"};
    assert.throws(()=>checkScan(c,{scan,counts:{retained:0}}),/Empty/);
    observe(scan,obs);observe(scan,{...obs,index:1,location:record.cassette+"#rows/1"});
    assert.deepEqual({...scan.pools},{derive:2});
    assert.equal(scan.files.size,1);
    assert.equal(scan.contexts.size,1);
    const counts={retained:2,present:2,incomplete:0,absent:0};
    checkScan(c,{scan,counts});
    assert.throws(()=>checkScan(c,{scan,counts:{...counts,absent:1}}),/counterexample/);
    assert.throws(()=>checkScan(c,{scan,counts:{...counts,incomplete:1}}),/counterexample/);
});

test("a retained error code cannot be silently replaced by the outcome metadata",()=>{
    const different={...obs,row:{...row,response:{code:900}}};
    assert.throws(()=>testValue(claim,{status:403,code:501},different),/error code/);
    const missing={...obs,row:{...row,code:undefined}};
    assert.ok(testValue(claim,{status:403,code:501},missing));
    assert.ok(testValue(claim,{status:403,code:501},{...obs,row:{...row,response:undefined}}));
});
