// Topics of whole-reply-probe.mjs about a state that shows in several places: approved, invoiced, restricted to a person.
import { ALL_ROLES, HOURS, PAGE, UNKNOWN, iso, noNotices, span } from "./whole-reply-helpers.mjs";

const DAY = 24 * HOURS;
const person = (id) => ({ ids: [id], contains: "CONTAINS", status: "ALL" });
/** The range of a report over whole days. */
const reportOf = (start, days, users) => ({ dateRangeStart: start + "T00:00:00.000Z", dateRangeEnd: iso(Date.parse(start) + days * DAY * 1000 - 1000), timeZone: "UTC", exportType: "JSON", amountShown: "EARNED", ...(users && { users }) });
const detailed = { detailedFilter: { page: 1, pageSize: 50 } }, expenses = { page: 1, pageSize: 50 };

/** Stops when the range holds an entry or an expense already: a report shows every record of its range. */
async function emptyRange(quiet, start, days, ids) {
    const { data } = await quiet("owner", "POST", "/reports/detailed", { body: { ...reportOf(start, days, { ids, contains: "CONTAINS", status: "ALL" }), ...detailed } });
    const { data: spent } = await quiet("owner", "POST", "/reports/expenses/detailed", { body: { ...reportOf(start, days, { ids, contains: "CONTAINS", status: "ALL" }), ...expenses } });
    if (data.timeentries?.length !== 0 || (spent.expenses ?? spent.expenseReport ?? []).length) throw new Error("the range of the report is not empty");
}

/** Every place that shows an entry and an expense, with one report for each value of a filter. */
async function places({ call, users }, label, { start, days, entry, expense, filter, values, user = users.member }) {
    const base = reportOf(start, days, person(user)), at = "/user/" + user + "/time-entries", query = { ...PAGE, start: start + "T00:00:00Z", end: iso(Date.parse(start) + days * DAY * 1000) };
    for (const role of ["member", "owner"]) await call(role, label + ".entry", "GET", "/time-entries/" + entry);
    await call("owner", label + ".entries", "GET", at, { query });
    await call("owner", label + ".entries-hydrated", "GET", at, { query: { ...query, hydrated: "true" } });
    await call("owner", label + ".expense", "GET", "/expenses/" + expense);
    for (const value of values) {
        const more = value === undefined ? {} : { [filter]: value }, suffix = "." + (value ?? "no-filter");
        await call("owner", label + ".detailed" + suffix, "POST", "/reports/detailed", { body: { ...base, ...detailed, ...more }, all: true });
        await call("owner", label + ".summary" + suffix, "POST", "/reports/summary", { body: { ...base, summaryFilter: { groups: ["USER"] }, ...more }, all: true });
        await call("owner", label + ".expense-report" + suffix, "POST", "/reports/expenses/detailed", { body: { ...base, ...expenses, ...more }, all: true });
    }
}

/**
 * An entry and an expense of the member: new, submitted, withdrawn, and rejected. Nothing is approved here, because an
 * approval that is withdrawn stays in the list of requests for good, and no operation deletes it.
 */
