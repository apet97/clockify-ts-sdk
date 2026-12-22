// Topics of whole-reply-probe.mjs about projects, custom fields, user groups, profiles, templates, webhooks, capacity,
// shared reports and time entries: each operation as every role, its refusals, and the read that shows a change.
import { ALL_ROLES, HOURS, PAGE, UNKNOWN, emptyRange, iso, noNotices, noTimers, nowPlus, oneOf, pause, reportOf, span } from "./whole-reply-helpers.mjs";
import { overtime, projectsWithAmounts, weekGroups } from "./whole-reply-settings.mjs";

const LOWER_ROLES = ["team_manager", "member"];
const NO_ID = "zz"; // a path segment that is no ID

/** A project's estimate, members, rates and template mark, a copy of a template, and what each role is refused. */
async function projectWrites({ call, make, quiet, name, users, stamp }) {
    const client = await make("client", "owner", "client", { name: name("client") }), group = await make("group", "owner", "group", { name: name("group") });
    await call("owner", "group.member", "POST", "/user-groups/" + group.id + "/users", { body: { userId: users.team_manager } });
    const project = await make("project", "owner", "project", { name: name("project"), clientId: client.id, isPublic: true, billable: true, color: "#4CAF50", note: name("note"), hourlyRate: { amount: 5000 }, costRate: { amount: 2000 } });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" });
    const at = "/projects/" + project.id, unknown = "/projects/" + UNKNOWN;
    const write = async (role, label, method, tail, body) => {
        const answer = await call(role, label, method, tail, { body });
        if (answer.status < 300) await call("owner", label + ".after", "GET", at);
        return answer;
    };

    const manual = { active: true, estimate: "PT10H", type: "MANUAL", includeNonBillable: true }, off = { active: false }, money = { active: true, estimate: 150_000, type: "MANUAL", includeExpenses: true };
    for (const [role, label, body] of [
        ["owner", "time", { timeEstimate: manual, budgetEstimate: off }], ["admin", "time-monthly", { timeEstimate: { ...manual, includeNonBillable: false, resetOption: "MONTHLY" }, budgetEstimate: off }],
        ["owner", "time-from-tasks", { timeEstimate: { active: true, type: "AUTO" }, budgetEstimate: off }], ["owner", "money", { timeEstimate: off, budgetEstimate: money }],
        ["admin", "money-from-tasks", { timeEstimate: off, budgetEstimate: { active: true, type: "AUTO" } }], ["owner", "both", { timeEstimate: manual, budgetEstimate: money }], ["owner", "none", { timeEstimate: off, budgetEstimate: off }],
        ["owner", "empty", {}], ["owner", "time-alone", { timeEstimate: manual }], ["owner", "money-alone", { budgetEstimate: money }], ["owner", "fraction-of-an-hour", { timeEstimate: { ...manual, estimate: "PT1.5H" } }],
        ["owner", "type-unknown", { timeEstimate: { ...manual, type: "ZZ" } }], ["owner", "below-zero", { timeEstimate: { ...manual, estimate: "PT-1H" } }], ["owner", "money-below-zero", { timeEstimate: off, budgetEstimate: { ...money, estimate: -1 } }],
    ]) await write(role, "estimate." + label, "PATCH", at + "/estimate", body);
    for (const role of LOWER_ROLES) await call(role, "estimate.refused", "PATCH", at + "/estimate", { body: { timeEstimate: manual, budgetEstimate: off } });
    for (const role of ALL_ROLES) await call(role, "estimate.never", "PATCH", unknown + "/estimate", { body: { timeEstimate: manual, budgetEstimate: off } });

    const members = at + "/memberships", ofGroup = (ids, status = "ALL") => ({ contains: "CONTAINS", ids, status });
    for (const [role, label, body] of [
        ["owner", "add", { userIds: [users.member], remove: false }], ["admin", "add-two", { userIds: [users.team_manager, users.admin], remove: false }], ["owner", "add-again", { userIds: [users.member], remove: false }],
        ["owner", "remove", { userIds: [users.team_manager], remove: true }], ["owner", "remove-again", { userIds: [users.team_manager], remove: true }], ["owner", "add-group", { userGroups: ofGroup([group.id]), remove: false }],
        ["owner", "remove-group", { userGroups: ofGroup([group.id]), remove: true }], ["owner", "without-remove", { userIds: [users.team_manager] }], ["owner", "nobody", { userIds: [], remove: false }], ["owner", "empty", {}],
        ["owner", "never-user", { userIds: [UNKNOWN], remove: false }], ["owner", "never-group", { userGroups: ofGroup([UNKNOWN]), remove: false }],
    ]) await write(role, "members." + label, "POST", members, body);
    for (const role of LOWER_ROLES) await call(role, "members.refused", "POST", members, { body: { userIds: [users.member], remove: false } });
    for (const role of ALL_ROLES) await call(role, "members.never", "POST", unknown + "/memberships", { body: { userIds: [users.member], remove: false } });
    const rated = (role, hourly, cost) => ({ userId: users[role], hourlyRate: { amount: hourly }, ...(cost !== undefined && { costRate: { amount: cost } }) });
    for (const [role, label, body] of [
        ["owner", "two-rates", { memberships: [rated("member", 4000, 1500), rated("admin", 3000)] }], ["admin", "one-person", { memberships: [rated("team_manager", 2500)] }], ["owner", "without-rates", { memberships: [{ userId: users.member }] }],
        ["owner", "with-group", { memberships: [{ userId: users.member }], userGroups: ofGroup([group.id]) }], ["owner", "group-alone", { memberships: [], userGroups: ofGroup([group.id], "ACTIVE") }],
        ["owner", "nobody", { memberships: [] }], ["owner", "empty", {}], ["owner", "never-user", { memberships: [{ userId: UNKNOWN }] }], ["owner", "rate-below-zero", { memberships: [rated("member", -1)] }],
    ]) await write(role, "replace-members." + label, "PATCH", members, body);
    for (const role of LOWER_ROLES) await call(role, "replace-members.refused", "PATCH", members, { body: { memberships: [{ userId: users.member }] } });
    for (const role of ALL_ROLES) await call(role, "replace-members.never", "PATCH", unknown + "/memberships", { body: { memberships: [{ userId: users.member }] } });

    await call("owner", "rates.members", "POST", members, { body: { userIds: [users.member, users.team_manager], remove: false } });
    const rate = (kind, user = users.member, root = at) => root + "/users/" + user + "/" + kind + "-rate";
    for (const kind of ["hourly", "cost"]) {
        await write("owner", kind + "-rate.set", "PUT", rate(kind), { amount: 4200 });
        await write("admin", kind + "-rate.changed", "PUT", rate(kind), { amount: 4300, since: "2024-01-01T00:00:00Z" });
        await write("owner", kind + "-rate.zero", "PUT", rate(kind, users.team_manager), { amount: 0 });
        for (const [label, body] of Object.entries({ "below-zero": { amount: -1 }, fraction: { amount: 12.5 }, "amount-null": { amount: null }, empty: {}, "since-in-the-future": { amount: 1, since: "2099-01-01T00:00:00Z" } })) await write("owner", kind + "-rate." + label, "PUT", rate(kind), body);
        await call("owner", kind + "-rate.not-a-member", "PUT", rate(kind, users.admin), { body: { amount: 1 } });
        await call("owner", kind + "-rate.no-hexadecimal-project", "PUT", rate(kind, users.member, "/projects/" + "z".repeat(24)), { body: { amount: 1 } });
        for (const role of LOWER_ROLES) await call(role, kind + "-rate.refused", "PUT", rate(kind), { body: { amount: 1 } });
        for (const role of ALL_ROLES) {
            await call(role, kind + "-rate.never-user", "PUT", rate(kind, UNKNOWN), { body: { amount: 1 } });
            await call(role, kind + "-rate.never-project", "PUT", rate(kind, users.member, unknown), { body: { amount: 1 } });
        }
    }
    for (const role of ALL_ROLES) await call(role, "read.after-rates", "GET", at, { query: { hydrated: "true" } });

    const templates = (role, label) => call(role, "templates." + label, "GET", "/projects", { query: { "is-template": "true", name: name("") } });
    for (const role of LOWER_ROLES) await call(role, "template.refused", "PATCH", at + "/template", { body: { isTemplate: true } });
    await write("owner", "template.mark", "PATCH", at + "/template", { isTemplate: true });
    for (const role of ALL_ROLES) await templates(role, "marked");
    await write("owner", "template.mark-again", "PATCH", at + "/template", { isTemplate: true });
    const copy = (role, label, body) => call(role, "copy." + label, "POST", "/projects/from-template", { body: { name: name(label), templateProjectId: project.id, clientId: client.id, color: "#8BC34A", isPublic: true, ...body } });
    for (const [role, label, body] of [["owner", "public", {}], ["admin", "private", { isPublic: false }], ["owner", "without-client", { clientId: undefined }]]) {
        await make("project", role, "copy." + label, { name: name(label), templateProjectId: project.id, clientId: client.id, color: "#8BC34A", isPublic: true, ...body }, { tail: "/projects/from-template" });
    }
    for (const role of LOWER_ROLES) await copy(role, "refused", {});
    for (const [label, body] of Object.entries({ "never-template": { templateProjectId: UNKNOWN }, "template-missing": { templateProjectId: undefined }, "name-missing": { name: undefined }, "name-in-use": { name: name("public") }, "never-client": { clientId: UNKNOWN } })) await copy("owner", label, body);
    await write("admin", "template.unmark", "PATCH", at + "/template", { isTemplate: false });
    await copy("owner", "no-template", {});
    for (const [label, body] of Object.entries({ "unmark-again": { isTemplate: false }, text: { isTemplate: "yes" }, empty: {}, null: { isTemplate: null } })) await write("owner", "template." + label, "PATCH", at + "/template", body);
    for (const role of ALL_ROLES) await call(role, "template.never", "PATCH", unknown + "/template", { body: { isTemplate: true } });

    // Lists by a person or a group of the project, and in the order of its numbers.
    await write("owner", "list.add-group", "POST", members, { userGroups: ofGroup([group.id]), remove: false });
    for (const [label, query] of Object.entries({ "of-user": { users: users.member, "contains-user": "true" }, "without-user": { users: users.member, "contains-user": "false" }, "of-active-user": { users: users.member, "contains-user": "true", "user-status": "ACTIVE" },
        "of-group": { userGroups: group.id, "contains-group": "true" }, "without-group": { userGroups: group.id, "contains-group": "false" }, "of-group.name-with-a-dash": { "user-groups": group.id, "contains-group": "true" }, "by-budget": { "sort-column": "BUDGET" }, "by-progress": { "sort-column": "PROGRESS" }, "by-duration": { "sort-column": "DURATION" }, hydrated: { hydrated: "true" } })) {
        for (const role of ["owner", "member"]) await call(role, "list." + label, "GET", "/projects", { query: { ...PAGE, name: stamp, ...query } });
    }

    const tasks = at + "/tasks";
    await call("owner", "task.assign", "PUT", tasks + "/" + task.id, { body: { name: task.name, assigneeIds: [users.member] } });
    for (const role of LOWER_ROLES) await call(role, "task.update", "PUT", tasks + "/" + task.id, { body: { name: name("task-" + role) } });
    for (const role of ALL_ROLES) {
        const other = await make("task", "owner", "task.for-" + role, { name: name("task-for-" + role) }, { tail: tasks });
        await call(role, "task.delete-active", "DELETE", tasks + "/" + other.id);
        await call("owner", "task.done-for-" + role, "PUT", tasks + "/" + other.id, { body: { name: other.name, status: "DONE" } });
        await call(role, "task.delete", "DELETE", tasks + "/" + other.id);
        await call(role, "task.delete-again", "DELETE", tasks + "/" + other.id);
        await call(role, "task.delete-never", "DELETE", tasks + "/" + UNKNOWN);
        await call(role, "tasks.list", "GET", tasks);
        await call(role, "tasks.of-never-project", "GET", unknown + "/tasks");
    }
    await call("owner", "tasks.no-id", "GET", "/projects/" + NO_ID + "/tasks");

    const gone = await make("project", "owner", "gone.create", { name: name("gone"), isPublic: true });
    await quiet("owner", "PUT", "/projects/" + gone.id, { body: { archived: true } });
    await call("owner", "gone.delete", "DELETE", "/projects/" + gone.id);
    for (const role of ALL_ROLES) {
        await call(role, "project.gone", "GET", "/projects/" + gone.id);
        await call(role, "project.never", "GET", unknown);
        await call(role, "tasks.gone", "GET", "/projects/" + gone.id + "/tasks");
    }
    await call("owner", "project.no-id", "GET", "/projects/" + NO_ID);
}

