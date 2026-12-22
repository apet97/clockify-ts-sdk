// The topics of whole-reply-probe.mjs. Each one makes the records that it needs and sends its requests in order, so that
// a row shows the state that the rows before it made. Nothing here invites a person, or changes a profile, a role or a status.
import { DEVELOPER_WORKSPACE as ws } from "./developer-recording.mjs";
import { claimsOf } from "./addon-token-probe.mjs";
import { installation } from "./addon-user-token-probe.mjs";
import { ALL_ROLES, HOURS, PAGE, READS, UNKNOWN, emptyRange, iso, noNotices, nowPlus, oneOf, pause, reportOf, span, watch } from "./whole-reply-helpers.mjs";
import { scope } from "./whole-reply-leave.mjs";


/** What people see of roles, and who the caller is. */
async function roles({ call, users }) {
    for (const role of ALL_ROLES) await call(role, "caller", "GET", "/user", { outside: true, all: true });
    // Other workspaces of the same person stay out of the file.
    for (const role of ALL_ROLES) {
        await call(role, "workspaces", "GET", "/workspaces", { outside: true, all: true, keep: (list) => list.filter(({ id }) => id === ws) });
    }
    for (const role of ALL_ROLES) {
        await call(role, "roles.list", "GET", "/users", { query: { ...PAGE, "include-roles": "true" }, all: true });
        await call(role, "roles.filter", "POST", "/users/info", { body: { includeRoles: true, pageSize: 200 }, all: true });
    }
    for (const held of ["WORKSPACE_ADMIN", "OWNER", "TEAM_MANAGER", "PROJECT_MANAGER"]) {
        await call("owner", "roles.filter." + held, "POST", "/users/info", { body: { includeRoles: true, roles: [held], pageSize: 200 }, all: true });
    }
    await call("owner", "roles.left-out", "POST", "/users/info", { body: { roles: ["TEAM_MANAGER"], pageSize: 200 }, all: true });
    for (const accountStatuses of [["LIMITED"], ["LIMITED_DELETED"], ["PENDING_EMAIL_VERIFICATION"], ["NOT_REGISTERED"], ["DELETED"], ["ACTIVE"]]) {
        await call("owner", "accounts." + accountStatuses, "POST", "/users/info", { body: { accountStatuses, pageSize: 200 }, all: true,
            keep: (list) => list.map(({ id, status }) => ({ id, status })) });
    }
    for (const person of ["member", "team_manager"]) {
        for (const role of ALL_ROLES) await call(role, "managers.of-" + person, "GET", "/users/" + users[person] + "/managers", { query: PAGE, all: true });
    }
}

/** Twenty reads of the same workspace: which lists of its settings change their order. */
async function settingsOrder({ call }) {
    for (let i = 0; i < 20; i++) {
        await call("owner", "workspace.order", "GET", "", { all: true, keep: ({ id, workspaceSettings: { approvalSettings, expenseApprovalSettings, workingDays } }) =>
            ({ id, workspaceSettings: { approvalSettings, expenseApprovalSettings, workingDays } }) });
    }
}

