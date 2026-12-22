import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { roleMatrix } from "../fixtures.mjs";
import { createMockClockifyServer, MOCK_ROLE_FIXTURES } from "../mock-clockify-server.mjs";
import { entriesInListWindow } from "../report-rows.mjs";

const recording = name => JSON.parse(readFileSync(new URL(`../../spec/evidence/recordings/${name}.json`, import.meta.url), "utf8"));
const answer = (rows, name) => rows.find(row => row.case === name);
const start = day => ({ start: day + ":00Z", end: day + ":30Z", duration: "PT30S", timeZone: "Etc/UTC" });

/** A twin whose owner is in Belgrade and has the given entries, and one who asks for a user's list. */
function twin(entries, role = "owner", options = {}) {
    const local = createClockifyEmulator({ rateLimit: false, ...options, seed: {
        clients: [{ id: "client", name: "Client", archived: false }],
        projects: [{ id: "p", name: "Project", color: "#039BE5", clientId: "client", public: true, archived: false, billable: true, template: false, note: "Note",
            memberships: [], hourlyRate: { amount: 0, currency: "USD" } }, { id: "other", name: "Other", public: true, archived: false, billable: true, template: false }],
        tasks: [{ id: "task", name: "Task", projectId: "p", status: "ACTIVE", assigneeIds: [], billable: true, budgetEstimate: 0 }],
        tags: [{ id: "x", name: "One" }, { id: "y", name: "Two" }],
        entries: entries.map(({ id, at, ...more }) => ({ id, description: "Work", projectId: "p", taskId: null, tagIds: null, billable: false, timeInterval: start(at), ...more })),
    } });
    // The default seed has an entry of its own.
    local.state.entries.splice(0, Infinity, ...local.state.entries.filter(row => entries.some(({ id }) => id === row.id)));
    const zone = (id, timeZone) => { const user = local.state.users.find(row => row.id === id); user.settings = { ...user.settings, timeZone }; };
    zone(local.userId, "Europe/Belgrade");
    let caller = role === "owner" ? local : local.asRole(role);
    if (caller !== local) zone(caller.userId, "Etc/UTC");
    const list = async (query, user = local.userId) => {
        const response = await caller.fetch("/workspaces/" + local.workspaceId + "/user/" + user + "/time-entries?" + new URLSearchParams(query));
        return { status: response.status, lastPage: response.headers.get("Last-Page"), body: await response.json() };
    };
    const read = async (id, query) => {
        const response = await caller.fetch("/workspaces/" + local.workspaceId + "/time-entries/" + id + "?" + new URLSearchParams(query));
        return { status: response.status, body: await response.json() };
    };
    const rebind = () => { caller = local.asUser(caller.userId, { settings: local.settings }); };
    return { local, caller, list, read, rebind, ids: async query => (await list(query)).body.map(row => row.id) };
}

test("a page size up to 5000 is answered on the lists that accept it, and refused above their own maximum", async () => {
    const { local, list } = twin([{ id: "one", at: "2024-03-04T08:00" }]);
    for (const size of ["201", "5000"]) assert.equal((await list({ "page-size": size })).status, 200, size);
    assert.equal((await list({ "page-size": "5001" })).status, 400);
    const status = async tail => (await local.fetch("/workspaces/" + local.workspaceId + tail)).status;
    assert.equal(await status("/tags?page-size=5000"), 200);
    assert.equal(await status("/time-off/policies?page-size=201"), 400);
});

test("a time bound in another form gets the recorded refusal, and an empty bound is no bound", async () => {
    const rows = [...recording("probe-entry-list").rows, ...recording("probe-entry-list-bounds").rows];
    const { list } = twin([{ id: "one", at: "2024-03-04T08:00" }]);
    for (const name of ["bound-basic-offset-start", "bound-basic-offset-end", "bound-hour-offset", "bound-no-seconds", "bound-no-zone", "bound-date-only",
        "bound-word", "week-before-malformed", "week-malformed-start"]) {
        const { request, status, response } = answer(rows, name);
        const { "description": _description, ...query } = request.query;
        const local = await list(query);
        assert.deepEqual([local.status, local.body], [status, response], name);
        assert.equal(status, 400, name);
    }
    assert.equal((await list({ start: "", end: "2024-03-05T00:00:00Z" })).body.length, 1);
    // The calendar has no such day. No recording shows Clockify's answer.
    assert.equal((await list({ start: "2024-02-30T00:00:00Z" })).status, 501);
});

