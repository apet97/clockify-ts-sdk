// Run with Node 22.13+ and both packages installed. All requests stay in memory.
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { createSQLiteChangeStore } from "@apet97/clockify115-sdk/changes";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";

export async function tagHistory() {
    let receiver;
    const local = createClockifyEmulator({
        role: "owner",
        onWebhook: (request) => receiver.fetch(request),
    });
    const ws = createClockifyClient({
        apiKey: "offline", fetch: local.fetch, retryPolicy: false,
    }).workspace(local.workspaceId);
    const db = new DatabaseSync(":memory:");
    const storage = createSQLiteChangeStore(db, "example-owner");
    const feed = ws.changes({ storage, intervalMs: false });

    try {
        const hook = await ws.webhooks.create({
            name: "Tag changes",
            webhookEvent: "NEW_TAG",
            triggerSourceType: "WORKSPACE_ID",
            triggerSource: [],
            url: "https://example.invalid/tags",
        });
        receiver = feed.webhooks({ expectedToken: hook.authToken });
        const initial = await feed.reconcile();

        // Each scan uses most of the Trial request budget. Advance the virtual
        // clock between phases, and dispatch the create hint immediately.
        await local.advance(local.rateLimit.windowMs);
        const tag = await ws.tags.create({ name: "Support" });
        await local.advance(0);
        if (local.events[0]?.status !== "SUCCEEDED") throw new Error("Tag delivery failed.");

        // NEW_TAG covers creation. A scan discovers each later change.
        await local.advance(local.rateLimit.windowMs);
        await ws.tags.update({ tagId: tag.id, name: "Operations", archived: false });
        await feed.reconcile();
        await local.advance(local.rateLimit.windowMs);
        await ws.tags.delete({ tagId: tag.id });
        await feed.reconcile();
        await feed.close();

        const replay = ws.changes({ storage, mode: "replay", after: initial.cursor });
        return await Array.fromAsync(replay);
    } finally {
        await feed.close();
        db.close();
        await local.close();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    for (const { type, source, before, after } of await tagHistory()) {
        console.log(type, source, before?.name ?? "-", "->", after?.name ?? "-");
    }
}
