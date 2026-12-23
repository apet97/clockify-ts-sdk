import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { createClockifyEmulator, emulatorSettings, predictClockifyRequest } from "../emulator.mjs";
import { createClock, replica } from "../emulator-time.mjs";

const capture = "spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json";
const modern = existsSync(new URL("../../" + capture, import.meta.url));
const url = e => "/workspaces/" + e.workspaceId;
const body = JSON.stringify({
    description: "Review", billable: false, start: "2026-12-01T08:00:00Z", end: "2026-12-01T08:00:30Z",
});

test("two local callers share records and time, with separate roles, settings and request budgets", async () => {
    const e = createClockifyEmulator({ rateLimit: { limit: 1, windowMs: 1000 } });
    const memberId = e.fixtures.otherUserId;
    const member = e.asUser(memberId, { settings: e.settings });
    assert.equal(member.role, "member");
    const path = url(e) + "/time-entries";
    const get = await member.fetch(path, { method: "POST", body });
    assert.equal(get.status, 201);
    const entry = await get.json();
    assert.equal(entry.userId, memberId);
    assert.equal((await e.fetch(path + "/" + entry.id)).status, 200);
    const fresh = e.asUser(memberId, { settings: structuredClone(e.settings) });
    assert.equal((await fresh.fetch(path, { method: "POST", body })).status, 429);
    assert.equal((await member.fetch(path, { method: "POST", body })).status, 429);
    assert.equal(e.state.entries.filter(r => r.description === "Review").length, 1);
    assert.deepEqual(e.requests.map(r => r.role), ["member", "owner", "member", "member"]);
    await e.advance(1000);
    const revised = { ...e.settings, forceDescription: true };
    const edited = e.asUser(memberId, { settings: revised });
    const route = url(e);
    const stale = await member.fetch(route);
    assert.equal(stale.headers.get("X-Clockify-Emulator"), "unknown");
    const updated = await edited.fetch(route);
    if (!modern) {
        assert.equal(updated.status, 501);
        assert.equal((await updated.json()).code, "emulator_unknown");
    } else {
        assert.equal(updated.status, 200);
        assert.equal((await updated.json()).workspaceSettings.forceDescription, true);
    }
    assert.equal((await (await e.fetch(route)).json()).workspaceSettings.forceDescription, e.settings.forceDescription);
});

test("time for another user requires an active target in the local workspace", async () => {
    const e = createClockifyEmulator();
    const id = e.fixtures.otherUserId;
    const user = e.state.users.find(row => row.id === id);
    const path = url(e) + "/user/" + id + "/time-entries";
    const original = structuredClone(e.state.entries);
    const assignment = { membershipType: "WORKSPACE", targetId: e.workspaceId, userId: id };
    for (const state of [
        { status: "DELETED" },
        { status: "ACTIVE", memberships: [{ ...assignment, membershipStatus: "INACTIVE" }] },
        { status: "ACTIVE", memberships: [{ ...assignment, membershipStatus: "ACTIVE", userId: e.userId }] },
    ]) {
        Object.assign(user, state);
        const response = await e.fetch(path, { method: "POST", body });
        assert.equal(response.status, 501);
        assert.deepEqual(e.state.entries, original);
    }
    user.memberships = [{ ...assignment, membershipStatus: "ACTIVE" }];
    const saved = await e.fetch(path, { method: "POST", body });
    assert.equal(saved.status, 201);
    assert.equal((await saved.json()).userId, id);
});

test("only a known active assignment can drive a second caller, even when the roster changes", async () => {
    const e = createClockifyEmulator();
    const id = e.fixtures.otherUserId;
    const user = e.state.users.find(u => u.id === id);
    const opts = { settings: e.settings };
    assert.throws(() => e.asUser("absent", opts), /active/);
    assert.throws(() => e.asUser(id, {}), /settings/);
    const member = e.asUser(id, opts);
    user.roles = [{ role: "WORKSPACE_ADMIN" }, { role: "PROJECT_MANAGER" }];
    assert.throws(() => e.asUser(id, opts), /active/);
    assert.equal((await member.fetch(url(e) + "/time-entries", { method: "POST", body })).status, 501);
    assert.equal(e.state.entries.some(r => r.description === "Review"), false);
    user.roles = [{ role: "TEAM_MANAGER", workspaceId: "another" }];
    assert.throws(() => e.asUser(id, opts), /active/);
    user.roles = [{ role: "TEAM_MANAGER" }];
    const manager = e.asUser(id, opts);
    assert.equal(manager.role, "team_manager");
    user.status = "INACTIVE";
    assert.equal((await manager.fetch(url(e))).status, 501);
    assert.throws(() => e.asUser(id, opts), /active/);
});

