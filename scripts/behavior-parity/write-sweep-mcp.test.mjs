// Every writing tool of the MCP server. write-sweep.mjs says what a row holds and what is compared.
import { driveMcp, driveMcpGuarded, withMcpClient } from "./drivers.mjs";
import {
    GONE, cents, colleague, day, hourPolicy, invoice, invoiceLine, keptFilter, leavePolicies, me, midnight, minutesAgo, nothingToChange, now, onDay,
    plan, planned, runningTimer, seeded, sweep, twoDays, unkept,
} from "./write-sweep.mjs";

const { projects: { joined: project, public: otherProject }, tasks: { joined: task, public: otherTask }, tag, client, group, policy } = seeded;
const { expenseCategory: category, entries: { own: entry } } = seeded;
const yesterday = (time) => `${day(-1)}T${time}Z`;
const week = midnight(day(-5));
const hook = { name: "Hook", url: "https://example.com/a", webhookEvent: "NEW_PROJECT" };
const reportFilter = (view) => ({ dateRangeStart: midnight(day(-7)), dateRangeEnd: `${day(0)}T23:59:59Z`, exportType: "JSON", ...view });
const summary = reportFilter({ summaryFilter: { groups: ["PROJECT"] } });

/** Where a rate is kept, in cents. */
const rate = (place) => ({ rateKind, amount }) => ({ [`${place}${rateKind === "COST" ? "costRate" : "hourlyRate"}`]: { amount: cents(amount) } });
const rateInputs = { rateKind: false, amount: false, since: false };

const entryInputs = {
    project: ["projectId", () => project.id], project_id: "projectId", task: ["taskId", () => task.id], task_id: "taskId",
    tag: ["tagIds", () => [tag.id]], tag_ids: "tagIds", start: "timeInterval.start", end: "timeInterval.end",
    duration_seconds: false, durationSeconds: false,
};
const lastHalfHour = () => ({ "timeInterval.start": minutesAgo(30), "timeInterval.end": now });
const entryTime = ["timeInterval.duration", "timeInterval.timeZone", "hourlyRate", "costRate"];
const finishedEntry = {
    start: "2026-12-15T09:00:00Z", end: "2026-12-15T10:00:00Z", description: "rich", projectId: project.id, taskId: task.id, tagIds: [tag.id], billable: true,
};
const fullEntry = ({ api }) => api("PUT", `/time-entries/${entry.id}`, finishedEntry);

const paymentsOf = ({ api }, { id }) => api("GET", `/invoices/${id}/payments`);
const archive = (path, body) => ({ api }) => api("PUT", path, { ...body, archived: true });
const made = (tool, args) => async (world) => (await world.tool(tool, args)).data;
const expenseOf = (fields) => made("clockify_expenses_create", { amount: 5, categoryId: category.id, projectId: project.id, notes: "old", ...fields });
const anExpense = expenseOf({ date: day(-3), billable: false });
const aSharedReport = made("clockify_shared_reports_create", { name: "Sweep report", type: "SUMMARY", filter: summary });
const aWebhook = ({ api, workspaceId }) => api("POST", "/webhooks", { ...hook, triggerSourceType: "WORKSPACE_ID", triggerSource: [workspaceId] });
/** An invoice, and one billable hour of yesterday that is on no invoice yet. */
const billableHour = async (world) => {
    const hour = await world.api("POST", "/time-entries", {
        start: yesterday("18:00:00"), end: yesterday("19:00:00"), description: "b", billable: true, projectId: project.id,
    });
    return { id: (await invoice(world)).id, hour: hour.id };
};
const importedHour = (id) => ({ importType: "TIME_ENTRY_IMPORT", timeEntryIds: [id], quantity: 100 });
const importedExpense = {
    given: async (world) => ({ ...(await billableHour(world)), expense: (await expenseOf({ billable: true, date: day(-1) })(world)).id }),
    stored: (sent, { hour, expense }) => ({
        items: [importedHour(hour), { importType: "EXPENSE_IMPORT", expenseIds: [expense], amount: 500 }], containsImportedTimes: true, containsImportedExpenses: true,
    }),
};
const aHoliday = ({ api }) =>
    api("POST", "/holidays", { name: "Hol", datePeriod: { startDate: day(9), endDate: day(9) }, occursAnnually: false, everyoneIncludingNew: true, color: "#8BC34A" });
const aField = (body) => ({ api }) => api("POST", "/custom-fields", { name: "CF one", type: "TXT", ...body });
const anAssignment = async ({ api }) => {
    const [assignment] = [await api("POST", "/scheduling/assignments/recurring", {
        userId: me, projectId: project.id, start: midnight(day(5)), end: midnight(day(6)), hoursPerDay: 4, billable: false, includeNonWorkingDays: true,
    })].flat();
    return assignment;
};
const aBalance = async (world) => {
    await world.tool("clockify_time_off_balance_assignments_create", { policyId: policy.id, userIds: [me], balance: 4, note: "BA" });
    return world.twin.state.balanceAssignments[0];
};
const scheduled = { start: midnight(day(5)), end: midnight(day(6)) };
const seededDemo = (args) => async ({ tool, twin: { state } }) => {
    await tool("clockify_demo_seed", args);
    return Object.keys(demo("")).map((name) => name.slice(0, -2)).map((table) => `${table}/${state[table].at(-1).id}`);
};
const demo = (prefix, date) => ({
    "clients/+": { name: `${prefix}-client` }, "projects/+": { name: `${prefix}-project` }, "tasks/+": { name: `${prefix}-task` },
    "tags/+": { name: `${prefix}-tag` }, "entries/+": { description: `${prefix}-entry`, "timeInterval.start": onDay(date) },
});


