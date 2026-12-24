import { afterEach, describe, expect, it, vi } from "vitest";

import { session, type Json } from "./twin-session.js";

// A tool that answers ok has changed what it says it changed: each case writes with a tool and reads the record from the twin, which
// answers as the recordings of Clockify do.

describe("a project estimate", () => {
    async function newProject() {
        const world = await session();
        const target = { workspaceId: world.workspaceId, projectId: String((await world.client.projects.create({ workspaceId: world.workspaceId, name: "New project" })).id) };
        world.sent.length = 0;
        const estimates = async () => {
            const { timeEstimate, budgetEstimate } = await world.client.projects.get(target);
            return { timeEstimate, budgetEstimate };
        };
        return { ...world, projectId: target.projectId, estimates };
    }

    it.each([
        ["time", { timeEstimate: "PT40H" }, { timeEstimate: { estimate: "PT40H", type: "MANUAL", active: true } }],
        ["money", { budgetEstimate: 100000 }, { budgetEstimate: { estimate: 100000, type: "MANUAL", active: true } }],
    ])("that the tool sets on a new project is in force: %s", async (_kind, args, stored) => {
        const { projectId, write, estimates } = await newProject();
        await write("clockify_projects_estimates_update", { projectId, ...args });
        expect(await estimates()).toMatchObject(stored);
    });

    it("that the exact tool sets on a new project is in force", async () => {
        const { projectId, write, estimates } = await newProject();
        await write("clockify_api_projects_update_estimate", { path: { projectId }, body: { timeEstimate: { estimate: "PT40H", active: true } } });
        expect(await estimates()).toMatchObject({ timeEstimate: { estimate: "PT40H", type: "MANUAL", active: true } });
    });

    it.each([
        ["the tool, with active: false", "clockify_projects_estimates_update", (projectId: string) => ({ projectId, timeEstimate: "PT40H", active: false }), /drops a new amount with active: false.*PT0S/],
        ["the exact tool, without active", "clockify_api_projects_update_estimate", (projectId: string) => ({ path: { projectId }, body: { timeEstimate: { estimate: "PT40H" } } }), /active: true/],
        ["the tool, with two amounts", "clockify_projects_estimates_update", (projectId: string) => ({ projectId, timeEstimate: "PT40H", budgetEstimate: 5000 }), /budgetEstimate or timeEstimate/],
    ])("that Clockify would drop is refused before anything is sent: %s", async (_case, name, args, message) => {
        const { projectId, call, sent } = await newProject();
        const refused = await call(name, { ...args(projectId), dry_run: true });
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(message);
        expect(sent).toEqual([]);
    });

    it("turns the other one off, which keeps its amount, and is turned off by its own amount with active: false", async () => {
        const { projectId, write, estimates } = await newProject();
        await write("clockify_projects_estimates_update", { projectId, timeEstimate: "PT40H" });
        await write("clockify_projects_estimates_update", { projectId, budgetEstimate: 100000 });
        expect(await estimates()).toMatchObject({ timeEstimate: { estimate: "PT40H", active: false }, budgetEstimate: { estimate: 100000, active: true } });
        await write("clockify_projects_estimates_update", { projectId, budgetEstimate: 100000, active: false });
        expect(await estimates()).toMatchObject({ timeEstimate: { estimate: "PT40H", active: false }, budgetEstimate: { estimate: 100000, active: false } });
    });
});

