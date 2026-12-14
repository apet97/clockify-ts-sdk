// Offline. Run node examples/entry-fields.mjs after building the SDK and Testkit.
import assert from "node:assert/strict";
import { createClockifyClient } from "@apet97/clockify115-sdk";
import { userId, workspaceId } from "@apet97/clockify115-sdk/domain";
import { IntentRefusedError } from "@apet97/clockify115-sdk/intents";
import { MOCK_ROLES, seedWorkspace } from "@apet97/clockify115-testkit";

const counts = { omittedWritesPrevented: 0, fieldReadbacks: 0, warnedStarts: 0, stopsPrevented: 0, roles: 0 };
for (const role of MOCK_ROLES) {
    const mock = seedWorkspace({ role, scenarios: ["required-custom-fields"], customFieldType: "CHECKBOX" });
    try {
        const client = createClockifyClient({ apiKey: "offline", baseUrl: await mock.listen(), retryPolicy: false });
        const actor = userId(mock.userId);
        const field = mock.state.customFields.find((item) => item.type === "CHECKBOX" && item.required);
        const entity = {
            kiosk: false, fieldTarget: "TIMEENTRY", fieldType: field.type,
            requiredCustomField: true, checkboxDefault: field.workspaceDefaultValue,
        };
        const ws = (await client.workspace(workspaceId(mock.workspaceId)).withSettings(role))
            .withContext({ userId: actor, recordedSettings: "0.11", entity });
        const start = "2026-11-17T10:05:00Z", end = "2026-11-17T10:06:00Z";
        const before = mock.requests.length;
        await assert.rejects(ws.work.log({ start, duration: "1m", description: "Missing field" }), IntentRefusedError);
        assert.equal(mock.requests.length, before);
        counts.omittedWritesPrevented++;

        const permission = ws.can("timeEntries.createForUser", { entity: {
            ...entity, userId: actor, locked: false, approved: false, task: false, project: false,
            customFieldSupplied: true, customFieldChecked: false,
        } });
        assert.equal(permission.status, "supported");
        const created = await ws.timeEntries.createForUser({
            userId: actor, start, end, description: "Explicit false",
            customFields: [{ customFieldId: field.id, sourceType: "WORKSPACE", value: false }],
        });
        const saved = await ws.timeEntries.get({ timeEntryId: created.id });
        assert.equal(saved.customFieldValues.find((item) => item.customFieldId === field.id).value, false);
        counts.fieldReadbacks++;

        const current = ws.withContext({ entity: { ...entity, approved: false } });
        const timer = await current.work.start({ start: end, description: "Missing checkbox on a timer" });
        assert.match(timer.warnings.join(" "), /stop.*required custom field/);
        counts.warnedStarts++;
        await assert.rejects(current.work.stop({ end: "2026-11-17T10:07:00Z" }), IntentRefusedError);
        assert.equal(mock.requests.some((row) => row.method === "PATCH"), false);
        counts.stopsPrevented++;
        counts.roles++;
    } finally {
        await mock.close();
    }
}
console.log(counts);
