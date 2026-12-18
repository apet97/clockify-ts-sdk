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
    assert.deepEqual(probe.get("/request"),["indeterminate","uncited"]);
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

test("an untyped or ambiguous URL schema cannot decide the wire type",()=>{
    const at="/parameters/query:page-size";
    for(const schema of [{allOf:[{type:"integer"}]},{anyOf:[{type:"number"}]},
        {oneOf:[{type:"integer"},{type:"boolean"}]},{type:"array",items:{allOf:[{type:"integer"}]}}]) {
        const f=fields({},{},{...wire,parameters:{"query:page-size":{schema}}});
        assert.deepEqual(f.get(at),["indeterminate","encoding"]);
        assert.equal([...f.keys()].some(k=>k.startsWith(at+"/schema")),false);
    }
});
test("even a cited rewrite cannot supply an original URL or credential",()=>{
    const f=fields({}, {mode:{rewritten:true},requestBody:"probe"});
    assert.deepEqual(f.get("/request"),["indeterminate","rewritten"]);
    assert.equal([...f.keys()].some(k=>k.startsWith("/parameters/")||k==="/security"),false);
    assert.equal(f.get("/responses/200/status")[0],"valid");
});
test("multiple compatible media and incompatible media are unavailable",()=>{
    for (const names of [["application/json","application/example+json"],["text/plain"]]) {
        const content=Object.fromEntries(names.map(name=>[name,{schema:{type:"integer"}}]));
        const f=fields({}, {}, {...wire, responses:{200:{content}}});
        assert.deepEqual(f.get("/responses/200"),["indeterminate","media-type"]);
    }
});
test("int query decoding only treats unambiguous integer text as numeric",()=>{
    for(const value of ["redacted","1e2","007","25.0",["1","2"]]){
        const f=fields({request:{...row.request,query:{"page-size":value}}});
        assert.deepEqual(f.get("/parameters/query:page-size"),["indeterminate","encoding"]);
    }
    const f=fields({}, {}, {...wire,parameters:{"query:page-size":{schema:{type:"array",items:{type:"integer"}},explode:false,style:"unknown"}}});
    assert.deepEqual(f.get("/parameters/query:page-size"),["indeterminate","encoding"]);
});
test("simple path arrays use commas even with explode and absent contracts have no body requirement",()=>{
    const {requestBody,...rest}=wire;
    const parameters={"path:0":{schema:{type:"array",items:{type:"integer"},maxItems:1},style:"simple",explode:true}};
    const f=fields({request:{...row.request,path:"/w/1,2"}},{},{...rest,parameters});
    assert.equal(f.get("/parameters/path:0/schema/maxItems")[0],"violation");
    assert.equal(f.get("/parameters/path:0/schema/items/type")[0],"valid");
    assert.equal(f.has("/requestBody/required"),false);
    assert.equal(fields({}, {requestBody:"omitted"},rest).has("/requestBody/required"),false);
});

test("decoding URL text without a unique interpretation stays separate from violations",()=>{
    for(const [type,text,result] of [["integer","+5","indeterminate"],["integer","","indeterminate"],
        ["number","1e2","valid"],["number","007","indeterminate"],["boolean","TRUE","indeterminate"],
        ["boolean","false","valid"],["number","-1.5","valid"]]) {
        const params={"query:page-size":{schema:{type}}};
        const f=fields({request:{...row.request,query:{"page-size":text}}},{},{...wire,parameters:params});
        const key="/parameters/query:page-size";
        assert.equal((f.get(key)??f.get(key+"/schema/type"))[0],result,type+" "+text);
    }
    const {requestBody,...bare}=wire;
    assert.deepEqual(fields({}, {},bare).get("/requestBody"),["indeterminate","no-schema"]);
    assert.deepEqual(fields({}, {mode:{rewritten:true},requestBody:"probe"},bare).get("/request"),["indeterminate","rewritten"]);
});

test("a rewrite with no current source is uncited",()=>{
    assert.deepEqual(fields({}, {mode:{rewritten:true,uncited:true}}).get("/request"),["indeterminate","uncited"]);
});

