import { beforeEach, describe, expect, it, vi } from "vitest";

import { session, type Json } from "./twin-session.js";

// What the tools answer when a name stands for two records, for an archived one, or for many people at once.

beforeEach(() => {
    vi.stubGlobal("fetch", () => { throw new Error("These tests send nothing to the network."); });
    return () => vi.unstubAllGlobals();
});

const person = (number: number, name = `Person ${number}`) =>
    ({ id: number.toString(16).padStart(24, "c0"), name, email: `person${number}@example.com`, status: "ACTIVE", roles: [] });
type Office = Awaited<ReturnType<typeof office>>;

async function office(users = [person(1, "Ana Kovac")], plan = "ENTERPRISE") {
    const run = await session({ plan, seed: { users } }), { client, workspaceId } = run;
    const newClient = async (name: string) => (await client.clients.create({ workspaceId, body: { name } })).id!;
    const newProject = async (name: string, clientId?: string) => (await client.projects.create({ workspaceId, name, ...(clientId && { clientId }) })).id!;
    const newTask = async (projectId: string, name: string) => (await client.tasks.create({ workspaceId, projectId, body: { name } })).id!;
    return { ...run, users, newClient, newProject, newTask };
}

const answer = async ({ call }: Office, tool: string, args: Json) =>
    JSON.parse((await call(tool, args)).text) as { ok: boolean; clarification?: Json; error?: { code: string; message: string }; recovery?: { hint: string } };

describe("a name that two records have", () => {
    const twins = [person(1, "Ana Kovac"), person(2, "Ana Kovac")];

    it.each([
        ["clockify_member_profile_get", { userId: "Ana Kovac" }, "userId"],
        ["clockify_tasks_create", { projectId: "Internal", name: "Copy", assigneeIds: ["Ana Kovac"] }, "assigneeIds"],
        ["clockify_tasks_create", { projectId: "Internal", name: "Copy", assigneeIds: ["Person 3", "Ana Kovac"] }, "assigneeIds"],
        ["clockify_approvals_submit_for_user_with_type", { userId: "Ana Kovac", type: "TIMESHEET", periodStart: "2026-12-07T00:00:00Z", dry_run: true }, "userId"],
        ["clockify_schedule_work", { user: "Ana Kovac", project: "Internal", start: "2026-12-16", end: "2026-12-17", hours_per_day: 4, dry_run: true }, "user"],
    ])("makes %s ask which person is meant, with their IDs", async (tool, args, field) => {
        const run = await office([...twins, person(3)]);
        await run.newProject("Internal");
        expect(await answer(run, tool, args)).toMatchObject({
            ok: true, clarification: { field, candidates: twins.map(({ id, name }) => ({ type: "user", id, name })) },
        });
        expect(run.sent.filter(({ path }) => !path.endsWith("/projects"))).toEqual([]);
    });

    it.each([
        ["clockify_tasks_list", { projectId: "Website" }, "projectId"],
        ["clockify_log_work", { project: "Website", start: "2026-12-16T08:00:00Z", end: "2026-12-16T09:00:00Z" }, "project"],
    ])("makes %s ask which project is meant", async (tool, args, field) => {
        const run = await office(), ids = [await run.newProject("Website", await run.newClient("Acme")), await run.newProject("Website", await run.newClient("Beta"))];
        const { clarification } = await answer(run, tool, args);
        expect(clarification).toMatchObject({ field });
        expect((clarification!.candidates as { id: string }[]).map(({ id }) => id).sort()).toEqual(ids.sort());
    });

    it("names the argument that holds the name, also when another one has the same text", async () => {
        const run = await office(), project = await run.newProject("Design");
        await run.newTask(project, "Design");
        await run.newTask(project, "design");
        const { clarification } = await answer(run, "clockify_expenses_create", { projectId: "Design", taskId: "Design", categoryId: "x", amount: 1, date: "2026-12-10", dry_run: true });
        expect(clarification).toMatchObject({ field: "taskId" });
    });

    it("does not name the title of the task, when the task is named after the person", async () => {
        const run = await office(twins);
        await run.newProject("Internal");
        const { clarification } = await answer(run, "clockify_tasks_create", { projectId: "Internal", name: "Ana Kovac", assigneeIds: ["Ana Kovac"] });
        expect(clarification).toMatchObject({ field: "assigneeIds" });
    });
});