/** Custom fields of the workspace and of a project as an admin. No field is required, so nobody's entries are refused. */
async function fields({ call, make, name }) {
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true });
    const text = await make("field", "admin", "create.text", { name: name("text"), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE", description: name("about"), placeholder: name("here"), workspaceDefaultValue: name("default") });
    const choice = await make("field", "admin", "create.dropdown", { name: name("choice"), type: "DROPDOWN_SINGLE", entityType: "TIMEENTRY", status: "INVISIBLE", allowedValues: ["zz-a", "zz-b"] });
    const list = (role, label, query) => call(role, "list." + label, "GET", "/custom-fields", { query }), ofProject = "/projects/" + project.id + "/custom-fields";
    for (const role of ALL_ROLES) await list(role, "all", { name: name("") });
    const body = { name: text.name, type: "TXT", status: "VISIBLE" };
    for (const [label, more] of Object.entries({ rename: { name: name("renamed") }, invisible: { status: "INVISIBLE" }, inactive: { status: "INACTIVE" }, "default": { workspaceDefaultValue: name("other") }, "only-admins": { onlyAdminCanEdit: true }, "other-type": { type: "NUMBER" }, "status-missing": { status: undefined }, "name-missing": { name: undefined } })) {
        const { status } = await call("admin", "update." + label, "PUT", "/custom-fields/" + text.id, { body: { ...body, ...more } });
        if (status < 300) await list("owner", "after-" + label, { name: name("") });
    }
    await call("admin", "update.dropdown", "PUT", "/custom-fields/" + choice.id, { body: { name: choice.name, type: "DROPDOWN_SINGLE", status: "VISIBLE", allowedValues: ["zz-a", "zz-c"], workspaceDefaultValue: "zz-c" } });
    for (const role of LOWER_ROLES) await call(role, "update.refused", "PUT", "/custom-fields/" + text.id, { body });
    for (const role of ALL_ROLES) await call(role, "update.never", "PUT", "/custom-fields/" + UNKNOWN, { body });
    for (const [label, id, change] of [["text", text.id, { status: "VISIBLE", defaultValue: name("of-project") }], ["dropdown", choice.id, { status: "INVISIBLE", defaultValue: "zz-a" }], ["dropdown-not-allowed", choice.id, { status: "VISIBLE", defaultValue: "zz-z" }], ["inactive", text.id, { status: "INACTIVE" }], ["empty", text.id, {}]]) {
        await call("admin", "project." + label, "PATCH", ofProject + "/" + id, { body: change });
        await call("admin", "project." + label + ".after", "GET", ofProject);
    }
    for (const role of LOWER_ROLES) await call(role, "project.refused", "PATCH", ofProject + "/" + text.id, { body: { status: "VISIBLE", defaultValue: "zz" } });
    for (const role of ALL_ROLES) {
        await call(role, "project.list", "GET", ofProject);
        await call(role, "project.never-field", "PATCH", ofProject + "/" + UNKNOWN, { body: { status: "VISIBLE", defaultValue: "zz" } });
        await call(role, "project.never-project", "PATCH", "/projects/" + UNKNOWN + "/custom-fields/" + text.id, { body: { status: "VISIBLE", defaultValue: "zz" } });
    }
    await call("admin", "project.remove", "DELETE", ofProject + "/" + choice.id);
    await call("admin", "project.remove.after", "GET", ofProject);
    await call("admin", "delete", "DELETE", "/custom-fields/" + choice.id);
    await list("admin", "after-delete", { name: name("") });
}

/** The members of a user group: added and removed by each role, with the group after each change. */
async function groupMembers({ call, make, name, users }) {
    const group = await make("group", "admin", "group", { name: name("group") }), at = "/user-groups/" + group.id + "/users", show = (label) => call("owner", "after." + label, "GET", "/user-groups", { query: { name: group.name } });
    const add = (role, label, body, path = at) => call(role, "add." + label, "POST", path, { body }), remove = (role, label, user, path = at) => call(role, "remove." + label, "DELETE", path + "/" + user);
    for (const [role, who] of [["owner", "member"], ["admin", "team_manager"], ["owner", "admin"]]) {
        await add(role, who, { userId: users[who] });
        await show("add-" + who);
    }
    await add("owner", "again", { userId: users.member });
    for (const role of LOWER_ROLES) {
        await add(role, "refused", { userId: users.owner });
        await remove(role, "refused", users.member);
    }
    for (const role of ALL_ROLES) {
        await add(role, "never-user", { userId: UNKNOWN });
        await add(role, "never-group", { userId: users.member }, "/user-groups/" + UNKNOWN + "/users");
        await remove(role, "never-user", UNKNOWN);
        await remove(role, "never-group", users.member, "/user-groups/" + UNKNOWN + "/users");
    }
    await add("owner", "empty", {});
    for (const [role, who] of [["admin", "team_manager"], ["owner", "member"]]) {
        await remove(role, who, users[who]);
        await show("remove-" + who);
        await remove(role, who + ".again", users[who]);
    }
    for (const [label, query] of Object.entries({ hydrated: { name: group.name, "includeTeamManagers": "true" } })) for (const role of ALL_ROLES) await call(role, "list." + label, "GET", "/user-groups", { query });
}

/** The profile of each person, read by each role, while the workspace has a custom field for people that nobody filled in. */
async function memberProfiles({ call, make, name, users }) {
    await make("field", "owner", "field", { name: name("field"), type: "TXT", entityType: "USER", status: "VISIBLE", description: name("about"), placeholder: name("here") });
    for (const role of ALL_ROLES) {
        for (const who of ALL_ROLES) await call(role, "of-" + who, "GET", "/member-profile/" + users[who], { all: true });
        await call(role, "never", "GET", "/member-profile/" + UNKNOWN);
    }
    await call("owner", "no-id", "GET", "/member-profile/" + NO_ID);
}

/** Templates of the weekly timesheet. A template belongs to the person who makes it. */
async function templates({ call, make, claim, name }) {
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true }), task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" });
    const entry = await make("entry", "member", "entry", { ...span("2024-03-05T08:00:00Z", HOURS), projectId: project.id, description: name("work") });
    const list = (role, label, query) => call(role, "list." + label, "GET", "/templates", { query }), own = {};
    const create = async (role, label, body) => {
        const { data } = await call(role, "create." + label, "POST", "/templates", { body });
        for (const template of Array.isArray(data) ? data : []) claim("template", template.id, template.name, { role });
        return data?.[0]?.id;
    };
    const plan = (label, more) => ({ name: name(label), projectsAndTasks: [{ projectId: project.id }], ...more });
    await list("member", "none");
    for (const role of ALL_ROLES) own[role] = await create(role, "one", [plan("one-" + role)]);
    await create("member", "two", [plan("second", { projectsAndTasks: [{ projectId: project.id, taskId: task.id }] }), plan("third", { weekStart: "2024-03-04" })]);
    await create("member", "with-entry", [plan("with-entry", { timeEntryIds: [entry.id], weekStart: "2024-03-04" })]);
    for (const [label, body] of Object.entries({ "nothing": [], "name-missing": [plan("x", { name: undefined })], "projects-missing": [plan("x", { projectsAndTasks: undefined })], "projects-empty": [plan("projects-empty", { projectsAndTasks: [] })],
        "never-project": [plan("x", { projectsAndTasks: [{ projectId: UNKNOWN }] })], "name-in-use": [plan("one-member")] })) await create("member", label, body);
    for (const role of ALL_ROLES) await list(role, "own");
    for (const [label, query] of Object.entries({ "page-1-of-2": { page: 1, "page-size": 2 }, "page-2-of-2": { page: 2, "page-size": 2 }, "page-99": { page: 99 }, "by-name": { name: name("one") }, "cleansed": { cleansed: "true" }, "hydrated": { hydrated: "true" }, "week-start": { "week-start": "2024-03-04" }, "page-zero": { page: 0 } })) await list("member", label, query);
    const at = (id) => "/templates/" + id;
    for (const role of ALL_ROLES) {
        for (const [label, id] of Object.entries({ own: own[role], "of-member": own.member, never: UNKNOWN })) await call(role, "get." + label, "GET", at(id));
        for (const [label, id] of Object.entries({ own: own[role], "of-member": own.member, never: UNKNOWN })) await call(role, "update." + label, "PATCH", at(id), { body: { name: name(label + "-by-" + role) } });
    }
    await call("member", "update.name-missing", "PATCH", at(own.member), { body: {} });
    await list("member", "after-update");
    for (const role of ["team_manager", "admin", "owner"]) {
        await call(role, "delete.of-member", "DELETE", at(own.member));
        await call(role, "delete.own", "DELETE", at(own[role]));
        await call(role, "delete.own-again", "DELETE", at(own[role]));
    }
    await call("member", "delete.own", "DELETE", at(own.member));
    for (const role of ALL_ROLES) await call(role, "delete.never", "DELETE", at(UNKNOWN));
    await list("member", "after-delete");
}

