import { describe, expect, it } from "vitest";

import { emulatorSettings } from "../../testkit/emulator.mjs";
import { dayIn } from "../src/calendar.js";

import { session, type Json } from "./twin-session.js";

// Requests as people say them ("share November with this client"), each checked against the record that the twin holds afterwards.

describe("a shared report for one client", () => {
    const november = { dateRangeStart: "2026-11-01T00:00:00.000Z", dateRangeEnd: "2026-11-30T23:59:59.999Z", exportType: "JSON", summaryFilter: { groups: ["PROJECT"] } };

    it("shows only the projects and people that the caller names", async () => {
        const { twin, write } = await session();
        const projects = { ids: [twin.fixtures.projects.joined.id] }, users = { ids: [twin.userId] };

        await write("clockify_shared_reports_create", { name: "For the client", type: "SUMMARY", public: true, filter: { ...november, projects, users } });

        expect(twin.state.sharedReports).toMatchObject([{ isPublic: true, filter: { projects, users } }]);
    });
});

describe("time on a billable project", () => {
    const worked = { start: "2026-12-16T08:00:00Z", end: "2026-12-16T09:00:00Z" };
    async function office(world: Parameters<typeof session>[0] = {}) {
        const run = await session(world);
        const project = async (name: string, billable: boolean) => (await run.client.projects.create({ workspaceId: run.workspaceId, name, billable })).id!;
        const paid = await project("Website", true), free = await project("Internal", false);
        const flags = () => run.twin.state.entries.filter((entry) => ["Copy", "Call"].includes(String(entry.description))).map((entry) => entry.billable);
        return { ...run, project, paid, free, flags };
    }

    it.each([
        ["clockify_log_work", { project: "Website", description: "Copy", ...worked }],
        ["clockify_start_work", { project: "Website", description: "Copy" }],
        ["clockify_switch_work", { project: "Website", description: "Copy" }],
    ] as const)("is billable with %s, unless the caller says otherwise", async (tool, args) => {
        const { write, flags } = await office();
        await write(tool, args);
        await write("clockify_stop_work", {});
        await write(tool, { ...args, description: "Call", billable: false });
        expect(flags()).toEqual([true, false]);
    });

    it.each([["clockify_entries_log", worked], ["clockify_timer_start", {}]] as const)("is billable with %s and an ID", async (tool, args) => {
        const { write, flags, paid } = await office();
        await write(tool, { projectId: paid, description: "Copy", ...args });
        expect(flags()).toEqual([true]);
    });

    it("stays off when administrators alone change the flag and the timer gets its project at the stop", async () => {
        const { write, flags, warnings } = await office({ settings: { ...emulatorSettings(), onlyAdminsCanChangeBillableStatus: true } });
        await write("clockify_start_work", { description: "Copy" });
        await write("clockify_stop_work", { project: "Website" });
        expect(flags()).toEqual([false]);
        expect(warnings).toEqual(["billable_kept"]);
    });

    it("is not billable on a project that is not", async () => {
        const { write, flags, sent } = await office();
        await write("clockify_log_work", { project: "Internal", description: "Copy", ...worked });
        expect(flags()).toEqual([false]);
        expect(sent.at(-1)?.body).not.toHaveProperty("billable");
    });
});