/** What an update keeps when it leaves a field out, and what a write on a deleted entry answers. */
async function entryUpdates({ call, make, name, users }) {
    const paid = await make("project", "owner", "project.billable", { name: name("paid"), isPublic: true, billable: true });
    const unpaid = await make("project", "owner", "project.not-billable", { name: name("unpaid"), isPublic: true, billable: false });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + paid.id + "/tasks" });
    const tags = [await make("tag", "owner", "tag", { name: name("tag-one") }), await make("tag", "owner", "tag", { name: name("tag-two") })];
    const field = await make("field", "owner", "field", { name: name("field"), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" });
    for (const [index, role] of ["owner", "member"].entries()) {
        const full = { ...span("2018-02-0" + (5 + index) + "T08:00:00Z", HOURS), description: name("entry"), projectId: paid.id, taskId: task.id,
            tagIds: tags.map(({ id }) => id), billable: true, type: "REGULAR", customFields: [{ customFieldId: field.id, value: name("value") }] };
        const entry = await make("entry", role, "update.create", full);
        const path = "/time-entries/" + entry.id;
        const without = async (label, body, ...fields) => {
            await call(role, "update." + label + ".before", "PUT", path, { body });
            await call(role, "update." + label, "PUT", path, { body: Object.fromEntries(Object.entries(body).filter(([key]) => !fields.includes(key))) });
            await call(role, "update." + label + ".read", "GET", path);
        };
        for (const key of ["description", "tagIds", "customFields", "billable", "taskId", "type", "projectId", "end"]) await without("without-" + key, full, key);
        await without("without-projectId-and-taskId", full, "projectId", "taskId");
        await without("without-four", full, "description", "tagIds", "customFields", "billable");
        await without("without-type.break", { ...full, type: "BREAK", billable: false }, "type");
        // The entry says the opposite of its project.
        await without("without-billable.false-on-billable", { ...full, billable: false }, "billable");
        await without("without-billable.true-on-not-billable", { ...full, projectId: unpaid.id, taskId: undefined, billable: true }, "billable");
        await without("without-billable.false-on-not-billable", { ...full, projectId: unpaid.id, taskId: undefined, billable: false }, "billable");
        // The project changes and the flag is left out.
        await call(role, "update.move.before", "PUT", path, { body: { ...full, billable: true } });
        await call(role, "update.move-to-not-billable.without-billable", "PUT", path, { body: { ...full, projectId: unpaid.id, taskId: undefined, billable: undefined } });
        await call(role, "update.move-to-billable.without-billable", "PUT", path, { body: { ...full, billable: undefined } });

        const body = { ...full, description: name("deleted") };
        const gone = await make("entry", role, "deleted.create", body);
        const at = "/time-entries/" + gone.id;
        await call(role, "existing.patch", "PATCH", at, { body: { description: name("patched") }, unrouted: true });
        await call(role, "deleted.delete", "DELETE", at);
        await call(role, "deleted.read", "GET", at);
        await call(role, "deleted.update", "PUT", at, { body });
        await call(role, "deleted.update.empty", "PUT", at, { body: {} });
        await call(role, "deleted.patch", "PATCH", at, { body: { description: name("patched") }, unrouted: true });
        await call(role, "deleted.delete-again", "DELETE", at);
        await call(role, "deleted.duplicate", "POST", "/user/" + users[role] + "/time-entries/" + gone.id + "/duplicate");
        await call(role, "deleted.bulk-update", "PUT", "/user/" + users[role] + "/time-entries", { body: [{ id: gone.id, ...body }] });
        await call(role, "deleted.bulk-delete", "DELETE", "/user/" + users[role] + "/time-entries", { query: { "time-entry-ids": gone.id } });
        await call(role, "deleted.mark-invoiced", "PATCH", "/time-entries/invoiced", { body: { timeEntryIds: [gone.id], invoiced: true } });
        await call(role, "deleted.list", "GET", "/user/" + users[role] + "/time-entries", { query: { ...PAGE, start: "2018-02-01T00:00:00Z", end: "2018-02-10T00:00:00Z" } });
        await call(role, "never.read", "GET", "/time-entries/" + UNKNOWN);
        await call(role, "never.update", "PUT", "/time-entries/" + UNKNOWN, { body });
    }
}

/** The longest entry. */
async function entryLength({ call, make, claim, name, users }) {
    const project = await make("project", "owner", "project", { name: name("long"), isPublic: true });
    const limit = 999 * HOURS;
    for (const [index, role] of ["owner", "member"].entries()) {
        const start = "2018-0" + (3 + index * 2) + "-01T00:00:00Z", body = { projectId: project.id, description: name("long") };
        const created = async (label, path, seconds, query) => {
            const { status, data } = await call(role, label, "POST", path, { body: { ...body, ...span(start, seconds) }, query });
            if (status === 201) claim("entry", data.id);
            return data?.id;
        };
        await created("create.999h", "/time-entries", limit);
        await created("create.999h-1s", "/time-entries", limit + 1);
        if (role === "owner") {
            await created("create-for-user.999h", "/user/" + users.member + "/time-entries", limit);
            await created("create-for-user.999h-1s", "/user/" + users.member + "/time-entries", limit + 1);
        }
        const id = await created("update.create", "/time-entries", HOURS), path = "/time-entries/" + id;
        await call(role, "update.999h", "PUT", path, { body: { ...body, ...span(start, limit) } });
        await call(role, "update.999h.read", "GET", path);
        await call(role, "update.999h-1s", "PUT", path, { body: { ...body, ...span(start, limit + 1) } });
        await call(role, "update.999h-1s.read", "GET", path);
        const many = "/user/" + users[role] + "/time-entries";
        await call(role, "bulk-update.999h-1s", "PUT", many, { body: [{ id, ...body, ...span(start, limit + 1) }] });
        await call(role, "bulk-update.999h", "PUT", many, { body: [{ id, ...body, ...span(start, limit) }] });
        await call(role, "bulk-update.read", "GET", path);
    }
}

/** Entries of the type BREAK in each report. The days hold no other entry of the two people. */
async function breaks({ call, make, quiet, name, users }) {
    const range = { dateRangeStart: "2018-06-04T00:00:00.000Z", dateRangeEnd: "2018-06-10T23:59:59.999Z" };
    const people = { ids: [users.owner, users.member], contains: "CONTAINS", status: "ALL" };
    const base = { ...range, timeZone: "UTC", exportType: "JSON", amountShown: "EARNED", users: people };
    const kinds = { detailed: { detailedFilter: { page: 1, pageSize: 50 } }, summary: { summaryFilter: { groups: ["USER", "PROJECT", "TIMEENTRY"] } },
        weekly: { weeklyFilter: { group: "USER", subgroup: "TIME" } }, attendance: { attendanceFilter: { page: 1, pageSize: 50 } } };
    for (const user of [users.owner, users.member]) {
        const { data } = await quiet("owner", "GET", "/user/" + user + "/time-entries", { query: { start: "2018-06-03T00:00:00Z", end: "2018-06-12T00:00:00Z" } });
        if (data.length) throw new Error("the week of the reports is not empty");
    }
    const project = await make("project", "owner", "project", { name: name("breaks"), isPublic: true, billable: true });
    await make("entry", "owner", "entry.regular", { ...span("2018-06-05T08:00:00Z", 2 * HOURS), projectId: project.id, description: name("work"), billable: true, type: "REGULAR" });
    await make("entry", "owner", "entry.break-billable", { ...span("2018-06-05T10:00:00Z", HOURS / 2), projectId: project.id, description: name("break-billable"), billable: true, type: "BREAK" });
    await make("entry", "owner", "entry.break", { ...span("2018-06-06T10:00:00Z", HOURS / 4), projectId: project.id, description: name("break"), billable: false, type: "BREAK" });
    await make("entry", "member", "entry.break-of-member", { ...span("2018-06-06T12:00:00Z", HOURS), projectId: project.id, description: name("break-member"), type: "BREAK" });
    await make("entry", "owner", "entry.regular-not-billable", { ...span("2018-06-07T08:00:00Z", 3 * HOURS), projectId: project.id, description: name("work-free"), billable: false, type: "REGULAR" });
    await call("owner", "entry.break-without-project", "POST", "/time-entries", { body: { ...span("2018-06-07T10:00:00Z", HOURS), description: name("break-loose"), type: "BREAK" } })
        .then(({ status, data }) => { if (status === 201) throw new Error("a break without a project was accepted: " + data.id); });
    for (const [report, filter] of Object.entries(kinds)) await call("owner", "report." + report, "POST", "/reports/" + report, { body: { ...base, ...filter }, all: true });
    await call("owner", "report.weekly.no-amounts", "POST", "/reports/weekly", { body: { ...base, ...kinds.weekly, amountShown: "HIDE_AMOUNT" }, all: true });
    for (const groups of [["DATE"], ["PROJECT"], ["USER"]]) {
        await call("owner", "report.summary." + groups, "POST", "/reports/summary", { body: { ...base, summaryFilter: { groups } }, all: true });
    }
    // The document has no filter by type. These are the names that a client could try, on the detailed report.
    for (const [label, filter] of Object.entries({ "types-break": { types: ["BREAK"] }, "types-regular": { types: ["REGULAR"] }, "type-break": { type: "BREAK" }, "type-list": { type: ["BREAK"] },
        "time-entry-types": { timeEntryTypes: ["BREAK"] }, "entry-types": { entryTypes: ["BREAK"] }, "types-unknown": { types: ["ZZ"] },
        "in-detailed-filter": { detailedFilter: { page: 1, pageSize: 50, types: ["BREAK"] } } })) {
        await call("owner", "report.detailed." + label, "POST", "/reports/detailed", { body: { ...base, ...kinds.detailed, ...filter }, all: true });
    }
    for (const billable of [true, false]) {
        await call("owner", "report.detailed.billable-" + billable, "POST", "/reports/detailed", { body: { ...base, ...kinds.detailed, billable }, all: true });
        await call("owner", "report.summary.billable-" + billable, "POST", "/reports/summary", { body: { ...base, ...kinds.summary, billable }, all: true });
    }
}

/** What the three lists of entity changes show after a create, an update and a delete, and how long after it. */
async function entityChanges({ call, make, until, name, users }) {
    const start = nowPlus(-1_000), end = () => nowPlus(60_000), limit = "200";
    const records = {};
    const project = await make("project", "owner", "create.project", { name: name("changes"), isPublic: true });
    const makers = {
        PROJECTS: async () => project,
        CLIENTS: () => make("client", "owner", "create.client", { name: name("client") }),
        TASKS: () => make("task", "owner", "create.task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" }),
        TAGS: () => make("tag", "owner", "create.tag", { name: name("tag") }),
        TIME_ENTRY: () => make("entry", "owner", "create.entry", { ...span("2018-07-02T08:00:00Z", HOURS), projectId: project.id, description: name("entry") }),
        USER_GROUPS: () => make("group", "owner", "create.group", { name: name("group") }),
        CUSTOM_FIELDS: () => make("field", "owner", "create.field", { name: name("field"), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" }),
        HOLIDAYS: () => make("holiday", "owner", "create.holiday", { name: name("holiday"), datePeriod: { startDate: "2018-07-04", endDate: "2018-07-04" }, occursAnnually: false,
            everyoneIncludingNew: false, users: { ids: [users.owner], contains: "CONTAINS", status: "ALL" } }),
    };
    for (const [type, create] of Object.entries(makers)) {
        records[type] = await create();
        const { data: { id } } = { data: records[type] }, sinceMs = Date.now();
        const of = (from) => ({ query: () => ({ type, start: from, end: end(), limit }) });
        await until("owner", "created." + type, "GET", "/entities/created", of(start), (list) => list.some((item) => JSON.stringify(item).includes(id)), { sinceMs });
    }
    for (const text of ["tag-two", "tag-three"]) await make("tag", "owner", "create." + text, { name: name(text) });
    await until("owner", "created.three", "GET", "/entities/created", { query: () => ({ type: "TAGS", start, end: end(), limit }) }, (list) => list.length === 3, { sinceMs: Date.now() });
    for (const [size, pages] of [["1", ["0", "1", "2", "3", "4", "-1"]], ["2", ["0", "1", "2", "3"]]]) {
        for (const page of pages) await call("owner", "created.limit-" + size + ".page-" + page, "GET", "/entities/created", { query: { type: "TAGS", start, end: end(), limit: size, page } });
        await call("owner", "created.limit-" + size + ".no-page", "GET", "/entities/created", { query: { type: "TAGS", start, end: end(), limit: size } });
    }
    const bulk = await make("entry", "owner", "create.entry-two", { ...span("2018-07-02T10:00:00Z", HOURS), projectId: project.id, description: name("entry-two") });

    // Clockify leaves a record out of the updated and the deleted list when the range also holds its creation.
    await pause(2_500);
    const between = nowPlus(0);
    await pause(1_500);
    const entry = { ...span("2018-07-02T08:00:00Z", HOURS), projectId: project.id };
    const updates = {
        PROJECTS: ["PUT", "/projects/" + project.id, { name: name("changes-b") }],
        CLIENTS: ["PUT", "/clients/" + records.CLIENTS.id, { name: name("client-b") }],
        TASKS: ["PUT", "/projects/" + project.id + "/tasks/" + records.TASKS.id, { name: name("task-b") }],
        TAGS: ["PUT", "/tags/" + records.TAGS.id, { name: name("tag-b") }],
        TIME_ENTRY: ["PUT", "/time-entries/" + records.TIME_ENTRY.id, { ...entry, description: name("entry-b") }],
        USER_GROUPS: ["PUT", "/user-groups/" + records.USER_GROUPS.id, { name: name("group-b") }],
    };
    const shows = (type) => (list) => list.some((item) => JSON.stringify(item).includes(records[type].id));
    for (const [type, [method, tail, body]] of Object.entries(updates)) {
        const { receivedMs } = await call("owner", "update." + type, method, tail, { body });
        await until("owner", "updated." + type, "GET", "/entities/updated", { query: () => ({ type, start: between, end: end(), limit }) }, shows(type), { sinceMs: receivedMs, forMs: 90_000, everyMs: 500 });
        await call("owner", "updated." + type + ".since-before-create", "GET", "/entities/updated", { query: { type, start, end: end(), limit } });
        await call("owner", "created." + type + ".after-update", "GET", "/entities/created", { query: { type, start, end: end(), limit } });
        await call("owner", "created." + type + ".since-after-create", "GET", "/entities/created", { query: { type, start: between, end: end(), limit } });
    }

    const removals = {
        TIME_ENTRY: ["/time-entries/" + records.TIME_ENTRY.id], TASKS: ["/projects/" + project.id + "/tasks/" + records.TASKS.id], TAGS: ["/tags/" + records.TAGS.id],
        CLIENTS: ["/clients/" + records.CLIENTS.id, { name: name("client-b"), archived: true }], PROJECTS: ["/projects/" + project.id, { archived: true }],
        USER_GROUPS: ["/user-groups/" + records.USER_GROUPS.id], CUSTOM_FIELDS: ["/custom-fields/" + records.CUSTOM_FIELDS.id], HOLIDAYS: ["/holidays/" + records.HOLIDAYS.id],
    };
    const deleted = {};
    await call("owner", "delete.TIME_ENTRY.bulk", "DELETE", "/user/" + users.owner + "/time-entries", { query: { "time-entry-ids": bulk.id } });
    for (const [type, [tail, archive]] of Object.entries(removals)) {
        if (archive) await call("owner", "archive." + type, "PUT", tail, { body: archive });
        await pause(1_100);
        const from = nowPlus(0);
        deleted[type] = (await call("owner", "delete." + type, "DELETE", tail)).receivedMs;
        // A delete can touch records that it does not name. The reply leaves out what the run did not make, and counts it in `dropped`.
        await call("owner", "updated.HOLIDAYS.after-delete-of-" + type, "GET", "/entities/updated", { query: { type: "HOLIDAYS", start: from, end: end(), limit } });
    }
    await Promise.all(Object.entries(deleted).map(([type, sinceMs]) => until("owner", "deleted." + type, "GET", "/entities/deleted",
        { query: () => ({ type, start: between, end: end(), limit }) }, shows(type), { sinceMs, forMs: 240_000, everyMs: 1_000 })));
    for (const type of Object.keys(removals)) {
        for (const list of ["created", "updated"]) await call("owner", list + "." + type + ".after-delete", "GET", "/entities/" + list, { query: { type, start: between, end: end(), limit } });
        await call("owner", "created." + type + ".after-delete.since-before-create", "GET", "/entities/created", { query: { type, start, end: end(), limit } });
        await call("owner", "deleted." + type + ".since-before-create", "GET", "/entities/deleted", { query: { type, start, end: end(), limit } });
    }
    for (const role of ["admin", "team_manager", "member"]) {
        for (const list of ["created", "updated", "deleted"]) await call(role, list + ".as-" + role, "GET", "/entities/" + list, { query: { type: "TAGS", start: between, end: end(), limit } });
    }
}

/** The flag of an assignment after an update without `billable`, by the admin and by the owner, and the lists of changes for assignments and invoices. */
async function assignmentChanges({ call, make, until, name, users, roster }) {
    noNotices(roster); // so nobody gets an email about a plan
    const from = nowPlus(-1_000), end = () => nowPlus(60_000), limit = "50", type = "SCHEDULED_ASSIGNMENT";
    const project = await make("project", "owner", "project", { name: name("plan"), isPublic: true, billable: true });
    const days = { start: "2098-06-02T00:00:00Z", end: "2098-06-04T00:00:00Z", hoursPerDay: 2 };
    const { id } = await make("assignment", "owner", "assignment", { ...days, userId: users.member, projectId: project.id, note: name("note"), billable: false });
    const one = "/scheduling/assignments/recurring/" + id, holds = (list) => JSON.stringify(list).includes(id);
    const read = (label) => call("owner", label, "GET", "/scheduling/assignments/all", { query: { ...PAGE, start: "2098-05-31T00:00:00Z", end: "2098-07-01T00:00:00Z" } });
    const changes = (list, start, sinceMs, forMs) => until("owner", "changes." + list, "GET", "/entities/" + list, { query: () => ({ type, start, end: end(), limit }) }, holds, { sinceMs, forMs, everyMs: 500 });
    await read("made");
    await changes("created", from, Date.now(), 10_000);
    await pause(2_500); // The updated and the deleted list leave a record out when the period also holds its creation.
    const between = nowPlus(0);
    await pause(1_500);
    let last;
    for (const role of ["admin", "owner"]) for (const turn of [1, 2, 3]) {
        await call("owner", "update-" + turn + ".by-" + role + ".flag-off", "PATCH", one, { body: { ...days, billable: false } });
        last = await call(role, "update-" + turn + ".by-" + role, "PATCH", one, { body: days });
        await read("update-" + turn + ".by-" + role + ".read");
    }
    await changes("updated", between, last.receivedMs, 60_000);
    const { receivedMs } = await call("owner", "delete", "DELETE", one, { query: { seriesUpdateOption: "THIS_ONE" } });
    await read("deleted");
    await changes("deleted", between, receivedMs, 60_000);
    // Only reads. live-other-types.json made two invoices before this period and deleted them in it.
    for (const list of ["created", "updated", "deleted"]) await call("owner", "invoices." + list, "GET", "/entities/" + list, { query: { type: "INVOICES", start: "2026-12-22T14:15:55Z", end: "2026-12-22T14:20:00Z", limit } });
}

/**
 * The `Date` header of five replies. `observed` gets it beside this computer's clock before and after the call. The header has
 * whole seconds, so with equal clocks it lies at most one second before `before` and never after `after`.
 */
async function dateHeader({ call, claim, name, users }) {
    const seen = [], timed = async (request) => {
        const before = Date.now(), { headers, row } = await request(), after = Date.now(), date = headers.get("date"), at = Date.parse(date);
        Object.assign(row.observed, { date, before: new Date(before).toISOString(), after: new Date(after).toISOString() });
        seen.push({ date, fits: at > before - 1000 && at <= after, beforeMs: at - before, afterMs: at - after });
    };
    let project;
    await timed(async () => {
        const answer = await call("owner", "project.create", "POST", "/projects", { body: { name: name("date"), isPublic: false } });
        project = answer.data;
        if (!project?.id) throw new Error("the project was not made: " + answer.status);
        claim("project", project.id, project.name);
        return answer;
    });
    await timed(() => call("owner", "project.read", "GET", "/projects/" + project.id));
    await timed(() => call("owner", "people", "GET", "/users", { query: PAGE }));
    await timed(() => call("owner", "entries", "GET", "/user/" + users.member + "/time-entries", { query: { "page-size": "1" } }));
    await timed(() => call("owner", "report", "POST", "/reports/detailed", { body: { ...reportOf("2014-03-03", 1, oneOf(users.member)), detailedFilter: { page: 1, pageSize: 50 } } }));
    const least = (key) => Math.min(...seen.map((item) => item[key])), most = (key) => Math.max(...seen.map((item) => item[key]));
    topics["date-header"].description += " Measured: " + seen.filter(({ date }) => date).length + " of " + seen.length + " replies have the header, and " + seen.filter(({ fits }) => fits).length +
        " fit equal clocks. Header minus the clock before the call: " + least("beforeMs") + " to " + most("beforeMs") + " ms; minus the clock after it: " + least("afterMs") + " to " + most("afterMs") + " ms.";
}

/**
 * Does a record count as updated when it loses a link? A project gives a field a value, a person leaves a project, and a tag, a
 * client, a task and a project are deleted. A direct update of another record (control) shows that the list is up to date.
 */
async function changeLinks({ call, quiet, make, claim, name, users, roster }) {
    noNotices(roster); // so nobody gets an email about a project or a task
    await emptyRange(quiet, "2018-03-05", 1, [users.owner]);
    const send = (label, method, tail, options) => call("owner", label, method, tail, options), hour = span("2018-03-05T08:00:00Z", HOURS);
    const tag = await make("tag", "owner", "tag", { name: name("tag") }), client = await make("client", "owner", "client", { name: name("client") });
    const project = await make("project", "owner", "project", { name: name("project"), clientId: client.id, isPublic: true }), at = "/projects/" + project.id;
    await send("project.join", "POST", at + "/memberships", { body: { userIds: [users.member], remove: false } });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: at + "/tasks" });
    const assigned = await make("task", "owner", "task-of-member", { name: name("task-2"), assigneeIds: [users.member] }, { tail: at + "/tasks" });
    const field = await make("field", "owner", "field", { name: name("field"), type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE" });
    const linked = await make("entry", "owner", "entry.linked", { ...hour, description: name("1"), projectId: project.id, taskId: task.id, tagIds: [tag.id] });
    // The workspace may ask for a project in each entry. Then the control entry gets one of its own.
    let other = await send("entry.control-without-project", "POST", "/time-entries", { body: { ...hour, description: name("2") } }), place = {};
    if (other.status === 201) claim("entry", other.data.id, name("2"));
    else {
        place = { projectId: (await make("project", "owner", "control-project", { name: name("control"), isPublic: true })).id };
        other = { data: await make("entry", "owner", "entry.control", { ...hour, ...place, description: name("2") }) };
    }
    const mark = async () => { await pause(2_000); const since = nowPlus(0); await pause(2_000); return since; };
    const updated = async (label, type, since, waitMs = 10_000) => { await pause(waitMs); await send(label, "GET", "/entities/updated", { query: { type, start: since, end: nowPlus(1_000), limit: "200" } }); };
    const control = (text) => send("control.entry-" + text, "PUT", "/time-entries/" + other.data.id, { body: { ...hour, ...place, description: name("2" + text) } });

    const first = await mark();
    await send("field.value-of-project", "PATCH", at + "/custom-fields/" + field.id, { body: { defaultValue: "zz", status: "VISIBLE" } });
    await updated("field.value-of-project.updated-fields", "CUSTOM_FIELDS", first);
    await send("control.field", "PUT", "/custom-fields/" + field.id, { body: { name: name("field-2"), type: "TXT", status: "INVISIBLE" } });
    await updated("control.field.updated-fields", "CUSTOM_FIELDS", first);

    const second = await mark();
    await send("member.leaves", "PATCH", at + "/memberships", { body: { memberships: [{ userId: users.owner }] } });
    await send("control.task", "PUT", at + "/tasks/" + task.id, { body: { name: name("task-b") } });
    await updated("member.leaves.updated-tasks", "TASKS", second);
    await send("client.archive", "PUT", "/clients/" + client.id, { body: { name: client.name, archived: true } });
    await send("task.finish", "PUT", at + "/tasks/" + task.id, { body: { name: name("task-b"), status: "DONE" } });
    await send("task-of-member.read", "GET", at + "/tasks/" + assigned.id);

    const third = await mark();
    await send("tag.delete", "DELETE", "/tags/" + tag.id);
    await send("client.delete", "DELETE", "/clients/" + client.id);
    await control("b");
    await updated("tag.delete.updated-entries", "TIME_ENTRY", third);
    await updated("client.delete.updated-projects", "PROJECTS", third, 0);

    const fourth = await mark();
    await send("task.delete", "DELETE", at + "/tasks/" + task.id);
    await control("c");
    await updated("task.delete.updated-entries", "TIME_ENTRY", fourth);
    await send("control.project", "PUT", at, { body: { name: project.name, archived: true } });
    await updated("control.project.updated-projects", "PROJECTS", third, 2_000);

    const fifth = await mark();
    await send("project.delete", "DELETE", at);
    await control("d");
    await updated("project.delete.updated-entries", "TIME_ENTRY", fifth);
    await send("entry.linked.read", "GET", "/time-entries/" + linked.id);
}

/** The order of three entries of the member with the same start, before and after an update of the middle one and of the first one, on two days. */
async function sameStartEntries({ call, quiet, make, name, users }) {
    await emptyRange(quiet, "2015-04-06", 2, [users.member]);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true });
    for (const day of ["2015-04-06", "2015-04-07"]) {
        const body = (text) => ({ ...span(day + "T09:00:00Z", HOURS), projectId: project.id, description: name(text) }), made = [];
        for (const text of ["one", "two", "three"]) {
            made.push(await make("entry", "member", day + ".create." + text, body(text)));
            await pause(2_100); // Entries that were created within one second can come in the other order.
        }
        const read = async (label) => {
            for (const [form, query] of [["list", {}], ["hydrated", { hydrated: "true" }]]) await call("member", day + "." + label + "." + form, "GET", "/user/" + users.member + "/time-entries", { query: { ...PAGE, start: day + "T00:00:00Z", end: day + "T23:59:59Z", ...query } });
        };
        await read("before");
        for (const [index, text] of [[1, "two"], [0, "one"]]) {
            await call("member", day + ".update." + text, "PUT", "/time-entries/" + made[index].id, { body: body(text + "-b") });
            await read("after-" + text);
        }
    }
}

