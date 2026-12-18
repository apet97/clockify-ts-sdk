import { test } from "node:test";
import assert from "node:assert/strict";
import { pairedFacts, summarize } from "./facts.mjs";

const wire=type=>({method:"POST",parameters:{},requestBody:{content:{"application/json":{schema:{type}}}},
    responses:{201:{content:{"application/json":{schema:{type:"object",properties:{name:{type:"string"}}}}}}}});
const observed={record:{pool:"derive",feature:"testkit",cassette:"testkit-basic-123.json"},
    row:{method:"POST",operationId:"post",status:201,path:"/tags",request:{path:"/tags",body:123,query:{}},response:{name:"Example"}},
    run:{settings:{},recordedAt:"2026-12-17T00:00:00Z"},index:0};

test("violations attach to a recorded wire position, including the case where both contracts fail",()=>{
    const at="/requestBody/content/application~1json/schema/type";
    for(const [a,b,expected] of [["string","integer","official"],["integer","string","local"],
        ["string","boolean","both"],["integer","number","consistent"]]){
        const pair=pairedFacts(wire(a),wire(b),observed);
        assert.equal(summarize(at,pair),expected);
    }
});
test("no missing or masked facet can be evidence for a change",()=>{
    const from=wire("string"),to=wire("string"),at="/responses/201/content/application~1json/schema/properties/name";
    from.responses[201].content["application/json"].schema.properties.name.enum=["X"];
    const pair=pairedFacts(from,to,observed);
    assert.equal(summarize(at+"/enum",pair),"indeterminate");
    assert.equal(summarize(at+"/unseen",pair),"unseen");
});

test("a later matching array item cannot erase a violation at the same schema path",()=>{
    const doc=wire("array");
    doc.requestBody.content["application/json"].schema.items={type:"object",required:["archived","name"]};
    const body=[{name:"Example"},{archived:true,name:"Example"}];
    const pair=pairedFacts(doc,wire("array"),{...observed,row:{...observed.row,request:{...observed.row.request,body}}});
    const path="/requestBody/content/application~1json/schema/items/required";
    assert.equal(summarize(path,pair),"official");
    const {members}=pair.official.get(path);
    assert.deepEqual(members.get("archived"),{state:"violation",reason:"missing-key"});
    assert.equal(members.get("name").state,"valid");
    assert.equal(pair.official.get(path).count,4);
});
test("a binary-only schema cannot be assumed to accept a recorded JSON value",()=>{
    const b={...wire("string"),requestBody:{content:{"application/octet-stream":{}}}};
    const pair=pairedFacts(wire("string"),b,observed);
    assert.equal(summarize("/requestBody/content/application~1json/schema/type",pair),"indeterminate");
});
test("changing the status of an accepted request leaves the full response under test",()=>{
    const a=wire("integer"),b=wire("integer");
    delete a.responses[201];
    const pair=pairedFacts(a,b,observed);
    assert.equal(summarize("/responses/201",pair),"official");
    assert.equal(summarize("/responses/201/content/application~1json/schema/properties/name/type",pair),"indeterminate");
});
test("joining many outcomes never erases one side's reason",()=>{
    const a=wire("string"),b=wire("string");
    a.requestBody.content["application/json"].schema.enum=["hidden"];
    const pair=pairedFacts(a,b,{...observed,row:{...observed.row,request:{...observed.row.request,body:"redacted"}}});
    const p="/requestBody/content/application~1json/schema";
    assert.equal(summarize(p+"/enum",pair),"indeterminate");
    assert.equal(summarize(p+"/type",pair),"consistent");
    assert.equal(pair.official.get(p+"/enum").reason,"masked");
});
test("a historical row emits status and numeric code only",()=>{
    const old={record:{pool:"historical",feature:"matrix",cassette:"matrix.json"},run:{},row:{status:403,code:501}};
    const build=type=>({responses:{403:{content:{"application/json":{schema:{properties:{code:{type}},required:["name"]}}}}}});
    const p=pairedFacts(build("string"),build("integer"),old);
    assert.deepEqual([...p.official.keys()],["/responses/403/status","/responses/403/content/application~1json/schema/properties/code/type"]);
    assert.equal(summarize([...p.official.keys()][1],p),"official");
});

test("response range and exact selectors compare the same value",()=>{
    const a=wire("integer"),b=wire("integer");
    const invalid={content:{"application/json":{schema:{type:"boolean"}}}};
    a.responses={"2XX":invalid};
    b.responses={201:invalid};
    const pair=pairedFacts(a,b,observed);
    for(const key of ["201","2XX"]) {
        assert.equal(summarize("/responses/"+key,pair),"both");
        assert.equal(summarize("/responses/"+key+"/content/application~1json/schema/type",pair),"unseen");
    }
});
test("local violations still need repair when the other side cannot decide",()=>{
    const b={...wire("string"),requestBody:{content:{"application/octet-stream":{}}}};
    const pair=pairedFacts(b,wire("string"),observed);
    assert.equal(summarize("/requestBody/content/application~1json/schema/type",pair),"local");
});
test("an uncertain member remains uncertain after a fitting instance",()=>{
    const doc=wire("array");
    doc.requestBody.content["application/json"].schema.items={type:"object",required:["archived"]};
    const body=[{},{archived:true}];
    const pair=pairedFacts(doc,wire("array"),{...observed,run:{...observed.run,recordedAt:"2026-10-01T00:00:00Z"},
        row:{...observed.row,request:{...observed.row.request,body}}});
    const path="/requestBody/content/application~1json/schema/items/required";
    assert.equal(summarize(path,pair),"indeterminate");
    assert.deepEqual(pair.official.get(path).members.get("archived"),{state:"indeterminate",reason:"incomplete-projection"});
});

