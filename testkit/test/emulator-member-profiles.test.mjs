import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { memberProfile, profileFacts } from "../emulator-member-profiles.mjs";
import { createClockifyEmulator } from "../emulator.mjs";
import { recordedSession } from "./recorded-session.mjs";

const workspaceId = "a".repeat(24), customFieldId = "b".repeat(24);
const owner = "1".repeat(24), member = "2".repeat(24), project = "3".repeat(24), team = "4".repeat(24);
const root = "/workspaces/" + workspaceId;
const definition = { workspaceId, id: customFieldId, name: "Region", type: "TXT", entityType: "USER",
    required: false, status: "VISIBLE", onlyAdminCanEdit: false };
function fixture() {
    return {
        users: [
            { id: owner, name: "Ada", roles: [{ role: "WORKSPACE_ADMIN" }, { role: "WORKSPACE_OWN" }] },
            { id: member, name: "Quinn", roles: [] },
            { id: project, name: "Jules", roles: [{ role: "PROJECT_MANAGER" }] },
            { id: team, name: "Alex", roles: [{ role: "TEAM_MANAGER" }] },
        ].map(user => ({ ...user, status: "ACTIVE", email: "private@example.invalid", customFields: [],
            settings: { weekStart: "FRIDAY" }, activeWorkspace: "another workspace" })),
        customFields: [],
    };
}
function read(userId) {
    return ["memberProfiles.get", { workspaceId, userId }, { method: "GET", path: root + "/member-profile/" + userId }];
}
function patch(userId, value) {
    const [, params, request] = read(userId);
    return ["memberProfiles.update", params, { ...request, method: "PATCH", body: { userCustomFields: [{ customFieldId, value }] } }];
}
function put(userId, value) {
    return ["users.updateUserCustomFieldValue", { workspaceId, userId, customFieldId }, { method: "PUT",
        path: root + "/users/" + userId + "/custom-field/" + customFieldId + "/value", body: { value } }];
}
function actor(state, userId = owner, role = "owner") {
    const context = { userId, role, workspaceId };
    return {
        facts: request => profileFacts(...request, { ...context, seed: state }),
        prepare: request => memberProfile(...request, { ...context, state }),
    };
}

test("local fetch reads back only committed profile values across callers and forgets a deleted field", async () => {
    const local = createClockifyEmulator({ rateLimit: { limit: 4, windowMs: 1000 } });
    const caller = local.asUser(local.fixtures.otherUserId, {
        settings: local.settings, recordedSettings: local.recordedSettings,
    });
    const profile = "/member-profile/" + caller.userId;
    async function send(status, method, path, body, client = local) {
        const response = await client.fetch("/workspaces/" + local.workspaceId + path, {
            method, ...(body && { body: JSON.stringify(body) }),
        });
        assert.equal(response.status, status, method + " " + path);
        assert.equal(response.headers.get("X-Clockify-Emulator"), status === 501 ? "unknown" : status === 429 ? "synthetic" : "observed");
        if (status !== 204) return response.json();
    }
    const initial = await send(200, "GET", profile);
    assert.deepEqual(initial.userCustomFieldValues, []);
    const field = await send(201, "POST", "/custom-fields", {
        name: "Region", type: "TXT", entityType: "USER", status: "VISIBLE", required: false, onlyAdminCanEdit: false,
    });
    const ref = { userId: caller.userId, customFieldId: field.id };
    const whole = { ...ref, name: "Region", type: "TXT", customField: field };
    const update = value => ({ userCustomFields: [{ customFieldId: field.id, value }] });
    assert.deepEqual((await send(200, "GET", profile)).userCustomFieldValues, [{ ...whole, value: null, sourceType: "WORKSPACE" }]);
    const saved = await send(201, "PUT", "/users/" + caller.userId + "/custom-field/" + field.id + "/value", { value: "West" });
    assert.deepEqual(saved, { ...ref, value: "West", customFieldName: "Region", customFieldType: "TXT" });
    await send(501, "PATCH", profile, { ...update("North"), name: "Quinn" });
    await send(429, "PATCH", profile, update("North"));
    await local.advance(1000);
    assert.deepEqual((await send(200, "GET", profile)).userCustomFieldValues, [{ ...whole, value: "West" }]);
    const changed = await send(200, "PATCH", profile, update("North"));
    assert.deepEqual(changed.userCustomFieldValues, [{ ...whole, value: "North" }]);
    await send(403, "PATCH", profile, update("South"), caller);
    assert.deepEqual(await send(200, "GET", profile), changed);
    await send(204, "DELETE", "/custom-fields/" + field.id);
    await local.advance(1000);
    assert.deepEqual(await send(200, "GET", profile), initial);
    assert.deepEqual(local.state.memberProfiles, []);
});