const rows = {
    clockify_apply_plan: {
        given: ({ tool }) => tool("clockify_plan_change", { changes: plan }),
        all: ({ data }) => ({ changes: plan, plan_id: data.plan_id ?? data.planId, budget: plan.length }),
        also: () => planned,
        follows: ["duration"],
    },
    clockify_approvals_resubmit: {
        given: ({ tool }) => tool("clockify_approvals_submit", {}),
        all: { period: "WEEKLY", periodStart: week, type: "TIMESHEET" },
    },
    clockify_approvals_submit: {
        table: "approvals",
        as: { ...unkept("date", "period"), periodStart: ["dateRange.start", () => onDay(day(-5))] },
        otherwise: { "owner.userId": me, "status.state": "PENDING", "dateRange.start": onDay(day(-5)) },
        all: { period: "WEEKLY", periodStart: week },
        more: { "by date": { date: day(-7) } },
        but: {
            "by date": {
                given: ({ api }) => api("POST", "/time-entries", { start: `${day(-7)}T18:00:00Z`, end: `${day(-7)}T19:00:00Z`, description: "last week" }),
                stored: () => ({ "dateRange.start": onDay(day(-12)) }),
            },
        },
    },
    clockify_approvals_submit_with_type: {
        given: expenseOf({ date: day(-1) }),
        table: "approvals",
        as: { ...unkept("type", "period"), periodStart: ["dateRange.start", () => onDay(day(-5))] },
        otherwise: { "owner.userId": me, "status.state": "PENDING" },
        all: { type: "TIMESHEET", period: "WEEKLY", periodStart: week },
        more: { expenses: { type: "EXPENSE", periodStart: week } },
    },
    clockify_approvals_submit_for_user_with_type: {
        table: "approvals",
        as: { userId: "owner.userId", ...unkept("type", "period"), periodStart: "dateRange.start" },
        otherwise: { "status.state": "PENDING" },
        all: { userId: colleague, type: "TIMESHEET_AND_EXPENSE", period: "WEEKLY", periodStart: week },
    },
    clockify_approvals_update_state: {
        table: "approvals",
        as: { approvalRequestId: "id", state: "status.state", note: "status.note" },
        follows: ["status"],
        all: { approvalRequestId: seeded.otherApprovalRequestId, state: "REJECTED", note: "no" },
        more: { approved: { approvalRequestId: seeded.otherApprovalRequestId, state: "APPROVED" } },
    },
    clockify_clients_create: { table: "clients", all: { name: "Sweep client", note: "A note" } },
    clockify_clients_delete: {
        given: archive(`/clients/${client.id}`, { name: client.name }),
        table: "clients", as: { clientId: "id" }, gone: true,
        all: { clientId: client.id },
        also: () => ({ [`projects/${project.id}`]: { clientId: "", clientName: "" } }),
    },
    clockify_clients_update: {
        table: "clients", as: { clientId: "id" },
        all: { clientId: client.id, name: "Renamed", note: "A note", address: "Street 1", archived: true },
        more: { "an empty note": { clientId: client.id, name: "Again", note: "" } },
        but: { required: nothingToChange },
    },
    clockify_create_work_package: {
        all: { client: "WP client", project: "WP project", task: "WP task", tags: ["WP tag"], color: "#FF5722", billable: true, is_public: true, upsert: true },
        more: {
            "by id": { client_id: client.id, project_id: project.id, task_id: task.id, tag_ids: [tag.id], tag: "WP tag" },
            "by the names of existing records": { client: client.name, project: project.name, task: "WP task", upsert: true },
        },
        but: {
            required: { refused: /project/ },
            all: {
                also: () => ({
                    "clients/+": { name: "WP client" }, "projects/+": { name: "WP project", color: "#FF5722", billable: true, public: true },
                    "tasks/+": { name: "WP task" }, "tags/+": { name: "WP tag" },
                }),
            },
            "by id": { also: () => ({ "tags/+": { name: "WP tag" } }) },
            "by the names of existing records": { also: () => ({ "tasks/+": { name: "WP task", projectId: project.id } }) },
        },
    },
    clockify_custom_fields_create: {
        table: "customFields",
        required: { name: "CF one", type: "TXT" },
        all: { name: "CF one", type: "DROPDOWN_SINGLE", allowedValues: ["a", "b"], required: true, placeholder: "PH", description: "CD" },
        but: { all: { warns: /required/, stored: () => ({ required: false }) } },
    },
    clockify_custom_fields_delete: { given: aField(), table: "customFields", as: { customFieldId: "id" }, gone: true, all: ({ id }) => ({ customFieldId: id }) },
    clockify_custom_fields_update: {
        given: aField({ type: "DROPDOWN_SINGLE", allowedValues: ["a", "b"] }),
        table: "customFields", as: { customFieldId: "id" },
        all: ({ id }) => ({ customFieldId: id, name: "CF two", allowedValues: ["c", "d"], required: true, placeholder: "PH", description: "CD", status: "VISIBLE" }),
        more: { "required on a field that is not visible": ({ id }) => ({ customFieldId: id, required: true }) },
        but: { required: nothingToChange, "required on a field that is not visible": { warns: /required/, stored: () => ({ required: false }) } },
    },
    clockify_demo_cleanup: {
        given: seededDemo({ run_id: "r1", prefix: "DEMO-sweep", date: day(-1) }),
        all: { run_id: "r1", prefix: "DEMO-sweep", start: day(-3), end: day(1) },
        also: (sent, records) => Object.fromEntries(records.map((name) => [name, GONE])),
        but: { required: { given: seededDemo({}) } },
    },
    clockify_demo_seed: {
        all: { run_id: "r1", prefix: "DEMO-sweep", date: day(-1), upsert: true },
        also: ({ prefix = "DEMO-phase1", date = day(0) }) => demo(prefix, date),
        but: { required: { open: { fault: "W7: a seed without a date is for the UTC day", shows: /^entries\/\+ timeInterval.start should be another value/ } } },
    },
    clockify_entries_delete: { table: "entries", as: { timeEntryId: "id" }, gone: true, all: { timeEntryId: entry.id } },
    clockify_entries_log: {
        table: "entries", as: entryInputs,
        all: { description: "EL", start: yesterday("13:00:00"), end: yesterday("14:30:00"), projectId: project.id, taskId: task.id, tagIds: [tag.id], billable: true },
        more: {
            "a duration": { description: "EL", durationSeconds: 1800 },
            "a duration and an end": { description: "EL", end: yesterday("14:30:00"), durationSeconds: 5400 },
            "a start and a duration": { description: "EL", start: yesterday("13:00:00"), durationSeconds: 5400 },
            "a time without a zone": { description: "EL", start: `${day(-1)}T09:00:00`, end: `${day(-1)}T10:30:00` },
        },
        but: {
            required: { refused: /provide `start` or `durationSeconds`/ },
            "a duration": { stored: lastHalfHour },
            "a duration and an end": { stored: () => ({ "timeInterval.start": yesterday("13:00:00") }) },
            "a start and a duration": { stored: () => ({ "timeInterval.end": yesterday("14:30:00") }) },
            "a time without a zone": { refused: /with Z or an offset/ },
        },
    },
    clockify_entries_mark_invoiced: {
        table: "entries", id: () => entry.id, as: { timeEntryIds: false }, otherwise: { invoiced: true },
        all: { timeEntryIds: [entry.id], invoiced: true },
    },
    clockify_entries_update: {
        // Clockify clears what an update leaves out, and the description of the tool says so.
        given: fullEntry, table: "entries", as: { ...entryInputs, timeEntryId: "id" }, follows: entryTime,
        otherwise: { description: null, projectId: null, taskId: null, tagIds: [], "timeInterval.end": null },
        all: {
            timeEntryId: entry.id, start: "2026-12-15T08:00:00Z", end: "2026-12-15T09:30:00Z",
            description: "EU", projectId: otherProject.id, taskId: otherTask.id, tagIds: [tag.id], billable: true,
        },
    },
    clockify_expenses_categories_archive: { table: "expenseCategories", as: { categoryId: "id" }, all: { categoryId: category.id, archived: true } },
    clockify_expenses_categories_create: { table: "expenseCategories", all: { name: "Sweep category", hasUnitPrice: true, unit: "km", priceInCents: 45 } },
    clockify_expenses_categories_delete: {
        given: ({ api }) => api("PATCH", `/expenses/categories/${category.id}/status`, { archived: true }),
        table: "expenseCategories", as: { categoryId: "id" }, gone: true, all: { categoryId: category.id },
    },
    clockify_expenses_categories_update: {
        table: "expenseCategories", as: { categoryId: "id" },
        all: { categoryId: category.id, name: "Renamed", hasUnitPrice: true, unit: "km", priceInCents: 45 },
        but: { required: nothingToChange },
    },
    clockify_expenses_create: {
        table: "expenses", as: { amount: ["total", cents], date: ["date", midnight] }, otherwise: { userId: me },
        all: { amount: 19.99, categoryId: category.id, projectId: project.id, date: day(-1), taskId: task.id, notes: "EX", billable: true, userId: colleague },
        unsent: { file: "a receipt is a file on the machine of the server" },
    },
    clockify_expenses_delete: { given: anExpense, table: "expenses", as: { expenseId: "id" }, gone: true, all: ({ id }) => ({ expenseId: id }) },
    clockify_expenses_update: {
        given: anExpense, table: "expenses", as: { expenseId: "id", amount: ["total", cents], date: ["date", midnight] },
        all: ({ id }) => ({
            expenseId: id, amount: 7.25, categoryId: category.id, date: day(-2), projectId: otherProject.id, taskId: otherTask.id, notes: "new", billable: true, userId: me,
        }),
        unsent: { file: "a receipt is a file on the machine of the server" },
    },
    clockify_fix_entry: {
        given: fullEntry, table: "entries", id: () => entry.id, follows: entryTime,
        as: {
            ...entryInputs, new_description: "description", entry_id: false, exact_description: false, description_contains: false,
            start_after: false, start_before: false, clear_task: false, clear_project: false,
        },
        all: {
            entry_id: entry.id, new_description: "Fixed", project_id: otherProject.id, task_id: otherTask.id, tag_ids: [], billable: false,
            start: "2026-12-15T08:00:00Z", end: "2026-12-15T09:30:00Z",
        },
        more: {
            "only the text": { entry_id: entry.id, description: "Fixed" },
            "found by its text": { exact_description: "rich", new_description: "Fixed" },
            "found by a part of its text and its day": {
                description_contains: "ric", start_after: "2026-12-15T00:00:00Z", start_before: "2026-12-15T23:00:00Z",
                new_description: "Fixed", project: project.name, task: task.name, tag: tag.name,
            },
            "without its task": { entry_id: entry.id, clear_task: true },
            "without its project": { entry_id: entry.id, clear_project: true },
            "a time without a zone": { entry_id: entry.id, start: "2026-12-15T01:30:00" },
        },
        but: {
            required: { refused: /Provide entry_id/ },
            "without its task": { stored: () => ({ taskId: null }) },
            "without its project": { stored: () => ({ projectId: null, taskId: null }) },
            "a time without a zone": { refused: /with Z or an offset/ },
        },
    },
    clockify_groups_add_member: {
        given: ({ api }) => api("DELETE", `/user-groups/${group.id}/users/${colleague}`),
        table: "groups", as: { groupId: "id", userId: false }, stored: () => ({ userIds: [me, colleague] }),
        all: { groupId: group.id, userId: colleague },
    },
    clockify_groups_create: { table: "groups", all: { name: "Sweep group" } },
    clockify_groups_delete: { table: "groups", as: { groupId: "id" }, gone: true, all: { groupId: group.id } },
    clockify_groups_remove_member: {
        table: "groups", as: { groupId: "id", userId: false }, stored: () => ({ userIds: [me] }), part: true,
        all: { groupId: group.id, userId: colleague },
    },
    clockify_groups_update: { table: "groups", as: { groupId: "id" }, follows: ["teamManagers"], all: { groupId: group.id, name: "Renamed" } },
    clockify_holidays_create: {
        table: "holidays",
        // No read returns a color (docs/api-behavior.md).
        as: { startDate: "datePeriod.startDate", endDate: "datePeriod.endDate", color: false },
        all: {
            name: "Hol", startDate: day(9), endDate: day(12), occursAnnually: true, everyoneIncludingNew: false, userIds: [me], userGroupIds: [group.id], color: "#FF5722",
        },
        more: { "for everyone": { name: "Hol", startDate: day(9), endDate: day(9), everyoneIncludingNew: true } },
        but: { required: { refused: /At least one user or user group/ } },
    },
    clockify_holidays_delete: { given: aHoliday, table: "holidays", as: { holidayId: "id" }, gone: true, all: ({ id }) => ({ holidayId: id }) },
    clockify_holidays_update: {
        // This holiday for everyone still has a list from before.
        given: async (world) => {
            const holiday = await aHoliday(world);
            world.twin.state.holidays.find(({ id }) => id === holiday.id).userGroupIds = [group.id];
            return holiday;
        },
        table: "holidays", as: { holidayId: "id", startDate: "datePeriod.startDate", endDate: "datePeriod.endDate", color: false },
        all: ({ id }) => ({
            holidayId: id, name: "Renamed", startDate: day(12), endDate: day(13), occursAnnually: true, everyoneIncludingNew: false,
            userIds: [me], userGroupIds: [group.id], color: "#FF5722",
        }),
        stored: ({ userIds, userGroupIds }) => ((userIds ?? userGroupIds) ? { everyoneIncludingNew: false, userIds: userIds ?? [], userGroupIds: userGroupIds ?? [] } : {}),
        more: { "for one person now": ({ id }) => ({ holidayId: id, userIds: [me] }), "for one group now": ({ id }) => ({ holidayId: id, userGroupIds: [group.id] }), "for nobody": ({ id }) => ({ holidayId: id, userIds: [] }),
            "no longer for everyone": ({ id }) => ({ holidayId: id, everyoneIncludingNew: false, userIds: [me] }),
        },
        but: { required: nothingToChange, "for nobody": { refused: /no resolvable user\/group assignment/ } },
    },
    clockify_invoice_client_work: {
        table: "invoices", as: { client: ["clientId", () => client.id], client_id: "clientId", issued_date: ["issuedDate", midnight], due_date: ["dueDate", midnight] },
        otherwise: { issuedDate: midnight(day(0)) },
        all: { client_id: client.id, currency: "USD", number: "W-1", issued_date: day(-1), due_date: day(9) },
        more: { "by name": { client: client.name, currency: "USD" } },
        but: { required: { refused: /client/ } },
    },
    clockify_invoices_create: {
        table: "invoices", as: { issuedDate: ["issuedDate", midnight], dueDate: ["dueDate", midnight], timeViewMode: false },
        all: { clientId: client.id, number: "S-9", currency: "USD", issuedDate: day(-2), dueDate: day(20) },
        more: {
            "a time view": { clientId: client.id, number: "S-9", currency: "USD", issuedDate: day(-2), dueDate: day(20), timeViewMode: "AGGREGATED_TIME_VIEW" },
            "a note": { clientId: client.id, number: "S-9", currency: "USD", issuedDate: day(-2), dueDate: day(20), note: "IN" },
            "a subject": { clientId: client.id, number: "S-9", currency: "USD", issuedDate: day(-2), dueDate: day(20), subject: "IS" },
        },
        but: {
            "a time view": { refused: /No recording creates an invoice with a timeViewMode/ },
            "a note": { refused: /drops note and subject/ },
            "a subject": { refused: /drops note and subject/ },
        },
    },
    clockify_invoices_delete: { given: invoice, table: "invoices", as: { invoiceId: "id" }, gone: true, all: ({ id }) => ({ invoiceId: id }) },
    clockify_invoices_import_time: {
        given: billableHour, table: "invoices", follows: ["amount", "subtotal", "balance"],
        as: {
            invoiceId: "id",
            ...unkept(
                "from", "to", "projectFilter", "roundTimeEntryDuration", "timeEntryGroupType", "timeEntryPrimaryGroupBy", "timeEntrySecondaryGroupBy",
                "timeEntryFieldsForDetailedGroup", "importExpenses", "expensesGroupType", "expensesGroupBy", "expenseFieldsForDetailedGroup",
            ),
        },
        stored: (sent, { hour }) => ({ items: [importedHour(hour)], containsImportedTimes: true }),
        all: ({ id }) => ({
            invoiceId: id, from: day(-2), to: day(0), importExpenses: false, timeEntryGroupType: "GROUPED", timeEntryPrimaryGroupBy: "USER",
            timeEntrySecondaryGroupBy: "PROJECT", projectFilter: { contains: "CONTAINS", ids: [project.id] }, roundTimeEntryDuration: false,
        }),
        more: {
            "a line for each entry": ({ id }) => ({
                invoiceId: id, from: midnight(day(-2)), to: `${day(0)}T23:59:59Z`, timeEntryGroupType: "DETAILED", timeEntryFieldsForDetailedGroup: ["PROJECT", "DESCRIPTION"],
            }),
            "expenses by category": ({ id }) => ({ invoiceId: id, from: day(-2), to: day(0), importExpenses: true, expensesGroupType: "GROUPED", expensesGroupBy: "CATEGORY" }),
            "a line for each expense": ({ id }) => ({
                invoiceId: id, from: day(-2), to: day(0), importExpenses: true, expensesGroupType: "DETAILED", expenseFieldsForDetailedGroup: ["CATEGORY", "NOTE"],
            }),
            "an archived project": ({ id }) => ({ invoiceId: id, from: day(-2), to: day(0), projectFilter: { contains: "CONTAINS", ids: [project.id] } }),
            "days without work": ({ id }) => ({ invoiceId: id, from: day(-9), to: day(-8) }),
        },
        but: {
            "expenses by category": importedExpense,
            "a line for each expense": importedExpense,
            "an archived project": {
                given: async (world) => {
                    const made = await billableHour(world);
                    await world.api("PUT", `/projects/${project.id}`, { archived: true });
                    return made;
                },
            },
            "days without work": { warns: /no_line_added/, stored: () => ({ items: [] }) },
        },
    },
    clockify_invoices_items_add: {
        given: invoice, table: "invoices",
        as: { invoiceId: "id", ...unkept("description", "itemType", "quantity", "unitPrice", "applyTaxes") },
        stored: ({ quantity, unitPrice, ...line }) => ({
            items: [{ description: line.description, itemType: line.itemType, applyTaxes: line.applyTaxes ?? "NONE", quantity: cents(quantity), unitPrice, order: 1 }],
            amount: quantity * unitPrice, subtotal: quantity * unitPrice,
        }),
        follows: ["balance"],
        all: ({ id }) => ({ invoiceId: id, description: "It", itemType: "Service", quantity: 1.5, unitPrice: 1250, applyTaxes: "TAX1" }),
    },
    clockify_invoices_items_delete: {
        given: invoiceLine, table: "invoices", as: { invoiceId: "id", order: false }, stored: () => ({ items: [], amount: 0, subtotal: 0 }), follows: ["balance"],
        all: ({ id }) => ({ invoiceId: id, order: 1 }),
    },
    clockify_invoices_payments_create: {
        given: invoiceLine, read: { payments: paymentsOf }, table: "payments",
        as: { invoiceId: false, paymentDate: ["date", midnight] }, otherwise: { date: now },
        also: ({ amount }, { id }) => ({ [`invoices/${id}`]: { paid: amount, status: "PARTIALLY_PAID" } }),
        all: ({ id }) => ({ invoiceId: id, amount: 1050, paymentDate: day(-1), note: "PY" }),
    },
    clockify_invoices_payments_delete: {
        given: async (world) => {
            const { id } = await invoiceLine(world);
            await world.api("POST", `/invoices/${id}/payments`, { amount: 1050, paymentDate: midnight(day(-1)) });
            return { id, payment: (await paymentsOf(world, { id }))[0].id };
        },
        read: { payments: paymentsOf }, table: "payments", as: { invoiceId: false, paymentId: "id" }, gone: true,
        also: (sent, { id }) => ({ [`invoices/${id}`]: { paid: null, status: "UNSENT" } }),
        all: ({ id, payment }) => ({ invoiceId: id, paymentId: payment }),
    },
    clockify_invoices_update: {
        given: async (world) => ({ ...(await invoice(world)), other: (await world.api("POST", "/clients", { name: "Other client" })).id }),
        table: "invoices",
        as: {
            invoiceId: "id", issuedDate: ["issuedDate", midnight], dueDate: ["dueDate", midnight],
            taxPercent: ["tax", cents], tax2Percent: ["tax2", cents], discountPercent: ["discount", cents],
        },
        follows: ["discount", "visibleZeroFields", "clientName"],
        all: ({ id, other }) => ({
            invoiceId: id, clientId: other, number: "S-2", currency: "USD", issuedDate: day(-1), dueDate: day(21), note: "IN", subject: "IS",
            taxPercent: 10, tax2Percent: 5, discountPercent: 2.5,
        }),
        but: { required: nothingToChange },
    },
    clockify_invoices_update_status: {
        given: invoice, table: "invoices", as: { invoiceId: "id" },
        all: ({ id }) => ({ invoiceId: id, status: "SENT" }),
        more: { void: ({ id }) => ({ invoiceId: id, status: "VOID" }) },
    },
    clockify_log_work: {
        table: "entries", as: entryInputs,
        all: { start: yesterday("13:00:00"), end: yesterday("14:30:00"), description: "LW", project_id: project.id, task_id: task.id, tag_ids: [tag.id], billable: true },
        more: {
            "by name": { start: yesterday("13:00:00"), end: yesterday("14:30:00"), description: "LW", project: project.name, task: task.name, tag: tag.name, billable: false },
            "a duration": { description: "LW", duration_seconds: 1800 },
            "a duration under its other name": { description: "LW", durationSeconds: 1800 },
            "a time without a zone": { start: `${day(-1)}T09:00:00`, end: `${day(-1)}T10:00:00`, description: "LW" },
        },
        but: {
            required: { refused: /start|end|duration/ },
            "a duration": { stored: lastHalfHour },
            "a duration under its other name": { stored: lastHalfHour },
            "a time without a zone": { refused: /with Z or an offset/ },
        },
    },
    clockify_member_profile_update: {
        table: "memberProfiles", as: { userId: false }, otherwise: { id: me },
        all: { userId: me, weekStart: "TUESDAY", workCapacity: "PT6H", workingDays: ["MONDAY", "TUESDAY"] },
        more: {
            name: { userId: me, name: "New Name" },
            "an image": { userId: me, imageUrl: "https://example.com/a.png" },
            "no image": { userId: me, removeProfileImage: true },
        },
        but: {
            required: { refused: /at least one member profile field/ },
            name: { refused: /No recording changes a profile with name/ },
            "an image": { refused: /No recording changes a profile with imageUrl/ },
            "no image": { refused: /No recording changes a profile with removeProfileImage/ },
        },
    },
    clockify_project_custom_fields_remove: {
        given: async ({ api }) => {
            const field = await aField()({ api });
            await api("PATCH", `/projects/${project.id}/custom-fields/${field.id}`, { status: "VISIBLE", defaultValue: "dv" });
            return field;
        },
        table: "customFields", as: { projectId: false, customFieldId: "id" }, stored: () => ({ projectDefaultValues: [] }), part: true,
        all: ({ id }) => ({ projectId: project.id, customFieldId: id }),
    },
    clockify_project_custom_fields_update: {
        given: aField(), table: "customFields", as: { projectId: false, customFieldId: "id", ...unkept("status", "defaultValue") },
        stored: ({ status, defaultValue }) => ({ projectDefaultValues: [{ projectId: project.id, ...(status && { status }), value: defaultValue }] }),
        all: ({ id }) => ({ projectId: project.id, customFieldId: id, status: "VISIBLE", defaultValue: "dv" }),
        more: { hidden: ({ id }) => ({ projectId: project.id, customFieldId: id, status: "INVISIBLE" }) },
        but: { required: nothingToChange },
    },
    clockify_projects_create: {
        table: "projects", as: { isPublic: "public" },
        all: { name: "Sweep project", clientId: client.id, color: "#FF5722", billable: true, isPublic: true, note: "PN" },
        more: { "flags off": { name: "Sweep project", billable: false, isPublic: false } },
    },
    clockify_projects_delete: {
        given: archive(`/projects/${project.id}`), table: "projects", as: { projectId: "id" }, gone: true,
        all: { projectId: project.id }, also: () => ({ [`tasks/${task.id}`]: GONE }),
    },
    clockify_projects_estimates_update: {
        table: "projects", as: { projectId: "id", ...unkept("timeEstimate", "budgetEstimate", "active") },
        stored: ({ timeEstimate, budgetEstimate, active }) => ({
            ...(timeEstimate && { timeEstimate: { estimate: timeEstimate, type: "MANUAL", active } }),
            ...(budgetEstimate && { budgetEstimate: { estimate: budgetEstimate, type: "MANUAL", active } }),
        }),
        says: { estimate: false },
        all: { projectId: project.id, timeEstimate: "PT10H", active: true },
        more: { budget: { projectId: project.id, budgetEstimate: 100_000, active: true }, off: { projectId: project.id, timeEstimate: "PT10H", active: false } },
        but: {
            required: { refused: /estimate/i },
            off: { given: ({ tool }) => tool("clockify_projects_estimates_update", { projectId: project.id, timeEstimate: "PT10H", active: true }) },
        },
    },
    clockify_projects_memberships_update: {
        table: "projects", as: { projectId: "id", ...unkept("memberships", "userGroups") },
        stored: ({ memberships, userGroups }) => ({ memberships: [...memberships, ...(userGroups?.ids ?? []).map((userId) => ({ userId }))] }),
        all: { projectId: project.id, memberships: [{ userId: me, hourlyRate: { amount: 5000 }, costRate: { amount: 2000 } }] },
        more: { "with a group": { projectId: project.id, memberships: [{ userId: me }], userGroups: { contains: "CONTAINS", ids: [group.id], status: "ALL" } } },
        but: { required: { model: true }, all: { model: true }, "with a group": { model: true } },
    },
    clockify_projects_set_member_rate: {
        table: "projects", as: { ...rateInputs, projectId: "id", userId: false }, stored: rate("memberships.0."),
        all: { projectId: project.id, userId: me, rateKind: "HOURLY", amount: 50.25, since: midnight(day(-3)) },
        more: {
            cost: { projectId: project.id, userId: me, rateKind: "COST", amount: 20.5 },
            "since a plain date": { projectId: project.id, userId: me, rateKind: "HOURLY", amount: 50.25, since: day(-3) },
        },
        but: { required: { model: true }, all: { model: true }, cost: { model: true }, "since a plain date": { model: true } },
    },
    clockify_projects_templates_mark: {
        table: "projects", as: { projectId: "id", isTemplate: "template" }, all: { projectId: project.id, isTemplate: true }, but: { all: { model: true } },
    },
    clockify_projects_update: {
        given: ({ api }) => api("POST", "/clients", { name: "Other client" }),
        table: "projects", as: { projectId: "id", isPublic: "public" }, says: { clientName: false },
        all: ({ id }) => ({ projectId: project.id, name: "Renamed", clientId: id, color: "#FF5722", billable: true, isPublic: true, note: "PN", archived: true }),
        more: { "an empty note": { projectId: project.id, name: "Renamed", note: "" } },
        but: { required: { refused: /at least one project update field/ } },
    },
    clockify_record_expense: {
        table: "expenses",
        as: {
            amount: ["total", cents], date: ["date", midnight], category: ["categoryId", () => category.id], category_id: "categoryId",
            project: ["projectId", () => project.id], project_id: "projectId", task_id: "taskId", user_id: "userId",
        },
        otherwise: { userId: me, date: midnight(day(0)) },
        all: { amount: 19.99, category_id: category.id, project_id: project.id, task_id: task.id, date: day(-1), notes: "EX", billable: true, user_id: colleague },
        more: { "by name": { amount: 19.99, category: category.name, project: project.name } },
        but: { required: { refused: /categor/ } },
    },
    clockify_request_time_off: {
        given: leavePolicies, table: "timeOffRequests",
        as: { policy: ["policyId", () => policy.id], policy_id: "policyId", ...unkept("start", "end", "days", "half_day", "half_day_period") },
        otherwise: { userId: me },
        all: { policy: policy.name, start: day(12), days: 2, note: "TN" },
        more: {
            "half a day": { policy_id: policy.id, start: day(12), days: 1, half_day: true, half_day_period: "SECOND_HALF" },
            hours: { policy_id: hourPolicy, start: `${day(12)}T15:00:00Z`, end: `${day(12)}T18:00:00Z` },
        },
        stored: twoDays,
        but: {
            required: { refused: /provide either `end`/ },
            "half a day": { stored: () => ({ timeOffPeriod: { halfDay: true, halfDayPeriod: "SECOND_HALF" }, "timeOffPeriod.period.start": onDay(day(12)) }) },
            hours: { stored: ({ start, end }) => ({ "timeOffPeriod.period": { start, end } }) },
        },
    },
    clockify_schedule_work: {
        table: "assignments",
        as: {
            user: ["userId", () => colleague], user_id: "userId", project: ["projectId", () => project.id], project_id: "projectId", task: ["taskId", () => task.id],
            task_id: "taskId", start: "period.start", end: "period.end", hours_per_day: "hoursPerDay", include_non_working_days: "includeNonWorkingDays",
        },
        all: {
            ...scheduled, user_id: me, project_id: project.id, hours_per_day: 4.5, task_id: task.id, note: "SN", billable: true, include_non_working_days: true,
        },
        more: { "by name": { ...scheduled, user: seeded.otherUser.name, project: project.name, task: task.name, hours_per_day: 4 } },
        but: { required: { refused: /user|project/ } },
    },
    clockify_scheduling_assignments_create: {
        table: "assignments", as: { start: "period.start", end: "period.end" },
        all: {
            ...scheduled, userId: me, projectId: project.id, hoursPerDay: 4.5, taskId: task.id, note: "SN", billable: true, includeNonWorkingDays: true, published: true,
        },
    },
    clockify_scheduling_assignments_delete: {
        given: anAssignment, table: "assignments", as: { assignmentId: "id", seriesUpdateOption: false }, gone: true,
        all: ({ id }) => ({ assignmentId: id, seriesUpdateOption: "ALL" }),
    },
    clockify_scheduling_assignments_update: {
        given: anAssignment, table: "assignments", as: { assignmentId: "id", start: "period.start", end: "period.end", seriesUpdateOption: false },
        all: ({ id }) => ({
            assignmentId: id, start: midnight(day(5)), end: midnight(day(7)), hoursPerDay: 6, taskId: task.id, note: "SN", billable: true,
            includeNonWorkingDays: true, seriesUpdateOption: "ALL",
        }),
        more: {
            "another person": ({ id }) => ({ assignmentId: id, ...scheduled, userId: colleague }),
            "another project": ({ id }) => ({ assignmentId: id, ...scheduled, projectId: otherProject.id }),
        },
        but: {
            required: { warns: /includeNonWorkingDays/, stored: () => ({ includeNonWorkingDays: false, excludeDays: [{ date: midnight(day(7)), type: "WEEKEND" }] }) },
            "another person": { refused: /cannot reassign the user or project/ },
            "another project": { refused: /cannot reassign the user or project/ },
        },
    },
    clockify_scheduling_copy: {
        given: anAssignment, table: "assignments", as: { ...unkept("assignmentId", "seriesUpdateOption") }, otherwise: { hoursPerDay: 4, projectId: project.id },
        all: ({ id }) => ({ assignmentId: id, userId: colleague, seriesUpdateOption: "THIS_ONE" }),
    },
    clockify_scheduling_publish: {
        given: anAssignment, table: "assignments", id: (sent, { id }) => id,
        as: { ...unkept("start", "end", "notifyUsers", "search", "extra") }, otherwise: { published: true },
        all: { start: midnight(day(4)), end: midnight(day(8)), notifyUsers: false, search: "", extra: { viewType: "ALL" } },
    },
    clockify_setup_webhook: {
        table: "webhooks", as: { event: "webhookEvent", webhook_event: "webhookEvent" },
        all: { name: "Hook", url: "https://example.com/a", event: "NEW_PROJECT" },
        more: { "the event under its other name": { name: "Hook", url: "https://example.com/a", webhook_event: "NEW_TIME_ENTRY" } },
        but: { required: { refused: /event/ } },
    },
    clockify_shared_reports_create: {
        table: "sharedReports", as: { public: "isPublic", filter: keptFilter }, all: { name: "Sweep report", type: "SUMMARY", public: true, filter: summary },
        more: { detailed: { name: "Sweep report", type: "DETAILED", filter: reportFilter({ detailedFilter: { page: 1, pageSize: 50 } }) } },
    },
    clockify_shared_reports_delete: {
        given: aSharedReport, table: "sharedReports", as: { shared_report_id: "id" }, gone: true, all: ({ id }) => ({ shared_report_id: id }),
    },
    clockify_shared_reports_update: {
        // The first update writes empty lists into the record, and "ABSOLUTE" as the kind of the date range (live-link-parts.json row 17).
        given: aSharedReport, table: "sharedReports", follows: ["visibleToUsers", "visibleToUserGroups"], otherwise: { "filter.dateRangeType": "ABSOLUTE" },
        as: { shared_report_id: "id", public: "isPublic", filter: keptFilter, fixed_date: "fixedDate", visible_to_users: "visibleToUsers", visible_to_user_groups: "visibleToUserGroups" },
        all: ({ id }) => ({
            shared_report_id: id, name: "Second", type: "SUMMARY", public: false, filter: summary, fixed_date: true, visible_to_users: [me], visible_to_user_groups: [group.id],
        }),
        more: { public: ({ id }) => ({ shared_report_id: id, name: "Second", public: true }) },
        but: { required: nothingToChange },
    },
    clockify_start_work: {
        table: "entries", as: entryInputs, otherwise: { "timeInterval.start": now, "timeInterval.end": null },
        all: { start: minutesAgo(10), description: "SW", project_id: project.id, task_id: task.id, tag_ids: [tag.id], billable: true },
        more: { "by name": { description: "SW", project: project.name, task: task.name, tag: tag.name } },
    },
    clockify_stop_work: {
        given: runningTimer, table: "entries", id: (sent, { id }) => id, as: entryInputs, otherwise: { "timeInterval.end": now }, follows: entryTime,
        all: { end: minutesAgo(10), project: project.name, task: task.name, tag: tag.name, description: "stopped" },
    },
    clockify_switch_work: {
        given: runningTimer, table: "entries", as: entryInputs, otherwise: { "timeInterval.start": now, "timeInterval.end": null }, follows: entryTime,
        also: ({ start = now }, { id }) => ({ [`entries/${id}`]: { "timeInterval.end": start } }),
        all: { start: minutesAgo(10), description: "next", project_id: project.id, task_id: task.id, tag_ids: [tag.id], billable: true },
        more: { "by name": { description: "next", project: project.name, task: task.name, tag: tag.name } },
    },
    clockify_tags_create: { table: "tags", all: { name: "Sweep tag" } },
    clockify_tags_delete: { given: archive(`/tags/${tag.id}`, { name: tag.name }), table: "tags", as: { tagId: "id" }, gone: true, all: { tagId: tag.id } },
    clockify_tags_update: { table: "tags", as: { tagId: "id" }, all: { tagId: tag.id, name: "Renamed", archived: true }, but: { required: nothingToChange } },
    clockify_tasks_create: { table: "tasks", all: { projectId: project.id, name: "Sweep task", estimate: "PT2H", assigneeIds: [me] } },
    clockify_tasks_delete: {
        given: ({ api }) => api("PUT", `/projects/${project.id}/tasks/${task.id}`, { name: task.name, status: "DONE" }),
        table: "tasks", as: { taskId: "id" }, gone: true, all: { projectId: project.id, taskId: task.id },
    },
    clockify_tasks_set_rate: {
        table: "tasks", as: { ...rateInputs, taskId: "id" }, stored: rate(""),
        all: { projectId: project.id, taskId: task.id, rateKind: "HOURLY", amount: 33.4, since: midnight(day(-3)) },
        more: {
            cost: { projectId: project.id, taskId: task.id, rateKind: "COST", amount: 12.3 },
            "since a plain date": { projectId: project.id, taskId: task.id, rateKind: "HOURLY", amount: 33.4, since: day(-3) },
        },
    },
    clockify_tasks_update: {
        table: "tasks", as: { taskId: "id" }, follows: ["assigneeId"],
        all: { projectId: project.id, taskId: task.id, name: "Renamed", billable: true, estimate: "PT3H", status: "DONE", assigneeIds: [me] },
        // The workspace setting taskBillableEnabled is off, so the task follows its project.
        but: { required: { refused: /no-op/ }, all: { warns: /billable/, stored: () => ({ billable: false }) } },
    },
    clockify_time_off_balance_assignments_create: {
        table: "balanceAssignments", as: { userIds: ["userId", ([id]) => id], ...unkept("note", "start", "end") },
        all: { policyId: policy.id, userIds: [me], balance: 4, note: "BA" },
        more: { "for a period": { policyId: policy.id, userIds: [me], balance: 4, note: "BA", start: day(0), end: day(30) } },
        but: { "for a period": { refused: /Date range must be null/ } },
    },
    clockify_time_off_balance_assignments_delete: {
        given: aBalance, table: "balanceAssignments", as: { balanceAssignmentId: "id" }, gone: true,
        all: ({ id }) => ({ balanceAssignmentId: id, policyId: policy.id, userId: me, note: "del" }),
    },
    clockify_time_off_balance_assignments_update: {
        given: aBalance, table: "balanceAssignments", as: { balanceAssignmentId: "id", ...unkept("balanceChange", "note", "start", "end") },
        stored: ({ balanceChange }) => ({ balance: 4 + balanceChange }), follows: ["accrued"], says: { updated: false, balanceChange: false },
        all: ({ id }) => ({ balanceAssignmentId: id, policyId: policy.id, userId: me, balanceChange: -1, note: "less" }),
        more: { "for a period": ({ id }) => ({ balanceAssignmentId: id, policyId: policy.id, userId: me, balanceChange: -1, note: "less", start: day(0), end: day(30) }) },
        but: { "for a period": { refused: /Date range must be null/ } },
    },
    clockify_time_off_balances_update: {
        table: "balanceAssignments", as: { userIds: ["userId", ([id]) => id], value: "balance", note: false },
        all: { policyId: policy.id, userIds: [me], value: 3, note: "BN" },
    },
    clockify_time_off_policies_archive: {
        // The seeded policy is for everyone, so each answer lists everyone.
        table: "policies", as: { policyId: "id" }, says: { userIds: false, userGroupIds: false }, all: { policyId: policy.id, archived: true },
    },
    clockify_time_off_policies_create: {
        table: "policies", as: { negativeBalanceAllowed: "allowNegativeBalance", requiresApproval: "approve.requiresApproval" },
        all: { name: "Pol", timeUnit: "HOURS", negativeBalanceAllowed: true, requiresApproval: true, userIds: [me], userGroupIds: [group.id] },
        more: { "without approval": { name: "Pol", timeUnit: "DAYS", requiresApproval: false, negativeBalanceAllowed: false, userIds: [me] } },
        but: { required: { refused: /400/ } },
    },
    clockify_time_off_policies_update: {
        table: "policies", as: { policyId: "id", negativeBalanceAllowed: "allowNegativeBalance" },
        stored: ({ userIds = [], userGroupIds = [] }) => ({ everyoneIncludingNew: false, userIds, userGroupIds }),
        all: { policyId: policy.id, hasExpiration: false, name: "Renamed", negativeBalanceAllowed: false, userIds: [me], userGroupIds: [group.id] },
        more: {
            "for one person now": { policyId: policy.id, hasExpiration: false, userIds: [me] },
            "for one group now": { policyId: policy.id, hasExpiration: false, userGroupIds: [group.id] },
        },
        but: {
            // It stays for everyone. The update sends the lists that it read, and those name everyone.
            required: { stored: () => ({ everyoneIncludingNew: true }), follows: ["userIds", "userGroupIds"], says: { userIds: false, userGroupIds: false } },
        },
    },
    clockify_time_off_requests_create_for_user: {
        given: leavePolicies, table: "timeOffRequests", as: { ...unkept("start", "end", "days") },
        // The colleague's account is in UTC.
        stored: () => ({ "timeOffPeriod.period": { start: midnight(day(12)), end: `${day(13)}T23:59:59Z` } }),
        all: { policyId: policy.id, userId: colleague, start: day(12), days: 2, note: "TN" },
        more: { hours: { policyId: hourPolicy, userId: colleague, start: `${day(12)}T15:00:00Z`, end: `${day(12)}T18:00:00Z`, note: "TN" } },
        but: { required: { refused: /days|end/ }, hours: { stored: ({ start, end }) => ({ "timeOffPeriod.period": { start, end } }) } },
    },
    clockify_time_off_requests_delete: {
        table: "timeOffRequests", as: { requestId: "id" }, gone: true, all: { policyId: policy.id, requestId: seeded.otherTimeOffRequestId },
    },
    clockify_time_off_requests_submit: {
        given: leavePolicies, table: "timeOffRequests", as: { ...unkept("start", "end", "days", "isHalfDay", "halfDayPeriod") }, otherwise: { userId: me },
        stored: twoDays,
        all: { policyId: policy.id, start: day(12), days: 2, note: "TN" },
        more: {
            "half a day": { policyId: policy.id, start: day(12), days: 1, isHalfDay: true, halfDayPeriod: "FIRST_HALF" },
            hours: { policyId: hourPolicy, start: `${day(12)}T15:00:00Z`, end: `${day(12)}T18:00:00Z` },
            "hours with an offset": { policyId: hourPolicy, start: `${day(12)}T15:00:00+02:00`, end: `${day(12)}T18:00:00+02:00` },
        },
        but: {
            required: { refused: /days|end/ },
            "half a day": { stored: () => ({ timeOffPeriod: { halfDay: true, halfDayPeriod: "FIRST_HALF" }, "timeOffPeriod.period.start": onDay(day(12)) }) },
            hours: { stored: ({ start, end }) => ({ "timeOffPeriod.period": { start, end } }) },
            "hours with an offset": { stored: ({ start, end }) => ({ "timeOffPeriod.period": { start, end } }) },
        },
    },
    clockify_time_off_requests_update_status: {
        table: "timeOffRequests", as: { requestId: "id", statusType: "status.statusType", note: "status.note" }, follows: ["status"],
        all: { policyId: policy.id, requestId: seeded.otherTimeOffRequestId, statusType: "REJECTED", note: "no" },
        more: { approved: { policyId: policy.id, requestId: seeded.otherTimeOffRequestId, statusType: "APPROVED" } },
    },
    clockify_timer_start: {
        table: "entries", as: entryInputs, otherwise: { "timeInterval.start": now, "timeInterval.end": null },
        all: { description: "TS", projectId: project.id, taskId: task.id, tagIds: [tag.id], billable: true },
    },
    clockify_timer_stop: { given: runningTimer, table: "entries", id: (sent, { id }) => id, otherwise: { "timeInterval.end": now }, follows: entryTime, all: {} },
    clockify_tools_write: {
        table: "tags", as: { tool: false, arguments: ["name", ({ name }) => name] },
        all: { tool: "clockify_tags_create", arguments: { name: "Sweep tag" } },
        but: { required: { refused: /name/ } },
    },
    clockify_users_grant_role: {
        table: "users", as: { userId: "id", ...unkept("role", "entityId", "sourceType") },
        says: { name: false, source: false, type: false }, // the answer describes the role beside the ID of its group or project
        stored: ({ role, entityId }) => ({ roles: [{ role, entities: [{ id: entityId }] }] }),
        required: { userId: colleague, role: "PROJECT_MANAGER", entityId: project.id },
        all: { userId: colleague, role: "TEAM_MANAGER", entityId: group.id, sourceType: "USER_GROUP" },
    },
    clockify_users_invite: {
        table: "users", all: { email: "new@example.com", sendEmail: false },
        but: { required: { refused: /no recorded case/ }, all: { refused: /no recorded case/ } },
    },
    clockify_users_revoke_role: {
        given: ({ api }) => api("POST", `/users/${colleague}/roles`, { role: "TEAM_MANAGER", entityId: group.id, sourceType: "USER_GROUP" }),
        table: "users", as: { userId: "id", ...unkept("role", "entityId", "sourceType") }, stored: () => ({ roles: [] }),
        all: { userId: colleague, role: "TEAM_MANAGER", entityId: group.id, sourceType: "USER_GROUP" },
    },
    clockify_users_set_member_rate: {
        table: "users", as: { ...rateInputs, userId: "id" }, stored: rate("memberships.0."),
        all: { userId: colleague, rateKind: "HOURLY", amount: 50.25, since: midnight(day(-3)) },
        more: { cost: { userId: colleague, rateKind: "COST", amount: 20.5 }, "since a plain date": { userId: colleague, rateKind: "HOURLY", amount: 50.25, since: day(-3) } },
    },
    clockify_users_set_status: { table: "users", as: { userId: "id", status: "memberships.0.membershipStatus" }, all: { userId: colleague, status: "INACTIVE" } },
    clockify_webhooks_create: {
        table: "webhooks", all: { ...hook, webhookEvent: "NEW_TIME_ENTRY", triggerSourceType: "PROJECT_ID", triggerSource: [project.id] },
    },
    clockify_webhooks_delete: { given: aWebhook, table: "webhooks", as: { webhookId: "id" }, gone: true, all: ({ id }) => ({ webhookId: id }) },
    clockify_webhooks_update: {
        given: aWebhook, table: "webhooks", as: { webhookId: "id" },
        all: ({ id }) => ({
            webhookId: id, name: "Hook2", url: "https://example.com/b", webhookEvent: "NEW_TIME_ENTRY", triggerSourceType: "PROJECT_ID", triggerSource: [project.id],
        }),
        but: { required: nothingToChange },
    },
};

