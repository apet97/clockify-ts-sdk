// The changes that scripts/live/webhook-events-probe.mjs makes, in their order. They only use `call`, so
// testkit/test/addon-deliveries.test.mjs makes the same changes in the twin and compares what each one delivers.

/** The events that the run of a topic listens for. */
export const TOPICS = {
    entries: ["NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED", "TIME_ENTRY_RESTORED", "TIME_ENTRY_SPLIT", "NEW_TIMER_STARTED",
        "TIMER_STOPPED", "NEW_PROJECT", "PROJECT_UPDATED", "PROJECT_DELETED", "NEW_TASK", "TASK_UPDATED", "TASK_DELETED", "NEW_TAG",
        "TAG_UPDATED", "TAG_DELETED", "NEW_CLIENT", "CLIENT_UPDATED", "CLIENT_DELETED", "BILLABLE_RATE_UPDATED", "COST_RATE_UPDATED"],
    records: ["EXPENSE_CREATED", "EXPENSE_UPDATED", "EXPENSE_DELETED", "EXPENSE_RESTORED", "NEW_INVOICE", "INVOICE_UPDATED", "ASSIGNMENT_CREATED",
        "ASSIGNMENT_UPDATED", "ASSIGNMENT_DELETED", "ASSIGNMENT_PUBLISHED", "USER_GROUP_CREATED", "USER_GROUP_UPDATED", "USER_GROUP_DELETED"],
    breaks: ["NEW_TIME_ENTRY", "NEW_TIMER_STARTED", "TIMER_STOPPED", "TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED", "PROJECT_UPDATED", "BILLABLE_RATE_UPDATED"],
};
/** The roles whose user the steps of a topic name. */
export const NAMED = { entries: ["owner", "admin", "member"], records: ["owner"], breaks: [] };

/**
 * What the steps of a topic use: `change` makes one measured change, `made` names a record that the run must remove.
 * `call(role, method, tail, body)` sends one request; `wait` lets the deliveries of the change before arrive.
 */
export function session(call, { wait = async () => {}, log = () => {} } = {}) {
    const steps = [], removals = [];
    const stamp = Date.now().toString(36);
    return {
        steps, removals, stamp, call,
        name: (label) => "zz-" + label + "-" + stamp,
        /** One change. `action` is its name in the catalog, `label` says what is special about it. */
        async change(action, label, role, method, tail, body) {
            await wait();
            const reply = await call(role, method, tail, body);
            const shown = tail.replace(/\?.*/, "");
            steps.push({ action, label, role, method, path: shown, at: reply.at, status: reply.status,
                ...(!reply.ok && { code: reply.data?.code ?? null }) });
            log(action + " (" + label + ")", reply.status, reply.ok ? "" : JSON.stringify(reply.data?.message ?? null));
            return reply;
        },
        made(tail, before) { removals.unshift({ tail, before }); return tail; },
        gone(tail) { const index = removals.findIndex((item) => item.tail === tail); if (index >= 0) removals.splice(index, 1); },
    };
}

export const must = (reply, what) => {
    if (!reply.ok || !reply.data?.id) throw new Error(what + " answered " + reply.status);
    return reply.data;
};

