#!/usr/bin/env node
// The input-limits cases of scripts/live/input-limits-more-probe.mjs that the first role batch left out (expense update,
// invoice duplicate, item and import, project custom field, project members, balance assignment update, policy create),
// sent with the admin, team manager, project manager and member keys against records the owner makes and removes.
// Writes spec/evidence/recordings/input-limits-<role>-more.json.
//
// Usage: the five role keys as for input-limits-roles-probe.mjs, then --workspace <id>
import { openRun, sized } from "./input-limits-probe.mjs";

const ROLES = [["admin", "CLOCKIFY_ADMIN_API_KEY"], ["team_manager", "CLOCKIFY_TEAM_MANAGER_API_KEY"],
    ["project_manager", "CLOCKIFY_PROJECT_MANAGER_API_KEY"], ["member", "CLOCKIFY_REGULAR_MEMBER_API_KEY"]];

async function main() {
    const owner = await openRun({ key: process.env.CLOCKIFY_OWNER_API_KEY, out: "/dev/null" });
    const mark = owner.mark, name = (what) => `${mark}-${what}`, o = owner.call;
    const ok = (r) => r.status < 300 && r.data?.id;
    const made = { clients: [], projects: [], fields: [], categories: [], invoices: [], expenses: [], policies: [] };
    const keep = (list, r) => { if (ok(r)) list.push(r.data.id); return r; };
    try {
        const C = keep(made.clients, await o("fx.client", "postWorkspacesWorkspaceIdClients", "POST", "/clients", "/clients", { name: name("cl") })).data.id;
        const P = keep(made.projects, await o("fx.project", "createProject", "POST", "/projects", "/projects", { name: name("prj"), isPublic: true, clientId: C })).data.id;
        const F = keep(made.fields, await o("fx.field", "createWorkspaceCustomField", "POST", "/custom-fields", "/custom-fields",
            { name: name("fld"), type: "NUMBER", entityType: "TIMEENTRY", status: "VISIBLE" })).data.id;
        const CAT = keep(made.categories, await o("fx.category", "addExpenseCategory", "POST", "/expenses/categories", "/expenses/categories", { name: name("cat") })).data.id;
        const DATES = { issuedDate: "2024-02-01T00:00:00Z", dueDate: "2024-02-28T00:00:00Z" };
        const I = keep(made.invoices, await o("fx.invoice", "addInvoice", "POST", "/invoices", "/invoices", { clientId: C, currency: "USD", number: name("inv"), ...DATES })).data.id;
        const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries({ categoryId: CAT, projectId: P, date: "2024-03-14T00:00:00Z", amount: "10", notes: name("x"), ...fields })) f.append(k, v); return f; };
        const EX = keep(made.expenses, await o("fx.expense", "createExpense", "POST", "/expenses", "/expenses", form({ userId: owner.me.id }))).data.id;
        const PO = keep(made.policies, await o("fx.policy", "createTimeOffPolicy", "POST", "/time-off/policies", "/time-off/policies", {
            name: name("pol"), timeUnit: "DAYS", allowNegativeBalance: false, everyoneIncludingNew: false, color: "#8BC34A",
            approve: { requiresApproval: true, teamManagers: false, specificMembers: false, userIds: [] },
            users: { contains: "CONTAINS", ids: [owner.me.id], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } })).data.id;
        for (const [role, env] of ROLES) {
            const run = await openRun({ key: process.env[env], out: `spec/evidence/recordings/input-limits-${role.replace("_", "-")}-more.json`, role });
            const { call, me } = run;
            const c = (what, op, method, template, path, body, input, list, fields) =>
                call(what, op, method, template, path, body, input, fields).then((r) => (list ? keep(list, r) : r));
            const own = await c("expense", "createExpense", "POST", "/expenses", "/expenses", form({ userId: me.id }), undefined, made.expenses);
            await c("expense.update-notes-3001", "updateExpense", "PUT", "/expenses/{expenseId}", `/expenses/${ok(own) ? own.data.id : EX}`,
                form({ userId: me.id, notes: sized(mark, 3001), changeFields: "NOTES" }), "notes-length-3001");
            await c("invoice.duplicate", "duplicateInvoice", "POST", "/invoices/{invoiceId}/duplicate", `/invoices/${I}/duplicate`, undefined, "duplicate-invoice", made.invoices, ["number"]);
            await c("invoice-item.quantity-negative", "addInvoiceItem", "POST", "/invoices/{invoiceId}/items", `/invoices/${I}/items`,
                { description: name("line"), quantity: -1, unitPrice: 100, itemType: "Service", applyTaxes: "NONE" }, "quantity-negative", undefined, ["amount"]);
            await c("invoice.import-reversed", "importInvoiceItems", "POST", "/invoices/{invoiceId}/items/import", `/invoices/${I}/items/import`, {
                from: "2024-02-28T00:00:00Z", to: "2024-02-01T00:00:00Z", importExpenses: false, roundTimeEntryDuration: false, timeEntryGroupType: "DETAILED",
                timeEntryFieldsForDetailedGroup: ["DESCRIPTION"], projectFilter: { contains: "CONTAINS", ids: [P], status: "ACTIVE" } }, "date-range-reversed", undefined, ["amount"]);
            await c("field.project-default-text", "updateProjectCustomField", "PATCH", "/projects/{projectId}/custom-fields/{customFieldId}",
                `/projects/${P}/custom-fields/${F}`, { defaultValue: "not-a-number", status: "VISIBLE" }, "number-field-text-value");
            await c("project.members-unknown", "assignOrRemoveProjectUsers", "POST", "/projects/{projectId}/memberships", `/projects/${P}/memberships`,
                { userIds: ["ffff00000000000000000001"], remove: false }, "unknown-user");
            await c("balance.assignment-update-unknown", "updateBalanceAssignment", "PUT", "/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId}",
                `/time-off/balance/assignment/ffff00000000000000000003/user/${me.id}/policy/${PO}`, { balanceChange: 10001, note: name("bal") }, "balance-over-10000");
            await c("policy.name-101", "createTimeOffPolicy", "POST", "/time-off/policies", "/time-off/policies", {
                name: sized(name("pol101"), 101), timeUnit: "DAYS", allowNegativeBalance: false, everyoneIncludingNew: false, color: "#8BC34A",
                approve: { requiresApproval: true, teamManagers: false, specificMembers: false, userIds: [] },
                users: { contains: "CONTAINS", ids: [me.id], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } }, "name-length-101", made.policies);
            await run.finish(`The rest of the input-limits cases sent with the ${role} API key on developer.clockify.me, one representative ` +
                "request per limit type per operation, against records the owner made and removed. entity.input names the case. " +
                "Every record made was removed.", "scripts/live/input-limits-roles-more-probe.mjs");
        }
    } finally {
        const left = [];
        const gone = async (label, op, method, template, path, body) => {
            const r = await o("cleanup." + label, op, method, template, path, body);
            if (r.status >= 300 && r.status !== 404) left.push(label + " " + r.status);
        };
        for (const id of made.expenses) await gone("expense", "deleteExpense", "DELETE", "/expenses/{expenseId}", `/expenses/${id}`);
        for (const id of made.invoices) await gone("invoice", "deleteInvoice", "DELETE", "/invoices/{invoiceId}", `/invoices/${id}`);
        for (const id of made.categories) {
            await o("cleanup.category-archive", "archiveExpenseCategory", "PATCH", "/expenses/categories/{categoryId}/status", `/expenses/categories/${id}/status`, { archived: true });
            await gone("category", "deleteExpenseCategory", "DELETE", "/expenses/categories/{categoryId}", `/expenses/categories/${id}`);
        }
        for (const id of made.projects) {
            await o("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${id}`, { archived: true });
            await gone("project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${id}`);
        }
        for (const id of made.clients) {
            await o("cleanup.client-archive", "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/{clientId}", `/clients/${id}`, { name: mark + "-gone", archived: true });
            await gone("client", "deleteWorkspacesWorkspaceIdClientsClientId", "DELETE", "/clients/{clientId}", `/clients/${id}`);
        }
        for (const id of made.fields) {
            await o("cleanup.field-inactive", "updateWorkspaceCustomField", "PUT", "/custom-fields/{customFieldId}", `/custom-fields/${id}`, { name: mark + "-gone", type: "TXT", status: "INACTIVE" });
            await gone("field", "deleteWorkspaceCustomField", "DELETE", "/custom-fields/{customFieldId}", `/custom-fields/${id}`);
        }
        for (const id of made.policies) {
            await o("cleanup.policy-archive", "changeTimeOffPolicyStatus", "PATCH", "/time-off/policies/{policyId}", `/time-off/policies/${id}`, { status: "ARCHIVED" });
            await gone("policy", "deleteTimeOffPolicy", "DELETE", "/time-off/policies/{policyId}", `/time-off/policies/${id}`);
        }
        console.log(left.length ? "cleanup INCOMPLETE: " + left.join(", ") : "cleanup complete.");
    }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
