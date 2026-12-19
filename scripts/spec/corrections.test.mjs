import { test } from "node:test";
import assert from "node:assert/strict";
import { loadCapture } from "./official.mjs";
import { applyCorrections, readInputs, exportedMatches } from "./corrections.mjs";
import { applyPatch, get, PatchError } from "./patch.mjs";
import { reapply } from "./patch-oracle.mjs";
import { canonical } from "./schema.mjs";

const inputs=readInputs();
const capture=loadCapture(inputs.corrections.capture);
const pick=(...ids)=>({...inputs.corrections,corrections:ids.map(id=>structuredClone(inputs.corrections.corrections.find(e=>e.id===id))),
    deviations:[],regularities:[],upstream:[],prose:[]});
const rules=result=>result.findings.map(f=>f.id+":"+f.rule);
const ROLES="/paths/~1v1~1workspaces/get/parameters/0";
const HOLIDAYS="/paths/~1v1~1workspaces~1{workspaceId}~1holidays/get/parameters";
const BALANCE="/paths/~1v1~1workspaces~1{workspaceId}~1time-off~1balance~1user~1{userId}/get/parameters/2";

test("the reviewed corrections apply in id order to the exact capture and reapply independently", ()=>{
    const result=applyCorrections(inputs.corrections,capture);
    assert.deepEqual(result.findings,[]);
    assert.equal(result.applied.length,inputs.corrections.corrections.length);
    assert.deepEqual(result.applied,[...result.applied].sort());
    assert.equal(canonical(reapply(capture.bytes.toString("utf8"),JSON.stringify(result.exported))),canonical(result.proposal));
    assert.notEqual(canonical(result.proposal),canonical(capture.doc));
    // The input is never changed.
    assert.equal(get(capture.doc,ROLES+"/schema/type"),"string");
});

test("RFC 6902 operations follow the standard, and the two appliers agree", ()=>{
    const doc={a:{b:[1,2,3],c:"x"},d:null};
    const ops=[{op:"test",path:"/a/b",value:[1,2,3]},{op:"add",path:"/a/b/-",value:4},{op:"add",path:"/a/b/0",value:0},
        {op:"remove",path:"/a/b/2"},{op:"replace",path:"/a/c",value:{y:1}},{op:"move",from:"/a/c",path:"/e"},
        {op:"copy",from:"/e",path:"/a/f"},{op:"add",path:"/~1slash~0tilde",value:true},{op:"test",path:"/d",value:null}];
    const one=applyPatch(doc,ops);
    assert.deepEqual(one,{a:{b:[0,1,3,4],f:{y:1}},d:null,e:{y:1},"/slash~tilde":true});
    assert.equal(canonical(reapply(JSON.stringify(doc),JSON.stringify(ops))),canonical(one));
    assert.deepEqual(doc,{a:{b:[1,2,3],c:"x"},d:null});
    for (const [op,rule] of [[{op:"test",path:"/a/b",value:[1,3,2]},"stale-test"],[{op:"remove",path:"/a/b/3"},"missing"],
        [{op:"add",path:"a/b",value:1},"invalid-pointer"],[{op:"add",path:"/a/~2",value:1},"invalid-pointer"],
        [{op:"replace",path:"/a/b/01",value:1},"invalid-pointer"],[{op:"jump",path:"/a"},"invalid-operation"],
        [{op:"test",path:"/nope",value:1},"stale-test"]]) {
        assert.throws(()=>applyPatch(doc,[op]),e=>e instanceof PatchError && e.rule===rule,JSON.stringify(op));
        assert.throws(()=>reapply(JSON.stringify(doc),JSON.stringify([op])));
    }
});