async function entrySteps({ change, made, gone, name, call, users }) {
    const { owner, member } = users;
    const at = (hour, minute = 0) => "2023-10-11T" + String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0") + ":00Z";
    const removeProject = (id) => made("/projects/" + id, () => ["PUT", "/projects/" + id, { name: name("project-" + id.slice(-4)), archived: true }]);
    const removeClient = (id, label) => made("/clients/" + id, () => ["PUT", "/clients/" + id, { name: name(label), archived: true }]);
    const fields = (await call("owner", "GET", "/custom-fields?page-size=200")).data ?? [];
    const text = fields.find((field) => field.type === "TXT" && field.entityType === "TIMEENTRY" && field.status === "VISIBLE");

    const client = must(await change("clients.create", "", "owner", "POST", "/clients", { name: name("client") }), "client");
    removeClient(client.id, "client");
    await change("clients.update", "rename", "owner", "PUT", "/clients/" + client.id, { name: name("client2") });
    const project = must(await change("projects.create", "with a client", "owner", "POST", "/projects",
        { name: name("project"), clientId: client.id, isPublic: true, billable: true }), "project");
    removeProject(project.id);
    const task = must(await change("tasks.create", "", "owner", "POST", "/projects/" + project.id + "/tasks", { name: name("task") }), "task");
    const task2 = must(await change("tasks.create", "a second task", "owner", "POST", "/projects/" + project.id + "/tasks", { name: name("other-task") }), "task");
    const tag = must(await change("tags.create", "", "owner", "POST", "/tags", { name: name("tag") }), "tag");
    made("/tags/" + tag.id);
    const tag2 = must(await change("tags.create", "a second tag", "owner", "POST", "/tags", { name: name("other-tag") }), "tag");
    made("/tags/" + tag2.id);

    // One change for each way to change a project without entries.
    await change("projects.updateTemplate", "becomes a template", "owner", "PATCH", "/projects/" + project.id + "/template", { isTemplate: true });
    await change("projects.updateTemplate", "stops being a template", "owner", "PATCH", "/projects/" + project.id + "/template", { isTemplate: false });
    await change("projects.setMembers", "removes the owner", "owner", "POST", "/projects/" + project.id + "/memberships", { userIds: [owner], remove: true });
    await change("projects.setMembers", "adds the owner", "owner", "POST", "/projects/" + project.id + "/memberships", { userIds: [owner], remove: false });
    await change("projects.updateMemberships", "the owner with a rate", "owner", "PATCH", "/projects/" + project.id + "/memberships",
        { memberships: [{ userId: owner, hourlyRate: { amount: 1000 } }] });
    await change("projects.updateEstimate", "a manual estimate", "owner", "PATCH", "/projects/" + project.id + "/estimate",
        { timeEstimate: { active: true, estimate: "PT10H", type: "MANUAL" } });

    const entry = async (action, label, role, method, tail, body) => {
        const reply = await change(action, label, role, method, tail, body);
        if (reply.ok && reply.data?.id) made("/time-entries/" + reply.data.id);
        return reply.data?.id;
    };
    const used = { projectId: project.id, taskId: task.id, tagIds: [tag.id, tag2.id] };
    const full = await entry("timeEntries.create", "project, task, tags and a custom field", "member", "POST", "/time-entries",
        { start: at(8), end: at(9), description: "zz-full", billable: true, ...used,
            ...(text && { customFields: [{ customFieldId: text.id, sourceType: "WORKSPACE", value: "zz-value" }] }) });
    await entry("timeEntries.create", "no project", "member", "POST", "/time-entries", { start: at(9), end: at(10), description: "zz-plain" });
    await entry("timeEntries.create", "a break", "member", "POST", "/time-entries", { start: at(10), end: at(10, 30), description: "zz-break", type: "BREAK" });
    const forMember = await entry("timeEntries.createForUser", "an admin for a member", "admin", "POST", "/user/" + member + "/time-entries",
        { start: at(11), end: at(12), description: "zz-for-member", ...used });
    const own = await entry("timeEntries.create", "the owner's entry", "owner", "POST", "/time-entries", { start: at(12), end: at(13), description: "zz-owner", billable: true, ...used });
    if (!full || !forMember || !own) throw new Error("an entry was not created");
    await change("timeEntries.update", "the tags are removed", "member", "PUT", "/time-entries/" + full,
        { start: at(8), end: at(9), description: "zz-full", billable: true, projectId: project.id, taskId: task.id, tagIds: [] });
    await change("timeEntries.update", "the task is removed", "member", "PUT", "/time-entries/" + full,
        { start: at(8), end: at(9), description: "zz-full", billable: true, projectId: project.id, tagIds: [tag.id] });
    const copy = await entry("timeEntries.duplicate", "", "member", "POST", "/user/" + member + "/time-entries/" + forMember + "/duplicate");
    await change("timeEntries.startTimer", "a bulk edit of two entries", "member", "PUT", "/user/" + member + "/time-entries",
        [full, forMember].map((id, index) => ({ id, start: at(8 + 3 * index), end: at(9 + 3 * index), description: "zz-bulk", projectId: project.id, taskId: task.id, tagIds: [tag.id] })));
    await change("timeEntries.markInvoiced", "two entries become invoiced", "owner", "PATCH", "/time-entries/invoiced", { timeEntryIds: [full, forMember], invoiced: true });
    await change("timeEntries.markInvoiced", "two entries stop being invoiced", "owner", "PATCH", "/time-entries/invoiced", { timeEntryIds: [full, forMember], invoiced: false });

    const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
    const running = async () => (await call("member", "GET", "/user/" + member + "/time-entries?in-progress=true")).data?.[0]?.id;
    if (await running()) throw new Error("the member's timer runs: stop here");
    await entry("timeEntries.create", "a timer starts", "member", "POST", "/time-entries", { start: now(), description: "zz-timer", ...used });
    await entry("timeEntries.create", "a timer starts while another one runs", "member", "POST", "/time-entries", { start: now(), description: "zz-timer2", projectId: project.id });
    if (await running()) await change("timeEntries.updateForUser", "the timer stops", "member", "PATCH", "/user/" + member + "/time-entries", { end: now() });
    const timer = await entry("timeEntries.create", "a timer without a project starts", "member", "POST", "/time-entries", { start: now(), description: "zz-timer3" });
    if (timer) await change("timeEntries.update", "an end time stops the timer", "member", "PUT", "/time-entries/" + timer,
        { start: at(14), end: at(15), description: "zz-timer3", projectId: project.id });

    // Rates and names of records that entries use.
    const since = "2023-01-01T00:00:00Z";
    await change("projects.updateUserHourlyRate", "with since before the entries", "owner", "PUT", "/projects/" + project.id + "/users/" + owner + "/hourly-rate", { amount: 2000, since });
    await change("projects.updateUserCostRate", "with since before the entries", "owner", "PUT", "/projects/" + project.id + "/users/" + owner + "/cost-rate", { amount: 700, since });
    await change("projects.update", "a project rate", "owner", "PUT", "/projects/" + project.id, { name: name("project"), hourlyRate: { amount: 3000 }, costRate: { amount: 900 } });
    await change("tasks.updateBillableRate", "", "owner", "PUT", "/projects/" + project.id + "/tasks/" + task.id + "/hourly-rate", { amount: 4000 });
    await change("tasks.updateCostRate", "", "owner", "PUT", "/projects/" + project.id + "/tasks/" + task.id + "/cost-rate", { amount: 800 });
    await change("projects.update", "a rename with entries", "owner", "PUT", "/projects/" + project.id, { name: name("project-renamed") });
    await change("tasks.update", "a rename with entries", "owner", "PUT", "/projects/" + project.id + "/tasks/" + task.id, { name: name("task-renamed") });
    await change("tags.update", "a rename with entries", "owner", "PUT", "/tags/" + tag.id, { name: name("tag-renamed") });
    if ((await change("tags.delete", "entries use the tag", "owner", "DELETE", "/tags/" + tag.id)).ok) gone("/tags/" + tag.id);
    await change("tasks.update", "the task is done", "owner", "PUT", "/projects/" + project.id + "/tasks/" + task.id, { name: name("task-renamed"), status: "DONE" });
    await change("tasks.delete", "entries use the task", "owner", "DELETE", "/projects/" + project.id + "/tasks/" + task.id);
    if ((await change("timeEntries.delete", "", "member", "DELETE", "/time-entries/" + full)).ok) gone("/time-entries/" + full);
    const pair = [forMember, copy].filter(Boolean);
    if ((await change("timeEntries.deleteMany", "two entries", "member", "DELETE", "/user/" + member + "/time-entries?" + pair.map((id) => "time-entry-ids=" + id).join("&"))).ok) {
        for (const id of pair) gone("/time-entries/" + id);
    }
    await change("projects.update", "archived with entries", "owner", "PUT", "/projects/" + project.id, { name: name("project-renamed"), archived: true });
    if ((await change("projects.delete", "with entries and a task", "owner", "DELETE", "/projects/" + project.id)).ok) gone("/projects/" + project.id);
    await change("clients.update", "archived", "owner", "PUT", "/clients/" + client.id, { name: name("client2"), archived: true });
    if ((await change("clients.delete", "", "owner", "DELETE", "/clients/" + client.id)).ok) gone("/clients/" + client.id);
    return { secondTask: task2.id };
}

