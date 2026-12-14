import { describe, expect, it, onTestFinished } from "vitest";

import { seedWorkspace } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { IntentRefusedError } from "../intents.js";

const action = "timeEntries.create";
const start = "2026-01-15T10:00:00Z";
const end = "2026-01-15T10:01:00.000Z";

async function lockedOwner() {
    const mock = seedWorkspace({ role: "owner", scenarios: ["locked"] });
    onTestFinished(() => mock.close());
    const sdk = createClockifyClient({ apiKey: "mock", baseUrl: await mock.listen() });
    const ws = (await sdk.workspace(mock.workspaceId).withSettings("owner")).withContext({ recordedSettings: "0.11", region: "global" });
    return { ws, mock, projectId: mock.fixtures.projects.public.id, taskId: mock.fixtures.tasks.public.id };
}

describe("the observed owner exception on a locked public project", () => {
    it("preserves a supplied Kiosk setting even without a custom field requirement", async () => {
        const { ws, mock } = await lockedOwner();
        const before = mock.requests.length;
        const scoped = ws.withContext({ entity: { kiosk: true } });
        await expect(scoped.work.log({ start, duration: 60 })).rejects.toBeInstanceOf(IntentRefusedError);
        expect(mock.requests).toHaveLength(before);
    });

    it("refuses to log a task in the locked period before looking up either record", async () => {
        const { ws, mock, projectId, taskId } = await lockedOwner();
        const entity = {
            mode: "manual", subject: "self", approved: false, locked: true,
            project: true, visibility: "public", archived: false,
        } as const;
        expect(ws.can(action, { entity })).toMatchObject({
            status: "supported", source: expect.stringMatching(/capabilities-locked-/),
        });
        expect(ws.can(action, { entity: { ...entity, task: true } }).status).toBe("unknown");
        const before = mock.requests.length;
        const log = ws.work.log({ start, duration: 60, project: { id: projectId }, task: { id: taskId } });
        await expect(log).rejects.toBeInstanceOf(IntentRefusedError);
        expect(mock.requests).toHaveLength(before);
    });

    it("restricts only the unmeasured task in a plan and prevents a partial apply", async () => {
        const { ws, mock, projectId, taskId } = await lockedOwner();
        const body = { start, end, projectId, description: "Locked work" };
        const plan = await ws.plan([
            { key: "project", action, body },
            { key: "task", action, body: { ...body, taskId } },
        ]);
        expect(plan.items[0]?.capability.status).toBe("supported");
        expect(plan.items[1]?.capability.status).toBe("unknown");
        expect(plan.items[1]?.restriction).toMatch(/locked/i);
        expect(plan.counts.restricted).toBe(1);
        await expect(ws.apply(plan, { budget: 2 })).rejects.toMatchObject({ code: "restricted" });
        expect(mock.requests.every((request) => request.method === "GET")).toBe(true);
    });
});
