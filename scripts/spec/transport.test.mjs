import test from "node:test";
import assert from "node:assert/strict";
import { inspectWire } from "./transport.mjs";
const view={mode:{},requestBody:"retained",responseBody:"retained",current:true,status:200};
const payload=schema=>({content:{"application/json":{schema}}});
const response=payload({type:"object",properties:{name:{type:"string"}}});
const wire={method:"POST",path:"/w/{workspace}",security:[[["header","x-api-key"]]],
    requestBody:{...payload({type:"object",properties:{archived:{type:"boolean"}}}),required:true},
    parameters:{"path:0":{required:true,schema:{type:"string"}},"query:page-size":{required:true,schema:{type:"integer",maximum:100}},
        "query:tags":{schema:{type:"array",items:{type:"string"}}}},
    responses:{200:response,400:payload({type:"object",properties:{code:{type:"integer"}}})}};
const row={status:200,method:"POST",path:"/w/{id}",operationId:"create",tokenType:"apiKey",
    request:{path:"/w/000000000000000000000001",query:{"page-size":"25",tags:["a","b"]},body:{archived:"true"}},
    response:{name:"Example"}};
function fields(extra={},meta={},doc=wire) {
    const facts=new Map();
    inspectWire(doc,{...row,...extra},{...view,...meta},(wire,outcome,reason)=>facts.set(wire,[outcome,reason]));
    return facts;
}
test("types belong to the transport, including query serialization and repeated keys",()=>{
    const f=fields();
    assert.equal(f.get("/parameters/path:0/schema/type")[0],"valid");
    assert.equal(f.get("/parameters/query:page-size/schema/maximum")[0],"valid");
    assert.equal(f.get("/parameters/query:tags/schema/items/type")[0],"valid");
    assert.equal(f.get("/requestBody/content/application~1json/schema/properties/archived/type")[0],"violation");
    assert.equal(f.get("/responses/200/content/application~1json/schema/properties/name/type")[0],"valid");
    assert.equal(f.get("/security")[0],"valid");
});
test("check successful requests only, and responses even on rejection",()=>{
    const f=fields({status:400,response:{code:400}},{status:400});
    assert.ok(![...f.keys()].some(k=>k.startsWith("/requestBody")));
    assert.equal(f.get("/responses/400/content/application~1json/schema/properties/code/type")[0],"valid");
    assert.equal(fields({status:422},{status:422}).get("/responses/422")[0],"violation");
});
test("missing, empty and rewritten bodies are not equivalent",()=>{
    assert.equal(fields({}, {requestBody:"omitted"}).get("/requestBody/required")[0],"violation");
    assert.equal(fields({request:{...row.request,body:{}}}).get("/requestBody/required")[0],"valid");
    const probe=fields({}, {mode:{uncited:true},requestBody:"probe"});
    assert.deepEqual(probe.get("/requestBody"),["indeterminate","probe"]);
    assert.equal(fields({}, {responseBody:"binary"}).get("/responses/200")[0],"indeterminate");
    assert.equal(fields({request:{...row.request,query:{}}}).get("/parameters/query:page-size/required")[0],"violation");
});
test("recorded Last-Page and range responses select only their own branch",()=>{
    const r={...response,headers:{"last-page":{schema:{type:"boolean"}},"unrecorded":{schema:{type:"integer"}}}};
    const hit=fields({lastPage:true},{},{...wire,responses:{"2XX":r,default:{}}});
    assert.equal(hit.get("/responses/2XX/headers/last-page/schema/type")[0],"valid");
    assert.equal(hit.get("/responses/2XX/headers/unrecorded")[0],"indeterminate");
    assert.equal(fields({status:418},{status:418},{...wire,responses:{default:r}}).get("/responses/default/status")[0],"valid");
    const early=fields({}, {requestBody:"omitted",current:false});
    assert.equal(early.get("/requestBody/required")[0],"indeterminate");
});