/** Only reads: the deleted invoices of earlier runs, each over a period from just after its creation until the run was over. */
async function deletedInvoices({ call }) {
    for (const [run, start, end] of [["invoice-parts", "07:28:11", "07:30:00"], ["list-pages", "07:38:36", "07:40:30"], ["page-sizes", "13:17:03", "13:18:20"], ["more-time-forms", "13:18:26", "13:20:30"],
        ["empty-texts", "13:31:06", "13:33:00"], ["null-fields", "13:35:14", "13:38:00"], ["empty-filters", "14:09:49", "14:12:00"], ["other-types", "14:15:55", "14:20:00"], ["other-types.again", "14:15:55", "14:20:00"]]) {
        await call("owner", "deleted." + run, "GET", "/entities/deleted", { query: { type: "INVOICES", start: "2026-12-22T" + start + "Z", end: "2026-12-22T" + end + "Z", limit: "50" } });
    }
}

/** An assignment without a start or an end, and the assignments of a deleted project. */
async function assignments({ call, make, claim, name, users }) {
    const window = { ...PAGE, start: "2098-05-31T00:00:00Z", end: "2098-07-01T00:00:00Z" };
    const project = await make("project", "owner", "project", { name: name("plan"), isPublic: true });
    const whole = { userId: users.member, projectId: project.id, start: "2098-06-02T00:00:00Z", end: "2098-06-04T00:00:00Z", hoursPerDay: 2, note: name("note") };
    const list = (label, query = window) => call("owner", label, "GET", "/scheduling/assignments/all", { query });
    const first = await make("assignment", "owner", "create", whole);
    for (const [label, change] of Object.entries({ "no-start": { start: undefined }, "null-start": { start: null }, "empty-start": { start: "" }, "no-end": { end: undefined }, "null-end": { end: null },
        "empty-end": { end: "" }, "no-dates": { start: undefined, end: undefined }, "null-dates": { start: null, end: null } })) {
        const { status, data } = await call("owner", "create." + label, "POST", "/scheduling/assignments/recurring", { body: { ...whole, ...change } });
        if (status === 201) claim("assignment", (Array.isArray(data) ? data[0] : data).id);
        await call("owner", "update." + label, "PATCH", "/scheduling/assignments/recurring/" + first.id, { body: { ...whole, userId: undefined, projectId: undefined, ...change, seriesUpdateOption: "THIS_ONE" } });
    }
    await list("list");
    await call("owner", "project.archive", "PUT", "/projects/" + project.id, { body: { archived: true } });
    await list("list.project-archived");
    await call("owner", "project.delete", "DELETE", "/projects/" + project.id);
    await list("list.project-deleted");
    await call("owner", "totals.project-deleted", "GET", "/scheduling/assignments/projects/totals/" + project.id, { query: window });
    await call("owner", "user-totals.project-deleted", "GET", "/scheduling/assignments/users/" + users.member + "/totals", { query: window, all: true });
    await call("owner", "update.project-deleted", "PATCH", "/scheduling/assignments/recurring/" + first.id, { body: { ...whole, userId: undefined, projectId: undefined, hoursPerDay: 3, seriesUpdateOption: "THIS_ONE" } });
    await call("owner", "create.project-deleted", "POST", "/scheduling/assignments/recurring", { body: whole });
    await call("owner", "delete.project-deleted", "DELETE", "/scheduling/assignments/recurring/" + first.id, { query: { seriesUpdateOption: "THIS_ONE" } });
    await list("list.after-delete");
    // The same requests for an assignment that never existed.
    await call("owner", "update.never", "PATCH", "/scheduling/assignments/recurring/" + UNKNOWN, { body: { ...whole, userId: undefined, projectId: undefined, seriesUpdateOption: "THIS_ONE" } });
    await call("owner", "delete.never", "DELETE", "/scheduling/assignments/recurring/" + UNKNOWN, { query: { seriesUpdateOption: "THIS_ONE" } });
}