/** Webhooks: each operation as every role, and the log of deliveries that failed, because the address does not exist. */
async function webhooks({ call, make, until, quiet, name }) {
    const body = (label, more) => ({ name: name(label).slice(0, 30), url: "https://example.invalid/zz-live", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: [], ...more });
    const first = await make("webhook", "owner", "create", body("o")), second = await make("webhook", "admin", "create", body("a", { webhookEvent: "NEW_CLIENT" }));
    for (const role of LOWER_ROLES) await call(role, "create", "POST", "/webhooks", { body: body("no") });
    const at = (id) => "/webhooks/" + id, complete = body("changed", { webhookEvent: "NEW_TAG" });
    for (const role of ALL_ROLES) {
        await call(role, "list", "GET", "/webhooks");
        for (const [label, id] of Object.entries({ get: second.id, "get.never": UNKNOWN })) await call(role, label, "GET", at(id));
        for (const [label, id] of Object.entries({ update: second.id, "update.never": UNKNOWN })) await call(role, label, "PUT", at(id), { body: { ...complete, name: name("by-" + role[0]).slice(0, 30) } });
        for (const [label, id] of Object.entries({ token: second.id, "token.never": UNKNOWN })) await call(role, label, "PATCH", at(id) + "/token");
    }
    for (const type of ["USER_CREATED", "SYSTEM", "ADDON", "ZZ"]) await call("owner", "list." + type, "GET", "/webhooks", { query: { type } });
    await call("owner", "update.empty", "PUT", at(second.id), { body: {} });
    await call("owner", "list.after-updates", "GET", "/webhooks");

    for (const label of ["one", "two", "three"]) {
        await make("tag", "owner", "event." + label, { name: name(label) });
        await pause(1_500);
    }
    const logs = at(first.id) + "/logs", all = { sortByNewest: false, status: "ALL" };
    await until("owner", "logs.first", "POST", logs, { body: all }, (rows) => rows.length >= 3, { sinceMs: Date.now(), everyMs: 2_000, forMs: 60_000 });
    const day = 24 * HOURS * 1000, now = Date.now();
    for (const [label, sent, query] of [["newest-first", { ...all, sortByNewest: true }], ["failed", { ...all, status: "FAILED" }], ["succeeded", { ...all, status: "SUCCEEDED" }], ["empty", {}], ["status-unknown", { ...all, status: "ZZ" }],
        ["page-0-of-2", all, { page: 0, size: 2 }], ["page-1-of-2", all, { page: 1, size: 2 }], ["page-99", all, { page: 99 }], ["size-zero", all, { size: 0 }], ["window", { ...all, from: iso(now - day), to: iso(now + day) }], ["window-before", { ...all, from: iso(now - 2 * day), to: iso(now - day) }], ["no-date", { ...all, from: "zz", to: "zz" }]]) {
        await call("owner", "logs." + label, "POST", logs, { body: sent, query });
    }
    for (const [label, query] of Object.entries({ all: {}, retrying: { statuses: "RETRYING" }, failed: { statuses: "FAILED" }, succeeded: { statuses: "SUCCEEDED" }, "page-0-of-2": { page: 0, size: 2 }, "page-1-of-2": { page: 1, size: 2 }, "status-unknown": { statuses: "ZZ" } })) await call("owner", "statuses." + label, "GET", at(first.id) + "/statuses", { query });
    for (const role of ALL_ROLES) {
        await call(role, "logs", "POST", logs, { body: all });
        await call(role, "logs.never", "POST", at(UNKNOWN) + "/logs", { body: all });
        await call(role, "statuses", "GET", at(first.id) + "/statuses");
        await call(role, "statuses.never", "GET", at(UNKNOWN) + "/statuses");
        await call(role, "of-never-addon", "GET", "/addons/" + UNKNOWN + "/webhooks");
    }
    for (const role of [...LOWER_ROLES, "admin"]) await call(role, "delete", "DELETE", at(second.id));
    for (const role of ALL_ROLES) await call(role, "delete.gone", "DELETE", at(second.id));
    await call("owner", "list.after-delete", "GET", "/webhooks");
    await quiet("owner", "DELETE", at(first.id));
    await call("owner", "logs.after-delete", "POST", logs, { body: all });
}