test("page 0 is a full page, and a page that is no number, a page size of 0 and an unknown person are refused as recorded", async () => {
    // live-other-entries.json rows 48 to 57. The reply to page 0 held 50 entries, and it was not the last page.
    const entries = [{ id: "one", at: "2024-03-04T08:00" }, { id: "two", at: "2024-03-04T09:00" }];
    for (const { case: name, role, request, status, response, headers } of recording("live-other-entries").rows.slice(48, 58)) {
        const { caller, list } = twin(entries, role), unknown = name === "other.list.never", label = name + " " + role;
        const reply = await list({ ...request.query, ...(status === 200 && { "page-size": 1 }) }, unknown ? "f".repeat(24) : name.endsWith(".own") ? caller.userId : undefined);
        assert.equal(reply.status, status, label);
        if (status !== 200) assert.deepEqual(reply.body, response, label);
        else if (name.endsWith(".other")) assert.deepEqual([reply.body.map(row => row.id), reply.lastPage], [["two"], headers["last-page"]], label);
    }
    // developer-walk-001-20261221210901542.json rows 1019 and 817 have the same status for the owner and an admin.
    for (const role of ["owner", "admin"]) assert.deepEqual((await twin(entries, role).list({ "page-size": 0 })).body.message, "Page size must be a positive value");
    // live-project-details.json rows 80 to 94: page -1 is the first page, and each role gets the same refusal of an unknown person.
    assert.deepEqual((await twin(entries).list({ page: -1, "page-size": 1 })).body.map(row => row.id), ["two"]);
    for (const role of ["owner", "admin", "team_manager"]) {
        const { status, body } = await twin(entries, role).list({}, "f".repeat(24));
        assert.deepEqual([status, body], [400, { code: 501, message: "User doesn't belong to Workspace" }], role);
    }
});

test("tags sent more than once list the entries that have every tag", async () => {
    // developer-walk-001-20261221210901542.json: row 262 lists the entry with both tags, and row 91 none of the four that have one of them.
    const { ids } = twin([{ id: "x", at: "2024-03-04T08:00", tagIds: ["x"] }, { id: "both", at: "2024-03-04T09:00", tagIds: ["x", "y"] }, { id: "none", at: "2024-03-04T10:00" }]);
    assert.deepEqual(await ids([["tags", "x"], ["tags", "y"]]), ["both"]);
    assert.deepEqual(await ids([["tags", "y"], ["tags", "x"]]), ["both"]);
    assert.deepEqual(await ids([["tags", "x"]]), ["both", "x"]);
});

test("of entries with the same start the last created one comes first, on each page and after an update", async () => {
    const { local, ids } = twin(["a", "b", "c"].map(id => ({ id, at: "2024-03-04T08:00" })));
    assert.deepEqual(await ids({}), ["c", "b", "a"]);
    assert.deepEqual(await ids({ page: 2, "page-size": 1 }), ["b"]);
    local.state.entries.find(row => row.id === "a").description = "Changed";
    assert.deepEqual(await ids({}), ["c", "b", "a"]);
});

test("in one second an entry with .000Z stands like one with Z, and the order of two with parts of the second is called inferred", async () => {
    const at = "2024-03-04T08:00", timed = (id, part) => ({ id, at, timeInterval: { start: at + ":00" + part + "Z", end: at + ":30Z", duration: "PT30S", timeZone: "Etc/UTC" } });
    const listed = async entries => {
        const { local, ids } = twin(entries), order = await ids({});
        const reply = await local.fetch("/workspaces/" + local.workspaceId + "/user/" + local.userId + "/time-entries");
        return [order, reply.headers.get("X-Clockify-Emulator-Evidence") === "inferred"];
    };
    assert.deepEqual(await listed([timed("a", ""), timed("b", ".000"), timed("c", "")]), [["c", "b", "a"], false]);
    // live-time-forms.json row 66: the entry with parts was made last.
    assert.deepEqual(await listed([timed("a", ""), timed("b", ".123456789")]), [["a", "b"], false]);
    assert.deepEqual(await listed([timed("a", ".750"), timed("b", ".123456789")]), [["a", "b"], true]);
});

