import test from "node:test";
import assert from "node:assert/strict";
import { loadSpecFile, SPEC_PATHS } from "../official-openapi-report.mjs";
import { wireForm, paired } from "./wire-form.mjs";

function example(key="Header",id="id",version="/v1") {
    const op={operationId:"item",responses:{"200":{description:"OK"}},
        parameters:[{in:"path",name:id,required:true,schema:{type:"string"}}]};
    const path=version+"/items/{"+id+"}";
    const doc={openapi:"3.0.1",paths:{[path]:{get:op}},
        components:{securitySchemes:{[key]:{type:"apiKey",in:"header",name:"X-Id"}}},
        servers:[{url:"https://example.org/api"+(version?"":"/v1")}],security:[{[key]:[]}]};
    return {doc,op,path};
}
const first = doc=>[...wireForm(doc).operations.values()][0].wire;

test("wire identity ignores path variable and scheme names and keeps the joined service and effective security",()=>{
    const left=example(),right=example("Other","resource","");
    right.op.operationId="changed";
    assert.deepEqual(first(left.doc),first(right.doc));
    right.op.security=[];
    assert.notDeepEqual(first(left.doc),first(right.doc));
    delete right.op.security;
    right.op.servers=[{url:"https://reports.example.org/v1"}];
    assert.notDeepEqual(first(left.doc),first(right.doc));
    assert.equal(paired(wireForm(left.doc),wireForm(right.doc)).length,1);
});

test("preserve alternative credentials, distinguish requiring both and reject unknown schemes",()=>{
    const {doc,op}=example();
    doc.components.securitySchemes.Token={type:"apiKey",in:"header",name:"X-Token"};
    op.security=[{Header:[]},{Token:[]}];
    const alternatives=first(doc);
    op.security.reverse();
    assert.deepEqual(first(doc),alternatives);
    op.security=[{Header:[],Token:[]}];
    assert.notDeepEqual(first(doc),alternatives);
    op.security=[{Unknown:[]}];
    assert.throws(()=>first(doc),/security/);
});

test("an ambiguous, unmatched or unsupported operation fails before any measurement",()=>{
    const {doc,path}=example();
    const other=structuredClone(doc);
    other.paths[path].post=other.paths[path].get;
    delete other.paths[path].get;
    assert.throws(()=>paired(wireForm(doc),wireForm(other)),/Unmatched/);
    doc.paths["/items/{id}"]=doc.paths[path];
    assert.throws(()=>wireForm(doc),/Ambiguous/);
    delete doc.paths["/items/{id}"];
    doc.paths[path].get.callbacks={};
    assert.throws(()=>wireForm(doc),/Unsupported/);
});

test("the two pinned inputs match once per route, with each side's own identifiers",()=>{
    const docs=Object.values(SPEC_PATHS).map(path=>wireForm(loadSpecFile(path)));
    const pairs=paired(...docs);
    // The frozen Clockify snapshot for the migration contains exactly 175 routes.
    assert.equal(pairs.length,175);
    for (const side of [0,1]) assert.equal(new Set(pairs.map(row=>row[side].operationId)).size,175);
    const [source,local]=pairs.find(([x])=>x.key==="GET /workspaces/{}/clients");
    assert.equal(source.pointer,"/paths/~1v1~1workspaces~1{workspaceId}~1clients/get");
    assert.deepEqual(source.wire.endpoints,local.wire.endpoints);
    assert.deepEqual(source.wire.security,local.wire.security);
});

test("security alternatives and server choices compare as sets, invalid values fail",()=>{
    const {doc,op,path}=example(), baseline=first(doc);
    op.security=[...doc.security,...doc.security];
    assert.deepEqual(first(doc),baseline);
    op.security=null;
    assert.throws(()=>first(doc),/security/);
    delete op.security;
    doc.components.securitySchemes.Header.type="http";
    assert.throws(()=>first(doc),/security/);
    doc.components.securitySchemes.Header.type="apiKey";
    doc.paths[path].servers=[{url:"https://a"},{url:"https://b"},{url:"https://a"}];
    const endpoints=["https://a/v1/items/{}","https://b/v1/items/{}"];
    assert.deepEqual(first(doc).endpoints,endpoints);
    doc.paths[path].servers=[{url:"https://b"},{url:"https://a"}];
    assert.deepEqual(first(doc).endpoints,endpoints);
    op.servers=[{url:"https://{region}.example.org"}];
    assert.throws(()=>first(doc),/Unsupported service/);
    op["x-clockify-host"]="https://unknown";
    op.servers=[{url:"https://example.org"}];
    assert.throws(()=>first(doc),/disagree/);
    delete op.servers;
    delete doc.paths[path].servers;
    assert.throws(()=>first(doc),/Unlisted/);
});

test("invalid service lists and nonstring credentials cannot silently fall back",()=>{
    const {doc,op}=example();
    for(const servers of [null,{},[null]]) {
        op.servers=servers;
        assert.throws(()=>first(doc),/Unsupported service/);
    }
    delete op.servers;
    doc.components.securitySchemes.Header.name=3;
    assert.throws(()=>first(doc),/Unsupported security/);
    doc.components.securitySchemes.Header.name="X-Id";
    doc.components.securitySchemes.B={type:"apiKey",name:"X-B",in:"header"};
    op.security=[{Header:[],B:[]},{Header:[]}];
    const wire=first(doc);
    op.security=[{Header:[]},{B:[],Header:[]}];
    assert.deepEqual(first(doc),wire);
});