/** The hours that are planned for a person and for a project in June 2099, read by each role. */
async function capacity({ call, make, name, users }) {
    const client = await make("client", "owner", "client", { name: name("client") });
    const [first, second] = [await make("project", "owner", "project.first", { name: name("first"), clientId: client.id, isPublic: true, billable: true }), await make("project", "owner", "project.second", { name: name("second"), isPublic: true })];
    const plan = (label, user, project, start, end, hoursPerDay, more) => make("assignment", "owner", label, { userId: users[user], projectId: project.id, start, end, hoursPerDay, includeNonWorkingDays: false, published: false, ...more });
    const week = await plan("plan.week", "member", first, "2099-06-01T00:00:00Z", "2099-06-05T23:59:59Z", 4);
    await plan("plan.two-days", "member", second, "2099-06-03T00:00:00Z", "2099-06-04T23:59:59Z", 6);
    await plan("plan.of-owner", "owner", first, "2099-06-08T00:00:00Z", "2099-06-09T23:59:59Z", 2.5);
    await call("owner", "publish", "PUT", "/scheduling/assignments/publish", { body: { start: "2099-06-08T00:00:00Z", end: "2099-06-09T23:59:59Z", notifyUsers: false } });
    const june = { start: "2099-06-01T00:00:00Z", end: "2099-06-30T23:59:59Z" }, base = "/scheduling/assignments", people = { userFilter: { contains: "CONTAINS", ids: Object.values(users), status: "ALL" } };
    const ofPeople = (role, label, body) => call(role, "people." + label, "POST", base + "/user-filter/totals", { body, all: true });
    for (const role of ALL_ROLES) {
        await ofPeople(role, "read", { ...june, ...people });
        for (const who of ["member", "owner"]) await call(role, "person." + who, "GET", base + "/users/" + users[who] + "/totals", { query: june, all: true });
        await call(role, "person.never", "GET", base + "/users/" + UNKNOWN + "/totals", { query: june });
        await call(role, "projects.post", "POST", base + "/projects/totals", { body: june });
        await call(role, "projects.get", "GET", base + "/projects/totals", { query: june });
        await call(role, "project", "GET", base + "/projects/totals/" + first.id, { query: june });
        await call(role, "project.never", "GET", base + "/projects/totals/" + UNKNOWN, { query: june });
        await call(role, "list", "GET", base + "/all", { query: june });
    }
    const windows = { "start-missing": { end: june.end }, "end-missing": { start: june.start }, "end-before-start": { start: june.end, end: june.start }, "no-date": { start: "zz", end: "zz" }, "part": { start: "2099-06-03T00:00:00Z", end: "2099-06-03T23:59:59Z" }, "none": { start: "2099-08-01T00:00:00Z", end: "2099-08-02T00:00:00Z" } };
    for (const [label, window] of Object.entries(windows)) {
        await ofPeople("owner", label, { ...window, ...people });
        await call("owner", "person." + label, "GET", base + "/users/" + users.member + "/totals", { query: window, all: true });
        await call("owner", "projects.post." + label, "POST", base + "/projects/totals", { body: window });
        await call("owner", "projects.get." + label, "GET", base + "/projects/totals", { query: window });
        await call("owner", "project." + label, "GET", base + "/projects/totals/" + first.id, { query: window });
    }
    const only = (contains, ...who) => ({ userFilter: { contains, ids: who.map((role) => users[role]), status: "ALL" } });
    for (const [label, body] of Object.entries({ published: { ...people, statusFilter: "PUBLISHED" }, unpublished: { ...people, statusFilter: "UNPUBLISHED" }, "status-all": { ...people, statusFilter: "ALL" }, "status-unknown": { ...people, statusFilter: "ZZ" }, "one-person": only("CONTAINS", "member"),
        "page-1-of-2": { ...people, page: 1, pageSize: 2 }, "page-2-of-2": { ...people, page: 2, pageSize: 2 }, "page-size-zero": { ...people, pageSize: 0 }, "page-size-201": { ...people, pageSize: 201 }, "never-user": { userFilter: { contains: "CONTAINS", ids: [UNKNOWN], status: "ALL" } } })) await ofPeople("owner", label, { ...june, ...body });
    for (const [label, more] of Object.entries({ published: { statusFilter: "PUBLISHED" }, unpublished: { statusFilter: "UNPUBLISHED" }, search: { search: first.name }, "page-1-of-1": { page: 1, pageSize: 1, search: name("") }, "page-2-of-1": { page: 2, pageSize: 1, search: name("") } })) await call("owner", "projects.post." + label, "POST", base + "/projects/totals", { body: { ...june, ...more } });
    for (const [label, more] of Object.entries({ search: { search: first.name }, "page-1-of-1": { page: 1, "page-size": 1, search: name("") }, "page-2-of-1": { page: 2, "page-size": 1, search: name("") } })) await call("owner", "projects.get." + label, "GET", base + "/projects/totals", { query: { ...june, ...more } });
    // Refused plans and changes.
    const valid = { userId: users.member, projectId: first.id, ...june, hoursPerDay: 1 };
    for (const [label, body] of Object.entries({ empty: {}, "project-missing": { ...valid, projectId: undefined }, "user-missing": { ...valid, userId: undefined }, "never-project": { ...valid, projectId: UNKNOWN }, "never-user": { ...valid, userId: UNKNOWN }, "hours-25": { ...valid, hoursPerDay: 25 }, "hours-zero": { ...valid, hoursPerDay: 0 }, "end-before-start": { ...valid, start: june.end, end: june.start } })) await call("owner", "plan.refused." + label, "POST", base + "/recurring", { body });
    for (const role of LOWER_ROLES) await call(role, "plan.refused", "POST", base + "/recurring", { body: valid });
    for (const role of ALL_ROLES) await call(role, "change.never", "PATCH", base + "/recurring/" + UNKNOWN, { body: { ...june, hoursPerDay: 1 } });
    await call("owner", "change.empty", "PATCH", base + "/recurring/" + week.id, { body: {} });
}

/** A private shared report for a user group: who opens it and who finds it, while the member is in the group, after he left it, and after the group is deleted. */
async function groupSharedReport({ call, make, claim, name, users, roster }) {
    noNotices(roster);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), group = await make("group", "owner", "group", { name: name("group") });
    await make("entry", "member", "entry", { ...span("2024-04-02T08:00:00Z", 2 * HOURS), projectId: project.id, billable: true, description: name("work") });
    await call("owner", "group.add-member", "POST", "/user-groups/" + group.id + "/users", { body: { userId: users.member } });
    const filter = { dateRangeStart: "2024-04-01T00:00:00.000Z", dateRangeEnd: "2024-04-07T23:59:59.999Z", exportType: "JSON", amountShown: "EARNED", timeZone: "UTC", projects: { ids: [project.id], contains: "CONTAINS", status: "ALL" }, summaryFilter: { groups: ["PROJECT", "USER"] } };
    const { data } = await call("admin", "create.for-group", "POST", "/shared-reports", { body: { name: name("for-group"), type: "SUMMARY", isPublic: false, visibleToUsers: [], visibleToUserGroups: [group.id], filter } });
    claim("sharedReport", data.id, data.name, { role: "admin" }); // only its author may delete it
    const read = async (role, label) => {
        await call(role, label + ".view", "GET", "/shared-reports/" + data.id, { query: { exportType: "JSON" }, outside: true, all: true });
        for (const [kind, query] of [["all", {}], ["shared-with-me", { sharedReportsFilter: "SHARED_WITH_ME" }]]) await call(role, label + ".list." + kind, "GET", "/shared-reports", { query: { pageSize: 200, ...query } });
    };
    for (const role of ALL_ROLES) await read(role, "in-the-group");
    await call("owner", "group.remove-member", "DELETE", "/user-groups/" + group.id + "/users/" + users.member);
    await read("member", "after-the-group");
    await call("owner", "group.delete", "DELETE", "/user-groups/" + group.id);
    for (const role of ["owner", "admin"]) await read(role, "without-a-group");
}

/** The link of a detailed shared report while a field of time entries is visible, inactive, invisible and visible again, beside a field that is always inactive. */
async function linksWithInactiveFields({ call, make, claim, name, roster }) {
    noNotices(roster);
    const field = (label, status) => make("field", "owner", "field." + label, { name: name(label), type: "TXT", entityType: "TIMEENTRY", status });
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), changing = await field("changing", "VISIBLE");
    await field("inactive", "INACTIVE");
    await make("entry", "owner", "entry", { ...span("2024-04-10T08:00:00Z", 2 * HOURS), projectId: project.id, description: name("work"), billable: true, customFields: [{ customFieldId: changing.id, value: "zz-value" }] });
    const range = { ...reportOf("2024-04-08", 7), projects: oneOf(project.id), detailedFilter: { page: 1, pageSize: 50 } }, links = {};
    const share = async (label) => {
        const { data } = await call("owner", "create." + label, "POST", "/shared-reports", { body: { name: name(label), type: "DETAILED", isPublic: false, filter: range } });
        if (!data?.id) return;
        claim("sharedReport", data.id, data.name);
        links[label] = data.id;
    };
    await share("made-while-visible");
    for (const [label, status] of [["visible"], ["inactive", "INACTIVE"], ["invisible", "INVISIBLE"], ["visible-again", "VISIBLE"]]) {
        if (status) await call("owner", label + ".field", "PUT", "/custom-fields/" + changing.id, { body: { name: name("changing"), type: "TXT", status } });
        if (status === "INACTIVE") await share("made-while-inactive");
        for (const [link, id] of Object.entries(links)) await call("owner", label + ".link." + link, "GET", "/shared-reports/" + id, { query: { exportType: "JSON" }, outside: true, all: true });
        await call("owner", label + ".report", "POST", "/reports/detailed", { body: range, all: true });
    }
}

