import assert from "node:assert/strict";
import test from "node:test";
import {clearsOutcome,deliveryGroups,omittedFrom,readValue,redeliverySummary,redeliveryStatement} from "./measured.mjs";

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

const read=response=>({row:{method:"GET",status:200,request:{path:"/p"},response}});
const write=(status,body={})=>({row:{method:"PATCH",status,request:{path:"/p",body}}});

test("a measured omission reads kept, cleared, reset or refused from the rows around it", () => {
    const before=read({a:{b:"MONTHLY",on:true},list:[{x:1}]});
    assert.deepEqual(clearsOutcome(before,write(200),read({a:{b:"MONTHLY",on:true}}),"a.b"),{field:"a.b",onOmit:"kept"});
    assert.deepEqual(clearsOutcome(before,write(200),read({a:{b:null}}),"a.b"),{field:"a.b",onOmit:"cleared"});
    assert.deepEqual(clearsOutcome(before,write(200),read({a:{on:false}}),"a.on"),{field:"a.on",onOmit:"reset",to:false});
    assert.deepEqual(clearsOutcome(before,write(400),before,"a.b"),{field:"a.b",onOmit:"refused"});
    // A refusal that still changed the record, a vacuous seed and an object that became another object decide nothing.
    assert.equal(clearsOutcome(before,write(400),read({a:{b:null}}),"a.b"),undefined);
    assert.equal(clearsOutcome(read({a:{b:null}}),write(200),read({a:{b:null}}),"a.b"),undefined);
    assert.equal(clearsOutcome(before,write(200),read({a:{b:{c:1}}}),"a.b"),undefined);
    // Reads of different requests are not a before and after.
    assert.equal(clearsOutcome(before,write(200),{row:{...read({}).row,request:{path:"/q"}}},"a.b"),undefined);
});

test("a measured omission path reaches into arrays, and a one-item list read is its record", () => {
    assert.equal(readValue([{m:[{r:{amount:5}}]}],"m[0].r.amount"),5);
    assert.equal(readValue([{x:1},{x:2}],"x"),undefined);
    assert.equal(omittedFrom({m:[{userId:"u"}]},"m[0].costRate"),true);
    assert.equal(omittedFrom({m:[{costRate:{amount:1}}]},"m[0].costRate"),false);
    assert.equal(omittedFrom({},"timeEstimate.resetOption"),true);
});
