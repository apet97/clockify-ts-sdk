import test from "node:test";
import assert from "node:assert/strict";
import {checkResource,resourceNames} from "./resources.mjs";

const ops=new Map(["create","get","list","update","delete"].map(k=>[k,{operationId:k,action:"projects."+k}]));
const claim=(operation,id,family,subject,label="unknown",value)=>[id,{op:ops.get(operation),claim:{id,label,family,subject,value}}];
const index=new Map([
    claim("create","id","effect","generated","observed",{rule:"generated",to:"id"}),
    claim("create","name","effect","echo","observed",{rule:"echo",from:"body.name",to:"name"}),
    claim("create","client","effect","echo"),claim("create","rate","effect","identity"),
    claim("list","query","effect","filter"),claim("update","omit","clears"),claim("create","sent","errors","applied"),
]);
const map={resource:"project",operations:Object.fromEntries([...ops.keys()].map(k=>[k,k])),identity:["id"],match:["name","client"],
    search:{operation:"list",filters:["query"]},generated:["id"],omission:["omit"],rates:["rate"],applied:["sent"],
    limitations:["Manual read-back while match fields or search are unknown.","Do not resend when applied is unknown."]};

test("resource maps carry operation-specific references, never decisions of their own",()=>{
    assert.deepEqual(resourceNames.toSorted(),["client","project","tag","task","timeEntry"]);
    checkResource(map,ops,index);
    for(const change of [
        r=>r.resource="missing",r=>r.search.operation="get",r=>r.match[0]="missing",
        r=>r.match[0]={rule:"echo"},r=>r.generated=["name"],r=>r.identity=["query"],
        r=>r.applied=["id"],r=>r.omission=["name"],r=>r.search.filters=["client"],
        r=>r.operations.list="delete",r=>r.limitations=[],r=>r.search.pageSize=500,
        r=>r.rates=["query"],r=>r.operations.update="not-here",r=>r.match=["client"],
    ]) {
        const x=structuredClone(map);
        change(x);
        assert.throws(()=>checkResource(x,ops,index),/resource|Resource/,String(change));
    }
    const other=new Map(index);
    other.set("query",{...index.get("query"),op:{operationId:"tags",action:"tags.list"}});
    assert.throws(()=>checkResource(map,ops,other),/resource/);
});