/** One walk over the pages of an unfiltered list: does it hold the archived and the hidden records too? */
async function wholeLists({ call, make, name }) {
    const walk = async (label, tail, query, items) => {
        const seen = [];
        for (let page = 1; page <= 100; page++) {
            const answer = await call("owner", label + ".page-" + page, "GET", tail, { query: { ...query, page: String(page) } });
            const rows = items(answer.data);
            seen.push(...rows.map(({ id }) => id));
            answer.row.listed = rows.length;
            // A list without the header is whole, or repeats itself.
            if (answer.headers.get("Last-Page") !== "false") break;
        }
        return seen;
    };
    for (const text of ["group-a", "group-b", "group-c"]) await make("group", "owner", "group", { name: name(text) });
    await walk("groups", "/user-groups", { "page-size": "2" }, (data) => data);
    await call("owner", "groups.page-size-200", "GET", "/user-groups", { query: PAGE });
    const fields = [];
    for (const [text, status, entityType] of [["field-visible", "VISIBLE", "TIMEENTRY"], ["field-hidden", "INVISIBLE", "TIMEENTRY"], ["field-inactive", "INACTIVE", "TIMEENTRY"], ["field-user", "VISIBLE", "USER"]]) {
        fields.push(await make("field", "owner", "field." + status, { name: name(text), type: "TXT", status, entityType }));
    }
    await call("owner", "fields", "GET", "/custom-fields");
    for (const page of ["1", "2"]) await call("owner", "fields.page-size-2.page-" + page, "GET", "/custom-fields", { query: { "page-size": "2", page } });
    for (const status of ["VISIBLE", "INVISIBLE", "INACTIVE"]) await call("owner", "fields.status-" + status, "GET", "/custom-fields", { query: { status } });
    for (const type of ["TIMEENTRY", "USER"]) await call("owner", "fields.entity-" + type, "GET", "/custom-fields", { query: { "entity-type": type } });
    const categories = [];
    for (const text of ["category-a", "category-b", "category-c"]) categories.push(await make("category", "owner", "category", { name: name(text) }));
    await call("owner", "category.archive", "PATCH", "/expenses/categories/" + categories[1].id + "/status", { body: { archived: true } });
    await walk("categories", "/expenses/categories", { "page-size": "2" }, (data) => data.categories);
    await call("owner", "categories.page-size-200", "GET", "/expenses/categories", { query: PAGE });
    for (const archived of ["true", "false"]) await call("owner", "categories.archived-" + archived, "GET", "/expenses/categories", { query: { ...PAGE, archived } });
    void fields;
}

