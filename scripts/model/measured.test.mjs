import assert from "node:assert/strict";
import test from "node:test";
import {deliveryGroups,redeliverySummary,redeliveryStatement,pagingValue,pagingStatement} from "./measured.mjs";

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

const pageRow=(status,query,response,headers={})=>({row:{operationId:"getWorkspacesWorkspaceIdTags",status,request:{path:"/t",...query?{query}:{}},headers,response}});
const summary=(count,firstId)=>({count,firstId});
const refusal={code:501,message:"Page size cannot be larger than 5,000."};
const fullWalk=[
    pageRow(200,undefined,summary(50,"a"),{"last-page":"false"}),
    pageRow(200,{page:"1","page-size":"1"},summary(1,"a"),{"last-page":"false"}),
    pageRow(200,{page:"2","page-size":"1"},summary(1,"b"),{"last-page":"false"}),
    pageRow(200,{"page-size":"5000"},summary(55,"a"),{"last-page":"true"}),
    pageRow(400,{"page-size":"5001"},refusal),
    pageRow(200,{page:"1000","page-size":"50"},summary(0,null),{"last-page":"true"}),
];

test("paging values come only from the rows that show them", () => {
    const value=pagingValue(fullWalk);
    assert.deepEqual(value,{pageParam:"page",sizeParam:"page-size",firstPage:1,defaultSize:50,largestAccepted:5000,serverMax:5000,
        aboveMax:"refused",refusal:{status:400,...refusal},lastPageHeader:"Last-Page"});
    assert.match(pagingStatement(value),/page-size 5000 was accepted and 5001 refused \(400, "Page size cannot be larger than 5,000\."\)/);
    // An unparameterised page that was the last page does not show the default size.
    assert.equal(pagingValue([pageRow(200,undefined,summary(10,"a"),{"last-page":"true"}),...fullWalk.slice(1)]).defaultSize,undefined);
    // Without the refused next size, the largest accepted size is not a maximum.
    const open=pagingValue(fullWalk.filter(o=>o.row.status!==400));
    assert.equal(open.largestAccepted,5000);
    assert.equal(open.serverMax,undefined);
    assert.equal(open.refusal,undefined);
    // An accepted size above a refused one leaves no maximum.
    assert.equal(pagingValue([...fullWalk,pageRow(200,{"page-size":"6000"},summary(55,"a"))]).serverMax,undefined);
});

test("paging values read the list's own size parameter from the query or the body", () => {
    const body=(status,sent,response)=>({row:{operationId:"filterInvoices",status,request:{path:"/i",body:sent},headers:{},response}});
    const value=pagingValue([body(200,{page:1,pageSize:1},summary(1,"a")),body(200,{pageSize:200},summary(3,"a")),
        body(400,{pageSize:201},{code:501,message:"Maximum page size is 200"})]);
    assert.equal(value.sizeParam,"pageSize");
    assert.equal(value.serverMax,200);
    assert.deepEqual(value.refusal,{status:400,code:501,message:"Maximum page size is 200"});
});