test("workspace membership can veto a local caller even while the account remains active", async () => {
    const e = createClockifyEmulator();
    const user = e.state.users.find(row => row.id === e.fixtures.otherUserId);
    const binding = {
        userId: user.id, membershipType: "WORKSPACE", targetId: e.workspaceId, membershipStatus: "ACTIVE",
    };
    const tags = url(e) + "/tags";
    user.memberships = [binding, { ...binding, membershipType: "PROJECT", membershipStatus: "INACTIVE" }];
    const bind = () => e.asUser(user.id, { settings: e.settings });
    const caller = bind();
    assert.equal((await caller.fetch(tags)).status, 200);
    const initial = structuredClone(e.state.tags);
    for (const memberships of [
        [{ ...binding, membershipStatus: "INACTIVE" }], [binding, binding],
        [{ ...binding, userId: e.userId }], [{ ...binding, membershipStatus: "PENDING" }],
    ]) {
        user.memberships = memberships;
        assert.throws(bind, /active/);
        const attempt = await caller.fetch(tags, { method: "POST", body: JSON.stringify({ name: "Later" }) });
        assert.equal(attempt.headers.get("X-Clockify-Emulator"), "unknown");
        assert.deepEqual(e.state.tags, initial);
    }
    const primary = e.state.users.find(row => row.id === e.userId);
    primary.memberships = [{ ...binding, userId: primary.id, membershipStatus: "INACTIVE" }];
    assert.equal((await e.fetch(tags)).status, 501);
    assert.equal(predictClockifyRequest({ method: "GET", path: tags }, {
        workspaceId: e.workspaceId, role: e.role, userId: e.userId, settings: e.settings, seed: e.state,
    }).http, null);
});

test("the primary actor cannot outrank a seeded role or write after deactivation", async () => {
    const id = "primary";
    const user = { id, name: "Primary", status: "ACTIVE", roles: [] };
    for (const override of [{}, { roles: undefined }, { roles: [{ role: "TEAM_MANAGER" }] }]) {
        assert.throws(() => createClockifyEmulator({
            role: "owner", userId: id, seed: { users: [{ ...user, ...override }] },
        }), /primary caller/);
    }
    const e = createClockifyEmulator({ rateLimit: { limit: 1, windowMs: 1000 } });
    const path = url(e) + "/tags";
    const actor = e.state.users.find(row => row.id === e.userId);
    const tags = structuredClone(e.state.tags);
    actor.status = "INACTIVE";
    const create = () => e.fetch(path, { method: "POST", body: JSON.stringify({ name: "Deferred" }) });
    assert.equal((await create()).status, 501);
    assert.deepEqual(e.state.tags, tags);
    assert.equal(predictClockifyRequest({ method: "GET", path }, {
        workspaceId: e.workspaceId, role: e.role, userId: e.userId, settings: e.settings, seed: e.state,
    }).http, null);
    actor.status = "ACTIVE";
    assert.equal((await create()).status, 201);
    assert.equal((await e.fetch(path)).status, 429);
});

test("an owner binding requires a unique owner even with a non-owner primary", async () => {
    const users = ["one", "two"].map(id => ({
        id, name: id, status: "ACTIVE", roles: [{ role: "WORKSPACE_OWN" }, { role: "WORKSPACE_ADMIN" }],
    }));
    const e = createClockifyEmulator({ role: "member", seed: { users } });
    const bind = id => e.asUser(id, { settings: e.settings });
    for (const { id } of users) assert.throws(() => bind(id), /active/);
    const other = e.state.users.find(row => row.id === "two");
    other.status = "INACTIVE";
    const owner = bind("one");
    assert.equal((await owner.fetch(url(e) + "/webhooks")).status, 200);
    other.status = "ACTIVE";
    assert.equal((await owner.fetch(url(e) + "/webhooks")).status, 501);
});

