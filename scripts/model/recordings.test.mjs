import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from 'node:fs';
import {createHash} from "node:crypto";
import {contextOf,applies} from "./context.mjs";
import ledger from "../../spec/evidence/live-probe-ledger.json" with {type:"json"};
import { recordings, decode, registry } from "./recordings.mjs";

const sources=recordings();
const find=pool=>ledger.elevation.runs.find(r=>r.pool===pool);
const ref=(record,index=0)=>record.cassette+"#rows/"+index;

function assignment(rows,pool="derive") {
    const feature="capabilities";
    const bytes=Buffer.from(JSON.stringify({schemaVersion:1,feature,rows}));
    const record={feature,pool,sha256:createHash("sha256").update(bytes).digest("hex"),calls:rows.length};
    const run=decode(record,bytes);
    assert.deepEqual(JSON.parse(bytes).rows,rows);
    return run.rows.map((row,index)=>({record,run,row,index}));
}
const workspaceId="000000000000000000000001",userId="000000000000000000000002";
const combined="team_manager+project_manager";
const actor={id:userId,roles:[{role:"TEAM_MANAGER"}]};
const roster={case:"sweep-roster",method:"GET",operationId:"findWorkspaceUsers",path:"/workspaces/{workspaceId}/users",
    role:"owner",status:200,lastPage:true,response:[actor],
    request:{path:"/workspaces/"+workspaceId+"/users",query:{"include-roles":"true","page-size":"200"}}};
const identity={case:"identity-entry",method:"POST",operationId:"postWorkspacesWorkspaceIdTimeEntries",
    path:"/workspaces/{workspaceId}/time-entries",role:combined,status:201,response:{workspaceId,userId},
    request:{path:"/workspaces/"+workspaceId+"/time-entries"}};
const grant={case:"combined-grant",method:"POST",operationId:"giveUserManagerRole",
    path:"/workspaces/{workspaceId}/users/{userId}/roles",role:"owner",status:200};

test("a retained request must match its recorded operation, including the workspace and path slots",()=>{
    const root="/workspaces/"+workspaceId;
    const actual=path=>({...roster,request:{...roster.request,path}});
    assert.equal(assignment([actual(root+"/users")])[0].row.operationId,"findWorkspaceUsers");
    for(const path of [root+"/projects","/workspaces/other/users","/workspaces//users",root,
        root+"/users/other",undefined,root+"/users?page=1",root+"/users#name"]) {
        assert.throws(()=>assignment([actual(path)]),/Invalid recorded request path/);
    }
    const role=id=>({...grant,request:{path:root+"/users/"+id+"/roles",query:{}}});
    assert.equal(assignment([role(userId)])[0].row.operationId,grant.operationId);
    assert.throws(()=>assignment([role("other")]),/Invalid recorded request path/);
});

test("a temporary manager grant does not apply retroactively to the caller's identity entry",()=>{
    const later={...identity,case:"managed-write"};
    const [,before,,after]=assignment([roster,identity,grant,later]);
    assert.equal(contextOf(before).role,"team_manager");
    assert.ok(!applies({role:combined},before));
    assert.equal(before.row.status,201);
    assert.ok(applies({role:combined},after));
    const both={...actor,roles:[{role:"PROJECT_MANAGER"},...actor.roles]};
    const [,already]=assignment([{...roster,response:[both]},identity]);
    assert.ok(applies({role:combined},already));
});

test("an unverified combined seat supplies no assignment for the identity entry",()=>{
    const extra={...actor,roles:[...actor.roles,{role:"WORKSPACE_ADMIN"}]};
    for(const rows of [[identity],[identity,roster],[roster,grant,identity],
        [roster,{...grant,case:"sweep-identity-setup"},identity],
        [roster,{...roster,lastPage:false},identity],
        [roster,{...identity,status:400}],[roster,{...identity,response:{workspaceId}}],
        [roster,{...identity,response:{workspaceId:userId,userId}}],
        ...[{lastPage:false},{role:"member"},{status:403},{response:[actor,actor]},{response:[extra]},
            {response:[{...actor,id:"3".repeat(24)}]},{request:{...roster.request,query:{}}},
            {response:[{...actor,roles:[...actor.roles,...actor.roles]}]},
            {request:{...roster.request,query:{...roster.request.query,page:"2"}}}]
            .map(change=>[{...roster,...change},identity])]) {
        const obs=assignment(rows).find(({row})=>row.case==="identity-entry");
        assert.equal(Object.hasOwn(contextOf(obs),"role"),false);
    }
    const [,partial]=assignment([roster,identity],"interrupted");
    assert.equal(Object.hasOwn(contextOf(partial),"role"),false);
});