describe("a time-off request", () => {
    const policy = "Mock Vacation";
    // No recording shows a request with halfDayPeriod "NOT_DEFINED". Clockify writes that value itself into a request without a half day.
    it.each([
        ["clockify_request_time_off", { policy, start: "2027-02-01", days: 1 }],
        ["clockify_time_off_requests_submit", { policyId: policy, start: "2027-02-01", days: 1 }],
        ["clockify_time_off_requests_create_for_user", { policyId: policy, userId: "me", start: "2027-02-01", days: 1, note: "Family" }],
    ])("for whole days is filed without a half: %s", async (name, args) => {
        const { write, sent } = await session();
        const filed = await write(name, args);
        expect(filed.timeOffPeriod).toMatchObject({ halfDay: false, period: { start: "2027-02-01T00:00:00Z", end: "2027-02-01T23:59:59Z" } });
        expect(sent).toHaveLength(1);
        expect(sent[0]!.body).toMatchObject({ timeOffPeriod: { isHalfDay: false } });
        expect(sent[0]!.body).not.toHaveProperty("timeOffPeriod.halfDayPeriod");
    });

    // live-time-off.json (submit.days-missing, submit.days-in-hours) and live-time-off-days-with-time.json: Clockify refuses each of these.
    it.each([
        ["DAYS", { start: "2027-02-01T00:00:00Z", end: "2027-02-02T00:00:00Z" }, "start as a day"], ["DAYS", { start: "2027-02-01T09:00:00Z", days: 1 }, "start as a day"],
        ["HOURS", { start: "2027-02-01", days: 1 }, "start and end as times"],
    ])("in the wrong unit for a policy in %s gets no preview: %j", async (timeUnit, period, advice) => {
        const { twin, call, write } = await session();
        await write("clockify_time_off_policies_create", { name: "Leave", timeUnit, userIds: [twin.userId] });
        for (const [name, args] of [
            ["clockify_request_time_off", { policy: "Leave" }], ["clockify_time_off_requests_submit", { policyId: "Leave" }],
            ["clockify_time_off_requests_create_for_user", { policyId: "Leave", userId: "me", note: "Family" }],
        ] as const) {
            const { isError, text } = await call(name, { ...args, ...period, dry_run: true });
            expect(isError, text).toBe(true);
            expect(text).toContain('"invalid_request"');
            expect(text).toContain(advice);
        }
    });

    it.each([
        ["clockify_request_time_off", { policy, start: "2027-02-01", days: 1, half_day: true, half_day_period: "SECOND_HALF" }],
        ["clockify_time_off_requests_submit", { policyId: policy, start: "2027-02-01", days: 1, isHalfDay: true, halfDayPeriod: "SECOND_HALF" }],
    ])("for half a day names the half: %s", async (name, args) => {
        const { call } = await session();
        const preview = await call(name, { ...args, dry_run: true });
        expect(preview.text).toContain('"isHalfDay":true,"halfDayPeriod":"SECOND_HALF"');
    });
});

