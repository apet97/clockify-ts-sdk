import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "node:test";
import { createSQLiteChangeStore } from "@apet97/clockify115-sdk/changes";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";
import { tagHistory } from "./emulator-changes.mjs";

beforeEach((t) => {
    const external = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected external request"));
    t.after(() => assert.equal(external.mock.callCount(), 0));
});

test("a verified NEW_TAG, rename and deletion replay in order for one tag", async () => {
    const changes = await tagHistory();
    const [created, updated, removed] = changes;
    assert.deepEqual(
        changes.map((c) => [c.kind, c.type, c.source, c.before?.name, c.after?.name]),
        [
            ["tags", "created", "webhook", undefined, "Support"],
            ["tags", "updated", "reconcile", "Support", "Operations"],
            ["tags", "removed", "reconcile", "Operations", undefined],
        ],
    );
    assert.ok(created.id);
    assert.equal(created.id, updated.id);
    assert.equal(updated.id, removed.id);
    assert.deepEqual(created.after, updated.before);
    assert.deepEqual(updated.after, removed.before);
    assert.deepEqual(changes.map((c) => c.cursor), [0, 1, 2].map((step) => ({
        stream: created.cursor.stream, sequence: created.cursor.sequence + step,
    })));
});

async function setup(t, { delay = 0, accept = true } = {}) {
    let receiver;
    const errors = [];
    const local = createClockifyEmulator({
        role: "owner",
        visibilityDelayMs: { tags: delay },
        webhookRetryMs: [2_000],
        onWebhook: (request) => receiver.fetch(request),
    });
    const ws = createClockifyClient({
        apiKey: "offline", fetch: local.fetch, retryPolicy: false,
    }).workspace(local.workspaceId);
    const db = new DatabaseSync(":memory:");
    const storage = createSQLiteChangeStore(db, "test-owner");
    const feed = ws.changes({ storage, intervalMs: false });
    t.after(async () => {
        await feed.close();
        db.close();
        await local.close();
    });
    const hook = await ws.webhooks.create({
        name: "Test tags", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID",
        triggerSource: [], url: "https://example.invalid/tags",
    });
    function connect(valid = true) {
        receiver = feed.webhooks({
            expectedToken: valid ? hook.authToken : "different-local-token",
            onError: (error) => { errors.push(error.statusCode); },
        });
    }
    connect(accept);
    const initial = await feed.reconcile();
    await local.advance(local.rateLimit.windowMs);
    const history = () => Array.fromAsync(ws.changes({ storage, after: initial.cursor, mode: "replay" }));
    return { local, ws, feed, history, connect, errors };
}

test("the receiver rejects a mismatched token and a later valid retry reads the current name", async (t) => {
    const { local, ws, history, connect } = await setup(t, { accept: false });
    const tag = await ws.tags.create({ name: "Original" });
    const before = local.requests.length;
    await local.advance(0);
    assert.equal(local.events[0].attempts[0].statusCode, 401);
    assert.equal(local.requests.length, before);
    assert.deepEqual(await history(), []);

    await ws.tags.update({ tagId: tag.id, name: "Current", archived: false });
    connect();
    await local.advance(2_000);
    assert.equal(local.events[0].status, "SUCCEEDED");
    assert.deepEqual((await history()).map((c) => [c.type, c.source, c.after.name]), [
        ["created", "webhook", "Current"],
    ]);
});

test("an early delivery never inserts an unreadable tag and reconciliation repairs the gap", async (t) => {
    const { local, ws, feed, history } = await setup(t, { delay: 250 });
    const tag = await ws.tags.create({ name: "Delayed" });
    await local.advance(0);
    assert.equal(local.events[0].attempts[0].statusCode, 200);
    assert.deepEqual(await history(), []);
    await local.advance(local.rateLimit.windowMs);
    await feed.reconcile();
    assert.deepEqual((await history()).map((c) => [c.id, c.type, c.source]), [
        [tag.id, "created", "reconcile"],
    ]);
});

test("a quota failure leaves the checkpoint intact and retry delivers the tag only once", async (t) => {
    const { local, ws, feed, history, errors } = await setup(t);
    const before = (await feed.snapshot()).cursor;
    for (let i = 1; i < local.rateLimit.limit; i++) await ws.tags.list();
    const tag = await ws.tags.create({ name: "Last request" });
    await local.advance(0);
    assert.equal(local.events[0].status, "RETRYING");
    assert.equal(local.events[0].attempts[0].statusCode, 500);
    assert.deepEqual(errors, [429]);
    assert.deepEqual((await feed.snapshot()).cursor, before);
    await local.advance(2_000);
    assert.equal(local.events[0].status, "SUCCEEDED");
    await local.advance(local.rateLimit.windowMs);
    await feed.reconcile();
    assert.deepEqual((await history()).map((c) => [c.id, c.type, c.source]), [
        [tag.id, "created", "webhook"],
    ]);
});