async function submitted(run) {
    const { call, make, quiet, undo, name, users, roster } = run;
    noNotices(roster);
    const start = "2016-03-07", days = 7, week = { periodStart: start + "T00:00:00Z", period: "WEEKLY" };
    await emptyRange(quiet, start, days, [users.member]);
    const project = await make("project", "owner", "project", { name: name("submitted"), isPublic: true, billable: true });
    const category = await make("category", "owner", "category", { name: name("category") });
    const entry = await make("entry", "member", "entry", { ...span("2016-03-08T08:00:00Z", 2 * HOURS), projectId: project.id, description: name("entry"), billable: true });
    const expense = await make("expense", "member", "expense", { amount: 12.5, date: "2016-03-08T00:00:00Z", notes: name("expense"), userId: users.member, categoryId: category.id, projectId: project.id, billable: true });
    const show = (label) => places(run, label, { start, days, entry: entry.id, expense: expense.id, filter: "approvalState", values: [undefined, "APPROVED", "UNAPPROVED", "ALL"] });
    const open = new Map();
    undo.push(async () => { for (const id of open.values()) await quiet("owner", "PATCH", "/approval-requests/" + id, { body: { state: "WITHDRAWN_SUBMISSION" } }); });
    const submit = async (label) => {
        for (const type of ["TIMESHEET", "EXPENSE"]) open.set(type, (await call("member", label + "." + type, "POST", "/approval-requests/" + type, { body: week })).data.id);
    };
    const decide = async (role, state) => {
        for (const [type, id] of open) await call(role, state + "." + type, "PATCH", "/approval-requests/" + id, { body: { state } });
        open.clear();
    };
    await show("new");
    await submit("submit");
    await show("submitted");
    await decide("member", "WITHDRAWN_SUBMISSION");
    await show("withdrawn");
    await submit("submit-again");
    await decide("owner", "REJECTED");
    await show("rejected");
}

// What a record shows of its state. The approved records belong to the workspace, so everything else stays out of the file.
const stateKeys = ["_id", "id", "type", "isLocked", "locked", "approvalRequestId", "approvalStatus", "detailedApprovalStatus", "currentApprovalLevel", "approvalDate", "approvalTime", "approved_by", "invoicingInfo"];
const zeros = (value) => typeof value === "string" ? value.replace(/\d/g, "0") : value;
const stateOf = (item) => Object.fromEntries(stateKeys.filter((key) => Object.hasOwn(item, key)).map((key) => [key, /^approval(?:Date|Time)$/.test(key) ? zeros(item[key]) : item[key]]));

/** Approved records of this year that the workspace already has, read only: the entries of one person, and an expense. */
async function approvedRecords({ call, quiet, users }) {
    const year = new Date().getUTCFullYear(), base = { ...reportOf(year + "-01-01", 366), approvalState: "APPROVED" };
    const { data: { timeentries } } = await quiet("owner", "POST", "/reports/detailed", { body: { ...base, ...detailed } });
    const { data: { expenses: spent } } = await quiet("owner", "POST", "/reports/expenses/detailed", { body: { ...base, ...expenses } });
    if (!timeentries.length || !spent.length) throw new Error("the workspace has no approved entry or no approved expense");
    const { userId } = timeentries[0], days = timeentries.filter((row) => row.userId === userId).map(({ timeInterval }) => timeInterval.start.slice(0, 10)).sort();
    const list = (key) => ({ [key]: rows }) => ({ [key]: rows.map(stateOf) });
    const reports = { detailed: ["/reports/detailed", detailed, list("timeentries"), reportOf(days[0], 7, person(userId))],
        "expense-report": ["/reports/expenses/detailed", expenses, list("expenses"), reportOf(spent[0].date.slice(0, 10), 1, person(spent[0].userId))] };
    for (const [label, [tail, page, keep, range]] of Object.entries(reports)) {
        for (const approvalState of [undefined, "APPROVED", "UNAPPROVED", "ALL"]) {
            await call("owner", label + "." + (approvalState ?? "no-filter"), "POST", tail, { body: { ...range, ...page, ...(approvalState && { approvalState }) }, all: true, keep });
        }
    }
    const query = { ...PAGE, start: days[0] + "T00:00:00Z", end: iso(Date.parse(days[0]) + 7 * DAY * 1000) }, states = (rows) => rows.map(stateOf);
    for (const role of ALL_ROLES) {
        const who = users[role] === userId ? "own" : "other";
        const { data } = await call(role, who + ".entries", "GET", "/user/" + userId + "/time-entries", { query, all: true, keep: states });
        await call(role, who + ".entries-hydrated", "GET", "/user/" + userId + "/time-entries", { query: { ...query, hydrated: "true" }, all: true, keep: states });
        if (data.length) await call(role, who + ".entry", "GET", "/time-entries/" + data[0].id, { all: true, keep: stateOf });
        await call(role, (users[role] === spent[0].userId ? "own" : "other") + ".expense", "GET", "/expenses/" + spent[0]._id, { all: true, keep: stateOf });
    }
}