test("a raw enum is tested in its published order; a sorted copy from the comparison is stale", ()=>{
    const ok=pick("get-workspaces-of-user-roles-list");
    assert.deepEqual(rules(applyCorrections(ok,capture)),[]);
    const sorted=pick("get-workspaces-of-user-roles-list");
    const t=sorted.corrections[0].patch.find(op=>op.op==="test" && op.path===ROLES+"/schema");
    t.value={...t.value,enum:[...t.value.enum].sort()};
    assert.deepEqual(rules(applyCorrections(sorted,capture)),["get-workspaces-of-user-roles-list:stale-test"]);
    // The values keep their published order inside the new list.
    assert.deepEqual(get(applyCorrections(ok,capture).proposal,ROLES+"/schema/items/enum"),["WORKSPACE_ADMIN","OWNER","TEAM_MANAGER","PROJECT_MANAGER"]);
});

test("a parameter change needs a test of name and location; a test of the value alone is refused", ()=>{
    const input=pick("get-balances-for-user-page-integer");
    input.corrections[0].patch=input.corrections[0].patch.filter(op=>!op.path.endsWith("/name"));
    const result=applyCorrections(input,capture);
    assert.deepEqual(rules(result),["get-balances-for-user-page-integer:index-identity"]);
    assert.match(result.findings[0].toString(),/S1 failed \[get-balances-for-user-page-integer\] index-identity: .* Next: Test .*\/name and .*\/in first\./);
    // Control: with both identity tests the same patch applies, and only
    // the type changes; the published default and bound stay.
    const control=applyCorrections(pick("get-balances-for-user-page-integer"),capture);
    assert.deepEqual(rules(control),[]);
    assert.deepEqual(get(control.proposal,BALANCE+"/schema"),{maximum:1000,type:"integer",default:""});
});

function swapped(doc,at,i,j) {
    const copy=structuredClone(doc);
    const list=get(copy,at);
    [list[i],list[j]]=[list[j],list[i]];
    return copy;
}
const variant=doc=>({...capture,doc});

test("a shifted or reordered parameter makes the stale patch fail before any output exists", ()=>{
    const input=pick("get-balances-for-user-page-integer");
    const params=BALANCE.slice(0,-2);
    const reordered=applyCorrections(input,variant(swapped(capture.doc,params,2,3)));
    assert.deepEqual(rules(reordered),["get-balances-for-user-page-integer:stale-test"]);
    assert.equal(reordered.proposal,undefined);
    const shifted=structuredClone(capture.doc);
    get(shifted,params).splice(1,0,{name:"inserted",in:"query",schema:{type:"string"}});
    const result=applyCorrections(input,variant(shifted));
    assert.deepEqual(rules(result),["get-balances-for-user-page-integer:stale-test"]);
    assert.equal(result.proposal,undefined);
});

test("the three missing page parameters are appended after identifying every existing parameter", ()=>{
    const ids=["get-custom-fields-of-project-page-parameter","get-holidays-page-parameter","of-workspace-page-parameter"];
    const result=applyCorrections(pick(...ids),capture);
    assert.deepEqual(rules(result),[]);
    for (const path of [HOLIDAYS,"/paths/~1v1~1workspaces~1{workspaceId}~1custom-fields/get/parameters",
        "/paths/~1v1~1workspaces~1{workspaceId}~1projects~1{projectId}~1custom-fields/get/parameters"]) {
        const list=get(result.proposal,path);
        assert.equal(list.at(-1).name,"page");
        assert.equal(list.filter(p=>p.name==="page").length,1);
        assert.deepEqual(list.slice(0,-1),get(capture.doc,path));
    }
    // An identity test missing on one existing parameter is refused.
    const partial=pick("get-holidays-page-parameter");
    partial.corrections[0].patch=partial.corrections[0].patch.filter(op=>op.path!==HOLIDAYS+"/1/in");
    assert.deepEqual(rules(applyCorrections(partial,capture)),["get-holidays-page-parameter:untested-insertion"]);
    // A page parameter that already exists is not inserted again.
    const doubled=structuredClone(capture.doc);
    get(doubled,HOLIDAYS).push({name:"page",in:"query",schema:{type:"integer"}});
    const again=pick("get-holidays-page-parameter");
    again.corrections[0].patch.splice(-1,0,{op:"test",path:HOLIDAYS+"/2/name",value:"page"},{op:"test",path:HOLIDAYS+"/2/in",value:"query"});
    assert.deepEqual(rules(applyCorrections(again,variant(doubled))),["get-holidays-page-parameter:not-absent"]);
});