/**
 * Creates, changes and deletes one record of each kind in each round, while two reads go out in turn. `reads(round, kind)` names
 * the two: [the key in the row, the reader, "byId" or "list"].
 */
async function lagRounds({ call, quiet, claim, name }, writer, rounds, kinds, reads) {
    for (let round = 0; round < rounds; round++) {
        for (const [kind, { tail, list = tail, field = "name", query, body, close }] of Object.entries(kinds)) {
            const text = name("kind-" + kind + "-" + round), changed = text + "-b";
            const found = ({ data }, id) => (Array.isArray(data) ? data : []).find((item) => item.id === id || item[field] === text || item[field] === changed);
            const write = (label, method, path, options, shows) => watch(quiet, () => call(writer, kind + "." + label, method, path, options), Object.fromEntries(reads(round, kind).map(([key, role, by]) =>
                [key, (answer) => by === "list" ? { role, tail: list, query, shows: (got) => shows.list(got, answer?.data?.id) } : (id ?? answer) && { role, tail: tail + "/" + (id ?? answer.data.id), shows: shows.byId }])));
            let id;
            ({ data: { id } } = await write("create", "POST", tail, { body: body(text) }, { byId: ({ status }) => status === 200, list: (got, made) => Boolean(found(got, made)) }));
            const path = tail + "/" + id;
            claim(kind, id, text);
            await write("update", "PUT", path, { body: body(changed) }, { byId: ({ data }) => data?.[field] === changed, list: (got) => found(got, id)?.[field] === changed });
            if (close) await call(writer, kind + ".close", "PUT", path, { body: { ...body(changed), ...close } });
            await write("delete", "DELETE", path, undefined, { byId: ({ status }) => status !== 200, list: (got) => Array.isArray(got.data) && !found(got, id) });
        }
    }
}

