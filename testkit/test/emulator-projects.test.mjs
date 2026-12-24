import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator, predictClockifyRequest } from "../emulator.mjs";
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
const usd = amount => ({ amount, currency: "USD" });

test("every reply with a project has the fields that Clockify sends, also for a project that leaves them out", async () => {
    // The recorded replies: a read, a hydrated read and a hydrated list for each role, then the other requests as the owner.
    const steps = [["owner", 13], ["team_manager", 25], ["member", 30]].flatMap(([role, row]) => [["GET", "", role, row], ["GET", "?hydrated=true", role, row + 1],
        ["GET", null, role, row + 2]].map(([method, query, caller, n]) => [method, query, caller, "live-task-rates", n]));
    steps.push(["GET", "list", "member", "directory-client-links", 15], ["PATCH", "/estimate", "owner", "probe-project-records", 13],
        ["PUT", "", "owner", "live-assignments", 19], ["DELETE", "", "owner", "live-assignments", 21], ["POST", "create", "owner", "live-approval-again", 2]);
    const local = twin({ seed: { projects: [{ id: id(20), name: "bare", public: true, archived: false, billable: true,
        template: false, memberships: [{ userId: id(2), membershipStatus: "ACTIVE", hourlyRate: null, costRate: null }] }] } });
    const constant = ["timeEstimate", "estimate", "estimateReset", "note", "clientName"];
    for (const [method, query, role, file, n] of steps) {
        const row = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + file + ".json", import.meta.url), "utf8")).rows[n];
        const path = { null: "/projects?hydrated=true&name=bare", list: "/projects?name=bare", create: "/projects" }[query] ?? "/projects/" + id(20) + query;
        const { status, data } = await send(local, method, path, row.request.body ?? undefined, role === "owner" ? local : local.asRole(role)), at = file + "#rows/" + n;
        assert.equal(status, row.status, at + " " + JSON.stringify(data));
        const [got, want] = [data, row.response].map(body => [body].flat()[0]);
        assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), at);
        assert.deepEqual(pick(got, constant), pick(want, constant), at);
        assert.deepEqual(Object.keys(got.memberships[0]).sort(), Object.keys(want.memberships[0]).sort(), at);
        assert.deepEqual([got.memberships[0].targetId, got.memberships[0].membershipType], [got.id, "PROJECT"], at);
        assert.match(got.color, /^#[0-9A-F]{6}$/, at);
        if (want.budgetEstimate) assert.deepEqual(got.budgetEstimate, want.budgetEstimate, at);
    }
    // reads-role-member-nulls.json row 2: only an administrator reads the amount of a budget.
    const budget = { estimate: 20000, type: "MANUAL", resetOption: null, active: true, includeExpenses: false };
    local.state.projects.push(project(21, "budget", { budgetEstimate: budget }));
    const read = async caller => (await send(local, "GET", "/projects/" + id(21), undefined, caller)).data.budgetEstimate;
    assert.deepEqual([await read(local), await read(local.asRole("member"))], [budget, { ...budget, estimate: null }]);
});

test("a project update stores its rates, sets an omitted billable and isPublic to false and keeps every other field it omits", async () => {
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
    // Rows 743 and 745: the client was archived, the read after the refusal shows 4512 and the other fields as they were. So does the entry in row 778.
    const local = twin({ seed: { clients: [{ id: id(48), name: "client", archived: true }], projects: [project(99, "one")], entries: [{ ...entry(120, 99, null, 60),
        billable: true, hourlyRate: usd(3594), costRate: usd(0), timeInterval: { start: "2033-06-15T02:40:00Z", end: "2033-06-15T03:40:00Z" } }] } });
    const refusal = await send(local, "PUT", "/projects/" + id(99), { archived: false, billable: false, clientId: id(48), hourlyRate: { amount: 4512 } });
    assert.deepEqual([refusal.status, refusal.data.code], [400, 501]);
    const { data } = await send(local, "GET", "/projects/" + id(99));
    assert.deepEqual([data.hourlyRate.amount, data.billable, data.clientId], [4512, true, ""]);
    assert.equal((await send(local, "GET", "/time-entries/" + id(120))).data.hourlyRate.amount, 4512);
});

test("a project update past the request budget stores no hourly rate", async () => {
    // Clockify gives its quota refusal before it applies a write, so a caller may send that write again.
    const local = twin({ rateLimit: { limit: 1, windowMs: 1000 },
        seed: { clients: [{ id: id(48), name: "client", archived: true }], projects: [project(99, "one")] } });
    const path = "/projects/" + id(99), rate = async () => (await send(local, "GET", path)).data.hourlyRate.amount;
    assert.equal(await rate(), 0);
    assert.equal((await send(local, "PUT", path, { archived: false, billable: false, clientId: id(48), hourlyRate: { amount: 4512 } })).status, 429);
    local.advance(1001);
    assert.equal(await rate(), 0);
});

test("the strict prediction refuses a closed client and a taken name as the twin does", async () => {
    const seed = { clients: [{ id: id(48), name: "closed", archived: true }, { id: id(80), name: "Acme", archived: false }],
        projects: [project(24, "open"), project(25, "second"), project(26, "joined", { clientId: id(80) })],
        tasks: [task(65, 24, "taken"), task(66, 24, "other"), task(67, 25, "elsewhere")] };
    // The recorded settings: with others the strict prediction has no answer.
    const local = createClockifyEmulator({ rateLimit: false, seed }), open = "/projects/" + id(24), closed = { clientId: id(48) }, joined = { clientId: id(80) };
    const callers = { owner: local, admin: local.asRole("admin"), member: local.asRole("member"), team_manager: local.asRole("team_manager") };
    const cases = [
        // Rows 743, 2321 and 606 of the walk, and write-errors-*.json, input-limits-<role>.json.
        ["owner", "PUT", open, { name: "open", ...closed }, "Can't set archived client."],
        ["admin", "PUT", open, { name: "open", clientId: id(999) }, "Client doesn't belong to Workspace"],
        ["owner", "PUT", open, { name: "second" }, "second project for client  already exists."],
        ["owner", "POST", "/projects", { name: "new", ...closed }, "You can not create entities for archived client."],
        ["admin", "POST", "/projects", { name: " joined ", ...joined }, "joined project for client Acme already exists."],
        ["owner", "PUT", open + "/tasks/" + id(66), { name: "taken" }, "Task with name 'taken' already exists"],
        ...Object.keys(callers).map(role => [role, "POST", open + "/tasks", { name: " taken " }, "Task with name 'taken' already exists"]),
        // The same name in another letter case, for another client or in another project is free.
        ["owner", "POST", "/projects", { name: "Second" }], ["owner", "POST", "/projects", { name: "second", ...joined }],
        ["team_manager", "POST", open + "/tasks", { name: "elsewhere" }], ["owner", "PUT", open + "/tasks/" + id(66), { name: "other" }],
    ];
    for (const [role, method, path, body, message] of cases) {
        const caller = callers[role], at = [role, method, path, JSON.stringify(body)].join(" ");
        const predicted = predictClockifyRequest({ method, path: "/workspaces/" + local.workspaceId + path, body }, {
            role, workspaceId: local.workspaceId, userId: caller.userId, settings: local.settings, seed: local.state });
        const { status, data } = await send(local, method, path, body, caller);
        assert.deepEqual([status, data.message], message ? [400, message] : [method === "POST" ? 201 : 200, undefined], at);
        if (!message) assert.ok([null, status].includes(predicted.http), at + " " + predicted.http);
        else assert.deepEqual([predicted.http, predicted.code, predicted.reason, typeof predicted.source], [400, 501, message, "string"], at);
    }
});

