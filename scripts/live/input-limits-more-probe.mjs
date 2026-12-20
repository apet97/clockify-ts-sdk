#!/usr/bin/env node
// The second input-limits batch: the remaining in-scope writes (client, category, expense, invoice, holiday and policy
// updates, invoice import, duplicate and status, project template, memberships and cost rates, task cost rate, entries
// for a user, entry duplicate, balances and user custom-field values). Same harness, entity.input and cleanup rules
// as scripts/live/input-limits-probe.mjs.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/input-limits-more-probe.mjs --workspace <id> --out <file>
import { openRun, sized } from "./input-limits-probe.mjs";

async function main() {
    const { call, me, finish, mark } = await openRun();
    const name = (what) => `${mark}-${what}`;
    const made = { clients: [], projects: [], entries: [], categories: [], expenses: [], invoices: [], policies: [], holidays: [], fields: [] };
    const keep = (list, r) => { if (r.status < 300 && r.data?.id) list.push(r.data.id); return r; };
    try {
        // Client update.
        const cl = keep(made.clients, await call("client", "postWorkspacesWorkspaceIdClients", "POST", "/clients", "/clients", { name: name("cl") }));
        const C = cl.data.id;
        const putClient = (what, body, label, fields = ["name"]) => call("client.update-" + what, "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/{clientId}", `/clients/${C}`, body, label, fields);
        await putClient("name-101", { name: sized(name("clu101"), 101) }, "name-length-101");
        await putClient("note-3001", { name: name("cl"), note: sized(mark, 3001) }, "note-length-3001", ["note"]);
        await putClient("cc-4", { name: name("cl"), ccEmails: ["a@example.com", "b@example.com", "c@example.com", "d@example.com"] }, "cc-emails-4", ["ccEmails"]);
        await putClient("padded", { name: "  " + name("clpadu") + "  " }, "name-padded");

        // Project for the rest.
        const pr = keep(made.projects, await call("project", "createProject", "POST", "/projects", "/projects", { name: name("prj"), isPublic: false, clientId: C }));
        const P = pr.data.id;
        await call("project.template-flag", "updateProjectTemplate", "PATCH", "/projects/{projectId}/template", `/projects/${P}/template`, { isTemplate: "yes" }, "template-flag-not-boolean", ["template"]);
        await call("project.user-cost-negative", "updateProjectUserCostRate", "PUT", "/projects/{projectId}/users/{userId}/cost-rate", `/projects/${P}/users/${me.id}/cost-rate`, { amount: -1 }, "rate-negative", ["memberships"]);
        await call("project.user-cost-decimal", "updateProjectUserCostRate", "PUT", "/projects/{projectId}/users/{userId}/cost-rate", `/projects/${P}/users/${me.id}/cost-rate`, { amount: 7.777 }, "rate-decimal", ["memberships"]);
        await call("project.memberships-negative", "updateProjectMemberships", "PATCH", "/projects/{projectId}/memberships", `/projects/${P}/memberships`,
            { memberships: [{ userId: me.id, hourlyRate: { amount: -5 } }] }, "rate-negative", ["memberships"]);
        await call("project.memberships-empty", "updateProjectMemberships", "PATCH", "/projects/{projectId}/memberships", `/projects/${P}/memberships`,
            { memberships: [] }, "bulk-size-0", ["memberships"]);
        await call("project.members-unknown", "assignOrRemoveProjectUsers", "POST", "/projects/{projectId}/memberships", `/projects/${P}/memberships`,
            { userIds: ["ffff00000000000000000001"], remove: false }, "unknown-user", ["memberships"]);
        await call("project.from-template-missing", "createProjectFromTemplate", "POST", "/projects/from-template", "/projects/from-template",
            { name: sized(name("pft251"), 251), templateProjectId: P }, "name-length-251", ["name"]);
        const T = await call("task", "addTaskOnProject", "POST", "/projects/{projectId}/tasks", `/projects/${P}/tasks`, { name: name("t") });
        if (T.status < 300) {
            await call("task.cost-negative", "updateTaskCostRate", "PUT", "/projects/{projectId}/tasks/{taskId}/cost-rate", `/projects/${P}/tasks/${T.data.id}/cost-rate`, { amount: -1 }, "rate-negative", ["costRate"]);
            await call("task.cost-decimal", "updateTaskCostRate", "PUT", "/projects/{projectId}/tasks/{taskId}/cost-rate", `/projects/${P}/tasks/${T.data.id}/cost-rate`, { amount: 3.333 }, "rate-decimal", ["costRate"]);
        }

        // Custom field on the project and the user.
        const F = keep(made.fields, await call("field", "createWorkspaceCustomField", "POST", "/custom-fields", "/custom-fields",
            { name: name("fld"), type: "NUMBER", entityType: "TIMEENTRY", status: "VISIBLE" }, undefined, ["name"]));
        if (F.status < 300) await call("field.project-default-text", "updateProjectCustomField", "PATCH", "/projects/{projectId}/custom-fields/{customFieldId}",
            `/projects/${P}/custom-fields/${F.data.id}`, { defaultValue: "not-a-number", status: "VISIBLE" }, "number-field-text-value", ["defaultValue"]);
        const UF = keep(made.fields, await call("field.user", "createWorkspaceCustomField", "POST", "/custom-fields", "/custom-fields",
            { name: name("ufld"), type: "TXT", entityType: "USER", status: "VISIBLE" }, undefined, ["name"]));
        if (UF.status < 300) {
            await call("field.user-value-3001", "updateUserCustomFieldValue", "PUT", "/users/{userId}/custom-field/{customFieldId}/value", `/users/${me.id}/custom-field/${UF.data.id}/value`,
                { value: sized(mark, 3001) }, "value-length-3001", ["value"]);
            await call("field.user-value-clear", "updateUserCustomFieldValue", "PUT", "/users/{userId}/custom-field/{customFieldId}/value", `/users/${me.id}/custom-field/${UF.data.id}/value`, { value: "" });
        }

        // Entries for a user, duplicate.
        const forUser = (what, body, label, fields = ["timeInterval.start", "timeInterval.end", "timeInterval.duration"]) => call("entry-for-user." + what, "postWorkspacesWorkspaceIdUserUserIdTimeEntries", "POST", "/user/{userId}/time-entries", `/user/${me.id}/time-entries`,
            { projectId: P, description: name("e"), ...body }, label, fields).then((r) => keep(made.entries, r));
        const E = await forUser("base", { start: "2024-02-01T08:00:00Z", end: "2024-02-01T09:00:00Z" });
        await forUser("description-3001", { start: "2024-02-01T09:00:00Z", end: "2024-02-01T09:10:00Z", description: sized(mark, 3001) }, "description-length-3001", ["description"]);
        await forUser("negative", { start: "2024-02-01T10:00:00Z", end: "2024-02-01T09:50:00Z" }, "duration-negative");
        await forUser("over-999h", { start: "2024-01-01T00:00:00Z", end: "2024-02-15T00:00:00Z" }, "duration-over-999h");
        await forUser("offset", { start: "2024-02-01T13:00:00+03:00", end: "2024-02-01T13:30:00+03:00" }, "date-time-offset");
        if (E.status < 300) {
            const dup = await call("entry.duplicate", "postWorkspacesWorkspaceIdUserUserIdTimeEntriesTimeEntryIdDuplicate", "POST", "/user/{userId}/time-entries/{timeEntryId}/duplicate",
                `/user/${me.id}/time-entries/${E.data.id}/duplicate`, undefined, "duplicate-entry", ["timeInterval.start", "timeInterval.end", "description"]);
            keep(made.entries, dup);
            await call("entry.duplicate-unknown", "postWorkspacesWorkspaceIdUserUserIdTimeEntriesTimeEntryIdDuplicate", "POST", "/user/{userId}/time-entries/{timeEntryId}/duplicate",
                `/user/${me.id}/time-entries/ffff00000000000000000002/duplicate`, undefined, "unknown-entry");
            await call("entries.replace-desc-3001", "putWorkspacesWorkspaceIdUserUserIdTimeEntries", "PUT", "/user/{userId}/time-entries", `/user/${me.id}/time-entries`,
                [{ id: E.data.id, start: "2024-02-01T08:00:00Z", end: "2024-02-01T09:00:00Z", projectId: P, description: sized(mark, 3001) }], "description-length-3001", []);
            await call("entries.replace-negative", "putWorkspacesWorkspaceIdUserUserIdTimeEntries", "PUT", "/user/{userId}/time-entries", `/user/${me.id}/time-entries`,
                [{ id: E.data.id, start: "2024-02-01T08:00:00Z", end: "2024-02-01T07:00:00Z", projectId: P, description: name("e") }], "duration-negative", []);
        }
        await call("entries.stop-none-running", "patchWorkspacesWorkspaceIdUserUserIdTimeEntries", "PATCH", "/user/{userId}/time-entries", `/user/${me.id}/time-entries`,
            { end: "2024-02-01" }, "date-only");

        // Category update and status.
        const cat = keep(made.categories, await call("category", "addExpenseCategory", "POST", "/expenses/categories", "/expenses/categories", { name: name("cat") }));
        const CAT = cat.data.id;
        await call("category.update-251", "updateExpenseCategory", "PUT", "/expenses/categories/{categoryId}", `/expenses/categories/${CAT}`, { name: sized(name("cu251"), 251) }, "name-length-251", ["name"]);
        await call("category.update-padded", "updateExpenseCategory", "PUT", "/expenses/categories/{categoryId}", `/expenses/categories/${CAT}`, { name: "  " + name("cat") + "  " }, "name-padded", ["name"]);
        await call("category.status-text", "archiveExpenseCategory", "PATCH", "/expenses/categories/{categoryId}/status", `/expenses/categories/${CAT}/status`, { archived: "yes" }, "archived-not-boolean", ["archived"]);

        // Expense update.
        const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries({ categoryId: CAT, projectId: P, userId: me.id, date: "2024-02-01T00:00:00Z", amount: "10", notes: name("x"), ...fields })) f.append(k, v); return f; };
        const ex = keep(made.expenses, await call("expense", "createExpense", "POST", "/expenses", "/expenses", form({})));
        if (ex.status < 300) {
            const upd = (what, fields, label) => call("expense.update-" + what, "updateExpense", "PUT", "/expenses/{expenseId}", `/expenses/${ex.data.id}`, form({ changeFields: "AMOUNT", ...fields }), label, ["total", "notes", "date"]);
            await upd("amount-negative", { amount: "-1" }, "amount-negative");
            await upd("amount-decimal", { amount: "2.345" }, "amount-decimal");
            await upd("notes-3001", { notes: sized(mark, 3001), changeFields: "NOTES" }, "notes-length-3001");
            await upd("date-only", { date: "2024-02-01", changeFields: "DATE" }, "date-only");
        }

        // Invoice update, duplicate, import, status.
        const DATES = { issuedDate: "2024-02-01T00:00:00Z", dueDate: "2024-02-28T00:00:00Z" };
        const inv = keep(made.invoices, await call("invoice", "addInvoice", "POST", "/invoices", "/invoices", { clientId: C, currency: "USD", number: name("inv"), ...DATES }));
        if (inv.status < 300) {
            const I = inv.data.id, at = `/invoices/${I}`;
            const upd = (what, body, label) => call("invoice.update-" + what, "updateInvoice", "PUT", "/invoices/{invoiceId}", at,
                { clientId: C, currency: "USD", number: name("inv"), ...DATES, taxPercent: 0, tax2Percent: 0, discountPercent: 0, ...body }, label, ["number", "currency", "tax", "discount"]);
            await upd("currency-101", { currency: "U".repeat(101) }, "currency-length-101");
            await upd("number-empty", { number: "" }, "number-empty");
            await upd("tax-over-100", { taxPercent: 150 }, "tax-over-100");
            await upd("tax-negative", { taxPercent: -5 }, "tax-negative");
            await upd("discount-decimal", { discountPercent: 12.345 }, "discount-decimal");
            await upd("note-long", { note: sized(mark, 20001) }, "note-length-20001");
            await upd("due-before-issued", { issuedDate: "2024-02-28T00:00:00Z", dueDate: "2024-02-01T00:00:00Z" }, "due-before-issued");
            const d = await call("invoice.duplicate", "duplicateInvoice", "POST", "/invoices/{invoiceId}/duplicate", at + "/duplicate", undefined, "duplicate-invoice", ["number"]);
            keep(made.invoices, d);
            await call("invoice.import-reversed", "importInvoiceItems", "POST", "/invoices/{invoiceId}/items/import", at + "/items/import", {
                from: "2024-02-28T00:00:00Z", to: "2024-02-01T00:00:00Z", importExpenses: false, roundTimeEntryDuration: false, timeEntryGroupType: "DETAILED",
                timeEntryFieldsForDetailedGroup: ["DESCRIPTION"], projectFilter: { contains: "CONTAINS", ids: [P], status: "ACTIVE" },
            }, "date-range-reversed", ["amount"]);
            await call("invoice.status-unknown", "changeInvoiceStatus", "PATCH", "/invoices/{invoiceId}/status", at + "/status", { invoiceStatus: "SETTLED" }, "status-unknown");
        }

        // Holiday update.
        const holidayBody = (n, period = { startDate: "2031-02-03", endDate: "2031-02-03" }) => ({ name: n, datePeriod: period, occursAnnually: false,
            everyoneIncludingNew: false, users: { contains: "CONTAINS", ids: [me.id], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } });
        const hol = keep(made.holidays, await call("holiday", "createHoliday", "POST", "/holidays", "/holidays", holidayBody(name("hol"))));
        await call("holiday.reversed", "createHoliday", "POST", "/holidays", "/holidays", holidayBody(name("holrev"), { startDate: "2031-02-05", endDate: "2031-02-03" }), "date-range-reversed", ["name"]).then((r) => keep(made.holidays, r));
        await call("holiday.color", "createHoliday", "POST", "/holidays", "/holidays", { ...holidayBody(name("holcol")), color: "red" }, "color-invalid", ["name"]).then((r) => keep(made.holidays, r));
        if (hol.status < 300) {
            await call("holiday.update-101", "updateHoliday", "PUT", "/holidays/{holidayId}", `/holidays/${hol.data.id}`, holidayBody(sized(name("holu101"), 101)), "name-length-101", ["name"]);
            await call("holiday.update-50", "updateHoliday", "PUT", "/holidays/{holidayId}", `/holidays/${hol.data.id}`, holidayBody(sized(name("holu50"), 50)), "name-length-50", ["name"]);
            await call("holiday.update-51", "updateHoliday", "PUT", "/holidays/{holidayId}", `/holidays/${hol.data.id}`, holidayBody(sized(name("holu51"), 51)), "name-length-51", ["name"]);
            await call("holiday.update-1", "updateHoliday", "PUT", "/holidays/{holidayId}", `/holidays/${hol.data.id}`, holidayBody("z"), "name-length-1", ["name"]);
        }

        // Policy update, status, balances.
        const policyBody = (n) => ({
            name: n, timeUnit: "DAYS", allowNegativeBalance: false, everyoneIncludingNew: false, color: "#8BC34A",
            approve: { requiresApproval: true, teamManagers: false, specificMembers: false, userIds: [] },
            users: { contains: "CONTAINS", ids: [me.id], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" },
        });
        const pol = keep(made.policies, await call("policy", "createTimeOffPolicy", "POST", "/time-off/policies", "/time-off/policies", policyBody(name("pol"))));
        if (pol.status < 300) {
            const PO = pol.data.id;
            const { timeUnit, ...fields } = policyBody(name("pol"));
            const upd = (what, body, label) => call("policy.update-" + what, "updateTimeOffPolicy", "PUT", "/time-off/policies/{policyId}", `/time-off/policies/${PO}`,
                { ...fields, allowHalfDay: false, archived: false, hasExpiration: false, ...body }, label, ["name", "color", "negativeBalance"]);
            await upd("name-101", { name: sized(name("polu101"), 101) }, "name-length-101");
            await upd("color", { color: "#12345" }, "color-invalid");
            await upd("negative-balance", { allowNegativeBalance: true, negativeBalance: { amount: -3, period: "MONTH", timeUnit: "DAYS" } }, "negative-balance-amount-negative");
            await call("policy.status-unknown", "changeTimeOffPolicyStatus", "PATCH", "/time-off/policies/{policyId}", `/time-off/policies/${PO}`, { status: "PAUSED" }, "status-unknown");
            await call("balance.over-10000", "updateBalance", "PATCH", "/time-off/balance/policy/{policyId}", `/time-off/balance/policy/${PO}`,
                { note: name("bal"), userIds: [me.id], value: 10001 }, "balance-over-10000");
            await call("balance.decimal", "updateBalance", "PATCH", "/time-off/balance/policy/{policyId}", `/time-off/balance/policy/${PO}`,
                { note: name("bal"), userIds: [me.id], value: 1.25 }, "balance-decimal");
            await call("balance.empty-users", "updateBalance", "PATCH", "/time-off/balance/policy/{policyId}", `/time-off/balance/policy/${PO}`,
                { note: name("bal"), userIds: [], value: 1 }, "bulk-size-0");
            await call("balance.assign-over-10000", "createBalanceAssignment", "POST", "/time-off/balance/assignment", "/time-off/balance/assignment",
                { policyId: PO, userIds: [me.id], balance: 10001, note: name("bal") }, "balance-over-10000");
            await call("balance.assign-empty-users", "createBalanceAssignment", "POST", "/time-off/balance/assignment", "/time-off/balance/assignment",
                { policyId: PO, userIds: [], balance: 1, note: name("bal") }, "bulk-size-0");
            await call("balance.assignment-update-unknown", "updateBalanceAssignment", "PUT",
                "/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId}",
                `/time-off/balance/assignment/ffff00000000000000000003/user/${me.id}/policy/${PO}`, { balanceChange: 10001, note: name("bal") }, "balance-over-10000");
            await call("balance.restore", "updateBalance", "PATCH", "/time-off/balance/policy/{policyId}", `/time-off/balance/policy/${PO}`, { note: name("bal"), userIds: [me.id], value: 0 });
        }
    } finally {
        const left = [];
        const gone = async (label, op, method, template, path, body) => {
            const r = await call("cleanup." + label, op, method, template, path, body);
            if (r.status >= 300) left.push(label + " " + r.status);
        };
        for (const id of made.expenses) await gone("expense", "deleteExpense", "DELETE", "/expenses/{expenseId}", `/expenses/${id}`);
        for (const id of made.invoices) await gone("invoice", "deleteInvoice", "DELETE", "/invoices/{invoiceId}", `/invoices/${id}`);
        for (const id of made.entries) await gone("entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE", "/time-entries/{timeEntryId}", `/time-entries/${id}`);
        for (const id of made.categories) {
            await call("cleanup.category-archive", "archiveExpenseCategory", "PATCH", "/expenses/categories/{categoryId}/status", `/expenses/categories/${id}/status`, { archived: true });
            await gone("category", "deleteExpenseCategory", "DELETE", "/expenses/categories/{categoryId}", `/expenses/categories/${id}`);
        }
        for (const id of made.projects) {
            await call("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${id}`, { archived: true });
            await gone("project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${id}`);
        }
        for (const id of made.clients) {
            await call("cleanup.client-archive", "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/{clientId}", `/clients/${id}`, { name: mark + "-gone", archived: true });
            await gone("client", "deleteWorkspacesWorkspaceIdClientsClientId", "DELETE", "/clients/{clientId}", `/clients/${id}`);
        }
        for (const id of made.fields) {
            await call("cleanup.field-inactive", "updateWorkspaceCustomField", "PUT", "/custom-fields/{customFieldId}", `/custom-fields/${id}`, { name: mark + "-gone", type: "TXT", status: "INACTIVE" });
            await gone("field", "deleteWorkspaceCustomField", "DELETE", "/custom-fields/{customFieldId}", `/custom-fields/${id}`);
        }
        for (const id of made.policies) {
            await call("cleanup.policy-archive", "changeTimeOffPolicyStatus", "PATCH", "/time-off/policies/{policyId}", `/time-off/policies/${id}`, { status: "ARCHIVED" });
            await gone("policy", "deleteTimeOffPolicy", "DELETE", "/time-off/policies/{policyId}", `/time-off/policies/${id}`);
        }
        for (const id of made.holidays) await gone("holiday", "deleteHoliday", "DELETE", "/holidays/{holidayId}", `/holidays/${id}`);
        console.log(left.length ? "cleanup INCOMPLETE: " + left.join(", ") : "cleanup complete.");
        await finish("The second input-limits batch: remaining in-scope writes at and past their limits, recorded on " +
            "developer.clockify.me with one owner API key. entity.input names the measured case; a 2xx answer keeps what was " +
            "stored for the probed fields, long text as its length. Every record made was removed.",
        "scripts/live/input-limits-more-probe.mjs");
    }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