/** How long a read misses a write: entries, projects and tasks, each created, changed and deleted twelve times. */
async function readLag(run) {
    const { make, name, users } = run, project = await make("project", "owner", "project", { name: name("lag"), isPublic: true });
    // Clockify deletes a project only when it is archived, and a task only when it is done.
    await lagRounds(run, "owner", 12, {
        entry: { tail: "/time-entries", list: "/user/" + users.owner + "/time-entries", field: "description", query: { ...PAGE, start: "2018-08-01T00:00:00Z", end: "2018-08-03T00:00:00Z" },
            body: (text) => ({ ...span("2018-08-02T08:00:00Z", HOURS), projectId: project.id, description: text }) },
        project: { tail: "/projects", query: { ...PAGE, name: name("kind-project") }, body: (text) => ({ name: text }), close: { archived: true } },
        task: { tail: "/projects/" + project.id + "/tasks", query: PAGE, body: (text) => ({ name: text }), close: { status: "DONE" } },
    }, () => [["byId", "owner", "byId"], ["list", "owner", "list"]]);
}

/** The same for two readers who are not the writer: the admin writes, and the member and the team manager read. They change places after each round. */
async function readLagOfRoles(run) {
    const { make, name, users } = run, project = await make("project", "owner", "project", { name: name("lag-roles"), isPublic: true }), named = (text) => ({ name: text });
    await lagRounds(run, "admin", 6, {
        entry: { tail: "/time-entries", list: "/user/" + users.admin + "/time-entries", field: "description", query: { ...PAGE, start: "2018-08-15T00:00:00Z", end: "2018-08-17T00:00:00Z" },
            body: (text) => ({ ...span("2018-08-16T08:00:00Z", HOURS), projectId: project.id, description: text }) },
        tag: { tail: "/tags", query: { ...PAGE, name: name("kind-tag") }, body: named },
        task: { tail: "/projects/" + project.id + "/tasks", query: PAGE, body: named, close: { status: "DONE" } },
        group: { tail: "/user-groups", query: { ...PAGE, name: name("kind-group") }, body: named },
        holiday: { tail: "/holidays", body: (text) => ({ name: text, datePeriod: { startDate: "2018-08-16", endDate: "2018-08-16" }, occursAnnually: false, ...scope(users.member) }) },
    }, (round, kind) => {
        const [first, second] = round % 2 ? ["team_manager", "member"] : ["member", "team_manager"], by = kind === "group" || kind === "holiday" ? "list" : "byId";
        return [[first + "." + by, first, by], [second + ".list", second, "list"]];
    });
}

/** The same for a reader who is not the writer: the owner reads what the member deletes, and the other way round. */
async function readLagOfOthers({ call, quiet, claim, make, name, users }) {
    const project = await make("project", "owner", "project", { name: name("lag-others"), isPublic: true });
    for (let round = 0; round < 40; round++) {
        const [writer, reader] = round % 2 ? ["owner", "member"] : ["member", "owner"], text = name("entry-" + round);
        const { data: { id } } = await call("member", "create", "POST", "/time-entries", { body: { ...span("2018-08-09T08:00:00Z", HOURS), projectId: project.id, description: text } });
        claim("entry", id, text);
        await watch(quiet, () => call(writer, "delete-by-" + writer + ".read-by-" + reader, "DELETE", "/time-entries/" + id), {
            byId: () => ({ role: reader, tail: "/time-entries/" + id, shows: ({ status }) => status !== 200 }),
            list: () => ({ role: reader, tail: "/user/" + users.member + "/time-entries", query: { ...PAGE, start: "2018-08-09T00:00:00Z", end: "2018-08-10T00:00:00Z" },
                shows: ({ data }) => Array.isArray(data) && !data.some((item) => item.id === id) }),
        });
    }
}