/** Shared reports of one week with two entries: made, listed, read, changed and deleted by each role. */
async function sharedReports({ call, make, claim, name, users, roster }) {
    noNotices(roster);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true, hourlyRate: { amount: 6000 } });
    for (const [role, day] of [["member", "2024-04-02"], ["owner", "2024-04-03"]]) await make("entry", role, "entry." + role, { ...span(day + "T08:00:00Z", 2 * HOURS), projectId: project.id, billable: true, description: name("work-" + role) });
    const week = { dateRangeStart: "2024-04-01T00:00:00.000Z", dateRangeEnd: "2024-04-07T23:59:59.999Z", exportType: "JSON", amountShown: "EARNED", timeZone: "UTC", projects: { ids: [project.id], contains: "CONTAINS", status: "ALL" } };
    const filters = { SUMMARY: { ...week, summaryFilter: { groups: ["PROJECT", "USER"] } }, DETAILED: { ...week, detailedFilter: { page: 1, pageSize: 50 } }, WEEKLY: { ...week, weeklyFilter: { group: "PROJECT", subgroup: "TIME" } } };
    const create = async (role, label, type, more) => {
        const { data } = await call(role, "create." + label, "POST", "/shared-reports", { body: { name: name(label), type, isPublic: false, filter: filters[type], ...more } });
        if (data?.id) claim("sharedReport", data.id, data.name, { role });
        return data?.id;
    };
    const summary = await create("owner", "summary", "SUMMARY"), shown = await create("admin", "for-member", "DETAILED", { visibleToUsers: [users.member], fixedDate: true }), open = await create("owner", "public", "WEEKLY", { isPublic: true });
    const own = {};
    for (const role of LOWER_ROLES) own[role] = await create(role, "of-" + role, "SUMMARY");
    for (const [label, body] of Object.entries({ "name-in-use": { name: name("summary") }, "name-missing": { name: undefined }, "filter-missing": { filter: undefined }, "filter-of-another-type": { filter: filters.DETAILED }, "type-missing": { type: undefined }, "type-unknown": { type: "ZZ" }, "dates-missing": { filter: { ...filters.SUMMARY, dateRangeStart: undefined, dateRangeEnd: undefined } }, "never-user": { name: name("never-user"), visibleToUsers: [UNKNOWN] } })) {
        await create("owner", label, "SUMMARY", body);
    }
    const list = (role, label, query) => call(role, "list." + label, "GET", "/shared-reports", { query }), view = (role, label, id, query = { exportType: "JSON" }) => call(role, "view." + label, "GET", "/shared-reports/" + id, { query, outside: true, all: true });
    for (const role of ALL_ROLES) {
        await list(role, "read", { pageSize: 200 });
        for (const [label, id] of Object.entries({ private: summary, "for-member": shown, public: open, "of-member": own.member, never: UNKNOWN })) if (id) await view(role, label, id);
    }
    for (const [label, query] of Object.entries({ "page-1-of-2": { page: 1, pageSize: 2 }, "page-2-of-2": { page: 2, pageSize: 2 }, "filter-created": { sharedReportsFilter: "CREATED_BY_ME" }, "filter-shared": { sharedReportsFilter: "SHARED_WITH_ME" }, "filter-unknown": { sharedReportsFilter: "ZZ" }, "page-zero": { page: 0 } })) for (const role of ["owner", "member"]) await list(role, label, query);
    for (const [label, id, query] of [["no-export-type", summary, {}], ["export-type-unknown", summary, { exportType: "ZZ" }], ["other-dates", summary, { dateRangeStart: "2024-04-03T00:00:00.000Z", dateRangeEnd: "2024-04-03T23:59:59.999Z" }], ["other-dates-fixed", shown, { dateRangeStart: "2024-04-03T00:00:00.000Z", dateRangeEnd: "2024-04-03T23:59:59.999Z" }],
        ["page-1-of-1", shown, { page: 1, pageSize: 1 }], ["page-2-of-1", shown, { page: 2, pageSize: 1 }], ["sorted", shown, { sortColumn: "USER", sortOrder: "ASCENDING" }]]) await view(id === shown ? "admin" : "owner", label, id, { ...(label !== "no-export-type" && { exportType: "JSON" }), ...query });

    const update = async (role, label, id, body) => {
        const { status } = await call(role, "update." + label, "PUT", "/shared-reports/" + id, { body });
        if (status < 300) await view("owner", "after-" + label, id);
    };
    const same = { name: name("summary"), type: "SUMMARY", isPublic: false, filter: filters.SUMMARY };
    for (const [role, label, body] of [["owner", "renamed", { ...same, name: name("renamed") }], ["admin", "public", { ...same, isPublic: true }], ["owner", "other-type", { ...same, type: "DETAILED", filter: filters.DETAILED }], ["owner", "for-member", { ...same, visibleToUsers: [users.member], fixedDate: true }],
        ["owner", "name-only", { name: name("name-only") }], ["owner", "name-missing", { ...same, name: undefined }], ["owner", "filter-missing", { ...same, filter: undefined }], ["owner", "type-missing", { ...same, type: undefined }], ["owner", "name-in-use", { ...same, name: name("public") }], ["owner", "empty", {}]]) await update(role, label, summary, body);
    for (const role of LOWER_ROLES) {
        await update(role, "refused", summary, same);
        if (own[role]) await update(role, "own", own[role], { ...same, name: name("own-" + role) });
    }
    for (const role of ALL_ROLES) await update(role, "never", UNKNOWN, same);
    const remove = (role, label, id) => call(role, "delete." + label, "DELETE", "/shared-reports/" + id);
    for (const role of LOWER_ROLES) {
        await remove(role, "refused", summary);
        if (own[role]) await remove(role, "own", own[role]);
    }
    await remove("admin", "of-owner", summary);
    for (const role of ALL_ROLES) {
        await remove(role, "gone", summary);
        await view(role, "gone", summary);
    }
    await list("owner", "after-delete", { pageSize: 200 });
}

/** Running timers and writes on several entries: what each refuses. It stops when one of the four people already has a timer. */
async function timers({ call, make, claim, quiet, name, users }) {
    await noTimers(quiet, users);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const entry = await make("entry", "member", "entry", { ...span("2024-05-06T08:00:00Z", HOURS), projectId: project.id, description: name("work") });
    const running = "/time-entries/status/in-progress", own = (role) => "/user/" + users[role] + "/time-entries";
    for (const role of ALL_ROLES) {
        await call(role, "in-progress.read", "GET", running, { query: PAGE });
        await call(role, "in-progress.page-size-1001", "GET", running, { query: { "page-size": 1001 } });
        for (const [label, body] of Object.entries({ empty: {}, "no-ids": { timeEntryIds: [] }, "ids-text": { timeEntryIds: "zz" }, "never": { timeEntryIds: [UNKNOWN] }, "no-id": { timeEntryIds: ["zz"] } })) {
            await call(role, "get-many." + label, "POST", "/time-entries/batch", { body });
            await call(role, "mark-invoiced." + label, "PATCH", "/time-entries/invoiced", { body: { ...body, ...(label !== "empty" && { invoiced: true }) } });
        }
        for (const [label, body] of Object.entries({ empty: {}, "nothing": [], "no-id": [{ id: "zz" }], "id-missing": [{ ...span("2024-05-06T08:00:00Z", HOURS), projectId: project.id }] })) await call(role, "replace-many." + label, "PUT", own(role), { body });
        await call(role, "stop.nothing-runs", "PATCH", own(role), { body: { end: "2024-05-06T09:00:00Z" } });
        await call(role, "stop.empty", "PATCH", own(role), { body: {} });
        await call(role, "delete-many.no-ids", "DELETE", own(role));
        await call(role, "delete-many.no-id", "DELETE", own(role), { query: { "time-entry-ids": "zz" } });
        await call(role, "delete-many.never", "DELETE", own(role), { query: { "time-entry-ids": UNKNOWN } });
        await call(role, "duplicate.never", "POST", own(role) + "/" + UNKNOWN + "/duplicate");
    }
    for (const [label, query] of Object.entries({ "page-zero": { page: 0 }, "page-text": { page: "zz" }, "page-size-zero": { "page-size": 0 }, "page-size-text": { "page-size": "zz" } })) await call("owner", "in-progress." + label, "GET", running, { query });
    await call("owner", "delete-many.500-ids", "DELETE", own("owner"), { query: { "time-entry-ids": Array(500).fill(UNKNOWN).join(",") } });

    // A timer of each role: seen in the list of running timers, stopped, and stopped again.
    for (const role of ALL_ROLES) await make("entry", role, "timer.start", { start: iso(Math.floor(Date.now() / 1000) * 1000 - 60_000), projectId: project.id, description: name("timer-" + role) });
    for (const role of ALL_ROLES) await call(role, "in-progress.running", "GET", running, { query: PAGE });
    for (const [label, query] of Object.entries({ "page-1-of-2": { page: 1, "page-size": 2 }, "page-2-of-2": { page: 2, "page-size": 2 } })) await call("owner", "in-progress." + label, "GET", running, { query });
    for (const role of ALL_ROLES) {
        await call(role, "stop.running", "PATCH", own(role), { body: { end: iso(Math.floor(Date.now() / 1000) * 1000) } });
        await call(role, "stop.again", "PATCH", own(role), { body: { end: iso(Math.floor(Date.now() / 1000) * 1000) } });
    }
    await call("owner", "in-progress.none", "GET", running, { query: PAGE });
    await call("owner", "get-many.one", "POST", "/time-entries/batch", { body: { timeEntryIds: [entry.id, UNKNOWN] } });

    // Several entries at once: a person's own ones, then those of another person.
    const work = (text, hour, more) => ({ ...span("2024-05-07T" + hour + ":00:00Z", HOURS), projectId: project.id, description: name(text), billable: true, ...more }), hours = ["08", "10"];
    for (const role of ALL_ROLES) {
        const other = role === "member" ? "owner" : "member";
        for (const [whose, who] of [["own", role], ["of-" + other, other]]) {
            const label = "several." + whose + ".", ids = [];
            for (const hour of hours) ids.push((await make("entry", who, label + "create", work(who + "-" + hour, hour))).id);
            await call(role, label + "get", "POST", "/time-entries/batch", { body: { timeEntryIds: ids } });
            await call(role, label + "replace", "PUT", own(who), { body: ids.map((id, index) => work("by-" + role + "-" + hours[index], hours[index], { id })) });
            const { status, data } = await call(role, label + "duplicate", "POST", own(who) + "/" + ids[0] + "/duplicate");
            if (status < 300) claim("entry", data.id);
            await call(role, label + "delete", "DELETE", own(who), { query: ids.map((id) => ["time-entry-ids", id]) });
            await call(role, label + "list", "GET", own(who), { query: { ...PAGE, start: "2024-05-07T00:00:00Z", end: "2024-05-08T00:00:00Z" } });
        }
    }
}