test("historical outcomes select wildcards but never derive shape from an unrelated payload",()=>{
    const h={record:{pool:"historical",feature:"matrix",cassette:"entry.json"},run:{},row:{...observed.row,status:403,code:501}};
    const bad={schema:{properties:{code:{type:"string"}}}};
    const doc=key=>({responses:{403:{content:{[key]:bad}}}});
    const a=pairedFacts(doc("*/*"),doc("application/json"),h);
    assert.equal(Object.hasOwn(a.view,"historical"),false);
    assert.equal(a.view.responseBody,"retained");
    for(const name of ["*~1*","application~1json"]) {
        assert.equal(summarize("/responses/403/content/"+name,a),"both");
        assert.equal(summarize("/responses/403/content/"+name+"/schema/properties/code/type",a),"unseen");
    }
    const b=pairedFacts(doc("text/plain"),doc("application/vnd.app+json"),h);
    assert.equal(b.official.get("/responses/403").reason,"media-type");
    assert.equal(b.local.size,2);
    const c=pairedFacts({responses:{403:{}}},doc("application/json"),h);
    assert.equal(c.official.get("/responses/403").reason,"no-schema");
});
test("pair the media and status actually selected on each side for both directions",()=>{
    const doc=(status,media)=>({parameters:{},requestBody:{content:{[media]:{schema:{type:"boolean"}}}},
        responses:{[status]:{content:{[media]:{schema:{type:"boolean"}}}}}});
    for(const [k,media] of [["2XX","*/*"],["default","application/vnd.test+json"]]){
        const pair=pairedFacts(doc(k,media),doc(201,"application/json"),observed);
        for(const [at,prefix] of [[media.replace("/","~1"),"/responses/"+k],["application~1json","/responses/201"]]){
            assert.equal(summarize(prefix,pair),"both");
            assert.equal(summarize("/requestBody/content/"+at,pair),"both");
            assert.equal(summarize(prefix+"/content/"+at+"/schema/type",pair),"unseen");
        }
    }
});
test("a missing response belongs to the replaced selector, never an unrelated deep use",()=>{
    const none={...wire("integer"),responses:{}};
    for(const sel of ["2XX","default"]){
        const range={...wire("integer"),responses:{[sel]:wire("integer").responses[201]}};
        const at="/responses/"+sel+"/content/application~1json/schema/properties/name/type";
        assert.equal(summarize(at,pairedFacts(none,range,observed)),"unseen");
        assert.equal(summarize("/responses/"+sel,pairedFacts(none,range,observed)),"official");
        range.responses[sel].content["application/json"].schema.properties.name.type="integer";
        assert.equal(summarize(at,pairedFacts(range,none,observed)),"unseen");
        assert.equal(summarize("/responses/"+sel,pairedFacts(range,none,observed)),"both");
    }
});

test("the changed exclusivity flag is checked at the numeric boundary",()=>{
    for(const bound of ["minimum","maximum"]) {
        const flag=bound==="minimum"?"exclusiveMinimum":"exclusiveMaximum";
        const at="/requestBody/content/application~1json/schema/"+flag;
        const base=wire("number");
        const schema=base.requestBody.content["application/json"].schema;
        schema[bound]=123;
        const strict=structuredClone(base);
        strict.requestBody.content["application/json"].schema[flag]=true;
        assert.equal(summarize(at,pairedFacts(base,strict,observed)),"local",flag);
        assert.equal(summarize(at,pairedFacts(strict,base,observed)),"official",flag);
        const inside=bound==="minimum"?124:122;
        const row={...observed.row,request:{...observed.row.request,body:inside}};
        assert.equal(summarize(at,pairedFacts(base,strict,{...observed,row})),"consistent");
        const outside=bound==="minimum"?122:124;
        const bad={...row,request:{...row.request,body:outside}};
        const pair=pairedFacts(base,strict,{...observed,row:bad});
        assert.equal(summarize(at.slice(0,at.lastIndexOf("/")+1)+bound,pair),"both");
    }
});

test("a recursive property's own null rule neither inherits nor changes a referring alias",async()=>{
    const {WireReader}=await import("./schema.mjs");
    const at="/responses/201/content/application~1json/schema/properties/parent/nullable";
    function recursive(root,edge,alias) {
        const ref={$ref:"#/node"};
        const doc={node:{type:"object",nullable:root,properties:{parent:edge===null?ref:{...ref,nullable:edge}}}};
        const out=wire("integer");
        out.responses[201].content["application/json"].schema=new WireReader(doc).schema({...ref,nullable:alias});
        return out;
    }
    for(const response of [{parent:null},{parent:{parent:null}}]){
        const obs={...observed,row:{...observed.row,response}};
        for(const root of [false,true])for(const alias of [false,true]){
            const allowed=recursive(root,true,alias),denied=recursive(root,false,alias),inherited=recursive(root,null,alias);
            assert.equal(summarize(at,pairedFacts(denied,allowed,obs)),"official");
            assert.equal(summarize(at,pairedFacts(allowed,denied,obs)),"local");
            assert.equal(summarize(at,pairedFacts(inherited,allowed,obs)),root?"consistent":"official");
            assert.equal(summarize(at,pairedFacts(denied,inherited,obs)),root?"official":"both");
        }
    }
    const top={...observed,row:{...observed.row,response:{parent:7}}};
    const pair=pairedFacts(recursive(false,true,false),recursive(false,false,false),top);
    assert.equal(summarize(at,pair),"unseen");
    assert.equal(summarize("/responses/201/content/application~1json/schema/type",pair),"both");
});
