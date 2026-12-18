import test from "node:test";
import assert from "node:assert/strict";
import {rateCheck} from "./rate-scan.mjs";

const prefix="spec/evidence/sample.json#rows/";
const op={operationId:"setHour",action:"projects.updateUserHourlyRate"};
const get={operationId:"get",action:"projects.get"};
const path="/workspaces/w/projects/p";
const base={id:"holder",context:{role:"owner",request:{body:{since:{$exists:false}}}},family:"effect",label:"observed",
    subject:"identity",value:{rule:"echo",from:"body.amount",to:"memberships[].hourlyRate.amount"},
    evidence:[{kind:"recording",rows:[0,1,2].map(i=>prefix+i)}]};
function fixture() {
    const member=(amount)=>({userId:"u",hourlyRate:amount===null?null:{amount},costRate:null});
    const reply=amount=>({id:"p",memberships:[member(amount)]});
    const read=amount=>({operationId:"get",request:{path},method:"GET",status:200,response:reply(amount)});
    const rows=[read(null),{operationId:"setHour",method:"PUT",status:200,
        request:{path:path+"/users/u/hourly-rate",body:{amount:987}},response:reply(987)},read(987)]
        .map(row=>({...row,role:"owner"}));
    const run={rows,recordedAt:"2026-12-16T00:00:00Z"};
    const record={pool:"derive",feature:"reports",cassette:"spec/evidence/sample.json"};
    return {rows,run,*runs(){yield {record,run};}};
}
test("a current project-member rate uses the single member named in the path, with a changed value on an independent read",()=>{
    const check=(x,c=base)=>rateCheck(x,op,get,c);
    assert.equal(check(fixture()).scan.rows,1);
    for(const change of [
        r=>r[2].response.memberships[0].userId="someone-else",
        r=>r[2].response.memberships.push(r[2].response.memberships[0]),
        r=>r[2].response.memberships[0].hourlyRate.amount=988,
        r=>r[1].request.body.since="2026-11-01",r=>r[1].request.path=path+"/users/other/hourly-rate",
        r=>r[0].response=r[1].response,r=>r[1].response.id="q",r=>r[2].method="PUT",r=>r.pop(),
    ]) {
        const x=fixture();change(x.rows);
        assert.throws(()=>check(x),/rate/,String(change));
    }
    const x=fixture();x.rows.pop();
    const response={...base,subject:"echo",evidence:[{kind:"recording",rows:[prefix+0,prefix+1]}]};
    assert.equal(check(x,response).scan.rows,1);
    assert.throws(()=>check(x,{...response,value:{...response.value,to:"memberships[].costRate.amount"}}),/rate/);
});
test("another operation cannot use the same retained amount as a rate write",()=>{
    assert.throws(()=>rateCheck(fixture(),{...op,action:"projects.update"},get,base),/rate/);
    const x=fixture();
    x.rows[2].role="admin";
    assert.throws(()=>rateCheck(x,op,get,base),/rate/);
    const y=fixture();
    y.rows.splice(2,0,{...y.rows[1]});
    assert.throws(()=>rateCheck(y,op,get,base),/rate/);
});

test("the prior project must agree with the recorded state of a member rate write",()=>{
    const state={archived:false,visibility:"public"};
    const claim={...base,context:{...base.context,state}};
    const echo={...claim,subject:"echo",evidence:[{kind:"recording",rows:[prefix+0,prefix+1]}]};
    const x=fixture();
    x.rows[1].entity=state;
    const prior=x.rows[0].response;
    for(const c of [claim,echo]) {
        Object.assign(prior,{archived:false,public:true});
        assert.equal(rateCheck(x,op,get,c).counts.checked,1);
        prior.public=false;
        assert.throws(()=>rateCheck(x,op,get,c),/Unsupported rate claim/);
        Object.assign(prior,{archived:true,public:true});
        assert.throws(()=>rateCheck(x,op,get,c),/Unsupported rate claim/);
    }
});

test("a task rate uses its own status and rate field, not the parent project flags",()=>{
    const x=fixture(),[before,write,after]=x.rows;
    const state={taskStatus:"ACTIVE",archived:true,visibility:"private"};
    const taskOp={operationId:"setCost",action:"tasks.updateCostRate"};
    const taskGet={operationId:"get",action:"tasks.get"};
    const target=path+"/tasks/t";
    before.request.path=after.request.path=target;
    before.response={id:"t",status:"ACTIVE",archived:false,public:true,costRate:null};
    Object.assign(write,{operationId:"setCost",entity:state,
        request:{path:target+"/cost-rate",body:{amount:987}},
        response:{id:"t",costRate:{amount:987},hourlyRate:{amount:111}}});
    x.rows.pop();
    const c={...base,subject:"echo",context:{...base.context,state},
        value:{...base.value,to:"costRate.amount"},evidence:[{kind:"recording",rows:[prefix+0,prefix+1]}]};
    const check=()=>rateCheck(x,taskOp,taskGet,c);
    assert.equal(check().scan.rows,1);
    before.response.status="DONE";
    assert.throws(check,/Unsupported rate claim/);
    before.response.status="ACTIVE";
    [write.response.hourlyRate,write.response.costRate]=[write.response.costRate,write.response.hourlyRate];
    assert.throws(check,/Unsupported rate claim/);
});

