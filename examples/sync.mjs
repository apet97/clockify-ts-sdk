// npm run build -w wrapper && npm run build -w testkit && node examples/sync.mjs
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { createSync } from "@apet97/clockify115-sdk/sync";
import { createSQLiteAdapter } from "@apet97/clockify115-sdk/sync-sqlite";
import { createTestDelivery } from "@apet97/clockify115-sdk/webhooks";
import { seedWorkspace } from "@apet97/clockify115-testkit";

const mock = seedWorkspace({ scenarios: ["archived", "dst", "multiple-currencies"] });
const db = new DatabaseSync(":memory:");
try {
    const client = createClockifyClient({ apiKey: "mock", baseUrl: await mock.listen() });
    const ws = client.workspace(mock.workspaceId);
    const sync = createSync(ws, createSQLiteAdapter(db));
    const initial = await sync.full();
    const tag = await ws.tags.create({ name: "Support" });
    const receiver = sync.webhooks({ expectedToken: "fixture" });
    const message = createTestDelivery({ event: "NEW_TAG", payload: tag, token: "fixture" });
    const deliver = () => receiver.receive({ headers: message.headers, payload: message.body });
    assert.equal((await deliver()).status, 200);
    const beforeDuplicate = await sync.snapshot();
    assert.ok(beforeDuplicate.records.some((row) => row.kind === "tags" && row.id === tag.id));
    assert.equal((await deliver()).status, 200);
    const duplicateWrites = (await sync.snapshot()).revision - beforeDuplicate.revision;
    assert.equal(duplicateWrites, 0);
    await ws.tags.delete({ tagId: tag.id }); // Simulate a missing delivery.
    const repaired = await sync.reconcile();
    assert.deepEqual(repaired.removed, [{ kind: "tags", id: tag.id }]);
    console.log(JSON.stringify({
        initial: initial.total, withTag: beforeDuplicate.records.length, duplicateWrites,
        missedDeletesRepaired: repaired.removed.length, final: repaired.total,
    }));
} finally {
    db.close();
    await mock.close();
}