describe("a change of one entry", () => {
    async function entry() {
        const run = await session();
        const tag = async (name: string) => (await run.client.tags.create({ workspaceId: run.workspaceId, name })).id!;
        const project = async (name: string, billable: boolean) => (await run.client.projects.create({ workspaceId: run.workspaceId, name, billable })).id!;
        const tags = [await tag("remote"), await tag("urgent"), await tag("meeting")] as const;
        const paid = await project("Website", true), free = await project("Internal", false);
        const { id } = await run.client.timeEntries.create({
            workspaceId: run.workspaceId, start: "2026-12-16T08:00:00Z", end: "2026-12-16T09:00:00Z", description: "Call", projectId: free, tagIds: tags.slice(0, 2),
        });
        const stored = () => run.twin.state.entries.find((one) => one.id === id)!;
        return { ...run, id: id!, tags, paid, stored };
    }

    it("adds a named tag and keeps the others", async () => {
        const { write, id, tags, stored } = await entry();
        await write("clockify_fix_entry", { entry_id: id, tag: "meeting" });
        expect(stored().tagIds).toEqual([...tags]);
        await write("clockify_fix_entry", { entry_id: id, tag_ids: [tags[2]] });
        expect(stored().tagIds).toEqual([tags[2]]);
    });

    it("says that moved time does not take the flag of the new project", async () => {
        const { call, write, warnings, id, paid, stored } = await entry();
        const moved = await call("clockify_fix_entry", { entry_id: id, project: "Website" });
        expect(stored()).toMatchObject({ projectId: paid, billable: false });
        expect(moved.text).toContain("Pass billable: true");
        await write("clockify_fix_entry", { entry_id: id, billable: true });
        expect(warnings).toEqual(["billable_kept"]);
    });

    it("gives a timer the flag of the project that it gets when it stops", async () => {
        const { write, warnings, twin } = await entry();
        await write("clockify_start_work", { description: "Copy" });
        await write("clockify_stop_work", { project: "Website" });
        expect(twin.state.entries.find((one) => one.description === "Copy")).toMatchObject({ billable: true });
        expect(warnings).toEqual([]);
    });
});

describe("a name that Clockify does not have", () => {
    it.each([["a part of it", "website"], ["a typing mistake", "Webiste Redesgn"], ["another order", "redesign website"]])("answers with the near names for %s", async (_, project) => {
        const { client, workspaceId, call, twin } = await session();
        for (const name of ["Mobile App", "Website Maintenance", "Website Redesign"]) await client.projects.create({ workspaceId, name });
        const answer = await call("clockify_log_work", { project, description: "Copy", start: "2026-12-16T08:00:00Z", end: "2026-12-16T09:00:00Z" });
        expect(answer.text).toContain("Website Redesign");
        expect(answer.text).not.toContain("Mobile App");
        expect(twin.state.entries.filter((entry) => entry.description === "Copy")).toEqual([]);
    });

    it("still fails without a near name", async () => {
        const { call } = await session();
        const answer = await call("clockify_log_work", { project: "Zebra", description: "Copy", start: "2026-12-16T08:00:00Z", end: "2026-12-16T09:00:00Z" });
        expect(answer).toMatchObject({ isError: true });
        expect(answer.text).toContain("not found");
        const person = await call("clockify_schedule_work", { user: "Zebra", project: "Zebra", start: "2026-12-16", end: "2026-12-17", hours_per_day: 4, dry_run: true });
        expect(person.text).toContain("clockify_users_list");
        expect(person.text).not.toContain("clockify_projects_list");
    });
});

describe("members of a project", () => {
    it("shows in the preview who loses the project", async () => {
        const { client, workspaceId, twin, call } = await session();
        const project = await client.projects.create({ workspaceId, name: "Website", isPublic: false });
        const other = twin.state.users.map(({ id }) => String(id)).find((id) => id !== twin.userId)!;
        const send = (...ids: string[]) => call("clockify_projects_memberships_update", { projectId: project.id, memberships: ids.map((userId) => ({ userId })), dry_run: true });

        const alone = (await send(other)).data.preview as Json;
        expect(alone).toMatchObject({ removed: [{ userId: twin.userId }], warning: expect.stringContaining("will lose it") as string });
        expect((alone.removed as { name?: string }[])[0]?.name).toEqual(expect.any(String));
        expect((await send(other, twin.userId)).data.preview).not.toHaveProperty("removed");
    });
});