/** An entry and an expense that are marked as invoiced, and then on an invoice. */
async function invoiced(run) {
    const { call, make, quiet, name, users } = run, start = "2016-04-04", days = 7;
    await emptyRange(quiet, start, days, [users.member, users.owner]);
    const client = await make("client", "owner", "client", { name: name("payer") });
    const project = await make("project", "owner", "project", { name: name("invoiced"), clientId: client.id, isPublic: true, billable: true, hourlyRate: { amount: 5000, since: "2016-01-01T00:00:00Z" } });
    const category = await make("category", "owner", "category", { name: name("category") });
    const entries = [], paid = [];
    for (const [index, text] of ["one", "two"].entries()) {
        entries.push(await make("entry", "member", "entry", { ...span("2016-04-0" + (5 + index) + "T08:00:00Z", 2 * HOURS), projectId: project.id, description: name(text), billable: true }));
        paid.push(await make("expense", "owner", "expense", { amount: 20 + index, date: "2016-04-0" + (5 + index) + "T00:00:00Z", notes: name("expense-" + text), userId: users.member, categoryId: category.id, projectId: project.id, billable: true }));
    }
    const show = (label) => places(run, label, { start, days, entry: entries[0].id, expense: paid[0].id, filter: "invoicingState", values: [undefined, "INVOICED", "UNINVOICED", "NOT_INVOICED", "ALL"] });
    const mark = (role, label, ids, flag) => call(role, label, "PATCH", "/time-entries/invoiced", { body: { timeEntryIds: ids, invoiced: flag } });
    await show("new");
    for (const role of ["member", "team_manager"]) await mark(role, "mark.as-" + role, [entries[0].id], true);
    await mark("owner", "mark", [entries[0].id], true);
    await show("marked");
    const body = { ...span("2016-04-05T08:00:00Z", 2 * HOURS), projectId: project.id, description: name("one-b"), billable: true };
    await call("member", "marked.update", "PUT", "/time-entries/" + entries[0].id, { body });
    await call("owner", "marked.detailed-after-update", "POST", "/reports/detailed", { body: { ...reportOf(start, days, person(users.member)), ...detailed }, all: true });
    await mark("admin", "mark.again", [entries[0].id], true);
    await mark("owner", "unmark", [entries[0].id], false);
    await show("unmarked");
    const invoice = await make("invoice", "owner", "invoice", { clientId: client.id, currency: "USD", number: name("invoice"), issuedDate: "2016-04-30T00:00:00Z", dueDate: "2016-05-30T00:00:00Z" });
    await call("owner", "import", "POST", "/invoices/" + invoice.id + "/items/import", { body: { from: "2016-04-05T00:00:00Z", to: "2016-04-05T23:59:59Z", importExpenses: true, roundTimeEntryDuration: false,
        projectFilter: { contains: "CONTAINS", ids: [project.id], status: "ALL" }, timeEntryGroupType: "DETAILED", timeEntryFieldsForDetailedGroup: ["DESCRIPTION"], expensesGroupType: "DETAILED", expenseFieldsForDetailedGroup: ["NOTE"] } });
    await show("on-invoice");
    for (const role of ["member", "owner"]) {
        await call(role, "on-invoice.entry.update", "PUT", "/time-entries/" + entries[0].id, { body });
        await call(role, "on-invoice.expense.update", "PUT", "/expenses/" + paid[0].id, { body: { amount: 30, date: "2016-04-05T00:00:00Z", notes: name("expense-one-b"), userId: users.member, categoryId: category.id, projectId: project.id, billable: true, changeFields: "NOTES" } });
    }
    await mark("owner", "on-invoice.unmark", [entries[0].id], false);
    await call("owner", "on-invoice.detailed-after-unmark", "POST", "/reports/detailed", { body: { ...reportOf(start, days, person(users.member)), ...detailed }, all: true });
    await call("owner", "invoice.delete", "DELETE", "/invoices/" + invoice.id);
    await show("invoice-deleted");
}