test("a new project takes the rates and client it names and the workspace defaults for the rest", async () => {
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
    // With taskBillableEnabled, the owner's update without billable clears the flag, and a team manager's keeps it. No recording sends billable there.
    // The owner's case comes only from validation sessions of the model, so they are no independent check of it.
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
    // The twin says so where no recording shows the task afterwards: for a group that leaves, and for a removal with POST.
    const leave = async (method, body, at = path) => {
        const reply = await local.fetch(`/workspaces/${local.workspaceId}${at}/memberships`, { method, body: JSON.stringify(body) });
        return [reply.status, reply.headers.get("X-Clockify-Emulator-Evidence")];
    };
    assert.deepEqual(await leave("PATCH", { memberships: [{ userId }], userGroups: { contains: "CONTAINS", ids: [group], status: "ACTIVE" } }), [200, null]);
    assert.deepEqual(facts((await send(local, "GET", path + "/tasks/" + created.id)).data), [[], null, [group], "PT1H30M", 900]);
    assert.deepEqual(await leave("PATCH", { memberships: [{ userId }] }), [200, "inferred"]);
    assert.deepEqual(facts((await send(local, "GET", path + "/tasks/" + created.id)).data), [[], null, [], "PT1H30M", 900]);
    // In a public project the assignee stays (live-change-links.json rows 25 and 30).
    const open = "/projects/" + id(25), both = { memberships: [{ userId }, { userId: other }] };
    for (const [method, body, evidence] of [["PATCH", { memberships: [{ userId }] }, null], ["PATCH", { memberships: [{ userId }], userGroups: { contains: "CONTAINS", ids: [group], status: "ACTIVE" } }, "inferred"], ["POST", { userIds: [other], remove: true }, "inferred"]]) {
        assert.deepEqual(await leave("PATCH", both, open), [200, null]);
        assert.deepEqual(await leave(method, body, open), [200, evidence], method);
        assert.deepEqual((await send(local, "GET", open + "/tasks")).data.map(row => row.assigneeIds), [[other]], method);
    }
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

test("a list shows PT0S for a task whose entries are gone, and null again after an update that gives the project another visibility", async () => {
    const at = "/projects/" + id(20), times = { start: "2026-12-08T11:00:00Z", end: "2026-12-08T11:07:00Z", description: "work", projectId: id(20), billable: false };
    const totals = async (local, path = at + "/tasks") => {
        const reply = await local.fetch("/workspaces/" + local.workspaceId + path), rows = await reply.json(), label = reply.headers.get("X-Clockify-Emulator-Evidence");
        const tasks = rows.find(row => row.id === id(20))?.tasks ?? rows;
        return [...[53, 28].map(number => tasks.find(row => row.id === id(number)).duration), ...(label ? [label] : [])];
    };
    const emptied = async remove => {
        const local = twin({ seed: { projects: [project(20, "one", { hourlyRate: usd(1890) })], tasks: [task(53, 20, "emptied"), task(28, 20, "timed")], entries: [entry(1, 20, 28, 15)] } });
        assert.deepEqual(await totals(local), [null, "PT15M"]);
        const { data } = await send(local, "POST", "/time-entries", { ...times, taskId: id(53) });
        assert.deepEqual(await totals(local), ["PT7M", "PT15M"]);
        await remove(local, "/time-entries/" + data.id);
        return local;
    };
    const deleted = (local, path) => send(local, "DELETE", path), moved = (local, path) => send(local, "PUT", path, times);
    // Rows 122 to 173, 602 to 744 and 1842 to 1993.
    for (const remove of [deleted, moved]) {
        const local = await emptied(remove);
        assert.deepEqual(await totals(local), ["PT0S", "PT15M"]);
        assert.deepEqual(await totals(local, "/projects?hydrated=true"), ["PT0S", "PT15M"]);
    }
    const same = { hourlyRate: { amount: 1890 }, isPublic: true, billable: true };
    // Rows 389 to 402, 747 to 812, and 2216 to 2268. No recording shows such a task after another rate alone, the same rate and visibility, or another billable alone.
    for (const [body, ...expected] of [[{ hourlyRate: { amount: 375 }, isPublic: false }, null], [{ billable: true, isPublic: false }, null],
        [{ billable: true, costRate: { amount: 1475 } }, "PT0S"], [same, "PT0S", "inferred"], [{ billable: false }, "PT0S", "inferred"],
        [{ billable: true, hourlyRate: { amount: 375 } }, "PT0S", "inferred"]]) {
        const local = await emptied(deleted), [total, ...label] = expected, wanted = [total, "PT15M", ...label];
        assert.equal((await send(local, "PUT", at, { name: "one", ...body })).status, 200);
        assert.deepEqual(await totals(local), wanted, JSON.stringify(body));
        assert.deepEqual(await totals(local, "/projects?hydrated=true"), wanted, JSON.stringify(body));
        // A new entry shows its time, and leaves PT0S again (rows 1766 to 1993).
        const { data } = await send(local, "POST", "/time-entries", { ...times, taskId: id(53) });
        assert.deepEqual(await totals(local), ["PT7M", "PT15M"]);
        await deleted(local, "/time-entries/" + data.id);
        assert.deepEqual(await totals(local), ["PT0S", "PT15M"]);
    }
});

const lists = () => twin({ seed: {
    clients: [{ id: id(1), name: "open", archived: false }, { id: id(2), name: "closed", archived: true }],
    projects: [project(12, "walk-7", { clientId: id(1) }), project(11, "walk-76", { billable: false }), project(13, "walk-1", { clientId: id(2) }),
        project(14, "walk-76", { public: false, clientId: id(1), memberships: [{ userId: id(41), membershipStatus: "ACTIVE" }] })],
    tasks: [task(31, 12, "walk-b"), task(32, 12, "walk-a", { status: "DONE", budgetEstimate: 0 }), task(33, 12, "walk-c")],
    entries: [entry(1, 11, null, 5), entry(2, 12, 31, 2)],
} });
const order = ({ status, data }) => status === 200 ? data.map(row => Number(row.id)) : [status, data.code];

test("a list by client is called inferred where the names and the IDs of its projects run in two directions and no recording says which of them decides", async () => {
    const listed = async (first, second, order) => {
        const [one, other] = [first, second].map(([name, extra], at) => project(11 + at, "walk-" + name, extra));
        const local = twin({ seed: { clients: [{ id: id(1), name: "open", archived: false }], projects: [one, other] } });
        // The fixture projects of every twin have other names.
        const reply = await local.fetch("/workspaces/" + local.workspaceId + "/projects?name=walk&sort-column=CLIENT_NAME&sort-order=" + order);
        return [(await reply.json()).map(row => row.name.at(-1)).join(""), reply.headers.get("X-Clockify-Emulator-Evidence") === "inferred"];
    };
    const same = { clientId: id(1) };
    // live-page-sizes.json rows 87 to 91: in the ascending order of one client the names decide.
    assert.deepEqual(await listed(["b", same], ["a", same], "ASCENDING"), ["ab", false]);
    assert.deepEqual(await listed(["b", same], ["a", same], "DESCENDING"), ["ab", true]);
    assert.deepEqual(await listed(["b"], ["a"], "ASCENDING"), ["ab", true]);
    // probe-project-lists.json rows 18 and 19: projects without a client whose names and IDs run in one direction, before and after one of a client.
    assert.deepEqual(await listed(["a"], ["b"], "ASCENDING"), ["ab", false]);
    assert.deepEqual(await listed(["a"], ["b"], "DESCENDING"), ["ab", false]);
    assert.deepEqual(await listed(["a", same], ["b"], "ASCENDING"), ["ba", false]);
    assert.deepEqual(await listed(["a", same], ["b"], "DESCENDING"), ["ab", false]);
});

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
    // probe-project-lists.json rows 47 and 49: a member of the private project sees it, and another role does not.
    const joined = twin({ seed: { projects: [project(12, "walk-b"), project(14, "walk-a", { public: false, memberships: [{ userId: MOCK_ROLE_FIXTURES.otherUserId, membershipStatus: "ACTIVE" }] })] } });
    assert.deepEqual(order(await send(joined, "GET", "/projects?name=walk", undefined, joined.asUser(MOCK_ROLE_FIXTURES.otherUserId, { settings }))), [14, 12]);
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
    // The whole task, as probe-project-lists.json row 31 shows it: an unset budget is null here and 0 in a plain read.
    assert.deepEqual(whole.tasks[1], { ...task(32, 12, "walk-a", { status: "DONE" }), assigneeIds: [], assigneeId: null, estimate: "PT0S",
        budgetEstimate: null, duration: null, favorite: false });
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
    const local = twin({ seed: { projects: [project(24, "open"), project(58, "closed", { public: false })], tasks: [task(65, 24, "taken"), task(66, 24, "done", { status: "DONE" }), task(67, 58, "kept")] } });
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
        // write-errors-member.json rows 58 and 68: the role is refused before the taken name. A team manager gets the same refusal for a task (live-outside-projects.json row 46).
        ["task.create.duplicate", "team_manager", "POST", closed + "/tasks", { name: "kept" }, 403, "Access Denied"],
        ["task.delete.missing", "member", "DELETE", open + "/tasks/" + gone, undefined, 403, "Access Denied"],
        // The developer walk refuses the role before the page size, and probe-project-lists.json row 72 the status.
        ["1585", "team_manager", "GET", closed + "/tasks?page-size=0", undefined, 403, "Access Denied"],
        ["2085", "member", "GET", closed + "/tasks?page-size=0&page=2", undefined, 403, "Access Denied"],
        ["568", "team_manager", "GET", "/projects?page-size=0", undefined, 400, "Page size must be a positive value"],
        ["task-create-status-other", "owner", "POST", open + "/tasks", { name: "x", status: "CLOSED" }, 400, "You entered invalid value for field: [status]. " +
            "This field can't be empty and can be null. Make sure that every value representing: [status] must be from the following set: ACTIVE, DONE, ALL."],
        ["sort-unknown", "owner", "GET", "/projects?sort-column=COLOR", undefined, 400, "You entered invalid value for field: [sort-column]. This field can be " +
            "empty and can be null. Make sure that every value representing: [sort-column] must be from the following set: ID, NAME, CLIENT_NAME, DURATION, BUDGET, PROGRESS."],
        ["2538", "team_manager", "POST", "/projects", { costRate: { amount: 285 } }, 400, "Project name is required"],
        ["2087", "member", "POST", closed + "/tasks", { billable: false, status: "ALL", name: "x" }, 403, "Access Denied"],
    ];
    for (const [row, role, method, path, body, status, message] of cases) {
        const reply = await send(local, method, path, body, callers[role]);
        assert.deepEqual([reply.status, reply.data?.message], [status, message], row + " " + JSON.stringify(reply.data));
    }
    assert.equal((await send(local, "DELETE", open + "/tasks/" + id(66))).status, 200);
});