describe("a time import into an invoice", () => {
    // Clockify reads the digits of from and to as local time of the caller: the same range gives an owner in UTC+2 and an admin in UTC
    // different entries (money-import-ranges.json rows 15 to 78). It refuses a plain date (live-more-time-forms.json row 271) and GROUPED
    // without a primary group (money-imports.json row 62).
    it.each([
        ["days", { from: "2026-12-14", to: "2026-12-15" }],
        ["timestamps", { from: "2026-12-14T00:00:00Z", to: "2026-12-15T23:59:59Z" }],
    ])("needs only the required fields and takes the caller's days to their end: %s", async (_form, range) => {
        const { client, workspaceId, write } = await session({ timeZone: "America/Los_Angeles" });
        const customer = await client.clients.create({ workspaceId, body: { name: "Billed client" } });
        const project = await client.projects.create({ workspaceId, name: "Billed work", clientId: customer.id!, billable: true });
        const entry = (start: string, end: string) => client.timeEntries.create({ workspaceId, body: { start, end, projectId: project.id!, billable: true } });
        await entry("2026-12-14T07:15:00Z", "2026-12-14T07:45:00Z"); // 13 December, 23:15
        await entry("2026-12-14T08:15:00Z", "2026-12-14T09:15:00Z"); // 14 December, 00:15
        await entry("2026-12-16T05:15:00Z", "2026-12-16T07:15:00Z"); // 15 December, 21:15
        await entry("2026-12-16T08:15:00Z", "2026-12-16T12:15:00Z"); // 16 December, 00:15
        const invoice = await client.invoices.create({
            workspaceId, clientId: customer.id!, number: "2026-1", currency: "USD", issuedDate: "2026-12-16T00:00:00Z", dueDate: "2026-12-30T00:00:00Z",
        });

        await write("clockify_invoices_import_time", { invoiceId: invoice.id, ...range });

        const { items } = await client.invoices.get({ workspaceId, invoiceId: invoice.id! });
        expect(items).toHaveLength(1);
        expect(items![0]).toMatchObject({ description: expect.stringContaining("Billed work"), quantity: 300 });
    });

    async function archivedProject() {
        const world = await session();
        const { client, workspaceId } = world;
        const customer = await client.clients.create({ workspaceId, body: { name: "Billed client" } });
        const project = await client.projects.create({ workspaceId, name: "Finished work", clientId: customer.id!, billable: true });
        await client.timeEntries.create({ workspaceId, body: { start: "2026-12-14T09:00:00Z", end: "2026-12-14T10:00:00Z", projectId: project.id!, billable: true } });
        await client.projects.update({ workspaceId, projectId: project.id!, body: { archived: true } });
        const invoice = await client.invoices.create({
            workspaceId, clientId: customer.id!, number: "2026-3", currency: "USD", issuedDate: "2026-12-16T00:00:00Z", dueDate: "2026-12-30T00:00:00Z",
        });
        const lines = async () => (await client.invoices.get({ workspaceId, invoiceId: invoice.id! })).items ?? [];
        const importTime = (args: Json) => world.write("clockify_invoices_import_time", { invoiceId: invoice.id, from: "2026-12-14", to: "2026-12-14", ...args });
        return { ...world, projectId: project.id!, lines, importTime };
    }

    // With status ACTIVE, Clockify leaves the time of an archived project out and answers 200 (money-import-ranges.json rows 90 and 115).
    it.each(["named", "not named"])("takes the time of an archived project that is %s", async (form) => {
        const { projectId, lines, importTime, warnings } = await archivedProject();
        await importTime(form === "named" ? { projectFilter: { ids: [projectId] } } : {});
        expect(await lines()).toMatchObject([{ quantity: 100 }]);
        expect(warnings).toEqual([]);
    });

    // money-imports.json row 32 (without fields: empty descriptions) and row 17 (DESCRIPTION: the text of each entry)
    it("names the work on each line of a DETAILED import, unless the caller chooses other fields", async () => {
        const { client, workspaceId, projectId, sent, importTime, lines } = await archivedProject();
        await client.projects.update({ workspaceId, projectId, body: { archived: false } });
        await client.timeEntries.create({ workspaceId, body: { start: "2026-12-14T11:00:00Z", end: "2026-12-14T12:00:00Z", projectId, billable: true, description: "Design review" } });
        await importTime({ timeEntryGroupType: "DETAILED" });
        expect((await lines()).map(({ description }) => description?.trim())).toContain("Design review");
        await importTime({ timeEntryGroupType: "DETAILED", timeEntryFieldsForDetailedGroup: ["DATE"] }).catch(() => undefined);
        expect(sent.at(-1)?.body).toMatchObject({ timeEntryFieldsForDetailedGroup: ["DATE"] });
    });

    it("warns when it added no line, also on an invoice that has lines", async () => {
        const { lines, importTime, warnings } = await archivedProject();
        await importTime({ from: "2026-12-01", to: "2026-12-02" });
        expect(await lines()).toEqual([]);
        expect(warnings).toEqual(["no_line_added"]);

        await importTime({});
        expect(warnings).toEqual(["no_line_added"]);
        await importTime({ from: "2026-12-01", to: "2026-12-02" });
        expect(await lines()).toHaveLength(1);
        expect(warnings).toEqual(["no_line_added", "no_line_added"]);
    });
});

