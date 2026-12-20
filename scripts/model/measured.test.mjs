import assert from "node:assert/strict";
import test from "node:test";
import {deliveryGroups,redeliverySummary,redeliveryStatement,verifyMeasuredOutcome,fits,answers} from "./measured.mjs";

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

// One empty-body PUT sent three times; Clockify answered it two different ways.
const record={pool:"measured",cassette:"spec/evidence/recordings/write-errors-repeat-owner.json"};
const context={role:"owner",plan:"ENTERPRISE",tokenType:"apiKey",environment:"developer",state:{emptyBody:true}};
const sent=(message,extra={})=>({operationId:"updateProject",case:"project.update.empty",status:400,role:"owner",plan:"ENTERPRISE",
    tokenType:"apiKey",environment:"developer",entity:{emptyBody:true},request:{method:"PUT",path:"/x",body:{}},
    response:{code:501,message},...extra});
const corpus=rows=>({cite:location=>({row:rows[Number(location.split("#rows/")[1])],record,run:{}})});
const claim=(value,count)=>({id:"x.empty-body.outcome",family:"errors",label:"observed",subject:"outcome",context,value,
    statement:"A write whose body is empty was answered with this status and code.",
    evidence:[{kind:"recording",rows:Array.from({length:count},(_,i)=>record.cassette+"#rows/"+i)}]});
const op={operationId:"updateProject"};
const twoWays=[sent("Project name is required"),sent("Template project id is required."),sent("Project name is required")];
const oneOf={oneOf:[{status:400,code:501,message:"Project name is required"},{status:400,code:501,message:"Template project id is required."}],samples:3};

test("a one-of outcome lists every answer its samples got, and only those", () => {
    assert.equal(verifyMeasuredOutcome(corpus(twoWays),op,claim(oneOf,3)).scan.rows,3);
    const missing={...oneOf,oneOf:[...oneOf.oneOf,{status:404,code:404,message:"Not found"}]};
    assert.throws(()=>verifyMeasuredOutcome(corpus(twoWays),op,claim(missing,3)),/disagrees/);
    const short={...oneOf,oneOf:[oneOf.oneOf[0],{status:400,code:501,message:"Other"}]};
    assert.throws(()=>verifyMeasuredOutcome(corpus(twoWays),op,claim(short,3)),/disagrees/);
    assert.throws(()=>verifyMeasuredOutcome(corpus(twoWays),op,claim({...oneOf,samples:4},3)),/every sample/);
    assert.throws(()=>verifyMeasuredOutcome(corpus(twoWays),op,claim({status:400,code:501},3)),/one deciding row/);
});

test("the samples of a one-of outcome must be one request sent again", () => {
    const other=[...twoWays.slice(0,2),sent("Project name is required",{request:{method:"PUT",path:"/y",body:{}}})];
    assert.throws(()=>verifyMeasuredOutcome(corpus(other),op,claim(oneOf,3)),/not one request/);
});

test("a template's placeholders stand only for the run's own names, IDs and instants", () => {
    assert.ok(fits("Tag with name '{name}' already exists","Tag with name 'zz-measure-m-errors-tag-g-x1' already exists"));
    assert.ok(!fits("Tag with name '{name}' already exists","Tag with name 'Sprint' already exists"));
    assert.ok(fits("PROJECT with ID '{id}' not found","PROJECT with ID '000000000000000000000003' not found"));
    assert.ok(fits("PROJECT with ID '{id}' not found","PROJECT with ID 'zzzzzzzzzzzzzzzzzzzzzzzz' not found"));
    assert.ok(fits("Started at {time}.","Started at 2026-12-20T21:27:21Z."));
    assert.ok(!fits("a.b","axb"));
    assert.ok(answers(oneOf,twoWays[1]) && !answers(oneOf,sent("Other")));
    assert.ok(answers({status:400,code:501},twoWays[0]));
});