/** How long the range of a report may be. The filter names a project of this run, so no report shows a record that the workspace had. */
async function reportRanges({ call, make, name, users }) {
    const project = await make("project", "owner", "project", { name: name("ranges"), isPublic: true, billable: true }), category = await make("category", "owner", "category", { name: name("ranges") });
    await make("entry", "owner", "entry", { ...span("2018-06-12T08:00:00Z", HOURS), projectId: project.id, description: name("ranges"), billable: true });
    await make("expense", "owner", "expense", { amount: 10, date: "2018-06-12T00:00:00Z", notes: name("ranges"), userId: users.owner, categoryId: category.id, projectId: project.id, billable: true });
    const base = { timeZone: "UTC", exportType: "JSON", amountShown: "EARNED", projects: oneOf(project.id) }, page = { page: 1, pageSize: 50 };
    const weekly = (label, start, end) => call("owner", "weekly." + label, "POST", "/reports/weekly", { body: { ...base, dateRangeStart: start, dateRangeEnd: end, weeklyFilter: { group: "PROJECT", subgroup: "TIME" } }, all: true });
    for (const [label, end] of Object.entries({ "day-7-last-second": "2018-06-17T23:59:59Z", "day-7-last-minute": "2018-06-17T23:59:00Z", "six-days": "2018-06-17T00:00:00Z", "day-8-noon": "2018-06-18T12:00:00Z", "day-8-first-second": "2018-06-18T00:00:01Z", "14-days": "2018-06-24T23:59:59.999Z", "60-days": "2018-08-09T23:59:59.999Z" })) await weekly(label, "2018-06-11T00:00:00.000Z", end);

    // A report of attendance has no filter by project. It names a person of this run and shows one day.
    const kinds = { detailed: ["/reports/detailed", { detailedFilter: page }], summary: ["/reports/summary", { summaryFilter: { groups: ["PROJECT"] } }], expenses: ["/reports/expenses/detailed", page],
        attendance: ["/reports/attendance", { attendanceFilter: { page: 1, pageSize: 1 }, projects: undefined, users: oneOf(users.member) }, { existing: true }] };
    // The report of attendance takes whole days only, so its range ends with the last millisecond of a day.
    const from = Date.parse("2017-01-01T00:00:00Z"), days = 24 * HOURS * 1000, endOf = (kind, end) => kind === "attendance" ? new Date(Date.parse(end) - 1).toISOString() : end;
    for (const [kind, [tail, filter, more]] of Object.entries(kinds)) {
        const ask = (label, dateRangeStart, dateRangeEnd) => call("owner", kind + "." + label, "POST", tail, { body: { ...base, dateRangeStart, dateRangeEnd, ...filter }, all: true, more });
        let good = 3 * 365, bad;
        for (const [years, start, end] of [[5, "2017", "2022"], [10, "2017", "2027"], [30, "2000", "2030"], [130, "1970", "2100"]]) {
            const { status } = await ask(years + "-years", start + "-01-01T00:00:00.000Z", endOf(kind, end + "-01-01T00:00:00.000Z"));
            if (status === 200) good = years * 365; else bad ??= years * 365;
        }
        for (let tries = 0; bad && tries < 6; tries++) {
            const length = Math.round((good + bad) / 2), { status } = await ask(length + "-days", iso(from), endOf(kind, iso(from + length * days)));
            if (status === 200) good = length; else bad = length;
        }
    }
}

/** Names and filters that differ from a name only in their letter case, and IDs of other forms than those of a record. */
async function smallRefusals({ call, make, claim, name, users }) {
    const again = async (kind, label, tail, body) => {
        const { data } = await call("owner", label, "POST", tail, { body });
        if (data?.id) claim(kind, data.id, body.name);
    };
    const first = await make("category", "owner", "category.first", { name: name("case") }), second = await make("category", "owner", "category.second", { name: name("second") });
    for (const [label, id, text] of [["own-other-case", first.id, "CASE"], ["own-name-again", first.id, "CASE"], ["taken-other-case", second.id, "case"]]) await call("owner", "category.rename." + label, "PUT", "/expenses/categories/" + id, { body: { name: name(text) } });
    for (const [label, text] of [["all", name("")], ["filter-other-case", name("Case")]]) await call("owner", "categories." + label, "GET", "/expenses/categories", { query: { name: text } });

    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true });
    await again("project", "project.create.other-case", "/projects", { name: name("PROJECT"), isPublic: true });
    await call("owner", "project.rename.own-other-case", "PUT", "/projects/" + project.id, { body: { name: name("Project") } });
    await call("owner", "projects", "GET", "/projects", { query: { name: name("") } });
    const field = { name: name("Field"), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" };
    await make("field", "owner", "field", field);
    await again("field", "field.create.other-case", "/custom-fields", { ...field, name: name("FIELD") });
    for (const [where, tail] of [["workspace", "/custom-fields"], ["project", "/projects/" + project.id + "/custom-fields"]]) for (const [label, text] of [["same-case", "Field"], ["other-case", "fIELD"], ["part-other-case", "FIE"]]) await call("owner", "fields." + where + "." + label, "GET", tail, { query: { name: name(text) } });
    const holiday = { datePeriod: { startDate: "2027-09-08", endDate: "2027-09-08" }, occursAnnually: false, users: { ...oneOf(users.member), statuses: undefined }, userGroups: oneOf() };
    const day = await make("holiday", "owner", "holiday", { name: name("holiday"), ...holiday });
    for (const [label, text] of [["same-name", "holiday"], ["other-case", "HOLIDAY"]]) await again("holiday", "holiday.create." + label, "/holidays", { name: name(text), ...holiday });
    const other = await make("holiday", "owner", "holiday.other", { name: name("other"), ...holiday });
    await call("owner", "holiday.rename.taken-name", "PUT", "/holidays/" + other.id, { body: { name: name("holiday"), ...holiday } });
    await call("owner", "holiday.rename.own-name", "PUT", "/holidays/" + day.id, { body: { name: name("holiday"), ...holiday } });

    const forms = { "letters-y": "y".repeat(24), words: "not-an-id", "capital-letter": "01234567890123456789012A", "23-digits": "0".repeat(23), "25-digits": "0".repeat(25), "letter-at-the-end": "0".repeat(23) + "g", "a-number": "7" };
    const entry = { ...span("2016-08-02T08:00:00Z", HOURS), projectId: project.id, description: name("refused") };
    for (const [form, id] of Object.entries(forms)) {
        const { data } = await call("owner", "entry-for." + form, "POST", "/user/" + id + "/time-entries", { body: entry });
        if (data?.id) claim("entry", data.id, entry.description);
        for (const [kind, tail] of Object.entries({ client: "/clients/", project: "/projects/", tag: "/tags/", entry: "/time-entries/", expense: "/expenses/", invoice: "/invoices/", entries: "/user/" })) await call("owner", kind + "." + form, "GET", tail + id + (kind === "entries" ? "/time-entries" : ""));
    }
}

/** What people show of a user field with a default value, before and after the default changes. No value of a person is set. */
async function userFieldDefaults({ call, make, claim, name, users }) {
    const four = Object.values(users), shared = { entityType: "USER", status: "VISIBLE" };
    // A workspace shows at most ten fields, and this one has seven of its own. The fourth one here is refused.
    const kinds = { text: { type: "TXT", workspaceDefaultValue: name("default") }, number: { type: "NUMBER", workspaceDefaultValue: 5 }, none: { type: "TXT" } }, made = {};
    for (const [kind, more] of Object.entries(kinds)) made[kind] = await make("field", "owner", "field." + kind, { name: name(kind), ...shared, ...more });
    const { data } = await call("owner", "field.past-the-limit", "POST", "/custom-fields", { body: { name: name("eleventh"), type: "TXT", ...shared } });
    if (data?.id) claim("field", data.id, data.name);
    const read = async (label) => {
        await call("owner", label + ".profile-of-member", "GET", "/member-profile/" + users.member, { all: true });
        await call("owner", label + ".people", "GET", "/users", { query: PAGE, all: true, keep: (list) => list.filter(({ id }) => four.includes(id)).map(({ id, customFields }) => ({ id, customFields })) });
        await call("member", label + ".own", "GET", "/user", { outside: true, all: true, keep: ({ id, customFields }) => ({ id, customFields }) });
    };
    await read("with-defaults");
    const change = (label, kind, more) => call("owner", "field." + label, "PUT", "/custom-fields/" + made[kind].id, { body: { name: name(kind), ...shared, ...kinds[kind], ...more } });
    await change("text.other-default", "text", { workspaceDefaultValue: name("other") });
    await change("number.no-default", "number", { workspaceDefaultValue: null });
    await change("none.with-default", "none", { workspaceDefaultValue: name("late") });
    await read("after-the-change");
    await change("text.invisible", "text", { status: "INVISIBLE" });
    await change("none.inactive", "none", { status: "INACTIVE" });
    await read("after-the-status");
}

/** The report of attendance as a team manager, in a week where the manager and the member each have one entry. */
async function managerAttendance({ call, make, quiet, name, users }) {
    const two = [users.team_manager, users.member], week = { dateRangeStart: "2018-07-09T00:00:00.000Z", dateRangeEnd: "2018-07-15T23:59:59.999Z" };
    await emptyRange(quiet, "2018-07-09", 7, two);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), group = await make("group", "owner", "group", { name: name("group") });
    for (const [role, day, hours] of [["team_manager", "2018-07-10", 2], ["member", "2018-07-11", 3]]) {
        await make("entry", role, "entry", { ...span(day + "T08:00:00Z", hours * HOURS), projectId: project.id, description: name("work-" + role), billable: true });
        await call("owner", "group.add", "POST", "/user-groups/" + group.id + "/users", { body: { userId: users[role] } });
    }
    const page = { page: 1, pageSize: 200 };
    for (const [label, more, groups] of [["everybody", {}], ["by-user", {}, ["USER"]], ["by-date-and-user", {}, ["DATE", "USER"]], ["of-the-manager", { users: oneOf(users.team_manager) }], ["of-the-member", { users: oneOf(users.member) }], ["of-both", { users: oneOf(...two) }],
        ["of-the-group", { userGroups: oneOf(group.id) }], ["of-the-project", { projects: oneOf(project.id) }]]) {
        await call("team_manager", "attendance." + label, "POST", "/reports/attendance", { body: { ...week, attendanceFilter: { ...page, ...(groups && { groups }) }, ...more }, all: true });
    }
}