test("a caller who cannot see a project is refused its task list before the page size is checked", async () => {
    // Rows 1585, 2085 and 2211 refuse the role, rows 1122 and 1905 the page size of an administrator. reads-role-<role>-paging.json: each role reads
    // the refused size on a project that it can see (row 100 of the member's, project manager's and team manager's file).
    for (const decisions of ["recorded", "model"]) {
        const local = twin({ decisions, seed: { projects: [project(24, "open"), project(25, "closed", { public: false })] } });
        for (const role of ["owner", "admin", "team_manager", "project_manager", "member"]) for (const size of [0, 5001]) {
            const list = async (number) => (await send(local, "GET", "/projects/" + id(number) + "/tasks?page-size=" + size, undefined, local.asRole(role))).status;
            assert.deepEqual([await list(24), await list(25)], [400, ["owner", "admin"].includes(role) ? 400 : 403], [decisions, role, size].join(" "));
        }
    }
});

test("one rule decides who sees a private project: an active membership of the caller or of one of its groups", async () => {
    // The lists of projects, tasks and fields, and the clients of the caller, follow the same rule. The refusals: developer walk row 1585.
    const member = (userId, membershipStatus = "ACTIVE") => ({ memberships: [{ userId, membershipStatus, hourlyRate: null, costRate: null }] });
    for (const role of ["member", "team_manager"]) {
        const { userId } = twin().asRole(role);
        const kinds = [["no membership", {}, false], ["active", member(userId), true], ["inactive", member(userId, "INACTIVE"), false],
            ["no status", { memberships: [{ userId }] }, true], ["own group", member(id(70)), true], ["another group", member(id(71)), false]];
        for (const [kind, memberships, seen] of kinds) {
            const local = twin({ seed: { projects: [project(25, "closed", { public: false, ...memberships })] } }), caller = local.asRole(role);
            local.state.groups.push({ id: id(70), name: "own", userIds: [userId] }, { id: id(71), name: "other", userIds: [] });
            const read = path => send(local, "GET", "/projects" + path, undefined, caller);
            assert.deepEqual([(await read("")).data.some(row => row.id === id(25)), (await read("/" + id(25) + "/tasks?page-size=0")).status,
                (await read("/" + id(25) + "/custom-fields")).status], seen ? [true, 400, 200] : [false, 403, 403], role + " " + kind);
        }
    }
});

test("a member and a team manager read a private project that they belong to, and its tasks, as recorded", async () => {
    for (const [role, file] of [["member", "reads-role-member-nulls"], ["team_manager", "reads-role-team-manager-nulls"]]) {
        const { rows } = JSON.parse(readFileSync(new URL(`../../spec/evidence/recordings/${file}.json`, import.meta.url)));
        const recorded = rows[20].response, [first] = rows[21].response;
        for (const decisions of ["recorded", "model"]) {
            const { userId } = twin().asRole(role), own = { ...recorded.memberships[0], userId };
            const local = twin({ decisions, seed: { projects: [project(25, "closed", { public: false, memberships: [own] })], tasks: [task(26, 25, "step")] } });
            const caller = local.asRole(role);
            const read = async path => ({ ...await send(local, "GET", "/projects/" + id(25) + path, undefined, caller), source: local.requests.at(-1).source });
            const [one, list, step] = [await read(""), await read("/tasks"), await read("/tasks/" + id(26))];
            for (const [reply, row] of [[one, 20], [list, 21], [step, 23]]) {
                assert.deepEqual([reply.status, reply.source], [200, `spec/evidence/recordings/${file}.json#/rows/${row}`], [role, decisions, row].join(" "));
            }
            const shown = ["public", "archived", "hourlyRate", "costRate"], plan = ["status", "hourlyRate", "costRate"];
            assert.deepEqual([pick(one.data, shown), list.data.map(row => pick(row, plan)), pick(step.data, plan)], [pick(recorded, shown), [pick(first, plan)], pick(rows[23].response, plan)]);
        }
    }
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
        assert.deepEqual(data.memberships, [id(5), local.userId].map(user => ({ ...member(user), targetId: data.id, membershipType: "PROJECT" })));
        const full = (await send(local, "GET", "/projects/" + data.id + "?hydrated=true")).data;
        assert.deepEqual(full.tasks.map(row => [row.name, row.status, row.duration]), [["step", "ACTIVE", null]]);
        assert.deepEqual(full.customFields.filter(row => row.name === "field").map(row => [row.value, row.status]), [["deep", "VISIBLE"]]);
    }
    assert.deepEqual(await copy({ name: "deep-q" }), { status: 400, data: { code: 501, message: "deep-q project for client  already exists." } });
    assert.deepEqual(await copy({ name: "plain", templateProjectId: id(6), isPublic: true }),
        { status: 403, data: { code: 403, message: "You don't have permission to perform this action." } });
});

test("a copy of a template stores its name as a new project does, and says that no recording shows it", async () => {
    const local = twin({ seed: { projects: [project(4, "model", { template: true })] } });
    const copy = async name => {
        const reply = await local.fetch("/workspaces/" + local.workspaceId + "/projects/from-template", { method: "POST", body: JSON.stringify({ name, templateProjectId: id(4) }) });
        const body = await reply.json();
        return [reply.status, body.name ?? body.message, reply.headers.get("X-Clockify-Emulator-Evidence")];
    };
    assert.deepEqual(await copy("Site visit"), [200, "Site visit", null]);
    assert.deepEqual(await copy(" Field  work"), [200, "Field work", "inferred"]);
    assert.deepEqual((await copy("Field work ")).slice(0, 2), [400, "Field work project for client  already exists."]);
});

test("an administrator changes the members and the template mark of any project", async () => {
    const local = twin({ seed: { clients: [{ id: id(2), name: "client", archived: false }], groups: [{ id: id(8), name: "group", userIds: [] }],
        projects: [project(24, "closed", { public: false, clientId: id(2), memberships: [] })] } });
    const { userId } = local, other = MOCK_ROLE_FIXTURES.otherUserId, path = "/projects/" + id(24);
    const row = (user, hourlyRate = null, costRate = null) => ({ userId: user, membershipStatus: "ACTIVE", hourlyRate, costRate,
        targetId: id(24), membershipType: "PROJECT" });
    const group = { contains: "CONTAINS", status: "ACTIVE", ids: [id(8)] };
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
        // reads-writes-admin.json rows 17 and 18, and live-project-writes.json row 173 for the empty body.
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
    // spec/evidence/recordings/write-errors-*.json rows 76 to 81, repeats-*-misc.json, omissions-gap2-*.json,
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
            ["POST", "/templates", [{ name: "other", projectsAndTasks: [] }], [400, "You dont have any project in template"]], // live-templates.json row 23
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
    const [row] = local.state.templates, stranger = { status: 400, data: { code: 501, message: "Template doesn't belong to User" } };
    for (const [method, body] of [["DELETE"], ["GET"], ["PATCH", { name: "other" }]]) assert.deepEqual(await send(local, method, "/templates/" + row.id, body, member), stranger, method);
    // No recording has a template of another person without a name, or two faults of one new template.
    assert.equal((await send(local, "PATCH", "/templates/" + row.id, {}, member)).data.parameter, "body.name");
    for (const faults of [{ name: "week", projectsAndTasks: [] }, { name: "week", projectsAndTasks: [{ projectId: id(999) }] }]) {
        assert.equal((await send(local, "POST", "/templates", [faults])).data.parameter, "body");
    }
    assert.equal((await send(local, "DELETE", "/templates/" + row.id)).status, 200);
    assert.equal(local.state.templates.length, 1);
});

