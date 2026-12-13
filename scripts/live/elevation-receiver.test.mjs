import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createTestDelivery, createWebhookReceiver } from "@apet97/clockify115-sdk/webhooks";
import { openReceiver } from "./elevation-receiver.mjs";

test("only the intended signed tag can refresh storage, even if it arrives before the create response", async () => {
    const workspaceId = "0".repeat(24);
    const hook = { authToken: randomUUID(), workspaceId };
    const tag = { id: "1".repeat(24), name: "zz-sdk-test-inbound", workspaceId };
    const delivered = [];
    const engine = {
        webhooks({ expectedToken, onResult }) {
            return createWebhookReceiver({ expectedToken, handlers: {}, onUnhandled({ event, payload }) {
                delivered.push([event, payload.id]);
                onResult({ created: [{ kind: "tags", id: payload.id }] });
            } });
        },
    };
    let stopped = false;
    const listener = await openReceiver(workspaceId, async (origin) => ({ origin, close() { stopped = true; } }));
    const post = (token = hook.authToken, payload = tag, event = "NEW_TAG") =>
        fetch(listener.url, { method: "POST", ...createTestDelivery({ token, payload, event }) });
    try {
        assert.equal((await fetch(listener.url)).status, 404);
        const early = post(randomUUID());
        const receipt = listener.accept({ hook, tag, engine });
        assert.equal((await early).status, 401);
        assert.equal((await post(undefined, { ...tag, workspaceId: "2".repeat(24) })).status, 400);
        assert.equal((await post(undefined, { ...tag, name: tag.name + "-other" })).status, 400);
        assert.equal((await post(undefined, tag, "TAG_UPDATED")).status, 400);
        assert.equal((await post(undefined, { ...tag, note: "a".repeat(17000) })).status, 413);
        assert.equal((await post()).status, 200);
        assert.deepEqual(await receipt, { verified: true, matched: true, applied: true });
        assert.equal((await post()).status, 404);
        assert.deepEqual(delivered, [["NEW_TAG", tag.id]]);
    } finally { await listener.close(); }
    assert.equal(stopped, true);
});

test("relay setup failure closes the loopback service", async () => {
    let local;
    await assert.rejects(openReceiver("0".repeat(24), async (origin) => {
        local = origin;
        throw new Error("not_connected");
    }), /not_connected/);
    await assert.rejects(fetch(local));
});