test("a changed team assignment requires rebinding and preserves the caller's quota", async () => {
    const e = createClockifyEmulator({ rateLimit: { limit: 1, windowMs: 1000 } });
    const user = e.state.users.find(row => row.id === e.fixtures.otherUserId);
    user.roles = [{ role: "TEAM_MANAGER", entities: [{ id: e.userId }] }];
    const bind = () => e.asUser(user.id, { settings: e.settings });
    const first = bind();
    assert.equal((await first.fetch(url(e))).status, 200);
    user.roles[0].entities = [];
    assert.equal((await first.fetch(url(e))).status, 501);
    const next = bind();
    assert.equal((await next.fetch(url(e))).status, 429);
    await e.advance(1000);
    assert.equal((await next.fetch(url(e))).status, 200);
    assert.equal((await first.fetch(url(e))).status, 501);
});

test("a compact primary caller never opts another caller's raw settings into replay", async () => {
    const recordedSettings = "0.11";
    const settings = emulatorSettings({ recordedSettings });
    const e = createClockifyEmulator({ recordedSettings });
    const id = e.fixtures.otherUserId, path = url(e) + "/projects";
    const raw = e.asUser(id, { settings });
    assert.equal((await raw.fetch(path)).status, modern ? 501 : 200);
    const replay = e.asUser(id, { settings, recordedSettings });
    assert.equal((await replay.fetch(path)).status, 200);
    assert.equal((await raw.fetch(path)).status, 501);
    assert.throws(() => e.asUser(id, { settings, recordedSettings: "future" }), /recording format/);
});

test("a manager's relationship cannot grant access to a second target or contradict direct assignments", async () => {
    const id = "second-member";
    const e = createClockifyEmulator({
        role: "team_manager", settings: { ...emulatorSettings(), canManagerEditUsersTime: true },
        seed: { users: [{ id, name: "Second", status: "ACTIVE", roles: [] }] },
    });
    const target = e.fixtures.otherUserId;
    const path = user => url(e) + "/user/" + user + "/time-entries";
    const check = (user, scope) => predictClockifyRequest({ method: "POST", path: path(user), body: JSON.parse(body) }, {
        role: e.role, workspaceId: e.workspaceId, userId: e.userId, seed: e.state, settings: e.settings, scope,
    });
    const assigned = { userId: target, managedUser: true };
    assert.equal(check(target, assigned).entity.managedUser, true);
    assert.equal(check(id, { userId: id, managedUser: false }).entity.managedUser, false);
    assert.equal(check(target, { managedUser: true }).entity, undefined);
    assert.equal(check(target, { userId: target, managedUser: false }).entity, undefined);
    assert.equal(check(id, { userId: id, managedUser: true }).entity, undefined);
    Object.assign(e.scope, assigned);
    const save = user => e.fetch(path(user), { method: "POST", body });
    const created = await save(target);
    assert.equal(created.status, modern ? 201 : 501);
    if (modern) assert.equal((await created.json()).userId, target);
    const before = structuredClone(e.state.entries);
    assert.equal((await save(id)).status, 501);
    Object.assign(e.scope, { userId: id, managedUser: false });
    assert.equal((await save(id)).status, modern ? 403 : 501);
    assert.deepEqual(e.state.entries, before);
    const manager = e.state.users.find(user => user.id === e.userId);
    manager.roles[0].entities = [{ id: target, type: "USER_GROUP" }];
    assert.equal(check(target, assigned).entity, undefined);
    delete manager.roles[0].entities;
    assert.equal(check(target, assigned).entity.managedUser, true);
    e.state.users.find(user => user.id === target).status = "INACTIVE";
    assert.equal(check(target, assigned).entity, undefined);
});