test("an administrator sets a task's rates when the workspace has them", async () => {
    // Task rates on: live-settings-task-rates.json rows 38 and 40, and live-settings-rates.json row 38.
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

test("a project with tasks that no recording covers is refused before anything is stored", async () => {
    // probe-project-writes.json row 23 creates one task. No recording repeats a name, pads one or passes the length limit there.
    for (const tasks of [[{ name: "a" }, { name: "a" }], [{ name: " a" }], [{ name: "x".repeat(1001) }]]) {
        const local = twin(), counts = () => [local.state.projects.length, local.state.tasks.length], before = counts();
        const reply = await send(local, "POST", "/projects", { name: "atomic", isPublic: true, tasks });
        assert.deepEqual([reply.status, reply.data.parameter], [501, "body.tasks"]);
        assert.deepEqual(counts(), before);
        assert.equal((await send(local, "POST", "/projects", { name: "atomic", isPublic: true, tasks: [{ name: "a" }, { name: "A" }] })).status, 201);
    }
});

test("a template batch is stored only when every tuple names an active project", async () => {
    // repeats-misc.json row 47 makes a template of one private project.
    const projects = [project(24, "closed", { public: false }), project(25, "open"), project(26, "gone", { archived: true })];
    const local = twin({ seed: { projects, templates: [] } }), link = number => ({ projectId: id(number) });
    for (const good of [24, 25]) for (const bad of [26, 999]) {
        for (const body of [[{ name: "one", projectsAndTasks: [link(good)] }, { name: "two", projectsAndTasks: [link(bad)] }],
            [{ name: "one", projectsAndTasks: [link(good), link(bad)] }]]) {
            assert.equal((await send(local, "POST", "/templates", body)).status, 501, good + " " + bad);
            assert.equal(local.state.templates.length, 0);
        }
    }
    assert.equal((await send(local, "POST", "/templates", [{ name: "one", projectsAndTasks: [link(24)] }, { name: "two", projectsAndTasks: [link(25)] }])).status, 200);
});

test("a member write that names an unknown group answers 501", async () => {
    const local = twin({ seed: { projects: [project(24, "open")], groups: [{ id: id(8), name: "group", userIds: [] }] } }), path = "/projects/" + id(24) + "/memberships";
    const userGroups = { contains: "CONTAINS", status: "ACTIVE", ids: [id(8), id(999)] };
    for (const [method, body] of [["POST", { remove: false, userGroups }], ["POST", { remove: true, userGroups }], ["PATCH", { memberships: [], userGroups }]]) {
        const reply = await send(local, method, path, body);
        assert.deepEqual([reply.status, reply.data.parameter], [501, "body.userGroups"], method);
    }
    const text = await send(local, "PATCH", path, { memberships: [{ userId: local.userId, hourlyRate: { amount: "x" } }] });
    assert.deepEqual([text.status, text.data.parameter], [501, "body.memberships"]);
    assert.deepEqual((await send(local, "GET", "/projects/" + id(24))).data.memberships, []);
});

test("a project does not move to a client that has a project of its name", async () => {
    const local = twin({ seed: { clients: [{ id: id(1), name: "client", archived: false }],
        projects: [project(24, "same", { clientId: id(1) }), project(25, "same"), project(26, "other", { clientId: id(1) }), project(27, "other")] } });
    const put = (number, body) => send(local, "PUT", "/projects/" + id(number), body);
    for (const body of [{ name: "same", clientId: id(1) }, { clientId: id(1) }]) assert.equal((await put(25, body)).status, 501);
    for (const clientId of [null, ""]) assert.equal((await put(26, { name: "other", clientId })).status, 501);
    assert.equal((await put(25, { name: "same", billable: true })).status, 200);
});

test("the rate that an archived client leaves behind is a whole amount", async () => {
    // Developer walk rows 743 and 745 store a whole amount. input-limits.json row 41 cuts off a fraction.
    const local = twin({ seed: { clients: [{ id: id(48), name: "client", archived: true }], projects: [project(99, "one")] } }), path = "/projects/" + id(99);
    for (const [amount, stored] of [["x", 0], [-1, 0], [45.9, 45], [null, 45]]) {
        assert.equal((await send(local, "PUT", path, { clientId: id(48), hourlyRate: { amount } })).status, 400);
        assert.equal((await send(local, "GET", path)).data.hourlyRate.amount, stored, String(amount));
    }
});

test("a template mark is a boolean, one of the recorded texts or absent", async () => {
    const local = twin({ seed: { projects: [project(24, "open")] } }), path = "/projects/" + id(24) + "/template";
    assert.equal((await send(local, "PATCH", path, { isTemplate: "TRUE" })).data.template, true);
    for (const body of [{ isTemplate: 1 }, { isTemplate: null }, { foo: 1 }, { isTemplate: true, foo: 1 }]) {
        assert.equal((await send(local, "PATCH", path, body)).status, 501, JSON.stringify(body));
    }
    assert.equal((await send(local, "GET", "/projects/" + id(24))).data.template, true);
    assert.equal((await send(local, "PATCH", path, {})).data.template, false);
});

test("a hydrated project shows no expense or total that the caller may not see, and null for a rate", async () => {
    // probe-project-lists.json row 48: a member reads projects without expenses. live-settings-task-rates.json rows 70 and 71: tasks with rates.
    const seed = { projects: [project(24, "plain"), project(25, "rated"), project(26, "timed"), project(27, "spent")],
        tasks: [task(64, 24, "a"), task(65, 25, "b", { hourlyRate: { amount: 77, currency: "USD" } }), task(66, 26, "c")], entries: [entry(1, 26, 66, 30)] };
    const statuses = async onlyAdminsSeeProjectStatus => {
        const local = twin({ seed, settings: { onlyAdminsSeeProjectStatus } }), member = local.asRole("member"), found = [];
        local.state.expenses.push({ id: id(51), projectId: id(27), userId: local.userId, total: 1200 });
        for (const number of [24, 25, 26, 27]) found.push((await send(local, "GET", "/projects/" + id(number) + "?hydrated=true", undefined, member)).status);
        for (const name of ["plain", "rated"]) found.push((await send(local, "GET", "/projects?hydrated=true&name=" + name, undefined, member)).status);
        const rates = await Promise.all([local, member].map(async caller => (await send(local, "GET", "/projects/" + id(25) + "?hydrated=true", undefined, caller)).data.tasks[0].hourlyRate));
        assert.deepEqual(rates, [usd(77), null]);
        return found;
    };
    // A member sees the expenses while the setting is off (live-everyday-gaps.json rows 80 and 81). No recording has them while it is on.
    assert.deepEqual(await statuses(false), [200, 200, 200, 200, 200, 200]);
    assert.deepEqual(await statuses(true), [200, 200, 501, 501, 200, 200]);
});

test("the project list sorts by progress and filters by user status and group as recorded", async () => {
    // probe-project-lists.json rows 22, 23, 41, 42, 45 and 46, probe-project-records.json rows 16 and 17, live-project-writes.json rows 189 to 200.
    const other = MOCK_ROLE_FIXTURES.otherUserId, member = { userId: other, membershipStatus: "ACTIVE" };
    const time = estimate => ({ timeEstimate: { estimate, type: "MANUAL", resetOption: null, active: true, includeNonBillable: true } });
    const budget = estimate => ({ budgetEstimate: { estimate, type: "MANUAL", resetOption: null, active: true, includeExpenses: false } });
    const seed = { projects: [project(4, "walk-b", time("PT10H")), project(6, "walk-A", { ...time("PT2H"), memberships: [member] }),
        project(7, "walk-c", { memberships: [{ userId: id(9), membershipStatus: "ACTIVE" }] }), project(20, "same-b"), project(21, "same-a", budget(100)), project(22, "same-c"),
        project(14, "deep-p", budget(20000)), project(16, "deep-q", budget(10000)), project(18, "deep-r")],
    entries: [entry(1, 4, null, 60), entry(2, 7, null, 30)], groups: [{ id: id(8), name: "empty", userIds: [] }, { id: id(9), name: "full", userIds: [other] }] };
    const local = twin({ seed }), list = async (name, query) => order(await send(local, "GET", "/projects?name=" + name + "&" + query));
    const users = "users=" + other;
    const cases = [["walk", "sort-column=PROGRESS", [7, 6, 4]], ["walk", "sort-column=PROGRESS&sort-order=DESCENDING", [4, 6, 7]],
        ["deep", "sort-column=PROGRESS&sort-order=ASCENDING", [18, 14, 16]], ["deep", "sort-column=PROGRESS&sort-order=DESCENDING", [14, 16, 18]],
        ["walk", users + "&user-status=ACTIVE", [6]], ["walk", users + "&user-status=INACTIVE", []],
        ["walk", "user-groups=" + id(8), [6, 4, 7]], ["walk", "user-groups=" + id(8) + "&contains-group=false", [6, 4, 7]],
        ["walk", "user-groups=" + id(9) + "&contains-group=true", [6, 4, 7]], ["walk", "userGroups=" + id(9) + "&contains-group=true", [7]],
        ["walk", "userGroups=" + id(9) + "&contains-group=false", [6, 4]], ["same", "sort-column=DURATION", [21, 20, 22]],
        ["same", "sort-column=PROGRESS", [20, 22, 21]], ["same", "sort-column=DURATION&sort-order=DESCENDING", [21, 20, 22]]];
    for (const [name, query, expected] of cases) assert.deepEqual(await list(name, query), expected, query);
    // What no row decides answers 501: a budget with entries, a status without its user, an unknown group, one of the two group parameters alone.
    local.state.entries.push({ ...entry(3, 14, null, 5), userId: local.userId });
    for (const [name, query] of [["deep", "sort-column=PROGRESS"], ["walk", "user-status=ACTIVE"], ["walk", users + "&user-status=ACTIVE&contains-user=false"],
        ["walk", "users=" + id(999) + "&user-status=ACTIVE"], ["walk", "user-groups=" + id(999)], ["walk", "contains-group=false"],
        ["walk", "userGroups=" + id(9)], ["walk", "userGroups=" + id(999) + "&contains-group=true"]]) {
        assert.equal((await list(name, query))[0], 501, query);
    }
});

test("an expense limit changes nothing while a project has no more expenses than it", async () => {
    // probe-project-lists.json row 53 and probe-project-records.json row 35: the limit 0 shows the one expense.
    const local = twin({ seed: { projects: [project(24, "spent")] } }), path = "/projects/" + id(24);
    const add = number => local.state.expenses.push({ id: id(number), projectId: id(24), userId: local.userId, total: 1200 });
    const count = async limit => { const { status, data } = await send(local, "GET", path + "?hydrated=true&expense-limit=" + limit); return status === 200 ? data.expenses.length : status; };
    add(51);
    assert.equal((await send(local, "GET", path + "?expense-limit=5")).status, 200);
    assert.deepEqual([await count(0), await count(5)], [1, 1]);
    add(52);
    assert.deepEqual([await count(0), await count(1), await count(2)], [501, 501, 2]);
});

test("an administrator clears rates and renames to a taken name in another letter case", async () => {
    // probe-project-lists.json rows 64 to 71.
    const local = twin({ seed: { clients: [{ id: id(2), name: "client", archived: false }],
        projects: [project(4, "list-b", { clientId: id(2), hourlyRate: usd(5), costRate: usd(6) }), project(6, "list-A"), project(7, "list-c")],
        tasks: [task(9, 4, "step-b"), task(10, 4, "step-A")] } });
    const cases = [[4, "", { name: "list-b", hourlyRate: null }, { hourlyRate: null, costRate: usd(6) }], [4, "", { name: "list-b", costRate: null }, { costRate: null }],
        [4, "", { name: "list-b", clientId: null }, { clientId: "" }], [4, "", { billable: true, isPublic: true }, { name: "list-b", billable: true, public: true }],
        [6, "", { name: "LIST-B" }, { name: "LIST-B" }], [4, "/tasks/" + id(10), { name: "STEP-B" }, { name: "STEP-B" }]];
    for (const [number, end, body, expected] of cases) {
        const { status, data } = await send(local, "PUT", "/projects/" + id(number) + end, body);
        assert.deepEqual([status, pick(data, Object.keys(expected))], [200, expected], JSON.stringify(body));
    }
    assert.deepEqual(await send(local, "PUT", "/projects/" + id(6), { name: "list-b" }), { status: 400, data: { code: 501, message: "list-b project for client  already exists." } });
});

test("every reply with a task has the fields that Clockify sends, and below admin no budget", async () => {
    const read = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8")).rows;
    const live = read("live-task-rates"), path = "/projects/" + id(2) + "/tasks", hour = { start: "2016-07-05T08:00:00Z", end: "2016-07-05T09:00:00Z" };
    // The names of the seeded tasks and nothing else. Two entries of an hour are on the first one.
    const seed = () => ({ projects: [project(2, "rates")], tasks: [4, 5].map(number => ({ id: id(number), projectId: id(2), name: live[number - 3].response.name })),
        entries: [1, 2].map(number => ({ ...entry(number, 2, 4, 0), timeInterval: hour })) });
    for (const [one, all] of [[11, 12], [18, 19], [23, 24], [28, 29]]) {
        const local = twin({ role: live[one].role, seed: seed() });
        assert.deepEqual((await send(local, "GET", path + "/" + id(4))).data, live[one].response, "live-task-rates.json#rows/" + one);
        assert.deepEqual((await send(local, "GET", path)).data, live[all].response, "live-task-rates.json#rows/" + all);
    }
    // The replies to a create, an update and a deletion are the same but for the IDs and the name.
    for (const [role, file] of [["owner", "reads-writes"], ["member", "reads-writes-member"], ["team_manager", "reads-writes-team-manager"]]) {
        const rows = read(file), local = twin({ role, seed: seed() }), bare = path + "/" + id(5);
        for (const [name, method, target, body] of [["setup.task", "POST", path, { name: "new" }], ["task.done", "PUT", bare, { name: "done", status: "DONE" }], ["task.delete", "DELETE", bare]]) {
            const recorded = rows.find(row => row.case === name), { status, data } = await send(local, method, target, body);
            assert.equal(status, recorded.status, file + ".json " + name);
            if (status < 300) assert.deepEqual({ ...data, ...pick(recorded.response, ["id", "name", "projectId"]) }, recorded.response, file + ".json " + name);
        }
    }
});

test("an administrator reads and changes a private project that it does not belong to", async () => {
    // Recorded: an admin on two such projects of the owner, and the owner on projects of a team manager and of a member.
    const read = file => JSON.parse(readFileSync(new URL("../../spec/evidence/" + file + ".json", import.meta.url), "utf8")).rows;
    const walk = "cassettes/elevation/developer-walk-001-20261221210901542", own = "cassettes/elevation/capabilities-sweep-visibility-default-20261214045730389", clients = "recordings/directory-clients";
    const path = "/projects/" + id(2), at = path + "/tasks/" + id(4), span = { start: "2026-12-01T08:00:00Z", end: "2026-12-01T09:00:00Z", description: "w", projectId: id(2) };
    const steps = [["admin", walk, 456, "GET", path + "/tasks"], ["admin", walk, 455, "GET", at], ["admin", walk, 454, "POST", path + "/tasks", { name: "new" }],
        ["admin", walk, 457, "PUT", at, { name: "done", status: "DONE" }], ["admin", walk, 459, "DELETE", at], ["admin", walk, 569, "POST", "/time-entries", span],
        ["admin", walk, 488, "GET", path], ["admin", walk, 489, "PUT", path, { name: "other" }],
        ["owner", clients, 84, "POST", path + "/tasks", { name: "new" }], ["owner", clients, 87, "GET", at], ["owner", own, 40, "GET", path],
        ["owner", own, 41, "PUT", path, { name: "zz-archived", archived: true, isPublic: false }], ["owner", own, 42, "DELETE", path]];
    for (const decisions of ["recorded", "model"]) {
        const as = role => createClockifyEmulator({ role, decisions, rateLimit: false, plan: "ENTERPRISE", seed: { entries: [], tasks: [task(4, 2, "old", {})],
            projects: [project(2, "p", { public: false, memberships: [{ userId: id(8), membershipStatus: "ACTIVE" }] })] } });
        const callers = { admin: as("admin"), owner: as("owner") };
        for (const [role, file, row, method, target, body] of steps) {
            const recorded = read(file)[row], { status, data } = await send(callers[role], method, target, body);
            assert.deepEqual([recorded.role, recorded.method, status], [role, method, recorded.status], decisions + ", " + file + "#rows/" + row + " " + JSON.stringify(data));
        }
        // walk rows 588, 1741 and 2010: another role is refused.
        for (const target of [path + "/tasks", at, path]) assert.equal((await send(as("member"), "GET", target)).status, 403, decisions + " " + target);
    }
});

test("below admin the setting onlyAdminsSeeBillableRates decides about every amount of a project", async () => {
    // The list of the owner first, then the same list for a team manager, a project manager and a member.
    const read = file => JSON.parse(readFileSync(new URL("../../spec/evidence/cassettes/elevation/capabilities-sweep-" + file + ".json", import.meta.url), "utf8")).rows;
    const amounts = ({ hourlyRate, costRate, memberships }) => ({ hourlyRate, costRate,
        memberships: memberships.map(({ userId, hourlyRate, costRate }) => ({ userId, hourlyRate, costRate })) });
    // Only the projects of the test: the twin's own fixtures have a private and an archived one.
    const as = (role, onlyAdminsSeeBillableRates, projects) => {
        const local = twin({ role, settings: { ...settings, onlyAdminsSeeBillableRates }, seed: { projects } });
        local.state.projects.splice(0, Infinity, ...local.state.projects.filter(row => projects.some(item => item.id === row.id)));
        return local;
    };
    for (const [file, hides, [owner, ...others]] of [["member-rates-on-20261214044552030", false, [28, 42, 56, 70]], ["baseline-20261213213822215", true, [23, 37, 51, 65]]]) {
        const rows = read(file), projects = rows[owner].response;
        assert.ok(projects.some(row => row.hourlyRate.amount) && projects.some(row => row.memberships.some(item => item.hourlyRate?.amount)));
        for (const index of [owner, ...others]) {
            const { status, data } = await send(as(rows[index].role, hides, projects), "GET", "/projects");
            assert.equal(status, 200, JSON.stringify(data));
            for (const row of rows[index].response) assert.deepEqual(amounts(data.find(item => item.id === row.id)), amounts(row), file + "#rows/" + index);
        }
    }
    // Off, each of them reads a budget, a cost rate, and a private or archived project as the owner does (live-settings-rates.json rows 72 to 77).
    const budgetEstimate = { estimate: 100000, type: "MANUAL", active: true, resetOption: null, includeExpenses: true }, path = "/projects/" + id(4);
    const shown = [{ budgetEstimate }, { costRate: usd(900) }, { memberships: [{ userId: id(2), costRate: usd(900) }] },
        { public: false, memberships: [{ userId: id(2) }] }, { public: false, hourlyRate: undefined, memberships: [{ userId: id(2) }] }, { archived: true }];
    for (const extra of shown) for (const query of [path, path + "?hydrated=true", "/projects"]) {
        const projects = [project(4, "p", extra)], [member, owner] = await Promise.all(["member", "owner"].map(role => send(as(role, false, projects), "GET", query)));
        assert.deepEqual([member.status, member.data], [200, owner.data], JSON.stringify(extra));
    }
});

test("the owner reads a zero rate of a project that a member made", async () => {
    // capabilities-sweep-baseline-20261213213822215.json rows 634 and 635.
    const local = createClockifyEmulator({ rateLimit: false });
    const member = local.asRole("member", { settings: { ...local.settings, onlyAdminsSeeBillableRates: true } });
    const { status, data } = await send(local, "POST", "/projects", { name: "made", isPublic: true }, member);
    assert.deepEqual([status, data.hourlyRate], [201, null], JSON.stringify(data));
    assert.deepEqual((await send(local, "GET", "/projects/" + data.id)).data.hourlyRate, usd(0));
});

test("an estimate write stores the active estimate and keeps the other one inactive", async () => {
    // Each session in its order: the estimates in the reply to a write, or in the read after it.
    for (const [file, first, last] of [["clears-owner", 54, 81], ["reads-effect-e3-admin", 108, 110], ["input-limits", 53, 53], ["probe-project-lists", 11, 11],
        ["live-estimate-left-out", 11, 28], ["live-open-estimate-without-amount", 11, 26]]) {
        const local = twin({ seed: { projects: [project(4, "deep-p")] } }), path = "/projects/" + id(4);
        const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + file + ".json", import.meta.url), "utf8"));
        for (const [index, { method, request, response }] of rows.slice(first, last + 1).entries()) {
            const { status, data } = await send(local, method, path + (method === "PATCH" ? "/estimate" : ""), request.body ?? undefined);
            const at = file + "#rows/" + (first + index), keys = ["timeEstimate", "budgetEstimate"].filter(key => key in response);
            assert.equal(status, 200, at + " " + JSON.stringify(data));
            assert.deepEqual(pick(data, keys), pick(response, keys), at);
        }
    }
    // No recording has these: an estimate from tasks that have one, two faults at once, and a fault in the request of a role below admin.
    const seed = { projects: [project(4, "deep-p")], tasks: [{ ...task(65, 4, "one"), estimate: "PT2H" }] }, path = "/projects/" + id(4) + "/estimate";
    const local = twin({ seed });
    local.state.tasks.find(row => row.id === id(65)).status = "DONE";
    const on = { type: "MANUAL", active: true }, monthly = { ...on, estimate: "PT1H", resetOption: "MONTHLY" };
    assert.equal((await send(local, "PATCH", path, { timeEstimate: monthly })).status, 200);
    for (const [body, parameter, caller = local] of [[{ timeEstimate: { type: "AUTO", active: true } }, "seed.tasks"],
        [{ timeEstimate: { ...monthly, type: "ZZ", resetOption: "ZZ" } }, "body"], [{ timeEstimate: { ...monthly, resetOption: "ZZ" } }, "body", local.asRole("member")]]) {
        const { status, data } = await send(local, "PATCH", path, body, caller);
        assert.deepEqual([status, data.parameter], [501, parameter], JSON.stringify(body));
    }
});