/** Time entries that a holiday and an approved time-off request make, and what a write on them answers. */
async function automaticEntries({ call, make, quiet, claim, until, name, users, roster }) {
    noNotices(roster);
    const project = await make("project", "owner", "project", { name: name("auto"), isPublic: true, billable: true });
    const unpaid = await make("project", "owner", "project.not-billable", { name: name("auto-unpaid"), isPublic: true, billable: false });
    const task = await make("task", "owner", "task", { name: name("auto-task") }, { tail: "/projects/" + project.id + "/tasks" });
    const scope = { everyoneIncludingNew: false, users: { ids: [users.owner, users.member], contains: "CONTAINS", status: "ALL" } };
    const automaticTimeEntryCreation = { enabled: true, defaultEntities: { projectId: project.id, taskId: task.id } };
    const entriesOf = (role, day, more) => ["/user/" + users[role] + "/time-entries", { query: { ...PAGE, start: day + "T00:00:00Z", end: day + "T23:59:59Z", ...more } }];
    const ours = (list) => list.filter(({ projectId }) => projectId === project.id || projectId === unpaid.id);
    const claimEntries = async (day) => {
        const { data } = await quiet("owner", "GET", ...entriesOf("member", day));
        for (const entry of ours(data)) claim("entry", entry.id);
        return ours(data)[0];
    };

    // Holidays: long ago, yesterday, today and next year.
    const today = new Date().toISOString().slice(0, 10), yesterday = new Date(Date.now() - 24 * HOURS * 1000).toISOString().slice(0, 10);
    const holidays = { past: "2018-09-05", yesterday, today, future: "2027-09-01" }, records = {};
    for (const [when, day] of Object.entries(holidays)) {
        records[when] = await make("holiday", "owner", "holiday." + when, { name: name("holiday-" + when), datePeriod: { startDate: day, endDate: day }, occursAnnually: false, ...scope, automaticTimeEntryCreation });
    }
    const made = Date.now(), byHoliday = {};
    await Promise.all(Object.entries(holidays).flatMap(([when, day]) => ["member", "owner"].map(async (role) => {
        const [tail, options] = entriesOf(role, day);
        if (await until("owner", "holiday." + when + ".entries-of-" + role, "GET", tail, options, (list) => ours(list).length > 0, { sinceMs: made, forMs: 60_000, everyMs: 3_000 })) {
            const { data } = await quiet("owner", "GET", tail, options);
            for (const entry of ours(data)) claim("entry", entry.id);
            byHoliday[when + "." + role] = ours(data)[0];
        }
    })));

    const policy = await make("policy", "owner", "policy", { name: name("policy"), timeUnit: "DAYS", allowNegativeBalance: true, approve: { requiresApproval: true, specificMembers: false, teamManagers: false, userIds: [] },
        ...scope, automaticTimeEntryCreation });
    const direct = await make("policy", "owner", "policy.no-approval", { name: name("policy-direct"), timeUnit: "DAYS", allowNegativeBalance: true, approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] },
        ...scope, automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: unpaid.id, taskId: null } } });
    const ask = (when, day, { id } = policy) => call("member", when + ".request", "POST", "/time-off/policies/" + id + "/requests", { body: { note: name(when), timeOffPeriod: { period: { start: day, end: day, days: 1 } } } });
    const decide = (when, path, status) => call("owner", when + "." + status, "PATCH", path, { body: { status, note: name(status) } });
    const appear = async (when, day, sinceMs, forMs = 20_000) => {
        const [tail, options] = entriesOf("member", day);
        return await until("owner", when + ".entries", "GET", tail, options, (list) => ours(list).length > 0, { sinceMs, forMs, everyMs: 500 }) && claimEntries(day);
    };
    const approved = async (when, day) => {
        const { data: { id } } = await ask(when, day), path = "/time-off/policies/" + policy.id + "/requests/" + id;
        const { receivedMs } = await decide(when, path, "APPROVED");
        return { path, entry: await appear(when, day, receivedMs) };
    };
    const reports = async (when, day) => {
        const base = { dateRangeStart: iso(Date.parse(day) - 3 * 24 * HOURS * 1000), dateRangeEnd: iso(Date.parse(day) + 4 * 24 * HOURS * 1000 - 1), timeZone: "UTC", exportType: "JSON", amountShown: "EARNED", users: { ids: [users.member], contains: "CONTAINS", status: "ALL" } };
        for (const [report, filter] of Object.entries({ detailed: { detailedFilter: { page: 1, pageSize: 50 } }, summary: { summaryFilter: { groups: ["USER"] } }, weekly: { weeklyFilter: { group: "USER", subgroup: "TIME" } },
            attendance: { attendanceFilter: { page: 1, pageSize: 50 } } })) {
            await call("owner", when + ".report." + report, "POST", "/reports/" + report, { body: { ...base, ...filter }, all: true });
        }
    };
    const change = ({ timeInterval: { start, end } }, text) => ({ start, end, projectId: project.id, taskId: task.id, description: name(text) });
    const writes = async (when, entry, callers) => {
        for (const caller of callers) {
            const at = "/time-entries/" + entry.id, body = change(entry, "by-" + caller);
            await call(caller, when + ".read", "GET", at);
            await call(caller, when + ".update", "PUT", at, { body });
            await call(caller, when + ".bulk-update", "PUT", "/user/" + entry.userId + "/time-entries", { body: [{ id: entry.id, ...body, description: name("bulk-by-" + caller) }] });
            await call("owner", when + ".read-after-update", "GET", at);
            await call(caller, when + ".delete", "DELETE", at);
            await call("owner", when + ".read-after-delete", "GET", at);
        }
    };
    // The member's holiday entry is written to. The owner's one shows what the end of the holiday does.
    if (byHoliday["today.member"]) await writes("holiday", byHoliday["today.member"], ["member", "team_manager", "admin"]);
    if (byHoliday["today.owner"]) await call("owner", "holiday.read", "GET", "/time-entries/" + byHoliday["today.owner"].id);
    await call("owner", "holiday.delete", "DELETE", "/holidays/" + records.today.id);
    await call("owner", "holiday.entries-after-delete", "GET", ...entriesOf("owner", today));

    // Who may write such an entry. The admin deletes the first one, the owner the second one.
    for (const [when, day, callers] of [["first", "2018-09-12", ["member", "team_manager", "admin"]], ["second", "2018-09-13", ["owner"]]]) {
        const { path, entry } = await approved(when, day);
        await call("member", when + ".list-of-member", "GET", ...entriesOf("member", day));
        await call("owner", when + ".list-hydrated", "GET", ...entriesOf("member", day, { hydrated: "true" }));
        if (when === "first") await reports(when, day);
        await writes(when, entry, callers);
        await call("member", when + ".withdraw", "DELETE", path);
        await call("owner", when + ".withdraw", "DELETE", path);
    }
    // The type can change, and then the entry is an entry like any other.
    const third = await approved("third", "2018-09-14"), at = "/time-entries/" + third.entry.id;
    await call("owner", "third.update.shorter", "PUT", at, { body: { ...change(third.entry, "shorter"), end: iso(Date.parse(third.entry.timeInterval.end) - HOURS * 1000) } });
    await call("owner", "third.update.regular", "PUT", at, { body: { ...change(third.entry, "regular"), type: "REGULAR" } });
    await call("member", "third.update.regular", "PUT", at, { body: change(third.entry, "own") });
    await call("owner", "third.read", "GET", at);
    await call("owner", "third.update.time-off", "PUT", at, { body: { ...change(third.entry, "back"), type: "TIME_OFF" } });
    // A rejection after the approval.
    const fourth = await approved("fourth", "2018-09-17");
    await decide("fourth", fourth.path, "REJECTED");
    await call("owner", "fourth.entries-after-rejection", "GET", ...entriesOf("member", "2018-09-17"));
    await call("owner", "fourth.read-after-rejection", "GET", "/time-entries/" + fourth.entry.id);
    await call("member", "fourth.withdraw", "DELETE", fourth.path);
    // No approval needed, another project without a task.
    const { data: own, receivedMs } = await ask("fifth", "2018-09-18", direct);
    const fifth = await appear("fifth", "2018-09-18", receivedMs);
    if (fifth) await call("owner", "fifth.read", "GET", "/time-entries/" + fifth.id);
    await call("member", "fifth.withdraw", "DELETE", "/time-off/policies/" + direct.id + "/requests/" + own.id);
    await call("owner", "fifth.entries-after-withdrawal", "GET", ...entriesOf("member", "2018-09-18"));
    // A day that is still to come.
    await approved("future", "2027-09-08");
    await call("owner", "requests", "POST", "/time-off/requests", { body: { page: 1, pageSize: 50, users: [users.member], start: "2018-09-12T00:00:00Z", end: "2018-09-20T00:00:00Z", statuses: ["ALL"] } });
}