/** Smaller questions about projects, fields and entries: what an estimate leaves behind, a field on a project, a private project that a group shares, and the first page of a person's entries. */
async function projectDetails({ call, make, claim, name, users }) {
    const project = await make("project", "owner", "project", { name: name("estimates"), isPublic: true, billable: true }), at = "/projects/" + project.id;
    const time = { active: true, estimate: "PT10H", type: "MANUAL", includeNonBillable: true }, money = { active: true, estimate: 150_000, type: "MANUAL", includeExpenses: true }, off = { active: false };
    for (const [label, body] of Object.entries({
        monthly: { timeEstimate: { ...time, resetOption: "MONTHLY" }, budgetEstimate: off }, "no-reset": { timeEstimate: { ...time, resetOption: null }, budgetEstimate: off }, weekly: { timeEstimate: { ...time, resetOption: "WEEKLY" }, budgetEstimate: off }, "reset-unknown": { timeEstimate: { ...time, resetOption: "ZZ" }, budgetEstimate: off },
        "other-time-inactive-beside-money": { timeEstimate: { ...time, active: false, estimate: "PT20H" }, budgetEstimate: money }, "money-monthly": { timeEstimate: off, budgetEstimate: { ...money, resetOption: "MONTHLY" } }, "other-money-inactive-beside-time": { timeEstimate: { ...time, estimate: "PT30H" }, budgetEstimate: { ...money, active: false, estimate: 99_000 } },
        "both-active": { timeEstimate: time, budgetEstimate: money }, "both-inactive": { timeEstimate: { ...time, active: false, estimate: "PT5H" }, budgetEstimate: { ...money, active: false, estimate: 5_000 } },
    })) {
        await call("owner", "estimate." + label, "PATCH", at + "/estimate", { body });
        await call("owner", "estimate." + label + ".read", "GET", at);
    }

    for (const status of ["VISIBLE", "INVISIBLE", "INACTIVE"]) {
        const field = await make("field", "owner", "field." + status, { name: name(status.toLowerCase()), type: "TXT", entityType: "TIMEENTRY", status }), set = (label, body) => call("owner", "field." + status + "." + label, "PATCH", at + "/custom-fields/" + field.id, { body });
        await call("owner", "field." + status + ".before", "GET", at + "/custom-fields", { query: { name: name("") } });
        for (const [label, body] of [["empty", {}], ["default-only", { defaultValue: name("own") }], ["status-only", { status: "VISIBLE" }]]) {
            await set(label, body);
            await call("owner", "field." + status + "." + label + ".read", "GET", at + "/custom-fields", { query: { name: name("") } });
        }
    }

    // A private project that the member reaches only through a group.
    const secret = await make("project", "owner", "private", { name: name("private"), isPublic: false, billable: true }), group = await make("group", "owner", "group", { name: name("group") }), there = "/projects/" + secret.id;
    const task = await make("task", "owner", "private.task", { name: name("task") }, { tail: there + "/tasks" });
    const reads = async (label) => {
        for (const [part, tail] of [["project", there], ["tasks", there + "/tasks"], ["task", there + "/tasks/" + task.id]]) await call("member", label + "." + part, "GET", tail);
        await call("member", label + ".list", "GET", "/projects", { query: { ...PAGE, name: name("") } });
        const { data } = await call("member", label + ".entry", "POST", "/time-entries", { body: { ...span("2016-08-09T08:00:00Z", HOURS), projectId: secret.id, taskId: task.id, description: name("work") } });
        if (data?.id) claim("entry", data.id, data.description);
    };
    await reads("private.nobody");
    await call("owner", "group.add", "POST", "/user-groups/" + group.id + "/users", { body: { userId: users.member } });
    await call("owner", "private.share", "POST", there + "/memberships", { body: { userIds: [], userGroups: oneOf(group.id) } });
    await call("owner", "private.shared.read", "GET", there);
    await reads("private.by-group");
    await call("owner", "group.remove", "DELETE", "/user-groups/" + group.id + "/users/" + users.member);
    await reads("private.after-the-group");

    // Five entries in an empty period, two on a page.
    for (const day of ["15", "16", "17", "18", "19"]) await make("entry", "member", "entry." + day, { ...span("2016-08-" + day + "T08:00:00Z", HOURS), projectId: project.id, description: name("day-" + day) });
    const period = { start: "2016-08-15T00:00:00Z", end: "2016-08-20T00:00:00Z", "page-size": "2" };
    for (const page of [undefined, "0", "1", "2", "3", "4", "-1"]) await call("owner", "entries.page-" + (page ?? "missing"), "GET", "/user/" + users.member + "/time-entries", { query: { ...period, ...(page && { page }) } });
    for (const role of ALL_ROLES) for (const [label, id] of [["all-f", "f".repeat(24)], ["never", UNKNOWN]]) await call(role, "entries-of-nobody." + label, "GET", "/user/" + id + "/time-entries");
}

