// Batches for scripts/live/repeat-probe.mjs. Each batch makes its own marked records, sends each write twice
// through probe.twice and registers an undo for everything it makes (duplicates too).
// Another role's key repeats on the owner's setup records, so the project is public to it.
const SHARED = (process.env.CLOCKIFY_ROLE ?? "owner") !== "owner";
const named = (name) => (item) => item?.name === name;
const ok = (result) => result.status >= 200 && result.status < 300;
const ids = (...results) => results.filter(ok).map((r) => r.data?.id).filter(Boolean);

export const batches = {
    async core({ call, twice, made, mark, me }) {
        // Tags: create, update, delete.
        const tagName = mark + "-tag";
        const tagList = { op: "getWorkspacesWorkspaceIdTags", query: { name: tagName, "strict-name-search": "true", "page-size": "50" }, count: named(tagName) };
        const tags = await twice("tag.create", "postWorkspacesWorkspaceIdTags", {}, { body: { name: tagName } }, tagList);
        for (const id of ids(...tags)) made.push(() => call("cleanup.tag", "deleteWorkspacesWorkspaceIdTagsTagId", { tagId: id }));
        const tag = ids(...tags)[0];
        const tagRead = { op: "getWorkspacesWorkspaceIdTagsTagId", params: { tagId: tag } };
        await twice("tag.update", "putWorkspacesWorkspaceIdTagsTagId", { tagId: tag }, { body: { name: tagName + "-b", archived: false } }, tagRead);
        await twice("tag.delete", "deleteWorkspacesWorkspaceIdTagsTagId", { tagId: tag }, {}, tagRead);

        // Clients: create, update (archive), delete.
        const clientName = mark + "-client";
        const clientList = { op: "getWorkspacesWorkspaceIdClients", query: { name: clientName, "strict-name-search": "true", archived: "", "page-size": "50" }, count: named(clientName) };
        const clients = await twice("client.create", "postWorkspacesWorkspaceIdClients", {}, { body: { name: clientName } }, clientList);
        for (const id of ids(...clients)) made.push(async () => {
            await call("cleanup.client-archive", "putWorkspacesWorkspaceIdClientsClientId", { clientId: id }, { body: { name: clientName, archived: true } });
            return call("cleanup.client", "deleteWorkspacesWorkspaceIdClientsClientId", { clientId: id });
        });
        const client = ids(...clients)[0];
        const clientRead = { op: "getWorkspacesWorkspaceIdClientsClientId", params: { clientId: client } };
        await twice("client.update", "putWorkspacesWorkspaceIdClientsClientId", { clientId: client }, { body: { name: clientName, archived: true, note: mark } }, clientRead);
        await twice("client.delete", "deleteWorkspacesWorkspaceIdClientsClientId", { clientId: client }, {}, clientRead);

        // User groups: create, update, add and remove a member (the owner), delete.
        const groupName = mark + "-group";
        const groupList = { op: "findAllGroupsOnWorkspace", query: { name: groupName, "page-size": "50" }, count: named(groupName) };
        const groups = await twice("group.create", "addNewGroup", {}, { body: { name: groupName } }, groupList);
        for (const id of ids(...groups)) made.push(() => call("cleanup.group", "deleteGroup", { groupId: id }));
        const group = ids(...groups)[0];
        const groupRead = { op: "findAllGroupsOnWorkspace", query: { name: groupName + "-b", "page-size": "50" }, pick: (list) => (Array.isArray(list) ? list : []).filter(named(groupName + "-b")) };
        await twice("group.update", "updateGroup", { groupId: group }, { body: { name: groupName + "-b" } }, groupRead);
        await twice("group.add-member", "addUsersToGroup", { groupId: group }, { body: { userId: me } }, groupRead);
        await twice("group.remove-member", "removeUserFromGroup", { groupId: group, userId: me }, {}, groupRead);
        await twice("group.delete", "deleteGroup", { groupId: group }, {}, { op: "findAllGroupsOnWorkspace", query: { name: groupName, "page-size": "50" }, count: (g) => g?.id === group });
    },

    async projects({ call, twice, made, mark, me, pm }) {
        const projectName = mark + "-project";
        const projectList = { op: "getWorkspaceProjects", query: { name: projectName, "strict-name-search": "true", archived: "", "page-size": "50" }, count: named(projectName) };
        const projects = await twice("project.create", "createProject", {}, { body: { name: projectName, isPublic: false, billable: true, color: "#03A9F4" } }, projectList);
        const removeProject = (id) => async () => {
            await call("cleanup.project-archive", "updateProject", { projectId: id }, { body: { archived: true } });
            return call("cleanup.project", "deleteProject", { projectId: id });
        };
        for (const id of ids(...projects)) made.push(removeProject(id));
        const project = ids(...projects)[0];
        const projectRead = { op: "getProjectById", params: { projectId: project }, query: { hydrated: "true" } };
        await twice("project.update", "updateProject", { projectId: project }, { body: { name: projectName, note: mark, billable: true, isPublic: false, color: "#03A9F4" } }, projectRead);
        await twice("project.estimate", "updateProjectEstimate", { projectId: project }, { body: { timeEstimate: { estimate: "PT10H", type: "MANUAL", resetOption: null, active: true, includeNonBillable: true } } }, projectRead);
        // The acting user's own rates, memberships rates and roles: owner only, never a role user's.
        if (!SHARED) await twice("project.user-hourly-rate", "updateProjectUserHourlyRate", { projectId: project, userId: me }, { body: { amount: 4321 } }, projectRead);
        if (!SHARED) await twice("project.user-cost-rate", "updateProjectUserCostRate", { projectId: project, userId: me }, { body: { amount: 1234 } }, projectRead);
        if (pm && !SHARED) {
            await twice("project.assign-users", "assignOrRemoveProjectUsers", { projectId: project }, { body: { userIds: [pm], remove: false } }, projectRead);
            await twice("project.memberships", "updateProjectMemberships", { projectId: project }, { body: { memberships: [{ userId: me, hourlyRate: { amount: 5000 } }, { userId: pm, hourlyRate: { amount: 3000 } }] } }, projectRead);
            const roles = { op: "findWorkspaceUsers", query: { "include-roles": "true", "page-size": "200" }, pick: (users) => (users ?? []).filter((u) => u.id === pm).map((u) => u.roles) };
            await twice("role.give", "giveUserManagerRole", { userId: pm }, { body: { role: "PROJECT_MANAGER", entityId: project } }, roles);
            await twice("role.remove", "removeUserManagerRole", { userId: pm }, { body: { role: "PROJECT_MANAGER", entityId: project } }, roles);
        }
        // Tasks.
        const taskName = mark + "-task";
        const taskList = { op: "findTasksOnProject", params: { projectId: project }, query: { name: taskName, "strict-name-search": "true", "page-size": "50" }, count: named(taskName) };
        const tasks = await twice("task.create", "addTaskOnProject", { projectId: project }, { body: { name: taskName } }, taskList);
        const task = ids(...tasks)[0];
        const taskRead = { op: "getTaskById", params: { projectId: project, taskId: task } };
        await twice("task.update", "updateTaskOnProject", { projectId: project, taskId: task }, { body: { name: taskName, status: "ACTIVE", billable: true } }, taskRead);
        await twice("task.hourly-rate", "updateTaskBillableRate", { projectId: project, taskId: task }, { body: { amount: 2500 } }, taskRead);
        await twice("task.cost-rate", "updateTaskCostRate", { projectId: project, taskId: task }, { body: { amount: 1500 } }, taskRead);
        await twice("task.delete", "deleteTaskFromProject", { projectId: project, taskId: task }, {}, taskList);
        // Custom fields: workspace field, project field, user field.
        const fieldName = mark + "-field";
        const fieldList = { op: "listWorkspaceCustomFields", query: { name: fieldName }, count: named(fieldName) };
        const fields = await twice("field.create", "createWorkspaceCustomField", {}, { body: { name: fieldName, type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" } }, fieldList);
        for (const id of ids(...fields)) made.push(async () => {
            await call("cleanup.field-inactive", "updateWorkspaceCustomField", { customFieldId: id }, { body: { name: fieldName, status: "INACTIVE" } });
            return call("cleanup.field", "deleteWorkspaceCustomField", { customFieldId: id });
        });
        const field = ids(...fields)[0];
        const fieldRead = { op: "listWorkspaceCustomFields", query: { name: fieldName }, pick: (list) => (list ?? []).filter((f) => f.id === field) };
        await twice("field.update", "updateWorkspaceCustomField", { customFieldId: field }, { body: { name: fieldName, type: "TXT", status: "VISIBLE", placeholder: "x" } }, fieldRead);
        const projectFields = { op: "listProjectCustomFields", params: { projectId: project }, pick: (list) => (list ?? []).filter((f) => (f.customFieldId ?? f.id) === field) };
        await twice("field.project-update", "updateProjectCustomField", { projectId: project, customFieldId: field }, { body: { defaultValue: "zz", status: "VISIBLE" } }, projectFields);
        await twice("field.project-remove", "removeProjectCustomField", { projectId: project, customFieldId: field }, {}, projectFields);
        const userFieldName = mark + "-ufield";
        const userField = await call("setup.user-field", "createWorkspaceCustomField", {}, { body: { name: userFieldName, type: "TXT", entityType: "USER", status: "VISIBLE" } });
        if (ok(userField) && !SHARED) {
            const uf = userField.data.id;
            made.push(async () => {
                await call("cleanup.ufield-inactive", "updateWorkspaceCustomField", { customFieldId: uf }, { body: { name: userFieldName, status: "INACTIVE" } });
                return call("cleanup.ufield", "deleteWorkspaceCustomField", { customFieldId: uf });
            });
            const profile = { op: "getMemberProfile", params: { userId: me } };
            await twice("user.field-value", "updateUserCustomFieldValue", { userId: me, customFieldId: uf }, { body: { value: "zz-a" } }, profile);
            await twice("member.profile", "updateMemberProfile", { userId: me }, { body: { userCustomFields: [{ customFieldId: uf, value: "zz-b" }] } }, profile);
        }
        await twice("field.delete", "deleteWorkspaceCustomField", { customFieldId: field }, {}, fieldList);
        // Templates: mark the project, create from it, unmark.
        await twice("project.template-on", "updateProjectTemplate", { projectId: project }, { body: { isTemplate: true } }, projectRead);
        const copyName = mark + "-copy";
        const copies = await twice("project.from-template", "createProjectFromTemplate", {}, { body: { templateProjectId: project, name: copyName, isPublic: false } },
            { op: "getWorkspaceProjects", query: { name: copyName, "strict-name-search": "true", "page-size": "50" }, count: named(copyName) });
        for (const id of ids(...copies)) made.push(removeProject(id));
        await call("setup.template-off", "updateProjectTemplate", { projectId: project }, { body: { isTemplate: false } });
        // Delete the project (archived first).
        await call("setup.project-archive", "updateProject", { projectId: project }, { body: { archived: true } });
        await twice("project.delete", "deleteProject", { projectId: project }, {}, projectRead);
    },
    async entries({ call, twice, made, mark, me }) {
        const project = await call("setup.project", "createProject", {}, { body: { name: mark + "-project", isPublic: SHARED } });
        const pid = project.data.id;
        made.push(async () => {
            await call("cleanup.project-archive", "updateProject", { projectId: pid }, { body: { archived: true } });
            return call("cleanup.project", "deleteProject", { projectId: pid });
        });
        const day = "2019-04-1";
        const entryList = (n) => ({ op: "getWorkspacesWorkspaceIdUserUserIdTimeEntries", params: { userId: me }, query: { start: day + n + "T00:00:00Z", end: day + n + "T23:59:59Z", "page-size": "200" }, count: (e) => e?.projectId === pid });
        const track = (...results) => { for (const id of ids(...results)) made.push(() => call("cleanup.entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: id })); return ids(...results); };
        const [e1] = track(...await twice("entry.create", "postWorkspacesWorkspaceIdTimeEntries", {}, { body: { start: day + "1T08:00:00Z", end: day + "1T09:00:00Z", projectId: pid, description: mark } }, entryList(1)));
        track(...await twice("entry.create-for-user", "postWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: me }, { body: { start: day + "2T08:00:00Z", end: day + "2T09:00:00Z", projectId: pid, description: mark } }, entryList(2)));
        track(...await twice("entry.duplicate", "postWorkspacesWorkspaceIdUserUserIdTimeEntriesTimeEntryIdDuplicate", { userId: me, timeEntryId: e1 }, {}, entryList(1)));
        const entryRead = { op: "getWorkspacesWorkspaceIdTimeEntriesTimeEntryId", params: { timeEntryId: e1 } };
        await twice("entry.update", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: e1 }, { body: { start: day + "1T10:00:00Z", end: day + "1T11:30:00Z", projectId: pid, description: mark + "-b", billable: false } }, entryRead);
        await twice("entry.bulk", "putWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: me }, { query: { hydrated: "false" }, body: [{ id: e1, start: day + "1T10:00:00Z", end: day + "1T12:00:00Z", projectId: pid, description: mark + "-c", billable: true }] }, entryRead);
        await twice("entry.invoiced", "patchWorkspacesWorkspaceIdTimeEntriesInvoiced", {}, { body: { timeEntryIds: [e1], invoiced: true } }, entryRead);
        await twice("entry.batch-read", "getMultipleTimeEntries", {}, { body: { timeEntryIds: [e1], hydrated: false } });
        // Timer: start one, stop it twice.
        const running = await call("setup.timer", "postWorkspacesWorkspaceIdTimeEntries", {}, { body: { start: new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"), projectId: pid, description: mark + "-timer" } });
        track(running);
        if (ok(running)) await twice("timer.stop", "patchWorkspacesWorkspaceIdUserUserIdTimeEntries", { userId: me }, { body: { end: new Date().toISOString().replace(/\.\d{3}Z$/, "Z") } },
            { op: "getWorkspacesWorkspaceIdTimeEntriesTimeEntryId", params: { timeEntryId: running.data.id } });
        await twice("entry.delete", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: e1 }, {}, entryRead);
        const a = await call("setup.many-a", "postWorkspacesWorkspaceIdTimeEntries", {}, { body: { start: day + "3T08:00:00Z", end: day + "3T09:00:00Z", projectId: pid } });
        const b = await call("setup.many-b", "postWorkspacesWorkspaceIdTimeEntries", {}, { body: { start: day + "3T10:00:00Z", end: day + "3T11:00:00Z", projectId: pid } });
        track(a, b);
        await twice("entry.delete-many", "deleteMany", { userId: me }, { query: { "time-entry-ids": ids(a, b) } }, entryList(3));
    },

    async fixes({ call, twice, made, mark }) {
        const project = await call("setup.project", "createProject", {}, { body: { name: mark + "-project", isPublic: SHARED, billable: true } });
        const pid = project.data.id;
        made.push(async () => {
            await call("cleanup.project-archive", "updateProject", { projectId: pid }, { body: { archived: true } });
            return call("cleanup.project", "deleteProject", { projectId: pid });
        });
        const taskName = mark + "-task";
        const task = (await call("setup.task", "addTaskOnProject", { projectId: pid }, { body: { name: taskName, billable: true } })).data.id;
        const taskRead = { op: "getTaskById", params: { projectId: pid, taskId: task } };
        await twice("task.hourly-rate", "updateTaskBillableRate", { projectId: pid, taskId: task }, { body: { amount: 2500, since: "2020-01-01T00:00:00Z" } }, taskRead);
        await twice("task.cost-rate", "updateTaskCostRate", { projectId: pid, taskId: task }, { body: { amount: 1500, since: "2020-01-01T00:00:00Z" } }, taskRead);
        await call("setup.task-done", "updateTaskOnProject", { projectId: pid, taskId: task }, { body: { name: taskName, status: "DONE" } });
        await twice("task.delete", "deleteTaskFromProject", { projectId: pid, taskId: task }, {},
            { op: "findTasksOnProject", params: { projectId: pid }, query: { name: taskName, "page-size": "50" }, count: named(taskName) });
        const fieldName = mark + "-field";
        const field = (await call("setup.field", "createWorkspaceCustomField", {}, { body: { name: fieldName, type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE" } })).data?.id;
        if (field) {
            made.push(async () => {
                await call("cleanup.field-inactive", "updateWorkspaceCustomField", { customFieldId: field }, { body: { name: fieldName, status: "INACTIVE" } });
                return call("cleanup.field", "deleteWorkspaceCustomField", { customFieldId: field });
            });
            const projectFields = { op: "listProjectCustomFields", params: { projectId: pid }, pick: (list) => (list ?? []).filter((f) => (f.customFieldId ?? f.id) === field) };
            await call("setup.project-field", "updateProjectCustomField", { projectId: pid, customFieldId: field }, { body: { defaultValue: "zz", status: "VISIBLE" } });
            await twice("field.project-remove", "removeProjectCustomField", { projectId: pid, customFieldId: field }, {}, projectFields);
        }
    },
    async finance({ call, twice, made, mark, me, info }) {
        // Expense categories and expenses.
        const catName = mark + "-category";
        const catList = { op: "getExpenseCategories", query: { name: catName, "page-size": "200", archived: "" }, count: named(catName) };
        const cats = await twice("category.create", "addExpenseCategory", {}, { body: { name: catName, hasUnitPrice: false } }, catList);
        for (const id of ids(...cats)) made.push(async () => {
            await call("cleanup.category-archive", "archiveExpenseCategory", { categoryId: id }, { body: { archived: true } });
            return call("cleanup.category", "deleteExpenseCategory", { categoryId: id });
        });
        const cat = ids(...cats)[0];
        const catRead = { op: "getExpenseCategories", query: { "page-size": "200", archived: "" }, pick: (d) => (d?.categories ?? d ?? []).filter?.((c) => c.id === cat) ?? d };
        await twice("category.update", "updateExpenseCategory", { categoryId: cat }, { body: { name: catName + "-b", hasUnitPrice: false } }, catRead);
        const project = await call("setup.project", "createProject", {}, { body: { name: mark + "-project", isPublic: SHARED, billable: true } });
        const pid = project.data.id;
        made.push(async () => {
            await call("cleanup.project-archive", "updateProject", { projectId: pid }, { body: { archived: true } });
            return call("cleanup.project", "deleteProject", { projectId: pid });
        });
        const png = new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64")], { type: "image/png" });
        const expForm = { amount: "12.5", categoryId: cat, date: "2019-05-02T00:00:00Z", userId: me, projectId: pid, notes: mark, file: png };
        const expList = { op: "getWorkspaceExpenses", query: { "user-id": me, "page-size": "200" }, count: (e) => e?.projectId === pid || e?.notes === mark };
        const exps = await twice("expense.create", "createExpense", {}, { form: expForm }, expList);
        for (const id of ids(...exps)) made.push(() => call("cleanup.expense", "deleteExpense", { expenseId: id }));
        const exp = ids(...exps)[0];
        if (exp) {
            const expRead = { op: "getExpenseById", params: { expenseId: exp } };
            await twice("expense.update", "updateExpense", { expenseId: exp }, { form: { amount: "15", categoryId: cat, date: "2019-05-02T00:00:00Z", userId: me, projectId: pid, notes: mark, changeFields: "AMOUNT", file: png } }, expRead);
            await twice("expense.delete", "deleteExpense", { expenseId: exp }, {}, expRead);
        }
        await twice("category.archive", "archiveExpenseCategory", { categoryId: cat }, { body: { archived: true } }, catRead);
        await twice("category.delete", "deleteExpenseCategory", { categoryId: cat }, {}, catRead);
        // Invoices.
        const client = await call("setup.client", "postWorkspacesWorkspaceIdClients", {}, { body: { name: mark + "-client" } });
        const cid = client.data.id;
        made.push(async () => {
            await call("cleanup.client-archive", "putWorkspacesWorkspaceIdClientsClientId", { clientId: cid }, { body: { name: mark + "-client", archived: true } });
            return call("cleanup.client", "deleteWorkspacesWorkspaceIdClientsClientId", { clientId: cid });
        });
        const currency = info.currencies?.find((c) => c.isDefault)?.code ?? info.currencies?.[0]?.code ?? "USD";
        const number = mark.slice(-18) + "-1";
        const head = { clientId: cid, currency, number, issuedDate: "2026-12-01T00:00:00Z", dueDate: "2026-12-31T00:00:00Z" };
        const invList = { op: "getWorkspaceInvoices", query: { "page-size": "200" }, count: (i) => i?.clientId === cid };
        const invs = await twice("invoice.create", "addInvoice", {}, { body: head }, invList);
        const removeInvoice = (id) => () => call("cleanup.invoice", "deleteInvoice", { invoiceId: id });
        for (const id of ids(...invs)) made.push(removeInvoice(id));
        const inv = ids(...invs)[0];
        const invRead = { op: "getInvoiceById", params: { invoiceId: inv } };
        await twice("invoice.update", "updateInvoice", { invoiceId: inv }, { body: { ...head, taxPercent: 10, tax2Percent: 0, discountPercent: 0, note: mark, subject: mark } }, invRead);
        await twice("invoice.item-add", "addInvoiceItem", { invoiceId: inv }, { body: { applyTaxes: "NONE", description: mark, itemType: "Service", quantity: 100, unitPrice: 1000 } }, invRead);
        await twice("invoice.item-delete", "deleteInvoiceItem", { invoiceId: inv, order: 1 }, {}, invRead);
        await twice("invoice.import", "importInvoiceItems", { invoiceId: inv }, { body: { from: "2019-04-01T00:00:00Z", to: "2019-04-30T23:59:59Z", importExpenses: false, projectFilter: { ids: [pid], contains: "CONTAINS", status: "ALL" }, timeEntryGroupType: "SINGLE_ITEM" } }, invRead);
        const payList = { op: "getInvoicePayments", params: { invoiceId: inv }, query: { "page-size": "50" }, count: () => true };
        const pays = await twice("invoice.payment-add", "addInvoicePayment", { invoiceId: inv }, { body: { amount: 100, note: mark, paymentDate: "2026-12-02T00:00:00Z" } }, payList);
        const payments = await call("setup.payments", "getInvoicePayments", { invoiceId: inv }, { query: { "page-size": "50" } });
        const pay = (Array.isArray(payments.data) ? payments.data : payments.data?.payments ?? [])[0]?.id;
        if (pay) await twice("invoice.payment-delete", "deleteInvoicePayment", { invoiceId: inv, paymentId: pay }, {}, payList);
        await twice("invoice.status", "changeInvoiceStatus", { invoiceId: inv }, { body: { invoiceStatus: "SENT" } }, invRead);
        const dups = await twice("invoice.duplicate", "duplicateInvoice", { invoiceId: inv }, {}, invList);
        for (const id of ids(...dups)) made.push(removeInvoice(id));
        await twice("invoice.filter", "filterInvoices", {}, { body: { clients: { ids: [cid], contains: "CONTAINS" }, page: 1, pageSize: 50 } });
        await twice("invoice.delete", "deleteInvoice", { invoiceId: inv }, {}, invRead);
        const settings = await call("setup.invoice-settings", "getInvoiceSettings", {});
        if (ok(settings) && settings.data) await twice("invoice.settings-same", "updateInvoiceSettings", {}, { body: settings.data }, { op: "getInvoiceSettings" });
    },

    async timeoff({ call, twice, made, mark, me }) {
        const name = mark + "-policy";
        const body = { name, allowHalfDay: true, allowNegativeBalance: true, everyoneIncludingNew: false, archived: false, hasExpiration: false,
            approve: { requiresApproval: false, specificMembers: false, teamManagers: false },
            users: { contains: "CONTAINS", ids: [me], status: "ACTIVE" }, userGroups: { contains: "CONTAINS", ids: [], status: "ACTIVE" }, timeUnit: "DAYS", color: "#8BC34A" };
        const list = { op: "getTimeOffPolicies", query: { name, "page-size": "200" }, count: named(name) };
        const policies = await twice("policy.create", "createTimeOffPolicy", {}, { body }, list);
        for (const id of ids(...policies)) made.push(async () => {
            await call("cleanup.policy-archive", "changeTimeOffPolicyStatus", { policyId: id }, { body: { status: "ARCHIVED" } });
            return call("cleanup.policy", "deleteTimeOffPolicy", { policyId: id });
        });
        const pid = ids(...policies)[0];
        const read = { op: "getTimeOffPolicy", params: { policyId: pid } };
        await twice("policy.update", "updateTimeOffPolicy", { policyId: pid }, { body: { ...body, allowHalfDay: false } }, read);
        const balances = { op: "getBalancesForPolicy", params: { policyId: pid }, query: { "page-size": "50" } };
        // Balances are the acting user's own: owner only, never a role user's.
        if (!SHARED) await twice("balance.update", "updateBalance", { policyId: pid }, { body: { userIds: [me], value: 3, note: mark } }, balances);
        const assignments = { op: "getBalanceAssignmentsForUserAndPolicy", params: { userId: me, policyId: pid }, query: { "page-size": "50" } };
        const created = SHARED ? [] : await twice("balance-assignment.create", "createBalanceAssignment", {}, { body: { policyId: pid, userIds: [me], balance: 1, note: mark } }, assignments);
        const listed = SHARED ? { data: [] } : await call("setup.assignments", "getBalanceAssignmentsForUserAndPolicy", { userId: me, policyId: pid }, { query: { "page-size": "50" } });
        const items = Array.isArray(listed.data) ? listed.data : listed.data?.balanceAssignments ?? listed.data?.content ?? Object.values(listed.data ?? {}).find(Array.isArray) ?? [];
        const aid = created.map((r) => r.data?.id ?? r.data?.[0]?.id).find(Boolean) ?? items[0]?.id;
        if (aid) {
            await twice("balance-assignment.update", "updateBalanceAssignment", { balanceAssignmentId: aid, userId: me, policyId: pid }, { body: { balanceChange: 2, note: mark } }, assignments);
            await twice("balance-assignment.delete", "deleteBalanceAssignment", { balanceAssignmentId: aid, userId: me, policyId: pid }, { body: { note: mark } }, assignments);
        }
        const period = (a, b) => ({ timeOffPeriod: { period: { start: "2099-03-" + a + "T00:00:00Z", end: "2099-03-" + b + "T23:59:59Z" } }, note: mark });
        const requests = { op: "getAllTimeOffRequestsOnWorkspace", body: { start: "2099-03-01T00:00:00Z", end: "2099-03-31T00:00:00Z", page: 1, pageSize: 200 } };
        const reqRead = { ...requests, op: "getBalanceForUser", params: { userId: me }, body: undefined };
        const r1 = await twice("request.create", "createTimeOffRequest", { policyId: pid }, { body: period("10", "10") }, reqRead);
        const r2 = await twice("request.create-for-user", "createTimeOffRequestForUser", { policyId: pid, userId: me }, { body: period("12", "13") }, reqRead);
        await twice("request.list", "getAllTimeOffRequestsOnWorkspace", {}, { body: requests.body });
        const rid = ids(...r1)[0];
        if (rid) {
            await twice("request.status", "changeTimeOffRequestStatus", { policyId: pid, requestId: rid }, { body: { status: "REJECTED", note: mark } }, reqRead);
            await twice("request.delete", "deleteTimeOffRequest", { policyId: pid, requestId: rid }, {}, reqRead);
        }
        for (const id of [...ids(...r1).slice(1), ...ids(...r2)]) await call("cleanup.request", "deleteTimeOffRequest", { policyId: pid, requestId: id });
        await twice("policy.status", "changeTimeOffPolicyStatus", { policyId: pid }, { body: { status: "ARCHIVED" } }, read);
        await twice("policy.delete", "deleteTimeOffPolicy", { policyId: pid }, {}, read);
    },
    async scheduling({ call, twice, made, mark, me }) {
        const project = await call("setup.project", "createProject", {}, { body: { name: mark + "-project", isPublic: SHARED } });
        const pid = project.data.id;
        made.push(async () => {
            await call("cleanup.project-archive", "updateProject", { projectId: pid }, { body: { archived: true } });
            return call("cleanup.project", "deleteProject", { projectId: pid });
        });
        const span = (a, b) => ({ start: "2098-06-" + a + "T00:00:00Z", end: "2098-06-" + b + "T23:59:59Z" });
        const all = { op: "getAllSchedulingAssignments", query: { start: "2098-05-25T00:00:00Z", end: "2098-07-20T00:00:00Z", "page-size": "200" }, count: (a) => a?.projectId === pid };
        const body = { userId: me, projectId: pid, ...span("01", "05"), hoursPerDay: 2, includeNonWorkingDays: false, billable: true, note: mark, recurringAssignment: { repeat: false, weeks: 1 } };
        const removeAssignment = (id) => () => call("cleanup.assignment", "deleteRecurringAssignment", { assignmentId: id }, { query: { seriesUpdateOption: "ALL" } });
        const created = await twice("assignment.create", "createRecurringAssignment", {}, { body }, all);
        const aids = created.filter(ok).flatMap((r) => [r.data].flat().map((a) => a?.id)).filter(Boolean);
        for (const id of aids) made.push(removeAssignment(id));
        const aid = aids[0];
        const hash = { ...all, count: undefined, pick: (list) => (Array.isArray(list) ? list : []).filter((a) => a?.projectId === pid) };
        await twice("assignment.update", "updateRecurringAssignment", { assignmentId: aid }, { body: { ...span("01", "04"), hoursPerDay: 3, billable: false, note: mark, seriesUpdateOption: "THIS_ONE" } }, hash);
        const copies = await twice("assignment.copy", "copyScheduledAssignment", { assignmentId: aid }, { body: { userId: me, seriesUpdateOption: "THIS_ONE" } }, all);
        for (const id of copies.filter(ok).flatMap((r) => [r.data].flat().map((a) => a?.id)).filter(Boolean)) made.push(removeAssignment(id));
        await twice("assignment.publish", "publishAssignments", {}, { body: { ...span("01", "30"), notifyUsers: false, userFilter: { contains: "CONTAINS", ids: [me], status: "ACTIVE" } } }, hash);
        const series = await call("setup.series", "createRecurringAssignment", {}, { body: { ...body, ...span("10", "11"), recurringAssignment: { repeat: true, weeks: 2 } } });
        const sids = [series.data].flat().map((a) => a?.id).filter(Boolean);
        for (const id of sids) made.push(removeAssignment(id));
        if (sids[0]) await twice("assignment.series", "changeRecurringPeriod", { assignmentId: sids[0] }, { body: { repeat: true, weeks: 1 } }, hash);
        await twice("assignment.project-totals", "getScheduledAssignmentsPerProject", {}, { body: { start: "2098-05-25T00:00:00Z", end: "2098-07-20T00:00:00Z", search: mark, page: 1, pageSize: 10 } });
        await twice("assignment.user-totals", "getUsersCapacityTotals", {}, { body: { start: "2098-05-25T00:00:00Z", end: "2098-07-20T00:00:00Z", userFilter: { contains: "CONTAINS", ids: [me], status: "ACTIVE" }, page: 1, pageSize: 10 } });
        await twice("assignment.delete", "deleteRecurringAssignment", { assignmentId: aid }, { query: { seriesUpdateOption: "THIS_ONE" } }, all);
    },
    async holidays({ call, twice, made, mark, me }) {
        const name = mark + "-holiday";
        const body = { name, datePeriod: { startDate: "2099-08-03", endDate: "2099-08-04" }, occursAnnually: false, everyoneIncludingNew: false,
            users: { contains: "CONTAINS", ids: [me], status: "ACTIVE" }, userGroups: { contains: "CONTAINS", ids: [], status: "ACTIVE" }, color: "#9C27B0",
            automaticTimeEntryCreation: { enabled: false, defaultEntities: {} } };
        const list = { op: "getWorkspaceHolidays", count: (h) => h?.name?.startsWith(name) };
        const made2 = await twice("holiday.create", "createHoliday", {}, { body }, list);
        for (const id of ids(...made2)) made.push(() => call("cleanup.holiday", "deleteHoliday", { holidayId: id }));
        const hid = ids(...made2)[0];
        const read = { op: "getWorkspaceHolidays", pick: (l) => (l ?? []).filter((h) => h.id === hid) };
        await twice("holiday.update", "updateHoliday", { holidayId: hid }, { body: { ...body, name: name + "-b" } }, read);
        await twice("holiday.delete", "deleteHoliday", { holidayId: hid }, {}, list);
    },
    async misc({ call, twice, made, mark, me, info }) {
        // Webhooks.
        const name = mark.slice(-25) + "-hook";
        const hook = { name, url: "https://example.com/zz-measure-m-repeat", webhookEvent: "NEW_INVOICE", triggerSourceType: "WORKSPACE_ID", triggerSource: [] };
        const list = { op: "getWebhooksOnWorkspace", count: named(name) };
        const hooks = await twice("webhook.create", "createWebhook", {}, { body: hook }, list);
        for (const id of ids(...hooks)) made.push(() => call("cleanup.webhook", "deleteWebhook", { webhookId: id }));
        const wid = ids(...hooks)[0];
        if (wid) {
            const read = { op: "getWebhookById", params: { webhookId: wid } };
            await twice("webhook.update", "updateWebhook", { webhookId: wid }, { body: { ...hook, webhookEvent: "INVOICE_UPDATED" } }, read);
            await twice("webhook.token", "patchWorkspacesWorkspaceIdWebhooksWebhookIdToken", { webhookId: wid }, {}, read);
            await twice("webhook.logs", "getWebhookLogs", { webhookId: wid }, { body: { from: "2026-12-01T00:00:00Z", to: "2026-12-31T00:00:00Z", sortByNewest: true } });
            await twice("webhook.delete", "deleteWebhook", { webhookId: wid }, {}, read);
        }
        // Shared reports.
        const rname = mark + "-shared";
        const report = { name: rname, type: "SUMMARY", isPublic: false, filter: { exportType: "JSON_V1", dateRangeStart: "2099-06-01T00:00:00Z", dateRangeEnd: "2099-06-08T00:00:00Z", summaryFilter: { groups: ["USER"] } } };
        const rlist = { op: "getWorkspacesWorkspaceIdSharedReports", query: { "page-size": "200" }, count: (r) => r?.name?.startsWith(rname) };
        const reports = await twice("shared-report.create", "postWorkspacesWorkspaceIdSharedReports", {}, { body: report }, rlist);
        for (const id of ids(...reports)) made.push(() => call("cleanup.shared-report", "deleteWorkspacesWorkspaceIdSharedReportsSharedReportId", { sharedReportId: id }));
        const sid = ids(...reports)[0];
        if (sid) {
            const rread = { ...rlist, count: undefined, pick: (d) => (Array.isArray(d) ? d : d?.reports ?? Object.values(d ?? {}).find(Array.isArray) ?? []).filter((r) => r.id === sid) };
            await twice("shared-report.update", "putWorkspacesWorkspaceIdSharedReportsSharedReportId", { sharedReportId: sid }, { body: { name: rname + "-b", isPublic: false } }, rread);
            await twice("shared-report.delete", "deleteWorkspacesWorkspaceIdSharedReportsSharedReportId", { sharedReportId: sid }, {}, rlist);
        }
        // Rates set to their current value (no change).
        const wsRead = { op: "getWorkspaceInfo", pick: (w) => ({ hourlyRate: w?.hourlyRate, costRate: w?.costRate, memberships: w?.memberships }) };
        // Workspace rates and the acting user's own rates: owner only.
        if (info.hourlyRate && !SHARED) await twice("workspace.hourly-rate-same", "updateWorkspaceBillableRate", {}, { body: { amount: info.hourlyRate.amount, currency: info.hourlyRate.currency } }, wsRead);
        if (info.costRate && Number.isInteger(info.costRate.amount) && !SHARED) await twice("workspace.cost-rate-same", "updateWorkspaceCostRate", {}, { body: { amount: info.costRate.amount } }, wsRead);
        const mine = SHARED ? undefined : (info.memberships ?? []).find((m) => m.userId === me && m.membershipType === "WORKSPACE");
        if (mine?.hourlyRate) await twice("user.hourly-rate-same", "updateUserHourlyRate", { userId: me }, { body: { amount: mine.hourlyRate.amount } }, wsRead);
        if (mine?.costRate) await twice("user.cost-rate-same", "updateUserCostRate", { userId: me }, { body: { amount: mine.costRate.amount } }, wsRead);
        // Deprecated templates.
        const project = await call("setup.project", "createProject", {}, { body: { name: mark + "-project", isPublic: SHARED } });
        const pid = project.data.id;
        made.push(async () => {
            await call("cleanup.project-archive", "updateProject", { projectId: pid }, { body: { archived: true } });
            return call("cleanup.project", "deleteProject", { projectId: pid });
        });
        const tname = mark + "-template";
        const tlist = { op: "getTemplates", query: { "page-size": "200" }, count: (t) => t?.name?.startsWith(tname) };
        const templates = await twice("template.create", "createMany", {}, { body: [{ name: tname, projectsAndTasks: [{ projectId: pid }] }] }, tlist);
        const tids = templates.filter(ok).flatMap((r) => [r.data].flat().map((t) => t?.id)).filter(Boolean);
        for (const id of tids) made.push(() => call("cleanup.template", "delete_1", { templateId: id }));
        if (tids[0]) {
            const tread = { op: "getTemplate", params: { templateId: tids[0] } };
            await twice("template.update", "update", { templateId: tids[0] }, { body: { name: tname + "-b" } }, tread);
            await twice("template.delete", "delete_1", { templateId: tids[0] }, {}, tread);
        }
    },
    async reads({ twice, me }) {
        const range = { dateRangeStart: "2019-04-01T00:00:00Z", dateRangeEnd: "2019-04-30T00:00:00Z", timeZone: "UTC" };
        await twice("report.detailed", "generateDetailedReport", {}, { body: { ...range, detailedFilter: { page: 1, pageSize: 50 } } });
        await twice("report.summary", "generateSummaryReport", {}, { body: { ...range, summaryFilter: { groups: ["PROJECT"] } } });
        await twice("report.weekly", "generateWeeklyReport", {}, { body: { ...range, weeklyFilter: { group: "PROJECT", subgroup: "TIME" } } });
        await twice("report.attendance", "generateAttendanceReport", {}, { body: { ...range, users: { contains: "CONTAINS", ids: [me], status: "ALL" }, attendanceFilter: { page: 1, pageSize: 50 } } });
        await twice("report.expenses", "generateDetailedReportV1", {}, { body: { ...range, page: 1, pageSize: 10 } });
        await twice("users.filter", "filterWorkspaceUsers", {}, { body: { page: 1, pageSize: 5, status: "ACTIVE" } });
        await twice("audit.search", "searchAuditLogs", {}, { host: "https://developer.clockify.me/auditlog/v1", body: { start: "2026-12-19T00:00:00Z", end: "2026-12-20T00:00:00Z", authors: { ids: [me], contains: "CONTAINS" }, actions: [], page: 1, "page-size": 10 } });
    },

    async fixes2({ call, twice, made, mark, me, pm, info }) {
        const project = await call("setup.project", "createProject", {}, { body: { name: mark + "-project", isPublic: SHARED, billable: true } });
        const pid = project.data.id;
        made.push(async () => {
            await call("cleanup.project-archive", "updateProject", { projectId: pid }, { body: { archived: true } });
            return call("cleanup.project", "deleteProject", { projectId: pid });
        });
        if (pm && !SHARED) {
            const roles = { op: "findWorkspaceUsers", query: { "include-roles": "true", "page-size": "200" }, pick: (users) => (users ?? []).filter((u) => u.id === pm).map((u) => u.roles) };
            await twice("role.give", "giveUserManagerRole", { userId: pm }, { body: { role: "PROJECT_MANAGER", entityId: pid } }, roles);
            await twice("role.remove", "removeUserManagerRole", { userId: pm }, { body: { role: "PROJECT_MANAGER", entityId: pid } }, roles);
        }
        // Expense create with a read that finds the marked expenses wherever the list nests them.
        const cat = (await call("setup.category", "addExpenseCategory", {}, { body: { name: mark + "-category" } })).data.id;
        made.push(async () => {
            await call("cleanup.category-archive", "archiveExpenseCategory", { categoryId: cat }, { body: { archived: true } });
            return call("cleanup.category", "deleteExpenseCategory", { categoryId: cat });
        });
        const png = new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64")], { type: "image/png" });
        const expList = { op: "getWorkspaceExpenses", query: { "user-id": me, "page-size": "200" }, deep: true, count: (e) => e?.notes === mark };
        const exps = await twice("expense.create", "createExpense", {}, { form: { amount: "12.5", categoryId: cat, date: "2019-05-02T00:00:00Z", userId: me, projectId: pid, notes: mark, file: png } }, expList);
        for (const id of ids(...exps)) made.push(() => call("cleanup.expense", "deleteExpense", { expenseId: id }));
        // Invoice import with a time entry to import, and the invoice filter with a status.
        const entry = await call("setup.entry", "postWorkspacesWorkspaceIdTimeEntries", {}, { body: { start: "2019-04-15T08:00:00Z", end: "2019-04-15T10:00:00Z", projectId: pid, billable: true, description: mark } });
        if (ok(entry)) made.push(() => call("cleanup.entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: entry.data.id }));
        const client = (await call("setup.client", "postWorkspacesWorkspaceIdClients", {}, { body: { name: mark + "-client" } })).data.id;
        made.push(async () => {
            await call("cleanup.client-archive", "putWorkspacesWorkspaceIdClientsClientId", { clientId: client }, { body: { name: mark + "-client", archived: true } });
            return call("cleanup.client", "deleteWorkspacesWorkspaceIdClientsClientId", { clientId: client });
        });
        await call("setup.project-client", "updateProject", { projectId: pid }, { body: { clientId: client } });
        const currency = info.currencies?.find((c) => c.isDefault)?.code ?? info.currencies?.[0]?.code ?? "USD";
        const inv = (await call("setup.invoice", "addInvoice", {}, { body: { clientId: client, currency, number: mark.slice(-18) + "-2", issuedDate: "2026-12-01T00:00:00Z", dueDate: "2026-12-31T00:00:00Z" } })).data?.id;
        if (inv) {
            made.push(() => call("cleanup.invoice", "deleteInvoice", { invoiceId: inv }));
            await twice("invoice.import", "importInvoiceItems", { invoiceId: inv }, { body: { from: "2019-04-01T00:00:00Z", to: "2019-04-30T23:59:59Z", importExpenses: false, projectFilter: { ids: [pid], contains: "CONTAINS", status: "ALL" }, timeEntryGroupType: "SINGLE_ITEM" } },
                { op: "getInvoiceById", params: { invoiceId: inv } });
            await twice("invoice.filter", "filterInvoices", {}, { body: { statuses: ["UNSENT", "SENT", "PAID", "PARTIALLY_PAID", "VOID", "OVERDUE"], page: 1, pageSize: 50 } });
        }
    },

    async misc2({ call, twice, made, mark, me, info }) {
        const wsRead = { op: "getWorkspaceInfo", pick: (w) => ({ hourlyRate: w?.hourlyRate, costRate: w?.costRate, memberships: w?.memberships }) };
        // Workspace rates and the acting user's own rates: owner only.
        if (info.hourlyRate && !SHARED) await twice("workspace.hourly-rate-same", "updateWorkspaceBillableRate", {}, { body: { amount: info.hourlyRate.amount, currency: info.hourlyRate.currency } }, wsRead);
        if (info.costRate && Number.isInteger(info.costRate.amount) && !SHARED) await twice("workspace.cost-rate-same", "updateWorkspaceCostRate", {}, { body: { amount: info.costRate.amount } }, wsRead);
        const mine = SHARED ? undefined : (info.memberships ?? []).find((m) => m.userId === me && m.membershipType === "WORKSPACE");
        if (!SHARED) await twice("user.hourly-rate-same", "updateUserHourlyRate", { userId: me }, { body: { amount: mine?.hourlyRate?.amount ?? 0 } }, wsRead);
        if (!SHARED) await twice("user.cost-rate-same", "updateUserCostRate", { userId: me }, { body: { amount: mine?.costRate?.amount ?? 0 } }, wsRead);
        const project = await call("setup.project", "createProject", {}, { body: { name: mark + "-project", isPublic: SHARED } });
        const pid = project.data.id;
        made.push(async () => {
            await call("cleanup.project-archive", "updateProject", { projectId: pid }, { body: { archived: true } });
            return call("cleanup.project", "deleteProject", { projectId: pid });
        });
        const tname = mark + "-template";
        const tlist = { op: "getTemplates", query: { "page-size": "200" }, deep: true, count: (t) => t?.name?.startsWith(tname) };
        const templates = await twice("template.create", "createMany", {}, { body: [{ name: tname, projectsAndTasks: [{ projectId: pid }] }] }, tlist);
        const tids = templates.filter(ok).flatMap((r) => [r.data].flat().map((t) => t?.id)).filter(Boolean);
        for (const id of tids) made.push(() => call("cleanup.template", "delete_1", { templateId: id }));
        if (tids[0]) {
            const tread = { op: "getTemplate", params: { templateId: tids[0] } };
            await twice("template.update", "update", { templateId: tids[0] }, { body: { name: tname + "-b" } }, tread);
            await twice("template.delete", "delete_1", { templateId: tids[0] }, {}, tread);
        }
    },
    async reads2({ twice, me }) {
        const users = { users: { contains: "CONTAINS", ids: [me], status: "ALL" } };
        await twice("report.weekly", "generateWeeklyReport", {}, { body: { dateRangeStart: "2019-04-01T00:00:00Z", dateRangeEnd: "2019-04-07T23:59:59.999Z", timeZone: "UTC", weeklyFilter: { group: "PROJECT", subgroup: "TIME" } } });
        await twice("report.attendance", "generateAttendanceReport", {}, { body: { dateRangeStart: "2019-04-01T00:00:00.000Z", dateRangeEnd: "2019-04-07T23:59:59.999Z", timeZone: "UTC", ...users, attendanceFilter: { page: 1, pageSize: 50 } } });
        await twice("audit.search", "searchAuditLogs", {}, { host: "https://auditlog-api.developer.clockify.me/v1", body: { start: "2026-12-19T00:00:00Z", end: "2026-12-20T00:00:00Z", authors: { ids: [me], contains: "CONTAINS" }, actions: [], page: 1, "page-size": 10 } });
    },
    async timeoff2({ call, twice, made, mark, me }) {
        const name = mark + "-policy";
        const body = { name, allowHalfDay: true, allowNegativeBalance: true, everyoneIncludingNew: false,
            approve: { requiresApproval: false, specificMembers: false, teamManagers: false },
            users: { contains: "CONTAINS", ids: [me], status: "ACTIVE" }, userGroups: { contains: "CONTAINS", ids: [], status: "ACTIVE" }, timeUnit: "DAYS", color: "#8BC34A" };
        const policy = await call("setup.policy", "createTimeOffPolicy", {}, { body });
        const pid = policy.data.id;
        made.push(async () => {
            await call("cleanup.policy-archive", "changeTimeOffPolicyStatus", { policyId: pid }, { body: { status: "ARCHIVED" } });
            return call("cleanup.policy", "deleteTimeOffPolicy", { policyId: pid });
        });
        // Whole days in the owner's time zone (Europe/Belgrade, UTC+1 in March 2099).
        const period = (a, b) => ({ timeOffPeriod: { period: { start: "2099-03-" + String(Number(a) - 1).padStart(2, "0") + "T23:00:00Z", end: "2099-03-" + b + "T22:59:59Z" } }, note: mark });
        const r1 = await twice("request.create", "createTimeOffRequest", { policyId: pid }, { body: period("10", "10") }, { op: "getBalanceForUser", params: { userId: me } });
        const r2 = await twice("request.create-for-user", "createTimeOffRequestForUser", { policyId: pid, userId: me }, { body: period("12", "13") }, { op: "getBalanceForUser", params: { userId: me } });
        const all = [...ids(...r1), ...ids(...r2)];
        for (const id of all) made.push(() => call("cleanup.request", "deleteTimeOffRequest", { policyId: pid, requestId: id }));
        const rid = ids(...r1)[0];
        if (rid) {
            const one = { op: "getBalanceForUser", params: { userId: me } };
            await twice("request.status", "changeTimeOffRequestStatus", { policyId: pid, requestId: rid }, { body: { status: "REJECTED", note: mark } }, one);
            await twice("request.delete", "deleteTimeOffRequest", { policyId: pid, requestId: rid }, {}, one);
        }
    },
    async fixes3({ call, twice, made, mark, pm }) {
        const project = await call("setup.project", "createProject", {}, { body: { name: mark + "-project", isPublic: SHARED } });
        const pid = project.data.id;
        made.push(async () => {
            await call("cleanup.project-archive", "updateProject", { projectId: pid }, { body: { archived: true } });
            return call("cleanup.project", "deleteProject", { projectId: pid });
        });
        await call("setup.member", "assignOrRemoveProjectUsers", { projectId: pid }, { body: { userIds: [pm], remove: false } });
        const roles = { op: "findWorkspaceUsers", query: { "include-roles": "true", "page-size": "200" }, pick: (users) => (users ?? []).filter((u) => u.id === pm).map((u) => u.roles) };
        await twice("role.give", "giveUserManagerRole", { userId: pm }, { body: { role: "PROJECT_MANAGER", entityId: pid } }, roles);
        await twice("role.remove", "removeUserManagerRole", { userId: pm }, { body: { role: "PROJECT_MANAGER", entityId: pid } }, roles);
    },

    async approvals({ call, twice, made, mark, me, info, allowApprovals }) {
        if (!allowApprovals) throw new Error("approval requests stay in the workspace: run with --allow-permanent-approval-history");
        const weekStart = info.workspaceSettings?.weekStart ?? "MONDAY";
        if (weekStart !== "MONDAY") throw new Error("weeks below assume a Monday week start");
        const project = await call("setup.project", "createProject", {}, { body: { name: mark + "-project", isPublic: SHARED } });
        const pid = project.data.id;
        made.push(async () => {
            await call("cleanup.project-archive", "updateProject", { projectId: pid }, { body: { archived: true } });
            return call("cleanup.project", "deleteProject", { projectId: pid });
        });
        // Weeks no earlier run submitted (approval requests cannot be deleted).
        const weeks = ["2017-06-05", "2017-06-12", "2017-06-19", "2017-06-26", "2017-07-03"];
        for (const week of weeks) {
            const e = await call("setup.entry", "postWorkspacesWorkspaceIdTimeEntries", {}, { body: { start: week + "T09:00:00Z", end: week + "T10:00:00Z", projectId: pid, description: mark } });
            if (ok(e)) made.push(() => call("cleanup.entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: e.data.id }));
        }
        const readWeek = (week) => ({ op: "getApprovalRequests", query: { "page-size": "200" }, pick: (list) => (Array.isArray(list) ? list : []).filter((a) => JSON.stringify(a).includes(week)) });
        const at = (week) => week + "T00:00:00Z";
        const first = await twice("approval.submit", "submitApprovalRequest", {}, { body: { periodStart: at(weeks[0]), period: "WEEKLY" } }, readWeek(weeks[0]));
        await twice("approval.submit-for-user", "submitApprovalRequestForUser", { userId: me }, { body: { periodStart: at(weeks[1]), period: "WEEKLY" } }, readWeek(weeks[1]));
        await twice("approval.submit-type", "createApprrovalRequest_1", { approvalRequestId: "TIMESHEET" }, { body: { periodStart: at(weeks[2]), period: "WEEKLY" } }, readWeek(weeks[2]));
        await twice("approval.submit-for-user-type", "createApprovalForOtherWithType", { userId: me, type: "TIMESHEET" }, { body: { periodStart: at(weeks[3]), period: "WEEKLY" } }, readWeek(weeks[3]));
        const list = await call("setup.approvals", "getApprovalRequests", {}, { query: { "page-size": "200" } });
        const target = (Array.isArray(list.data) ? list.data : []).find((a) => JSON.stringify(a).includes(weeks[0]));
        const aid = target?.approvalRequest?.id ?? target?.id ?? first.map((r) => r.data?.id).find(Boolean);
        if (aid) {
            await twice("approval.withdraw", "updateApprovalRequest", { approvalRequestId: aid }, { body: { state: "WITHDRAWN_SUBMISSION" } }, readWeek(weeks[0]));
            await twice("approval.resubmit", "resubmitEntriesForApproval", {}, { body: { periodStart: at(weeks[0]), period: "WEEKLY" } }, readWeek(weeks[0]));
            await twice("approval.resubmit-for-user", "resubmitEntriesForApprovalForUser", { userId: me }, { body: { periodStart: at(weeks[0]), period: "WEEKLY" } }, readWeek(weeks[0]));
        }
        // Withdraw what is still pending so the entries can be removed.
        const after = await call("setup.approvals-after", "getApprovalRequests", {}, { query: { "page-size": "200" } });
        for (const a of (Array.isArray(after.data) ? after.data : []).filter((a) => weeks.some((w) => JSON.stringify(a).includes(w)))) {
            const id = a?.approvalRequest?.id ?? a?.id;
            if (id) await call("cleanup.approval-withdraw", "updateApprovalRequest", { approvalRequestId: id }, { body: { state: "WITHDRAWN_SUBMISSION" } });
        }
    },

    async approvals2({ call, twice, made, mark, me, allowApprovals }) {
        if (!allowApprovals) throw new Error("approval requests stay in the workspace: run with --allow-permanent-approval-history");
        const project = await call("setup.project", "createProject", {}, { body: { name: mark + "-project", isPublic: SHARED } });
        const pid = project.data.id;
        made.push(async () => {
            await call("cleanup.project-archive", "updateProject", { projectId: pid }, { body: { archived: true } });
            return call("cleanup.project", "deleteProject", { projectId: pid });
        });
        // The owner's week starts on Wednesday (Europe/Belgrade): 2017-07-19 opens a week no earlier run submitted.
        const week = "2017-07-19";
        const e = await call("setup.entry", "postWorkspacesWorkspaceIdTimeEntries", {}, { body: { start: "2017-07-20T09:00:00Z", end: "2017-07-20T10:00:00Z", projectId: pid, description: mark } });
        if (ok(e)) made.push(() => call("cleanup.entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: e.data.id }));
        const read = { op: "getApprovalRequests", query: { "page-size": "200" }, pick: (list) => (Array.isArray(list) ? list : []).filter((a) => JSON.stringify(a).includes("2017-07-1")) };
        const body = { periodStart: "2017-07-18T22:00:00Z", period: "WEEKLY", type: "TIMESHEET" };
        const submitted = await call("setup.submit", "submitApprovalRequest", {}, { body });
        const aid = submitted.data?.id;
        if (aid) await call("setup.withdraw", "updateApprovalRequest", { approvalRequestId: aid }, { body: { state: "WITHDRAWN_SUBMISSION" } });
        await twice("approval.resubmit", "resubmitEntriesForApproval", {}, { body }, read);
        if (aid) await call("setup.withdraw-2", "updateApprovalRequest", { approvalRequestId: aid }, { body: { state: "WITHDRAWN_SUBMISSION" } });
        await twice("approval.resubmit-for-user", "resubmitEntriesForApprovalForUser", { userId: me }, { body }, read);
        if (aid) await call("cleanup.withdraw", "updateApprovalRequest", { approvalRequestId: aid }, { body: { state: "WITHDRAWN_SUBMISSION" } });
    },

    async approvals3({ call, twice, made, mark, me, allowApprovals }) {
        if (!allowApprovals) throw new Error("approval requests stay in the workspace: run with --allow-permanent-approval-history");
        const project = await call("setup.project", "createProject", {}, { body: { name: mark + "-project", isPublic: SHARED } });
        const pid = project.data.id;
        made.push(async () => {
            await call("cleanup.project-archive", "updateProject", { projectId: pid }, { body: { archived: true } });
            return call("cleanup.project", "deleteProject", { projectId: pid });
        });
        const entry = async (day) => {
            const e = await call("setup.entry", "postWorkspacesWorkspaceIdTimeEntries", {}, { body: { start: day + "T09:00:00Z", end: day + "T10:00:00Z", projectId: pid, description: mark } });
            if (ok(e)) made.push(() => call("cleanup.entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: e.data.id }));
        };
        // Owner weeks start on Wednesday (Europe/Belgrade). A pending request gets a new entry, then the resubmit.
        for (const [label, op, params, start, days] of [
            ["approval.resubmit", "resubmitEntriesForApproval", {}, "2017-07-25T22:00:00Z", ["2017-07-27", "2017-07-28"]],
            ["approval.resubmit-for-user", "resubmitEntriesForApprovalForUser", { userId: me }, "2017-08-01T22:00:00Z", ["2017-08-03", "2017-08-04"]],
        ]) {
            await entry(days[0]);
            const body = { periodStart: start, period: "WEEKLY", type: "TIMESHEET" };
            const submitted = await call("setup.submit", "submitApprovalRequest", {}, { body });
            await entry(days[1]);
            const read = { op: "getApprovalRequests", query: { "page-size": "200" }, pick: (list) => (Array.isArray(list) ? list : []).filter((a) => JSON.stringify(a).includes(start.slice(0, 10))) };
            await twice(label, op, params, { body }, read);
            if (submitted.data?.id) made.push(() => call("cleanup.withdraw", "updateApprovalRequest", { approvalRequestId: submitted.data.id }, { body: { state: "WITHDRAWN_SUBMISSION" } }));
        }
    },

    // For every role key: repeats on records the actor makes itself (tag, client, time entry) and documented-read
    // POSTs. Nothing touches the actor's membership, rates, balances or approvals. Refusals are recorded as they come.
    async roles({ call, twice, made, mark, me }) {
        const tagName = mark + "-tag";
        const tagList = { op: "getWorkspacesWorkspaceIdTags", query: { name: tagName, "strict-name-search": "true", "page-size": "50" }, count: named(tagName) };
        const tags = await twice("tag.create", "postWorkspacesWorkspaceIdTags", {}, { body: { name: tagName } }, tagList);
        for (const id of ids(...tags)) made.push(() => call("cleanup.tag", "deleteWorkspacesWorkspaceIdTagsTagId", { tagId: id }));
        const tag = ids(...tags)[0];
        if (tag) {
            const tagRead = { op: "getWorkspacesWorkspaceIdTagsTagId", params: { tagId: tag } };
            await twice("tag.update", "putWorkspacesWorkspaceIdTagsTagId", { tagId: tag }, { body: { name: tagName + "-b", archived: false } }, tagRead);
            await twice("tag.delete", "deleteWorkspacesWorkspaceIdTagsTagId", { tagId: tag }, {}, tagRead);
        }
        const clientName = mark + "-client";
        const clientList = { op: "getWorkspacesWorkspaceIdClients", query: { name: clientName, "strict-name-search": "true", archived: "", "page-size": "50" }, count: named(clientName) };
        const clients = await twice("client.create", "postWorkspacesWorkspaceIdClients", {}, { body: { name: clientName } }, clientList);
        for (const id of ids(...clients)) made.push(async () => {
            await call("cleanup.client-archive", "putWorkspacesWorkspaceIdClientsClientId", { clientId: id }, { body: { name: clientName, archived: true } });
            return call("cleanup.client", "deleteWorkspacesWorkspaceIdClientsClientId", { clientId: id });
        });
        const client = ids(...clients)[0];
        if (client) {
            const clientRead = { op: "getWorkspacesWorkspaceIdClientsClientId", params: { clientId: client } };
            await twice("client.update", "putWorkspacesWorkspaceIdClientsClientId", { clientId: client }, { body: { name: clientName, archived: true, note: mark } }, clientRead);
            await twice("client.delete", "deleteWorkspacesWorkspaceIdClientsClientId", { clientId: client }, {}, clientRead);
        }
        // The workspace requires a project on entries: a public marked project the owner made for this sweep.
        const projectId = process.env.CLOCKIFY_ROLE_PROJECT_ID;
        const day = "2019-04-21";
        const entryList = { op: "getWorkspacesWorkspaceIdUserUserIdTimeEntries", params: { userId: me }, query: { start: day + "T00:00:00Z", end: day + "T23:59:59Z", "page-size": "200" }, count: (e) => e?.description === mark };
        const entries = await twice("entry.create", "postWorkspacesWorkspaceIdTimeEntries", {}, { body: { start: day + "T08:00:00Z", end: day + "T09:00:00Z", description: mark, projectId } }, entryList);
        for (const id of ids(...entries)) made.push(() => call("cleanup.entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: id }));
        const entry = ids(...entries)[0];
        if (entry) {
            const read = { op: "getWorkspacesWorkspaceIdTimeEntriesTimeEntryId", params: { timeEntryId: entry } };
            await twice("entry.update", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: entry }, { body: { start: day + "T10:00:00Z", end: day + "T11:00:00Z", description: mark, projectId } }, read);
            await twice("entry.delete", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { timeEntryId: entry }, {}, read);
        }
        const range = { dateRangeStart: "2019-04-01T00:00:00Z", dateRangeEnd: "2019-04-30T00:00:00Z", timeZone: "UTC" };
        await twice("report.detailed", "generateDetailedReport", {}, { body: { ...range, detailedFilter: { page: 1, pageSize: 50 } } });
        await twice("report.summary", "generateSummaryReport", {}, { body: { ...range, summaryFilter: { groups: ["PROJECT"] } } });
        await twice("users.filter", "filterWorkspaceUsers", {}, { body: { page: 1, pageSize: 5, status: "ACTIVE" } });
    },
};
