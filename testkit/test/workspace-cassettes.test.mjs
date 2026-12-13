import assert from "node:assert/strict";
import test from "node:test";

import { createRecorder, createReplay, projectEvidence } from "../cassettes.mjs";

const workspaceId = "a".repeat(24);
const hook = "b".repeat(24);
const root = "https://api.clockify.me/api/v1/workspaces/";

test("the default projector retains only an explicit empty holiday or policy audience", () => {
    const { clean } = projectEvidence(workspaceId);
    const users = { contains: "CONTAINS", ids: [], status: "ACTIVE" };
    const empty = { everyoneIncludingNew: false, users };
    assert.deepEqual(clean(empty), empty);
    assert.deepEqual(clean({ ...empty, users: null }), { everyoneIncludingNew: false, users: null });
    for (const value of [[], [hook], { ...users, ids: [hook] }, { ...users, name: "private" }]) {
        assert.deepEqual(clean({ ...empty, users: value }), { everyoneIncludingNew: false });
    }
    assert.deepEqual(clean({ users }), {});
    assert.deepEqual(clean({ everyoneIncludingNew: true, users }), { everyoneIncludingNew: true });
    const report = projectEvidence(workspaceId, { reports: true });
    assert.deepEqual(report.clean({ users: { ...users, ids: [hook] } }).users.ids, ["2".padStart(24, "0")]);
});

test("entry field projection keeps the source and stable ID, never the supplied or returned value", () => {
    const { clean } = projectEvidence(workspaceId, { reports: true });
    const part = { customFieldId: "c".repeat(24), sourceType: "WORKSPACE" };
    const visible = [{ customFieldId: "0".repeat(23) + "2", sourceType: "WORKSPACE" }];
    assert.deepEqual(clean({
        customFields: [{ ...part, value: "private", description: "private" }],
        customFieldValues: [{ ...part, value: { totals: [10] }, amount: 10 }],
    }), { customFields: visible, customFieldValues: visible });
    assert.deepEqual(clean({ customFields: [5, "USD", { customFieldId: "USD", sourceType: "hidden" }] }),
        { customFields: [null, null, {}] });
});

test("change-history queries distinguish known document types from arbitrary filter text", () => {
    const { query } = projectEvidence(workspaceId);
    for (const type of ["TASKS", "TIME_ENTRY_RATE", "TIME_ENTRY_CUSTOM_FIELD_VALUE", "USER_GROUPS"]) {
        assert.deepEqual(query(new URLSearchParams({ type, limit: "1" })), { type, limit: "1" });
    }
    assert.deepEqual(query(new URLSearchParams({ type: "private activity" })), { type: "redacted" });
});

test("the webhook rotation route is an empty PATCH and replay discloses no signing value", async () => {
    let calls = 0;
    const recorder = createRecorder({ workspaceId, fetch: async () => {
        calls++;
        return Response.json({ workspaceId, id: hook, authToken: "hidden", url: "https://example.org/hidden",
            webhookEvent: "NEW_TAG", enabled: true }, { headers: { "X-Token": "hidden" } });
    } });
    const url = root + workspaceId + "/webhooks/" + hook + "/token";
    const patch = { method: "PATCH" };
    for (const [address, init] of [[url, { method: "PUT" }], [url, { ...patch, body: "{}" }],
        [url + "?x=1", patch], [url + "/token", patch], [url.replace(hook, "token"), patch],
        [url.replace("webhooks", "users"), patch], [url.replace(workspaceId, hook), patch]]) {
        await assert.rejects(recorder.fetch(address, init));
    }
    assert.equal(calls, 0);
    await recorder.fetch(url, patch);
    assert.equal(calls, 1);
    const tape = recorder.cassette();
    assert.doesNotMatch(JSON.stringify(tape), /authToken|X-Token|hidden|example.org|b{24}/);
    const replay = createReplay(tape);
    const result = await replay.fetch("https://api.clockify.me/api/v1" + tape.rows[0].request.path, patch);
    const fields = await result.json();
    assert.equal(fields.webhookEvent, "NEW_TAG");
    assert.equal(fields.authToken, undefined);
    replay.assertDone();
});

test("creation permissions preserve enumerated values without copying generic custom field data", () => {
    const { clean } = projectEvidence(workspaceId);
    const permissions = { whoCanCreateTasks: "ADMINS", whoCanCreateTags: { value: "ADMINS_AND_PROJECT_MANAGERS" },
        whoCanCreateProjectsAndClients: { value: "EVERYONE" } };
    assert.deepEqual(clean({ entityCreationPermissions: permissions, value: "private" }), { entityCreationPermissions: permissions });
    assert.deepEqual(clean({ whoCanCreateTasks: { value: "private" }, whoCanCreateTags: { value: "USD" } }),
        { whoCanCreateTasks: {}, whoCanCreateTags: {} });
});