test("get-week-before lists the 168 hours before an instant, read in the caller's zone, and drops the other filters", async () => {
    const days = ["03-06T10:50", "03-06T11:00", "03-06T12:00", "03-13T10:50", "03-13T11:00", "03-13T12:00", "03-27T09:30", "03-27T10:30", "04-03T09:30", "04-03T10:30"];
    const entries = days.map(day => ({ id: day, at: "2024-" + day }));
    const week = { "get-week-before": "2024-03-13T12:00:00Z" };
    const owner = twin(entries), member = twin(entries, "member");
    // 12:00 in Belgrade is 11:00Z.
    const expected = ["03-13T10:50", "03-06T12:00", "03-06T11:00"];
    assert.deepEqual(await owner.ids(week), expected);
    assert.deepEqual(await member.ids(week), ["03-13T11:00", "03-13T10:50", "03-06T12:00"]);
    assert.deepEqual(await owner.ids({ ...week, project: "other", description: "nothing", start: "2024-03-12T00:00:00Z", "task-required": true }), expected);
    assert.deepEqual(await owner.ids({ "get-week-before": "", start: "2024-03-06T00:00:00Z", end: "2024-03-07T00:00:00Z" }), []);
    // Clocks changed on 31 March: the window keeps its 168 hours.
    assert.deepEqual(await owner.ids({ "get-week-before": "2024-04-03T12:00:00Z" }), ["04-03T09:30", "03-27T10:30"]);
    const page = await owner.list({ ...week, page: 2, "page-size": 2 });
    assert.deepEqual([page.body.map(row => row.id), page.lastPage], [expected.slice(0, 2), "false"], "the page number has no effect");
});

test("hydrated=true replaces the IDs by records, in the detail that Clockify gives each caller", async () => {
    const { rows } = recording("probe-entry-list-hydrated");
    const nulls = record => record && Object.keys(record).filter(key => record[key] === null).sort();
    const entries = [{ id: "bare", at: "2024-03-04T08:00" }, { id: "full", at: "2024-03-04T10:00", taskId: "task", tagIds: ["x"] }];
    for (const [role, name] of [["owner", "owner-lists-member"], ["admin", "admin-lists-member"], ["team_manager", "team-manager-lists-member"], ["member", "member-lists-owner"]]) {
        const live = answer(rows, "hydrated-" + name).response[0];
        const { list } = twin(entries, role);
        const { status, body: [full, bare] } = await list({ hydrated: "true" });
        assert.equal(status, 200);
        assert.deepEqual(Object.keys(full).filter(key => !(key in live)), [], role + " gets no field that Clockify does not send");
        assert.deepEqual(full.tags.map(tag => tag.name), ["One"]);
        assert.deepEqual([full.task.name, full.project.name, full.project.clientName], ["Task", "Project", "Client"]);
        assert.equal(full.user === null, live.user === null, role);
        // Each field that the twin holds is hidden from the caller exactly when Clockify hides it.
        for (const key of ["project", "task"]) {
            const held = nulls(live[key]).filter(field => field in full[key]);
            assert.deepEqual(nulls(full[key]), held, role + " " + key);
        }
        assert.deepEqual([bare.task, bare.tags, bare.tagIds], [null, [], []]);
    }
    const own = twin(entries.map(entry => ({ ...entry })), "member");
    for (const entry of own.local.state.entries) entry.userId = own.caller.userId;
    delete own.local.state.users.find(row => row.id === own.caller.userId).customFields;
    const { body: [mine] } = await own.list({ hydrated: "true" }, own.caller.userId);
    assert.equal(mine.user.id, own.caller.userId);
    assert.deepEqual([mine.task.status, mine.task.budgetEstimate, mine.project.note, mine.project.duration], ["ACTIVE", null, "Note", "PT0S"]);
    const live = answer(rows, "hydrated-member-lists-itself").response[0];
    assert.deepEqual([mine.kiosk, mine.user.memberships], [live.kiosk, live.user.memberships]);
    assert.deepEqual([mine.kiosk, mine.user.memberships, mine.user.customFields], [null, [], []]);
});