test("a project loses the name of its client when the client is deleted, also a name that the seed gave it", async () => {
    const local = twin({ seed: { clients: [{ id: id(1), name: "closed", archived: true }], projects: [project(4, "one", { clientId: id(1), clientName: "closed" })] } });
    const shown = async () => { const { data } = await send(local, "GET", "/projects/" + id(4)); return [data.clientId, data.clientName]; };
    assert.deepEqual(await shown(), [id(1), "closed"]);
    assert.equal((await send(local, "DELETE", "/clients/" + id(1))).status, 200);
    assert.deepEqual(await shown(), ["", ""]);
});

test("an estimate from one open task has the time of that task, and no recording says what two tasks, a budget or an inactive estimate give", async () => {
    const path = "/projects/" + id(4) + "/estimate", on = { timeEstimate: { active: true, estimate: "PT40H" } };
    const local = (...tasks) => twin({ seed: { projects: [project(4, "deep-p")], tasks: tasks.map((extra, at) => task(65 + at, 4, "task-" + at, extra)) } });
    const one = local({ estimate: "PT2H" }), { status, data } = await send(one, "PATCH", path, on);
    assert.deepEqual([status, data.timeEstimate.estimate, data.timeEstimate.type, data.estimate], [200, "PT2H", "AUTO", { estimate: "PT2H", type: "AUTO" }]);
    for (const [caller, body, parameter] of [[one, { timeEstimate: { active: false } }, "body.timeEstimate"], [local({ estimate: "PT2H" }, { estimate: "PT1H" }), on, "seed.tasks"],
        [local({ budgetEstimate: 100 }), { budgetEstimate: { active: true } }, "seed.tasks"], [one, { timeEstimate: { ...on.timeEstimate, resetOption: "MONTHLY" } }, "body.timeEstimate"]]) {
        const refused = await send(caller, "PATCH", path, body);
        assert.deepEqual([refused.status, refused.data.parameter], [501, parameter], JSON.stringify(body));
    }
    // The list of changes shows the same estimate as the read of the project.
    const changed = async () => {
        const { status: code, data: rows } = await send(one, "GET", "/entities/created?type=PROJECTS");
        return [code, rows.parameter ?? rows.find(row => row.id === id(4)).timeEstimate.estimate];
    };
    assert.deepEqual(await changed(), [200, "PT2H"]);
    assert.equal((await send(one, "POST", "/projects/" + id(4) + "/tasks", { name: "second", estimate: "PT1H" })).status, 201);
    assert.deepEqual([await changed(), (await send(one, "GET", "/projects/" + id(4))).status], [[501, "seed.tasks"], 501]);
});