test("an administrator writes and clears the value of a person's field, and every other role is refused, as recorded", async () => {
    const recorded = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8")).rows;
    const local = createClockifyEmulator({ rateLimit: false }), target = local.fixtures.otherUserId, root = "/workspaces/" + local.workspaceId;
    const send = async (role, method, path, body) => {
        const response = await local.asRole(role).fetch(root + path, { method, ...(body && { body: JSON.stringify(body) }) });
        return { status: response.status, body: await response.json() };
    };
    const made = async field => (await send("owner", "POST", "/custom-fields", { entityType: "USER", status: "VISIBLE", ...field })).body;
    const field = await made({ name: "Region", type: "TXT" }), write = (role, body, { id } = field, user = target) => send(role, "PUT", `/users/${user}/custom-field/${id}/value`, body);
    const shown = async () => (await send("owner", "GET", "/member-profile/" + target)).body.userCustomFieldValues.find(row => row.customFieldId === field.id).value;
    const [filled, cleared] = recorded("reads-effect-e1-admin").slice(63, 65);
    assert.deepEqual([filled.status, cleared.status, cleared.request.body], [201, 201, {}]);
    for (const role of ["owner", "admin"]) {
        // The same value again is accepted (repeats-projects.json rows 73 and 75), and a body without a value clears it (clears-admin.json rows 37 to 40).
        for (const [{ response }, body, value] of [[filled, { value: "West" }, "West"], [filled, { value: "West" }, "West"], [cleared, {}, null]]) {
            const reply = await write(role, body);
            assert.deepEqual(reply, { status: 201, body: { ...response, customFieldId: field.id, userId: target, value, customFieldName: "Region" } }, role);
            assert.equal(await shown(), value, role);
        }
    }
    // Refused before the body is read, also for the own value (effects-w-e1.json rows 188 to 190, 192 and 193, clears-roles-member.json row 2).
    const refused = recorded("effects-w-e1").slice(188, 194).filter(({ status }) => status === 403), roles = ["team_manager", "project_manager", "member"];
    assert.deepEqual([...new Set(refused.map(({ role }) => role))].sort(), [...roles].sort());
    for (const role of roles) for (const [user, body] of [[local.userId, { value: "West" }], [local.asRole(role).userId, { value: "West" }], [local.userId, {}]]) {
        assert.deepEqual(await write(role, body, field, user), { status: 403, body: { code: 501, message: "Access Denied" } }, role);
    }
    assert.equal(await shown(), null);
});

/** The people of the first list in live-inactive-members.json whose membership has this status. */
const recordedPeople = wanted => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-inactive-members.json", import.meta.url), "utf8")).rows[0]
    .response.filter(({ memberships }) => memberships.some(({ membershipStatus }) => membershipStatus === wanted));

