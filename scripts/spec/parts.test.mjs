import test from "node:test";
import assert from "node:assert/strict";
import { WireReader } from "./schema.mjs";
import { parameters, payload } from "./parts.mjs";

const pathVar = name => ({in:"path",name,required:true,schema:{type:"string"}});
const page = {in:"query",name:"page",schema:{type:"integer"}};

test("path parameters follow slots, query names survive reordering, operation overrides path",()=>{
    const doc={base:[pathVar("id"),page],specific:[pathVar("target"),{...page,required:true}]};
    const reader=new WireReader(doc);
    const left=parameters(reader,"/a/{id}/b/{target}",doc.base,doc.specific);
    const right=parameters(reader,"/a/{source}/b/{id}",[],[{...page,required:true,style:"form",explode:true},
        pathVar("id"),pathVar("source")]);
    assert.deepEqual(left,right);
    assert.equal(reader.origin(left,"query:page"),"/specific/1");
    assert.equal(left["query:page"].required,true);
    assert.equal(reader.origin(left["path:0"].schema,"type"),"/base/0/schema/type");
    assert.throws(()=>parameters(reader,"/",[],[page,page]),/Duplicate/);
    assert.throws(()=>parameters(reader,"/{missing}",[],[]),/Missing/);
    assert.throws(()=>parameters(reader,"/",[],[pathVar("other")]),/Unmatched/);
    assert.notDeepEqual(parameters(reader,"/",[],[page]),parameters(reader,"/",[],[{...page,explode:false}]));
});

test("response header values matter, casing and descriptions do not",()=>{
    const response=(name,type,description)=>({headers:{[name]:{schema:{type},description}}});
    const normalize=part=>payload(new WireReader(part),part,"response");
    const base=normalize(response("Last-Page","boolean","last"));
    assert.deepEqual(base,normalize(response("last-page","boolean","new")));
    assert.notDeepEqual(base,normalize(response("Last-Page","string","last")));
    assert.deepEqual(normalize({description:"Empty"}),{});
    assert.notDeepEqual(normalize({}),normalize({content:{"application/json":{}}}));
});

test("body presence, media, required flags, part encoding and nested references are preserved",()=>{
    const ref={$ref:"#/body"};
    const doc={body:{required:true,content:{"multipart/form-data":{
        schema:{type:"object"},encoding:{file:{contentType:"application/pdf"}}}}}};
    const reader=new WireReader(doc);
    assert.deepEqual(payload(reader,ref,"request"),doc.body);
    assert.notDeepEqual(payload(reader,ref,"request"),payload(reader,{...doc.body,required:false},"request"));
    assert.throws(()=>payload(reader,{content:{"a/b":{unknown:true}}},"request"),/Unsupported/);
});

test("part annotations cannot affect a request and invalid parameter styles are explicit",()=>{
    const reader=new WireReader({});
    const request={content:{"multipart/form-data":{encoding:{file:{contentType:"image/png","x-note":7}}}}};
    assert.deepEqual(payload(reader,request,"request").content["multipart/form-data"].encoding.file,{contentType:"image/png"});
    assert.throws(()=>parameters(reader,"/",[],[{...page,style:"xml"}]),/Unsupported/);
    assert.throws(()=>parameters(reader,"/",[],[{...page,explode:1}]),/boolean/);
});

test("read every declared operation part from both contracts",async()=>{
    const {loadSpecFile,SPEC_PATHS,HTTP_METHODS}=await import("../official-openapi-report.mjs");
    for (const file of Object.values(SPEC_PATHS)) {
        const doc=loadSpecFile(file),reader=new WireReader(doc);
        let count=0;
        for(const [path,item] of Object.entries(doc.paths)) for(const method of HTTP_METHODS) {
            const op=item[method];
            if(!op) continue;
            count++;
            parameters(reader,path,item.parameters,op.parameters);
            if (op.requestBody) payload(reader,op.requestBody,"request");
            for (const value of Object.values(op.responses)) payload(reader,value,"response");
        }
        assert.equal(count,175);
    }
});

test("a shared referenced header keeps its definition pointer and ignores header case",()=>{
    const doc={header:{name:"X-Flag",in:"header",schema:{type:"string"}}};
    const reader=new WireReader(doc);
    const params=parameters(reader,"/",[{$ref:"#/header"}]);
    assert.deepEqual(params,parameters(reader,"/",[],[{...doc.header,name:"x-flag"}]));
    assert.equal(reader.origin(params,"header:x-flag"),"/header");
    const encode=part=>payload(reader,{content:{"multipart/form-data":{encoding:{file:part}}}},"request");
    assert.throws(()=>encode({style:"form"}),/Unsupported.*style/);
    assert.throws(()=>encode({contentType:3}),/contentType/);
    doc.header.explode=null;
    assert.throws(()=>parameters(reader,"/",[doc.header]),/\/header\/explode/);
});
