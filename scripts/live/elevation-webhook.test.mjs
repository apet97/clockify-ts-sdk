import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk";
import { createSQLiteAdapter } from "@apet97/clockify115-sdk/sync-sqlite";
import { createTestDelivery } from "@apet97/clockify115-sdk/webhooks";

import { requireDelivery } from "./elevation-delivery.mjs";
import { probe } from "./elevation-webhook.mjs";

const workspaceId = "1".repeat(24);
const webhookId = "2".repeat(24);
const tagId = "3".repeat(24);
const original = { workspaceId, id: "5".repeat(24), name: "preexisting", enabled: true, webhookEvent: "NEW_CLIENT" };
const root = "/workspaces/" + workspaceId;

async function exercise(t, mode) {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    let hook;
    let tag;
    let closed = 0;
    let opened = 0;
    let visibleChecks = 0;
    let polls = 0;
    let deleted = false;
    let postRemovalChecks = 0;
    const sent = [];
    const rows = [];
    const mock = async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const tail = url.pathname.slice(root.length);
        const method = request.method;
        assert.equal(url.origin, "http://127.0.0.1:9");
        assert.ok(url.pathname.startsWith(root));
        rows.push({});
        if (!tail) return Response.json({ id: workspaceId });
        if (method !== "GET") sent.push([method, tail]);
        if (tail === "/webhooks" && method === "GET") {
            const array = ["active", "intruder"].includes(mode) && (mode === "active" || hook)
                ? [{ ...original, webhookEvent: "NEW_TAG" }] : [original];
            if (hook) {
                visibleChecks++;
                const deliveryEnabled = mode !== "disabled" && (mode !== "late" || visibleChecks === 4);
                if (mode !== "lost-hook" || visibleChecks > 1) array.push({ ...hook, deliveryEnabled });
                if (mode === "ambiguous-hook") array.push({ ...hook, id: "6".repeat(24) });
                if (mode === "wrong-url") array.at(-1).url = "https://other.invalid/unrelated";
                if (mode === "wrong-scope") array.at(-1).triggerSource = ["6".repeat(24)];
                if (mode === "reused-hook-id") array.splice(0, 1);
            }
            if (mode === "cleanup-listener") array[0] = { ...original, webhookEvent: "TAG_DELETED" };
            if (mode === "foreign-workspace") array[0] = { ...original, workspaceId: "4".repeat(24) };
            if (mode === "repeated-id") array.push(original);
            if (mode === "missing-baseline" && deleted) array.length = 0;
            if (deleted) postRemovalChecks++;
            if (mode === "late-deletion-listener" && postRemovalChecks > 1) {
                array.push({ ...original, id: "7".repeat(24), webhookEvent: "TAG_DELETED" });
            }
            const partial = mode === "missing" || (mode === "partial-cleanup" && postRemovalChecks === 1);
            return Response.json({ webhooks: array, workspaceWebhookCount: partial ? array.length + 1 : array.length });
        }
        if (tail === "/webhooks" && method === "POST") {
            if (mode === "failed") return Response.json({ code: 123 }, { status: 403 });
            const body = await request.json();
            assert.equal(body.webhookEvent, "NEW_TAG");
            assert.equal(body.name.length, 29);
            assert.equal(body.url, mode === "attempt" ? "https://example.invalid/clockify115-live-evidence-probe" : "https://fake.invalid/ephemeral");
            hook = { ...body, id: webhookId, workspaceId, authToken: mode === "blank" ? " " : "synthetic-only", enabled: true, planEnabled: true };
            if (mode === "reused-hook-id") hook.id = original.id;
            if (mode === "lost-hook") throw new Error("never-saved");
            return Response.json(hook);
        }
        if (tail === "/tags" && method === "POST") {
            tag = { workspaceId, id: tagId, name: (await request.json()).name, archived: false };
            if (mode === "lost-tag") throw new Error("never-saved");
            return Response.json(tag);
        }
        if (tail === "/tags/" + tagId && method === "GET") {
            return Response.json(mode === "changed-tag" ? { ...tag, name: "other" } : tag);
        }
        if (tail === "/tags" && method === "GET") {
            return Response.json(tag && url.searchParams.get("archived") === "false" ? [tag] : []);
        }
        if (tail.endsWith("/statuses") || tail.endsWith("/logs")) {
            assert.equal(url.searchParams.get("page"), "0");
            assert.equal(url.searchParams.get("size"), "10");
            if (method === "POST") assert.deepEqual(await request.json(), {sortByNewest:true});
            const isStatus = tail.endsWith("/statuses");
            if (isStatus) polls++;
            const retrying = mode === "attempt" || mode === "retrying" || (mode === "late-status" && polls === 1);
            const record = {
                webhookId,
                requestBody: JSON.stringify(tag),
                statusCode: mode === "attempt" ? 0 : mode === "failed-log" && !isStatus ? 500 : 200,
                responseBody: "never-saved",
                ...(isStatus && { retryCount: 0, status: retrying ? "RETRYING" : "SUCCEEDED" }),
            };
            if (mode === "wrong-log" && !isStatus) record.webhookId = original.id;
            if (mode === "split-history" && isStatus === (polls % 2 === 0)) return Response.json([]);
            return Response.json([
                { ...record, status: "never-saved", requestBody: "not-json" },
                { ...record, statusCode: 301, requestBody: JSON.stringify({...tag,workspaceId:"4".repeat(24)}) },
                record,
            ]);
        }
        if (tail === "/webhooks/" + webhookId && method === "DELETE") {
            if (mode === "failed-close") return Response.json({code:123},{status:500});
            hook = undefined;
            deleted = true;
            if (mode === "lost-delete") throw new Error("never-saved");
            return new Response(null, { status: 204 });
        }
        if (tail === "/tags/" + tagId && method === "DELETE") {
            tag = undefined;
            return new Response(null, { status: 204 });
        }
        if (method === "GET") return Response.json([]);
        throw new Error("unknown request");
    };
    const client = createClockifyClient({ apiKey: "synthetic", fetch: mock, retryPolicy: false, baseUrl:"http://127.0.0.1:9" });
    const openReceiver = async () => {
        opened++;
        return mode === "attempt" ? null : {
            url: "https://fake.invalid/ephemeral",
            async accept({hook,tag,engine}) {
                if (mode === "unverified") throw new Error("never-saved");
                const handler = engine.webhooks({expectedToken:hook.authToken});
                const {headers,body} = createTestDelivery({event:"NEW_TAG",token:hook.authToken,payload:tag});
                const receipt = await handler.receive({headers,payload:body});
                assert.equal(receipt.status,200);
                return {verified:true,matched:true,applied:true};
            },
            async close() { closed++; },
        };
    };
    const run = () => probe({
        clients: {owner:client}, workspaceId, prefix: "zz-sdk-test-20260101000000001-",
        mark() {}, last: () => rows.at(-1),
    }, {storage:createSQLiteAdapter(db),openReceiver,pause:async () => {}});
    t.after(() => {
        if (!["changed-tag", "late-deletion-listener"].includes(mode)) assert.equal(tag, undefined);
        assert.equal(closed, mode === "attempt" ? 0 : opened);
        if (!["failed-close", "ambiguous-hook", "wrong-url", "wrong-scope", "reused-hook-id"].includes(mode)) {
            assert.equal(hook, undefined);
        }
        assert.doesNotMatch(JSON.stringify(rows), /never-saved|synthetic-only|ephemeral/g);
        if (["missing", "active", "intruder", "failed", "cleanup-listener", "disabled", "blank"].includes(mode)) {
            assert.equal(sent.some(([method,tail])=>method==="POST" && tail==="/tags"),false);
        }
    });
    return { run, rows, sent };
}

