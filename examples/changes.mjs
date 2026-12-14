// npm run build -w wrapper && npm run build -w testkit && node examples/changes.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSQLiteChangeStore } from "@apet97/clockify115-sdk/changes";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { createTestDelivery } from "@apet97/clockify115-sdk/webhooks";
import { seedWorkspace } from "@apet97/clockify115-testkit";

const directory = mkdtempSync(join(tmpdir(), "clockify-changes-"));
const path = join(directory, "changes.sqlite");
const mock = seedWorkspace();
const scope = "example-owner";
const applied = [];

// One atomic statement advances the tag count and this consumer's checkpoint together.
// Every event advances the checkpoint, including events for other collections.
function apply(db, change) {
    const delta = change.kind !== "tags" ? 0 : Number(change.after !== null) - Number(change.before !== null);
    const { stream, sequence } = change.cursor;
    const result = db.prepare(`UPDATE tag_count SET total = total + ?, sequence = ?
        WHERE stream = ? AND sequence = ?`).run(delta, sequence, stream, sequence - 1);
    assert.equal(result.changes, 1, "unexpected stream, gap or duplicate");
    applied.push(change.type);
}

let db = new DatabaseSync(path);
try {
    const ws = createClockifyClient({ apiKey: "mock", baseUrl: await mock.listen() }).workspace(mock.workspaceId);
    const storage = createSQLiteChangeStore(db, scope);
    const producer = ws.changes({ storage });
    await producer.reconcile();
    const initial = await producer.snapshot();
    const startingCount = initial.records.filter((row) => row.kind === "tags").length;
    db.exec("CREATE TABLE tag_count (stream TEXT PRIMARY KEY, sequence INTEGER, total INTEGER)");
    db.prepare("INSERT INTO tag_count VALUES (?, ?, ?)").run(initial.cursor.stream, initial.cursor.sequence, startingCount);

    const receiver = producer.webhooks({ expectedToken: "fixture" });
    const tag = await ws.tags.create({ name: "Support" });
    const { headers, body } = createTestDelivery({ event: "NEW_TAG", payload: tag, token: "fixture" });
    async function deliver() {
        assert.equal((await receiver.receive({ headers, payload: body })).status, 200);
    }
    await deliver();
    await deliver(); // Retry for an unchanged tag.
    await ws.tags.update({ tagId: tag.id, name: "Operations", archived: false });
    await deliver(); // A late copy of the create hint. The API now returns the new name.
    await producer.close();

    for await (const change of ws.changes({ storage, mode: "replay", after: initial.cursor })) {
        apply(db, change);
        break; // Stop after the create, leaving the rename in the log.
    }
    db.close();
    db = undefined;

    await ws.tags.delete({ tagId: tag.id }); // No webhook while offline.
    db = new DatabaseSync(path);
    const reopened = createSQLiteChangeStore(db, scope);
    const after = db.prepare("SELECT stream, sequence FROM tag_count").get();
    for await (const change of ws.changes({ storage: reopened, mode: "once", after })) apply(db, change);

    const { total, sequence } = db.prepare("SELECT total, sequence FROM tag_count").get();
    assert.deepEqual(applied, ["created", "updated", "removed"]);
    assert.equal(total, startingCount);
    assert.equal(sequence, initial.cursor.sequence + 3);
    console.log(JSON.stringify({ applied, resumed: applied.length - 1, countRestored: total === startingCount }));
} finally {
    db?.close();
    await mock.close();
    rmSync(directory, { recursive: true, force: true });
}