/** Breaks, a change of a running timer, and a project rate that is sent twice. */
async function breakSteps({ change, made, gone, name, call }) {
    const project = must(await call("owner", "POST", "/projects", { name: name("project"), isPublic: true, billable: true }), "project");
    made("/projects/" + project.id, () => ["PUT", "/projects/" + project.id, { name: name("project"), archived: true }]);
    const priced = { name: name("project"), isPublic: true, billable: true, hourlyRate: { amount: 3000 } };
    await change("projects.update", "a billable rate", "owner", "PUT", "/projects/" + project.id, priced);
    await change("projects.update", "the same billable rate again", "owner", "PUT", "/projects/" + project.id, priced);
    const pause = await change("timeEntries.create", "a break with a project", "member", "POST", "/time-entries",
        { start: "2023-10-11T10:00:00Z", end: "2023-10-11T10:30:00Z", description: "zz-break", type: "BREAK", projectId: project.id });
    if (pause.ok) made("/time-entries/" + pause.data.id);
    const timer = await change("timeEntries.create", "a break timer without a project starts", "member", "POST", "/time-entries",
        { start: new Date().toISOString().replace(/\.\d+Z$/, "Z"), description: "zz-break-timer", type: "BREAK" });
    if (!timer.ok) return;
    const tail = made("/time-entries/" + timer.data.id);
    await change("timeEntries.update", "a running timer keeps running", "member", "PUT", tail,
        { start: timer.data.timeInterval.start, description: "zz-break-timer2", type: "BREAK", projectId: project.id });
    if ((await change("timeEntries.delete", "a running timer", "member", "DELETE", tail)).ok) gone(tail);
}

