// Topics of whole-reply-probe.mjs: the lists of people, of changed records and of assignments in the cases that no earlier recording shows.
import { HOURS, PAGE, UNKNOWN, iso, noNotices, nowPlus, pause, span } from "./whole-reply-helpers.mjs";

const WEEK = 7 * 24 * HOURS * 1000;
const people = (ids, change) => ({ ids, contains: "CONTAINS", status: "ALL", ...change });

/** Which memberships the two lists of people show, and how these lists compare a name, sort and take the state of an account. */
async function peopleFilters({ call, make, name, users }) {
    const four = Object.values(users), made = {};
    // The four people of the run, with their memberships of the workspace and of the run's own projects and groups, in the order of the reply.
    const keep = (list) => list.filter(({ id }) => four.includes(id)).map(({ id, memberships }) => ({ id,
        memberships: memberships.filter(({ membershipType, targetId }) => membershipType === "WORKSPACE" || Object.values(made).includes(targetId)) }));
    const lists = async (label, types, roles = ["owner"]) => {
        for (const role of roles) for (const type of types) {
            await call(role, `${label}.${type}.list`, "GET", "/users", { query: { ...PAGE, memberships: type }, all: true, keep });
            await call(role, `${label}.${type}.filter`, "POST", "/users/info", { body: { memberships: type, page: 1, pageSize: 200 }, all: true, keep });
        }
    };
    // The people join the second project before the first one, and the member is not in the private one.
    for (const [text, isPublic] of [["first", true], ["second", true], ["private", false]]) {
        made[text] = (await make("project", "owner", "project." + text, { name: name(text), isPublic })).id;
    }
    const member = (label, project, body) => call("owner", label, "POST", "/projects/" + made[project] + "/memberships", { body });
    await member("join.second", "second", { userIds: [users.member, users.team_manager], remove: false });
    await member("join.first", "first", { userIds: [users.member, users.team_manager], remove: false });
    await member("join.private", "private", { userIds: [users.team_manager], remove: false });
    for (const text of ["group-one", "group-two"]) {
        made[text] = (await make("group", "owner", text, { name: name(text) })).id;
        await call("owner", text + ".add", "POST", "/user-groups/" + made[text] + "/users", { body: { userId: users.member } });
    }
    await lists("joined", ["ALL", "NONE", "PROJECT", "USERGROUP", "ZZ"], ["owner", "member"]);
    await call("owner", "archive.first", "PUT", "/projects/" + made.first, { body: { archived: true } });
    await lists("archived", ["PROJECT"]);
    await member("leave.second", "second", { userIds: [users.member], remove: true });
    await lists("left", ["PROJECT"]);
    await member("join.second-again", "second", { userIds: [users.member], remove: false });
    await lists("joined-again", ["PROJECT"]);
    await call("owner", "delete.first", "DELETE", "/projects/" + made.first);
    await call("owner", "delete.group-one", "DELETE", "/user-groups/" + made["group-one"]);
    await lists("deleted", ["PROJECT", "USERGROUP"]);

    const short = (list) => list.map(({ id, name, status }) => ({ id, name, status }));
    // One letter names nobody. The same answer to both cases shows that the filter does not tell them apart.
    for (const field of ["name", "email"]) {
        for (const [label, text] of [["lower", "a"], ["upper", "A"]]) {
            await call("owner", `text.${field}.${label}.list`, "GET", "/users", { query: { ...PAGE, [field]: text }, all: true, keep: short });
            await call("owner", `text.${field}.${label}.filter`, "POST", "/users/info", { body: { [field]: text, page: 1, pageSize: 200 }, all: true, keep: short });
        }
    }
    for (const state of ["ACTIVE", "PENDING_EMAIL_VERIFICATION", "NOT_REGISTERED", "LIMITED", "DELETED", "LIMITED_DELETED"]) {
        await call("owner", "accounts." + state, "GET", "/users", { query: { ...PAGE, "account-statuses": state }, all: true, keep: short });
    }
    for (const column of ["NAME", "EMAIL", "ID", "ACCESS", "HOURLYRATE", "COSTRATE"]) {
        for (const order of ["ASCENDING", "DESCENDING"]) {
            await call("owner", `sort.${column}.${order}.list`, "GET", "/users", { query: { ...PAGE, "sort-column": column, "sort-order": order }, all: true, keep: short });
        }
        await call("owner", `sort.${column}.filter`, "POST", "/users/info", { body: { sortColumn: column, sortOrder: "ASCENDING", page: 1, pageSize: 200 }, all: true, keep: short });
    }
    for (const [label, body] of Object.entries({ "no-roles": { roles: [] }, "no-accounts": { accountStatuses: [] }, "no-groups": { userGroups: [] } })) {
        await call("owner", "empty." + label, "POST", "/users/info", { body: { ...body, page: 1, pageSize: 200 }, all: true, keep: short });
    }
}

