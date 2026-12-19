import test from "node:test";
import assert from "node:assert/strict";
import {aggregate,sealedAudit,sealedInventory} from "./recordings.mjs";
import {counter,tally} from "./counter.mjs";
import {readModel} from "./check.mjs";
import {families} from "./schema.mjs";

const op="hiddenRead";
const record={pool:"heldOut",feature:"testkit",cassette:"secret/path.json"};
const row={operationId:op,status:200,role:"owner",method:"GET",response:[{name:"Example"}]};
const run={rows:[row],recordedAt:"2026-12-16T00:00:00Z"};
const base={context:{role:"owner",environment:"production"},family:"errors",subject:"outcome",label:"observed"};
const claims=[{...base,id:"privateStatus",value:{status:200}},
    {...base,id:"privateKey",family:"nullability",label:"inferred",subject:"presence",field:"response[].name",
        value:{presence:"always",field:"response[].name"}}];
const score=(run,which=claims,source=record)=>aggregate([{run,record:source}],"audit",counter(new Map([[op,which]])));
test("sealed differences cannot add a path, decision, operation, key or row to public evidence",()=>{
    const publicResult={claims,data:["unchanged"]},before=JSON.stringify(publicResult);
    const positive=score(run);
    assert.equal(positive.heldOut.errors.supports,1);
    assert.equal(positive.heldOut.nullability.supports,1);
    const contradiction=score({rows:[{...row,status:404}]});
    assert.equal(contradiction.heldOut.errors.contradicts,1);
    const missing=score({...run,rows:[{...row,response:[{name:"Example"},{}]}]},claims,{...record,pool:"other"});
    assert.equal(missing.other.nullability.contradicts,1);
    const early=score({rows:[{...row,response:[{}]}]});
    assert.equal(early.heldOut.nullability.unsupported,1);
    const unavailable=score({rows:[{...row,status:null}]});
    for(const result of [positive,contradiction,missing,early,unavailable]) {
        assert.deepEqual(Object.keys(result),["heldOut","other"]);
        for(const pool of Object.values(result)) {
            assert.deepEqual(Object.keys(pool),families);
            for(const counts of Object.values(pool)) {
                assert.deepEqual(Object.keys(counts),["supports","contradicts","unsupported"]);
                assert.ok(Object.values(counts).every(Number.isSafeInteger));
            }
        }
        assert.doesNotMatch(JSON.stringify(result),/hidden|private|secret|name|404/);
    }
    for(const counts of Object.values(unavailable.heldOut))assert.equal(counts.unsupported,1);
    assert.throws(()=>score({rows:[{...row,status:"hiddenRead"}]}),{message:"Invalid sealed input (heldOut)"});
    for(const operationId of [undefined,"notInTheModel"]) {
        assert.throws(()=>score({rows:[{...row,operationId}]}),{message:"Invalid sealed input (heldOut)"});
    }
    assert.equal(JSON.stringify(publicResult),before);
});
test("a conflict or another role cannot decide an answer",()=>{
    const unresolved={...base,conflict:[{value:{status:200}},{value:{status:403}}]};
    assert.equal(score(run,[unresolved]).heldOut.errors.unsupported,1);
    assert.equal(score({rows:[{...row,role:"member"}]}).heldOut.errors.unsupported,1);
});
test("the real counter visits both complete pools and returns exactly one verdict per claim per pool",()=>{
    const data=sealedAudit(()=>assert.fail("A caller received sealed data"));
    const inventory=sealedInventory(),{shared,ops,derived}=readModel();
    const all=[...shared.claims,...[...ops.values()].flatMap(x=>Object.values(x.claims).flat()),
        ...[...derived.values()].flatMap(x=>x.claims)];
    for(const [pool,rows] of [["heldOut",61984],["other",2068]]) {
        assert.equal(inventory[pool].http+inventory[pool].missing,rows);
        assert.deepEqual(Object.keys(data[pool]),families);
        for(const [name,c] of Object.entries(data[pool])) {
            assert.deepEqual(Object.keys(c),["supports","contradicts","unsupported"]);
            assert.equal(c.supports+c.contradicts+c.unsupported,all.filter(x=>x.family===name).length);
        }
    }
    assert.ok(data.heldOut.errors.supports>0);
});
test("reserved write transitions require a real read and report only aggregate family results",()=>{
    const id="000000000000000000000005";
    const add={operationId:"add",method:"POST",request:{path:"/projects",body:{name:"zz-sdk-test-name"}},
        response:{id,name:"zz-sdk-test-name"},status:201};
    const read={operationId:"get",method:"GET",request:{path:"/projects/"+id},response:{...add.response},status:200};
    const update={operationId:"edit",method:"PUT",request:{path:"/projects/"+id,body:{name:"zz-sdk-test-name"}},
        response:{id,billable:false},status:200};
    const resource={operations:{create:"add",update:"edit",get:"get"},rates:[]};
    const claims=new Map([
        ["get",[]],
        ["add",[{label:"observed",family:"effect",context:{},value:{rule:"echo",from:"body.name",to:"name"}}]],
        ["edit",[{label:"observed",family:"clears",context:{},value:{field:"billable",onOmit:"reset",to:false}}]],
    ]);
    const check=rows=>aggregate([{record,run:{...run,rows}}],"audit",counter(claims,[resource])).heldOut;
    assert.equal(check([add]).effect.unsupported,1);
    assert.equal(check([add,read]).effect.supports,1);
    assert.equal(check([add,{...read,response:{id,name:"another"}}]).effect.contradicts,1);
    const before={...read,response:{id,billable:true}};
    assert.equal(check([before,update,before]).clears.contradicts,1);
    assert.equal(check([before,update,{...read,response:{id,billable:false}}]).clears.supports,1);
    assert.equal(check([before,update]).clears.supports,0);
    assert.deepEqual(add.response,{id,name:"zz-sdk-test-name"});
});