import {aggregate} from "./recordings.mjs";
import {counter} from "./counter.mjs";
test("a reserved rate comparison cannot use the reply as independent proof of a holder",()=>{
    const check=({run})=>aggregate([{run,record:{pool:"other",feature:"reports",cassette:"secret"}}],
        "audit",counter(new Map([["setHour",[base]],["get",[]]]),[
            {operations:{get:"get"},rates:[base.id]},
        ])).other.effect;
    assert.deepEqual(check(fixture()),{supports:1,contradicts:0,unsupported:2});
    const changed=fixture();
    changed.rows[1].entity={visibility:"public"};
    changed.rows[0].response.public=false;
    assert.deepEqual(check(changed),{supports:0,contradicts:0,unsupported:3});
    const x=fixture();
    x.rows[2].response.memberships[0].hourlyRate.amount=998;
    assert.equal(check(x).contradicts,1);
    x.rows.pop();
    assert.equal(check(x).unsupported,2);
});

test("a transient miss cannot hide a changed holder on the next matching read",()=>{
    const x=fixture();
    const {rows}=x,wrong={...rows[2],role:"admin"};
    rows.splice(2,0,wrong,{...rows[2],status:404,response:{code:501}});
    assert.equal(rateCheck(x,op,get,baseWithGap()).scan.rows,1);
    rows[4].response.memberships[0].hourlyRate.amount=123;
    assert.throws(()=>rateCheck(x,op,get,baseWithGap()),/Unsupported rate/);
    function baseWithGap(){
        return {...base,evidence:[{kind:"recording",rows:[0,1,4].map(i=>prefix+i)}]};
    }
});

test("an omitted rate in a partial successful read leaves a later holder check available",()=>{
    const x=fixture(),{rows}=x;
    rows.splice(2,0,{...rows[2],response:{id:"p",memberships:[{userId:"u"}]}});
    const later={...base,evidence:[{kind:"recording",rows:[0,1,3].map(i=>prefix+i)}]};
    assert.equal(rateCheck(x,op,get,later).scan.rows,1);
    assert.throws(()=>rateCheck(x,op,get,base),/rate/);
    rows[3].response.memberships[0].hourlyRate.amount=123;
    const paired={*runs(){yield* fixture().runs();for(const item of x.runs()){
        item.record.cassette="spec/evidence/changed.json";
        yield item;
    }}};
    assert.throws(()=>rateCheck(paired,op,get,base),/Unsupported rate/);
    rows.splice(3,0,{...rows[1]});
    assert.equal(rateCheck(paired,op,get,base).scan.rows,1);
});

test("a separate membership write can supply the rate or replace its holder on either side of the target",()=>{
    const set={method:"PATCH",operationId:"updateProjectMemberships",status:200,
        request:{path:path+"/memberships",body:{memberships:[{userId:"u",hourlyRate:{amount:987}}]}}};
    const remove={method:"POST",operationId:"assignOrRemoveProjectUsers",status:200,
        request:{path:path+"/memberships",body:{userIds:["u"],remove:true}}};
    const withGap=where=>({...base,evidence:[{kind:"recording",rows:[0,where===1?2:1,3].map(i=>prefix+i)}]});
    for(const where of [1,2]) {
        const blocked=withGap(where);
        for(const intervening of [set,remove]) {
            const x=fixture();
            x.rows.splice(where,0,intervening);
            assert.throws(()=>rateCheck(x,op,get,blocked),/Unsupported rate/,intervening.method+" at "+where);
            // A different project is a different holder even for the same user.
            x.rows[where]={...intervening,request:{...intervening.request,path:"/workspaces/w/projects/q/memberships"}};
            assert.equal(rateCheck(x,op,get,blocked).scan.rows,1);
        }
    }
    const x=fixture();
    x.rows.splice(2,0,set);
    assert.equal(rateCheck(x,op,get,{...base,subject:"echo",
        evidence:[{kind:"recording",rows:[prefix+0,prefix+1]}]}).scan.rows,1);
    const sealed=aggregate([{run:x.run,record:{pool:"other",feature:"reports",cassette:"private"}}],
        "audit",counter(new Map([["get",[]],["setHour",[base]],["updateProjectMemberships",[]]]),[
            {operations:{get:"get"},rates:[base.id]},
        ]));
    assert.equal(sealed.other.effect.supports,0);
});
