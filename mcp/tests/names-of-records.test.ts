import { beforeEach, describe, expect, it, vi } from "vitest";

import { session, type Json } from "./twin-session.js";

// What the tools answer when a name stands for two records, for an archived one, or for many people at once.

beforeEach(() => {
    vi.stubGlobal("fetch", () => { throw new Error("These tests send nothing to the network."); });
    return () => vi.unstubAllGlobals();
});

const person = (number: number, name = `Person ${number}`) =>
    ({ id: number.toString(16).padStart(24, "c0"), name, email: `person${number}@example.com`, status: "ACTIVE", roles: [] });

async function office(users = [person(1, "Ana Kovac")], plan = "ENTERPRISE") {
    const run = await session({ plan, seed: { users } }), { client, workspaceId } = run;
    const newClient = async (name: string) => (await client.clients.create({ workspaceId, body: { name } })).id!;
    const newProject = async (name: string, clientId?: string) => (await client.projects.create({ workspaceId, name, ...(clientId && { clientId }) })).id!;
    const newTask = async (projectId: string, name: string) => (await client.tasks.create({ workspaceId, projectId, body: { name } })).id!;
    return { ...run, users, newClient, newProject, newTask };
}

it("a request for expenses alone is in the list of approvals, and its preview says whose it is", async () => {
    const run = await office(), { client, workspaceId, twin } = run;
    const travel = (await client.expenseCategories.create({ workspaceId, body: { name: "Travel" } })).id!;
    await client.expenses.create({ workspaceId, userId: twin.userId, amount: 5, categoryId: travel, date: "2026-11-10T00:00:00Z", projectId: twin.fixtures.projects.joined.id });
    await run.write("clockify_approvals_submit_with_type", { type: "EXPENSE", period: "WEEKLY", periodStart: "2026-11-09T00:00:00Z" });

    const listed = (await run.call("clockify_approvals_list", { status: "PENDING" })).data as unknown as { approvalRequest: { id: string; type: string } }[];
    expect(listed.map(({ approvalRequest }) => approvalRequest.type)).toContain("EXPENSE");
    const { id } = listed.find(({ approvalRequest }) => approvalRequest.type === "EXPENSE")!.approvalRequest;
    const { data } = await run.call("clockify_approvals_update_state", { approvalRequestId: id, state: "APPROVED", dry_run: true });
    expect(JSON.stringify(data.preview)).toContain('"person"');
});
