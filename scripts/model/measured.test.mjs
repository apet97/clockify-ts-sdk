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