describe("an invoice payment", () => {
    async function unpaid() {
        const world = await session();
        const { client, workspaceId } = world;
        const customer = await client.clients.create({ workspaceId, body: { name: "Paying client" } });
        const invoice = await client.invoices.create({
            workspaceId, clientId: customer.id!, number: "2026-2", currency: "USD", issuedDate: "2026-12-01T00:00:00Z", dueDate: "2026-12-30T00:00:00Z",
        });
        const invoiceId = invoice.id!;
        await client.invoiceItems.create({ workspaceId, invoiceId, body: { description: "Work", itemType: "Service", quantity: 100, unitPrice: 1000, applyTaxes: "NONE" } });
        return { ...world, invoiceId, payments: () => client.invoicePayments.list({ workspaceId, invoiceId }) };
    }

    // Clockify refuses a payment without a date and one with a plain date (money-payments.json rows 23 and 24).
    it("without a date is recorded as of now", async () => {
        const { invoiceId, write, payments } = await unpaid();
        const before = Date.now();
        const { paymentId } = await write("clockify_invoices_payments_create", { invoiceId, amount: 600 });
        const [payment] = await payments();
        expect(payment).toMatchObject({ id: paymentId, amount: 600 });
        expect(Math.abs(Date.parse(payment!.date!) - before)).toBeLessThan(60_000);
    });

    it("with a plain date is recorded on that day", async () => {
        const { invoiceId, write, payments } = await unpaid();
        await write("clockify_invoices_payments_create", { invoiceId, amount: 600, paymentDate: "2026-12-03" });
        expect(await payments()).toMatchObject([{ amount: 600, date: "2026-12-03T00:00:00Z" }]);
    });
});

describe("a flag that Clockify does not keep", () => {
    // Without the workspace setting taskBillableEnabled, a task's billable follows its project (omit-defaults.json rows 12 and 17).
    it("is named by the task update", async () => {
        const { twin, client, workspaceId, call, warnings } = await session();
        const projectId = (await client.projects.create({ workspaceId, name: "Internal", billable: false })).id!;
        const group = await client.userGroups.create({ workspaceId, name: "Designers" });
        const taskId = (await client.tasks.create({ workspaceId, projectId, body: { name: "Design", assigneeIds: [twin.userId], userGroupIds: [group.id!] } })).id!;

        const { isError, text } = await call("clockify_tasks_update", { projectId, taskId, name: "Design 2", billable: true });

        expect(isError, text).toBe(false);
        expect(await client.tasks.get({ workspaceId, projectId, taskId })).toMatchObject({ name: "Design 2", billable: false });
        expect(warnings).toEqual(["value_not_kept"]);
        expect(text).toContain("billable: false");
        await call("clockify_tasks_update", { projectId, taskId, name: "Design 3" });
        expect(warnings).toHaveLength(1);
    });

    // A create ignores required (directory-custom-fields.json row 11), an update keeps it only for a VISIBLE field
    // (directory-custom-field-required.json rows 10 and 11).
    it("is named by the custom field tools, with the step that sets it", async () => {
        const { client, workspaceId, call, warnings } = await session();
        const required = async (id: unknown) => (await client.customFields.listForWorkspace({ workspaceId })).find((field) => field.id === id)?.required;

        const created = await call("clockify_custom_fields_create", { name: "Cost center", type: "TXT", required: true });
        expect(created.isError, created.text).toBe(false);
        expect(await required(created.data.id)).toBe(false);
        expect(warnings).toEqual(["value_not_kept"]);

        const hidden = await call("clockify_custom_fields_update", { customFieldId: created.data.id, required: true });
        expect(await required(created.data.id)).toBe(false);
        expect(warnings, hidden.text).toEqual(["value_not_kept", "value_not_kept"]);

        for (const { next } of [created, hidden]) {
            expect(next).toEqual([{ tool: "clockify_custom_fields_update", args: { customFieldId: created.data.id, required: true, status: "VISIBLE" }, reason: expect.any(String) }]);
        }
        const step = await call(created.next[0]!.tool, created.next[0]!.args);
        expect(step.isError, step.text).toBe(false);
        expect(await required(created.data.id)).toBe(true);
        expect(warnings).toHaveLength(2);
    });
});