/** The names and inputs of the writing tools, as a client sees them. No tool runs, so nothing listens there. */
const listed = await withMcpClient({ baseUrl: "http://127.0.0.1:9/api/v1", workspaceId: "000000000000000000000001" }, async (mcp) => {
    const tools = [];
    let cursor;
    do {
        const page = await mcp.listTools(cursor ? { cursor } : {});
        tools.push(...page.tools);
        cursor = page.nextCursor;
    } while (cursor);
    return tools.filter((tool) => !tool.annotations?.readOnlyHint);
});
const guarded = new Set(listed.filter((tool) => tool.inputSchema.properties?.dry_run).map((tool) => tool.name));

async function send(world, name, args) {
    const { outcomeClass, data, raw } = await (guarded.has(name) ? driveMcpGuarded : driveMcp)(world, name, args);
    return { ok: outcomeClass === "ok", body: data ?? raw };
}

sweep(rows, new Map(listed.map(({ name, inputSchema }) => [name, {
    required: inputSchema.required ?? [],
    inputs: Object.keys(inputSchema.properties ?? {}).filter((input) => !["dry_run", "confirm_token"].includes(input)),
    callWith: (world) => ({
        call: (sent) => send(world, name, sent),
        tool: async (tool, args) => {
            const { ok, body } = await send(world, tool, args);
            if (!ok) throw new Error(`${tool}: ${JSON.stringify(body)}`);
            return body;
        },
    }),
}])));
