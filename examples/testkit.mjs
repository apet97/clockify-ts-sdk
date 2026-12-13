// npm run build -w testkit && node examples/testkit.mjs
import assert from "node:assert/strict";
import { createRecorder, createReplay, seedWorkspace } from "@apet97/clockify115-testkit";

const mock = seedWorkspace({ role: "member", scenarios: ["dst", "locked", "multiple-currencies"] });
const recorder = createRecorder({ workspaceId: mock.workspaceId, role: "member", plan: "TRIAL", fetch });
const url = (await mock.listen()) + "/workspaces/" + mock.workspaceId + "/projects?page=1&page-size=1";
try {
    const response = await recorder.fetch(url);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).length, 1);
} finally {
    await mock.close();
}

const tape = recorder.cassette();
const replay = createReplay(tape);
const projects = await (await replay.fetch(url)).json();
assert.equal(projects.length, 1);
replay.assertDone();
console.log(JSON.stringify({
    seededEntries: mock.state.entries.length, currencies: mock.workspace.currencies.map((c) => c.code),
    recorded: tape.rows.length, replayedAfterShutdown: projects.length, remaining: replay.remaining,
}));
