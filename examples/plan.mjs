import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { createClockifyEmulator } from "../testkit/emulator.mjs";

import { openJournal } from "./plan-journal.mjs";

// No rate limit: the clock of the twin stands still, so 20 requests would be the limit of the whole script.
const local = createClockifyEmulator({ rateLimit: false });
const directory = mkdtempSync(join(tmpdir(), "clockify-example-"));
const filename = join(directory, "journal.db");
let journal = openJournal(filename);
try {
    const workspace = () => createClockifyClient({ apiKey: "offline", fetch: local.fetch }).workspace(local.workspaceId);
    const start = Date.parse("2026-03-10T09:00:00Z");
    const changes = Array.from({ length: 12 }, (_, i) => ({
        key: "import-42-row-" + i, action: "timeEntries.create",
        body: {
            projectId: local.fixtures.projects.public.id, description: "Shift " + i,
            start: new Date(start + i * 300000).toISOString(), end: new Date(start + (i + 1) * 300000).toISOString(),
        },
    }));
    const ws = workspace();
    const plan = await ws.plan(changes);
    const saved = JSON.stringify(plan);
    const stop = new Error("Pause after five");
    try {
        await ws.apply(plan, { budget: 12, journal, onProgress(row) { if (row.position === 5) throw stop; } });
    } catch (error) {
        if (error !== stop) throw error;
    }
    journal.close();
    journal = openJournal(filename);
    const resumed = await workspace().apply(JSON.parse(saved), { budget: 12, journal });
    const creates = local.requests.filter((request) => request.method === "POST").length;
    if (!resumed.complete || creates !== 12 || resumed.skipped !== 5) throw new Error("Recovery failed");
    console.log({ planned: plan.counts.mutations, resumed: resumed.applied, skipped: resumed.skipped, creates });
} finally {
    journal.close();
    await local.close();
    rmSync(directory, { recursive: true, force: true });
}
