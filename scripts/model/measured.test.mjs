import assert from "node:assert/strict";
import test from "node:test";
import {deliveryGroups,redeliverySummary,redeliveryStatement,repeatStatement,repeatValue,verifyMeasuredRepeat} from "./measured.mjs";

const logs=(path,items)=>({row:{operationId:"getWebhookLogs",status:200,request:{path},response:items}});
const item=(event,at,statusCode)=>({webhookEventStatusId:event,respondedAt:at,statusCode});

test("a redelivery summary follows Clockify's log, one group per event", () => {
    const rows=[
        logs("/a",[item("e1","2026-12-19T17:01:08Z",500),item("e1","2026-12-19T17:01:27Z",500),item("e1","2026-12-19T17:12:27Z",500)]),
        logs("/b",[item("e2","2026-12-19T17:01:16Z",0),item("e2","2026-12-19T17:01:35Z",0)]),
    ];
    const summary=redeliverySummary(deliveryGroups(rows));
    assert.deepEqual(summary,{rule:"redelivery",refusals:[0,500],events:2,attemptsAtLeast:2,
        firstRetrySeconds:{min:19,max:19},observedMinutes:11});
    assert.match(redeliveryStatement(summary),/at least 2 attempts/);
});

test("a log row that is not a delivery log decides nothing", () => {
    assert.equal(deliveryGroups([{row:{operationId:"getWebhookById",status:200,request:{path:"/a"},response:{}}}]),undefined);
    assert.equal(deliveryGroups([logs("/a",[{respondedAt:"x",statusCode:500,webhookEventStatusId:"e"}])]),undefined);
});

// A repeat: the same POST twice with a count of marked records read after each.
const W="/workspaces/000000000000000000000001";
const recording={pool:"measured",cassette:"f.json"};
const run={recordedAt:"2026-12-20T21:50:00Z"};
const repeatRows=(second,afterSecond,{secondId="000000000000000000000003"}={})=>[
    {case:"repeat.tag.create.first",operationId:"postWorkspacesWorkspaceIdTags",method:"POST",status:201,request:{path:W+"/tags",body:{name:"x"}},response:{id:"000000000000000000000002"}},
    {case:"repeat.tag.create.after-first",operationId:"getWorkspacesWorkspaceIdTags",method:"GET",status:200,request:{path:W+"/tags"},response:{count:1}},
    {case:"repeat.tag.create.second",operationId:"postWorkspacesWorkspaceIdTags",method:"POST",status:second.status,request:{path:W+"/tags",body:{name:"x"}},
        response:second.status<300?{id:secondId}:{code:second.code,message:"exists"}},
    {case:"repeat.tag.create.after-second",operationId:"getWorkspacesWorkspaceIdTags",method:"GET",status:200,request:{path:W+"/tags"},response:afterSecond},
].map((row,index)=>({row:{...row,role:"owner",plan:"ENTERPRISE",tokenType:"apiKey",environment:"developer"},index,record:recording,run}));
const corpus=rows=>({cite:location=>{const index=Number(location.split("/").at(-1));return rows[index];}});
const op={operationId:"postWorkspacesWorkspaceIdTags",claims:{effect:[{id:"postWorkspacesWorkspaceIdTags.effect",label:"documented",value:{kind:"create"}}]}};
const claimFor=(rows,value)=>({id:"postWorkspacesWorkspaceIdTags.repeatSafe",family:"repeatSafe",label:"observed",
    context:{role:"owner",plan:"ENTERPRISE",tokenType:"apiKey",environment:"developer"},
    evidence:[{kind:"recording",rows:rows.map((_,i)=>"f.json#rows/"+i)}],value,statement:repeatStatement(false,value)});

test("a repeat that is refused and leaves the count unchanged is safe, with the refusal as its answer", () => {
    const rows=repeatRows({status:400,code:501},{count:1});
    const value=repeatValue(rows,false);
    assert.deepEqual(value,{repeat:"safe",answer:{status:400,code:501}});
    assert.ok(verifyMeasuredRepeat(corpus(rows),op,claimFor(rows,value)));
});

test("a second record, by count or by a new identifier, makes the repeat unsafe", () => {
    assert.equal(repeatValue(repeatRows({status:201},{count:2}),false).repeat,"unsafe");
    assert.equal(repeatValue(repeatRows({status:201},{count:1}),false).repeat,"unsafe");
    assert.equal(repeatValue(repeatRows({status:201},{count:1},{secondId:"000000000000000000000002"}),false).repeat,"safe");
});

test("a repeat claim that disagrees with its rows, or cites rows that are not one repeat, is refused", () => {
    const rows=repeatRows({status:400,code:501},{count:1});
    assert.throws(()=>verifyMeasuredRepeat(corpus(rows),op,claimFor(rows,{repeat:"unsafe",answer:{status:400,code:501}})),/disagrees/);
    const swapped=[rows[0],rows[1],rows[3],rows[2]];
    assert.throws(()=>verifyMeasuredRepeat(corpus(swapped),op,claimFor(swapped,repeatValue(rows,false))),/one repeat in order/);
    const changed=structuredClone(rows);
    changed[2].row.request.body.name="y";
    assert.throws(()=>verifyMeasuredRepeat(corpus(changed),op,claimFor(changed,repeatValue(changed,false))),/requests differ/);
});