describe("a rate from a coming day", () => {
    it.each([
        ["clockify_users_set_member_rate", (ids: Json) => ({ userId: ids.user })],
        ["clockify_projects_set_member_rate", (ids: Json) => ({ projectId: ids.project, userId: ids.user })],
        ["clockify_tasks_set_rate", (ids: Json) => ({ projectId: ids.project, taskId: ids.task })],
    ])("is refused by %s before anybody confirms it", async (tool, target) => {
        const { client, workspaceId, twin, call } = await session();
        const project = await client.projects.create({ workspaceId, name: "Website" });
        const task = await client.tasks.create({ workspaceId, projectId: project.id!, name: "Copy" });
        const args = { ...target({ user: twin.userId, project: project.id, task: task.id }), rateKind: "HOURLY", amount: 90, dry_run: true };
        const later = await call(tool, { ...args, since: "2099-01-01" });
        expect(later).toMatchObject({ isError: true });
        expect(later.text).toContain("in the future");
        expect((await call(tool, { ...args, since: "2026-01-01" })).isError).toBe(false);
    });
});

describe("planned work", () => {
    it.each([
        ["2027-01-04", "2027-01-08"], ["2027-01-04", "2027-01-08T23:59:59Z"], ["2027-01-04T00:00:00Z", "2027-01-08"], ["2027-01-04", "2027-01-04"],
    ])("takes the days %s and %s and says that the assignment is a draft", async (start, end) => {
        const { client, workspaceId, twin, confirmed, warnings, write } = await session();
        await client.projects.create({ workspaceId, name: "Website" });
        const planned = await confirmed("clockify_schedule_work", { user_id: twin.userId, project: "Website", start, end, hours_per_day: 4 });
        expect(planned.isError, planned.text).toBe(false);
        expect(warnings).toContain("assignment_draft");
        const [publish] = planned.next;
        expect(publish?.tool).toBe("clockify_scheduling_publish");
        await write(publish!.tool, publish!.args);
        expect(twin.state.assignments.at(-1)).toMatchObject({ published: true });
    });
});

describe("invoices", () => {
    it.each(["clockify_invoices_list", "clockify_invoices_info"])("says with %s that the amounts are in cents", async (tool) => {
        const { call } = await session();
        expect(JSON.parse((await call(tool, {})).text)).toMatchObject({ meta: { amountUnit: "minor" } });
    });
});

describe("a preview that a person confirms", () => {
    it("says which entry goes", async () => {
        const { client, workspaceId, call, twin } = await session();
        const project = await client.projects.create({ workspaceId, name: "Website" });
        const { id } = await client.timeEntries.create({ workspaceId, projectId: project.id!, start: "2026-12-16T08:00:00Z", end: "2026-12-16T09:00:00Z", description: "Call" });
        const { data } = await call("clockify_entries_delete", { timeEntryId: id, dry_run: true });
        expect(data.preview).toMatchObject({ about: {
            person: twin.state.users.find((user) => user.id === twin.userId)?.name, description: "Call", start: "2026-12-16T08:00:00Z", duration: "PT1H", project: "Website",
        } });
    });

    it("still gives the token, with a warning, for an entry that cannot be read", async () => {
        const { call } = await session();
        const { data, isError } = await call("clockify_entries_delete", { timeEntryId: "f".repeat(24), dry_run: true });
        expect(isError).toBe(false);
        expect(data).toMatchObject({ confirm_token: expect.any(String) as string, preview: { warning: expect.stringContaining("could not be read") as string } });
    });

    it("says whose timesheet is approved", async () => {
        const { client, workspaceId, call, write, twin } = await session();
        await client.timeEntries.create({ workspaceId, start: "2026-12-16T08:00:00Z", end: "2026-12-16T09:00:00Z", description: "Call" });
        const { id } = await client.approvals.submit({ workspaceId, body: { period: "WEEKLY", periodStart: "2026-12-14T00:00:00Z" } });
        const args = { approvalRequestId: id, state: "APPROVED" };
        const { data } = await call("clockify_approvals_update_state", { ...args, dry_run: true });
        expect(data.preview).toMatchObject({ about: { person: twin.state.users.find((user) => user.id === twin.userId)?.name, status: "PENDING", start: expect.stringContaining("2026-12-1") as string } });
        await write("clockify_approvals_update_state", args);
    });
});