test("a field value that no recording shows is not written", async () => {
    const local = createClockifyEmulator({ rateLimit: false }), root = "/workspaces/" + local.workspaceId, target = local.fixtures.otherUserId;
    const send = async (method, path, body) => {
        const response = await local.fetch(root + path, { method, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
    };
    const made = async field => (await send("POST", "/custom-fields", { entityType: "USER", status: "VISIBLE", ...field })).body.id;
    const text = await made({ name: "Region", type: "TXT" }), site = await made({ name: "Site", type: "DROPDOWN_SINGLE", allowedValues: ["North", "South"] });
    const number = await made({ name: "Level", type: "NUMBER" }), entry = await made({ name: "Ticket", type: "TXT", entityType: "TIMEENTRY" });
    const write = (id, body, user = target) => send("PUT", `/users/${user}/custom-field/${id}/value`, body);
    for (const [parameter, ...request] of [["body.value", text, { value: "" }], ["body.value", site, { value: "West" }], ["body.note", text, { value: "West", note: "x" }],
        ["path.customFieldId", number, { value: 5 }], ["path.customFieldId", entry, { value: "West" }], ["path.userId", text, { value: "West" }, "f".repeat(24)]]) {
        const { status, body } = await write(...request);
        assert.deepEqual([status, body.parameter], [501, parameter], JSON.stringify(request));
    }
    // An inactive member keeps an active account (live-inactive-members.json row 0). The status stands in the membership. No recording has an invited one.
    const [account] = recordedPeople("INACTIVE"), away = createClockifyEmulator({ rateLimit: false });
    const person = away.state.users.find(({ id }) => id === away.fixtures.otherUserId);
    assert.equal(account.status, "ACTIVE");
    away.state.customFields.push({ ...definition, workspaceId: away.workspaceId });
    for (const membershipStatus of ["INACTIVE", "PENDING", "DECLINED"]) {
        person.memberships = [{ userId: person.id, targetId: away.workspaceId, membershipType: "WORKSPACE", membershipStatus }];
        const refused = await away.fetch(`/workspaces/${away.workspaceId}/users/${person.id}/custom-field/${customFieldId}/value`, { method: "PUT", body: JSON.stringify({ value: "West" }) });
        assert.deepEqual([refused.status, (await refused.json()).parameter], [501, "path.userId"], membershipStatus);
    }
    assert.deepEqual(local.state.memberProfiles, []);
    assert.equal((await write(site, { value: "North" })).status, 201);
    assert.deepEqual(await write(text, { value: "West" }).then(({ status, body }) => [status, body.parameter]), [501, "seed.memberProfiles"]);
});

test("a deleted field takes its value out of a profile and leaves the working week", async () => {
    const local = createClockifyEmulator({ workspaceId, userId: owner, rateLimit: false, seed: { users: [fixture().users[1]],
        customFields: [definition], memberProfiles: [{ id: member, workCapacity: "PT6H", customFieldId, value: "South" }] } });
    assert.equal((await local.fetch(root + "/custom-fields/" + customFieldId, { method: "DELETE" })).status, 204);
    const { workCapacity, userCustomFieldValues } = await (await local.fetch(root + "/member-profile/" + member)).json();
    assert.deepEqual([workCapacity, userCustomFieldValues], ["PT6H", []]);
});

test("a seed restores an existing field value only for its exact member", async () => {
    const local = createClockifyEmulator({ workspaceId, userId: owner, seed: {
        users: [fixture().users[1]], customFields: [definition], memberProfiles: [{ id: member, customFieldId, value: "South" }],
    } });
    const get = async userId => (await (await local.fetch(root + "/member-profile/" + userId)).json()).userCustomFieldValues;
    const whole = { customFieldId, name: "Region", type: "TXT", customField: definition };
    assert.deepEqual(await get(member), [{ ...whole, userId: member, value: "South" }]);
    assert.deepEqual(await get(owner), [{ ...whole, userId: owner, value: null, sourceType: "WORKSPACE" }]);
});

test("a profile shows each field of a person whole, and an unknown person is refused, as recorded", async () => {
    const recorded = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8")).rows;
    const live = recorded("live-member-profiles"), local = createClockifyEmulator({ workspaceId, rateLimit: false });
    const send = async (client, method, path, body) => {
        const response = await client.fetch(root + path, { method, ...(body && { body: JSON.stringify(body) }) });
        return { status: response.status, body: await response.json() };
    };
    const { body: field } = await send(local, "POST", "/custom-fields", live[0].request.body);
    const { userCustomFieldValues: [value] } = (await send(local, "GET", "/member-profile/" + local.userId)).body;
    const ids = { customFieldId: field.id, userId: local.userId }, [shown] = live[1].response.userCustomFieldValues;
    assert.deepEqual(value, { ...shown, ...ids, customField: { ...shown.customField, id: field.id, workspaceId } });
    // The own value of a person has no recorded source. A default of the workspace is the value of everybody else.
    const choice = { name: "Site", type: "DROPDOWN_SINGLE", entityType: "USER", status: "VISIBLE", allowedValues: ["North", "South"], workspaceDefaultValue: "South" };
    await send(local, "POST", "/custom-fields", choice);
    const second = (await send(local, "GET", "/member-profile/" + local.userId)).body.userCustomFieldValues[1];
    const [, hidden] = recorded("reads-sweep-nulls")[17].response.userCustomFieldValues;
    assert.deepEqual([hidden.sourceType, hidden.value], ["WORKSPACE", hidden.customField.workspaceDefaultValue]);
    assert.deepEqual([second.sourceType, second.value], ["WORKSPACE", "South"]);
    for (const [row, role, target] of [[5, "owner", project], [10, "admin", project], [15, "team_manager", project], [20, "member", project], [21, "owner", "zz"]]) {
        const { status, response } = live[row];
        assert.deepEqual(await send(local.asRole(role), "GET", "/member-profile/" + target), { status, body: response }, "row " + row);
    }
    // A caller with both manager roles read the profile. The recording has the status 200 and no reply, so this is no refusal.
    assert.equal((await send(local.asRole("team_manager+project_manager"), "GET", "/member-profile/" + local.userId)).status, 501);
});

test("a profile has the label inferred until the seed or a change says each part of the schedule, also that it is null", async () => {
    const local = createClockifyEmulator({ workspaceId, rateLimit: false }), { state, userId } = local;
    const answer = async (seeded, change) => {
        state.memberProfiles.splice(0, Infinity, ...(seeded ? [{ id: userId, ...seeded }] : []));
        const response = await local.fetch(root + "/member-profile/" + userId, change && { method: "PATCH", body: JSON.stringify(change) });
        const { weekStart, workCapacity, workingDays } = await response.json();
        return [{ weekStart, workCapacity, workingDays }, response.headers.get("X-Clockify-Emulator-Evidence")];
    };
    const none = { weekStart: null, workCapacity: null, workingDays: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"] };
    const own = { weekStart: "WEDNESDAY", workCapacity: "PT6H", workingDays: ["MONDAY", "TUESDAY"] }, [part, ...rest] = Object.entries(own).map(([key, value]) => ({ [key]: value }));
    assert.deepEqual([await answer(), await answer(none), await answer(own)], [[none, "inferred"], [none, null], [own, null]]);
    assert.deepEqual([await answer(part), await answer(undefined, part)], [[{ ...none, ...part }, "inferred"], [{ ...none, ...part }, "inferred"]]);
    assert.deepEqual([await answer(undefined, own), await answer(part, Object.assign({}, ...rest))], [[own, null], [own, null]]);
});

test("profile reads bind the requested identity and never copy account details from users.list", () => {
    const state = fixture();
    const admin = actor(state), manager = actor(state, project, "project_manager");
    assert.deepEqual(admin.facts(read(owner)), { subject: "self" });
    assert.deepEqual(admin.facts(read(member)), { subject: "other" });
    assert.deepEqual(admin.prepare(read(owner)), { name: "Ada", userCustomFieldValues: [] });
    assert.deepEqual(admin.prepare(read(member)), { name: "Quinn", userCustomFieldValues: [] });
    assert.deepEqual(manager.prepare(read(project)), { name: "Jules" });
    assert.deepEqual(manager.prepare(read(owner)), { name: "Ada" });
    assert.equal(manager.facts(read(member)), undefined);
    assert.equal(admin.facts(read("unknown")), undefined);
    state.customFields.push(definition);
    assert.equal(manager.facts(read(owner)), undefined);
    assert.deepEqual(admin.prepare(read(team)), { userCustomFieldValues: [{ userId: team, customFieldId }] });
});

test("a single optional field has independent values per person and writes commit only after approval", () => {
    for (const onlyAdminCanEdit of [false, true]) {
        const state = fixture();
        state.customFields.push({ ...definition, onlyAdminCanEdit });
        const admin = actor(state);
        const original = structuredClone(state);
        assert.equal(admin.facts(patch(owner, "West")), undefined);
        const initialize = admin.prepare(put(owner, "East"));
        assert.deepEqual(state, original);
        assert.deepEqual(initialize(), { userId: owner, customFieldId, value: "East" });
        assert.equal(admin.facts(put(owner, "West")), undefined);
        assert.deepEqual(admin.prepare(read(member)), { userCustomFieldValues: [{ userId: member, customFieldId }] });
        admin.prepare(put(member, "North"))();
        const before = admin.prepare(read(member));
        const update = patch(member, "South");
        assert.deepEqual(admin.facts(update), { subject: "other", fieldTarget: "USER", fieldType: "TXT",
            requiredCustomField: false, onlyAdminCanEdit });
        const commit = admin.prepare(update);
        assert.deepEqual(admin.prepare(read(member)), before);
        const reply = commit();
        const after = { userCustomFieldValues: [{ userId: member, customFieldId, value: "South" }] };
        assert.deepEqual(reply, after);
        reply.userCustomFieldValues[0].value = "detached";
        assert.deepEqual(admin.prepare(read(member)), after);
        assert.deepEqual(admin.prepare(read(owner)), { userCustomFieldValues: [{ userId: owner, customFieldId, value: "East" }] });
        assert.deepEqual(state.users, original.users);
        assert.deepEqual(state.customFields, original.customFields);
    }
});

test("recorded denials carry permission facts but have no mutation, even against a saved profile", () => {
    const state = fixture();
    state.customFields.push(definition);
    state.memberProfiles = [owner, member].map(id => ({ id, customFieldId, value: "East" }));
    const original = structuredClone(state);
    for (const [id, role, other] of [[member, "member", owner], [project, "project_manager", member], [team, "team_manager", member]]) {
        const caller = actor(state, id, role);
        for (const request of [put, patch]) {
            assert.equal(caller.facts(request(id, "West")).subject, "self");
            assert.equal(caller.facts(request(other, "West")).subject, "other");
            assert.equal(caller.prepare(request(id, "West")), undefined);
            assert.equal(caller.prepare(request(other, "West")), undefined);
        }
    }
    assert.deepEqual(state, original);
});

test("unknown paths, built-in edits, bad values, extra arguments and multiple fields abstain", () => {
    const state = fixture();
    state.customFields.push(definition);
    state.memberProfiles = [{ id: owner, customFieldId, value: "East" }];
    const original = structuredClone(state);
    const admin = actor(state);
    const [action, params, request] = patch(owner, "West");
    const item = request.body.userCustomFields[0];
    for (const change of [
        { path: root + "/member-profile/" + member }, { path: request.path.replace(workspaceId, "elsewhere") },
        { method: "POST" }, { query: { force: "true" } }, { body: { ...request.body, workCapacity: "PT8H" } },
        { body: { userCustomFields: [item, item] } }, { body: { userCustomFields: [{ ...item, userId: member }] } },
        { body: { userCustomFields: [{ ...item, customFieldId: "another" }] } },
    ]) {
        assert.equal(admin.facts([action, params, { ...request, ...change }]), undefined);
        assert.equal(admin.prepare([action, params, { ...request, ...change }]), undefined);
    }
    for (const value of ["", "   ", "East", "redacted", "a\nb", null, undefined, ["East"], {}, 1, false]) {
        assert.equal(admin.facts(patch(owner, value)), undefined);
    }
    assert.equal(admin.facts(put(member, null)), undefined);
    assert.deepEqual(state, original);
});

test("ambiguous, inactive or foreign seeds never establish a profile", () => {
    const saved = { id: member, customFieldId, value: "North" };
    for (const mutate of [
        state => state.users.push(state.users[1]), state => { state.users[1].status = "INACTIVE"; },
        state => { delete state.users[1].roles; }, state => { state.users[1].workspaceId = "outside"; },
        state => { state.users[1].memberships = [{ membershipType: "WORKSPACE", targetId: workspaceId, membershipStatus: "INACTIVE" }]; },
        state => { state.users[1].customFields = [{ customFieldId, value: "conflict" }]; },
        state => state.customFields.push({ ...definition, id: "second" }),
        state => { state.customFields[0].workspaceId = "outside"; }, state => { state.customFields[0].required = true; },
        state => { state.customFields[0].workspaceDefaultValue = "automatic"; },
        state => { state.customFields[0].entityType = "TIMEENTRY"; }, state => { state.customFields[0].type = "NUMBER"; },
        state => state.memberProfiles.push(saved), state => { state.memberProfiles[0].customFieldId = "deleted"; },
        state => { state.memberProfiles[0].workspaceId = "outside"; },
    ]) {
        const state = { ...fixture(), customFields: [{ ...definition }], memberProfiles: [{ ...saved }] };
        mutate(state);
        assert.equal(actor(state).facts(read(member)), undefined);
        assert.equal(actor(state).prepare(patch(member, "West")), undefined);
    }
});

test("GET /user shows the first day of the member profile, and the lists of people and a time entry show the one of the settings", async () => {
    // live-addon-week-starts.json rows 0 to 4: the profile of the owner says WEDNESDAY, and both lists say MONDAY for everybody.
    const { rows, twin, send } = recordedSession("live-addon-week-starts"), recorded = rows[2].response.map(({ id }) => id);
    const days = people => Object.fromEntries(people.filter(({ id }) => recorded.includes(id)).map(({ id, settings }) => [id, settings.weekStart]));
    for (const row of rows.slice(0, 5)) {
        const { status, body } = await send(row), [now, then] = [body, row.response].map(reply => Array.isArray(reply) ? days(reply) : reply.weekStart ?? reply.settings.weekStart);
        assert.deepEqual([status, now], [200, then], row.case);
    }
    const base = "/workspaces/" + twin.workspaceId, [project] = twin.state.projects, [category] = twin.state.expenseCategories, day = "2026-12-08T", form = new globalThis.FormData();
    const entry = await (await twin.fetch(base + "/time-entries", { method: "POST", body: JSON.stringify({ start: day + "09:00:00Z", end: day + "10:00:00Z", projectId: project.id }) })).json();
    // live-other-entries.json row 9.
    assert.equal((await (await twin.fetch(base + "/time-entries/" + entry.id + "?hydrated=true")).json()).user.settings.weekStart, "MONDAY");
    // money-expense-lists.json row 14: the weeks of the totals begin on Wednesday. 8 December is a Tuesday.
    for (const [key, value] of Object.entries({ amount: 5, date: day + "00:00:00Z", userId: twin.userId, categoryId: category.id, projectId: project.id })) form.set(key, String(value));
    assert.equal((await twin.fetch(base + "/expenses", { method: "POST", body: form })).status, 201);
    assert.deepEqual((await (await twin.fetch(base + "/expenses")).json()).weeklyTotals.map(({ date }) => date), ["2026-12-02"]);
});

test("a reply with a whole person shows a value for each field of the kind USER, and only GET /user shows none, as recorded", async () => {
    const { rows, twin, send } = recordedSession("live-user-field-defaults"), base = "/workspaces/" + twin.workspaceId;
    // Clockify gives the fields of a person in another order each time (rows 15 and 21), so the test compares them by ID.
    const byId = fields => fields.toSorted((one, two) => one.customFieldId.localeCompare(two.customFieldId));
    let lists = 0;
    for (const row of rows) {
        if (row.case === "field.past-the-limit") continue; // The visible fields of others count for this limit, and the recording leaves them out.
        const { status, body } = await send(row);
        assert.equal(status, row.status, row.case);
        if (row.path.endsWith("/user")) assert.deepEqual(body.customFields, row.response.customFields, row.case);
        if (!row.path.endsWith("/users")) continue;
        // The default of the field, also of one that is hidden or inactive since (rows 23 to 26).
        const now = Object.fromEntries(body.map(({ id, customFields }) => [id, byId(customFields)]));
        for (const { id, customFields } of row.response) assert.deepEqual(now[id], byId(customFields), row.case + " " + id);
        lists++;
    }
    assert.equal(lists, 3);

    // The recorder counted the fields of others and left them out: 8 for each person in both lists for each role (live-roles.json rows 8 to 15) and in the
    // managers of a person (row 5 here), and 8 more for a time entry with its person than without (live-other-entries.json rows 9 and 24).
    const read = async (caller, path, body) => {
        const reply = await caller.fetch(base + path, body && { method: "POST", body: JSON.stringify(body) });
        assert.equal(reply.status, body && path === "/time-entries" ? 201 : 200, path);
        return { evidence: reply.headers.get("X-Clockify-Emulator-Evidence"), body: await reply.json() };
    };
    const names = ({ customFields }) => customFields.map(({ customFieldName }) => customFieldName.split("-").at(-1)).sort();
    for (const role of ["owner", "admin", "team_manager", "member"]) {
        for (const [path, body] of [["/users"], ["/users/info", { pageSize: 50 }]]) {
            const { body: people, evidence } = await read(twin.asRole(role), path, body);
            assert.deepEqual([...new Set(people.map(person => names(person).join()))], ["none,number,text"], role + " " + path);
            assert.equal(evidence, null);
        }
    }
    const { body: { id } } = await read(twin, "/time-entries", { start: "2026-12-21T09:00:00Z", end: "2026-12-21T10:00:00Z", projectId: twin.state.projects[0].id });
    assert.deepEqual(names((await read(twin, `/time-entries/${id}?hydrated=true`)).body.user), ["none", "number", "text"]);
    const team = twin.state.users.find(({ roles }) => roles.some(({ role }) => role === "TEAM_MANAGER")), led = twin.state.users.find(({ roles }) => !roles.length);
    team.roles[0].entities = [{ id: led.id }];
    assert.deepEqual(names((await read(twin, `/users/${led.id}/managers`)).body[0]), ["none", "number", "text"]);

    // No recording lists a person with an own value. The write answers with the same form (reads-effect-e1-admin.json row 63).
    const field = twin.state.customFields.find(({ name }) => name.endsWith("-number"));
    Object.assign(field, { type: "TXT" });
    const own = await (await twin.fetch(`${base}/users/${led.id}/custom-field/${field.id}/value`, { method: "PUT", body: JSON.stringify({ value: "zz-own" }) })).json();
    const { body: people, evidence } = await read(twin, "/users");
    assert.deepEqual(people.find(person => person.id === led.id).customFields.find(({ customFieldId: listed }) => listed === field.id), own);
    assert.equal(people.filter(({ customFields }) => customFields.some(({ value }) => value === "zz-own")).length, 1);
    assert.equal(evidence, "inferred");
});