describe("a name that only an archived record has", () => {
    it("is answered with the archived project and its ID, and not with a request for access", async () => {
        const run = await office(), { client, workspaceId } = run, projectId = await run.newProject("Website");
        await client.projects.update({ workspaceId, projectId, archived: true });
        const { error, recovery } = await answer(run, "clockify_tasks_list", { projectId: "Website" });
        expect(error).toMatchObject({ code: "not_found", message: expect.stringMatching(new RegExp(`archived.*${projectId}`)) as string });
        expect(recovery!.hint).not.toMatch(/private|admin/i);
    });

    it("is answered with the archived client, whose ID then finds its projects", async () => {
        const run = await office(), { client, workspaceId } = run, clientId = await run.newClient("Acme"), projectId = await run.newProject("Website", clientId);
        await client.projects.update({ workspaceId, projectId, archived: true });
        await client.clients.update({ workspaceId, clientId, body: { name: "Acme", archived: true } });
        const { error } = await answer(run, "clockify_projects_list", { clientId: "Acme", archived: true });
        expect(error?.message).toMatch(new RegExp(`archived.*${clientId}`));
        expect((await run.call("clockify_projects_list", { clientId, archived: true })).data).toMatchObject([{ id: projectId }]);
    });
});

describe("a team that gets a task", () => {
    const team = Array.from({ length: 30 }, (_, index) => person(index + 1));

    // The write guard reads the list once too, for the role of the caller.
    it.each([["name", team.map(({ name }) => name), 2], ["email", team.map(({ email }) => email), 2], ["ID", team.map(({ id }) => id), 1]])(
        "is found by %s without a request for each person", async (_, assigneeIds, reads) => {
            const run = await office(team);
            await run.newProject("Website");
            await run.write("clockify_tasks_create", { projectId: "Website", name: "Copy", assigneeIds });
            expect(run.twin.state.tasks.find(({ name }) => name === "Copy")).toMatchObject({ assigneeIds: team.map(({ id }) => id) });
            expect(run.twin.requests.filter(({ action }) => action === "users.list")).toHaveLength(reads);
        });

    it("can change by name too", async () => {
        const run = await office(team), projectId = await run.newProject("Website"), taskId = await run.newTask(projectId, "Copy");
        await run.write("clockify_tasks_update", { projectId, taskId, assigneeIds: ["Person 2", "person3@example.com"] });
        expect(run.twin.state.tasks.find(({ id }) => id === taskId)).toMatchObject({ assigneeIds: [team[1]!.id, team[2]!.id] });
    });
});

it("an invoice moves to another client by the name of the client", async () => {
    const run = await office(), gamma = await run.newClient("Gamma");
    await run.newClient("Beta");
    await run.write("clockify_invoices_create", { clientId: "Beta", number: "INV-7", currency: "USD", issuedDate: "2026-12-01", dueDate: "2026-12-15" });
    const { id: invoiceId } = run.twin.state.invoices.find(({ number }) => number === "INV-7")!;
    await run.write("clockify_invoices_update", { invoiceId, clientId: "Gamma" });
    expect(run.twin.state.invoices.find(({ id }) => id === invoiceId)).toMatchObject({ clientId: gamma });
});

it("an expense task given by name asks for projectId, which the tool has", async () => {
    const run = await office();
    const { error, recovery } = await answer(run, "clockify_expenses_update", {
        expenseId: person(9).id, amount: 5, categoryId: person(8).id, date: "2026-11-10", taskId: "Design", dry_run: true,
    });
    expect(error?.message).toContain("projectId");
    expect(`${error?.message} ${recovery?.hint}`).not.toMatch(/project_id|invoice/);
});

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