test("a workspace without cost rates refuses a task's cost rate and stores its hourly rate", async () => {
    // capabilities-sweep-cost-rates-off-20261214011217437.json rows 756 and 757.
    const local = twin({ settings: { taskRateEnabled: true, isCostRateActive: false }, seed: { projects: [project(24, "open")], tasks: [task(65, 24, "one")] } });
    const path = "/projects/" + id(24) + "/tasks/" + id(65), put = (kind, amount) => send(local, "PUT", path + "/" + kind + "-rate", { amount });
    assert.deepEqual((await put("hourly", 110)).data.hourlyRate, { amount: 110, currency: "USD" });
    assert.deepEqual([(await put("cost", 100)).status, (await send(local, "GET", path)).data.costRate], [403, null]);
});

test("a workspace without cost rates refuses a project member's cost rate and stores the hourly rate", async () => {
    // capabilities-sweep-cost-rates-off-20261214011217437.json rows 761 and 762.
    for (const [isCostRateActive, status] of [[true, 200], [false, 403]]) {
        const local = twin({ settings: { isCostRateActive } });
        local.state.projects.push(project(24, "open", { memberships: [{ userId: local.userId, membershipStatus: "ACTIVE", hourlyRate: null, costRate: null }] }));
        const path = "/projects/" + id(24), put = (kind) => send(local, "PUT", path + "/users/" + local.userId + "/" + kind + "-rate", { amount: 125 });
        assert.equal((await put("hourly")).status, 200);
        const reply = await put("cost"), [member] = (await send(local, "GET", path)).data.memberships;
        assert.deepEqual([reply.status, member.hourlyRate.amount, member.costRate?.amount], [status, 125, status === 200 ? 125 : undefined], JSON.stringify(reply.data));
    }
});