describe("a time without a zone", () => {
    it.each([["2026-12-16T09:00", "2026-12-16T09:00+01:00"], ["2026-07-16T09:00:00", "2026-07-16T09:00:00+02:00"], ["2026-03-29T03:30", "2026-03-29T03:30+02:00"]])(
        "%s comes back in the zone of the account", async (start, meant) => {
            const { call, twin } = await session({ timeZone: "Europe/Berlin" });
            for (const [tool, args] of [["clockify_log_work", { duration_seconds: 3600, description: "Copy" }], ["clockify_fix_entry", { exact_description: "Copy" }]] as const) {
                const answer = await call(tool, { ...args, start });
                expect(answer).toMatchObject({ isError: true });
                expect(answer.text).toContain("Europe/Berlin");
                expect(answer.text).toContain(meant);
            }
            expect(twin.state.entries.filter((entry) => entry.description === "Copy")).toEqual([]);
        });
});

it("sets the hourly rate of a project in major units and keeps the rest", async () => {
    const { client, workspaceId, twin, write } = await session();
    const { id } = await client.projects.create({ workspaceId, name: "Intranet", billable: true, note: "Phase one" });
    await write("clockify_projects_update", { projectId: id, hourlyRate: 120 });
    expect(twin.state.projects.find((project) => project.id === id)).toMatchObject({ hourlyRate: { amount: 12000 }, name: "Intranet", billable: true, note: "Phase one" });
});

describe("an expense on a day in words", () => {
    async function meals() {
        const run = await session({ timeZone: "Europe/Berlin" });
        const { id } = await run.client.expenseCategories.create({ workspaceId: run.workspaceId, body: { name: "Lunch" } });
        return { ...run, category_id: id! };
    }

    it("is saved for that day", async () => {
        const { twin, write, category_id } = await meals();
        const today = dayIn(new Date(), "Europe/Berlin");
        await write("clockify_record_expense", { amount: 62.3, category_id, date: "yesterday" });
        const [saved] = twin.state.expenses.filter((expense) => expense.categoryId === category_id);
        expect(saved).toMatchObject({ date: new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10) + "T00:00:00Z", total: 6230 });
    });

    it("is refused before anybody confirms a day that does not exist", async () => {
        const { call, category_id } = await meals();
        const answer = await call("clockify_record_expense", { amount: 62.3, category_id, date: "the other day", dry_run: true });
        expect(answer).toMatchObject({ isError: true });
        expect(answer.text).toContain("YYYY-MM-DD");
    });
});

it("moves an assignment to a week that does not touch its present one", async () => {
    const { client, workspaceId, twin, write } = await session();
    const { id: projectId } = await client.projects.create({ workspaceId, name: "Website" });
    const [made] = await client.scheduling.createRecurring({ workspaceId, body: { userId: twin.userId, projectId: projectId!, start: "2027-01-18T00:00:00Z", end: "2027-01-22T23:59:59Z", hoursPerDay: 4, note: "Beta test" } });
    await write("clockify_scheduling_assignments_update", { assignmentId: made!.id, start: "2027-01-25T00:00:00Z", end: "2027-01-29T23:59:59Z" });
    const listed = await client.scheduling.list({ workspaceId, start: "2027-01-01T00:00:00Z", end: "2027-02-28T00:00:00Z" });
    expect(listed).toMatchObject([{ id: made!.id, period: { start: "2027-01-25T00:00:00Z" }, hoursPerDay: 4, note: "Beta test" }]);
});

