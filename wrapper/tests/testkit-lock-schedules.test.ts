import { describe, expect, it, onTestFinished } from "vitest";

import { seedWorkspace } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { IntentRefusedError } from "../intents.js";

const schedules = [
    ["fixed", "2026-12-12T08:00:00Z"],
    ["weekly", "2026-12-07T08:00:00Z"],
    ["monthly", "2026-12-01T08:00:00Z"],
    ["older-than-months", "2026-06-12T07:00:00Z"],
    ["older-than-weeks", "2026-10-31T07:00:00Z"],
    ["older-than-days", "2026-12-07T08:00:00Z"],
] as const;
const entity = {
    mode: "manual", subject: "self", project: true, archived: false, visibility: "public",
    task: true, taskStatus: "ACTIVE", approved: false, locked: true,
} as const;

describe.each(schedules)("the %s workspace lock", (lockSchedule, cutoff) => {
    it.each(["owner", "member"] as const)("checks a completed %s entry against the measured instant", async (role) => {
        const mock = seedWorkspace({ role, scenarios: ["locked"], lockSchedule });
        onTestFinished(() => mock.close());
        const sdk = createClockifyClient({ apiKey: "offline", baseUrl: await mock.listen() });
        const ws = (await sdk.workspace(mock.workspaceId).withSettings(role)).withContext({
            recordedSettings: "0.11", region: "global", entity: { taskStatus: "ACTIVE" },
        });
        const before = new Date(Date.parse(cutoff) - 120000).toISOString();
        const input = {
            project: { id: mock.fixtures.projects.public.id }, task: { id: mock.fixtures.tasks.public.id },
            description: "Cutoff control", duration: 60,
        };
        const known = ws.can("timeEntries.create", { entity });
        expect(known.status).toBe(role === "member" ? "restricted" : "supported");
        expect(known.source).toContain("capabilities-fields-");
        const settings = { ...mock.workspace.workspaceSettings, lockTimeEntries: before };
        expect(ws.can("timeEntries.create", { entity, settings }).status).toBe("unknown");
        expect(ws.can("timeEntries.create", { entity: { ...entity, taskStatus: "DONE" } }).status).toBe("unknown");
        const startCount = mock.requests.length;
        if (role === "member") {
            await expect(ws.work.log({ ...input, start: before })).rejects.toBeInstanceOf(IntentRefusedError);
            expect(mock.requests).toHaveLength(startCount);
        } else {
            const receipt = await ws.work.log({ ...input, start: before });
            expect(receipt.warnings).toEqual([]);
            expect(receipt.returned.taskId).toBe(input.task.id);
        }
        const at = await ws.work.log({ ...input, start: cutoff });
        expect(Date.parse(at.sent.input.start)).toEqual(Date.parse(cutoff));
        expect(at.warnings).toEqual([]);
    });
});