test("without cost rates, every other write of a cost rate says that no recording shows it, and stores nothing", async () => {
    // The refusals above are recorded for a task and for a project member. No recording sends one of these five writes while cost rates are off.
    for (const [isCostRateActive, status] of [[true, 200], [false, 501]]) {
        const local = twin({ settings: { isCostRateActive } }), person = local.fixtures.otherUserId;
        local.state.projects.push(project(24, "open", { memberships: [{ userId: local.userId, membershipStatus: "ACTIVE", hourlyRate: null, costRate: null }] }));
        const before = structuredClone([local.workspace.costRate, local.workspace.memberships, local.state.projects]), costRate = { amount: 125 };
        for (const [method, path, body] of [["PUT", "/cost-rate", costRate], ["PUT", "/users/" + person + "/cost-rate", costRate],
            ["PUT", "/projects/" + id(24), { name: "open", isPublic: true, billable: true, costRate }],
            ["PATCH", "/projects/" + id(24) + "/memberships", { memberships: [{ userId: person, costRate }] }], ["POST", "/projects", { name: "new", isPublic: true, costRate }]]) {
            const reply = await send(local, method, path, body);
            assert.deepEqual([reply.status, reply.data.parameter], [method === "POST" && status === 200 ? 201 : status, status === 501 ? "settings.isCostRateActive" : undefined], method + " " + path);
        }
        if (status === 501) assert.deepEqual([local.workspace.costRate, local.workspace.memberships, local.state.projects], before);
        // A request without a cost rate does not ask for the setting.
        assert.equal((await send(local, "PUT", "/projects/" + id(24), { name: "open", isPublic: true, billable: true, hourlyRate: { amount: 110 } })).status, 200);
        assert.equal((await send(local, "PUT", "/users/" + person + "/hourly-rate", { amount: 110 })).status, 200);
    }
});

test("a caller who may not write tasks reads no taken name", async () => {
    // write-errors-*.json row 58 with onlyAdminsCreateTask on; the developer walk, row 606, with it off.
    const seed = { projects: [project(24, "open")], tasks: [task(65, 24, "taken")] };
    for (const [onlyAdminsCreateTask, status] of [[true, 403], [false, 400]]) {
        const local = twin({ settings: { onlyAdminsCreateTask }, seed });
        assert.equal((await send(local, "POST", "/projects/" + id(24) + "/tasks", { name: "taken" }, local.asRole("member"))).status, status);
    }
});

test("a project manager creates no task in a project that it does not manage once tasks are reserved", async () => {
    // Refused: capabilities-creation-20261213063218389.json row 16. In capabilities-sweep-member-tasks-off-20261214031741139.json
    // its own workspace read (row 51) shows onlyAdminsCreateTask false, and row 802 refuses the task all the same. Without the setting row 38 of capabilities-measure-20261213022107426.json is 201.
    const views = [[true, "ADMINS_AND_PROJECT_MANAGERS"], [true, "ADMINS"], [false, "ADMINS_AND_PROJECT_MANAGERS"], [false, "EVERYONE"]];
    const manager = { id: id(7), name: "Manager", email: "manager@example.invalid", status: "ACTIVE", roles: [{ role: "PROJECT_MANAGER", entities: [{ id: id(25) }] }] };
    for (const [onlyAdminsCreateTask, whoCanCreateTasks] of views) {
        const local = twin({ role: "project_manager", userId: id(7), settings: { onlyAdminsCreateTask, entityCreationPermissions: { whoCanCreateTasks } },
            seed: { users: [manager], projects: [project(24, "foreign"), project(25, "own")], tasks: [task(65, 24, "taken")] } });
        const create = (number, name) => send(local, "POST", "/projects/" + id(number) + "/tasks", { name }), free = whoCanCreateTasks === "EVERYONE", label = whoCanCreateTasks + " " + onlyAdminsCreateTask;
        assert.equal((await create(24, "new")).status, free ? 201 : 403, label);
        assert.equal((await create(24, "taken")).status, free ? 400 : 403, label);
        if (free) continue;
        const own = await create(25, "new");
        assert.equal(own.status, 501, label);
        assert.match(own.data.message, /project manager who manages the project and writes a task in this public project while whoCanCreateTasks is not EVERYONE/);
    }
});

test("the recorded refusals of project and task writes are repeated for each role", async () => {
    // spec/evidence/recordings/write-errors-<role>.json: a private project 7, an archived project 8 and an archived client 3 of another user.
    // Left out: the rate writes, and an empty body of a member list or template mark.
    const other = /-(cost|hourly)\.|\.(cost|hourly)\.|^project\.(memberships|template-flag)\.empty$/;
    const missing = new RegExp(id(2), "g");
    let compared = 0;
    for (const role of ["admin", "member", "team_manager"]) {
        const file = new URL("../../spec/evidence/recordings/write-errors-" + role.replace("_", "-") + ".json", import.meta.url);
        const { context, rows } = JSON.parse(readFileSync(file, "utf8"));
        const chosen = rows.filter(row => row.status >= 400 && row.path.includes("/projects") && !other.test(row.case)), named = name => chosen.find(row => row.case === name).request.body.name;
        const local = twin({ settings: context.workspaceSettings, seed: { clients: [{ id: id(3), name: "gone", archived: true }],
            projects: [project(7, named("project.create.duplicate"), { public: false }), project(8, "archived", { public: false, archived: true })],
            tasks: [task(50, 7, named("task.create.duplicate")), task(role === "admin" ? 11 : 10, 7, "other"), task(role === "admin" ? 12 : 11, 8, "last")] } });
        for (const { case: name, method, request, status, response } of chosen) {
            const { path, body } = JSON.parse(JSON.stringify(request).replace(missing, id(999)));
            const reply = await send(local, method, path.slice(("/workspaces/" + id(1)).length), body, local.asRole(role, { scope: { teamManagerCreation: false } }));
            assert.deepEqual([reply.status, reply.data?.message], [status, response?.message], role + " " + name);
            compared++;
        }
    }
    assert.equal(compared, 128);
});

test("a read of the tasks of a missing project gives an answer that Clockify gave", async () => {
    // Clockify changes its answer from one request to the next, also for a deleted project and for an ID that is no ID.
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-absent-projects.json", import.meta.url), "utf8"));
    const local = twin(), [create, remove, ...reads] = rows, { data: gone } = await send(local, "POST", "/projects", create.request.body);
    await send(local, "PUT", "/projects/" + gone.id, { archived: true });
    assert.equal((await send(local, "DELETE", "/projects/" + gone.id)).status, remove.status);
    const short = ({ status, code, message }) => [status, code, message].join(" "), cases = Map.groupBy(reads, row => row.case);
    assert.equal(cases.size, 8);
    for (const [name, repeats] of cases) {
        const path = repeats[0].request.path.replace(/^.*?(?=\/projects)/, "").replace(create.response.id, gone.id);
        const { status, data } = await send(local, "GET", path), recorded = repeats.map(row => short({ status: row.status, ...row.response }));
        assert.ok(recorded.includes(short({ status, ...data })), `${name}: ${short({ status, ...data })} is none of ${[...new Set(recorded)].join(", ")}`);
    }
});