describe("people know names, not IDs", () => {
    const ana = { id: "0000000000000000000000c3", name: "Ana Kovac", email: "ana@example.com", status: "ACTIVE", roles: [] };
    async function office() {
        const run = await session({ seed: { users: [ana] } }), { client, workspaceId } = run;
        const acme = (await client.clients.create({ workspaceId, body: { name: "Acme" } })).id!;
        const website = (await client.projects.create({ workspaceId, name: "Website", clientId: acme })).id!;
        const design = (await client.tasks.create({ workspaceId, projectId: website, body: { name: "Design" } })).id!;
        const travel = (await client.expenseCategories.create({ workspaceId, body: { name: "Travel" } })).id!;
        const designers = (await client.userGroups.create({ workspaceId, body: { name: "Designers" } })).id!;
        return { ...run, acme, website, design, travel, designers };
    }

    it("a person joins and leaves a group", async () => {
        const { twin, call, write, designers } = await office();
        const members = () => twin.state.groups.find(({ id }) => id === designers)?.userIds;
        await write("clockify_groups_add_member", { groupId: "designers", userId: "Ana Kovac" });
        expect(members()).toEqual([ana.id]);
        // Sent as an ID, the name matched nothing, and the answer said that the group has no members.
        expect((await call("clockify_groups_list_members", { groupId: "Designers" })).data).toMatchObject([{ id: ana.id }]);
        await write("clockify_groups_remove_member", { groupId: "Designers", userId: "ana@example.com" });
        expect(members()).toEqual([]);
        expect((await call("clockify_groups_add_member", { groupId: "Design", userId: "Ana Kovac" })).text).toContain(`"id":"${designers}","name":"Designers"`);
    });

    it("the list of users finds a part of a name, and an email", async () => {
        const { call } = await office();
        for (const name of ["kovac", "ana@example.com"]) expect((await call("clockify_users_list", { name })).data).toMatchObject([{ id: ana.id }]);
    });

    it("projects and invoices find their client", async () => {
        const { twin, call, write, acme } = await office();
        await write("clockify_projects_create", { name: "Shop", clientId: "acme" });
        await write("clockify_projects_update", { projectId: twin.fixtures.projects.joined.id, clientId: "Acme" });
        // Sent as an ID, the name matched nothing, and the answer said that Acme has no projects.
        expect((await call("clockify_projects_list", { clientId: "Acme" })).data).toHaveLength(3);
        await write("clockify_invoices_create", { clientId: "Acme", number: "INV-7", currency: "USD", issuedDate: "2026-12-01", dueDate: "2026-12-15" });
        expect(twin.state.invoices).toMatchObject([{ number: "INV-7", clientId: acme }]);
    });

    it("tasks find their project and their people", async () => {
        const { twin, call, write, website } = await office();
        await write("clockify_tasks_create", { projectId: "Website", name: "Copy", assigneeIds: ["Ana Kovac"] });
        expect(twin.state.tasks.filter(({ name }) => name === "Copy")).toMatchObject([{ projectId: website, assigneeIds: [ana.id] }]);
        expect((await call("clockify_tasks_list", { projectId: "Website" })).data).toHaveLength(2);
    });

    it("an expense finds its project, task and person", async () => {
        const { twin, write, website, design, travel } = await office();
        const work = { categoryId: "Travel", projectId: "Website", taskId: "Design", userId: "Ana Kovac", date: "2026-12-10" };
        const { id: expenseId } = await write("clockify_expenses_create", { ...work, amount: 12 });
        await write("clockify_expenses_update", { ...work, amount: 15, expenseId });
        expect(twin.state.expenses.filter(({ id }) => id === expenseId)).toMatchObject([{ categoryId: travel, projectId: website, taskId: design, userId: ana.id }]);
    });

    it("a member profile finds its person", async () => {
        const { call } = await office();
        expect(await call("clockify_member_profile_get", { userId: "Ana Kovac" })).toMatchObject({ isError: false });
    });
});
