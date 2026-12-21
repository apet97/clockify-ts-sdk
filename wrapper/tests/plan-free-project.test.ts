import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { loadWorkspaceCaller } from "../workspace-access.js";

// Owner-stated (updateProject.free-plan-public): on FREE a project PUT must send isPublic: true.
describe("plan and apply on a Free workspace", () => {
    it("plans a project archive with isPublic: true, which the twin requires on FREE", async () => {
        const local = createClockifyEmulator({ plan: "FREE", rateLimit: false });
        const client = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false });
        const caller = await loadWorkspaceCaller(client, local.workspaceId);
        expect(caller.context.plan).toBe("FREE");
        const ws = client.workspace(local.workspaceId).withContext(caller.context);
        const project = (await ws.projects.list({ "page-size": 50, archived: false })).find((row) => row.public === false);
        expect(project).toBeDefined();
        const plan = await ws.plan([{ key: "archive-1", action: "projects.update", path: { projectId: project!.id }, patch: { archived: true } }]);
        expect(plan.items[0]?.request.body).toMatchObject({ archived: true, isPublic: true });
        // The twin models no Free-plan answer for a whole project update (501 unknown); what matters here is
        // that it is not the owner-stated refusal of a body without isPublic: true.
        const result = await ws.apply(plan, { budget: 1 });
        const error = (result.results[0] as { error?: { statusCode?: number; body?: { message?: string } } }).error;
        expect(error?.body?.message ?? "").not.toMatch(/free-plan-public/);
        expect(error?.statusCode).not.toBe(400);
    }, 120_000);
});
