import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { loadWorkspaceCaller } from "../workspace-access.js";

// Clockify answers a null client with an empty text (spec/evidence/recordings/probe-project-lists.json row 66).
describe("a plan with null in a patch", () => {
    it("takes the client off a project, and a second plan finds nothing to do", async () => {
        const local = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false });
        const client = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false });
        const { context } = await loadWorkspaceCaller(client, local.workspaceId);
        const ws = client.workspace(local.workspaceId).withContext(context), { workspaceId } = local;
        const customer = await client.clients.create({ workspaceId, name: "Customer" });
        const { id: projectId } = await client.projects.create({ workspaceId, name: "With a client", clientId: customer.id, isPublic: true });
        const changes = [{ key: "no-client", action: "projects.update" as const, path: { projectId }, patch: { clientId: null } }];
        const plan = await ws.plan(changes);
        expect(plan.items[0]?.request.body).toMatchObject({ clientId: null, isPublic: true });
        const { results } = await ws.apply(plan, { budget: 1 });
        expect(results.map(({ key, status }) => [key, status])).toEqual([["no-client", "applied"]]);
        expect((await client.projects.get({ workspaceId, projectId })).clientId).toBe("");
        expect((await ws.plan(changes)).items[0]?.changed).toEqual([]);
    }, 120_000);
});
