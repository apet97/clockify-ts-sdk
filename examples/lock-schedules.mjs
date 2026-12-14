// Run from a built checkout or with the SDK and testkit installed. No account needed.
import assert from "node:assert/strict";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { IntentRefusedError } from "@apet97/clockify115-sdk/intents";
import { seedWorkspace } from "@apet97/clockify115-testkit";

for (const lockSchedule of ["fixed", "weekly", "monthly", "older-than-months", "older-than-weeks", "older-than-days"]) {
    const mock = seedWorkspace({ role: "member", scenarios: ["locked"], lockSchedule });
    try {
        const sdk = createClockifyClient({ baseUrl: await mock.listen(), apiKey: "offline" });
        const ws = (await sdk.workspace(mock.workspaceId).withSettings("member")).withContext({ recordedSettings: "0.11" });
        const cutoff = mock.workspace.workspaceSettings.lockTimeEntries;
        const input = { project: { id: mock.fixtures.projects.public.id }, description: "Cutoff control", duration: 60 };
        const prior = mock.requests.length;
        const start = new Date(Date.parse(cutoff) - 120000).toISOString();
        await assert.rejects(ws.work.log({ ...input, start }), IntentRefusedError);
        const refusedCalls = mock.requests.length - prior;
        assert.equal(refusedCalls, 0);
        const entry = await ws.work.log({ ...input, start: cutoff });
        assert.equal(Date.parse(entry.sent.input.start), Date.parse(cutoff));
        assert.equal(entry.warnings.length, 0);
        console.log(lockSchedule, cutoff, "requests before cutoff", refusedCalls, "at cutoff", entry.returned.timeInterval.duration);
    } finally {
        await mock.close();
    }
}