test("an untested replacement and an untested insertion are refused", ()=>{
    const replace=pick("cost-rate-dto-v1-nullable");
    replace.corrections[0].patch=[{op:"replace",path:"/components/schemas/CostRateDtoV1/type",value:"object"}];
    assert.deepEqual(rules(applyCorrections(replace,capture)),["cost-rate-dto-v1-nullable:untested-change"]);
    const insert=pick("cost-rate-dto-v1-nullable");
    insert.corrections[0].patch=insert.corrections[0].patch.filter(op=>op.op!=="test");
    assert.deepEqual(rules(applyCorrections(insert,capture)),["cost-rate-dto-v1-nullable:untested-insertion"]);
    const present=pick("cost-rate-dto-v1-nullable");
    present.corrections[0].patch[1]={op:"add",path:"/components/schemas/CostRateDtoV1/type",value:"object"};
    assert.deepEqual(rules(applyCorrections(present,capture)),["cost-rate-dto-v1-nullable:not-absent"]);
});

test("an invalid pointer, a wrong input hash, conflicting changes and an unsorted list are refused", ()=>{
    const invalid=pick("cost-rate-dto-v1-nullable");
    invalid.corrections[0].patch[1]={op:"add",path:"/components/schemas/CostRateDtoV1/~2",value:true};
    assert.deepEqual(rules(applyCorrections(invalid,capture)),["cost-rate-dto-v1-nullable:invalid-pointer"]);
    const hash=pick("cost-rate-dto-v1-nullable");
    hash.inputSha256="0".repeat(64);
    assert.deepEqual(rules(applyCorrections(hash,capture)),["undefined:input-hash"]);
    const other=loadCapture("rest-2026-11-29");
    assert.deepEqual(rules(applyCorrections(pick("cost-rate-dto-v1-nullable"),other)),["undefined:input-hash"]);
    const conflict=pick("cost-rate-dto-v1-nullable","hourly-rate-dto-v1-nullable");
    conflict.corrections[1].patch=[...structuredClone(conflict.corrections[0].patch)];
    assert.deepEqual([...new Set(rules(applyCorrections(conflict,capture)))],["hourly-rate-dto-v1-nullable:conflict"]);
    const order=pick("hourly-rate-dto-v1-nullable","cost-rate-dto-v1-nullable");
    assert.deepEqual(rules(applyCorrections(order,capture)),["undefined:order"]);
    // Control: the same two entries in id order apply.
    assert.deepEqual(rules(applyCorrections(pick("cost-rate-dto-v1-nullable","hourly-rate-dto-v1-nullable"),capture)),[]);
});

test("the exported patch must recover the proposal under the independent applier", ()=>{
    const result=applyCorrections(pick("cost-rate-dto-v1-nullable","hourly-rate-dto-v1-nullable"),capture);
    assert.equal(exportedMatches(capture.bytes,result.exported,result.proposal),true);
    assert.equal(exportedMatches(capture.bytes,result.exported.slice(0,-1),result.proposal),false);
    assert.equal(exportedMatches(capture.bytes,[...result.exported,{op:"test",path:"/openapi",value:"3.1.0"}],result.proposal),false);
});

test("Feature keeps the December value CUSTOM_ROLES in its list", ()=>{
    const result=applyCorrections(pick("feature-list"),capture);
    assert.deepEqual(rules(result),[]);
    const feature=get(result.proposal,"/components/schemas/Feature");
    assert.equal(feature.type,"array");
    assert.ok(feature.items.enum.includes("CUSTOM_ROLES"));
    assert.deepEqual(feature.items,get(capture.doc,"/components/schemas/Feature/oneOf/0"));
    assert.equal("oneOf" in feature,false);
});