describe("a custom field of users", () => {
    // Clockify's list without entity-type leaves it out (directory-custom-field-use.json rows 7 and 19).
    it("is found and changed by clockify_custom_fields_update", async () => {
        const { client, workspaceId, call } = await session();
        const { id } = await client.customFields.createForWorkspace({ workspaceId, body: { name: "Shoe size", type: "TXT", entityType: "USER", status: "VISIBLE" } });

        const updated = await call("clockify_custom_fields_update", { customFieldId: id, name: "Size" });

        expect(updated.isError, updated.text).toBe(false);
        expect(await client.customFields.listForWorkspace({ workspaceId, "entity-type": ["USER"] })).toMatchObject([{ id, name: "Size", entityType: "USER" }]);
    });
});

describe("time off for another person", () => {
    // Clockify answers 400 "Note is mandatory" to an empty, a blank and a missing note (live-empty-texts.json rows 252 to 258).
    it.each([["missing", {}], ["empty", { note: "" }], ["blank", { note: "  " }]])("is not sent with a note that is %s", async (_form, note) => {
        const { twin, call, sent } = await session();
        const { isError, text } = await call("clockify_time_off_requests_create_for_user", { policyId: "Mock Vacation", userId: twin.userId, start: "2027-02-01", days: 1, dry_run: true, ...note });
        expect(isError, text).toBe(true);
        expect(text).toContain("note");
        expect(sent).toEqual([]);
    });
});

describe("the start of a rate", () => {
    // Clockify takes only a timestamp with a zone (live-more-time-forms.json rows 278 and 285) and compares it with the start of each entry
    // (live-rates-on-entries.json rows 87 and 114). A plain date is therefore the first instant of that day for the caller.
    it.each([
        ["America/Los_Angeles", "2026-12-01", "2026-12-01T08:00:00Z"],
        ["Asia/Tokyo", "2026-12-01", "2026-11-30T15:00:00Z"],
        ["Asia/Tokyo", "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z"],
    ])("in %s, since %s is sent as %s", async (timeZone, since, instant) => {
        const { twin, client, workspaceId, call, write, sent } = await session({ timeZone });
        const projectId = (await client.projects.create({ workspaceId, name: "Rated work", billable: true })).id!;
        const taskId = (await client.tasks.create({ workspaceId, projectId, body: { name: "Design" } })).id!;
        const { userId } = twin, rate = { rateKind: "HOURLY", amount: 80, since };
        const bodies = async (name: string, args: Json) => {
            sent.length = 0;
            await write(name, args);
            return sent.map(({ body }) => body);
        };

        expect(await bodies("clockify_users_set_member_rate", { userId, ...rate })).toEqual([{ amount: 8000, since: instant }]);
        expect(await bodies("clockify_projects_set_member_rate", { projectId, userId, ...rate })).toEqual([{ amount: 8000, since: instant }]);
        expect(await bodies("clockify_tasks_set_rate", { projectId, taskId, ...rate })).toEqual([{ amount: 8000, since: instant }]);
        const members = await call("clockify_projects_memberships_update", { projectId, memberships: [{ userId, hourlyRate: { amount: 9000, since } }], dry_run: true });
        expect(members.text).toContain(`"hourlyRate":{"amount":9000,"since":"${instant}"}`);
    });
});