test("real SDK, in-memory HTTP, mock callback and SQLite agree on the matching event", async (t) => {
    const {run,rows}=await exercise(t,"success");
    const result = await run();
    requireDelivery(result);
    assert.deepEqual(result,{
        verified:true,matched:true,applied:true,persisted:true,matchedStatus:true,matchedLog:true,
        serverAccepted:true,serverSucceeded:true,
    });
    assert.match(JSON.stringify(rows),/status-SUCCEEDED-http-200/);
    assert.equal(rows.filter((row) => row.observed === "temporary-hook-removed").length, 1);
});
test("an observed dispatch attempt cannot be counted as signed delivery",async (t)=>{
    const {run}=await exercise(t,"attempt");
    const result = await run();
    assert.throws(() => requireDelivery(result), /unverified_callback/);
    assert.deepEqual(result,{
        verified:false,matched:false,applied:false,persisted:false,matchedStatus:true,matchedLog:true,
        serverAccepted:false,serverSucceeded:false,
    });
});
test("a newly registered disabled listener can become ready later", async (t) => {
    const { run, rows } = await exercise(t, "late");
    assert.equal((await run()).persisted, true);
    assert.equal(rows.filter((r) => r.observed === "webhook-not-enabled").length, 3);
});
for(const mode of ["active", "missing", "intruder", "failed", "unverified", "failed-close", "disabled", "blank", "cleanup-listener"]) {
    test("cleanup or preventive refusal for "+mode,async (t)=>{
        const {run}=await exercise(t,mode);
        const code = {
            active: "other_tag_listener", missing: "webhook_inventory_incomplete", intruder: "other_tag_listener",
            unverified: "unverified_callback", disabled: "inactive_webhook", blank: "missing_verifier",
            "cleanup-listener": "other_tag_listener",
        }[mode];
        await assert.rejects(run(),code ? {message:code} : Error);
    });
}

