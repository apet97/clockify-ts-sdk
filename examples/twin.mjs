// The README quickstart against the twin: the testkit's in-memory Clockify emulator. No key, no network.
import { createClockifyClient } from "@apet97/clockify115-sdk";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";

const local = createClockifyEmulator();
const ws = createClockifyClient({ apiKey: "offline", fetch: local.fetch }).workspace(local.workspaceId);

const projects = await ws.projects.list({ archived: false, "page-size": 50 });
const entry = await ws.timeEntries.create({
    start: "2026-03-10T09:00:00Z", end: "2026-03-10T10:00:00Z", description: "Planning",
});
console.log({ projects: projects.length, created: entry.id, entriesInTwin: local.state.entries.length });
