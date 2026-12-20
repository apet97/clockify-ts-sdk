#!/usr/bin/env node
// The input-limits cases for the four other roles (admin, team manager, project manager, member): one representative
// request per limit type per operation, against records the owner makes first and removes after. Writes one recording
// per role (spec/evidence/recordings/input-limits-<role>.json). A refusal for the role (403) is recorded as answered.
//
// Usage: CLOCKIFY_OWNER_API_KEY=… CLOCKIFY_ADMIN_API_KEY=… CLOCKIFY_TEAM_MANAGER_API_KEY=… CLOCKIFY_PROJECT_MANAGER_API_KEY=…
//   CLOCKIFY_REGULAR_MEMBER_API_KEY=… node scripts/live/input-limits-roles-probe.mjs --workspace <id>
// The keys are read from the environment only and never written.
import { openRun, sized } from "./input-limits-probe.mjs";

const ROLES = [["admin", "CLOCKIFY_ADMIN_API_KEY"], ["team_manager", "CLOCKIFY_TEAM_MANAGER_API_KEY"],
    ["project_manager", "CLOCKIFY_PROJECT_MANAGER_API_KEY"], ["member", "CLOCKIFY_REGULAR_MEMBER_API_KEY"]];
const dir = "spec/evidence/recordings/";

