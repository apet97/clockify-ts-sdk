import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { MOCK_ROLE_FIXTURES } from "../mock-clockify-server.mjs";

// Rows of the developer walk are named here by their index in the recording:
// spec/evidence/cassettes/elevation/developer-walk-001-20261221210901542.json.
const settings = { onlyAdminsSeeBillableRates: true, onlyAdminsCreateProject: true, onlyAdminsCreateTask: false, onlyAdminsCreateTag: false,
    onlyAdminsSeeProjectStatus: false, isProjectPublicByDefault: true, defaultBillableProjects: true, taskBillableEnabled: false,
    isCostRateActive: true, timeTrackingMode: "DEFAULT" };
const id = number => String(number).padStart(24, "0");
const twin = ({ seed = {}, ...options } = {}) => createClockifyEmulator({ rateLimit: false, decisions: "model", plan: "ENTERPRISE", ...options,
    settings: { ...settings, ...options.settings }, seed: { projects: [], tasks: [], clients: [], tags: [], entries: [], ...seed } });
const project = (number, name, extra = {}) => ({ id: id(number), name, public: true, archived: false, billable: true, template: false, clientId: "",
    hourlyRate: { amount: 0, currency: "USD" }, costRate: null, memberships: [], ...extra });
const task = (number, projectId, name, extra = {}) => ({ id: id(number), projectId: id(projectId), name, status: "ACTIVE", billable: true,
    hourlyRate: null, costRate: null, userGroupIds: [], ...extra });
const entry = (number, projectId, taskId, minutes) => ({ id: id(number), projectId: id(projectId), taskId: taskId && id(taskId), tagIds: [],
    timeInterval: { start: "2026-12-08T10:00:00Z", end: new Date(Date.UTC(2026, 11, 8, 10, minutes)).toISOString().replace(".000", "") } });
