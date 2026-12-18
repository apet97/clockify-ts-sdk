import test from "node:test";
import assert from "node:assert/strict";
import {checkResource,resourceNames} from "./resources.mjs";

const ops=new Map(["create","get","list","update","delete"].map(k=>[k,{operationId:k,action:"projects."+k}]));
const claim=(operation,id,family,subject,label="unknown",value)=>[id,{op:ops.get(operation),
    claim:{id,label,family,subject,value,field:id==="rate"?"rateHolder":id}}];
const index=new Map([
    claim("create","id","effect","generated","observed",{rule:"generated",to:"id"}),
    claim("create","name","effect","echo","observed",{rule:"echo",from:"body.name",to:"name"}),
    claim("create","client","effect","echo"),claim("create","rate","effect","identity"),
    claim("list","query","effect","filter"),claim("update","omit","clears"),claim("create","sent","errors","applied"),
]);
const map={resource:"project",operations:Object.fromEntries([...ops.keys()].map(k=>[k,k])),identity:["id"],match:["name","client"],
    search:{operation:"list",filters:["query"]},generated:["id"],omission:["omit"],rates:["rate"],applied:["sent"],
    limitations:{match:"Confirm the record by reading it back.",search:"Read all relevant states before matching.",
        applied:"Do not resend when applied is unknown.",changes:"Check the holder before changing a rate."}};

test("resource maps carry operation-specific references, never decisions of their own",()=>{
    assert.deepEqual(resourceNames.toSorted(),["client","project","tag","task","timeEntry"]);
    checkResource(map,ops,index);
    for(const change of [
        r=>r.resource="missing",r=>r.search.operation="get",r=>r.match[0]="missing",
        r=>r.match[0]={rule:"echo"},r=>r.generated=["name"],r=>r.identity=["query"],
        r=>r.applied=["id"],r=>r.omission=["name"],r=>r.search.filters=["client"],
        r=>r.operations.list="delete",r=>r.limitations=[],r=>r.search.pageSize=500,
        r=>r.rates=["query"],r=>r.rates=["client"],r=>r.operations.update="not-here",r=>r.match=["client"],
        r=>r.limitations=["ok"],r=>delete r.limitations.match,r=>delete r.limitations.search,
        r=>r.limitations.changes="  ",r=>r.identity=["id","id"],
    ]) {
        const x=structuredClone(map);
        change(x);
        assert.throws(()=>checkResource(x,ops,index),/resource|Resource/,String(change));
    }
    const other=new Map(index);
    other.set("query",{...index.get("query"),op:{operationId:"tags",action:"tags.list"}});
    assert.throws(()=>checkResource(map,ops,other),/resource/);
});

test("a controlled refusal for another user does not resolve this create",()=>{
    const entries=new Map([...ops].map(([key,op])=>[key,{...op,action:"timeEntries."+(key==="list"?"listForUser":key)}]));
    entries.set("other",{operationId:"other",action:"timeEntries.createForUser"});
    const data=new Map([...index].map(([key,x])=>[key,{op:entries.get(x.op.operationId),claim:x.claim}]));
    data.set("otherRefusal",{op:entries.get("other"),claim:{...data.get("sent").claim,id:"otherRefusal"}});
    data.set("name",{op:entries.get("create"),claim:{...data.get("name").claim,
        value:{rule:"echo",from:"body.description",to:"description"}}});
    const valid={...map,resource:"timeEntry",applied:["sent","otherRefusal"]};
    checkResource(valid,entries,data);
    assert.throws(()=>checkResource({...valid,applied:["otherRefusal"]},entries,data),/resource.*applied/);
});

test("a match field may come from the body, a default or the caller and path, and must name its rule",()=>{
    const extra=new Map([...index,
        claim("create","archived","effect","default"),claim("create","owner","effect","fromContext"),
        claim("create","started","effect","default","observed",{rule:"default",to:"archived",default:false}),
        claim("create","wrongRule","effect","default","observed",{rule:"echo",from:"body.x",to:"x"}),
        claim("create","listFilter","effect","filter"),
    ]);
    checkResource({...map,match:["name","client","archived","owner","started"]},ops,extra);
    for(const id of ["wrongRule","listFilter"]) {
        assert.throws(()=>checkResource({...map,match:["name",id]},ops,extra),/resource/,id);
    }
});

test("the five resources carry no echo that their create request cannot send",async()=>{
    const {check}=await import("./check.mjs");
    const model=check(),subjects=new Map();
    for(const file of model.resources.values())for(const id of file.match)subjects.set(id,model.index.get(id).claim.subject);
    assert.equal(subjects.get("postWorkspacesWorkspaceIdTimeEntries.fromContext.userId"),"fromContext");
    assert.equal(subjects.get("addTaskOnProject.fromContext.projectId"),"fromContext");
    for(const op of ["postWorkspacesWorkspaceIdTags","createProject","postWorkspacesWorkspaceIdClients"]) {
        assert.equal(subjects.get(op+".default.archived"),"default",op);
    }
});
