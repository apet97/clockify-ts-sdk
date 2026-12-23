import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";

const hour = { duration: 3600, start: "2026-12-16T08:00:00Z" };

function world() {
    const twin = createClockifyEmulator({ rateLimit: false });
    const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch: twin.fetch });
    const saved = () => twin.state.entries.filter((entry) => entry.description === "Copy");
    const other = twin.state.users.map(({ id }) => String(id)).find((id) => id !== twin.userId)!;
    return { twin, client, ws: client.workspace(twin.workspaceId), saved, other };
}

describe("work for another person", () => {
    it("is not saved as time of the owner of the credential", async () => {
        const { twin, ws, saved, other } = world();
        const bound = ws.withContext({ userId: other, timeZone: "UTC" });
        const refusal = { name: "IntentRefusedError", recovery: expect.stringContaining("createForUser") as string };
        await expect(bound.work.log({ ...hour, description: "Copy" })).rejects.toMatchObject(refusal);
        await expect(bound.work.start({ description: "Copy" })).rejects.toMatchObject(refusal);
        await expect(ws.work.start({ userId: other, description: "Copy" })).rejects.toMatchObject(refusal);
        expect(saved()).toEqual([]);

        const own = await ws.withContext({ userId: twin.userId }).work.log({ ...hour, description: "Copy" });
        expect(own.resolved.userId).toBe(twin.userId);
        expect(saved()).toHaveLength(1);
    });
});

describe("work on a billable project", () => {
    it.each([
        ["takes the flag of the project", true, undefined, undefined, true],
        ["keeps false", true, undefined, false, false],
        ["takes the flags of the project and the task", true, true, undefined, true],
        ["stays off for a task that is not billable", true, false, undefined, false],
        ["stays off for a project that is not billable", false, true, undefined, false],
    ])("%s", async (_, project, task, asked, saves) => {
        const { twin, client, ws, saved } = world();
        const { workspaceId } = twin;
        const { id } = await client.projects.create({ workspaceId, name: "Website", billable: project });
        const made = task === undefined ? undefined : await client.tasks.create({ workspaceId, projectId: id!, name: "Draft" });
        for (const row of twin.state.tasks) if (made && row.id === made.id) row.billable = task;
        const work = { project: { id: id! }, ...(made?.id && { task: { id: made.id } }), description: "Copy", ...(asked !== undefined && { billable: asked }) };

        const logged = await ws.work.log({ ...hour, ...work });
        await ws.work.start({ ...work, userId: twin.userId });
        expect(saved().map((entry) => entry.billable)).toEqual([saves, saves]);
        expect(logged.sent.input.billable).toBe(saves ? true : asked);
    });
});
