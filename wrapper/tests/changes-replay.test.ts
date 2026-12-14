import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { expect, it, onTestFinished } from "vitest";

import { createReplay } from "../../testkit/cassettes.mjs";
import { createSQLiteChangeStore } from "../changes.js";
import { createClockifyClient } from "../create-client.js";

import { collect, message, token } from "./changes-fixtures.js";

const capture = new URL("../../spec/evidence/cassettes/elevation/sync-sqlite-20261213033725648.json", import.meta.url);
const workspaceId = "000000000000000000000001";
const prefix = "zz-sdk-test-20261213033725648-";

it("turns the recorded 64-request sync run into a replayable stream across duplicate, late and omitted hints", async () => {
    const replay = createReplay(JSON.parse(readFileSync(capture, "utf8")) as unknown);
    const client = createClockifyClient({ apiKey: "offline", fetch: replay.fetch, maxRetries: 0, retryPolicy: false });
    const ws = await client.workspace(workspaceId).withSettings("owner");
    const db = new DatabaseSync(":memory:");
    onTestFinished(() => db.close());
    const storage = createSQLiteChangeStore(db, "owner");
    const feed = ws.changes({ storage });
    const receiver = feed.webhooks({ expectedToken: token });
    const first = await feed.reconcile();
    expect(first.total).toBe(332);
    const tag = await ws.tags.create({ name: prefix + "original" });
    const added = message("NEW_TAG", tag);
    expect((await receiver.receive(added)).status).toBe(200);
    expect((await receiver.receive(added)).status).toBe(200);
    const renamed = await ws.tags.update({ tagId: tag.id, name: prefix + "changed", archived: false });
    expect((await receiver.receive(message("TAG_DELETED", tag))).status).toBe(200);

    const entry = await ws.timeEntries.create({
        description: prefix + "omitted", start: "2026-11-20T09:00:00Z", end: "2026-11-20T09:20:00Z",
    });
    if (!entry.id) throw new Error("Missing recorded entry ID.");
    await ws.tags.delete({ tagId: tag.id });
    await feed.reconcile();
    const remote = await ws.timeEntries.get({ timeEntryId: entry.id });
    await ws.timeEntries.delete({ timeEntryId: entry.id });
    expect((await receiver.receive(message("TIME_ENTRY_DELETED", entry))).status).toBe(200);
    await feed.close();
    replay.assertDone();

    const changes = await collect(ws.changes({ storage, after: first.cursor, mode: "replay" }));
    expect(changes).toMatchObject([
        { source: "webhook", kind: "tags", type: "created", after: tag },
        { source: "webhook", kind: "tags", type: "updated", before: tag, after: renamed },
        { source: "reconcile", kind: "tags", type: "removed", before: renamed },
        { source: "reconcile", kind: "timeEntries", type: "created", after: remote },
        { source: "webhook", kind: "timeEntries", type: "removed", before: remote },
    ]);
    expect(changes.map((change) => change.cursor.sequence)).toEqual([333, 334, 335, 336, 337]);
    expect(changes.map((change) => change.revision)).toEqual([2, 3, 4, 4, 5]);
});
