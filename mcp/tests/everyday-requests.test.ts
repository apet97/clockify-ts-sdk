import { afterEach, describe, expect, it, vi } from "vitest";

import { emulatorSettings } from "../../testkit/emulator.mjs";
import { dayIn } from "../src/calendar.js";

import { session, type Json } from "./twin-session.js";

// Requests as people say them ("share November with this client"), each checked against the record that the twin holds afterwards.

afterEach(() => {
    vi.useRealTimers();
});

const onWednesday = () => vi.useFakeTimers({ now: new Date("2026-12-23T12:00:00Z"), toFake: ["Date"] });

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

    // Where administrators alone change the flag, a member's `billable: false` is answered 201 with `billable: true` (live-settings-billable.json row 30).
    const adminsOnly = { settings: { ...emulatorSettings(), onlyAdminsCanChangeBillableStatus: true } };
    it.each([
        ["clockify_log_work", { project: "Website", ...worked }], ["clockify_entries_log", worked],
    ] as const)("warns a member with %s that the time is billable although it was asked not to be", async (tool, args) => {
        const { twin, client, workspaceId, call } = await session({ ...adminsOnly, role: "member" });
        const project = twin.state.projects.find(({ id }) => id === twin.fixtures.projects.joined.id)!;
        Object.assign(project, { name: "Website", billable: true });
        const done = await call(tool, { ...args, ...(tool === "clockify_entries_log" && { projectId: project.id }), description: "Call", billable: false });
        expect(done.isError, done.text).toBe(false);
        expect(done.data).toMatchObject({ billable: true });
        expect(done.text).toMatch(/value_not_kept.*billable: true/);
        expect(await client.timeEntries.get({ workspaceId, timeEntryId: String(done.data.id) })).toMatchObject({ billable: true });
    });

    // The owner, an admin and a team manager may change the flag there, and a member may not (rows 35, 39, 57, 75 and 93).
    it.each(["owner", "admin", "team_manager"] as const)("takes the flag of its first project for the role %s where administrators alone change the flag", async (role) => {
        const { twin, write, warnings } = await session({ ...adminsOnly, role });
        const project = twin.state.projects.find(({ id }) => id === twin.fixtures.projects.joined.id)!;
        Object.assign(project, { billable: true });
        await write("clockify_start_work", { description: "Copy" });
        expect(await write("clockify_stop_work", { project: String(project.name) })).toMatchObject({ billable: true });
        expect(warnings).toEqual([]);
    });

    it("tells a member there to ask an administrator, and not to pass a flag that Clockify refuses", async () => {
        const { twin, call, write, warnings } = await session({ ...adminsOnly, role: "member" });
        const project = twin.state.projects.find(({ id }) => id === twin.fixtures.projects.joined.id)!;
        Object.assign(project, { billable: true });
        const { id } = await write("clockify_log_work", { ...worked, description: "Copy" });
        const moved = await call("clockify_fix_entry", { entry_id: id, project_id: project.id });
        expect(moved.data).toMatchObject({ projectId: project.id, billable: false });
        expect(warnings).toEqual(["billable_kept"]);
        expect(moved.text).toContain("owner or admin");
        expect(moved.text).not.toContain("Pass billable");
    });

    // live-settings-billable-expense.json rows 14 and 18. The answer to a member does not show the flag of the expense.
    it.each(["clockify_record_expense", "clockify_expenses_create"])("tells a member in the preview of %s when the expense takes another flag than asked", async (tool) => {
        const { twin, call, confirmed, warnings } = await session({ ...adminsOnly, role: "member" });
        const project = twin.state.projects.find(({ id }) => id === twin.fixtures.projects.joined.id)!;
        Object.assign(project, { billable: true });
        const category = twin.state.expenseCategories[0]?.id;
        const ids = tool === "clockify_record_expense" ? { category_id: category, project_id: project.id } : { categoryId: category, projectId: project.id };
        const args = { ...ids, amount: 10, date: "2026-12-21" };
        expect((await call(tool, { ...args, billable: false, dry_run: true })).data.preview).toMatchObject({ warnings: [{ code: "value_not_kept" }] });
        for (const [billable, codes] of [[false, ["value_not_kept"]], [true, []]] as const) {
            warnings.length = 0;
            expect((await confirmed(tool, { ...args, billable })).isError).toBe(false);
            expect(twin.state.expenses.at(-1)).toMatchObject({ billable: true });
            expect(warnings).toEqual(codes);
        }
    });

    // The read of the project fails, and the write after it works.
    async function unreadable() {
        const run = await office(), answer = run.twin.fetch;
        Object.assign(run.twin, { fetch: async (request: Request) => request.method === "GET" && new URL(request.url).pathname.endsWith(`/projects/${run.paid}`)
            ? Response.json({ message: "Not here", code: 501 }, { status: 404 }) : answer(request) });
        return run;
    }

    it.each([
        ["clockify_log_work", (id: string) => ({ project_id: id, ...worked })],
        ["clockify_start_work", (id: string) => ({ project_id: id })],
        ["clockify_switch_work", (id: string) => ({ project_id: id })],
        ["clockify_entries_log", (id: string) => ({ projectId: id, ...worked })],
        ["clockify_timer_start", (id: string) => ({ projectId: id })],
    ] as const)("says with %s that the flag of a project that could not be read is not known", async (tool, args) => {
        const { write, warnings, flags, paid } = await unreadable();
        await write(tool, { ...args(paid), description: "Copy" });
        expect(flags()).toEqual([false]);
        expect(warnings).toEqual(["billable_unknown"]);
    });

    it("claims nothing about a new project that could not be read", async () => {
        const { client, workspaceId, call, paid, project } = await unreadable();
        const { id } = await client.timeEntries.create({ workspaceId, ...worked, projectId: await project("Old", true), billable: true });
        const moved = await call("clockify_fix_entry", { entry_id: id, project_id: paid });
        expect(moved.data).toMatchObject({ projectId: paid, billable: true });
        expect(moved.text).toContain("billable_unknown");
        expect(moved.text).not.toContain("is not billable");
    });

    it("is not billable on a project that is not", async () => {
        const { write, flags, sent } = await office();
        await write("clockify_log_work", { project: "Internal", description: "Copy", ...worked });
        expect(flags()).toEqual([false]);
        expect(sent.at(-1)?.body).not.toHaveProperty("billable");
    });
});