/** Report filters with an empty list of IDs, and the values of the expense report's billable filter. */
async function reportFilters({ call, make, quiet, name, users }) {
    const start = "2016-05-02", days = 7, both = { ids: [users.owner, users.member], contains: "CONTAINS", status: "ALL" };
    await emptyRange(quiet, start, days, both.ids);
    const client = await make("client", "owner", "client", { name: name("client") });
    const project = await make("project", "owner", "project", { name: name("with-client"), clientId: client.id, isPublic: true, billable: true });
    const bare = await make("project", "owner", "project.without-client", { name: name("without-client"), isPublic: true, billable: false });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" });
    const tag = await make("tag", "owner", "tag", { name: name("tag") });
    const categories = [await make("category", "owner", "category", { name: name("category-a") }), await make("category", "owner", "category", { name: name("category-b") })];
    await make("entry", "owner", "entry.with-all", { ...span("2016-05-03T08:00:00Z", HOURS), projectId: project.id, taskId: task.id, tagIds: [tag.id], description: name("full"), billable: true });
    await make("entry", "member", "entry.with-project", { ...span("2016-05-04T08:00:00Z", HOURS), projectId: bare.id, description: name("bare"), billable: false });
    const expense = (text, more) => make("expense", "owner", "expense." + text, { amount: 5, date: "2016-05-03T00:00:00Z", notes: name(text), userId: users.owner, categoryId: categories[0].id, ...more });
    await expense("billable", { projectId: project.id, billable: true });
    await expense("not-billable", { projectId: bare.id, categoryId: categories[1].id, billable: false });
    await expense("without-project", { billable: false });
    const base = reportOf(start, days, both), empties = [["none-excluded", { ids: [], contains: "DOES_NOT_CONTAIN", status: "ALL" }], ["none-included", { ids: [], contains: "CONTAINS", status: "ALL" }]];
    const report = (label, tail, body) => call("owner", label, "POST", tail, { body, all: true });
    await report("detailed", "/reports/detailed", { ...base, ...detailed });
    await report("expenses", "/reports/expenses/detailed", { ...base, ...expenses });
    for (const key of ["users", "userGroups", "clients", "projects", "tasks", "tags"]) {
        for (const [label, filter] of empties) {
            // The filter for people is the one that keeps the report to this run: without it, a week of 2016 holds nothing else.
            await report("detailed." + key + "." + label, "/reports/detailed", { ...base, ...detailed, [key]: filter });
            await report("summary." + key + "." + label, "/reports/summary", { ...base, summaryFilter: { groups: ["PROJECT"] }, [key]: filter });
        }
    }
    for (const key of ["users", "userGroups", "clients", "projects", "tasks", "categories"]) {
        for (const [label, filter] of empties) await report("expenses." + key + "." + label, "/reports/expenses/detailed", { ...base, ...expenses, [key]: filter });
    }
    for (const [label, billable] of Object.entries({ "text-true": "true", "text-false": "false", true: true, false: false, "text-upper": "TRUE", "text-other": "maybe", "text-empty": "", null: null, number: 1 })) {
        await report("expenses.billable-" + label, "/reports/expenses/detailed", { ...base, ...expenses, billable });
        await report("detailed.billable-" + label, "/reports/detailed", { ...base, ...detailed, billable });
    }
}