async function send(local, method, path, body, caller = local) {
    const response = await caller.fetch("/workspaces/" + local.workspaceId + path, { method, ...(body !== undefined && {
        body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : null };
}
const pick = (row, keys) => Object.fromEntries(keys.map(key => [key, row[key]]));

test("a project update stores its rates, sets an omitted billable and isPublic to false and keeps every other field it omits", async () => {
    const usd = amount => ({ amount, currency: "USD" });
    // Each step is one update of one project, in the order of the walk, with the reply it recorded.
    const steps = [
        ["389", { hourlyRate: { amount: 375 }, isPublic: false }, { name: "one", hourlyRate: usd(375), costRate: usd(2139), billable: false, public: false }],
        ["489", { billable: true, costRate: { amount: 3898 }, hourlyRate: { amount: 732 }, name: "two" },
            { name: "two", hourlyRate: usd(732), costRate: usd(3898), billable: true, public: false }],
        ["1135", { billable: true, clientId: id(80), costRate: { amount: 3684 }, isPublic: true, name: "three" },
            { name: "three", hourlyRate: usd(732), costRate: usd(3684), billable: true, public: true, clientId: id(80) }],
        ["1181", { billable: false, costRate: { amount: 4294 }, hourlyRate: { amount: 933 }, isPublic: false },
            { name: "three", hourlyRate: usd(933), costRate: usd(4294), billable: false, public: false, clientId: id(80) }],
        ["1747", { hourlyRate: { amount: 1021 } }, { hourlyRate: usd(1021), costRate: usd(4294), billable: false, public: false }],
        ["1749", { isPublic: true, archived: true }, { archived: true, public: true, billable: false, hourlyRate: usd(1021) }],
    ];
    for (const decisions of ["model", "recorded"]) {
        const local = twin({ decisions, seed: { clients: [{ id: id(80), name: "client", archived: false }],
            projects: [project(20, "one", { hourlyRate: usd(1890), costRate: usd(2139) })] } });
        for (const [row, body, expected] of steps) {
            const { status, data } = await send(local, "PUT", "/projects/" + id(20), body);
            assert.equal(status, 200, row + " " + decisions + " " + JSON.stringify(data));
            assert.deepEqual(pick(data, Object.keys(expected)), expected, row);
        }
    }
});

test("a project update that names an archived client is refused, and its hourly rate is stored", async () => {
    // Rows 743 and 745: the client was archived, the read after the refusal shows 4512 and the other fields as they were.
    const local = twin({ seed: { clients: [{ id: id(48), name: "client", archived: true }], projects: [project(99, "one")] } });
    const refusal = await send(local, "PUT", "/projects/" + id(99), { archived: false, billable: false, clientId: id(48), hourlyRate: { amount: 4512 } });
    assert.deepEqual([refusal.status, refusal.data.code], [400, 501]);
    const { data } = await send(local, "GET", "/projects/" + id(99));
    assert.deepEqual([data.hourlyRate.amount, data.billable, data.clientId], [4512, true, ""]);
});

test("a new project takes the rates and client it names and the workspace defaults for the rest", async () => {
    const usd = amount => ({ amount, currency: "USD" });
    const cases = [
        // spec/evidence/recordings/reads-nulls.json, project.create.set.
        ["set", { name: "ee", clientId: id(80), color: "#03A9F4", note: "text", billable: true, isPublic: false, hourlyRate: { amount: 5000 }, costRate: { amount: 2000 } },
            { color: "#03A9F4", note: "text", public: false, hourlyRate: usd(5000), costRate: usd(2000), clientId: id(80) }],
        ["8", { billable: false, costRate: { amount: 2072 }, name: "aa" }, { public: true, billable: false, hourlyRate: usd(0), costRate: usd(2072) }],
        ["311", { clientId: id(80), costRate: { amount: 3321 }, name: "bb" }, { public: true, billable: true, clientId: id(80), hourlyRate: usd(0), costRate: usd(3321) }],
        ["559", { clientId: id(80), hourlyRate: { amount: 3594 }, isPublic: false, name: "cc" }, { public: false, billable: true, hourlyRate: usd(3594), costRate: null }],
        ["2059", { hourlyRate: { amount: 823 }, name: "dd" }, { public: true, billable: true, hourlyRate: usd(823), costRate: null }],
    ];
    const local = twin({ seed: { clients: [{ id: id(80), name: "client", archived: false }] } });
    for (const [row, body, expected] of cases) {
        const { status, data } = await send(local, "POST", "/projects", body);
        assert.equal(status, 201, row + " " + JSON.stringify(data));
        assert.deepEqual(pick(data, Object.keys(expected)), expected, row);
    }
});

test("a task's billable follows its project unless tasks have their own", async () => {
    const seed = { projects: [project(24, "billed"), project(20, "unbilled", { billable: false })],
        tasks: [task(28, 20, "kept"), task(30, 24, "other", { status: "DONE" })] };
    const plain = twin({ seed });
    const cases = [
        // Rows 58, 454 and 906 create, 1385 and 1042 update: billable in the body changes nothing.
        ["POST", "/projects/" + id(24) + "/tasks", { billable: false, name: "a" }, { billable: true, status: "ACTIVE" }],
        ["POST", "/projects/" + id(20) + "/tasks", { billable: true, name: "b", status: "DONE" }, { billable: false, status: "DONE" }],
        ["POST", "/projects/" + id(24) + "/tasks", { name: "c", status: "ALL" }, { billable: true, status: "ACTIVE" }],
        ["PUT", "/projects/" + id(20) + "/tasks/" + id(28), { name: "d" }, { billable: true, status: "ACTIVE" }],
        ["PUT", "/projects/" + id(24) + "/tasks/" + id(30), { billable: false, name: "e" }, { billable: true, status: "DONE" }],
        // Row 2603.
        ["PUT", "/projects/" + id(24) + "/tasks/" + id(30), { name: "e", status: "ALL" }, { billable: true, status: "ALL" }],
    ];
    for (const [method, path, body, expected] of cases) {
        const { status, data } = await send(plain, method, path, body);
        assert.equal(status, method === "POST" ? 201 : 200, JSON.stringify(data));
        assert.deepEqual(pick(data, Object.keys(expected)), expected, path + JSON.stringify(body));
    }
    // With taskBillableEnabled, capabilities-validation-sweep-holdout-a-entities-20261214101933105.json rows 131 and 132 (owner: true, then
    // false) and row 238 (team manager: still true). No recording sends billable there.
    const own = twin({ seed, settings: { taskBillableEnabled: true } });
    const body = { name: "kept", status: "ACTIVE" }, path = "/projects/" + id(20) + "/tasks/" + id(28);
    assert.equal((await send(own, "PUT", path, body, own.asRole("team_manager"))).data.billable, true);
    assert.equal((await send(own, "PUT", path, body)).data.billable, false);
    assert.equal((await send(own, "PUT", path, { ...body, billable: true })).status, 501);
});

test("a task keeps its estimate and loses its assignees when an update leaves them out", async () => {
    // Creates: reads-nulls.json rows 12 and 13. Updates: omit-defaults.json rows 33 to 73.
    const local = twin({ seed: { projects: [project(24, "open")] } }), path = "/projects/" + id(24) + "/tasks", assigneeIds = [local.userId];
    const bare = (await send(local, "POST", path, { name: "bare" })).data;
    assert.deepEqual(pick(bare, ["assigneeIds", "assigneeId", "estimate", "budgetEstimate"]), { assigneeIds: [], assigneeId: null, estimate: "PT0S", budgetEstimate: 0 });
    const full = { name: "task", assigneeIds, estimate: "PT2H", status: "ACTIVE" };
    const task = (await send(local, "POST", path, full)).data;
    assert.deepEqual([task.assigneeIds, task.estimate], [assigneeIds, "PT2H"]);
    for (const [body, expected] of [[{ name: "task" }, []], [full, assigneeIds], [{ name: "task", estimate: "PT2H" }, []], [{ name: "task", assigneeIds }, assigneeIds]]) {
        const { status, data } = await send(local, "PUT", path + "/" + task.id, body);
        assert.deepEqual([status, data.assigneeIds, data.estimate], [200, expected, "PT2H"], JSON.stringify(body));
    }
});

test("a task keeps to the members of a private project", async () => {
    // probe-project-writes.json rows 3 to 20.
    const other = MOCK_ROLE_FIXTURES.otherUserId, group = id(8), name = "task", outsider = { status: 400, data: { code: 501, message: "Assignee is not a member of project" } };
    const local = twin({ seed: { groups: [{ id: group, name: "group", userIds: [] }],
        projects: [project(24, "closed", { public: false, memberships: [] }), project(25, "open", { memberships: [] })] } });
    const { userId } = local, path = "/projects/" + id(24), post = body => send(local, "POST", path + "/tasks", { name, ...body });
    for (const body of [{ assigneeId: other }, { assigneeIds: [other] }, { userGroupIds: [group] }]) assert.deepEqual(await post(body), outsider);
    assert.equal((await post({ userGroupIds: [id(999)] })).data.message, "User group doesn't belong to Workspace");
    assert.deepEqual((await send(local, "POST", "/projects/" + id(25) + "/tasks", { name, assigneeIds: [other] })).data.assigneeIds, [other]);
    await send(local, "PATCH", path + "/memberships", { memberships: [{ userId }, { userId: other }, { userId: group }] });
    const created = (await post({ assigneeIds: [other], userGroupIds: [group], budgetEstimate: 700, estimate: "PT90M" })).data;
    const facts = row => [row.assigneeIds, row.assigneeId, row.userGroupIds, row.estimate, row.budgetEstimate];
    assert.deepEqual(facts(created), [[other], null, [group], "PT1H30M", 700]);
    const put = body => send(local, "PUT", path + "/tasks/" + created.id, { name, ...body });
    assert.deepEqual(facts((await put({})).data), [[], null, [], "PT1H30M", 700]);
    assert.deepEqual(await put({ assigneeIds: [id(999)] }), outsider);
    assert.deepEqual(facts((await put({ assigneeId: other, userGroupIds: [group], budgetEstimate: 900 })).data), [[other], null, [group], "PT1H30M", 900]);
    await send(local, "PATCH", path + "/memberships", { memberships: [{ userId }] });
    assert.deepEqual(facts((await send(local, "GET", path + "/tasks/" + created.id)).data), [[], null, [], "PT1H30M", 900]);
});

test("a new project takes an estimate, members and tasks", async () => {
    // probe-project-writes.json rows 21 to 24.
    const local = twin(), other = MOCK_ROLE_FIXTURES.otherUserId;
    const create = async body => (await send(local, "POST", "/projects", { isPublic: false, ...body })).data;
    const estimated = await create({ name: "estimated", estimate: { estimate: "PT3H", type: "MANUAL" } });
    assert.deepEqual([estimated.estimate, estimated.timeEstimate], [{ estimate: "PT3H", type: "MANUAL" },
        { estimate: "PT3H", type: "MANUAL", resetOption: null, active: false, includeNonBillable: true }]);
    const members = await create({ name: "members", memberships: [{ userId: other, membershipStatus: "ACTIVE", membershipType: "PROJECT" }] });
    assert.deepEqual(members.memberships.map(row => row.userId), [other, local.userId]);
    const tasks = await create({ name: "tasks", tasks: [{ name: "inner" }] });
    const [task, ...rest] = (await send(local, "GET", "/projects/" + tasks.id + "/tasks")).data;
    assert.deepEqual([task.name, task.status, task.estimate, rest.length], ["inner", "ACTIVE", "PT0S", 0]);
});

test("the entries of a deleted task or project stay without it", async () => {
    // probe-project-writes.json rows 28 to 36.
    const local = twin({ seed: { projects: [project(24, "used")], tasks: [task(65, 24, "done", { status: "DONE" }), task(66, 24, "open")],
        entries: [entry(71, 24, 65, 60), entry(72, 24, 66, 60)].map(row => ({ ...row, userId: twin().userId })) } });
    const path = "/projects/" + id(24), links = async number => {
        const { data } = await send(local, "GET", "/time-entries/" + id(number));
        return [data.projectId, data.taskId];
    };
    const deleted = await send(local, "DELETE", path + "/tasks/" + id(65));
    assert.deepEqual([deleted.status, deleted.data.duration], [200, "PT1H"]);
    assert.deepEqual(await links(71), [id(24), null]);
    assert.equal((await send(local, "PUT", path, { name: "used", archived: true })).data.duration, "PT2H");
    const reply = await send(local, "DELETE", path);
    assert.deepEqual([reply.status, reply.data.duration], [200, "PT0S"]);
    assert.deepEqual([await links(71), await links(72)], [[null, null], [null, null]]);
    assert.equal((await send(local, "GET", path)).data.message, "Project doesn't belong to Workspace");
});

test("an amount loses its fraction", async () => {
    // input-limits.json rows 41 and 68, input-limits-more.json row 8.
    const local = twin(), { userId } = local;
    const created = (await send(local, "POST", "/projects", { name: "decimal", isPublic: false, hourlyRate: { amount: 12.345 } })).data;
    assert.equal(created.hourlyRate.amount, 12);
    for (const [kind, amount, stored] of [["hourly", 12.345, 12], ["cost", 7.777, 7]]) {
        const { data } = await send(local, "PUT", "/projects/" + created.id + "/users/" + userId + "/" + kind + "-rate", { amount });
        assert.equal(data.memberships[0][kind + "Rate"].amount, stored);
    }
});

test("a task shows the total of its completed entries, and a list shows null for none", async () => {
    // Rows 1109 to 1115: one task with 15 minutes and one without entries, read alone and in the list.
    const local = twin({ seed: { projects: [project(24, "one")], tasks: [task(65, 24, "timed"), task(70, 24, "empty")], entries: [entry(1, 24, 65, 15), entry(2, 24, null, 9)] } });
    const at = "/projects/" + id(24);
    assert.equal((await send(local, "GET", at + "/tasks/" + id(65))).data.duration, "PT15M");
    assert.equal((await send(local, "GET", at + "/tasks/" + id(70))).data.duration, "PT0S");
    assert.deepEqual((await send(local, "GET", at + "/tasks")).data.map(row => row.duration), [null, "PT15M"]);
    assert.equal((await send(local, "PUT", at + "/tasks/" + id(65), { name: "timed" })).data.duration, "PT15M");
    assert.equal((await send(local, "GET", at)).data.duration, "PT24M");
});

const lists = () => twin({ seed: {
    clients: [{ id: id(1), name: "open", archived: false }, { id: id(2), name: "closed", archived: true }],
    projects: [project(12, "walk-7", { clientId: id(1) }), project(11, "walk-76", { billable: false }), project(13, "walk-1", { clientId: id(2) }),
        project(14, "walk-76", { public: false, clientId: id(1), memberships: [{ userId: id(41), membershipStatus: "ACTIVE" }] })],
    tasks: [task(31, 12, "walk-b"), task(32, 12, "walk-a", { status: "DONE" }), task(33, 12, "walk-c")],
    entries: [entry(1, 11, null, 5), entry(2, 12, 31, 2)],
} });
const order = ({ status, data }) => status === 200 ? data.map(row => Number(row.id)) : [status, data.code];

test("the project list sorts by name and filters by client as recorded", async () => {
    const local = lists();
    const cases = {
        "": [13, 12, 11, 14], "?sort-order=ASCENDING": [13, 12, 11, 14], "?sort-order=DESCENDING": [11, 14, 12, 13],
        "?sort-column=ID&sort-order=ASCENDING": [11, 12, 13, 14], "?sort-column=DURATION": [13, 14, 12, 11],
        "?page-size=2&page=0": [13, 12], "?page-size=2&page=1": [13, 12], "?page-size=2&page=2": [11, 14], "?page-size=0": [400, 501],
        // probe-project-lists.json: the rows from 16 on.
        "?page=-1": [13, 12, 11, 14], "?page-size=-1": [400, 501], "?sort-column=COLOR": [400, 501], "?sort-column=NAME&sort-order=DESCENDING": [11, 14, 12, 13],
        "?sort-column=CLIENT_NAME": [11, 13, 12, 14], "?sort-column=CLIENT_NAME&sort-order=DESCENDING": [12, 14, 13, 11],
        "?sort-column=BUDGET": [13, 12, 11, 14], "?sort-column=BUDGET&sort-order=DESCENDING": [13, 12, 11, 14], "?archived=": [13, 12, 11, 14],
        "?page-size=5000": [13, 12, 11, 14], "?access=PUBLIC": [13, 12, 11, 14], "?access=PRIVATE": [13, 12, 11, 14], ["?users=" + id(41)]: [14],
        ["?users=" + id(41) + "&contains-user=false"]: [13, 12, 11],
        "?billable=false": [11], "?billable=true": [13, 12, 14],
        ["?clients=" + id(1)]: [12, 14], ["?clients=" + id(1) + "&clients=" + id(2)]: [13, 12, 14],
        ["?contains-client=false&clients=" + id(1)]: [13, 11], "?contains-client=false": [13, 12, 11, 14],
        "?client-status=ACTIVE": [12, 14], "?client-status=ARCHIVED": [13], "?client-status=ALL": [13, 12, 11, 14],
        "?name=walk-7&strict-name-search=true": [12], "?name=walk-7": [12, 11, 14], "?name=WALK-7&strict-name-search=true": [], "?name=WALK-7": [12, 11, 14],
    };
    for (const [query, expected] of Object.entries(cases)) {
        // The fixture projects of every twin have other names.
        assert.deepEqual(order(await send(local, "GET", "/projects" + (/[?&]name=/.test(query) ? query : (query || "?") + "&name=walk"))), expected, query);
    }
    // Row 959: another role sees the public projects.
    assert.deepEqual(order(await send(local, "GET", "/projects?name=walk", undefined, local.asRole("team_manager"))), [13, 12, 11]);
});

test("a hydrated project shows its client, tasks, custom fields, currency and expenses", async () => {
    // Row 402. The client, field and expense values: probe-project-records.json rows 9 to 11, 32 and 33.
    const local = lists(), field = (number, entityType, extra) => ({ id: id(number), name: "field " + number, type: "TXT", entityType, status: "INVISIBLE", ...extra });
    local.state.customFields.push(field(9, "TIMEENTRY", { projectDefaultValues: [{ projectId: id(12), status: "VISIBLE", value: "deep" }] }), field(19, "USER"));
    local.state.expenses.push({ id: id(51), workspaceId: local.workspaceId, userId: local.userId, date: "2024-03-04T00:00:00Z", projectId: id(12),
        categoryId: id(10), quantity: 1, billable: false, total: 1200 });
    const read = async (number, query = "") => (await send(local, "GET", "/projects/" + id(number) + "?hydrated=true" + query)).data;
    const fields = data => data.customFields.filter(item => /^field/.test(item.name)).map(item => [Number(item.customFieldId), item.value, item.status]);
    assert.deepEqual(fields(await read(12)), [[9, "deep", "VISIBLE"]]);
    assert.deepEqual(fields(await read(11)), [[9, null, "INVISIBLE"]]);
    assert.deepEqual(fields(await read(12, "&custom-field-entity-type=USER")), [[19, null, "INVISIBLE"]]);
    const whole = await read(12);
    assert.deepEqual(whole.expenses, [{ id: id(51), workspaceId: local.workspaceId, userId: local.userId, date: "2024-03-04T00:00:00Z", projectId: id(12),
        taskId: null, categoryId: id(10), notes: null, quantity: 1, billable: false, fileId: null, fileUrl: "", total: 1200, locked: false }]);
    assert.deepEqual([whole.client.name, whole.favorite, whole.tasks[0].favorite, (await read(11)).client], ["open", false, false, null]);
    const [, row] = (await send(local, "GET", "/projects?name=walk&hydrated=true")).data;
    assert.deepEqual(row.tasks.map(item => [Number(item.id), item.status, item.duration]), [[31, "ACTIVE", "PT2M"], [32, "DONE", null], [33, "ACTIVE", null]]);
    assert.deepEqual(row.customFields.map(item => item.customFieldId), local.state.customFields.map(field => field.id));
    const currency = local.workspace.currencies.find(item => item.isDefault);
    assert.deepEqual(row.currency, { id: currency.id, code: currency.code });
    assert.equal("tasks" in (await send(local, "GET", "/projects?name=walk&hydrated=false")).data[0], false);
});

test("the task list shows the newest task first for every role that sees the project", async () => {
    const local = lists(), at = "/projects/" + id(12) + "/tasks";
    const cases = { "?page=-1": [33, 32, 31], "?sort-column=NAME&sort-order=ASCENDING": [32, 31, 33], "": [33, 32, 31], "?sort-order=ASCENDING": [31, 32, 33], "?sort-column=ID": [33, 32, 31], "?is-active=true": [33, 31],
        "?page-size=2&page=0": [33, 32], "?page-size=2&page=2": [31], "?page-size=0": [400, 501] };
    for (const [query, expected] of Object.entries(cases)) assert.deepEqual(order(await send(local, "GET", at + query)), expected, query);
    // Rows 172 and 1573: a member lists the tasks of a public project, and nobody but a member of a private one does.
    const member = local.asRole("member");
    assert.deepEqual(order(await send(local, "GET", at, undefined, member)), [33, 32, 31]);
    assert.deepEqual(order(await send(local, "GET", "/projects/" + id(14) + "/tasks", undefined, member)), [403, 501]);
});

test("project and task requests are refused as recorded", async () => {
    const local = twin({ seed: { projects: [project(24, "open"), project(58, "closed", { public: false })], tasks: [task(65, 24, "taken"), task(66, 24, "done", { status: "DONE" })] } });
    const callers = { owner: local, admin: local.asRole("admin"), member: local.asRole("member"),
        team_manager: local.asRole("team_manager", { scope: { teamManagerCreation: false } }) };
    const gone = id(999), open = "/projects/" + id(24), closed = "/projects/" + id(58);
    const cases = [
        ["317", "admin", "GET", "/projects/" + gone, undefined, 400, "Project doesn't belong to Workspace"],
        ["72", "member", "GET", "/projects/" + gone, undefined, 403, "Access Denied"],
        ["71", "member", "PUT", "/projects/" + gone, { archived: false, billable: false }, 403, "Access Denied"],
        ["460", "admin", "GET", open + "/tasks/" + gone, undefined, 400, "Task doesn't belong to Project"],
        ["1586", "team_manager", "GET", closed + "/tasks/" + gone, undefined, 400, "Task doesn't belong to Project"],
        ["106", "team_manager", "PUT", open + "/tasks/" + gone, { name: "x", status: "ACTIVE" }, 404],
        ["586", "member", "POST", "/projects/" + gone + "/tasks", { name: "x" }, 403, "Access Denied"],
        ["584", "owner", "POST", "/projects/" + gone + "/tasks", { name: "x" }, 400, "Project doesn't belong to Workspace"],
        ["606", "team_manager", "POST", open + "/tasks", { name: "taken" }, 400, "Task with name 'taken' already exists"],
        ["1573", "team_manager", "POST", closed + "/tasks", { name: "x" }, 403, "Access Denied"],
        ["1621", "admin", "DELETE", open + "/tasks/" + id(65), undefined, 400, "Cannot delete an active task"],
        ["1989", "admin", "GET", "/projects/" + gone + "/tasks", undefined, 400, "Project doesn't belong to Workspace"],
        // write-errors-admin.json and write-errors-member.json rows 23 to 27 and 36 to 50, by the name of the case.
        ["estimate.missing", "admin", "PATCH", "/projects/" + gone + "/estimate", {}, 400, "Project doesn't belong to Workspace"],
        ["estimate.missing", "member", "PATCH", "/projects/" + gone + "/estimate", {}, 403, "Access Denied"],
        ["estimate.malformed", "member", "PATCH", "/projects/zzzzzzzzzzzzzzzzzzzzzzzz/estimate", {}, 400, "invalid hexadecimal character: [z]"],
        ["members.missing", "owner", "POST", "/projects/" + gone + "/memberships", { userIds: [id(9)] }, 400, "Project doesn't belong to Workspace"],
        ["memberships.missing", "admin", "PATCH", "/projects/" + gone + "/memberships", { memberships: [{ userId: id(9) }] }, 400, "Project doesn't belong to Workspace"],
        ["members.user-missing", "admin", "POST", open + "/memberships", { userIds: [gone] }, 400, "User doesn't belong to Workspace"],
        ["members.user-malformed", "admin", "POST", open + "/memberships", { userIds: ["z".repeat(24)] }, 400, "invalid hexadecimal character: [z]"],
        ["memberships.user-missing", "admin", "PATCH", open + "/memberships", { memberships: [{ userId: gone }] }, 400, "User or group not a member of workspace"],
        ["task.assignee-missing", "admin", "POST", open + "/tasks", { name: "x", assigneeIds: [gone] }, 400, "User doesn't belong to Workspace"],
        ["task.assignee-malformed", "admin", "POST", open + "/tasks", { name: "x", assigneeIds: ["z".repeat(24)] }, 400, "invalid hexadecimal character: [z]"],
        ["template-flag.missing", "admin", "PATCH", "/projects/" + gone + "/template", { isTemplate: false }, 400, "Project doesn't belong to Workspace"],
        ["template-flag.malformed", "member", "PATCH", "/projects/zzzzzzzzzzzzzzzzzzzzzzzz/template", { isTemplate: false }, 403, "Access Denied"],
        ["template.empty", "member", "POST", "/projects/from-template", {}, 400, "Template project id is required."],
        ["template.no-name", "admin", "POST", "/projects/from-template", { templateProjectId: id(24) }, 400, "Project name is required"],
        ["template.missing", "member", "POST", "/projects/from-template", { name: "xx", templateProjectId: gone }, 403, "Access Denied"],
        ["template.missing", "owner", "POST", "/projects/from-template", { name: "xx", templateProjectId: gone }, 400, "Project doesn't belong to Workspace"],
        // input-limits-member.json and its files for the other roles.
        ["project.name-251", "member", "POST", "/projects", { name: "x".repeat(251), isPublic: true }, 400, "Project name has to be between 2 and 250 characters long"],
        ["project.budget-negative", "team_manager", "PATCH", open + "/estimate", { budgetEstimate: { estimate: -1, type: "MANUAL", active: true } }, 400, "Amount has to be a positive value."],
        ["project.time-fraction", "owner", "PATCH", open + "/estimate", { timeEstimate: { estimate: "PT1.5H", type: "MANUAL", active: true, resetOption: null } }, 400,
            "JSON parse error: Cannot construct instance of `TimeEstimateRequest`, problem: Text cannot be parsed to a Duration"],
        ["task.rate-negative", "member", "PUT", open + "/tasks/" + id(65) + "/hourly-rate", { amount: -1 }, 400, "Amount has to be a positive value."],
        ["project.template-flag", "member", "PATCH", open + "/template", { isTemplate: "yes" }, 400,
            'JSON parse error: Cannot deserialize value of type `boolean` from String "yes": only "true"/"True"/"TRUE" or "false"/"False"/"FALSE" recognized'],
        ["1088", "team_manager", "POST", "/projects", { costRate: { amount: 3277 }, hourlyRate: { amount: 3229 }, isPublic: true, name: "xx" }, 403, "Access Denied"],
        ["2538", "team_manager", "POST", "/projects", { costRate: { amount: 285 } }, 400, "Project name is required"],
        ["2087", "member", "POST", closed + "/tasks", { billable: false, status: "ALL", name: "x" }, 403, "Access Denied"],
    ];
    for (const [row, role, method, path, body, status, message] of cases) {
        const reply = await send(local, method, path, body, callers[role]);
        assert.deepEqual([reply.status, reply.data?.message], [status, message], row + " " + JSON.stringify(reply.data));
    }
    assert.equal((await send(local, "DELETE", open + "/tasks/" + id(66))).status, 200);
});

test("a role that the workspace leaves out creates no project", async () => {
    // capabilities-creation-20261213063218389.json rows 37 to 39 (ADMINS, no grant), ...063328538.json rows 42 to 47 (ADMINS, grant),
    // ...063057786.json rows 40 to 45 (project managers, no grant), ...062936918.json rows 45 to 53 (project managers, grant).
    const cases = [["ADMINS", false, 403, 403, 403], ["ADMINS", true, 201, 403, 403],
        ["ADMINS_AND_PROJECT_MANAGERS", false, 403, 201, 403], ["ADMINS_AND_PROJECT_MANAGERS", true, 201, 201, 403]];
    for (const [who, teamManagerCreation, ...expected] of cases) {
        // These recordings have onlyAdminsCreateTask on. The developer workspace, with it off, also refused the project manager under
        // ADMINS_AND_PROJECT_MANAGERS (role-rows/settings-one.json row 149); no recording isolates the setting that makes the difference.
        const local = twin({ settings: { onlyAdminsCreateTask: true, entityCreationPermissions: { whoCanCreateProjectsAndClients: who } } });
        const statuses = [];
        for (const role of ["team_manager", "project_manager", "member"]) {
            const caller = local.asRole(role, { scope: { teamManagerCreation } });
            statuses.push((await send(local, "POST", "/projects", { name: "of " + role, isPublic: true }, caller)).status);
        }
        assert.deepEqual(statuses, expected, who + " " + teamManagerCreation);
    }
});

test("a copy has the template's budget, active tasks and field values, and the client and color of the request", async () => {
    // probe-project-records.json rows 23 to 30.
    const budgetEstimate = { estimate: 20000, type: "MANUAL", resetOption: null, active: true, includeExpenses: false };
    const member = userId => ({ userId, membershipStatus: "ACTIVE", hourlyRate: null, costRate: null });
    const local = twin({ seed: { clients: [{ id: id(2), name: "owner", archived: false }], tasks: [task(8, 4, "step", { status: "DONE" })],
        projects: [project(4, "deep-p", { workspaceId: "000000000000000000000001", template: true, clientId: id(2), budgetEstimate, memberships: [member(id(5))] }), project(6, "deep-q")] } });
    local.state.customFields.push({ id: id(9), name: "field", type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE", projectDefaultValues: [{ projectId: id(4), status: "VISIBLE", value: "deep" }] });
    const copy = body => send(local, "POST", "/projects/from-template", { templateProjectId: id(4), ...body });
    const cases = [
        [{ name: "deep-copy", clientId: id(2), color: "#8BC34A", isPublic: false }, { public: false, clientId: id(2), color: "#8BC34A" }],
        [{ name: "deep-copy-default" }, { public: true, clientId: "" }],
        [{ name: "DEEP-Q" }, { public: true, clientId: "" }],
    ];
    for (const [body, expected] of cases) {
        const { status, data } = await copy(body);
        assert.equal(status, 200, JSON.stringify(data));
        assert.deepEqual(pick(data, [...Object.keys(expected), "budgetEstimate", "template", "billable"]), { ...expected, budgetEstimate, template: false, billable: true });
        const full = (await send(local, "GET", "/projects/" + data.id + "?hydrated=true")).data;
        assert.deepEqual(full.tasks.map(row => [row.name, row.status, row.duration]), [["step", "ACTIVE", null]]);
        assert.deepEqual(full.customFields.filter(row => row.name === "field").map(row => [row.value, row.status]), [["deep", "VISIBLE"]]);
    }
    assert.deepEqual(await copy({ name: "deep-q" }), { status: 400, data: { code: 501, message: "deep-q project for client  already exists." } });
    assert.deepEqual(await copy({ name: "plain", templateProjectId: id(6), isPublic: true }),
        { status: 403, data: { code: 403, message: "You don't have permission to perform this action." } });
});

test("an administrator changes the members and the template mark of any project", async () => {
    const local = twin({ seed: { clients: [{ id: id(2), name: "client", archived: false }], groups: [{ id: id(8), name: "group", userIds: [] }],
        projects: [project(24, "closed", { public: false, clientId: id(2), memberships: [] })] } });
    const { userId } = local, other = MOCK_ROLE_FIXTURES.otherUserId, path = "/projects/" + id(24);
    const row = (user, hourlyRate = null, costRate = null) => ({ userId: user, membershipStatus: "ACTIVE", hourlyRate, costRate });
    const usd = amount => ({ amount, currency: "USD" }), group = { contains: "CONTAINS", status: "ACTIVE", ids: [id(8)] };
    const cases = [
        // reads-writes-admin.json rows 14 and 13, probe-project-lists.json row 13.
        ["PATCH", "/memberships", { memberships: [{ userId, hourlyRate: { amount: 100 } }] }, "memberships", [row(userId, usd(100))]],
        ["POST", "/memberships", { userIds: [userId], remove: false }, "memberships", [row(userId, usd(100))]],
        ["POST", "/memberships", { remove: false, userGroups: group, userIds: [other] }, "memberships",
            [row(userId, usd(100)), row(id(8)), row(other)]],
        // reads-effect-e1-admin.json rows 26, 33, 52, 61 and 62.
        ["POST", "/memberships", { userIds: [other], remove: true }, "memberships", [row(userId, usd(100)), row(id(8))]],
        ["PATCH", "/memberships", { memberships: [{ userId }] }, "memberships", [row(userId)]],
        ["POST", "/memberships", { userIds: [other] }, "memberships", [row(userId), row(other)]],
        // probe-project-writes.json rows 9, 10 and 19.
        ["POST", "/memberships", { remove: false, userGroups: group }, "memberships", [row(userId), row(other), row(id(8))]],
        ["POST", "/memberships", { remove: true, userGroups: group }, "memberships", [row(userId), row(other)]],
        ["PATCH", "/memberships", { memberships: [{ userId }], userGroups: group }, "memberships", [row(userId), row(id(8))]],
        ["PATCH", "/memberships", { memberships: [{ userId: other, hourlyRate: { amount: 1500 }, costRate: { amount: 900 } }, { userId }] }, "memberships",
            [row(other, usd(1500), usd(900)), row(userId)]],
        ["PATCH", "/memberships", { memberships: [] }, "memberships", []],
        // reads-writes-admin.json rows 17 and 18, reads-effect-e2-admin.json rows 29 and 35.
        ["PATCH", "/template", { isTemplate: true }, "template", true],
        ["PATCH", "/template", { isTemplate: false }, "template", false],
        ["PATCH", "/template", { isTemplate: true }, "template", true],
        ["PATCH", "/template", {}, "template", false],
    ];
    for (const caller of [local, local.asRole("admin")]) {
        for (const [method, end, body, key, expected] of cases) {
            const reply = await send(local, method, path + end, body, caller);
            assert.equal(reply.status, 200, JSON.stringify([body, reply.data]));
            assert.deepEqual(reply.data[key], expected, JSON.stringify(body));
            assert.deepEqual((await send(local, "GET", path)).data[key], expected, JSON.stringify(body));
        }
    }
});

test("template requests are refused as recorded, for every role", async () => {
    // spec/evidence/recordings/write-errors-*.json rows 76 to 81, repeats-*-misc.json, omissions-gap2-*.json, effects-w-e1.json row 173,
    // probe-project-lists.json rows 73 and 74.
    // A seed without templates is a workspace without templates.
    assert.deepEqual(await send(twin(), "GET", "/templates/" + id(999)), { status: 400, data: { code: 501, message: "Template doesn't belong to User" } });
    // The owner makes a template of a private project (repeats-misc.json row 47).
    const closed = twin({ seed: { projects: [project(24, "closed", { public: false })], templates: [] } });
    assert.equal((await send(closed, "POST", "/templates", [{ name: "week", projectsAndTasks: [{ projectId: id(24) }] }])).status, 200);
    const local = twin({ seed: { projects: [project(24, "open")], templates: [] } });
    const member = local.asRole("member"), links = [{ projectId: id(24) }], error = [500, "Internal server error."];
    for (const caller of [local, member]) {
        const [first] = (await send(local, "POST", "/templates", [{ name: "week", projectsAndTasks: links }], caller)).data;
        const own = "/templates/" + first.id, gone = "/templates/" + id(999), taken = [400, "Template with name 'week' already exists"];
        const cases = [
            ["POST", "/templates", [], [400, "Request body is incorrect"]],
            ["POST", "/templates", [{ projectsAndTasks: links }], [400, "Name is required"]],
            ["POST", "/templates", [{ name: "other" }], [400, "Project and task tuples are required"]],
            ["POST", "/templates", [{ name: "other", projectsAndTasks: [] }], [400, "Project and task tuples are required"]],
            ["POST", "/templates", [{}], [400, "Name is required,Project and task tuples are required"]],
            ["POST", "/templates", [{ name: "other", projectsAndTasks: links, weekStart: "MONDAY" }], [400, "Date must be in following format: yyyy-MM-dd."]],
            ["POST", "/templates", [{ name: "week", projectsAndTasks: links }], taken],
            ["PATCH", own, {}, [400, "Name is required"]],
            ["PATCH", own, { name: "week" }, taken],
            ["PATCH", gone, { name: "other" }, error],
            ["DELETE", gone, undefined, error],
            ["GET", gone, undefined, [400, "Template doesn't belong to User"]],
        ];
        for (const [method, path, body, expected] of cases) {
            const { status, data } = await send(local, method, path, body, caller);
            assert.deepEqual([status, data.message], expected, method + " " + path + " " + JSON.stringify(body));
        }
    }
    const [row] = local.state.templates;
    assert.deepEqual(await send(local, "DELETE", "/templates/" + row.id, undefined, member), { status: 400, data: { code: 501, message: "Template doesn't belong to User" } });
    assert.equal((await send(local, "DELETE", "/templates/" + row.id)).status, 200);
    assert.equal(local.state.templates.length, 1);
});

test("an administrator sets a task's rates when the workspace has them", async () => {
    // Task rates on: capabilities-validation-sweep-admin-reference-20261215230322364.json rows 419 and 420. Off:
    // capabilities-validation-sweep-admin-heldout-a-20261215231929980.json rows 419 and 420.
    for (const [taskRateEnabled, status] of [[true, 200], [false, 403]]) {
        const local = twin({ decisions: taskRateEnabled ? "recorded" : "model", plan: "TRIAL", settings: { taskRateEnabled }, seed: { projects: [project(24, "open", { billable: false })], tasks: [task(65, 24, "one")] } });
        const admin = local.asRole("admin"), path = "/projects/" + id(24) + "/tasks/" + id(65);
        for (const [kind, amount] of [["hourly", 110], ["cost", 100]]) {
            const reply = await send(local, "PUT", path + "/" + kind + "-rate", { amount }, admin);
            assert.equal(reply.status, status, kind + " " + JSON.stringify(reply.data));
            if (status === 200) assert.deepEqual(reply.data[kind + "Rate"], { amount, currency: "USD" });
        }
    }
});