test("derivation refuses every sealed and non-observation source, even by path",()=>{
    for(const pool of ["heldOut","other","fresh","synthetic","reconstruction","released"]) {
        assert.throws(()=>[...sources.runs([pool])],/not citable/);
    }
    for(const r of [find("heldOut"),find("other"),ledger.additional.find(r=>r.pool==="synthetic")]) {
        assert.throws(()=>sources.cite(ref(r),"outcome"),/not citable/);
    }
    for(const location of ["output/reconstructed.json#rows/0","wrong","../bad.json#rows/1",ref(find("derive"),"01"),
        ref(find("derive"),find("derive").calls)]) assert.throws(()=>sources.cite(location,"outcome"),/reference|row/);
});
test("interrupted runs cannot prove a transition and the matrix supports only outcomes",()=>{
    const historical=ledger.additional.find(r=>r.pool==="historical");
    const one=ref(find("interrupted"));
    assert.equal(sources.cite(one,"single").index,0);
    assert.throws(()=>sources.cite(one,"sequence"),/interrupted/);
    assert.ok(sources.cite(ref(historical),"outcome").row.operationId);
    assert.throws(()=>sources.cite(ref(historical),"presence"),/historical/);
    assert.throws(()=>sources.cite(ref(historical),"single"),/historical/);
});
test("scopes and delivery shapes have different, limited citation purposes",()=>{
    const scopes=ledger.additional.find(r=>r.feature==="scopes");
    const example=sources.cite(ref(scopes),"addon-outcome");
    assert.equal(example.row.status,401);
    assert.equal(example.row.environment,"developer");
    assert.equal(example.row.tokenType,"addon");
    assert.throws(()=>sources.cite(ref(scopes),"outcome"),/purpose/);
    for(const delivery of ledger.additional.filter(r=>r.feature==="delivery")){
        assert.ok(sources.cite(ref(delivery),"webhook").row.payload);
        assert.throws(()=>sources.cite(ref(delivery),"addon-outcome"),/purpose/);
    }
});
test("check registry and bytes before using a row",()=>{
    for(const change of [x=>x.additional.pop(),x=>x.additional.push(x.additional[0]),x=>x.elevation.runs.pop(),
        x=>x.elevation.runs[0].sha256="bad", x=>x.elevation.runs[0].calls++]) {
        const broken=structuredClone(ledger);
        change(broken);
        assert.throws(()=>registry(Buffer.from(JSON.stringify(broken,null,2)+"\n")),/ledger/);
    }
    const good=find("derive");
    const bytes=readFileSync(new URL("../../"+good.cassette,import.meta.url));
    assert.throws(()=>decode({...good,calls:good.calls+1},bytes),/count/);
    assert.throws(()=>decode({...good,sha256:"a".repeat(64)},bytes),/digest/);
    const changed=Buffer.from(bytes);
    changed[changed.indexOf("schemaVersion")]^=1;
    assert.notDeepEqual(JSON.parse(changed),JSON.parse(bytes));
    assert.throws(()=>decode(good,changed),/digest/);
    assert.throws(()=>decode({...good,recordedAt:"past"},bytes),/metadata/);
});
test("the default iterator exposes exactly the citable REST and supplemental rows",()=>{
    let rows=0,supplemental=0;
    for(const {record,run} of sources.runs()) {
        if(record.pool==="supplemental") supplemental+=run.rows.length;
        else {
            assert.ok(["derive","timing","interrupted","historical"].includes(record.pool));
            rows+=run.rows.length;
        }
    }
    assert.equal(rows,118050+783+28064+2086);
    assert.equal(supplemental,487);
});

test("membership checks on their own catch missing, duplicate and unregistered paths",async()=>{
    const {checkMembership}=await import("./recordings.mjs");
    const first={cassette:"one"},second={cassette:"two"};
    assert.equal(checkMembership([first,second],["one","two"]).size,2);
    // Each message names the file and the next step.
    assert.throws(()=>checkMembership([first,second],["one"]),/Missing.*two.*npm run evidence:register$/);
    assert.throws(()=>checkMembership([first,first],["one"]),/Duplicate.*one.*Delete one$/);
    assert.throws(()=>checkMembership([first],["one","two"]),/Unregistered.*: two\. Run npm run evidence:register$/);
    // A capture of the sandbox is frozen, and a person chooses the pool of a new one.
    const capture="spec/evidence/cassettes/elevation/three.json";
    assert.throws(()=>checkMembership([{cassette:capture}],[]),/Missing.*three\.json.*Restore it$/);
    assert.throws(()=>checkMembership([first],["one",capture]),/three\.json\. Run node scripts\/live\/elevation-evidence\.mjs --register <pool>, then npm run evidence:register$/);
});
test("a citation cannot change the row that a subsequent caller sees",()=>{
    const location=ref(find("derive"));
    const {row}=sources.cite(location,"single");
    const status=row.status;
    assert.throws(()=>{row.status=0},TypeError);
    assert.throws(()=>{row.request.path="wrong"},TypeError);
    assert.equal(sources.cite(location,"single").row.status,status);
});

test("a new supplemental kind needs its own purpose",async()=>{
    const {checkPurpose}=await import("./recordings.mjs");
    for(const purpose of ["webhook","addon-outcome",undefined]) {
        assert.throws(()=>checkPurpose({pool:"supplemental",feature:"unregistered"},purpose),/purpose/);
    }
    const original={cassette:"a"};
    const {checkMembership}=await import("./recordings.mjs");
    const record=checkMembership([original],["a"]).get("a");
    assert.equal(Object.isFrozen(original),false);
    assert.equal(Object.isFrozen(record),true);
});