test("a request in a form that no recording has answers 501 and stores nothing", async () => {
    const local = twin({ seed: { clients: [{ id: id(1), name: "client", archived: false }, { id: id(2), name: "gone", archived: true }],
        projects: [project(4, "model", { workspaceId: "000000000000000000000001", template: true, isPublic: true }), project(5, "held", { clientId: id(1) }),
            project(6, "spent", { archived: true })], tasks: [task(8, 5, "planned", { status: "DONE" })] } });
    local.state.expenses.push({ id: id(51), projectId: id(6), userId: local.userId, total: 1200 });
    local.state.assignments.push({ id: id(52), projectId: id(5), taskId: id(8), userId: local.userId });
    const stored = () => structuredClone([local.state.projects, local.state.tasks, local.state.templates ?? []]), before = stored(), name = "new one";
    const cases = [
        ["POST", "/projects", { name, isPublic: true, billable: 1 }], ["POST", "/projects", { name, isPublic: 1 }],
        ["POST", "/projects", { name, isPublic: true, estimate: { type: "AUTO", estimate: "PT1H" } }],
        ["POST", "/projects", { name, isPublic: true, estimate: { type: "MANUAL", estimate: "1h" } }],
        ["POST", "/projects", { name, isPublic: true, memberships: [{ userId: id(999) }] }],
        ...["two\u2007words", "two\u0007words", "two\twords", " two"].map(task => ["POST", "/projects", { name, isPublic: true, tasks: [{ name: task }] }]),
        ["POST", "/projects", { name, isPublic: true, memberships: [{ userId: local.userId, hourlyRate: { amount: 1 } }] }],
        ["POST", "/projects", { name, isPublic: true, hourlyRate: { amount: 1, currency: "EUR" } }],
        ["PUT", "/projects/" + id(5), { name, memberships: [] }], ["PUT", "/projects/" + id(5), { name, note: 5 }],
        ["POST", "/projects/" + id(5) + "/tasks", { name, assigneeIds: id(9) }], ["POST", "/projects/" + id(5) + "/tasks", { name, estimate: "1h" }],
        ["POST", "/projects/" + id(5) + "/tasks", { name, budgetEstimate: 1.5 }],
        ["POST", "/projects/from-template", { name, templateProjectId: id(4), isPublic: 1 }],
        ["POST", "/projects/from-template", { name, templateProjectId: id(4), color: true }],
        ["POST", "/projects/from-template", { name, templateProjectId: id(4), clientId: id(2) }],
        ["DELETE", "/projects/" + id(6)], ["DELETE", "/projects/" + id(5) + "/tasks/" + id(8)],
    ];
    for (const [method, path, body] of cases) {
        assert.equal((await send(local, method, path, body)).status, 501, method + " " + path + " " + JSON.stringify(body));
        assert.deepEqual(stored(), before, method + " " + path + " " + JSON.stringify(body));
    }
    // live-project-writes.json rows 165 and 166.
    for (const [clientId, message] of [[id(1), "held project for client client already exists."], [id(999), "Client doesn't belong to Workspace"]]) {
        const { status, data } = await send(local, "POST", "/projects/from-template", { name: "held", templateProjectId: id(4), clientId });
        assert.deepEqual([status, data, stored()], [400, { code: 501, message }, before]);
    }
});

test("a project keeps its own client when somebody archives the client, and takes no other archived one", async () => {
    // Measured 2026-12-23 on developer.clockify.me: 200 with the own archived client, also together with archived, and 200 without a client.
    const clients = [3, 4].map(number => ({ id: id(number), name: "client " + number, archived: true })), path = "/projects/" + id(20);
    const local = twin({ seed: { clients, projects: [project(20, "one", { clientId: id(3) })] } });
    for (const body of [{ name: "two", clientId: id(3) }, { name: "two", clientId: id(3), archived: true }, { name: "three" }]) {
        const { status, data } = await send(local, "PUT", path, body);
        assert.deepEqual([status, data.name, data.clientId, data.archived], [200, body.name, id(3), body.archived ?? data.archived], JSON.stringify(body));
    }
    assert.deepEqual(await send(local, "PUT", path, { name: "four", clientId: id(4) }), { status: 400, data: { code: 501, message: "Can't set archived client." } });
    assert.equal((await send(local, "GET", path)).data.name, "three");
});

test("projects by client stand without regard to capital letters, first those without a client", async () => {
    // Measured 2026-12-23 on developer.clockify.me with the clients a, b, C and D.
    const clients = ["b", "D", "a", "C"].map((name, at) => ({ id: id(30 + at), name, archived: false }));
    const local = twin({ seed: { clients, projects: [...clients.map(({ id: clientId, name }, at) => project(20 + at, "zz " + name, { clientId })), project(24, "zz alone")] } });
    const names = async order => (await send(local, "GET", "/projects?name=zz&sort-column=CLIENT_NAME&sort-order=" + order)).data.map(({ name }) => name);
    const rising = ["zz alone", "zz a", "zz b", "zz C", "zz D"];
    assert.deepEqual([await names("ASCENDING"), await names("DESCENDING")], [rising, rising.toReversed()]);
});

test("a rate of a project that starts in the future is refused and stores nothing", async () => {
    // Measured 2026-12-23 on developer.clockify.me: PUT and POST, each with the billing and the cost rate.
    const local = twin({ decisions: "recorded", seed: { projects: [project(20, "one", { hourlyRate: usd(1000) })] } }), before = structuredClone(local.state.projects);
    const later = new Date(local.now() + 86_400_000).toISOString().replace(/\.\d+Z/, "Z"), now = new Date(local.now()).toISOString().replace(/\.\d+Z/, "Z");
    for (const key of ["hourlyRate", "costRate"]) for (const [method, path, name] of [["PUT", "/projects/" + id(20), "one"], ["POST", "/projects", "new"]]) {
        const { status, data } = await send(local, method, path, { name, [key]: { amount: 5000, since: later } });
        assert.deepEqual([status, data.code], [400, 501], method + " " + key);
        assert.match(data.message, /^You entered invalid value for field : \[since\]\..* can't be in future\./);
    }
    assert.deepEqual(local.state.projects, before);
    assert.equal((await send(local, "PUT", "/projects/" + id(20), { name: "one", hourlyRate: { amount: 5000, since: now } })).data.hourlyRate.amount, 5000);
});

test("an estimate of a project that Clockify cannot read is refused and stores nothing", async () => {
    const local = createClockifyEmulator({ rateLimit: false }), before = structuredClone(local.state.projects), path = `/projects/${local.fixtures.projects.public.id}/estimate`;
    const active = (key, estimate, more) => send(local, "PATCH", path, { [key]: { active: true, type: "MANUAL", estimate, ...more } });
    // Measured 2026-12-23 on developer.clockify.me: "8h" and "08:00", and the budgets "abc" and "100000".
    const noDuration = "JSON parse error: Cannot construct instance of `TimeEstimateRequest`, problem: Text cannot be parsed to a Duration";
    for (const [estimate, more] of [["8h"], ["08:00"], ["8"], ["8h", { type: "AUTO" }], ["8h", { active: false }]]) {
        assert.deepEqual(await active("timeEstimate", estimate, more), { status: 400, data: { code: 3002, message: noDuration } }, estimate);
    }
    assert.deepEqual(await active("budgetEstimate", "abc"), { status: 400,
        data: { code: 3002, message: 'JSON parse error: Cannot deserialize value of type `long` from String "abc": not a valid `long` value' } });
    // Java may read these, and no recording has them.
    for (const [key, estimates] of [["timeEstimate", ["PT8H ", "pt8h", 28_800, "P1D", ""]], ["budgetEstimate", ["1,000", "", true]]]) for (const estimate of estimates) {
        const { status, data } = await active(key, estimate);
        assert.deepEqual([status, data.parameter], [501, `body.${key}.estimate`], JSON.stringify(estimate));
    }
    assert.deepEqual(local.state.projects, before);
    assert.equal((await active("timeEstimate", "PT8H")).data.timeEstimate.estimate, "PT8H");
    const { timeEstimate, budgetEstimate } = (await active("budgetEstimate", "100000")).data;
    assert.deepEqual([timeEstimate.active, timeEstimate.estimate, budgetEstimate.active, budgetEstimate.estimate], [false, "PT8H", true, 100_000]);
});
