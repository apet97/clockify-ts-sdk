import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { previousPlanValues } from "../plan.js";
import { taskUpdate, type TaskUpdateBody } from "../updates.js";

/** A task in the twin, with the bodies that its updates sent. */
async function task(assigned: boolean) {
    const local = createClockifyEmulator({ rateLimit: false });
    const bodies: TaskUpdateBody[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        if (request.method === "PUT") bodies.push(await request.clone().json() as TaskUpdateBody);
        return local.fetch(request);
    };
    const client = createClockifyClient({ apiKey: "offline", fetch, retryPolicy: false });
    const where = { workspaceId: local.workspaceId, projectId: String(local.state.projects[2]!.id) };
    const { id } = await client.tasks.create({ ...where, body: { name: "Draft", ...(assigned && { assigneeIds: [local.userId] }) } });
    const ref = { ...where, taskId: id };
    return { bodies, client, local, ref, read: () => client.tasks.get(ref) };
}

// An update clears a list that it leaves out: omit-defaults.json rows 33 and 44 for the owner, omit-defaults-roles.json rows 55 and 96
// for an admin and a project manager, probe-project-writes.json row 14 for both lists.
describe("a task update and its lists of people and groups", () => {
    it.each([{ name: "Final" }, { status: "DONE" as const }])("changes a task that nobody is assigned to: %o", async (patch) => {
        const { bodies, client, ref, read } = await task(false);
        expect((await taskUpdate.apply(client, ref, patch)).changed).toEqual(Object.keys(patch));
        expect(await read()).toMatchObject({ ...patch, assigneeIds: [] });
        expect(bodies[0]).not.toHaveProperty("assigneeIds");
        expect(bodies[0]).not.toHaveProperty("userGroupIds");
    });

    it("keeps the assignees that the patch does not name", async () => {
        const { client, local, ref, read } = await task(true);
        await taskUpdate.apply(client, ref, { name: "Final" });
        expect(await read()).toMatchObject({ name: "Final", assigneeIds: [local.userId] });
    });

    it("keeps the assignee and the group of a task when only the name changes", async () => {
        const { bodies, client, local, ref, read } = await task(true);
        const group = await client.userGroups.create({ workspaceId: local.workspaceId, name: "Crew" });
        const both = { assigneeIds: [local.userId], userGroupIds: [group.id!] };
        await taskUpdate.apply(client, ref, { userGroupIds: both.userGroupIds });
        expect(await read()).toMatchObject({ name: "Draft", ...both });
        await taskUpdate.apply(client, ref, { name: "Final" });
        expect(await read()).toMatchObject({ name: "Final", ...both });
        expect(bodies.at(-1)).toMatchObject(both);
    });

    it("clears the assignees for an empty list", async () => {
        const { bodies, client, ref, read } = await task(true);
        expect((await taskUpdate.apply(client, ref, { assigneeIds: [] })).changed).toEqual(["assigneeIds"]);
        expect(await read()).toMatchObject({ name: "Draft", assigneeIds: [] });
        expect(bodies[0]).not.toHaveProperty("assigneeIds");
    });

    it("does not send the single assignee of the record beside a list that the caller clears or replaces", () => {
        const record = { name: "Draft", assigneeId: "u1", assigneeIds: ["u1"], userGroupIds: ["g1"], billable: false, budgetEstimate: 0, estimate: "PT0S", status: "ACTIVE" };
        const kept = { name: "Draft", userGroupIds: ["g1"], billable: false, budgetEstimate: 0, estimate: "PT0S", status: "ACTIVE" };
        expect(taskUpdate.body(record, { assigneeIds: [] })).toEqual(kept);
        expect(taskUpdate.body(record, { assigneeIds: ["u2"] })).toEqual({ ...kept, assigneeIds: ["u2"] });
        expect(taskUpdate.body(record, { userGroupIds: [] })).toEqual({ ...kept, assigneeIds: ["u1"], userGroupIds: undefined });
        expect(taskUpdate.body(record, { assigneeId: "u2", assigneeIds: [] })).toEqual({ ...kept, assigneeId: "u2" });
    });

    // probe-project-writes.json row 17 names a person without the list, and live-null-fields.json row 91 sends null without it.
    it("gives the task to the person of assigneeId alone, and to nobody for null", async () => {
        const { client, local, ref, read } = await task(true);
        const other = String(local.state.users.find(({ id }) => id !== local.userId)!.id);
        const ws = client.workspace(local.workspaceId).withContext({ userId: local.userId });
        const { projectId, taskId } = ref;
        for (const [assigneeId, before, after] of [[other, local.userId, [other]], [null, other, []]] as const) {
            const plan = await ws.plan([{ key: String(assigneeId), action: "tasks.update", path: { projectId, taskId }, patch: { assigneeId } }]);
            expect(previousPlanValues(plan.items[0]!)).toEqual({ assigneeId: before });
            expect((await ws.apply(plan, { budget: 1, report: true })).report!.items[0]).toMatchObject({ verdict: "match" });
            expect(await read()).toMatchObject({ name: "Draft", assigneeIds: after });
            expect((await taskUpdate.apply(client, ref, { assigneeId })).changed).toEqual([]);
        }
    });

    it("sees one person of several as a change to that person alone", () => {
        const record = { name: "Draft", assigneeId: null, assigneeIds: ["u1", "u2"], userGroupIds: [], billable: false, budgetEstimate: 0, estimate: "PT0S", status: "ACTIVE" };
        for (const assigneeId of ["u1", null]) {
            expect(taskUpdate.changed(record, { assigneeId })).toEqual(["assigneeId"]);
            expect(taskUpdate.body(record, { assigneeId })).toMatchObject({ assigneeId });
            expect(taskUpdate.body(record, { assigneeId })).not.toHaveProperty("assigneeIds");
        }
    });

    it("renames the task and clears its assignees in a plan, and the report shows the empty list that was asked for", async () => {
        const { client, local, ref, read } = await task(true);
        const ws = client.workspace(local.workspaceId).withContext({ userId: local.userId });
        const { projectId, taskId } = ref;
        const plan = await ws.plan([{ key: "task", action: "tasks.update", path: { projectId, taskId }, patch: { name: "Final", assigneeIds: [] } }]);
        const { complete, report } = await ws.apply(plan, { budget: 1, report: true });
        expect(complete).toBe(true);
        expect(report!.items[0]).toMatchObject({ verdict: "match", desired: { name: "Final", assigneeIds: [] } });
        expect(await read()).toMatchObject({ name: "Final", assigneeIds: [] });
    });
});
