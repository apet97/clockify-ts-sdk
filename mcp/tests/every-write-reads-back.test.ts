import { expect, it } from "vitest";

import type { TOOL_RISK_BY_NAME } from "../src/tool-risk.js";

import { session, type Json } from "./twin-session.js";

// Each tool that writes, once: the test calls it, then reads the record from the twin with the SDK, not with a tool. The same read before
// the call must not show the result, so that no case passes without the write. The type of the table takes its names from the risk of
// each tool: a new tool that writes does not compile without a case.

type Risks = typeof TOOL_RISK_BY_NAME;
type WritingTool = { [Name in keyof Risks]: Risks[Name] extends "read" ? never : Name }[keyof Risks];

interface Case {
    args: Json;
    /** Reads what the tool changes. */
    read: () => unknown;
    /** What the read shows after the call. */
    stored: unknown;
}

async function newWorld() {
    const world = await session({ decisions: "model" });
    const { twin, client, workspaceId } = world, ws = { workspaceId };
    const [mine, theirs] = twin.state.users.map(({ id }) => String(id)) as [string, string];
    const id = async (created: PromiseLike<{ id?: string | undefined }>) => String((await created).id);
    const seeded = (rows: readonly { id?: unknown }[]) => String(rows[0]!.id);
    const clientId = seeded(twin.state.clients), tagId = seeded(twin.state.tags), groupId = seeded(twin.state.groups);
    const policyId = seeded(twin.state.policies), categoryId = seeded(twin.state.expenseCategories);
    const day = { start: "2026-12-14T09:00:00Z", end: "2026-12-14T10:00:00Z" }, range = { start: "2027-02-01T00:00:00Z", end: "2027-02-02T00:00:00Z" };
    const project = (more: Json = {}) => id(client.projects.create({ ...ws, name: "New project", ...more }));
    const task = (projectId: string) => id(client.tasks.create({ ...ws, projectId, body: { name: "New task" } }));
    return {
        ...world, ws, mine, theirs, id, clientId, tagId, groupId, policyId, categoryId, day, range, project, task,
        entry: (more: Json = {}) => id(client.timeEntries.create({ ...ws, body: { ...day, description: "Before", ...more } })),
        timer: () => id(client.timeEntries.create({ ...ws, body: { start: "2026-12-16T11:00:00Z", description: "Running" } })),
        getEntry: (timeEntryId: string) => client.timeEntries.get({ ...ws, timeEntryId }),
        entries: () => client.timeEntries.listForUser({ ...ws, userId: mine }),
        field: () => id(client.customFields.createForWorkspace({ ...ws, name: "New field", type: "TXT" })),
        group: () => id(client.userGroups.create({ ...ws, name: "New group" })),
        category: () => id(client.expenseCategories.create({ ...ws, name: "New category" })),
        holiday: () => id(client.holidays.create({ ...ws, name: "New holiday", datePeriod: { startDate: "2027-05-01", endDate: "2027-05-01" }, everyoneIncludingNew: true })),
        invoice: () => id(client.invoices.create({ ...ws, clientId, number: "2026-1", currency: "USD", issuedDate: "2026-12-16T00:00:00Z", dueDate: "2026-12-30T00:00:00Z" })),
        item: (invoiceId: string) => client.invoiceItems.create({ ...ws, invoiceId, body: { description: "Work", itemType: "Service", quantity: 100, unitPrice: 1000, applyTaxes: "NONE" } }),
        expense: async () => id(client.expenses.create({ ...ws, amount: 10, categoryId, date: "2026-12-14T00:00:00Z", userId: mine, projectId: await project() })),
        assignment: async () => {
            const [created] = await client.scheduling.createRecurring({ ...ws, userId: mine, projectId: await project(), hoursPerDay: 1, ...range });
            return String(created!.id);
        },
        assignments: () => client.scheduling.list({ ...ws, ...range }),
        webhook: () => id(client.webhooks.create({ ...ws, name: "New webhook", url: "https://example.com/hook", webhookEvent: "NEW_PROJECT", triggerSourceType: "WORKSPACE_ID", triggerSource: [workspaceId] })),
        report: () => id(client.sharedReports.create({ ...ws, name: "New report", type: "SUMMARY", isPublic: false, filter: reportFilter })),
        policy: () => id(client.timeOffPolicies.create({ ...ws, ...newPolicy })),
        request: async () => id(client.timeOff.submit({ ...ws, policyId, timeOffPeriod: { isHalfDay: false, period: { start: "2027-02-01", days: 1 } } })),
        approvals: async () => (await client.approvals.list({ ...ws, status: "PENDING" }))
            .map((row) => ({ start: row.approvalRequest?.dateRange?.start, userId: row.approvalRequest?.owner?.userId, entries: row.entries?.length })),
        requests: async () => (await client.timeOff.list({ ...ws, statuses: ["ALL"] })).requests,
    };
}
type World = Awaited<ReturnType<typeof newWorld>>;