/** The order of several records in the lists of changes, two types in one list, and which changes elsewhere count as an update of a record. */
async function changeOrder({ call, make, quiet, name, users }) {
    const project = await make("project", "owner", "create.project", { name: name("order"), isPublic: true }), path = "/projects/" + project.id;
    await pause(1_100);
    const start = nowPlus(0);
    const list = (label, kind, types, from, more) => call("owner", kind + "." + label, "GET", "/entities/" + kind,
        { query: [...types.map((type) => ["type", type]), ["start", from], ["end", nowPlus(60_000)], ...Object.entries({ limit: 200, ...more })] });
    const both = ["TAGS", "CLIENTS"];
    const pages = async (label, kind, types, from, limit, last) => {
        for (let page = 1; page <= last; page++) await list(`${label}.limit-${limit}.page-${page}`, kind, types, from, { limit, page });
    };
    // Tags and clients in turn, so that the order of a list with both types can be seen.
    const records = {};
    for (const text of ["tag-one", "client-one", "tag-two", "client-two"]) {
        records[text] = await make(text.split("-")[0], "owner", "create." + text, { name: name(text) });
        await pause(1_100);
    }
    const task = await make("task", "owner", "create.task", { name: name("task") }, { tail: path + "/tasks" });
    await make("task", "owner", "create.task-with-fields", { name: name("task-with-fields"), estimate: "PT2H", assigneeIds: [users.member] }, { tail: path + "/tasks" });
    // The entries start in another order than they are created.
    const entries = {}, fields = { eight: { taskId: task.id, tagIds: [records["tag-one"].id], billable: true } };
    const times = { ten: span("2018-07-09T10:00:00Z", HOURS), eight: span("2018-07-09T08:00:00Z", HOURS), twelve: span("2018-07-09T12:00:00Z", HOURS) };
    const entry = (label, text) => ({ ...times[label], projectId: project.id, description: name(text), ...fields[label] });
    for (const label of Object.keys(times)) {
        entries[label] = await make("entry", "owner", "create.entry-" + label, entry(label, "entry-" + label));
        await pause(1_100);
    }
    await list("entries", "created", ["TIME_ENTRY"], start);
    await pages("entries", "created", ["TIME_ENTRY"], start, 1, 4);
    await list("tasks", "created", ["TASKS"], start);
    await list("tags-clients", "created", both, start);
    await list("clients-tags", "created", both.toReversed(), start);
    await pages("tags-clients", "created", both, start, 3, 3);
    await list("tags-clients-tasks", "created", [...both, "TASKS"], start);

    const { data: running } = await quiet("owner", "GET", "/time-entries/status/in-progress", { query: PAGE });
    if (!running.some(({ userId }) => userId === users.member)) {
        const from = nowPlus(0);
        await pause(1_100);
        await make("entry", "member", "create.entry-running", { start: nowPlus(-600_000), projectId: project.id, description: name("entry-running") });
        await list("entry-running", "created", ["TIME_ENTRY"], from);
        await call("member", "stop.entry-running", "PATCH", "/user/" + users.member + "/time-entries", { body: { end: nowPlus(0) } });
    }

    const field = await make("field", "owner", "create.field", { name: name("field"), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" });
    const day = { datePeriod: { startDate: "2018-07-11", endDate: "2018-07-11" }, occursAnnually: false, everyoneIncludingNew: false, users: people([users.owner]) };
    const holiday = await make("holiday", "owner", "create.holiday", { name: name("holiday"), ...day });

    // A list of updates leaves out a record that was created in its period.
    await pause(1_100);
    const between = nowPlus(0);
    await pause(1_100);
    for (const label of ["twelve", "ten", "eight"]) {
        await call("owner", "update.entry-" + label, "PUT", "/time-entries/" + entries[label].id, { body: entry(label, "entry-" + label + "-b") });
        await pause(1_100);
    }
    await list("entries", "updated", ["TIME_ENTRY"], between);
    await pages("entries", "updated", ["TIME_ENTRY"], between, 1, 4);
    for (const text of ["tag-two", "client-two", "tag-one", "client-one"]) {
        await call("owner", "update." + text, "PUT", (text.startsWith("tag") ? "/tags/" : "/clients/") + records[text].id, { body: { name: name(text + "-b") } });
        await pause(1_100);
    }
    await list("tags", "updated", ["TAGS"], between);
    await list("tags-clients", "updated", both, between);
    await list("clients-tags", "updated", both.toReversed(), between);
    await pages("tags-clients", "updated", both, between, 3, 3);
    await call("owner", "update.field", "PUT", "/custom-fields/" + field.id, { body: { name: name("field-b"), type: "TXT", status: "VISIBLE" } });
    await list("field", "updated", ["CUSTOM_FIELDS"], between);
    await call("owner", "update.holiday", "PUT", "/holidays/" + holiday.id, { body: { name: name("holiday-b"), ...day } });
    await list("holiday", "updated", ["HOLIDAYS"], between);
    await pause(1_100);
    const defaultSet = nowPlus(0);
    await call("owner", "update.project-field", "PATCH", path + "/custom-fields/" + field.id, { body: { defaultValue: "zz-default", status: "VISIBLE" } });
    await list("field.after-project-default", "updated", ["CUSTOM_FIELDS"], defaultSet);
    await list("field.after-project-default", "created", ["CUSTOM_FIELDS"], start);

    // Which records elsewhere a change also counts as an update of. The entry at eight has the tag and the task, the one at twelve a value of the
    // field; one of the two tasks has the member as its assignee.
    const withClient = { clientId: records["client-one"].id }, members = (body) => ["POST", path + "/memberships", { body }];
    const group = await make("group", "owner", "create.group", { name: name("group") });
    await call("owner", "update.project-client", "PUT", path, { body: { name: name("order-b"), ...withClient } });
    await call("owner", "update.entry-value", "PUT", "/time-entries/" + entries.twelve.id, { body: { ...entry("twelve", "entry-twelve-b"), customFields: [{ customFieldId: field.id, value: "zz-value" }] } });
    const steps = {
        "group-member": [["USER_GROUPS"], ["POST", "/user-groups/" + group.id + "/users", { body: { userId: users.member } }]],
        "project-member": [["PROJECTS", "TASKS"], members({ userIds: [users.member, users.team_manager], remove: false })],
        "project-group": [["PROJECTS", "USER_GROUPS"], members({ userIds: [], userGroups: people([group.id]), remove: false })],
        "member-rate": [["PROJECTS"], ["PUT", `${path}/users/${users.member}/hourly-rate`, { body: { amount: 4000 } }]],
        "project-estimate": [["PROJECTS"], ["PATCH", path + "/estimate", { body: { timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true, includeNonBillable: false } } }]],
        "assignee-left": [["PROJECTS", "TASKS"], members({ userIds: [users.member], remove: true })],
        "client-renamed": [["PROJECTS"], ["PUT", "/clients/" + records["client-one"].id, { body: { name: name("client-one-c") } }]],
        "project-renamed": [["TIME_ENTRY", "TASKS"], ["PUT", path, { body: { name: name("order-c"), ...withClient } }]],
        "tag-deleted": [["TIME_ENTRY"], ["DELETE", "/tags/" + records["tag-one"].id]],
        "field-deleted": [["TIME_ENTRY"], ["DELETE", "/custom-fields/" + field.id]],
        "task-deleted": [["TIME_ENTRY"], ["PUT", path + "/tasks/" + task.id, { body: { name: name("task"), status: "DONE" } }], ["DELETE", path + "/tasks/" + task.id]],
        "group-deleted": [["PROJECTS"], ["DELETE", "/user-groups/" + group.id]],
        "client-deleted": [["PROJECTS"], ["PUT", "/clients/" + records["client-one"].id, { body: { name: name("client-one-c"), archived: true } }], ["DELETE", "/clients/" + records["client-one"].id]],
        "project-archived": [["TIME_ENTRY", "TASKS"], ["PUT", path, { body: { archived: true } }]],
        "project-deleted": [["TIME_ENTRY"], ["DELETE", path]],
    };
    for (const [label, [types, ...requests]] of Object.entries(steps)) {
        await pause(1_100);
        const from = nowPlus(0);
        for (const [method, tail, options] of requests) await call("owner", "step." + label, method, tail, options);
        for (const type of types) await list(`${type}.after-${label}`, "updated", [type], from);
    }
    await call("owner", "entry-eight.at-the-end", "GET", "/time-entries/" + entries.eight.id);
    for (const text of ["client-two", "tag-two"]) {
        if (text.startsWith("client")) await call("owner", "archive." + text, "PUT", "/clients/" + records[text].id, { body: { name: name(text + "-b"), archived: true } });
        await call("owner", "delete." + text, "DELETE", (text.startsWith("tag") ? "/tags/" : "/clients/") + records[text].id);
        await pause(1_100);
    }
    await list("tags", "deleted", ["TAGS"], between);
    await list("tags-clients", "deleted", both, between);
    await list("clients-tags", "deleted", both.toReversed(), between);
    await pages("tags-clients", "deleted", both, between, 3, 3);
}

/** Which drafts the text, the status and the group in a publication reach, what the totals by project find, and how a part of a series changes. */
async function assignmentFilters({ call, make, quiet, claim, name, users, roster }) {
    noNotices(roster);
    const all = "/scheduling/assignments/all", totals = "/scheduling/assignments/projects/totals", recurring = "/scheduling/assignments/recurring";
    const first = Date.parse("2095-03-01T00:00:00Z"); // a Tuesday
    const window = { ...PAGE, start: iso(first), end: iso(first + 40 * WEEK) };
    if ((await quiet("owner", "GET", all, { query: window })).data.length) throw new Error("the period holds assignments already");
    const projects = {};
    for (const text of ["alpha", "alpha-two", "beta"]) projects[text] = await make("project", "owner", "project." + text, { name: name(text), isPublic: true });
    const group = await make("group", "owner", "group", { name: name("group") });
    await call("owner", "group.add", "POST", "/user-groups/" + group.id + "/users", { body: { userId: users.member } });
    let week = 0;
    /** The next empty week, with one draft for each pair of a project and a person. */
    const drafts = async (label) => {
        const start = first + week++ * WEEK, period = { start: iso(start), end: iso(start + WEEK - 24 * HOURS * 1000) }, made = [];
        for (const [project, person] of [["alpha", "member"], ["alpha-two", "owner"], ["beta", "member"], ["beta", "owner"]]) {
            made.push(await make("assignment", "owner", `${label}.draft.${project}.${person}`, { start: period.start, end: iso(start + 24 * HOURS * 1000), hoursPerDay: 2, userId: users[person], projectId: projects[project].id }));
        }
        return { period, made };
    };
    const { period: open, made: unpublished } = await drafts("totals");
    const searches = { whole: projects["alpha-two"].name, "part-of-another": projects.alpha.name, start: name("alph"), end: "beta", "upper-case": projects.beta.name.toUpperCase(),
        "space-around": " " + projects.beta.name + " ", nothing: name("gamma"), empty: "" };
    for (const [label, search] of Object.entries(searches)) await call("owner", "totals.search." + label, "POST", totals, { body: { ...open, search, page: 1, pageSize: 50 } });
    await call("owner", "totals.status-unknown", "POST", totals, { body: { ...open, statusFilter: "ZZ", page: 1, pageSize: 50 } });
    for (const { id } of unpublished) await quiet("owner", "DELETE", recurring + "/" + id, { query: { seriesUpdateOption: "THIS_ONE" } });

    const filters = {
        "search-whole": { search: projects["alpha-two"].name }, "search-part-of-another": { search: projects.alpha.name }, "search-end": { search: "beta" },
        "search-upper-case": { search: projects.beta.name.toUpperCase() }, "search-nothing": { search: name("gamma") }, "search-empty": { search: "" },
        "search-and-person": { search: projects.beta.name, userFilter: people([users.member]) }, "search-view-team": { search: projects.beta.name, viewType: "TEAM" },
        "person-active": { userFilter: people([users.member], { status: "ACTIVE" }) }, "person-inactive": { userFilter: people([users.member], { status: "INACTIVE" }) },
        "person-no-status": { userFilter: people([users.member], { status: undefined }) }, "person-contains-only": { userFilter: people([users.member], { contains: "CONTAINS_ONLY" }) },
        "two-people": { userFilter: people([users.member, users.owner]) }, "unknown-person": { userFilter: people([UNKNOWN]) },
        "group": { userGroupFilter: people([group.id]) }, "not-group": { userGroupFilter: people([group.id], { contains: "DOES_NOT_CONTAIN" }) },
        "group-as-user-filter": { userFilter: people([group.id], { sourceType: "USER_GROUP" }) },
    };
    for (const [label, filter] of Object.entries(filters)) {
        const { period, made } = await drafts(label);
        const { status } = await call("owner", label + ".publish", "PUT", "/scheduling/assignments/publish", { body: { ...period, notifyUsers: false, ...filter } });
        if (label === "person-active") {
            // Now one project holds a published assignment and a draft.
            for (const statusFilter of ["PUBLISHED", "UNPUBLISHED", "ALL"]) {
                await call("owner", "mixed.totals." + statusFilter, "POST", totals, { body: { ...period, statusFilter, page: 1, pageSize: 50 } });
                await call("owner", "mixed.people." + statusFilter, "POST", "/scheduling/assignments/user-filter/totals", { body: { ...period, statusFilter, page: 1, pageSize: 50 }, all: true });
            }
            for (const contains of ["DOES_NOT_CONTAIN", "CONTAINS_ONLY"]) {
                await call("owner", "mixed.people." + contains, "POST", "/scheduling/assignments/user-filter/totals", { body: { ...period, statusFilter: "ALL", userFilter: people([users.member], { contains }), page: 1, pageSize: 50 }, all: true });
            }
        }
        // The reply of a deletion shows whether the assignment is published.
        for (const { id } of made) await call("owner", label + ".delete", "DELETE", recurring + "/" + id, { query: { seriesUpdateOption: "THIS_ONE" }, record: status === 200 });
    }

    const series = async (label, weeks = 4) => {
        const start = first + week * WEEK;
        week += weeks + 3;
        const body = { userId: users.member, projectId: projects.beta.id, start: iso(start), end: iso(start), hoursPerDay: 2, recurringAssignment: { repeat: true, weeks } };
        const { status, data } = await call("owner", label + ".create", "POST", recurring, { body });
        if (status !== 201) throw new Error("no series");
        for (const row of data) claim("assignment", row.id);
        const period = { start: iso(start), end: iso(start + (weeks + 2) * WEEK) };
        return { rows: data, period, day: (index, days = 0) => ({ start: iso(start + index * WEEK + days * 24 * HOURS * 1000), end: iso(start + index * WEEK + days * 24 * HOURS * 1000) }) };
    };
    const change = (label, id, weeks) => call("owner", label + ".series", "PUT", "/scheduling/assignments/series/" + id, { body: { repeat: true, weeks } });
    const update = (label, id, body) => call("owner", label + ".update", "PATCH", recurring + "/" + id, { body });
    const cases = {
        "published-series": async (label, { rows, period }) => {
            await call("owner", label + ".publish", "PUT", "/scheduling/assignments/publish", { body: { ...period, notifyUsers: false } });
            await change(label, rows[0].id, 5);
        },
        "series-without-its-first": async (label, { rows }) => {
            await call("owner", label + ".delete", "DELETE", recurring + "/" + rows[0].id, { query: { seriesUpdateOption: "THIS_ONE" } });
            await change(label, rows[2].id, 4);
        },
        "series-with-a-changed-week": async (label, { rows, day }) => {
            await update(label, rows[1].id, { ...day(1, 1), hoursPerDay: 5, seriesUpdateOption: "THIS_ONE" });
            await change(label, rows[0].id, 4);
        },
        "following-from-third": (label, { rows, day }) => update(label, rows[2].id, { ...day(2, 1), hoursPerDay: 3, seriesUpdateOption: "THIS_AND_FOLLOWING" }),
        "all-from-second": (label, { rows, day }) => update(label, rows[1].id, { ...day(1, 1), hoursPerDay: 3, seriesUpdateOption: "ALL" }),
        "no-option-from-second": (label, { rows, day }) => update(label, rows[1].id, { ...day(1, 1), hoursPerDay: 3 }),
        "delete-following-from-third": (label, { rows }) => call("owner", label + ".delete", "DELETE", recurring + "/" + rows[2].id, { query: { seriesUpdateOption: "THIS_AND_FOLLOWING" } }),
        "delete-all-from-second": (label, { rows }) => call("owner", label + ".delete", "DELETE", recurring + "/" + rows[1].id, { query: { seriesUpdateOption: "ALL" } }),
        ...Object.fromEntries(["THIS_ONE", "THIS_AND_FOLLOWING", "ALL"].map((option) => ["copy-" + option, async (label, { rows }) => {
            const { status, data } = await call("owner", label + ".copy", "POST", "/scheduling/assignments/" + rows[1].id + "/copy", { body: { userId: users.owner, seriesUpdateOption: option } });
            if (status === 200) for (const { id } of data) claim("assignment", id);
        }])),
    };
    for (const [label, run] of Object.entries(cases)) {
        const made = await series(label);
        await run(label, made);
        await call("owner", label + ".list", "GET", all, { query: { ...PAGE, ...made.period } });
    }
}

/** Which of several missing fields a refusal names. Each request is sent eight times, because one body got two different answers before. */
async function missingFields({ call, name, users }) {
    const recurring = "/scheduling/assignments/recurring", some = { hoursPerDay: 2, note: name("note") };
    const requests = {
        "create.empty": ["POST", recurring, {}], "create.no-dates": ["POST", recurring, { userId: users.owner, projectId: UNKNOWN, ...some }],
        "update.empty": ["PATCH", recurring + "/" + UNKNOWN, {}], "update.no-dates": ["PATCH", recurring + "/" + UNKNOWN, { ...some, seriesUpdateOption: "THIS_ONE" }],
        "publish.empty": ["PUT", "/scheduling/assignments/publish", {}], "publish.no-dates": ["PUT", "/scheduling/assignments/publish", { notifyUsers: false, viewType: "PROJECTS" }],
        "totals.empty": ["POST", "/scheduling/assignments/projects/totals", {}], "totals.no-dates": ["POST", "/scheduling/assignments/projects/totals", { page: 1, pageSize: 50 }],
        "people.empty": ["POST", "/scheduling/assignments/user-filter/totals", {}], "people.no-dates": ["POST", "/scheduling/assignments/user-filter/totals", { page: 1, pageSize: 50 }],
    };
    for (let round = 1; round <= 8; round++) {
        for (const [label, [method, tail, body]] of Object.entries(requests)) await call("owner", label + ".never", method, tail, { body, more: { round } });
    }
}

/**
 * The assignments of a private project in the lists of the schedule: with the person in the project, public, private again, and without the person.
 * Then the writes with null of the recording live-null-fields.json, each with a read after it, while the project is public.
 */
async function privatePlan({ call, make, name, users, roster }) {
    noNotices(roster);
    const recurring = "/scheduling/assignments/recurring", first = Date.parse("2092-03-03T00:00:00Z"), day = iso(first + WEEK); // Mondays
    const period = { start: iso(first), end: iso(first + 2 * WEEK) }, sized = { page: 1, pageSize: 200 }, title = name("closed");
    const project = await make("project", "owner", "project", { name: title, isPublic: false }), path = "/projects/" + project.id;
    const join = (label, remove) => call("owner", label, "POST", path + "/memberships", { body: { userIds: [users.member], remove } });
    const show = (label, isPublic) => call("owner", label, "PUT", path, { body: { name: title, isPublic } });
    const totals = (label) => call("owner", label + ".people.one", "POST", "/scheduling/assignments/user-filter/totals", { body: { ...period, ...sized, userFilter: people([users.member]) }, all: true });
    const lists = async (label) => {
        await totals(label);
        await call("owner", label + ".people", "POST", "/scheduling/assignments/user-filter/totals", { body: { ...period, ...sized }, all: true });
        await call("owner", label + ".person", "GET", "/scheduling/assignments/users/" + users.member + "/totals", { query: { ...PAGE, ...period }, all: true });
        await call("owner", label + ".projects", "POST", "/scheduling/assignments/projects/totals", { body: { ...period, ...sized }, all: true });
        await call("owner", label + ".assignments", "GET", "/scheduling/assignments/all", { query: { ...PAGE, ...period }, all: true });
    };
    await join("join", false);
    const plan = { start: day, end: day, hoursPerDay: 1, projectId: project.id }, made = {};
    for (const person of ["owner", "admin", "member"]) made[person] = await make("assignment", "owner", "plan." + person, { ...plan, userId: users[person] }, { tail: recurring });
    await lists("private");
    await show("to-public", true);
    await lists("public");
    await show("to-private", false);
    await lists("private-again");
    await join("leave", true);
    await lists("left");
    await show("to-public-again", true);
    await totals("public-again");
    for (const field of ["includeNonWorkingDays", "recurringAssignment"]) {
        await make("assignment", "owner", "plan." + field + ".null", { ...plan, userId: users.member, [field]: null }, { tail: recurring });
        await totals("after." + field + ".null");
    }
    const { projectId, ...change } = plan;
    for (const [label, fields] of [["hoursPerDay.null", { hoursPerDay: null, seriesUpdateOption: "THIS_ONE" }], ["hoursPerDay.back", { seriesUpdateOption: "THIS_ONE" }], ["seriesUpdateOption.null", { seriesUpdateOption: null }]]) {
        await call("owner", "change." + label, "PATCH", recurring + "/" + made.member.id, { body: { ...change, ...fields } });
        await totals("after." + label);
    }
}

/**
 * What the schedule and the lists of changes say to a text that is no time, to hours that are no number and to null in a filter; whom a publication
 * reaches when one of its two filters names nobody; the days without work of an assignment; and the copy of the last row of a series. A request with
 * two wrong times is sent four times, because Clockify may name either one.
 */
async function planForms({ call, make, quiet, claim, name, users, roster }) {
    noNotices(roster);
    const root = "/scheduling/assignments/", recurring = root + "recurring", first = Date.parse("2093-03-02T00:00:00Z"); // a Monday
    const day = (days) => iso(first + days * WEEK / 7), period = { start: day(0), end: day(6) }, both = { start: "2093-03-02", end: "zz" };
    const forms = { "plain-date": "2093-03-02", "no-zone": "2093-03-02T00:00:00", "no-seconds": "2093-03-02T00:00Z", "offset-without-colon": "2093-03-02T00:00:00+0200", "no-such-day": "2093-02-30T00:00:00Z", words: "zz" };
    const bounds = async (label, ask, fields = ["start", "end"]) => {
        for (const field of fields) for (const [form, value] of Object.entries(forms)) await ask(`${label}.${field}.${form}`, { [field]: value });
        for (const time of [1, 2, 3, 4]) await ask(label + ".both." + time, both);
    };
    const list = (label, change) => call("owner", label, "GET", root + "all", { query: { ...PAGE, ...period, ...change } });
    if ((await quiet("owner", "GET", root + "all", { query: { ...PAGE, start: day(-7), end: day(140) } })).data.length) throw new Error("the period holds assignments already");
    await bounds("list", list);
    for (const kind of ["created", "updated", "deleted"]) {
        const changes = (label, change) => call("owner", `changes.${kind}.${label}`, "GET", "/entities/" + kind, { query: { type: "TAGS", limit: "50", ...change } });
        await changes("start.empty", { start: "", end: "2015-10-12T00:00:00Z" });
        await changes("end.empty", { start: day(0), end: "" });
        for (const time of [1, 2, 3, 4]) await changes("both." + time, both);
    }
    const publish = (label, change) => call("owner", label, "PUT", root + "publish", { body: { ...period, notifyUsers: false, userFilter: people([users.member]), ...change } });
    await bounds("publish", publish); // the week is still empty
    for (const [label, change] of Object.entries({ "viewType.unknown": { viewType: "ZZ" }, "viewType.null": { viewType: null }, "notifyUsers.null": { notifyUsers: null } })) await publish("publish." + label, change);
    await list("list.page-size.words", { "page-size": "zz" });
    await list("list.page.words", { page: "zz" });

    const project = await make("project", "owner", "project", { name: name("forms"), isPublic: true });
    const group = await make("group", "owner", "group", { name: name("group") });
    await call("owner", "group.add", "POST", "/user-groups/" + group.id + "/users", { body: { userId: users.member } });
    /** What Clockify makes is claimed, also where a refusal is expected. */
    const create = async (label, change) => {
        const { status, data } = await call("owner", label, "POST", recurring, { body: { userId: users.member, projectId: project.id, start: day(0), end: day(0), hoursPerDay: 2, ...change } });
        for (const row of status === 201 ? data : []) claim("assignment", row.id);
        return data;
    };
    // Of the two people with a draft, only the member is in the group. The reply of a deletion shows whether the draft is published.
    for (const [label, filter] of Object.entries({ "search.null": { search: null }, "userFilter.null": { userFilter: null }, "userGroupFilter.null": { userGroupFilter: null },
        "unknown-person-and-group": { userFilter: people([UNKNOWN]), userGroupFilter: people([group.id]) }, "nobody-and-group": { userFilter: people([]), userGroupFilter: people([group.id]) },
        "person-and-unknown-group": { userGroupFilter: people([UNKNOWN]) }, "two-unknown": { userFilter: people([UNKNOWN]), userGroupFilter: people([UNKNOWN]) } })) {
        const drafts = [];
        for (const person of ["member", "admin"]) drafts.push((await create(`${label}.draft.${person}`, { userId: users[person] }))[0].id);
        await call("owner", "totals.people." + label, "POST", root + "user-filter/totals", { body: { ...period, userFilter: people([users.member]), page: 1, pageSize: 50, ...filter }, all: true });
        await publish("publish." + label, filter);
        for (const id of drafts) await call("owner", label + ".delete", "DELETE", recurring + "/" + id, { query: { seriesUpdateOption: "THIS_ONE" } });
    }
    await bounds("create", create, ["end"]);
    const [{ id }] = await create("plan"), update = (label, change) => call("owner", label, "PATCH", recurring + "/" + id, { body: { start: day(0), end: day(0), hoursPerDay: 2, ...change } });
    for (const [label, change] of Object.entries({ "search.null": { search: null }, "pageSize.0": { pageSize: 0 }, "pageSize.-1": { pageSize: -1 } })) {
        await call("owner", "totals.projects." + label, "POST", root + "projects/totals", { body: { ...period, page: 1, pageSize: 50, ...change } });
    }
    for (const page of ["1", "2"]) await call("owner", "totals.person.page-" + page, "GET", root + "users/" + users.member + "/totals", { query: { ...period, page, "page-size": "50" }, all: true });
    await bounds("update", update, ["start"]);
    for (const [label, change] of Object.entries({ "startTime.part-of-second": { startTime: "09:00:00.5" }, "hoursPerDay.number-as-text": { hoursPerDay: "1" }, "hoursPerDay.words": { hoursPerDay: "zz" }, "hoursPerDay.true": { hoursPerDay: true } })) {
        await create("create." + label, change);
        await update("update." + label, change);
    }
    for (const [label, startTime] of Object.entries({ "one-digit": "9:00", "hour-25": "25:00", words: "zz" })) await update("update.startTime." + label, { startTime });
    await create("create.published.true", { published: true });
    const other = await make("project", "owner", "other-project", { name: name("other"), isPublic: true });
    const task = await make("task", "owner", "other-project.task", { name: name("task") }, { tail: "/projects/" + other.id + "/tasks" });
    await update("update.taskId.of-other-project", { taskId: task.id });
    await list("written.read");

    for (const time of [1, 2, 3]) {
        await create("weekend." + time, { start: day(18), end: day(21) }); // Friday to Monday
        await create("two-weekends." + time, { start: day(18), end: day(28) });
    }
    await list("weekends.read", { start: day(18), end: day(28) });
    const series = await create("series", { start: day(70), end: day(70), recurringAssignment: { repeat: true, weeks: 2 } });
    const [single] = await create("series-of-one", { start: day(98), end: day(98), recurringAssignment: { repeat: true, weeks: 1 } });
    for (const [label, id, seriesUpdateOption] of [["last-and-following", series.at(-1).id, "THIS_AND_FOLLOWING"], ["all-of-one", single.id, "ALL"]]) {
        const { status, data } = await call("owner", "series.copy-" + label, "POST", root + id + "/copy", { body: { userId: users.owner, seriesUpdateOption } });
        for (const row of status < 300 ? [data].flat() : []) claim("assignment", row.id);
    }
    // A change of a series ignores its start and its end (live-series-update.json). Here one of them is no time.
    for (const bound of ["start", "end"]) {
        const { status, data } = await call("owner", "series.change." + bound + ".plain-date", "PUT", root + "series/" + series[0].id, { body: { repeat: true, weeks: 3, start: day(70), end: day(70), [bound]: "2093-05-11" } });
        for (const row of status < 300 ? [data].flat() : []) claim("assignment", row.id);
    }
    await list("series.read", { start: day(70), end: day(126) });
}

/** The order of people, projects and assignments in the lists of the schedule. The plans are made in another order than the names, the IDs and the dates give. */
async function planOrder({ call, make, name, users, roster }) {
    noNotices(roster);
    const recurring = "/scheduling/assignments/recurring", first = Date.parse("2093-03-03T00:00:00Z"), projects = {}; // a Tuesday
    for (const text of ["second", "first"]) projects[text] = await make("project", "owner", "project." + text, { name: name(text), isPublic: true });
    const plans = [["owner", "second", 2], ["owner", "first", 1], ["admin", "second", 1], ["member", "second", 3], ["member", "first", 1], ["member", "second", 1], ["member", "first", 1]];
    for (const [person, project, week] of plans) {
        const start = iso(first + week * WEEK);
        await make("assignment", "owner", `plan.${person}.${project}.week-${week}`, { start, end: start, hoursPerDay: 1, userId: users[person], projectId: projects[project].id }, { tail: recurring });
    }
    const period = { start: iso(first), end: iso(first + 5 * WEEK) }, sized = { page: 1, pageSize: 200 };
    await call("owner", "assignments", "GET", "/scheduling/assignments/all", { query: { ...PAGE, ...period }, all: true });
    await call("owner", "people", "POST", "/scheduling/assignments/user-filter/totals", { body: { ...period, ...sized }, all: true });
    await call("owner", "people.filter", "POST", "/scheduling/assignments/user-filter/totals", { body: { ...period, ...sized, userFilter: people([users.owner, users.member, users.admin]) }, all: true });
    await call("owner", "projects.post", "POST", "/scheduling/assignments/projects/totals", { body: { ...period, ...sized }, all: true });
    await call("owner", "projects.get", "GET", "/scheduling/assignments/projects/totals", { query: { ...PAGE, ...period }, all: true });
}

/** The sorts and the name in the list of assignments, the search and the group in the totals of people, and a publication for a group, for somebody who is not there, or for both. */
async function planLists({ call, make, claim, name, users, roster }) {
    noNotices(roster);
    const recurring = "/scheduling/assignments/recurring", first = Date.parse("2091-03-06T00:00:00Z"), at = (week) => iso(first + week * WEEK); // a Tuesday
    const client = await make("client", "owner", "client", { name: name("client") }), projects = {};
    for (const [text, more] of [["second", {}], ["first", { clientId: client.id }]]) projects[text] = await make("project", "owner", "project." + text, { name: name(text), isPublic: true, ...more });
    const group = await make("group", "owner", "group", { name: name("group") }), empty = await make("group", "owner", "empty-group", { name: name("empty-group") });
    await call("owner", "group.add", "POST", "/user-groups/" + group.id + "/users", { body: { userId: users.member } });
    const plan = (label, person, project, week, more) => make("assignment", "owner", label, { start: at(week), end: at(week), hoursPerDay: 1, userId: users[person], projectId: projects[project].id, ...more }, { tail: recurring });
    // One plan in a second, so that the order of the IDs is the order of the plans.
    for (const [person, project, week] of [["owner", "second", 2], ["owner", "first", 1], ["admin", "second", 1], ["member", "second", 3], ["member", "first", 1], ["member", "second", 1]]) {
        await plan(`plan.${person}.${project}.week-${week}`, person, project, week, { note: name("note-" + week) });
        await pause(1_100);
    }
    const period = { start: at(0), end: at(5) }, orders = ["ASCENDING", "DESCENDING"];
    const nameOf = (role) => roster.find(({ id }) => id === users[role]).name, person = nameOf("member");
    // A letter that only the member's name has: it shows a part of a name, and the recording holds no name.
    const texts = [nameOf("owner"), nameOf("admin"), ...Object.values(projects).map((project) => project.name)].join(" ").toLowerCase();
    const letter = [..."abcdefghijklmnopqrstuvwxyz"].find((one) => person.toLowerCase().includes(one) && !texts.includes(one));
    if (!letter) throw new Error("no letter tells the name of the member from the other names");
    const list = (label, query) => call("owner", "list." + label, "GET", "/scheduling/assignments/all", { query: { ...period, ...query }, all: true });
    await list("default", {});
    for (const column of ["PROJECT", "USER", "ID"]) for (const order of orders) await list(`sort.${column}.${order}`, { ...PAGE, "sort-column": column, "sort-order": order });
    for (const order of [...orders, "ZZ"]) await list("sort-order." + order, { ...PAGE, "sort-order": order });
    await list("sort-column.ZZ", { ...PAGE, "sort-column": "ZZ" });
    const names = { project: projects.first.name, part: name("fir"), "upper-case": projects.first.name.toUpperCase(), "space-around": " " + projects.first.name + " ", nothing: name("gamma"),
        empty: "", client: client.name, note: name("note-2"), person, "person-lower-case": person.toLowerCase(), "person-part": letter, "person-part-upper-case": letter.toUpperCase() };
    for (const [label, text] of Object.entries(names)) await list("name." + label, { ...PAGE, name: text });

    const totals = (label, body) => call("owner", "people." + label, "POST", "/scheduling/assignments/user-filter/totals", { body: { ...period, page: 1, pageSize: 50, ...body }, all: true });
    for (const label of ["person", "person-lower-case", "person-part", "project", "nothing", "empty"]) await totals("search." + label, { search: names[label] });
    await call("owner", "projects.post.search.person", "POST", "/scheduling/assignments/projects/totals", { body: { ...period, search: person, page: 1, pageSize: 50 }, all: true });
    await call("owner", "projects.get.search.person", "GET", "/scheduling/assignments/projects/totals", { query: { ...period, ...PAGE, search: person }, all: true });
    const not = { contains: "DOES_NOT_CONTAIN" }, filters = {
        group: { userGroupFilter: people([group.id]) }, "not-group": { userGroupFilter: people([group.id], not) }, "group-as-user-filter": { userFilter: people([group.id], { sourceType: "USER_GROUP" }) },
        "empty-group": { userGroupFilter: people([empty.id]) }, "unknown-group": { userGroupFilter: people([UNKNOWN]) },
        "group-and-other-person": { userGroupFilter: people([group.id]), userFilter: people([users.owner]) },
        "group-and-its-person": { userGroupFilter: people([group.id]), userFilter: people([users.member, users.owner]) },
        "not-group-and-person": { userGroupFilter: people([group.id], not), userFilter: people([users.owner]) }, "group-and-not-person": { userGroupFilter: people([group.id]), userFilter: people([users.owner], not) },
        "known-and-unknown": { userFilter: people([users.member, UNKNOWN]) }, "not-unknown": { userFilter: people([UNKNOWN], not) },
        nobody: { userFilter: people([]) }, "not-nobody": { userFilter: people([], not) },
        active: { userFilter: people([users.member], { status: "ACTIVE" }) }, inactive: { userFilter: people([users.member], { status: "INACTIVE" }) }, "no-status": { userFilter: people([users.member], { status: undefined }) },
    };
    for (const [label, filter] of Object.entries(filters)) await totals(label, filter);
    filters["search-person"] = { search: person };
    filters["search-person-team"] = { search: person, viewType: "TEAM" };
    let week = 10;
    for (const label of ["empty-group", "unknown-group", "group-and-other-person", "group-and-its-person", "not-group-and-person", "group-and-not-person", "known-and-unknown", "not-unknown", "search-person", "search-person-team"]) {
        const made = [];
        week += 1;
        for (const role of ["member", "owner", "admin"]) made.push(await plan(`${label}.draft.${role}`, role, "first", week));
        await call("owner", label + ".publish", "PUT", "/scheduling/assignments/publish", { body: { start: at(week), end: at(week), notifyUsers: false, ...filters[label] } });
        // The reply of a deletion shows whether the assignment is published.
        for (const { id } of made) await call("owner", label + ".delete", "DELETE", recurring + "/" + id, { query: { seriesUpdateOption: "THIS_ONE" } });
    }

    // What is refused. The hours of a day, a period that ends before it starts, an option that does not exist, and a person or a task that is not there.
    const draft = await plan("refused.draft", "member", "first", 30), change = (label, body) => call("owner", "refused.update." + label, "PATCH", recurring + "/" + draft.id, { body: { start: at(30), end: at(30), hoursPerDay: 1, ...body } });
    for (const [label, hoursPerDay] of Object.entries({ zero: 0, negative: -1, "too-many": 25, tiny: 0.005, null: null })) await change("hours-" + label, { hoursPerDay });
    await change("end-before-start", { start: at(31) });
    await change("option-unknown", { seriesUpdateOption: "ZZ" });
    await change("task-unknown", { taskId: UNKNOWN });
    // A request that Clockify accepts after all makes an assignment, which the run removes.
    const refused = async (label, method, tail, options) => {
        const { status, data } = await call("owner", "refused." + label, method, tail, options);
        if (status < 300) for (const { id } of [data].flat()) claim("assignment", id);
    };
    await refused("create.hours-tiny", "POST", recurring, { body: { userId: users.member, projectId: projects.first.id, start: at(30), end: at(30), hoursPerDay: 0.005 } });
    await call("owner", "refused.publish.end-before-start", "PUT", "/scheduling/assignments/publish", { body: { start: at(31), end: at(30), notifyUsers: false } });
    const copy = (label, body) => refused("copy." + label, "POST", "/scheduling/assignments/" + draft.id + "/copy", { body });
    await copy("person-unknown", { userId: UNKNOWN, seriesUpdateOption: "THIS_ONE" });
    await copy("option-unknown", { userId: users.owner, seriesUpdateOption: "ZZ" });
    await call("owner", "refused.series.weeks-zero", "PUT", "/scheduling/assignments/series/" + draft.id, { body: { repeat: true, weeks: 0 } });
    await call("owner", "refused.delete.option-unknown", "DELETE", recurring + "/" + draft.id, { query: { seriesUpdateOption: "ZZ" } });
    await list("after-the-refusals", { start: at(29), end: at(32) });
}

/** The days in the totals of one project and of one person: for plans that end at midnight or a second before it, for one and for two people, and for a period that is shorter than the plan. */
async function scheduleDays({ call, make, name, users, roster }) {
    noNotices(roster);
    const recurring = "/scheduling/assignments/recurring", first = Date.parse("2087-03-04T00:00:00Z"), day = 24 * HOURS * 1000; // a Tuesday
    const at = (days) => iso(first + days * day), late = (days) => iso(first + (days + 1) * day - 1000);
    // [person, start, end] of each plan, three days long.
    const cases = { midnight: [["member", at(0), at(2)]], "before-midnight": [["member", at(0), late(2)]], "two-people": [["member", at(0), at(2)], ["owner", at(0), at(2)]], published: [["member", at(0), at(2)]], "published-and-draft": [["member", at(0), at(2)], ["owner", at(1), at(2)]] };
    const projects = {};
    for (const [text, plans] of Object.entries(cases)) {
        projects[text] = await make("project", "owner", "project." + text, { name: name(text), isPublic: true });
        for (const [index, [role, start, end]] of plans.entries()) {
            await make("assignment", "owner", `${text}.plan-${index + 1}`, { start, end, hoursPerDay: 1, userId: users[role], projectId: projects[text].id }, { tail: recurring });
        }
    }
    await call("owner", "published.publish", "PUT", "/scheduling/assignments/publish", { body: { start: at(0), end: at(2), notifyUsers: false, search: projects.published.name } });
    await call("owner", "published-and-draft.publish", "PUT", "/scheduling/assignments/publish", { body: { start: at(0), end: at(2), notifyUsers: false, search: projects["published-and-draft"].name, userFilter: people([users.member]) } });
    const periods = { "to-midnight": { start: at(0), end: at(6) }, "to-before-midnight": { start: at(0), end: late(6) }, "one-day": { start: at(1), end: late(1) }, "from-the-day-before": { start: at(-1), end: at(6) } };
    for (const [label, query] of Object.entries(periods)) {
        for (const [text, { id }] of Object.entries(projects)) await call("owner", `project.${text}.${label}`, "GET", "/scheduling/assignments/projects/totals/" + id, { query, all: true });
        await call("owner", "projects." + label, "GET", "/scheduling/assignments/projects/totals", { query: { ...query, ...PAGE }, all: true });
        for (const role of ["owner", "member"]) await call("owner", `person.${role}.${label}`, "GET", "/scheduling/assignments/users/" + users[role] + "/totals", { query, all: true });
        await call("member", "own." + label, "GET", "/scheduling/assignments/users/" + users.member + "/totals", { query, all: true });
        await call("member", "own-list." + label, "POST", "/scheduling/assignments/user-filter/totals", { body: { ...query, page: 1, pageSize: 50 }, all: true });
    }
}

/** One record of each type in one list of changes, a running entry that is changed and stopped, and the projects and tasks of a client that is archived with them. */
async function changeTypes({ call, make, quiet, name, users }) {
    const list = (label, kind, types, from) => call("owner", kind + "." + label, "GET", "/entities/" + kind,
        { query: [...types.map((type) => ["type", type]), ["start", from], ["end", nowPlus(60_000)], ["limit", 200]] });
    const types = ["TAGS", "USER_GROUPS", "TIME_ENTRY", "HOLIDAYS", "CLIENTS", "CUSTOM_FIELDS", "PROJECTS", "TASKS"];
    const people = (ids) => ({ ids, contains: "CONTAINS", status: "ALL" });
    const start = nowPlus(0);
    await pause(1_100);
    const client = await make("client", "owner", "create.client", { name: name("client") });
    const project = await make("project", "owner", "create.project", { name: name("project"), isPublic: true, clientId: client.id }), path = "/projects/" + project.id;
    const task = await make("task", "owner", "create.task", { name: name("task") }, { tail: path + "/tasks" });
    const tag = await make("tag", "owner", "create.tag", { name: name("tag") });
    const field = await make("field", "owner", "create.field", { name: name("field"), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" });
    const day = { datePeriod: { startDate: "2018-07-11", endDate: "2018-07-11" }, occursAnnually: false, everyoneIncludingNew: false, users: people([users.owner]) };
    const holiday = await make("holiday", "owner", "create.holiday", { name: name("holiday"), ...day });
    const hour = { ...span("2018-07-09T08:00:00Z", HOURS), projectId: project.id, description: name("entry") };
    const entry = await make("entry", "owner", "create.entry", hour);
    const group = await make("group", "owner", "create.group", { name: name("group") });
    await list("types", "created", types, start);
    await list("types-reversed", "created", types.toReversed(), start);

    const { data: open } = await quiet("owner", "GET", "/time-entries/status/in-progress", { query: PAGE });
    if (!open.some(({ userId }) => userId === users.member)) {
        const begin = nowPlus(-600_000), mine = "/user/" + users.member + "/time-entries";
        const running = await make("entry", "member", "create.running", { start: begin, projectId: project.id, description: name("running") });
        await pause(1_100);
        const between = nowPlus(0);
        await pause(1_100);
        await call("member", "update.running", "PUT", "/time-entries/" + running.id, { body: { start: begin, projectId: project.id, description: name("running-b") } });
        await list("running", "updated", ["TIME_ENTRY"], between);
        await pause(1_100);
        const stopped = nowPlus(0);
        await pause(1_100);
        await call("member", "stop.running", "PATCH", mine, { body: { end: nowPlus(0) } });
        await list("stopped", "updated", ["TIME_ENTRY"], stopped);
        await list("stopped", "created", ["TIME_ENTRY"], start);
        await list("stopped.since-the-stop", "created", ["TIME_ENTRY"], stopped);
    }

    await pause(1_100);
    const changed = nowPlus(0);
    await pause(1_100);
    const writes = [["/tags/" + tag.id, { name: name("tag-b") }], ["/user-groups/" + group.id, { name: name("group-b") }], ["/time-entries/" + entry.id, { ...hour, description: name("entry-b") }],
        ["/holidays/" + holiday.id, { name: name("holiday-b"), ...day }], ["/clients/" + client.id, { name: name("client-b") }],
        ["/custom-fields/" + field.id, { name: name("field-b"), type: "TXT", status: "VISIBLE" }], [path, { name: name("project-b"), clientId: client.id }], [path + "/tasks/" + task.id, { name: name("task-b") }]];
    for (const [tail, body] of writes) await call("owner", "update." + tail.split("/").at(-2), "PUT", tail, { body });
    await list("types", "updated", types, changed);
    await pause(1_100);
    const archived = nowPlus(0);
    await pause(1_100);
    await call("owner", "archive.client", "PUT", "/clients/" + client.id, { query: { "archive-projects": true, "mark-tasks-as-done": true }, body: { name: name("client-b"), archived: true } });
    for (const type of ["CLIENTS", "PROJECTS", "TASKS"]) await list(type + ".after-archive", "updated", [type], archived);
    const short = (rows) => rows.map(({ id, name, status }) => ({ id, name, status }));
    for (const order of ["ASCENDING", "DESCENDING"]) {
        await call("owner", "people.order-alone." + order, "GET", "/users", { query: { ...PAGE, "sort-order": order }, all: true, keep: short });
        await call("owner", "people.order-alone.filter." + order, "POST", "/users/info", { body: { sortOrder: order, page: 1, pageSize: 200 }, all: true, keep: short });
    }
}

/** What a read of the tasks of a missing project answers. Each request is sent eight times, because one ID got two different answers before. */
async function absentProjects({ call, make, quiet, name }) {
    const gone = await make("project", "owner", "gone.create", { name: name("gone"), isPublic: true });
    await quiet("owner", "PUT", "/projects/" + gone.id, { body: { archived: true } });
    await call("owner", "gone.delete", "DELETE", "/projects/" + gone.id);
    const ids = { never: UNKNOWN, gone: gone.id, word: "zz", "no-hexadecimal": "z".repeat(24) };
    for (let round = 1; round <= 8; round++) {
        for (const [label, id] of Object.entries(ids)) {
            await call("owner", "tasks." + label, "GET", "/projects/" + id + "/tasks", { more: { round } });
            await call("owner", "task." + label, "GET", "/projects/" + id + "/tasks/" + UNKNOWN, { more: { round } });
        }
    }
}

export const topics = {
    "people-filters": { description: "The two lists of people: the memberships of projects and groups in their order, a name in small and in capital letters, the sorts and the states of an account. A list with memberships has the four people of the run only.", run: peopleFilters },
    "change-order": { description: "The lists of created, updated and deleted records with several records and with two types, and the changes elsewhere that count as an update of a record.", run: changeOrder },
    "assignment-filters": { description: "The filters of a publication and of the totals by project, and the update, the deletion and the copy of a part of a series of scheduling assignments.", run: assignmentFilters },
    "private-plan": { description: "The assignments of a private project in the totals of people, of one person and of projects.", run: privatePlan },
    "plan-forms": { description: "Texts that are no time in the lists and writes of the schedule and in the lists of changes, two of them at once, hours that are no number, null in a filter, a publication with two filters, the days without work and the copy of the last row of a series.", run: planForms },
    "plan-order": { description: "The order of the people, the projects and the assignments in the lists of the schedule.", run: planOrder },
    "plan-lists": { description: "The sorts and the name in the list of assignments, the search and the groups in the totals of people, and the publication for a group and for somebody who is not there.", run: planLists },
    "schedule-days": { description: "The days in the totals of one project and of one person, for a period that holds the plans and for a shorter one.", run: scheduleDays },
    "change-types": { description: "The lists of changes with a record of each type, with an entry that ran at first, and with the projects and tasks of a client that is archived with them. The two lists of people with an order and no column.", run: changeTypes },
    "absent-projects": { description: "What a read of the tasks of a missing project answers, eight times for each kind of ID.", run: absentProjects },
    "missing-fields": { description: "The field that a refusal names when a scheduling request lacks several.", run: missingFields },
};