/** The two rates of the workspace without an amount, which every role is refused. No request here can change a rate. */
async function workspaceRates({ call }) {
    for (const role of ALL_ROLES) for (const kind of ["hourly", "cost"]) await call(role, kind + "-rate.empty", "PUT", "/" + kind + "-rate", { body: {} });
}

/** The rates of the four people in the lists of people: in their membership of the workspace, and in the one of a project of this run. */
async function peopleRates({ call, make, name, users }) {
    const project = await make("project", "owner", "project", { name: name("rates"), isPublic: false, billable: true }), four = Object.values(users);
    await call("owner", "project.members", "PATCH", "/projects/" + project.id + "/memberships", { body: { memberships: four.map((userId, index) => ({ userId, hourlyRate: { amount: 4000 + index }, costRate: { amount: 1000 + index } })) } });
    const keep = (type) => (list) => list.filter(({ id }) => four.includes(id)).map(({ id, memberships }) => ({ id, memberships: memberships.filter(({ membershipType, targetId }) => membershipType === type && (type === "WORKSPACE" || targetId === project.id)) }));
    for (const role of ["member", "team_manager", "admin", "owner"]) {
        for (const type of ["WORKSPACE", "PROJECT"]) {
            await call(role, "list." + type, "GET", "/users", { query: { ...PAGE, memberships: type }, all: true, keep: keep(type) });
            await call(role, "info." + type, "POST", "/users/info", { body: { memberships: type, pageSize: 200 }, all: true, keep: keep(type) });
        }
    }
}

/** The webhooks of the project's own test add-on, read with the API key of each role. */
async function addonWebhooks({ call }) {
    const { addonId } = claimsOf((await installation()).authToken);
    for (const role of ALL_ROLES) {
        await call(role, "webhooks", "GET", "/addons/" + addonId + "/webhooks", { all: true });
        await call(role, "never", "GET", "/addons/" + UNKNOWN + "/webhooks");
    }
}

export const topics = {
    "change-links": { run: changeLinks, description: "Which writes put another record into the list of updated records: the value of a project for a custom field, a person who leaves a project and has a task there, and the deletion of a tag, a client, a task and a project. Each period starts after the records were made. A direct update of another record (control) stands in each period, except for the client, whose control comes later." },
    "same-start-entries": { run: sameStartEntries, description: "The list of time entries of one member with three entries of the same start, plain and hydrated: before an update, after an update of the entry made second, and after one of the entry made first. The same on a second day. The entries were made two seconds apart." },
    "date-header": { run: dateHeader, description: "The Date header of five replies: a project made and read, the list of people, a list of time entries, and a detailed report. `observed` holds the header (`date`) and this computer's clock right before and after each call (`before`, `after`). The header has whole seconds." },
    "invoice-deletions": { run: deletedInvoices, description: "The list of deleted invoices, over eight periods in which an earlier run deleted its invoices. It answers with the whole invoice, or with 500 for the same period each time. The run only reads." },
    "assignment-changes": { run: assignmentChanges, description: "An assignment with billable: false on a billable project, updated without billable three times by an admin and three times by the owner. Before each of these updates the owner sets the flag to false again, and a read follows each. Then the lists of changes for assignments over the same time, and for invoices over a time in which an earlier run deleted two." },
    "people-rates": { description: "The rates of the four people in the lists of people, for each role: in their membership of the workspace and in the one of a project of the run. The rows leave out other people and other memberships.", run: peopleRates },
    "workspace-rates": { description: "The workspace's hourly rate and cost rate without an amount, sent by each role.", run: workspaceRates },
    "addon-webhooks": { description: "The webhooks that an installed add-on of the project declares, read by each role, and those of an add-on that never existed.", run: addonWebhooks },
    roles: { description: "Who the caller is, which roles a person holds, and which people the role and account filters give.", run: roles },
    "settings-order": { description: "The order of the approval roles and the working days in twenty reads of the workspace.", run: settingsOrder },
    "entry-replacements": { description: "What an update of a time entry keeps when it leaves a field out, and what a write on a deleted entry answers.", run: entryUpdates },
    "break-reports": { description: "Entries of the type BREAK in the detailed, summary, weekly and attendance report, and names for a filter by type.", run: breaks },
    "entity-changes": { description: "What the lists of created, updated and deleted records show after a write, how long after it, and which page is the first.", run: entityChanges },
    assignments: { description: "Assignments without a start or an end, and the assignments of a deleted project.", run: assignments },
    "whole-lists": { description: "The unfiltered lists of user groups, custom fields and expense categories, page by page, with archived and hidden records.", run: wholeLists },
    "read-lag": { description: "How long a read misses the create, the update and the delete of a time entry, a project and a task. Reads left every 15 ms, by ID and by list in turn: " + READS, run: readLag },
    "read-lag-of-roles": { description: "How long a member and a team manager miss what an admin creates, changes and deletes: a time entry, a tag, a task, a user group and a holiday. Reads left every 15 ms, for the two readers in turn: " + READS, run: readLagOfRoles },
    "deletes-by-others": { description: "How long another user still reads a deleted time entry. Reads left every 15 ms, by ID and by list in turn: " + READS, run: readLagOfOthers },
    "time-off-entries": { description: "Time entries that a holiday and an approved time-off request make, and what an update and a delete of them answers.", run: automaticEntries },
    "entry-length": { description: "Time entries of exactly 999 hours and of one second more, created and updated.", run: entryLength },
};