const reportFilter = {
    dateRangeStart: "2026-12-01T00:00:00Z", dateRangeEnd: "2026-12-31T23:59:59Z", exportType: "JSON_V1" as const, summaryFilter: { groups: ["PROJECT" as const] },
};
const newPolicy = { name: "New policy", timeUnit: "DAYS", approve: { requiresApproval: true }, everyoneIncludingNew: true } as const;

const has = (record: Json) => expect.arrayContaining([expect.objectContaining(record)]) as unknown;
/** The IDs of a list, for the tools that delete. */
const without = (gone: string) => expect.not.arrayContaining([gone]) as unknown;
const ids = async (rows: PromiseLike<readonly { id?: string | undefined }[] | undefined>) => ((await rows) ?? []).map((row) => row.id);

const cases: Record<Exclude<WritingTool, "clockify_users_invite">, (world: World) => Promise<Case>> = {
    // Approvals
    clockify_approvals_submit: async ({ approvals, entry }) => {
        await entry();
        return { args: { date: "2026-12-14", period: "WEEKLY" }, read: approvals, stored: has({ start: "2026-12-14T00:00:00Z", entries: 2 }) };
    },
    clockify_approvals_submit_with_type: async ({ approvals, entry }) => {
        await entry();
        return { args: { type: "TIMESHEET", period: "WEEKLY", periodStart: "2026-12-14T00:00:00Z" }, read: approvals, stored: has({ start: "2026-12-14T00:00:00Z", entries: 2 }) };
    },
    clockify_approvals_submit_for_user_with_type: async ({ approvals, entry, theirs, client, ws, day }) => {
        await entry();
        await client.timeEntries.createForUser({ ...ws, userId: theirs, body: { ...day, description: "Theirs" } });
        return {
            args: { userId: theirs, type: "TIMESHEET", period: "WEEKLY", periodStart: "2026-12-14T00:00:00Z" }, read: approvals, stored: has({ start: "2026-12-14T00:00:00Z", userId: theirs, entries: 2 }),
        };
    },
    clockify_approvals_resubmit: async ({ approvals, entry, client, ws }) => {
        await entry();
        await client.approvals.submit({ ...ws, period: "WEEKLY", periodStart: "2026-12-14T00:00:00Z" });
        await entry({ start: "2026-12-15T09:00:00Z", end: "2026-12-15T10:00:00Z" });
        return { args: { type: "TIMESHEET", period: "WEEKLY", periodStart: "2026-12-14T00:00:00Z" }, read: approvals, stored: has({ start: "2026-12-14T00:00:00Z", entries: 3 }) };
    },
    clockify_approvals_update_state: async ({ client, ws, entry }) => {
        await entry();
        const { id } = await client.approvals.submit({ ...ws, period: "WEEKLY", periodStart: "2026-12-14T00:00:00Z" });
        return {
            args: { approvalRequestId: id, state: "APPROVED" },
            read: () => ids(client.approvals.list({ ...ws, status: "APPROVED" }).then((rows) => rows.map((row) => ({ id: row.approvalRequest?.id })))), stored: expect.arrayContaining([id]),
        };
    },
    // Clients, tags, projects, tasks
    clockify_clients_create: async ({ client, ws }) => ({ args: { name: "Acme", note: "New" }, read: () => client.clients.list(ws), stored: has({ name: "Acme", note: "New" }) }),
    clockify_clients_update: async ({ client, ws, clientId }) => ({
        args: { clientId, name: "Renamed", address: "Main Street 1" }, read: () => client.clients.get({ ...ws, clientId }), stored: { name: "Renamed", address: "Main Street 1" },
    }),
    clockify_clients_delete: async ({ client, ws, id }) => {
        const clientId = await id(client.clients.create({ ...ws, body: { name: "Leaving" } }));
        return { args: { clientId }, read: () => ids(client.clients.list(ws)), stored: without(clientId) };
    },
    clockify_tags_create: async ({ client, ws }) => ({ args: { name: "Urgent" }, read: () => client.tags.list(ws), stored: has({ name: "Urgent" }) }),
    clockify_tags_update: async ({ client, ws, tagId }) => ({ args: { tagId, name: "Renamed", archived: true }, read: () => client.tags.get({ ...ws, tagId }), stored: { name: "Renamed", archived: true } }),
    clockify_tags_delete: async ({ client, ws, id }) => {
        const tagId = await id(client.tags.create({ ...ws, body: { name: "Leaving" } }));
        return { args: { tagId }, read: () => ids(client.tags.list(ws)), stored: without(tagId) };
    },
    clockify_projects_create: async ({ client, ws, clientId }) => ({
        args: { name: "Website", clientId, billable: true, note: "New" }, read: () => client.projects.list(ws), stored: has({ name: "Website", clientId, billable: true, note: "New" }),
    }),
    clockify_projects_update: async ({ client, ws, project }) => {
        const projectId = await project();
        return { args: { projectId, name: "Renamed", note: "Changed", archived: true }, read: () => client.projects.get({ ...ws, projectId }), stored: { name: "Renamed", note: "Changed", archived: true } };
    },
    clockify_projects_delete: async ({ client, ws, project }) => {
        const projectId = await project();
        return { args: { projectId }, read: () => ids(client.projects.list(ws)), stored: without(projectId) };
    },
    clockify_projects_estimates_update: async ({ client, ws, project }) => {
        const projectId = await project();
        return { args: { projectId, timeEstimate: "PT40H" }, read: () => client.projects.get({ ...ws, projectId }), stored: { timeEstimate: { estimate: "PT40H", active: true } } };
    },
    clockify_projects_memberships_update: async ({ client, ws, project, theirs }) => {
        const projectId = await project();
        return {
            args: { projectId, memberships: [{ userId: theirs, hourlyRate: { amount: 9000 } }] },
            read: async () => (await client.projects.get({ ...ws, projectId })).memberships, stored: has({ userId: theirs, hourlyRate: expect.objectContaining({ amount: 9000 }) }),
        };
    },
    clockify_projects_set_member_rate: async ({ client, ws, project, mine }) => {
        const projectId = await project();
        return {
            args: { projectId, userId: mine, rateKind: "HOURLY", amount: 80 },
            read: async () => (await client.projects.get({ ...ws, projectId })).memberships, stored: has({ userId: mine, hourlyRate: expect.objectContaining({ amount: 8000 }) }),
        };
    },
    clockify_projects_templates_mark: async ({ client, ws, project }) => {
        const projectId = await project();
        return { args: { projectId, isTemplate: true }, read: () => client.projects.get({ ...ws, projectId }), stored: { template: true } };
    },
    clockify_create_work_package: async ({ client, ws }) => ({
        args: { client: "Acme", project: "Website", task: "Design", tag: "Urgent" },
        read: async () => {
            const made = (await client.projects.list(ws)).find((row) => row.name === "Website");
            const tasks = made ? await client.tasks.list({ ...ws, projectId: String(made.id) }) : [];
            return { client: made?.clientName, tasks: tasks.map((row) => row.name), tags: (await client.tags.list(ws)).map((row) => row.name) };
        },
        stored: { client: "Acme", tasks: ["Design"], tags: expect.arrayContaining(["Urgent"]) },
    }),
    clockify_tasks_create: async ({ client, ws, project, mine }) => {
        const projectId = await project();
        return { args: { projectId, name: "Design", estimate: "PT8H", assigneeIds: [mine] }, read: () => client.tasks.list({ ...ws, projectId }), stored: has({ name: "Design", estimate: "PT8H", assigneeIds: [mine] }) };
    },
    clockify_tasks_update: async ({ client, ws, project, task }) => {
        const projectId = await project(), taskId = await task(projectId);
        return { args: { projectId, taskId, name: "Renamed", status: "DONE" }, read: () => client.tasks.get({ ...ws, projectId, taskId }), stored: { name: "Renamed", status: "DONE" } };
    },
    clockify_tasks_set_rate: async ({ client, ws, project, task }) => {
        const projectId = await project(), taskId = await task(projectId);
        return { args: { projectId, taskId, rateKind: "HOURLY", amount: 80 }, read: () => client.tasks.get({ ...ws, projectId, taskId }), stored: { hourlyRate: { amount: 8000 } } };
    },
    clockify_tasks_delete: async ({ client, ws, project, task }) => {
        const projectId = await project(), taskId = await task(projectId);
        return { args: { projectId, taskId }, read: () => ids(client.tasks.list({ ...ws, projectId })), stored: without(taskId) };
    },
    // Custom fields
    clockify_custom_fields_create: async ({ client, ws }) => ({ args: { name: "Ticket", type: "TXT" }, read: () => client.customFields.listForWorkspace(ws), stored: has({ name: "Ticket", type: "TXT" }) }),
    clockify_custom_fields_update: async ({ client, ws, field }) => {
        const customFieldId = await field();
        return { args: { customFieldId, name: "Renamed", status: "VISIBLE" }, read: () => client.customFields.listForWorkspace(ws), stored: has({ id: customFieldId, name: "Renamed", status: "VISIBLE" }) };
    },
    clockify_custom_fields_delete: async ({ client, ws, field }) => {
        const customFieldId = await field();
        return { args: { customFieldId }, read: () => ids(client.customFields.listForWorkspace(ws)), stored: without(customFieldId) };
    },
    clockify_project_custom_fields_update: async ({ client, ws, field, project }) => {
        const customFieldId = await field(), projectId = await project();
        return {
            args: { projectId, customFieldId, status: "VISIBLE", defaultValue: "None" },
            read: async () => (await client.customFields.listForProject({ ...ws, projectId })).flatMap((row) => row.projectDefaultValues ?? []), stored: has({ projectId, status: "VISIBLE", value: "None" }),
        };
    },
    clockify_project_custom_fields_remove: async ({ client, ws, field, project }) => {
        const customFieldId = await field(), projectId = await project();
        await client.customFields.updateForProject({ ...ws, projectId, customFieldId, status: "VISIBLE", defaultValue: "None" });
        return {
            args: { projectId, customFieldId },
            read: async () => (await client.customFields.listForProject({ ...ws, projectId })).flatMap((row) => (row.projectDefaultValues ?? []).map((value) => value.projectId)), stored: without(projectId),
        };
    },
    // Time entries and timers
    clockify_entries_log: async ({ entries, day, project }) => {
        const projectId = await project();
        return { args: { description: "Planning", ...day, projectId }, read: entries, stored: has({ description: "Planning", projectId, timeInterval: expect.objectContaining(day) }) };
    },
    clockify_log_work: async ({ entries, day, project }) => {
        const projectId = await project();
        return { args: { description: "Planning", start: day.start, duration_seconds: 3600, project_id: projectId }, read: entries, stored: has({ description: "Planning", projectId, timeInterval: expect.objectContaining(day) }) };
    },
    clockify_entries_update: async ({ entry, getEntry, day, tagId }) => {
        const timeEntryId = await entry();
        return { args: { timeEntryId, ...day, description: "After", tagIds: [tagId] }, read: () => getEntry(timeEntryId), stored: { description: "After", tagIds: [tagId], timeInterval: day } };
    },
    clockify_fix_entry: async ({ entry, getEntry, tagId }) => {
        const timeEntryId = await entry();
        return { args: { entry_id: timeEntryId, new_description: "After", tag_ids: [tagId] }, read: () => getEntry(timeEntryId), stored: { description: "After", tagIds: [tagId] } };
    },
    clockify_entries_mark_invoiced: async ({ client, ws, entry }) => {
        const timeEntryId = await entry({ billable: true });
        return {
            args: { timeEntryIds: [timeEntryId], invoiced: true },
            read: async () => (await client.reports.detailed({ ...ws, dateRangeStart: "2026-12-14T00:00:00Z", dateRangeEnd: "2026-12-14T23:59:59Z", detailedFilter: { page: 1, pageSize: 50 }, invoicingState: "INVOICED" })).timeentries,
            stored: has({ _id: timeEntryId }),
        };
    },
    clockify_entries_delete: async ({ entry, entries }) => {
        const timeEntryId = await entry();
        return { args: { timeEntryId }, read: () => ids(entries()), stored: without(timeEntryId) };
    },
    clockify_timer_start: async ({ entries }) => ({ args: { description: "Planning" }, read: entries, stored: has({ description: "Planning", timeInterval: expect.objectContaining({ end: null }) }) }),
    clockify_timer_stop: async ({ timer, getEntry }) => {
        const timeEntryId = await timer();
        return { args: {}, read: () => getEntry(timeEntryId), stored: { timeInterval: { end: expect.any(String) } } };
    },
    clockify_start_work: async ({ entries, tagId }) => ({
        args: { description: "Planning", tag_ids: [tagId] }, read: entries, stored: has({ description: "Planning", tagIds: [tagId], timeInterval: expect.objectContaining({ end: null }) }),
    }),
    clockify_stop_work: async ({ timer, getEntry }) => {
        const timeEntryId = await timer();
        return { args: { description: "Finished" }, read: () => getEntry(timeEntryId), stored: { description: "Finished", timeInterval: { end: expect.any(String) } } };
    },
    clockify_switch_work: async ({ timer, getEntry, entries }) => {
        const timeEntryId = await timer();
        return {
            args: { description: "Next" }, read: async () => ({ first: await getEntry(timeEntryId), all: await entries() }),
            stored: { first: { timeInterval: { end: expect.any(String) } }, all: has({ description: "Next", timeInterval: expect.objectContaining({ end: null }) }) },
        };
    },
    // Expenses
    clockify_expenses_categories_create: async ({ client, ws }) => ({ args: { name: "Meals" }, read: async () => (await client.expenseCategories.list(ws)).categories, stored: has({ name: "Meals" }) }),
    clockify_expenses_categories_update: async ({ client, ws, category }) => {
        const categoryId = await category();
        return { args: { categoryId, name: "Renamed" }, read: async () => (await client.expenseCategories.list(ws)).categories, stored: has({ id: categoryId, name: "Renamed" }) };
    },
    clockify_expenses_categories_archive: async ({ client, ws, category }) => {
        const categoryId = await category();
        return { args: { categoryId, archived: true }, read: async () => (await client.expenseCategories.list({ ...ws, archived: true })).categories, stored: has({ id: categoryId, archived: true }) };
    },
    clockify_expenses_categories_delete: async ({ client, ws, category }) => {
        const categoryId = await category();
        await client.expenseCategories.archive({ ...ws, categoryId, archived: true });
        return { args: { categoryId }, read: () => ids(client.expenseCategories.list({ ...ws, archived: true }).then((page) => page.categories)), stored: without(categoryId) };
    },
    clockify_expenses_create: async ({ client, ws, categoryId, project }) => {
        const projectId = await project();
        return {
            args: { amount: 12.5, categoryId, projectId, date: "2026-12-14", notes: "Taxi" },
            read: async () => (await client.expenses.list(ws)).expenses?.expenses, stored: has({ notes: "Taxi", total: 1250, date: "2026-12-14T00:00:00Z" }),
        };
    },
    clockify_record_expense: async ({ client, ws, categoryId }) => ({
        args: { amount: 12.5, category_id: categoryId, date: "2026-12-14", notes: "Taxi" },
        read: async () => (await client.expenses.list(ws)).expenses?.expenses, stored: has({ notes: "Taxi", total: 1250, date: "2026-12-14T00:00:00Z" }),
    }),
    clockify_expenses_update: async ({ client, ws, categoryId, expense }) => {
        const expenseId = await expense();
        return { args: { expenseId, amount: 20, categoryId, date: "2026-12-15", notes: "Train" }, read: () => client.expenses.get({ ...ws, expenseId }), stored: { notes: "Train", total: 2000, date: "2026-12-15T00:00:00Z" } };
    },
    clockify_expenses_delete: async ({ client, ws, expense }) => {
        const expenseId = await expense();
        return { args: { expenseId }, read: () => ids(client.expenses.list(ws).then((page) => page.expenses?.expenses)), stored: without(expenseId) };
    },
    // Groups and people
    clockify_groups_create: async ({ client, ws }) => ({ args: { name: "Designers" }, read: () => client.userGroups.list(ws), stored: has({ name: "Designers" }) }),
    clockify_groups_update: async ({ client, ws, group }) => {
        const groupId = await group();
        return { args: { groupId, name: "Renamed" }, read: () => client.userGroups.list(ws), stored: has({ id: groupId, name: "Renamed" }) };
    },
    clockify_groups_delete: async ({ client, ws, group }) => {
        const groupId = await group();
        return { args: { groupId }, read: () => ids(client.userGroups.list(ws)), stored: without(groupId) };
    },
    clockify_groups_add_member: async ({ client, ws, group, theirs }) => {
        const groupId = await group();
        return { args: { groupId, userId: theirs }, read: () => client.userGroups.list(ws), stored: has({ id: groupId, userIds: [theirs] }) };
    },
    clockify_groups_remove_member: async ({ client, ws, group, theirs }) => {
        const groupId = await group();
        await client.userGroups.addMembers({ ...ws, groupId, userId: theirs });
        return { args: { groupId, userId: theirs }, read: () => client.userGroups.list(ws), stored: has({ id: groupId, userIds: [] }) };
    },
    clockify_member_profile_update: async ({ client, ws, mine }) => ({
        args: { userId: mine, workCapacity: "PT6H" }, read: () => client.memberProfiles.get({ ...ws, userId: mine }), stored: { workCapacity: "PT6H" },
    }),
    clockify_users_set_member_rate: async ({ client, ws, theirs }) => ({
        args: { userId: theirs, rateKind: "HOURLY", amount: 80 },
        read: async () => (await client.users.list({ ...ws, memberships: "WORKSPACE", "include-roles": false })).find((row) => row.id === theirs)?.memberships, stored: has({ userId: theirs, hourlyRate: expect.objectContaining({ amount: 8000 }) }),
    }),
    clockify_users_set_status: async ({ client, ws, theirs }) => ({
        args: { userId: theirs, status: "INACTIVE" },
        read: async () => (await client.users.list({ ...ws, memberships: "WORKSPACE", "include-roles": false })).find((row) => row.id === theirs)?.memberships, stored: has({ membershipStatus: "INACTIVE" }),
    }),
    clockify_users_grant_role: async ({ client, ws, theirs, project }) => {
        const entityId = await project();
        return {
            args: { userId: theirs, role: "PROJECT_MANAGER", entityId },
            read: async () => (await client.users.list({ ...ws, "include-roles": true })).find((row) => row.id === theirs)?.roles,
            stored: has({ role: "PROJECT_MANAGER", entities: has({ id: entityId }) }),
        };
    },
    clockify_users_revoke_role: async ({ client, ws, theirs, project }) => {
        const entityId = await project();
        await client.users.giveRole({ ...ws, userId: theirs, role: "PROJECT_MANAGER", entityId });
        return {
            args: { userId: theirs, role: "PROJECT_MANAGER", entityId },
            read: async () => (await client.users.list({ ...ws, "include-roles": true })).find((row) => row.id === theirs)?.roles?.flatMap((row) => (row.entities as { id: string }[]).map((entity) => entity.id)),
            stored: without(entityId),
        };
    },
    // Holidays and time off
    clockify_holidays_create: async ({ client, ws }) => ({
        args: { name: "Founders' day", startDate: "2027-05-03", endDate: "2027-05-04", everyoneIncludingNew: true }, read: () => client.holidays.list(ws),
        stored: has({ name: "Founders' day", datePeriod: { startDate: "2027-05-03", endDate: "2027-05-04" } }),
    }),
    clockify_holidays_update: async ({ client, ws, holiday }) => {
        const holidayId = await holiday();
        return {
            args: { holidayId, name: "Renamed", startDate: "2027-05-03", endDate: "2027-05-04" }, read: () => client.holidays.list(ws),
            stored: has({ id: holidayId, name: "Renamed", datePeriod: { startDate: "2027-05-03", endDate: "2027-05-04" } }),
        };
    },
    clockify_holidays_delete: async ({ client, ws, holiday }) => {
        const holidayId = await holiday();
        return { args: { holidayId }, read: () => ids(client.holidays.list(ws)), stored: without(holidayId) };
    },
    clockify_time_off_policies_create: async ({ client, ws, mine }) => ({ args: { name: "Study leave", timeUnit: "DAYS", userIds: [mine] }, read: () => client.timeOffPolicies.list(ws), stored: has({ name: "Study leave", timeUnit: "DAYS" }) }),
    clockify_time_off_policies_update: async ({ client, ws, policyId }) => ({
        args: { policyId, name: "Renamed", hasExpiration: false }, read: () => client.timeOffPolicies.get({ ...ws, policyId }), stored: { name: "Renamed" },
    }),
    clockify_time_off_policies_archive: async ({ client, ws, policyId }) => ({ args: { policyId, archived: true }, read: () => client.timeOffPolicies.get({ ...ws, policyId }), stored: { archived: true } }),
    clockify_time_off_balances_update: async ({ client, ws, policyId, mine }) => ({
        args: { policyId, userIds: [mine], value: 3, note: "Carried over" },
        read: async () => (await client.balances.getForUser({ ...ws, userId: mine })).balances, stored: has({ policyId, balance: 3 }),
    }),
    clockify_time_off_balance_assignments_create: async ({ client, ws, policyId, mine }) => ({
        args: { policyId, userIds: [mine], balance: 5, note: "Yearly" },
        read: () => client.balanceAssignment.getBalanceAssignmentsForUserAndPolicy({ ...ws, policyId, userId: mine }), stored: has({ balance: 5 }),
    }),
    clockify_time_off_balance_assignments_update: async ({ client, ws, policyId, mine }) => {
        const read = () => client.balanceAssignment.getBalanceAssignmentsForUserAndPolicy({ ...ws, policyId, userId: mine });
        await client.balanceAssignment.createBalanceAssignment({ ...ws, policyId, userIds: [mine], balance: 5, note: "Yearly" });
        const [made] = await read();
        return { args: { balanceAssignmentId: made!.id, policyId, userId: mine, balanceChange: 2, note: "More" }, read, stored: has({ id: made!.id, balance: 7 }) };
    },
    clockify_time_off_balance_assignments_delete: async ({ client, ws, policyId, mine }) => {
        const read = () => client.balanceAssignment.getBalanceAssignmentsForUserAndPolicy({ ...ws, policyId, userId: mine });
        await client.balanceAssignment.createBalanceAssignment({ ...ws, policyId, userIds: [mine], balance: 5, note: "Yearly" });
        const [made] = await read();
        return { args: { balanceAssignmentId: made!.id, policyId, userId: mine, note: "Mistake" }, read: () => ids(read()), stored: without(String(made!.id)) };
    },
    clockify_request_time_off: async ({ requests, policyId, mine }) => ({ args: { policy_id: policyId, start: "2027-02-01", days: 1 }, read: requests, stored: has({ policyId, userId: mine }) }),
    clockify_time_off_requests_submit: async ({ requests, policyId, mine }) => ({ args: { policyId, start: "2027-02-01", days: 1 }, read: requests, stored: has({ policyId, userId: mine }) }),
    clockify_time_off_requests_create_for_user: async ({ requests, policyId, theirs }) => ({
        args: { policyId, userId: theirs, start: "2027-02-01", days: 1, note: "Family" }, read: requests, stored: has({ policyId, userId: theirs, note: "Family" }),
    }),
    clockify_time_off_requests_update_status: async ({ requests, request, policyId }) => {
        const requestId = await request();
        return { args: { policyId, requestId, statusType: "APPROVED" }, read: requests, stored: has({ id: requestId, status: expect.objectContaining({ statusType: "APPROVED" }) }) };
    },
    clockify_time_off_requests_delete: async ({ requests, request, policyId }) => {
        const requestId = await request();
        return { args: { policyId, requestId }, read: () => ids(requests()), stored: without(requestId) };
    },
    // Invoices
    clockify_invoices_create: async ({ client, ws, clientId }) => ({
        args: { clientId, number: "2026-7", currency: "USD", issuedDate: "2026-12-16", dueDate: "2026-12-30" },
        read: async () => (await client.invoices.list(ws)).invoices, stored: has({ number: "2026-7", clientId }),
    }),
    clockify_invoice_client_work: async ({ client, ws, clientId }) => ({
        args: { client_id: clientId, number: "2026-7", currency: "USD" }, read: async () => (await client.invoices.list(ws)).invoices, stored: has({ number: "2026-7", clientId }),
    }),
    clockify_invoices_update: async ({ client, ws, invoice }) => {
        const invoiceId = await invoice();
        return { args: { invoiceId, number: "2026-8", note: "Changed" }, read: () => client.invoices.get({ ...ws, invoiceId }), stored: { number: "2026-8", note: "Changed" } };
    },
    clockify_invoices_update_status: async ({ client, ws, invoice }) => {
        const invoiceId = await invoice();
        return { args: { invoiceId, status: "SENT" }, read: () => client.invoices.get({ ...ws, invoiceId }), stored: { status: "SENT" } };
    },
    clockify_invoices_delete: async ({ client, ws, invoice }) => {
        const invoiceId = await invoice();
        return { args: { invoiceId }, read: () => ids(client.invoices.list(ws).then((page) => page.invoices)), stored: without(invoiceId) };
    },
    clockify_invoices_import_time: async ({ client, ws, clientId, invoice, project, entry }) => {
        const invoiceId = await invoice();
        await entry({ projectId: await project({ clientId, billable: true }), billable: true });
        return { args: { invoiceId, from: "2026-12-14", to: "2026-12-14" }, read: async () => (await client.invoices.get({ ...ws, invoiceId })).items, stored: has({ quantity: 100 }) };
    },
    clockify_invoices_items_add: async ({ client, ws, invoice }) => {
        const invoiceId = await invoice();
        return {
            args: { invoiceId, description: "Design", itemType: "Service", quantity: 2, unitPrice: 5000 },
            read: async () => (await client.invoices.get({ ...ws, invoiceId })).items, stored: has({ description: "Design", unitPrice: 5000 }),
        };
    },
    clockify_invoices_items_delete: async ({ client, ws, invoice, item }) => {
        const invoiceId = await invoice();
        await item(invoiceId);
        return { args: { invoiceId, order: 1 }, read: async () => ({ count: (await client.invoices.get({ ...ws, invoiceId })).items?.length }), stored: { count: 0 } };
    },
    clockify_invoices_payments_create: async ({ client, ws, invoice, item }) => {
        const invoiceId = await invoice();
        await item(invoiceId);
        return { args: { invoiceId, amount: 600, paymentDate: "2026-12-17" }, read: () => client.invoicePayments.list({ ...ws, invoiceId }), stored: has({ amount: 600, date: "2026-12-17T00:00:00Z" }) };
    },
    clockify_invoices_payments_delete: async ({ client, ws, invoice, item }) => {
        const invoiceId = await invoice();
        await item(invoiceId);
        await client.invoicePayments.create({ ...ws, invoiceId, amount: 600, paymentDate: "2026-12-17T00:00:00Z" });
        const [payment] = await client.invoicePayments.list({ ...ws, invoiceId });
        return { args: { invoiceId, paymentId: payment!.id }, read: () => ids(client.invoicePayments.list({ ...ws, invoiceId })), stored: without(String(payment!.id)) };
    },
    // Scheduling
    clockify_schedule_work: async ({ assignments, project, mine, range }) => {
        const projectId = await project();
        return { args: { user_id: mine, project_id: projectId, ...range, hours_per_day: 4 }, read: assignments, stored: has({ projectId, userId: mine, hoursPerDay: 4 }) };
    },
    clockify_scheduling_assignments_create: async ({ assignments, project, mine, range }) => {
        const projectId = await project();
        return { args: { userId: mine, projectId, ...range, hoursPerDay: 4 }, read: assignments, stored: has({ projectId, userId: mine, hoursPerDay: 4 }) };
    },
    clockify_scheduling_assignments_update: async ({ assignments, assignment, range }) => {
        const assignmentId = await assignment();
        return { args: { assignmentId, ...range, hoursPerDay: 6, includeNonWorkingDays: false }, read: assignments, stored: has({ id: assignmentId, hoursPerDay: 6 }) };
    },
    clockify_scheduling_assignments_delete: async ({ assignments, assignment }) => {
        const assignmentId = await assignment();
        return { args: { assignmentId }, read: () => ids(assignments()), stored: without(assignmentId) };
    },
    clockify_scheduling_copy: async ({ assignments, assignment, theirs }) => {
        const assignmentId = await assignment();
        return { args: { assignmentId, userId: theirs, seriesUpdateOption: "THIS_ONE" }, read: assignments, stored: has({ userId: theirs }) };
    },
    clockify_scheduling_publish: async ({ twin, assignment, range }) => {
        const assignmentId = await assignment();
        // No list of assignments says which are published.
        return { args: { ...range }, read: () => twin.state.assignments, stored: has({ id: assignmentId, published: true }) };
    },
    // Shared reports and webhooks
    clockify_shared_reports_create: async ({ client, ws }) => ({
        args: { name: "December", type: "SUMMARY", filter: reportFilter }, read: async () => (await client.sharedReports.list(ws)).reports, stored: has({ name: "December", type: "SUMMARY" }),
    }),
    clockify_shared_reports_update: async ({ client, ws, report }) => {
        const id = await report();
        return { args: { shared_report_id: id, name: "Renamed" }, read: async () => (await client.sharedReports.list(ws)).reports, stored: has({ id, name: "Renamed" }) };
    },
    clockify_shared_reports_delete: async ({ client, ws, report }) => {
        const id = await report();
        return { args: { shared_report_id: id }, read: () => ids(client.sharedReports.list(ws).then((page) => page.reports)), stored: without(id) };
    },
    clockify_setup_webhook: async ({ client, ws }) => ({
        args: { name: "Hook", url: "https://example.com/new", event: "NEW_PROJECT" }, read: async () => (await client.webhooks.list(ws)).webhooks, stored: has({ name: "Hook", url: "https://example.com/new" }),
    }),
    clockify_webhooks_create: async ({ client, ws }) => ({
        args: { name: "Hook", url: "https://example.com/new", webhookEvent: "NEW_PROJECT" }, read: async () => (await client.webhooks.list(ws)).webhooks, stored: has({ name: "Hook", url: "https://example.com/new" }),
    }),
    clockify_webhooks_update: async ({ client, ws, webhook }) => {
        const webhookId = await webhook();
        return { args: { webhookId, name: "Renamed" }, read: () => client.webhooks.get({ ...ws, webhookId }), stored: { name: "Renamed" } };
    },
    clockify_webhooks_delete: async ({ client, ws, webhook }) => {
        const webhookId = await webhook();
        return { args: { webhookId }, read: () => ids(client.webhooks.list(ws).then((page) => page.webhooks)), stored: without(webhookId) };
    },
    // The demo records
    clockify_demo_seed: async ({ client, ws }) => ({ args: { prefix: "DEMO-table" }, read: () => client.projects.list(ws), stored: has({ name: expect.stringContaining("DEMO-table") }) }),
    clockify_demo_cleanup: async ({ client, ws, call }) => {
        await call("clockify_demo_seed", { prefix: "DEMO-table" });
        return {
            args: { prefix: "DEMO-table" }, read: async () => (await client.projects.list(ws)).map((row) => row.name),
            stored: expect.not.arrayContaining([expect.stringContaining("DEMO-table")]),
        };
    },
    // Tools that run others
    clockify_apply_plan: async ({ client, ws, call }) => {
        const changes = [{ key: "tag", action: "tags.create", body: { name: "Urgent" } }];
        const { data, text } = await call("clockify_plan_change", { changes });
        expect(data?.plan_id, text).toBeTruthy();
        return { args: { changes, plan_id: data.plan_id, budget: 1 }, read: () => client.tags.list(ws), stored: has({ name: "Urgent" }) };
    },
    clockify_tools_write: async ({ client, ws }) => ({
        args: { tool: "clockify_tags_create", arguments: { name: "Urgent" } }, read: () => client.tags.list(ws), stored: has({ name: "Urgent" }),
    }),
};

it.each(Object.entries(cases))("%s writes what it says", async (name, build) => {
    const world = await newWorld(), { args, read, stored } = await build(world);
    expect(await read(), "The read shows the result already before the call.").not.toMatchObject(stored as object);

    // The executor takes the preview flag of the tool that it runs, and this one asks for no confirmation.
    const { isError, text } = await (name === "clockify_tools_write" ? world.call : world.confirmed)(name, args);

    expect(isError, text).toBe(false);
    expect(await read()).toMatchObject(stored as object);
});

it("clockify_users_invite sends what it says, because the twin has no recorded answer to an invitation", async () => {
    const { confirmed, sent, workspaceId } = await newWorld();
    expect((await confirmed("clockify_users_invite", { email: "new@example.com" })).text).toContain("No recording invites a person");
    expect(sent.at(-1)).toMatchObject({ method: "POST", path: `/api/v1/workspaces/${workspaceId}/users`, body: { email: "new@example.com" } });
});