for (const mode of ["lost-hook", "lost-tag"]) {
    test("a lost creation response cleans up only independently confirmed fixtures: " + mode, async (t) => {
        const { run, rows, sent } = await exercise(t, mode);
        await assert.rejects(run(), Error);
        assert.deepEqual(sent, mode === "lost-hook" ? [
            ["POST", "/webhooks"], ["DELETE", "/webhooks/" + webhookId],
        ] : [
            ["POST", "/webhooks"], ["POST", "/tags"],
            ["DELETE", "/webhooks/" + webhookId], ["DELETE", "/tags/" + tagId],
        ]);
        assert.equal(rows.filter((row) => row.observed === "temporary-hook-removed").length, 1);
    });
}

test("a lost DELETE response is resolved by a complete inventory without a second DELETE", async (t) => {
    const { run, rows, sent } = await exercise(t, "lost-delete");
    requireDelivery(await run());
    assert.equal(sent.filter(([method, path]) => method === "DELETE" && path === "/webhooks/" + webhookId).length, 1);
    assert.equal(rows.filter((row) => row.observed === "temporary-hook-removed").length, 1);
});

for (const mode of ["foreign-workspace", "repeated-id", "ambiguous-hook", "wrong-url", "wrong-scope", "reused-hook-id"]) {
    test("never delete an unverified hook or trigger a tag when the inventory has " + mode, async (t) => {
        const { run, sent } = await exercise(t, mode);
        await assert.rejects(run(), /unconfirmed_webhook|webhook_inventory_incomplete/);
        assert.deepEqual(sent, ["foreign-workspace", "repeated-id"].includes(mode) ? [] : [["POST", "/webhooks"]]);
    });
}

for (const mode of ["missing-baseline", "partial-cleanup"]) {
    test("no cleanup confirmation if the final inventory has " + mode, async (t) => {
        const { run, rows } = await exercise(t, mode);
        await assert.rejects(run(), /webhook_inventory_incomplete|webhook_inventory_changed/);
        assert.equal(rows.some((row) => row.observed === "temporary-hook-removed"), false);
    });
}

test("a changed tag does not qualify for automatic deletion", async (t) => {
    const { run, sent } = await exercise(t, "changed-tag");
    await assert.rejects(run(), /unexpected_created_record/);
    assert.deepEqual(sent.filter(([method]) => method === "DELETE"), [["DELETE", "/webhooks/" + webhookId]]);
});

test("a concurrent tag-deletion listener blocks the final tag removal", async (t) => {
    const { run, sent } = await exercise(t, "late-deletion-listener");
    await assert.rejects(run(), /other_tag_listener/);
    assert.deepEqual(sent.filter(([method]) => method === "DELETE"), [["DELETE", "/webhooks/" + webhookId]]);
});

test("a retrying status with a 200 log must be polled to success without triggering a second event", async (t) => {
    const { run, sent, rows } = await exercise(t, "late-status");
    requireDelivery(await run());
    assert.equal(sent.filter(([, path]) => path === "/tags").length, 1);
    assert.equal(rows.filter((row) => row.observed?.includes("status-RETRYING-http-200")).length, 1);
    assert.equal(rows.filter((row) => row.observed?.includes("status-SUCCEEDED-http-200")).length, 1);
});

for (const mode of ["retrying", "failed-log", "wrong-log", "split-history"]) {
    test("a signed callback alone is insufficient to confirm delivery with " + mode, async (t) => {
        const { run, rows } = await exercise(t, mode);
        const outcome = await run();
        assert.equal(outcome.persisted, true);
        assert.throws(() => requireDelivery(outcome), /missing_server_confirmation/);
        assert.equal(rows.filter((row) => row.observed === "temporary-hook-removed").length, 1);
    });
}