/** Lists with two records, one on a page: which records the pages 0, 1, 2 and 3 hold. */
async function listPages({ call, make, until, name, users }) {
    const pages = async (label, method, tail, query, body) => {
        for (const page of ["missing", 0, 1, 2, 3]) await call("owner", label + ".page-" + page, method, tail, body ? { body: { ...body, ...(page !== "missing" && { page }) } } : { query: { ...query, ...(page !== "missing" && { page: String(page) }) } });
    };
    const client = await make("client", "owner", "client", { name: name("client") }), projects = [];
    for (const label of ["first", "second"]) projects.push(await make("project", "owner", "project." + label, { name: name(label), clientId: client.id, isPublic: true, billable: true }));
    for (const label of ["one", "two"]) await make("field", "owner", "field." + label, { name: name(label), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" });
    await pages("project-fields", "GET", "/projects/" + projects[0].id + "/custom-fields", { "page-size": "1", name: name("") });

    const invoice = await make("invoice", "owner", "invoice", { clientId: client.id, currency: "USD", number: name("invoice"), issuedDate: "2016-06-30T00:00:00Z", dueDate: "2016-07-30T00:00:00Z" });
    await call("owner", "invoice.line", "POST", "/invoices/" + invoice.id + "/items", { body: { applyTaxes: "NONE", description: name("line"), itemType: "Service", quantity: 100, unitPrice: 5_000 } });
    for (const [label, amount] of [["one", 500], ["two", 700]]) await call("owner", "payment." + label, "POST", "/invoices/" + invoice.id + "/payments", { body: { amount, paymentDate: "2016-07-01T00:00:00Z", note: name(label) } });
    await pages("payments", "GET", "/invoices/" + invoice.id + "/payments", { "page-size": "1" });

    const plan = { start: "2099-07-06T00:00:00Z", end: "2099-07-10T23:59:59Z", hoursPerDay: 3, includeNonWorkingDays: false, published: false }, window = { start: "2099-07-01T00:00:00Z", end: "2099-07-31T23:59:59Z" }, base = "/scheduling/assignments";
    for (const [i, user] of ["member", "owner"].entries()) await make("assignment", "owner", "plan." + user, { ...plan, userId: users[user], projectId: projects[i].id });
    await pages("assignments", "GET", base + "/all", { ...window, "page-size": "1", name: name("") });
    await pages("project-totals", "GET", base + "/projects/totals", { ...window, "page-size": "1", search: name("") });
    await pages("project-totals.post", "POST", base + "/projects/totals", undefined, { ...window, pageSize: 1, search: name("") });
    // The page of people seems to be cut before those without a plan are left out: here two of four people have one.
    for (const [label, ids] of [["two", [users.member, users.owner]], ["four", Object.values(users)]]) for (const pageSize of [undefined, 1, 2, 3, 4, 50]) {
        for (const page of pageSize && pageSize < 4 ? [1, 2, 3, 4] : [1]) await call("owner", "people-totals.of-" + label + ".size-" + (pageSize ?? "missing") + ".page-" + page, "POST", base + "/user-filter/totals", { body: { ...window, page, pageSize, userFilter: oneOf(...ids) }, all: true });
    }
    for (const page of [undefined, 0]) await call("owner", "people-totals.of-two.page-" + (page ?? "missing"), "POST", base + "/user-filter/totals", { body: { ...window, page, pageSize: 50, userFilter: oneOf(users.member, users.owner) }, all: true });

    // A record is in the list of updated or deleted ones only when the period does not hold its creation.
    const tags = [];
    for (const label of ["one", "two"]) tags.push(await make("tag", "owner", "tag." + label, { name: name(label) }));
    for (const [list, method, body] of [["updated", "PUT", (label) => ({ name: name(label + "-b") })], ["deleted", "DELETE", () => undefined]]) {
        await pause(2_500);
        const start = nowPlus(0);
        await pause(1_500);
        for (const [i, { id }] of tags.entries()) await call("owner", list + ".tag", method, "/tags/" + id, { body: body(["one", "two"][i]) });
        const period = { type: "TAGS", start, end: nowPlus(120_000) };
        await until("owner", list + ".all", "GET", "/entities/" + list, { query: { ...period, limit: "200" } }, (rows) => tags.every(({ id }) => JSON.stringify(rows).includes(id)), { sinceMs: Date.now(), forMs: 90_000, everyMs: 1_000 });
        await pages(list, "GET", "/entities/" + list, { ...period, limit: "1" });
    }
}

/** Who sees the budget and the rates of a project and of a task while the settings are as they were. The states of settings-session.mjs ask the same with other settings. */
async function projectAmounts(run) {
    const { call, name } = run, { task, ...projects } = await projectsWithAmounts(run), hydrated = { query: { hydrated: "true" } };
    for (const role of ["member", "team_manager", "admin", "owner"]) {
        for (const [label, { id }] of Object.entries(projects)) {
            await call(role, label, "GET", "/projects/" + id);
            await call(role, label + ".hydrated", "GET", "/projects/" + id, hydrated);
        }
        await call(role, "list", "GET", "/projects", { query: { ...PAGE, name: name("") } });
        await call(role, "list.archived", "GET", "/projects", { query: { ...PAGE, name: name(""), archived: "true" } });
        await call(role, "task", "GET", "/projects/" + projects.budget.id + "/tasks/" + task.id);
        await call(role, "tasks", "GET", "/projects/" + projects.budget.id + "/tasks", { query: PAGE });
    }
}

/** Lists of entries that belong to two people, an empty list for another person, and IDs that are none, as a member and as a team manager. */
async function mixedEntries({ call, make, name, users }) {
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    let hour = 0;
    const work = (role, label) => { const body = { ...span("2016-10-10T" + String(hour++ % 24).padStart(2, "0") + ":00:00Z", HOURS), projectId: project.id, description: name(label), billable: true }; return make("entry", role, "entry." + label, body).then(({ id }) => ({ id, ...body })); };
    for (const role of LOWER_ROLES) {
        const at = "/user/" + users[role] + "/time-entries";
        for (const order of ["own-first", "other-first"]) for (const method of ["PUT", "DELETE"]) {
            const own = await work(role, "own"), other = await work("owner", "of-owner"), both = order === "own-first" ? [own, other] : [other, own], label = [method.toLowerCase(), order].join(".");
            await call(role, label, method, at, method === "PUT" ? { body: both.map((entry) => ({ ...entry, description: name("changed-by-" + role) })) } : { query: both.map(({ id }) => ["time-entry-ids", id]) });
            for (const [whose, { id }] of [["own", own], ["of-owner", other]]) await call("owner", label + ".read-" + whose, "GET", "/time-entries/" + id);
        }
        await call(role, "put.empty.own", "PUT", at, { body: [] });
        for (const who of ALL_ROLES) if (who !== role) await call(role, "put.empty.of-" + who, "PUT", "/user/" + users[who] + "/time-entries", { body: [] });
        for (const tail of ["/user/not-an-id/time-entries", "/projects/not-an-id", "/projects/not-an-id/tasks"]) await call(role, "no-id." + tail.split("/").at(-1), "GET", tail, { query: tail.endsWith("s") ? PAGE : undefined });
    }
}

/** Which names with < or > Clockify refuses, in a creation and in an update of each kind of record. */
async function renamedTags({ call, claim, make, name, users }) {
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true }), task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" });
    const field = { type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" }, holiday = { datePeriod: { startDate: "2099-06-10", endDate: "2099-06-10" }, occursAnnually: false, everyoneIncludingNew: false, users: oneOf(users.member) };
    const policy = { timeUnit: "DAYS", allowHalfDay: false, allowNegativeBalance: true, approve: { requiresApproval: true, specificMembers: false, teamManagers: false, userIds: [] }, everyoneIncludingNew: false, users: oneOf(users.member) };
    const records = [["tag", "/tags", {}], ["client", "/clients", {}], ["project", "/projects", {}, project], ["task", "/projects/" + project.id + "/tasks", {}, task], ["group", "/user-groups", {}], ["category", "/expenses/categories", {}],
        ["field", "/custom-fields", field], ["holiday", "/holidays", holiday], ["policy", "/time-off/policies", policy]];
    const some = { both: "a<b>", less: "a<b", greater: "a>b" };
    const all = { ...some, reversed: "a>b<c", "empty-pair": "a<>b", "pair-with-blanks": "a < b > c", "pair-of-numbers": "1<2>0", "pair-over-two-lines": "a<b\nc>d", closing: "a</b", "opening-twice": "a<<b", comment: "<!--a" };
    for (const [kind, tail, more, made] of records) {
        const { id } = made ?? await make(kind, "owner", kind, { ...more, name: name(kind) }), texts = Object.entries(kind === "tag" ? all : some);
        for (const [label, text] of texts) {
            const { data } = await call("owner", kind + ".create." + label, "POST", tail, { body: { ...more, name: name(kind) + "-new" + text } });
            if (data?.id) claim(kind, data.id, data.name);
        }
        for (const [label, text] of texts) await call("owner", kind + ".rename." + label, "PUT", tail + "/" + id, { body: { ...more, name: name(kind) + text } });
        if (kind === "tag") for (const role of ["admin", ...LOWER_ROLES]) for (const label of ["both", "less"]) await call(role, "tag.rename." + label, "PUT", tail + "/" + id, { body: { name: name(kind) + all[label] } });
        if (kind === "tag" || kind === "client" || kind === "project") await call("owner", kind + ".list", "GET", tail, { query: { ...PAGE, name: name(kind) } });
        else if (kind !== "policy" && kind !== "category") await call("owner", kind + ".list", "GET", tail, { query: PAGE });
    }
}

/** The three time reports with whole entries as each role: with amounts, without them, over the own entries and over everybody's. */
async function ownReports({ call, make, quiet, name, users }) {
    const start = "2016-05-02";
    await emptyRange(quiet, start, 7, Object.values(users));
    const client = await make("client", "owner", "client", { name: name("client") }), project = await make("project", "owner", "project", { name: name("project"), clientId: client.id, isPublic: true, billable: true, hourlyRate: { amount: 5000 } });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" }), tag = await make("tag", "owner", "tag", { name: name("tag") });
    const field = await make("field", "owner", "field", { name: name("field"), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" });
    for (const [i, role] of ALL_ROLES.entries()) {
        const body = { projectId: project.id, taskId: task.id, tagIds: [tag.id], billable: true, customFields: [{ customFieldId: field.id, sourceType: "WORKSPACE", value: name("value") }] };
        for (const day of ["02", "03"]) await make("entry", role, "entry." + role + ".day-" + day, { ...span("2016-05-" + day + "T0" + (6 + i) + ":00:00Z", HOURS), description: name(role + "-" + day), ...body });
    }
    const kinds = { detailed: { detailedFilter: { page: 1, pageSize: 50 } }, summary: { summaryFilter: { groups: ["USER", "PROJECT"] } }, weekly: { weeklyFilter: { group: "USER", subgroup: "TIME" } } };
    for (const role of ALL_ROLES) for (const [kind, filter] of Object.entries(kinds)) {
        for (const [whose, people] of [["own", [users[role]]], ["of-all", Object.values(users)]]) {
            for (const amountShown of whose === "own" ? ["HIDE_AMOUNT", "EARNED"] : ["HIDE_AMOUNT"]) {
                await call(role, [kind, whose, amountShown].join("."), "POST", "/reports/" + kind, { body: { ...reportOf(start, 7, oneOf(...people)), ...filter, amountShown }, all: true });
            }
        }
    }
}

export const topics = {
    "project-writes": { description: "Projects: estimate, members, rates of a member, template mark, a copy of a template, lists by a person or a group, and tasks, with what each role is refused.", run: projectWrites },
    fields: { description: "Custom fields made and changed by an admin, on the workspace and on a project, with what each role is refused.", run: fields },
    "group-members": { description: "The members of a user group: added and removed by each role, with the group after each change.", run: groupMembers },
    "member-profiles": { description: "The profile of each of four people, read by each role.", run: memberProfiles },
    templates: { description: "Templates of the weekly timesheet: made, listed, read, renamed and deleted by each role.", run: templates },
    webhooks: { description: "Webhooks: each operation as every role, and the log of deliveries to an address that does not exist.", run: webhooks },
    capacity: { description: "The hours that are planned for people and for projects, read by each role, with the refused windows and plans.", run: capacity },
    "group-shared-report": { description: "A private shared report for a user group: read and listed by each role, by the member after he left the group, and by the owner and the administrator after the group was deleted.", run: groupSharedReport },
    "inactive-field-link": { description: "The link of a detailed shared report while a field of time entries is visible, inactive, invisible and visible again, and the detailed report beside it.", run: linksWithInactiveFields },
    "shared-reports": { description: "Shared reports: made, listed, read, changed and deleted by each role.", run: sharedReports },
    timers: { description: "Running timers of each role, and the requests about several time entries: a person's own ones, those of another person, and what is refused.", run: timers },
    "user-field-defaults": { description: "User fields with a default value: what a profile, the list of people and a person's own record show, before and after the default changes. No value of a person is set.", run: userFieldDefaults },
    "project-details": { description: "Smaller questions about projects, fields and entries: what an estimate leaves behind, the setting of a field on a project, a private project that a group shares, the pages of a person's entries, and the entries of nobody.", run: projectDetails },
    "list-pages": { description: "Lists with two records, one on a page: which records the pages 0, 1, 2 and 3 hold.", run: listPages },
    "renamed-tags": { description: "Names with < or > in a creation and an update of tags, clients, projects, tasks, groups, categories, custom fields, holidays and time-off policies.", run: renamedTags },
    "own-reports": { description: "The detailed, summary and weekly report as each role, over the own entries with and without amounts, and over the entries of all four people.", run: ownReports },
    "mixed-entries": { description: "Bulk writes to entries of two people, an empty bulk edit of another person, and IDs that are none, as a member and as a team manager.", run: mixedEntries },
    "project-amounts": { description: "Who sees the budget and the rates of a project, of its members and of a task, for five projects: with a budget, with a cost rate, with rates of a member, private, and archived.", run: projectAmounts },
    "manager-attendance": { description: "The report of attendance as a team manager, in a week where the manager and a member each have one entry. The manager does not manage this member, but two other people of the workspace.", run: managerAttendance },
    "report-ranges": { description: "How long the range of a report may be: a weekly report around seven days, and the other reports over 5 to 130 years.", run: reportRanges },
    "attendance-groups": { description: "The report of attendance with the group WEEK, alone and with another group, while overtime is counted by the day.", run: async (run) => { await overtime.prepare(run); await weekGroups(run); } },
    "small-refusals": { description: "Names and filters that differ from a name only in their letter case, and IDs of other forms than those of a record.", run: smallRefusals },
};