describe("a timer that starts while another runs", () => {
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    async function tracking() {
        const run = await session({ now: new Date().toISOString() });
        await run.write("clockify_start_work", { description: "QA", start: at(160) });
        run.sent.length = 0;
        return run;
    }

    // Clockify ends the first timer at the time of the request (docs/api-behavior.md), so 100 minutes would be in both entries.
    it("is refused with a start in the past, and the advice counts no minute twice", async () => {
        const { twin, call, sent } = await tracking();
        const start = at(100);
        const refused = await call("clockify_start_work", { description: "Call", start });
        expect(refused.isError, refused.text).toBe(true);
        expect(refused.text).toContain("QA");
        expect(sent).toEqual([]);

        const { recovery } = JSON.parse(refused.text) as { recovery: { tool: string; args: Json } };
        expect(recovery).toMatchObject({ tool: "clockify_switch_work", args: { description: "Call", start } });
        const switched = await call(recovery.tool, recovery.args);
        expect(switched.isError, switched.text).toBe(false);
        const [qa, talk] = ["QA", "Call"].map((text) => twin.state.entries.find((entry) => entry.description === text)!.timeInterval as Json);
        expect(Date.parse(String(qa!.end))).toBeLessThanOrEqual(Date.parse(String(talk!.start)));
    });

    it("does not advise a switch to a time before the running timer", async () => {
        const { call, sent } = await tracking();
        const refused = await call("clockify_start_work", { description: "Call", start: at(200) });
        expect(refused.isError, refused.text).toBe(true);
        expect(refused.text).not.toContain("clockify_switch_work");
        expect(sent).toEqual([]);
    });

    it.each([["clockify_start_work"], ["clockify_timer_start"]])("replaces it with %s, which says so in its description", async (tool) => {
        const { twin, write, listTools } = await tracking();
        await write(tool, { description: "Call" });
        expect(twin.state.entries.find((entry) => entry.description === "QA")).toMatchObject({ timeInterval: { end: expect.any(String) as string } });
        expect((await listTools()).tools.find(({ name }) => name === tool)?.description).toContain("Ends the running timer");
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
    it("creates and publishes nothing for a deactivated person", async () => {
        const { client, workspaceId, twin, confirmed, sent } = await session();
        const { id: projectId } = await client.projects.create({ workspaceId, name: "Website" });
        const userId = String(twin.state.users[1]!.id);
        await client.workspaces.updateUserStatus({ workspaceId, userId, status: "INACTIVE" });
        sent.length = 0;
        const plan = { userId, projectId: projectId!, start: "2027-01-04T00:00:00Z", end: "2027-01-08T00:00:00Z", hoursPerDay: 4 };
        const refused = await confirmed("clockify_scheduling_assignments_create", { ...plan, published: true });
        expect(refused.isError).toBe(true);
        expect(refused.text).toContain(`Nothing was changed: no active person has the ID ${userId}`);
        expect(sent).toEqual([]);
        expect((await confirmed("clockify_scheduling_assignments_create", plan)).isError).toBe(false);
    });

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

describe("a day in words, said on Wednesday 23 December 2026", () => {
    async function wednesday() {
        onWednesday();
        const run = await session({ timeZone: "Europe/Berlin" });
        await run.client.projects.create({ workspaceId: run.workspaceId, name: "Website" });
        const client_id = (await run.client.clients.create({ workspaceId: run.workspaceId, body: { name: "Acme" } })).id!;
        return { ...run, plan: { user_id: run.twin.userId, project: "Website", hours_per_day: 4 }, invoice: { client_id, currency: "USD" } };
    }

    // A plan looks ahead, and its end counts from its start.
    it.each([
        ["tomorrow", "tomorrow", "2026-12-24", "2026-12-24"], ["monday", "friday", "2026-12-28", "2027-01-01"],
        ["2 january", "5 january", "2027-01-02", "2027-01-05"], ["2027-01-04", "wednesday", "2027-01-04", "2027-01-06"],
        ["next monday", "next friday", "2026-12-28", "2027-01-01"], ["today", "next friday", "2026-12-23", "2026-12-25"],
    ])("plans work from %s to %s", async (start, end, from, through) => {
        const { twin, write, plan } = await wednesday();
        await write("clockify_schedule_work", { ...plan, start, end });
        expect(twin.state.assignments.at(-1)).toMatchObject({ period: { start: `${from}T00:00:00Z`, end: `${through}T23:59:59Z` } });
    });

    it.each([
        [{ issued_date: "yesterday" }, "2026-12-22", "2027-01-05"], [{ issued_date: "monday", due_date: "friday" }, "2026-12-21", "2026-12-25"],
        [{ due_date: "15 january" }, "2026-12-23", "2027-01-15"], [{ issued_date: "next monday", due_date: "next friday" }, "2026-12-28", "2027-01-01"],
    ])("dates an invoice with %o", async (dates, issued, due) => {
        const { twin, write, invoice } = await wednesday();
        await write("clockify_invoice_client_work", { ...invoice, ...dates });
        expect(twin.state.invoices.at(-1)).toMatchObject({ issuedDate: `${issued}T00:00:00Z`, dueDate: `${due}T00:00:00Z` });
    });

    it("asks for time off from that day", async () => {
        const { twin, call } = await wednesday();
        const args = { policy_id: twin.state.policies[0]?.id, start: "monday", days: 1 };
        expect((await call("clockify_request_time_off", { ...args, dry_run: true })).data.preview).toMatchObject({
            body: { timeOffPeriod: { period: { start: "2026-12-28", days: 1 } } }, warnings: [{ code: "day_from_words" }],
        });
    });

    it.each([
        ["clockify_schedule_work", { start: "2027-02-30", end: "2027-03-02" }], ["clockify_schedule_work", { start: "2027-03-01", end: "2027-03-02T25:00:00Z" }],
        ["clockify_schedule_work", { start: "some day", end: "2027-03-02" }], ["clockify_schedule_work", { start: "  ", end: "2027-03-02" }],
        ["clockify_invoice_client_work", { issued_date: "some day" }], ["clockify_invoice_client_work", { due_date: "2027-02-30" }],
        ["clockify_request_time_off", { start: "some day", days: 1 }], ["clockify_request_time_off", { start: "tomorrow", end: "tomorrow" }],
    ])("gives no preview of %s with %o", async (tool, dates) => {
        const { twin, call, plan, invoice } = await wednesday();
        const rest = { clockify_schedule_work: plan, clockify_invoice_client_work: invoice, clockify_request_time_off: { policy_id: twin.state.policies[0]?.id } }[tool];
        const answer = await call(tool, { ...rest, ...dates, dry_run: true });
        expect(answer).toMatchObject({ isError: true });
        expect(answer.text).toContain('"invalid_request"');
    });

    // These tools ask for a date or an instant, and take no words.
    it.each(["tomorrow", "2027-02-30T00:00:00Z"])("gives no preview of the tools for exact records with the date %s", async (day) => {
        const { client, workspaceId, twin, call, plan, invoice } = await wednesday();
        const projectId = (await client.projects.create({ workspaceId, name: "Shop" })).id, period = { start: day, end: "2027-03-02T00:00:00Z" };
        const invoiceId = (await client.invoices.create({ workspaceId, clientId: invoice.client_id, number: "1", currency: "USD", issuedDate: "2026-12-01T00:00:00Z", dueDate: "2026-12-20T00:00:00Z" })).id;
        for (const [tool, args] of [
            ["clockify_scheduling_assignments_create", { userId: plan.user_id, projectId, hoursPerDay: 4, ...period }], ["clockify_scheduling_publish", period],
            ["clockify_invoices_payments_create", { invoiceId, amount: 100, paymentDate: day }],
        ] as const) expect(await call(tool, { ...args, dry_run: true }), tool).toMatchObject({ isError: true, text: expect.stringContaining("invalid_request") as string });
        expect(twin.state.assignments).toEqual([]);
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
    const { client, workspaceId, twin, call } = await session();
    const { id } = await client.projects.create({ workspaceId, name: "Intranet", billable: true, note: "Phase one" });
    const answer = await call("clockify_projects_update", { projectId: id, hourlyRate: 120 });
    // The rate also counts for entries that exist (live-rates-on-entries.json rows 44 to 49), so the answer has to say which.
    expect(JSON.parse(answer.text)).toMatchObject({ warnings: [{ code: "entries_repriced", message: expect.stringMatching(/today \(UTC\).*invoiced/) }] });
    expect(JSON.parse((await call("clockify_projects_update", { projectId: id, note: "Phase one" })).text).warnings).toBeUndefined();
    expect(twin.state.projects.find((project) => project.id === id)).toMatchObject({ hourlyRate: { amount: 12000 }, name: "Intranet", billable: true, note: "Phase one" });
});

it("names the unit of the quantity in every answer that has invoice lines", async () => {
    const { client, workspaceId, twin, call, confirmed } = await session();
    const project = twin.state.projects.find(({ clientId }) => clientId)!;
    await client.timeEntries.create({ workspaceId, body: {
        start: "2026-06-02T09:00:00Z", end: "2026-06-02T10:30:00Z", projectId: String(project.id), billable: true, description: "Work",
    } });
    const { id } = await client.invoices.create({ workspaceId, body: {
        clientId: String(project.clientId), currency: "USD", number: "U-1", issuedDate: "2026-06-01T00:00:00Z", dueDate: "2026-06-30T00:00:00Z",
    } });
    const meta = async (tool: string, args: Json) => {
        const answer = await confirmed(tool, { invoiceId: id, ...args });
        expect(answer.isError, answer.text).toBe(false);
        return (JSON.parse(answer.text) as { meta: Json }).meta;
    };
    const units = { amountUnit: "minor", quantityUnit: "hundredths (150 = 1.5)" };
    expect(await meta("clockify_invoices_import_time", { from: "2026-06-01", to: "2026-06-30" })).toMatchObject(units);
    // The unit has to hold for the number beside it: 1.5 hours are 150 hundredths. The person confirms the preview by the same number.
    const line = { description: "Work", itemType: "Service", quantity: 1.5, unitPrice: 5000 };
    const { data } = JSON.parse((await call("clockify_invoices_items_add", { invoiceId: id, ...line, dry_run: true })).text) as { data: Json };
    expect(data.preview).toMatchObject({ ...units, body: { quantity: 150, unitPrice: 5000 } });
    expect(await meta("clockify_invoices_items_add", line)).toMatchObject({ ...units, item: { quantity: 150, unitPrice: 5000 } });
    expect(await meta("clockify_invoices_payments_create", { amount: 1000, paymentDate: "2026-06-05" })).toMatchObject(units);
});

it("asks for a preview when the confirmation token is empty", async () => {
    const { twin, call, sent } = await session();
    const answer = await call("clockify_projects_delete", { projectId: twin.fixtures.projects.joined.id, confirm_token: "" });
    expect(answer).toMatchObject({ isError: true });
    expect(answer.text).toContain("dry_run:true");
    expect(sent).toEqual([]);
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

    // An expense is recorded after it was paid. The words "next" and "tomorrow" alone name a day to come.
    it.each([
        ["monday", "2026-12-21"], ["this monday", "2026-12-21"], ["friday", "2026-12-18"], ["wednesday", "2026-12-23"], ["21 december", "2026-12-21"],
        ["28 december", "2025-12-28"], ["last wednesday", "2026-12-16"], ["next friday", "2026-12-25"], ["tomorrow", "2026-12-24"],
    ])("takes %s, said on Wednesday 23 December 2026, as %s", async (date, day) => {
        onWednesday();
        const { twin, write, category_id } = await meals();
        await write("clockify_record_expense", { amount: 10, category_id, date });
        expect(twin.state.expenses.at(-1)).toMatchObject({ date: `${day}T00:00:00Z` });
    });

    it("says in the preview how it read a weekday", async () => {
        onWednesday();
        const { call, category_id } = await meals();
        const { data } = await call("clockify_record_expense", { amount: 10, category_id, date: "Monday", dry_run: true });
        expect(data.preview).toMatchObject({ warnings: [{ code: "day_from_words", message: expect.stringContaining("2026-12-21") as string }] });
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