test("pool totals score a claim once and a contrary reply outweighs any number of matches",()=>{
    const one={...claims[0],id:"first"};
    const second={...one,id:"other",context:{role:"member",environment:"production"}};
    const data=rows=>{
        const {compare,totals}=tally(new Map([[op,[one,second,...claims.slice(1)]]]),[]);
        aggregate([{run:{...run,rows},record}],"audit",compare);
        return totals();
    };
    const same=data([row,row,row]);
    assert.deepEqual(same.heldOut.errors,{supports:1,contradicts:0,unsupported:1});
    assert.deepEqual(same.other.errors,{supports:0,contradicts:0,unsupported:2});
    const mixed=data([row,{...row,status:403},row]);
    assert.deepEqual(mixed.heldOut.errors,{supports:0,contradicts:1,unsupported:1});
    assert.equal(mixed.heldOut.nullability.supports,1);
    assert.equal(mixed.other.nullability.unsupported,1);
    assert.doesNotMatch(JSON.stringify(mixed),/private|hidden|secret|name|member|403/);
});

test("a workspace marker cannot support non-null with or without an audit group",()=>{
    const field="response.workspaceSettings.defaultBillableProjects";
    const claim={...claims[1],field,subject:"nullable",value:{field,nullable:"no"}};
    const operationId="getWorkspaceInfo";
    const check=(current,value)=>aggregate([{record,run:{...run,settings:{current},rows:[
        {...row,operationId,settings:"current",response:{workspaceSettings:{forceProjects:false,defaultBillableProjects:value}}}
    ]}}],"audit",counter(new Map([[operationId,[claim]]]))).heldOut.nullability;
    for(const profile of [{auditLogSettings:{}},{forceProjects:false}]) {
        assert.equal(check(profile,"redacted").unsupported,1);
        assert.equal(check(profile,false).supports,1);
        assert.equal(check(profile,null).contradicts,1);
    }
});

test("template omissions cannot overrule a retained empty array during the audit",()=>{
    const operationId="getTemplate";
    const source={pool:"other",feature:"capabilities",cassette:"capabilities-templates-001.json"};
    const score=(key,...responses)=>{
        const field="response."+key;
        const claim={...claims[1],id:operationId+".presence."+field,field,context:{},value:{field,presence:"always"}};
        const {compare,totals}=tally(new Map([[operationId,[claim]]]),[]);
        const rows=responses.map(response=>({...row,operationId,region:"global",request:{query:{}},response}));
        aggregate([{record:source,run:{...run,rows}}],"audit",compare);
        return totals().other.nullability;
    };
    const complete={entries:[],projectsAndTasks:[]};
    assert.deepEqual(score("entries",{}),{supports:0,contradicts:0,unsupported:1});
    assert.deepEqual(score("entries",complete),{supports:1,contradicts:0,unsupported:0});
    for(const rows of [[complete,{}],[{},complete]]) {
        assert.deepEqual(score("entries",...rows),{supports:1,contradicts:0,unsupported:0});
        assert.deepEqual(score("projectsAndTasks",...rows),{supports:0,contradicts:1,unsupported:0});
    }
});