describe("a time without a zone", () => {
    // Clockify refuses it with 400 (docs/api-behavior.md, "Entry, expense and invoice dates"), and only the caller knows which zone it means.
    const start = "2026-12-15T09:00:00", end = "2026-12-15T10:00:00";
    it.each([
        ["clockify_log_work", { start, end: `${end}Z` }],
        ["clockify_log_work", { start: `${start}Z`, end }],
        ["clockify_entries_log", { start, end: `${end}Z` }],
        ["clockify_entries_log", { start: `${start}Z`, end }],
        ["clockify_fix_entry", { start }],
        ["clockify_fix_entry", { end }],
        ["clockify_entries_update", { start }],
        ["clockify_entries_update", { end }],
    ])("is refused before anything is sent: %s %j", async (name, args) => {
        const { client, workspaceId, call, sent } = await session();
        const entry = await client.timeEntries.create({ workspaceId, body: { start: `${start}Z`, end: `${end}Z` } });
        sent.length = 0;
        const more = { clockify_fix_entry: { entry_id: entry.id }, clockify_entries_update: { timeEntryId: entry.id, start: `${start}Z`, dry_run: true } }[name] ?? { description: "Work" };

        const { isError, text } = await call(name, { ...more, ...args });

        expect(isError, text).toBe(true);
        expect(text).toContain("with Z or an offset");
        expect(text).not.toContain("may already have been applied");
        expect(sent).toEqual([]);
    });

    it.each([
        ["clockify_start_work", { start }],
        ["clockify_switch_work", { start }],
        ["clockify_stop_work", { end }],
        ["clockify_stop_work", { end, description: "Set before the stop" }],
    ])("is refused before anything is sent while a timer runs: %s %j", async (name, args) => {
        const { client, workspaceId, call, sent } = await session();
        const timer = await client.timeEntries.create({ workspaceId, body: { start: `${start}Z`, description: "Running" } });
        sent.length = 0;

        const { isError, text } = await call(name, args);

        expect(isError, text).toBe(true);
        expect(text).toContain("with Z or an offset");
        expect(text).not.toContain("may already have been applied");
        expect(sent).toEqual([]);
        expect(await client.timeEntries.get({ workspaceId, timeEntryId: timer.id! })).toMatchObject({ description: "Running", timeInterval: { end: null } });
    });
});

describe("demo data without a date", () => {
    afterEach(() => vi.useRealTimers());

    // The demo entry is 09:00 to 09:15 UTC, so until 09:15 UTC today's would lie in the future.
    it.each([
        ["2026-12-16T00:00:00Z", "2026-12-15"],
        ["2026-12-16T09:14:59Z", "2026-12-15"],
        ["2026-12-16T09:15:00Z", "2026-12-16"],
        ["2026-12-16T23:59:59Z", "2026-12-16"],
    ])("has its entry on the last day on which it has ended: at %s on %s", async (now, day) => {
        vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
        const { client, workspaceId, call } = await session();
        const entries = async () => (await client.timeEntries.listForUser({ workspaceId, userId: (await client.users.getCurrentUser()).id! }))
            .filter(({ description }) => description === "DEMO-day-entry");

        const seeded = await call("clockify_demo_seed", { prefix: "DEMO-day" });
        expect(seeded.isError, seeded.text).toBe(false);
        expect((await entries()).map(({ timeInterval }) => timeInterval?.end)).toEqual([`${day}T09:15:00Z`]);

        // The cleanup without dates finds it.
        const preview = await call("clockify_demo_cleanup", { prefix: "DEMO-day", dry_run: true });
        expect((await call("clockify_demo_cleanup", { prefix: "DEMO-day", confirm_token: preview.data.confirm_token })).isError).toBe(false);
        expect(await entries()).toEqual([]);
    });
});