test("shared project flags cannot supply or override caller-specific membership or management", async () => {
    const e = createClockifyEmulator();
    const user = e.state.users.find(row => row.id === e.fixtures.otherUserId);
    const member = e.asUser(user.id, { settings: e.settings });
    const path = row => url(e) + "/projects/" + row.id;
    const read = (actor, row) => predictClockifyRequest({ path: path(row), method: "GET" }, {
        workspaceId: e.workspaceId, settings: e.settings, userId: actor.userId, role: actor.role, seed: e.state,
    });
    const privateProject = e.state.projects.find(row => !row.public);
    privateProject.projectMember = false;
    assert.equal(read(member, privateProject).entity.projectMember, true);
    privateProject.memberships = [];
    privateProject.projectMember = true;
    assert.equal(read(member, privateProject).entity.projectMember, false);
    privateProject.memberships = [{ userId: member.userId }];
    assert.equal(read(member, privateProject).entity, undefined);

    user.roles = [{ role: "PROJECT_MANAGER", entities: [] }];
    const manager = e.asUser(user.id, { settings: e.settings });
    const project = e.state.projects.find(row => row.public && !row.archived);
    project.managed = true;
    assert.equal(read(manager, project).entity.managed, false);
    const before = structuredClone(project);
    const result = await manager.fetch(path(project), { method: "PUT", body: JSON.stringify({ name: "Outside scope" }) });
    assert.equal(result.status, 403);
    assert.deepEqual(e.state.projects.find(row => row.id === project.id), before);
});

test("a slow read after a member write does not delay an owner write or advance the owner's trace", async () => {
    const clock = createClock("2026-12-14T09:00:00Z");
    const view = replica(clock, { entries: [] }, {}, [
        { resource: "timeEntries", writer: "owner", upperBoundMs: 50 },
        { resource: "timeEntries", writer: "member", upperBoundMs: 300 },
        { resource: "timeEntries", writer: "member", upperBoundMs: 100 },
    ]);
    for (const [id, role] of [["a", "member"], ["b", "owner"], ["c", "member"], ["d", "member"]]) {
        view.write("entries", id, { id }, role);
    }
    const ids = () => view.read("entries").map(x => x.id);
    assert.deepEqual(ids(), []);
    await clock.advance(50);
    assert.deepEqual(ids(), ["b"]);
    await clock.advance(50);
    assert.deepEqual(ids(), ["b", "c"]);
    await clock.advance(200);
    assert.deepEqual(ids(), ["a", "b", "c", "d"]);
});

