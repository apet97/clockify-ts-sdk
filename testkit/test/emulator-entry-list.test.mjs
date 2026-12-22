import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

const recording = name => JSON.parse(readFileSync(new URL(`../../spec/evidence/recordings/${name}.json`, import.meta.url), "utf8"));
const answer = (rows, name) => rows.find(row => row.case === name);
const start = day => ({ start: day + ":00Z", end: day + ":30Z", duration: "PT30S", timeZone: "Etc/UTC" });

/** A twin whose owner is in Belgrade and has the given entries, and one who asks for a user's list. */
function twin(entries, role = "owner") {
    const local = createClockifyEmulator({ rateLimit: false, seed: {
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
    const caller = role === "owner" ? local : local.asRole(role);
    if (caller !== local) zone(caller.userId, "Etc/UTC");
    const list = async (query, user = local.userId) => {
        const response = await caller.fetch("/workspaces/" + local.workspaceId + "/user/" + user + "/time-entries?" + new URLSearchParams(query));
        return { status: response.status, lastPage: response.headers.get("Last-Page"), body: await response.json() };
    };
    return { local, caller, list, ids: async query => (await list(query)).body.map(row => row.id) };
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

test("tags sent more than once list the entries that have every tag", async () => {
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
    const { body: [mine] } = await own.list({ hydrated: "true" }, own.caller.userId);
    assert.equal(mine.user.id, own.caller.userId);
    assert.deepEqual([mine.task.status, mine.task.budgetEstimate, mine.project.note, mine.project.duration], ["ACTIVE", null, "Note", "PT0S"]);
});