describe("a publication of scheduled assignments", () => {
    const period = { start: "2027-02-01T00:00:00Z", end: "2027-02-02T00:00:00Z" };
    const unknown = "f".repeat(24);
    /** A form of a filter whose reach is recorded, for people and for groups. */
    const only = (...ids: string[]) => ({ ids, contains: "CONTAINS", status: "ALL" });

    /** The twin has two people, one group with both, one without members, and a draft of each person. */
    async function drafts() {
        const world = await session(), { twin, client, workspaceId } = world;
        const [first, second] = twin.state.users.map(({ id }) => String(id)) as [string, string];
        const projectId = String(twin.state.projects[0]!.id), group = String(twin.state.groups[0]!.id);
        const empty = String((await client.userGroups.create({ workspaceId, name: "Nobody" })).id);
        for (const userId of [first, second]) await client.scheduling.createRecurring({ workspaceId, userId, projectId, hoursPerDay: 1, ...period });
        world.sent.length = 0;
        const published = () => (twin.state.assignments as { userId: string; published: boolean }[]).filter((row) => row.published).map(({ userId }) => userId).sort();
        const publish = (more: Json) => world.call("clockify_scheduling_publish", { ...period, ...more });
        return { ...world, first, second, group, empty, published, publish };
    }

    // Clockify publishes everybody's drafts when its filters find nobody (live-plan-lists.json rows 69 to 82, live-plan-forms.json rows 104 to 109).
    it.each<[string, (ids: { first: string; group: string; empty: string }) => Json, string]>([
        ["an unknown person", () => ({ extra: { userFilter: only(unknown) } }), unknown],
        ["an unknown person beside a known one", ({ first }) => ({ extra: { userFilter: only(first, unknown) } }), unknown],
        ["an unknown person with a search", () => ({ search: "Mock", extra: { userFilter: only(unknown) } }), unknown],
        ["no person", () => ({ extra: { userFilter: only() } }), "userFilter names nobody"],
        ["no person beside a group", ({ group }) => ({ extra: { userFilter: {}, userGroupFilter: only(group) } }), "userFilter names nobody"],
        ["an unknown group", () => ({ extra: { userGroupFilter: only(unknown) } }), unknown],
        ["an unknown group beside a known person", ({ first }) => ({ extra: { userFilter: only(first), userGroupFilter: only(unknown) } }), unknown],
        ["an unknown group beside a known one", ({ group }) => ({ extra: { userGroupFilter: only(group, unknown) } }), unknown],
        ["a group without members", ({ empty }) => ({ extra: { userGroupFilter: only(empty) } }), "has no active member"],
    ])("sends nothing for %s", async (_case, args, reason) => {
        const world = await drafts();
        const preview = await world.publish({ ...args(world), dry_run: true });
        // Without the check there is a token, and the publication reaches everybody.
        if (!preview.isError) await world.publish({ ...args(world), confirm_token: preview.data.confirm_token });

        expect([world.published(), world.sent]).toEqual([[], []]);
        expect(preview.isError).toBe(true);
        expect(preview.text).toContain(reason);
        expect(preview.text).toContain("Clockify would publish the drafts of everybody");
    });

    it("reaches the named person, the members of the named group, or everybody, as the preview says", async () => {
        const person = await drafts();
        const one = await person.publish({ extra: { userFilter: only(person.second) }, dry_run: true });
        expect(one.data.preview).toMatchObject({ reach: { people: [person.second], drafts: expect.stringContaining("Those of the 1 named") } });
        await person.write("clockify_scheduling_publish", { ...period, extra: { userFilter: only(person.second) } });
        expect(person.published()).toEqual([person.second]);

        // The recorded form of live-assignment-filters.json row 120, which clockify_schedule_work suggests.
        const short = await drafts(), noStatus = { extra: { userFilter: { contains: "CONTAINS", ids: [short.second] } } };
        expect((await short.publish({ ...noStatus, dry_run: true })).data.preview).toMatchObject({ reach: { drafts: "Those of the 1 named people and group members in this period." } });
        await short.write("clockify_scheduling_publish", { ...period, ...noStatus });
        expect(short.published()).toEqual([short.second]);

        const members = await drafts();
        await members.write("clockify_scheduling_publish", { ...period, extra: { userGroupFilter: only(members.group) } });
        expect(members.published()).toEqual([members.first, members.second].sort());

        const all = await drafts();
        const preview = await all.publish({ notifyUsers: true, dry_run: true });
        expect(preview.data.preview).toMatchObject({ reach: { drafts: "The drafts of EVERYBODY in this period are published. notifyUsers tells them." } });
        await all.write("clockify_scheduling_publish", period);
        expect(all.published()).toEqual([all.first, all.second].sort());
    });

    it.each([
        ["search", { search: "Mock" }, {}],
        ["a filter without contains", {}, { contains: undefined }],
        ["contains", {}, { contains: "DOES_NOT_CONTAIN" }],
        ["status", {}, { status: "INACTIVE" }],
        ["statuses", {}, { statuses: ["PENDING"] }],
    ])("does not promise whom %s leaves over", async (_name, args, filter) => {
        const { publish, first } = await drafts();
        const { data } = await publish({ ...args, extra: { userFilter: { ...only(first), ...filter } }, dry_run: true });
        expect(data.preview).toMatchObject({ reach: { drafts: expect.stringMatching(/^Not known.*EVERYBODY/) } });
    });

    it("does not promise whom a group filter without a status reaches", async () => {
        const { publish, group } = await drafts();
        const { data } = await publish({ extra: { userGroupFilter: { ids: [group], contains: "CONTAINS" } }, dry_run: true });
        expect(data.preview).toMatchObject({ reach: { drafts: expect.stringMatching(/^Not known.*EVERYBODY/) } });
    });

    it("sends nothing when a group loses its members, or a person leaves, after the preview", async () => {
        const world = await drafts();
        const { twin, group, second, publish } = world;
        const byGroup = { extra: { userGroupFilter: only(group) } }, byPerson = { extra: { userFilter: only(second) } };
        const [first, other] = [await publish({ ...byGroup, dry_run: true }), await publish({ ...byPerson, dry_run: true })];
        const members = twin.state.groups[0]!;

        members.userIds = (members.userIds as string[]).slice(0, 1);
        const changed = await publish({ ...byGroup, confirm_token: first.data.confirm_token });
        expect([changed.isError, changed.text]).toEqual([true, expect.stringContaining("changed after the preview")]);

        twin.state.users.splice(1, 1);
        const gone = await publish({ ...byPerson, confirm_token: other.data.confirm_token });
        expect([gone.isError, gone.text]).toEqual([true, expect.stringContaining(second)]);
        expect([world.published(), world.sent]).toEqual([[], []]);
    });
});