test("hydrated=true on one entry gives the row of the hydrated list, with every field of its project and its task", async () => {
    // Each read of one entry and the list after it, by the caller and whose entry it is.
    const { rows } = recording("live-other-entries"), entries = [{ id: "one", at: "2016-06-07T08:00", taskId: "task", tagIds: ["x"], billable: true }];
    for (const [one, all, role, owner] of [[9, 10, "owner", "own"], [13, 14, "admin", "own"], [17, 18, "team_manager", "own"], [21, 22, "member", "own"],
        [24, 26, "team_manager", "owner"], [28, 30, "team_manager", "member"], [32, 34, "member", "owner"], [36, 38, "member", "team_manager"]]) {
        const live = rows[one].response, { local, caller, list, read } = twin(entries, role), at = "live-other-entries.json row " + one;
        assert.deepEqual(rows[all].response.find(row => row.id === live.id), live, at);
        const { userId } = owner === "own" ? caller : owner === "owner" ? local : local.asRole(owner);
        local.state.entries[0].userId = userId;
        const { status, body: [listed] } = await list({ hydrated: "true" }, userId), single = await read("one", { hydrated: "true" });
        assert.deepEqual([status, single.status], [200, 200], at + " " + JSON.stringify(single.body));
        assert.deepEqual(single.body, listed, at);
        for (const part of ["project", "task"]) {
            const fields = record => Object.entries(record).map(([key, value]) => key + (value === null ? " null" : "")).sort();
            assert.deepEqual(fields(listed[part]), fields(live[part]), at + " " + part);
        }
        // The task shows the time of all its entries, and the project none. The entry of the test takes 30 seconds.
        assert.deepEqual([listed.task.duration, listed.project.duration, live.project.duration], owner === "own" ? ["PT30S", "PT0S", "PT0S"] : [null, null, null], at);
    }
});

test("a hydrated entry that no recording covers is refused, and the refusal says why", async () => {
    const entries = [{ id: "one", at: "2024-03-04T08:00", taskId: "task", tagIds: ["x"] }];
    const refusal = async (role, change = () => {}, ofCaller = false, options = {}) => {
        const { local, caller, list, rebind } = twin(entries, role, options);
        if (ofCaller) local.state.entries[0].userId = caller.userId;
        change(local, caller);
        if (role !== "owner") rebind();
        const { status, body } = await list({ hydrated: "true" }, local.state.entries[0].userId);
        assert.equal((await list({}, local.state.entries[0].userId)).status, 200, "the plain list is answered");
        return [status, body.parameter];
    };
    assert.deepEqual(await refusal("project_manager"), [501, "role"]);
    assert.deepEqual(await refusal("project_manager", undefined, true), [501, "role"]);
    assert.deepEqual(await refusal("team_manager", (local, caller) => {
        const role = local.state.users.find(row => row.id === caller.userId).roles.find(item => item.role === "TEAM_MANAGER");
        role.entities = [{ id: local.userId }];
    }, false, { decisions: "model" }), [501, "seed.users"]);
    assert.deepEqual(await refusal("owner", local => { local.state.tags.splice(0); }), [501, "seed.tags"]);
    const { read } = twin(entries), asked = async query => { const { status, body } = await read("one", query); return [status, body.parameter]; };
    assert.deepEqual([await asked({ hydrated: "yes" }), await asked({ hydrated: "false" }), await asked({ page: "1" })],
        [[501, "query.hydrated"], [200, undefined], [501, "query.page"]]);
});

test("a week whose instant has no reading names get-week-before", () => {
    const [reason, parameter] = entriesInListWindow([], { "get-week-before": "no instant" }, "Etc/UTC").refused;
    assert.deepEqual([reason, parameter], ["The twin reads a time bound only when it is an instant.", "query.get-week-before"]);
});

test("the mock server lists entries with the same start in the recorded order too", async (t) => {
    const { rows } = recording("probe-entry-list");
    const names = ["s1", "s2", "s3", "s4"], sameStart = new Map(names.map(name => [answer(rows, "same-start.need." + name).response.id, name]));
    const live = answer(rows, "same-start").response.map(row => sameStart.get(row.id)).filter(Boolean);
    const mock = createMockClockifyServer({ roleProfile: { role: "owner", matrix: roleMatrix } });
    t.after(() => mock.close());
    const base = await mock.listen() + "/workspaces/" + mock.workspaceId;
    for (const description of names) {
        const response = await fetch(base + "/time-entries", { method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ description, projectId: MOCK_ROLE_FIXTURES.projects.public.id, start: "2024-03-04T08:00:00Z", end: "2024-03-04T08:30:00Z" }) });
        assert.equal(response.status, 201);
    }
    const response = await fetch(base + "/user/" + mock.userId + "/time-entries?page-size=50");
    assert.deepEqual((await response.json()).map(row => row.description).filter(text => names.includes(text)), live);
});