/** Who reads a time-off policy: one for everyone, one for a single person, one for nobody of the four. */
async function policyReaders({ call, make, name, users, roster }) {
    noNotices(roster);
    const approve = { requiresApproval: true, specificMembers: false, teamManagers: false, userIds: [] };
    const policies = {
        everyone: await make("policy", "owner", "policy.everyone", { name: name("everyone"), timeUnit: "DAYS", approve, everyoneIncludingNew: true }),
        member: await make("policy", "owner", "policy.member", { name: name("one-person"), timeUnit: "DAYS", approve, everyoneIncludingNew: false, users: person(users.member) }),
        owner: await make("policy", "owner", "policy.owner", { name: name("owner-only"), timeUnit: "HOURS", approve, everyoneIncludingNew: false, users: person(users.owner) }),
    };
    for (const role of ALL_ROLES) {
        for (const [label, { id }] of Object.entries(policies)) await call(role, "read." + label, "GET", "/time-off/policies/" + id);
        await call(role, "list", "GET", "/time-off/policies", { query: PAGE });
        await call(role, "read.never", "GET", "/time-off/policies/" + UNKNOWN);
    }
}

/** What each role sees of entries: its own ones with hydrated=true, and the list of another person with a short date. */
async function otherEntries({ call, make, name, users }) {
    const project = await make("project", "owner", "project", { name: name("own"), isPublic: true, billable: true });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" });
    const tag = await make("tag", "owner", "tag", { name: name("tag") });
    const window = { ...PAGE, start: "2016-06-06T00:00:00Z", end: "2016-06-08T00:00:00Z" };
    const ids = {};
    for (const role of ALL_ROLES) {
        ids[role] = (await make("entry", role, "entry", { ...span("2016-06-07T08:00:00Z", HOURS), projectId: project.id, taskId: task.id, tagIds: [tag.id], description: name(role), billable: true })).id;
    }
    for (const role of ALL_ROLES) {
        for (const hydrated of [undefined, "true"]) {
            const query = hydrated ? { hydrated } : undefined, label = hydrated ? ".hydrated" : "";
            await call(role, "own.read" + label, "GET", "/time-entries/" + ids[role], { query });
            await call(role, "own.list" + label, "GET", "/user/" + users[role] + "/time-entries", { query: { ...window, ...query } });
        }
    }
    for (const reader of ["team_manager", "member"]) {
        for (const other of ["owner", reader === "member" ? "team_manager" : "member"]) {
            await call(reader, "other.read.of-" + other, "GET", "/time-entries/" + ids[other]);
            await call(reader, "other.read.hydrated.of-" + other, "GET", "/time-entries/" + ids[other], { query: { hydrated: "true" } });
            await call(reader, "other.list.of-" + other, "GET", "/user/" + users[other] + "/time-entries", { query: window });
            await call(reader, "other.list.hydrated.of-" + other, "GET", "/user/" + users[other] + "/time-entries", { query: { ...window, hydrated: "true" } });
        }
    }
    // A bound that is no full time, first for a list that the caller may read and then for one that it may not.
    for (const [label, bound] of Object.entries({ "start-date": { start: "2024-03-04" }, "end-date": { end: "2024-03-04" }, "start-text": { start: "zz" }, "page-zero": { page: "0" }, "page-text": { page: "zz" }, "page-size-zero": { "page-size": "0" } })) {
        await call("member", "bound." + label + ".own", "GET", "/user/" + users.member + "/time-entries", { query: bound });
        await call("member", "bound." + label + ".other", "GET", "/user/" + users.owner + "/time-entries", { query: bound });
        await call("team_manager", "bound." + label + ".other", "GET", "/user/" + users.owner + "/time-entries", { query: bound });
    }
    await call("member", "other.list.never", "GET", "/user/" + UNKNOWN + "/time-entries", { query: window });
}

