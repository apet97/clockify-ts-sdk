import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { expect, it, onTestFinished } from "vitest";

import { createReplay } from "../../testkit/cassettes.mjs";
import { createClockifyClient } from "../create-client.js";
import { createSQLiteAdapter } from "../sync-sqlite.js";
import { createSync, type SyncKind, type SyncSnapshot } from "../sync.js";
import type { WebhookEventName } from "../webhook-events.js";
import { CLOCKIFY_SIGNATURE_HEADER, CLOCKIFY_WEBHOOK_EVENT_HEADER } from "../webhooks.js";

const capture = new URL("../../spec/evidence/cassettes/elevation/sync-sqlite-20261213033725648.json", import.meta.url);
const workspaceId = "000000000000000000000001";
const prefix = "zz-sdk-test-20261213033725648-";

function keys(snapshot: SyncSnapshot) {
    return new Set(snapshot.records.map(({ kind, id }) => kind + "/" + id));
}

it("replays the recorded SQLite sync through duplicate, stale and missed deliveries", async () => {
    const replay = createReplay(JSON.parse(readFileSync(capture, "utf8")) as unknown);
    const client = createClockifyClient({ apiKey: "offline", fetch: replay.fetch, maxRetries: 0, retryPolicy: false });
    const ws = await client.workspace(workspaceId).withSettings("owner");
    const db = new DatabaseSync(":memory:");
    onTestFinished(() => db.close());
    const engine = createSync(ws, createSQLiteAdapter(db));
    const token = "local-delivery";
    const receiver = engine.webhooks({ expectedToken: token });
    async function notify(event: WebhookEventName, payload: object) {
        const receipt = await receiver.receive({
            headers: { [CLOCKIFY_SIGNATURE_HEADER]: token, [CLOCKIFY_WEBHOOK_EVENT_HEADER]: event },
            payload: JSON.stringify(payload),
        });
        expect(receipt.status).toBe(200);
    }
    async function find(kind: SyncKind, id: string) {
        const { records } = await engine.snapshot();
        return records.find((row) => row.kind === kind && row.id === id)?.data;
    }

    const full = await engine.full();
    const initial = await engine.snapshot();
    expect(full.total).toBe(332);
    expect(keys(initial).size).toBe(full.total);
    expect(initial.records.filter((row) => row.kind === "timeEntries")).toHaveLength(300);
    expect(await find("workspace", workspaceId)).toMatchObject({ id: workspaceId });

    const tag = await ws.tags.create({ name: prefix + "original" });
    await notify("NEW_TAG", tag);
    expect(await find("tags", tag.id)).toEqual(tag);
    const saved = await engine.snapshot();
    await notify("NEW_TAG", tag);
    expect((await engine.snapshot()).revision).toBe(saved.revision);

    const updated = await ws.tags.update({ tagId: tag.id, name: prefix + "changed", archived: false });
    await notify("TAG_DELETED", tag);
    expect(updated.name).not.toBe(tag.name);
    expect(await find("tags", tag.id)).toEqual(updated);

    // Neither change gets a delivery. The mirror still contains the tag and lacks the entry.
    const entry = await ws.timeEntries.create({
        description: prefix + "omitted", start: "2026-11-20T09:00:00Z", end: "2026-11-20T09:20:00Z",
    });
    if (!entry.id) throw new Error("The recorded entry response lacks an ID.");
    await ws.tags.delete({ tagId: tag.id });
    expect(await find("tags", tag.id)).toEqual(updated);
    expect(await find("timeEntries", entry.id)).toBeUndefined();

    const repaired = await engine.reconcile();
    expect(repaired.created).toContainEqual({ kind: "timeEntries", id: entry.id });
    expect(repaired.removed).toContainEqual({ kind: "tags", id: tag.id });
    expect(await find("tags", tag.id)).toBeUndefined();
    const remote = await ws.timeEntries.get({ timeEntryId: entry.id });
    expect(remote.timeInterval.duration).toBe("PT20M");
    expect(await find("timeEntries", entry.id)).toEqual(remote);

    await ws.timeEntries.delete({ timeEntryId: entry.id });
    await notify("TIME_ENTRY_DELETED", entry);
    expect(keys(await engine.snapshot())).toEqual(keys(initial));
    replay.assertDone();
});