async function recordSteps({ change, made, gone, name, call, users }) {
    const { owner } = users;
    const client = must(await call("owner", "POST", "/clients", { name: name("client") }), "client");
    made("/clients/" + client.id, () => ["PUT", "/clients/" + client.id, { name: name("client"), archived: true }]);
    const project = must(await call("owner", "POST", "/projects", { name: name("project"), clientId: client.id, isPublic: true }), "project");
    made("/projects/" + project.id, () => ["PUT", "/projects/" + project.id, { name: name("project"), archived: true }]);
    const category = must(await call("owner", "POST", "/expenses/categories", { name: name("category") }), "category");
    made("/expenses/categories/" + category.id, () => ["PATCH", "/expenses/categories/" + category.id + "/status", { archived: true }]);

    const form = (values) => {
        const data = new FormData();
        for (const [key, value] of Object.entries(values)) data.append(key, String(value));
        return data;
    };
    const spent = { userId: owner, categoryId: category.id, projectId: project.id, date: "2023-10-11T00:00:00Z", billable: true, notes: "zz-expense" };
    const expense = must(await change("expenses.create", "", "owner", "POST", "/expenses", form({ ...spent, amount: 12.5 })), "expense");
    made("/expenses/" + expense.id);
    await change("expenses.update", "the amount", "owner", "PUT", "/expenses/" + expense.id, form({ ...spent, amount: 13.5, changeFields: "AMOUNT" }));
    if ((await change("expenses.delete", "", "owner", "DELETE", "/expenses/" + expense.id)).ok) gone("/expenses/" + expense.id);

    const bill = { number: "ZZ" + Date.now().toString().slice(-8), clientId: client.id, currency: "USD", issuedDate: "2023-10-11T00:00:00Z", dueDate: "2023-11-11T00:00:00Z" };
    const invoice = must(await change("invoices.create", "", "owner", "POST", "/invoices", bill), "invoice");
    made("/invoices/" + invoice.id);
    await change("invoiceItems.create", "", "owner", "POST", "/invoices/" + invoice.id + "/items",
        { applyTaxes: "NONE", description: "zz-item", itemType: "Service", quantity: 100, unitPrice: 1000 });
    await change("invoices.update", "", "owner", "PUT", "/invoices/" + invoice.id,
        { ...bill, subject: "zz-subject", note: "zz-note", discountPercent: 0, taxPercent: 0, tax2Percent: 0 });
    await change("invoices.updateStatus", "void", "owner", "PATCH", "/invoices/" + invoice.id + "/status", { invoiceStatus: "VOID" });
    if ((await change("invoices.delete", "", "owner", "DELETE", "/invoices/" + invoice.id)).ok) gone("/invoices/" + invoice.id);

    // 2031, so that the publish call reaches no assignment but these.
    const period = { start: "2031-02-03T00:00:00Z", end: "2031-02-04T00:00:00Z" };
    const drafts = await change("scheduling.createRecurring", "for the owner", "owner", "POST", "/scheduling/assignments/recurring",
        { ...period, userId: owner, projectId: project.id, hoursPerDay: 1, note: "zz-assignment" });
    const draft = [drafts.data].flat()[0]?.id;
    if (draft) {
        const tail = "/scheduling/assignments/recurring/";
        const remove = (id) => made(tail + id + "?seriesUpdateOption=ALL");
        remove(draft);
        await change("scheduling.updateRecurring", "the hours", "owner", "PATCH", tail + draft, { ...period, seriesUpdateOption: "THIS_ONE", hoursPerDay: 2 });
        const copies = [(await change("scheduling.copy", "to the owner", "owner", "POST", "/scheduling/assignments/" + draft + "/copy",
            { userId: owner, seriesUpdateOption: "THIS_ONE" })).data].flat().map((row) => row?.id).filter((id) => id && id !== draft);
        for (const id of copies) remove(id);
        await change("scheduling.publish", "without mail", "owner", "PUT", "/scheduling/assignments/publish",
            { ...period, notifyUsers: false, viewType: "ALL", userFilter: { contains: "CONTAINS", ids: [owner], status: "ALL" } });
        for (const [index, id] of [draft, ...copies].entries()) {
            const reply = await change("scheduling.deleteRecurring", index ? "the copy" : "", "owner", "DELETE", tail + id + "?seriesUpdateOption=ALL");
            if (reply.ok) gone(tail + id + "?seriesUpdateOption=ALL");
        }
    }

    // A group without members: no user changes.
    const group = must(await change("userGroups.create", "no members", "owner", "POST", "/user-groups", { name: name("group") }), "group");
    made("/user-groups/" + group.id);
    await change("userGroups.update", "rename", "owner", "PUT", "/user-groups/" + group.id, { name: name("group2") });
    if ((await change("userGroups.delete", "", "owner", "DELETE", "/user-groups/" + group.id)).ok) gone("/user-groups/" + group.id);
}

/** The changes of each topic. `users` holds the user ID of each role in NAMED. */
export const STEPS = { entries: entrySteps, records: recordSteps, breaks: breakSteps };