/** The update of a whole series: its repeat rule, a start and an end in the body, and the same request from a later row. */
async function seriesUpdate({ call, make, quiet, claim, name, users }) {
    const project = await make("project", "owner", "project", { name: name("series"), isPublic: true });
    const window = { ...PAGE, start: "2097-01-01T00:00:00Z", end: "2098-01-01T00:00:00Z" };
    const list = (label) => call("owner", label + ".list", "GET", "/scheduling/assignments/all", { query: window });
    const series = async (label, weeks = 4) => {
        const body = { userId: users.member, projectId: project.id, start: "2097-06-03T00:00:00Z", end: "2097-06-04T00:00:00Z", hoursPerDay: 2, note: name(label), recurringAssignment: { repeat: true, weeks } };
        const { status, data } = await call("owner", label + ".create", "POST", "/scheduling/assignments/recurring", { body });
        if (status !== 201) throw new Error("no series");
        for (const row of data) claim("assignment", row.id);
        return data;
    };
    const update = (label, id, body) => call("owner", label + ".update", "PUT", "/scheduling/assignments/series/" + id, { body });
    const clear = async () => {
        const { data } = await quiet("owner", "GET", "/scheduling/assignments/all", { query: window });
        for (const { id } of data.filter(({ projectId }) => projectId === project.id)) await quiet("owner", "DELETE", "/scheduling/assignments/recurring/" + id, { query: { seriesUpdateOption: "THIS_ONE" } });
    };
    const cases = {
        "longer": [0, { repeat: true, weeks: 6 }], "shorter": [0, { repeat: true, weeks: 2 }], "no-repeat": [0, { repeat: false, weeks: 4 }],
        "with-dates": [0, { repeat: true, weeks: 4, start: "2097-07-01T00:00:00Z", end: "2097-07-02T00:00:00Z" }], "with-dates-longer": [0, { repeat: true, weeks: 6, start: "2097-07-01T00:00:00Z", end: "2097-07-02T00:00:00Z" }],
        "second-row": [1, { repeat: true, weeks: 6 }], "second-row-same": [1, { repeat: true, weeks: 4 }], "second-row-shorter": [1, { repeat: true, weeks: 2 }], "third-row": [2, { repeat: true, weeks: 6 }], "last-row": [3, { repeat: true, weeks: 6 }],
        "second-row-with-dates": [1, { repeat: true, weeks: 4, start: "2097-07-01T00:00:00Z", end: "2097-07-02T00:00:00Z" }], "second-row-no-repeat": [1, { repeat: false, weeks: 4 }],
    };
    for (const [label, [index, body]] of Object.entries(cases)) {
        const rows = await series(label);
        await update(label, rows[index].id, body);
        await list(label);
        await clear();
    }
}

/** Which drafts a publication reaches: by the period alone, by people and by the name of a project. */
async function publish({ call, make, quiet, name, users, roster }) {
    noNotices(roster);
    const window = { ...PAGE, start: "2096-03-01T00:00:00Z", end: "2096-06-01T00:00:00Z" };
    if ((await quiet("owner", "GET", "/scheduling/assignments/all", { query: window })).data.length) throw new Error("the period holds assignments already");
    const alpha = await make("project", "owner", "project.alpha", { name: name("alpha"), isPublic: true }), beta = await make("project", "owner", "project.beta", { name: name("beta"), isPublic: true });
    const day = (week, offset) => iso(Date.parse("2096-03-05T00:00:00Z") + (7 * week + offset) * DAY * 1000);
    const filters = {
        "one-person": { userFilter: person(users.member) },
        "not-one-person": { userFilter: { ...person(users.member), contains: "DOES_NOT_CONTAIN" } },
        "nobody": { userFilter: { ids: [], contains: "CONTAINS", status: "ALL" } },
        "not-nobody": { userFilter: { ids: [], contains: "DOES_NOT_CONTAIN", status: "ALL" } },
        "project-name": { search: alpha.name },
        "view-team": { viewType: "TEAM" },
        "no-filter": {},
    };
    for (const [week, [label, filter]] of Object.entries(filters).entries()) {
        const period = { start: day(week, 0), end: day(week, 6) }, draft = { ...period, end: day(week, 1), hoursPerDay: 2 };
        const made = [await make("assignment", "owner", label + ".draft-of-member", { ...draft, userId: users.member, projectId: alpha.id }),
            await make("assignment", "owner", label + ".draft-of-owner", { ...draft, userId: users.owner, projectId: beta.id })];
        for (const role of week ? [] : ["team_manager", "member"]) await call(role, label + ".publish", "PUT", "/scheduling/assignments/publish", { body: { ...period, notifyUsers: false, ...filter } });
        await call("owner", label + ".publish", "PUT", "/scheduling/assignments/publish", { body: { ...period, notifyUsers: false, ...filter } });
        await call("owner", label + ".list", "GET", "/scheduling/assignments/all", { query: { ...PAGE, ...period } });
        // The list has no field for it. The totals filter by it, and the reply of a delete shows it.
        for (const statusFilter of ["PUBLISHED", "UNPUBLISHED"]) await call("owner", label + ".totals." + statusFilter, "POST", "/scheduling/assignments/projects/totals", { body: { ...period, statusFilter, page: 1, pageSize: 50 } });
        if (!week) await call("admin", label + ".publish-again", "PUT", "/scheduling/assignments/publish", { body: { ...period, notifyUsers: false } });
        for (const { id } of made) await call("owner", label + ".delete", "DELETE", "/scheduling/assignments/recurring/" + id, { query: { seriesUpdateOption: "THIS_ONE" } });
    }
}

