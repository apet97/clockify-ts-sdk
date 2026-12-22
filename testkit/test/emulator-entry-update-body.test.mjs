import assert from "node:assert/strict";
import test from "node:test";

import { emulateAddon } from "../index.mjs";

const manifest = {
    key: "update-body", name: "Update body", schemaVersion: "1.3", baseUrl: "http://127.0.0.1:1",
    scopes: ["TIME_ENTRY_READ", "TIME_ENTRY_WRITE"], lifecycle: [], webhooks: [], components: [],
};

test("a full-body update with an empty customFields list is decided like the same update without it", async () => {
    const emulator = emulateAddon({ manifest, role: "owner" });
    const entries = emulator.backendUrl + "/workspaces/" + emulator.workspaceId + "/time-entries";
    const send = async (method, url, body) => {
        const response = await emulator.fetch(url, {
            method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
    };
    const interval = { start: "2026-11-02T09:00:00Z", end: "2026-11-02T10:00:00Z" };
    const created = await send("POST", entries, { ...interval, description: "abc-1", billable: false });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.customFieldValues, []);
    // The body `timeEntryUpdate.body` writes for this entry.
    const full = { ...interval, billable: false, customFields: [], type: "REGULAR", description: "ABC-1" };
    const updated = await send("PUT", entries + "/" + created.body.id, full);
    assert.equal(updated.status, 200);
    assert.equal(updated.body.description, "ABC-1");
    assert.deepEqual(updated.body.customFieldValues, []);
    // Clockify ignores a value for a field the workspace does not have (entry-rules-2026-12-22.json, field.update.unknown-field).
    const field = { customFieldId: "a".repeat(24), value: "x" };
    const unknown = await send("PUT", entries + "/" + created.body.id, { ...full, customFields: [field] });
    assert.equal(unknown.status, 200);
    assert.deepEqual(unknown.body.customFieldValues, []);
    emulator.close();
});