test("a required expanded query can be present without a key bearing the parameter name",()=>{
    const at="/parameters/query:status/required";
    const schema={type:"object",properties:{archived:{type:"boolean"}}};
    for(const [p,query] of [
        [{schema,style:"form",explode:true},{archived:"true"}],
        [{schema,style:"deepObject",explode:true},{"status[archived]":"true"}],
        [{schema:{oneOf:[schema,{type:"string"}]},style:"form",explode:true},{archived:"true"}],
        [{schema,style:"form",explode:true},{}],
    ]) {
        const parameters={"query:status":{required:true,...p}};
        const f=fields({request:{...row.request,query}},{},{...wire,parameters});
        assert.deepEqual(f.get(at),["indeterminate","encoding"]);
    }
    const parameters={"query:status":{required:true,schema,style:"form",explode:false}};
    const f=fields({request:{...row.request,query:{archived:"true"}}},{},{...wire,parameters});
    assert.deepEqual(f.get(at),["violation","missing-key"]);
});

test("a supplied required parameter is a presence witness even when its format is inconclusive",()=>{
    for(const enabled of [true,false]) {
        const parameters={"query:page-size":{required:enabled,schema:{type:"integer"}}};
        const result=fields({request:{...row.request,query:{"page-size":"redacted"}}},{},{...wire,parameters});
        assert.deepEqual(result.get("/parameters/query:page-size/required"),["valid","present"]);
        assert.deepEqual(result.get("/parameters/query:page-size"),["indeterminate","encoding"]);
    }
});

test("ambiguous URL items do not erase retained occurrence counts or other numeric bounds",()=>{
    const at="/parameters/query:page/schema";
    const parameters={"query:page":{style:"form",explode:true,
        schema:{type:"array",maxItems:1,uniqueItems:true,items:{type:"integer",maximum:5}}}};
    for(const second of ["007","7"]) {
        const query={page:["6",second]};
        const f=fields({request:{...row.request,query}},{},{...wire,parameters});
        assert.deepEqual(f.get(at+"/maxItems"),["violation","maxItems"]);
        assert.deepEqual(f.get(at+"/items/maximum"),["violation","maximum"]);
        if(second==="007") {
            assert.deepEqual(f.get(at+"/items"),["indeterminate","encoding"]);
            assert.equal(f.get(at+"/uniqueItems")[0],"indeterminate");
        } else assert.equal(f.get(at+"/uniqueItems")[0],"valid");
    }
});

test("Last-Page retains a boolean interpretation without preserving the header text",()=>{
    const at="/responses/200/headers/last-page/schema";
    for(const lastPage of [true,false]) {
        const text=String(lastPage).toUpperCase();
        const header=schema=>fields({lastPage},{},{...wire,responses:{
            200:{...response,headers:{"last-page":{schema}}},
        }});
        const flag=header({type:"boolean",enum:[lastPage]});
        assert.equal(flag.get(at+"/enum")[0],"valid");
        const string=header({type:"string",enum:[text],pattern:"^[A-Z]+$",minLength:7});
        assert.equal(string.get(at+"/type")[0],"valid");
        for(const k of ["enum","pattern","minLength"])assert.equal(string.get(at+"/"+k)[0],"indeterminate");
    }
});

test("an expense form converted to values is not a JSON body witness",()=>{
    const json=payload({type:"object",properties:{amount:{type:"string"}}});
    const multipart={"multipart/form-data":{schema:{type:"object"}}};
    const data={amount:1,billable:false,date:"2026-12-12T00:00:00Z",categoryId:"000000000000000000000002"};
    const request={...row.request,body:data};
    for(const operationId of ["createExpense","updateExpense"]) {
        for(const content of [json.content,{...json.content,...multipart}]) {
            const f=fields({operationId,request},{},{...wire,requestBody:{content}});
            assert.equal(f.get("/requestBody/required")[0],"valid");
            assert.deepEqual(f.get("/requestBody"),["indeterminate","media-type"]);
            assert.equal([...f.keys()].some(k=>k.startsWith("/requestBody/content/")),false);
        }
    }
    const valid=fields({request},{},{...wire,requestBody:json});
    assert.equal(valid.get("/requestBody/content/application~1json/schema/properties/amount/type")[0],"violation");
});
