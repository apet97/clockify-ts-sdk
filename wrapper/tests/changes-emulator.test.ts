import { DatabaseSync } from "node:sqlite";

import { expect, it, onTestFinished } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createSQLiteChangeStore } from "../changes.js";
import { createClockifyClient } from "../create-client.js";
import type { SyncReceiver } from "../sync.js";

import { collect } from "./changes-fixtures.js";

it("repairs late visibility and a missed rename without duplicating a change after a lost acknowledgement", async () => {
    const db = new DatabaseSync(":memory:");
    const storage = createSQLiteChangeStore(db, "local-owner");
    const replies: number[] = [];
    const local = createClockifyEmulator({
        rateLimit: false, visibilityDelayMs: { tags: 200 }, webhookRetryMs: [300, 300],
        async onWebhook(request) {
            const reply = await receiver.fetch(request);
            replies.push(reply.status);
            // The receiver processes all three deliveries. The first two
            // acknowledgements never reach the local sender.
            return replies.length < 3 ? new Response(null, { status: 503 }) : reply;
        },
    });
    const ws = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false }).workspace(local.workspaceId);
    const feed = ws.changes({ storage });
    onTestFinished(async () => {
        await feed.close();
        db.close();
    });
    const { cursor } = await feed.reconcile();
    const { records } = await feed.snapshot();
    expect(records.find(row => row.kind === "tasks")?.data).toMatchObject({ assigneeId: null });
    expect(records.find(row => row.kind === "projects")?.data).toMatchObject({
        budgetEstimate: null, timeEstimate: { resetOption: null },
    });
    expect(records.find(row => row.kind === "workspace")?.data).toMatchObject({
        costRate: null, cakeOrganizationId: null, subdomain: { name: null },
    });
    const hook = await ws.webhooks.create({
        name: "Receiver", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID",
        triggerSource: [], url: "https://never-contact.invalid/delivery",
    });
    const receiver: SyncReceiver = feed.webhooks({ expectedToken: hook.authToken! });
    const tag = await ws.tags.create({ name: "Release" });

    await local.advance(0);
    expect((await feed.snapshot()).cursor).toEqual(cursor);
    await local.advance(300);
    const created = { stream: cursor.stream, sequence: cursor.sequence + 1 };
    expect((await feed.snapshot()).cursor).toEqual(created);
    await local.advance(300);
    expect(replies).toEqual([200, 200, 200]);
    expect((await feed.snapshot()).cursor).toEqual(created);

    // No rename event was registered. Reconciliation publishes it once.
    await ws.tags.update({ tagId: tag.id, name: "Launched", archived: false });
    await local.advance(200);
    expect((await feed.reconcile()).changes).toBe(1);
    expect((await feed.reconcile()).changes).toBe(0);
    await feed.close();

    const replay = (after: typeof cursor) => collect(ws.changes({ storage, mode: "replay", after }));
    const changes = await replay(cursor);
    expect(changes).toMatchObject([
        { type: "created", kind: "tags", id: tag.id, source: "webhook", before: null, after: { name: "Release" }, cursor: created },
        { type: "updated", kind: "tags", id: tag.id, source: "reconcile", before: { name: "Release" },
            after: { name: "Launched" }, cursor: { stream: cursor.stream, sequence: cursor.sequence + 2 } },
    ]);
    expect(await replay(created)).toEqual([changes[1]]);
});