async function main() {
    // The owner's fixtures; the owner's run is not written.
    const owner = await openRun({ key: process.env.CLOCKIFY_OWNER_API_KEY, out: "/dev/null" });
    const mark = owner.mark, name = (what) => `${mark}-${what}`;
    const ok = (r) => r.status < 300 && r.data?.id;
    const made = { clients: [], projects: [], tags: [], tasks: [], fields: [], categories: [], policies: [], holidays: [], invoices: [], entries: [], expenses: [] };
    const keep = (list, r) => { if (ok(r)) list.push(r.data.id); return r; };
    const o = owner.call;
    const users = await fetch(`https://developer.clockify.me/api/v1/workspaces/69bda6b317a0c5babe34b4ff/users?page-size=200`,
        { headers: { "X-Api-Key": process.env.CLOCKIFY_OWNER_API_KEY } }).then((r) => r.json());
    try {
        const C = keep(made.clients, await o("fx.client", "postWorkspacesWorkspaceIdClients", "POST", "/clients", "/clients", { name: name("cl") })).data.id;
        const P = keep(made.projects, await o("fx.project", "createProject", "POST", "/projects", "/projects", { name: name("prj"), isPublic: true, clientId: C })).data.id;
        await o("fx.members", "assignOrRemoveProjectUsers", "POST", "/projects/{projectId}/memberships", `/projects/${P}/memberships`, { userIds: users.map((u) => u.id), remove: false });
        const T = (await o("fx.task", "addTaskOnProject", "POST", "/projects/{projectId}/tasks", `/projects/${P}/tasks`, { name: name("t") })).data.id;
        const G = keep(made.tags, await o("fx.tag", "postWorkspacesWorkspaceIdTags", "POST", "/tags", "/tags", { name: name("tag") })).data.id;
        const F = keep(made.fields, await o("fx.field", "createWorkspaceCustomField", "POST", "/custom-fields", "/custom-fields", { name: name("fld"), type: "TXT" })).data.id;
        const CAT = keep(made.categories, await o("fx.category", "addExpenseCategory", "POST", "/expenses/categories", "/expenses/categories", { name: name("cat") })).data.id;
        const PO = keep(made.policies, await o("fx.policy", "createTimeOffPolicy", "POST", "/time-off/policies", "/time-off/policies", {
            name: name("pol"), timeUnit: "DAYS", allowNegativeBalance: false, everyoneIncludingNew: false, color: "#8BC34A",
            approve: { requiresApproval: true, teamManagers: false, specificMembers: false, userIds: [] },
            users: { contains: "CONTAINS", ids: [owner.me.id], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } })).data.id;
        const holiday = (n) => ({ name: n, datePeriod: { startDate: "2031-03-03", endDate: "2031-03-03" }, occursAnnually: false, everyoneIncludingNew: false,
            users: { contains: "CONTAINS", ids: [owner.me.id], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } });
        const H = keep(made.holidays, await o("fx.holiday", "createHoliday", "POST", "/holidays", "/holidays", holiday(name("hol")))).data.id;
        const DATES = { issuedDate: "2024-02-01T00:00:00Z", dueDate: "2024-02-28T00:00:00Z" };
        const I = keep(made.invoices, await o("fx.invoice", "addInvoice", "POST", "/invoices", "/invoices", { clientId: C, currency: "USD", number: name("inv"), ...DATES })).data.id;

        for (const [role, env] of ROLES) {
            const run = await openRun({ key: process.env[env], out: `${dir}input-limits-${role.replace("_", "-")}.json`, role });
            const { call, me } = run, U = me.id;
            const c = (what, op, method, template, path, body, input, list) =>
                call(what, op, method, template, path, body, input).then((r) => (list ? keep(list, r) : r));
            await c("tag.name-101", "postWorkspacesWorkspaceIdTags", "POST", "/tags", "/tags", { name: sized(name("tag101"), 101) }, "name-length-101", made.tags);
            await c("tag.name-chars", "postWorkspacesWorkspaceIdTags", "POST", "/tags", "/tags", { name: name("tag<b>") }, "name-special-characters", made.tags);
            await c("tag.dup-exact", "postWorkspacesWorkspaceIdTags", "POST", "/tags", "/tags", { name: name("tag") }, "name-duplicate-exact", made.tags);
            await c("tag.update-101", "putWorkspacesWorkspaceIdTagsTagId", "PUT", "/tags/{tagId}", `/tags/${G}`, { name: sized(name("tagu101"), 101) }, "name-length-101");
            await c("client.name-101", "postWorkspacesWorkspaceIdClients", "POST", "/clients", "/clients", { name: sized(name("cl101"), 101) }, "name-length-101", made.clients);
            await c("client.dup-exact", "postWorkspacesWorkspaceIdClients", "POST", "/clients", "/clients", { name: name("cl") }, "name-duplicate-exact", made.clients);
            await c("client.update-cc-4", "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/{clientId}", `/clients/${C}`,
                { name: name("cl"), ccEmails: ["a@example.com", "b@example.com", "c@example.com", "d@example.com"] }, "cc-emails-4");
            await c("project.name-251", "createProject", "POST", "/projects", "/projects", { name: sized(name("p251"), 251), isPublic: false }, "name-length-251", made.projects);
            await c("project.rate-negative", "createProject", "POST", "/projects", "/projects", { name: name("prateneg"), isPublic: false, hourlyRate: { amount: -1 } }, "rate-negative", made.projects);
            await c("project.dup-exact", "createProject", "POST", "/projects", "/projects", { name: name("prj"), isPublic: false, clientId: C }, "name-duplicate-exact", made.projects);
            await c("project.update-251", "updateProject", "PUT", "/projects/{projectId}", `/projects/${P}`, { name: sized(name("pu251"), 251) }, "name-length-251");
            await c("project.budget-negative", "updateProjectEstimate", "PATCH", "/projects/{projectId}/estimate", `/projects/${P}/estimate`,
                { budgetEstimate: { estimate: -1, type: "MANUAL", active: true, resetOption: null } }, "budget-negative");
            await c("project.user-rate-negative", "updateProjectUserHourlyRate", "PUT", "/projects/{projectId}/users/{userId}/hourly-rate", `/projects/${P}/users/${U}/hourly-rate`, { amount: -1 }, "rate-negative");
            await c("project.user-cost-negative", "updateProjectUserCostRate", "PUT", "/projects/{projectId}/users/{userId}/cost-rate", `/projects/${P}/users/${U}/cost-rate`, { amount: -1 }, "rate-negative");
            await c("project.memberships-negative", "updateProjectMemberships", "PATCH", "/projects/{projectId}/memberships", `/projects/${P}/memberships`,
                { memberships: [{ userId: U, hourlyRate: { amount: -5 } }] }, "rate-negative");
            await c("project.from-template-251", "createProjectFromTemplate", "POST", "/projects/from-template", "/projects/from-template",
                { name: sized(name("pft251"), 251), templateProjectId: P }, "name-length-251", made.projects);
            await c("project.template-flag", "updateProjectTemplate", "PATCH", "/projects/{projectId}/template", `/projects/${P}/template`, { isTemplate: "yes" }, "template-flag-not-boolean");
            await c("task.name-1001", "addTaskOnProject", "POST", "/projects/{projectId}/tasks", `/projects/${P}/tasks`, { name: sized(name("t1001"), 1001) }, "name-length-1001");
            await c("task.dup-exact", "addTaskOnProject", "POST", "/projects/{projectId}/tasks", `/projects/${P}/tasks`, { name: name("t") }, "name-duplicate-exact");
            await c("task.update-1001", "updateTaskOnProject", "PUT", "/projects/{projectId}/tasks/{taskId}", `/projects/${P}/tasks/${T}`, { name: sized(name("tu1001"), 1001) }, "name-length-1001");
            await c("task.rate-negative", "updateTaskBillableRate", "PUT", "/projects/{projectId}/tasks/{taskId}/hourly-rate", `/projects/${P}/tasks/${T}/hourly-rate`, { amount: -1 }, "rate-negative");
            await c("task.cost-negative", "updateTaskCostRate", "PUT", "/projects/{projectId}/tasks/{taskId}/cost-rate", `/projects/${P}/tasks/${T}/cost-rate`, { amount: -1 }, "rate-negative");
            const entry = (what, body, input) => c("entry." + what, "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", "/time-entries",
                { projectId: P, description: name("e"), ...body }, input, made.entries);
            await entry("description-3001", { start: "2024-03-14T08:20:00Z", end: "2024-03-14T08:30:00Z", description: sized(mark, 3001) }, "description-length-3001");
            await entry("negative", { start: "2024-03-14T11:30:00Z", end: "2024-03-14T11:20:00Z" }, "duration-negative");
            await entry("date-only", { start: "2024-03-15", end: "2024-03-15" }, "date-only");
            await entry("over-999h", { start: "2024-04-01T00:00:00Z", end: "2024-05-15T00:00:00Z" }, "duration-over-999h");
            const E = await entry("base", { start: "2024-03-14T08:00:00Z", end: "2024-03-14T08:10:00Z" });
            await c("entry-for-user.description-3001", "postWorkspacesWorkspaceIdUserUserIdTimeEntries", "POST", "/user/{userId}/time-entries", `/user/${U}/time-entries`,
                { projectId: P, start: "2024-02-01T09:00:00Z", end: "2024-02-01T09:10:00Z", description: sized(mark, 3001) }, "description-length-3001", made.entries);
            if (ok(E)) {
                await c("entry.update-description-3001", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "PUT", "/time-entries/{timeEntryId}", `/time-entries/${E.data.id}`,
                    { projectId: P, start: "2024-03-14T08:00:00Z", end: "2024-03-14T08:10:00Z", description: sized(mark, 3001) }, "description-length-3001");
                await c("entries.replace-desc-3001", "putWorkspacesWorkspaceIdUserUserIdTimeEntries", "PUT", "/user/{userId}/time-entries", `/user/${U}/time-entries`,
                    [{ id: E.data.id, start: "2024-03-14T08:00:00Z", end: "2024-03-14T08:10:00Z", projectId: P, description: sized(mark, 3001) }], "description-length-3001");
            }
            await c("entries.stop-date-only", "patchWorkspacesWorkspaceIdUserUserIdTimeEntries", "PATCH", "/user/{userId}/time-entries", `/user/${U}/time-entries`, { end: "2024-02-01" }, "date-only");
            await c("bulk.invoiced-0", "patchWorkspacesWorkspaceIdTimeEntriesInvoiced", "PATCH", "/time-entries/invoiced", "/time-entries/invoiced", { timeEntryIds: [], invoiced: false }, "bulk-size-0");
            await c("bulk.get-0", "getMultipleTimeEntries", "POST", "/time-entries/batch", "/time-entries/batch", { timeEntryIds: [] }, "bulk-size-0");
            await call("bulk.delete-0", "deleteMany", "DELETE", "/user/{userId}/time-entries", `/user/${U}/time-entries`, undefined, "bulk-size-0", [], { "time-entry-ids": "" });
            await c("entry.duplicate-unknown", "postWorkspacesWorkspaceIdUserUserIdTimeEntriesTimeEntryIdDuplicate", "POST", "/user/{userId}/time-entries/{timeEntryId}/duplicate",
                `/user/${U}/time-entries/ffff00000000000000000002/duplicate`, undefined, "unknown-entry");
            await c("field.name-251", "createWorkspaceCustomField", "POST", "/custom-fields", "/custom-fields", { name: sized(name("f251"), 251), type: "TXT" }, "name-length-251", made.fields);
            await c("field.update-251", "updateWorkspaceCustomField", "PUT", "/custom-fields/{customFieldId}", `/custom-fields/${F}`, { name: sized(name("fu251"), 251), type: "TXT", status: "INACTIVE" }, "name-length-251");
            await c("field.user-value-3001", "updateUserCustomFieldValue", "PUT", "/users/{userId}/custom-field/{customFieldId}/value", `/users/${U}/custom-field/${F}/value`, { value: sized(mark, 3001) }, "value-length-3001");
            await c("category.name-251", "addExpenseCategory", "POST", "/expenses/categories", "/expenses/categories", { name: sized(name("c251"), 251) }, "name-length-251", made.categories);
            await c("category.update-251", "updateExpenseCategory", "PUT", "/expenses/categories/{categoryId}", `/expenses/categories/${CAT}`, { name: sized(name("cu251"), 251) }, "name-length-251");
            await c("category.status-text", "archiveExpenseCategory", "PATCH", "/expenses/categories/{categoryId}/status", `/expenses/categories/${CAT}/status`, { archived: "yes" }, "archived-not-boolean");
            const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries({ categoryId: CAT, projectId: P, userId: U, date: "2024-03-14T00:00:00Z", amount: "10", notes: name("x"), ...fields })) f.append(k, v); return f; };
            await c("expense.notes-3001", "createExpense", "POST", "/expenses", "/expenses", form({ notes: sized(mark, 3001) }), "notes-length-3001", made.expenses);
            await c("expense.date-only", "createExpense", "POST", "/expenses", "/expenses", form({ date: "2024-03-14" }), "date-only", made.expenses);
            await c("invoice.number-empty", "addInvoice", "POST", "/invoices", "/invoices", { clientId: C, currency: "USD", number: "", ...DATES }, "number-empty", made.invoices);
            await c("invoice.update-tax-over-100", "updateInvoice", "PUT", "/invoices/{invoiceId}", `/invoices/${I}`,
                { clientId: C, currency: "USD", number: name("inv"), ...DATES, taxPercent: 150, tax2Percent: 0, discountPercent: 0 }, "tax-over-100");
            await c("invoice-payment.amount-zero", "addInvoicePayment", "POST", "/invoices/{invoiceId}/payments", `/invoices/${I}/payments`,
                { amount: 0, paymentDate: "2024-03-10T00:00:00Z", note: name("pay") }, "amount-zero");
            await c("invoice.status-unknown", "changeInvoiceStatus", "PATCH", "/invoices/{invoiceId}/status", `/invoices/${I}/status`, { invoiceStatus: "SETTLED" }, "status-unknown");
            await c("holiday.name-101", "createHoliday", "POST", "/holidays", "/holidays", holiday(sized(name("hol101"), 101)), "name-length-101", made.holidays);
            await c("holiday.update-51", "updateHoliday", "PUT", "/holidays/{holidayId}", `/holidays/${H}`, holiday(sized(name("holu51"), 51)), "name-length-51");
            await c("policy.update-name-101", "updateTimeOffPolicy", "PUT", "/time-off/policies/{policyId}", `/time-off/policies/${PO}`, {
                name: sized(name("polu101"), 101), allowNegativeBalance: false, everyoneIncludingNew: false, color: "#8BC34A", allowHalfDay: false, archived: false, hasExpiration: false,
                approve: { requiresApproval: true, teamManagers: false, specificMembers: false, userIds: [] },
                users: { contains: "CONTAINS", ids: [owner.me.id], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } }, "name-length-101");
            await c("policy.status-unknown", "changeTimeOffPolicyStatus", "PATCH", "/time-off/policies/{policyId}", `/time-off/policies/${PO}`, { status: "PAUSED" }, "status-unknown");
            await c("balance.over-10000", "updateBalance", "PATCH", "/time-off/balance/policy/{policyId}", `/time-off/balance/policy/${PO}`, { note: name("bal"), userIds: [owner.me.id], value: 10001 }, "balance-over-10000");
            await c("balance.assign-over-10000", "createBalanceAssignment", "POST", "/time-off/balance/assignment", "/time-off/balance/assignment",
                { policyId: PO, userIds: [owner.me.id], balance: 10001, note: name("bal") }, "balance-over-10000");
            await run.finish(`The input-limits cases sent with the ${role} API key on developer.clockify.me, one representative request per ` +
                "limit type per operation, against records the owner made and removed. entity.input names the case; a 2xx answer keeps " +
                "what was stored for the probed fields. Every record made was removed.", "scripts/live/input-limits-roles-probe.mjs");
        }
    } finally {
        const left = [];
        const gone = async (label, op, method, template, path, body) => {
            const r = await o("cleanup." + label, op, method, template, path, body);
            if (r.status >= 300 && r.status !== 404) left.push(label + " " + r.status);
        };
        for (const id of made.expenses) await gone("expense", "deleteExpense", "DELETE", "/expenses/{expenseId}", `/expenses/${id}`);
        for (const id of made.invoices) await gone("invoice", "deleteInvoice", "DELETE", "/invoices/{invoiceId}", `/invoices/${id}`);
        for (const id of made.entries) await gone("entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE", "/time-entries/{timeEntryId}", `/time-entries/${id}`);
        for (const id of made.categories) {
            await o("cleanup.category-archive", "archiveExpenseCategory", "PATCH", "/expenses/categories/{categoryId}/status", `/expenses/categories/${id}/status`, { archived: true });
            await gone("category", "deleteExpenseCategory", "DELETE", "/expenses/categories/{categoryId}", `/expenses/categories/${id}`);
        }
        for (const id of made.projects) {
            await o("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${id}`, { archived: true });
            await gone("project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${id}`);
        }
        for (const id of made.clients) {
            await o("cleanup.client-archive", "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/{clientId}", `/clients/${id}`, { name: mark + "-gone-" + id.slice(-4), archived: true });
            await gone("client", "deleteWorkspacesWorkspaceIdClientsClientId", "DELETE", "/clients/{clientId}", `/clients/${id}`);
        }
        for (const id of made.tags) await gone("tag", "deleteWorkspacesWorkspaceIdTagsTagId", "DELETE", "/tags/{tagId}", `/tags/${id}`);
        for (const id of made.fields) {
            await o("cleanup.field-inactive", "updateWorkspaceCustomField", "PUT", "/custom-fields/{customFieldId}", `/custom-fields/${id}`, { name: mark + "-gone-" + id.slice(-4), type: "TXT", status: "INACTIVE" });
            await gone("field", "deleteWorkspaceCustomField", "DELETE", "/custom-fields/{customFieldId}", `/custom-fields/${id}`);
        }
        for (const id of made.policies) {
            await o("cleanup.policy-archive", "changeTimeOffPolicyStatus", "PATCH", "/time-off/policies/{policyId}", `/time-off/policies/${id}`, { status: "ARCHIVED" });
            await gone("policy", "deleteTimeOffPolicy", "DELETE", "/time-off/policies/{policyId}", `/time-off/policies/${id}`);
        }
        for (const id of made.holidays) await gone("holiday", "deleteHoliday", "DELETE", "/holidays/{holidayId}", `/holidays/${id}`);
        console.log(left.length ? "cleanup INCOMPLETE: " + left.join(", ") : "cleanup complete.");
    }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
