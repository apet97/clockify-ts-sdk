import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import type { WorkspaceChange } from "../plan.js";
import { loadWorkspaceCaller } from "../workspace-access.js";

async function twin() {
    const local = createClockifyEmulator();
    const client = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false });
    const caller = await loadWorkspaceCaller(client, local.workspaceId);
    const ws = client.workspace(local.workspaceId).withContext(caller.context);
    const [project] = await ws.projects.list({ "page-size": 50 });
    return { local, ws, projectId: project!.id };
}

const hours = (projectId: string): WorkspaceChange => ({ key: "hours-42", action: "timeEntries.create", body: {
    projectId, start: "2026-03-10T09:00:00Z", end: "2026-03-10T10:00:00Z", description: "Planning",
} });

describe("plan freshness ignores server-computed fields", () => {
    it("applies an entry create and then a rename of its project (docs/plan.md)", async () => {
        const { ws, projectId } = await twin();
        const tag = await ws.tags.create({ name: "Old" });
        const plan = await ws.plan([
            hours(projectId),
            { key: "rename-3", action: "projects.update", path: { projectId }, patch: { name: "Handover" } },
            { key: "old-tag-8", action: "tags.delete", path: { tagId: tag.id } },
        ]);
        const result = await ws.apply(plan, { budget: 3 });
        expect(result.results.map((row) => [row.key, row.status])).toEqual([
            ["hours-42", "applied"], ["rename-3", "applied"], ["old-tag-8", "applied"],
        ]);
        const project = await ws.projects.get({ projectId });
        expect(project.name).toBe("Handover");
        expect(project.duration).toBe("PT1H");
    }, 120_000);

    it("still refuses a plan whose target changed in a writable field", async () => {
        const { local, ws, projectId } = await twin();
        const plan = await ws.plan([{ key: "rename-3", action: "projects.update", path: { projectId }, patch: { name: "Handover" } }]);
        const stored = local.state.projects.find((row) => row.id === projectId);
        if (!stored) throw new Error("The twin has no such project.");
        stored.archived = true;
        await expect(ws.apply(plan, { budget: 1 })).rejects.toMatchObject({ code: "stale" });
    }, 120_000);
});
