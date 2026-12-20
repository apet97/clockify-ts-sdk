import assert from "node:assert/strict";
import test from "node:test";
import {deliveryGroups,redeliverySummary,redeliveryStatement} from "./measured.mjs";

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

import {lagShown,lagSummary,lagStatement} from "./measured.mjs";

const lagWrite=(change,field,value)=>({operationId:"op",status:200,probe:{write:true,change,id:"a",field,value}});
const lagRead=(of,read,atMs,status,response,sentMs=atMs)=>({operationId:"get",status,response,probe:{of,read,atMs,sentMs}});
const lagRun=rows=>({rows:rows.map((row,index)=>({row,index})),all:rows});

test("a lag summary takes the slowest write and counts stale reads before each change showed", () => {
    const {rows,all}=lagRun([
        lagWrite("updated","name","new"),
        lagRead(0,"by-id",0,200,{id:"a",name:"old"}),
        lagRead(0,"by-id",50,200,{id:"a",name:"new"},770),
        lagWrite("updated","name","new"),
        lagRead(3,"by-id",0,200,{id:"a",name:"new"}),
        lagRead(3,"list",0,200,[]),
        lagRead(3,"list",50,200,[]),
        lagRead(3,"list",100,200,[{id:"a",name:"new"}]),
    ]);
    assert.deepEqual(lagSummary("op","by-id",rows,all),{read:"by-id",change:"updated",writes:2,visibleByMs:770,staleReads:1});
    // The list was probed after one write only: the other write has no probe of that path.
    assert.equal(lagSummary("op","list",rows,all),undefined);
    assert.match(lagStatement({read:"list",change:"created",writes:10,visibleByMs:0,staleReads:0}),/on the first read/);
});

test("a lag probe that keeps reading after the change showed, or skips a probe step, is refused", () => {
    const shownTwice=lagRun([lagWrite("created",null,null),lagRead(0,"by-id",0,200,{id:"a"}),lagRead(0,"by-id",50,200,{id:"a"})]);
    assert.equal(lagSummary("op","by-id",shownTwice.rows,shownTwice.all),undefined);
    const skipped=lagRun([lagWrite("created",null,null),lagRead(0,"by-id",0,404,{code:404}),lagRead(0,"by-id",100,200,{id:"a"})]);
    assert.equal(lagSummary("op","by-id",skipped.rows,skipped.all),undefined);
});

test("a deletion shows as a missing record or a refusal, a creation only as the record itself", () => {
    const deleted=lagWrite("deleted",null,null),created=lagWrite("created",null,null);
    assert.equal(lagShown(deleted,{status:400,response:{code:501}}),true);
    assert.equal(lagShown(deleted,{status:200,response:[{id:"a"}]}),false);
    assert.equal(lagShown(deleted,{status:200,response:[]}),true);
    assert.equal(lagShown(created,{status:200,response:[{id:"b"}]}),false);
    assert.equal(lagShown(created,{status:200,response:{id:"a"}}),true);
});