/** A task with rates: who reads them from the task, from an entry of it and from a report. */
async function taskRates({ call, make, name, users }) {
    const project = await make("project", "owner", "project", { name: name("rates"), isPublic: true, billable: true, hourlyRate: { amount: 5000 }, costRate: { amount: 2000 } });
    const tail = "/projects/" + project.id + "/tasks", since = { since: "2016-01-01T00:00:00Z" };
    const task = await make("task", "owner", "task", { name: name("task") }, { tail }), bare = await make("task", "owner", "task.without-rates", { name: name("bare") }, { tail });
    for (const role of ["member", "team_manager", "owner"]) {
        await call(role, "set.hourly-rate", "PUT", tail + "/" + task.id + "/hourly-rate", { body: { amount: 7000, ...since } });
        await call(role, "set.cost-rate", "PUT", tail + "/" + task.id + "/cost-rate", { body: { amount: 3000, ...since } });
    }
    const entries = {};
    for (const role of ["member", "owner"]) {
        entries[role] = await make("entry", role, "entry", { ...span("2016-07-05T08:00:00Z", HOURS), projectId: project.id, taskId: task.id, description: name(role), billable: true });
    }
    for (const role of ALL_ROLES) {
        await call(role, "task", "GET", tail + "/" + task.id);
        await call(role, "tasks", "GET", tail, { query: PAGE });
        await call(role, "project", "GET", "/projects/" + project.id);
        await call(role, "project.hydrated", "GET", "/projects/" + project.id, { query: { hydrated: "true" } });
        await call(role, "projects", "GET", "/projects", { query: { ...PAGE, name: project.name, hydrated: "true" } });
        if (entries[role]) {
            await call(role, "entry", "GET", "/time-entries/" + entries[role].id);
            await call(role, "entry.hydrated", "GET", "/time-entries/" + entries[role].id, { query: { hydrated: "true" } });
        }
    }
    await call("owner", "entry.of-member", "GET", "/time-entries/" + entries.member.id);
    await call("owner", "task.without-rates", "GET", tail + "/" + bare.id);
}