test("a team manager with a role for a user group: the twin gives no answer about the people of the group", async () => {
    // Clockify gives such a role (reads-effect-e1-admin.json row 38), and no recording shows what it allows. The twin refused the people of the group as strangers.
    const [workspaceId, boss, manager, member, direct, stranger, group] = [1, 2, 3, 4, 5, 6, 9].map(n => String(n).padStart(24, "0"));
    const person = (id, ...roles) => ({ id, name: "Person " + id.at(-1), email: id.at(-1) + "@example.com", status: "ACTIVE",
        roles: roles.map(role => ({ role, entities: [{ id: role === "TEAM_MANAGER" ? direct : workspaceId }] })) });
    const settings = { ...emulatorSettings(), canManagerEditUsersTime: true };
    const owner = createClockifyEmulator({ workspaceId, userId: boss, role: "owner", plan: "ENTERPRISE", rateLimit: false, settings, seed: {
        users: [person(boss, "WORKSPACE_OWN", "WORKSPACE_ADMIN"), person(manager, "TEAM_MANAGER"), person(member), person(direct), person(stranger)],
        groups: [{ id: group, name: "Group", workspaceId, userIds: [member] }],
    } });
    const send = async (e, method, path, body) => {
        const reply = await e.fetch(url(owner) + path, { method, ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
        return { status: reply.status, kind: reply.headers.get("X-Clockify-Emulator"), data: await reply.json() };
    };
    assert.equal((await send(owner, "POST", `/users/${manager}/roles`, { role: "TEAM_MANAGER", entityId: group, sourceType: "USER_GROUP" })).status, 201);
    const as = owner.asUser(manager, { settings }), period = { start: "2026-01-05T09:00:00Z", end: "2026-01-05T10:00:00Z" };
    const requests = {
        "an entry": id => send(as, "POST", `/user/${id}/time-entries`, { ...period, description: "x" }),
        "a submission": id => send(as, "POST", `/approval-requests/users/${id}`, { period: "WEEKLY", periodStart: "2026-01-05T00:00:00Z" }),
        "the expenses": id => send(as, "GET", `/expenses?user-id=${id}`),
        "the managers": id => send(owner, "GET", `/users/${id}/managers`),
    };
    for (const [name, request] of Object.entries(requests)) {
        const { status, kind, data } = await request(member);
        assert.deepEqual([status, kind, data.parameter], [501, "unknown", "seed.users"], name);
        assert.match(data.message, /a role for a user group/, name);
    }
    // The role still covers the person that it names, and nobody else.
    assert.deepEqual([(await requests["an entry"](direct)).status, (await requests["an entry"](stranger)).status], [201, 403]);
    assert.deepEqual((await requests["the managers"](direct)).data.map(({ id }) => id), [manager]);
    assert.deepEqual((await requests["the managers"](stranger)).data, []);
});

test("a caller that is bound twice writes to the one workspace and sees each switch of it", async () => {
    const e = createClockifyEmulator();
    const first = e.asRole("admin"), again = e.asRole("admin");
    const seen = async ({ fetch }) => (await fetch(url(e))).json();
    for (const [kind, amount, caller] of [["hourly-rate", 7700, again], ["cost-rate", 3300, first], ["hourly-rate", 8800, e]]) {
        const field = kind === "hourly-rate" ? "hourlyRate" : "costRate";
        assert.equal((await caller.fetch(url(e) + "/" + kind, { method: "PUT", body: JSON.stringify({ amount }) })).status, 200);
        for (const reader of [e, first, again]) assert.equal((await seen(reader))[field].amount, amount);
    }
    e.configure({ currencies: [{ code: "EUR", isDefault: true }], plan: "PRO" });
    for (const reader of [e, first, again]) {
        const workspace = await seen(reader);
        assert.deepEqual(workspace.currencies.map(row => row.code), ["EUR"]);
        assert.equal(workspace.featureSubscriptionType, "PRO");
    }
});

test("a project manager from asRole manages the project that the manager made, and says nothing of another one", async () => {
    const e = createClockifyEmulator();
    const manager = e.asRole("project_manager");
    const make = async ({ fetch }, name) => (await (await fetch(url(e) + "/projects", { method: "POST", body: JSON.stringify({ name }) })).json()).id;
    const edit = id => manager.fetch(url(e) + "/projects/" + id, { method: "PUT", body: JSON.stringify({ name: "Edited", color: "#03A9F4" }) });
    const own = await make(manager, "Own"), foreign = await make(e, "Foreign");
    // repeats-project-manager-r13.json row 55
    assert.equal((await edit(own)).status, 200);
    assert.equal(e.state.projects.find(row => row.id === own).name, "Edited");
    const other = await edit(foreign);
    assert.deepEqual([other.status, (await other.json()).parameter], [501, "seed.users"]);
    // The list of people does not say that this one project is all that the manager manages.
    assert.deepEqual(e.state.users.find(({ id }) => id === manager.userId).roles, [{ role: "PROJECT_MANAGER" }]);
});

test("no model decision refuses a project manager whose seeded role does not list the projects", async () => {
    const users = [{ id: "manager", name: "Manager", status: "ACTIVE", roles: [{ role: "PROJECT_MANAGER" }] }];
    const e = createClockifyEmulator({ seed: { users } });
    const manager = e.asUser("manager", { settings: e.settings });
    const reply = await manager.fetch(url(e) + "/projects/" + e.fixtures.projects.public.id, { method: "PUT", body: JSON.stringify({ name: "Edited", color: "#03A9F4" }) });
    assert.equal(reply.status, 501);
    assert.equal((await reply.json()).parameter, "seed.users");
});

test("asRole refuses settings or a scope that differ from those of the emulator's own caller", async () => {
    const e = createClockifyEmulator({ role: "member" });
    assert.throws(() => e.asRole("member", { settings: { ...e.settings, timeTrackingMode: "STOPWATCH_ONLY" } }), /Conflicting primary caller/);
    assert.throws(() => e.asRole("member", { scope: { kiosk: true } }), /Conflicting primary caller/);
    for (const options of [undefined, {}, { settings: structuredClone(e.settings) }, { settings: undefined }]) {
        assert.equal(e.asRole("member", options).userId, e.userId);
    }
    const kiosk = createClockifyEmulator({ role: "member", scope: { kiosk: true } });
    assert.equal(kiosk.asRole("member", { settings: kiosk.settings }).userId, kiosk.userId);
});