describe("an expense receipt", () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    it.each([["PNG", png], ["PDF", Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n").toString("base64")]])("is stored when the exact tool sends a %s", async (_type, file) => {
        const { client, workspaceId, write } = await session();
        const { id: categoryId } = await client.expenseCategories.create({ workspaceId, name: "Travel" });
        const { id: userId } = await client.users.getCurrentUser();
        const made = await write("clockify_api_expenses_create", { body: { amount: 10, categoryId, date: "2026-12-01T00:00:00Z", userId, file } });
        expect(await client.expenses.get({ workspaceId, expenseId: String(made.id) })).toMatchObject({ fileId: expect.stringMatching(/\S/) });
    });
});

describe("custom fields", () => {
    it("are listed for time entries and for users", async () => {
        const { client, workspaceId, call } = await session();
        for (const entityType of ["TIMEENTRY", "USER"] as const) {
            await client.customFields.createForWorkspace({ workspaceId, body: { name: `Field ${entityType}`, type: "TXT", entityType, status: "VISIBLE" } });
        }
        const listed = (await call("clockify_custom_fields_list", {})).data as unknown as Json[];
        expect(listed.map(({ entityType }) => entityType)).toEqual(expect.arrayContaining(["TIMEENTRY", "USER"]));
    });

    // directory-custom-fields.json rows 78 to 88: Clockify takes the value in the form of the field's type, and refuses text for it.
    it.each([
        ["NUMBER", 7], ["CHECKBOX", true], ["DROPDOWN_MULTIPLE", ["a"]], ["TXT", null],
    ] as const)("of the type %s get a default on a project", async (type, defaultValue) => {
        const { client, workspaceId, write } = await session();
        const { id: projectId } = await client.projects.create({ workspaceId, name: "Site" });
        const { id: customFieldId } = await client.customFields.createForWorkspace({
            workspaceId, body: { name: "Field", type, status: "VISIBLE", ...(type === "DROPDOWN_MULTIPLE" && { allowedValues: ["a", "b"] }) },
        });
        const stored = async () => (await client.customFields.listForWorkspace({ workspaceId })).find(({ id }) => id === customFieldId)?.projectDefaultValues;
        if (defaultValue === null) await write("clockify_project_custom_fields_update", { projectId, customFieldId, status: "VISIBLE", defaultValue: "old" });
        await write("clockify_project_custom_fields_update", { projectId, customFieldId, status: "VISIBLE", defaultValue });
        expect(await stored()).toMatchObject([{ projectId, value: defaultValue }]);
    });
});