/** Members who are no longer active: which lists of people hold them, and whether their time entries still answer. Read only. */
async function inactiveMembers({ call, quiet }) {
    const { data: { memberships } } = await quiet("owner", "GET", "");
    const gone = memberships.filter(({ membershipStatus }) => membershipStatus === "INACTIVE").map(({ userId }) => userId);
    if (!gone.length) throw new Error("the workspace has no inactive member");
    const people = (list) => list.map((user) => ({ id: user.id, status: user.status, memberships: user.memberships.map(({ membershipType, membershipStatus }) => ({ membershipType, membershipStatus })) }));
    for (const role of ALL_ROLES) {
        for (const status of [undefined, "ALL", "ACTIVE", "INACTIVE"]) {
            const label = "." + (status ?? "no-status");
            await call(role, "users" + label, "GET", "/users", { query: { ...PAGE, memberships: "WORKSPACE", ...(status && { status }) }, all: true, keep: people });
            await call(role, "users-filter" + label, "POST", "/users/info", { body: { page: 1, pageSize: 200, memberships: "WORKSPACE", ...(status && { status }) }, all: true, keep: people });
        }
    }
    // Real entries of the workspace: a row keeps the IDs and the state.
    const entry = ({ id, userId, type, isLocked }) => ({ id, userId, type, isLocked });
    for (const user of gone) {
        for (const role of ALL_ROLES) {
            const query = { "page-size": "3" }, tail = "/user/" + user + "/time-entries";
            const { data } = await call(role, "entries", "GET", tail, { query, all: true, keep: (list) => list.map(entry) });
            await call(role, "entries-hydrated", "GET", tail, { query: { ...query, hydrated: "true" }, all: true, keep: (list) => list.map(entry) });
            if (data.length) await call(role, "entry", "GET", "/time-entries/" + data[0].id, { all: true, keep: entry });
        }
    }
    const year = reportOf(new Date().getUTCFullYear() + "-01-01", 365), page = { detailedFilter: { page: 1, pageSize: 1 } };
    const totals = (report) => ({ totals: report.totals.map((total) => total && { entriesCount: total.entriesCount }) });
    for (const status of ["ALL", "ACTIVE", "INACTIVE"]) {
        await call("owner", "detailed." + status, "POST", "/reports/detailed", { body: { ...year, ...page, users: { ids: gone, contains: "CONTAINS", status } }, all: true, keep: totals });
    }
    await call("owner", "summary.no-people-filter", "POST", "/reports/summary", { body: { ...year, summaryFilter: { groups: ["USER"] } }, all: true,
        keep: ({ groupOne }) => ({ groupOne: groupOne.filter(({ _id }) => gone.includes(_id)).map(({ _id }) => ({ _id })) }) });
}

export const topics = {
    submissions: { description: "A time entry and an expense of the member: new, submitted, with the submission withdrawn, and rejected. Reads, reports and the approvalState filter.", run: submitted },
    "approved-records": { existing: true, description: "Approved time entries and an approved expense that the workspace already had, read only: the detailed report and the expense report with each value of the approvalState filter, and the reads. A row keeps the fields about the state of a record and leaves out the rest; digits of an approval time are zeros.", run: approvedRecords },
    invoiced: { description: "A time entry and an expense that are marked as invoiced or stand on an invoice: reads, reports and the invoicingState filter.", run: invoiced },
    "empty-report-filters": { description: "Report filters with an empty list of IDs, and the values of the billable filter of the expense report and the detailed report.", run: reportFilters },
    "inactive-members": { existing: true, description: "Members who are no longer active, read only: the lists of people with each membership status, their time entries, and the status of the report's filter for people. A row keeps IDs, types and states.", run: inactiveMembers },
    "policy-readers": { description: "Which roles read a time-off policy for everyone, for the member and for the owner only.", run: policyReaders },
    "other-entries": { description: "What each role sees of time entries: its own ones with hydrated=true, those of another person, and a bound that is no full time.", run: otherEntries },
    "series-update": { description: "The update of a series of scheduling assignments: its weeks, a start and an end in the body, and the same request for a later row.", run: seriesUpdate },
    "scheduling-publish": { description: "Which draft assignments a publication reaches: by the period, by people and by the name of a project. Nobody was notified.", run: publish },
    "task-rates": { description: "A task with an hourly rate and a cost rate: who sets them, and who reads them from the task, its project and its time entries.", run: taskRates },
};
