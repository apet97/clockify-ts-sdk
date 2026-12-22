import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { matchRoute } from "../emulator-admission.mjs";
import { createClockifyEmulator } from "../emulator.mjs";

const evidence = file => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url)));
const recording = name => evidence(`spec/evidence/recordings/${name}.json`).rows;
const recordedId = /[0-9a-f]{24}/g;
const administration = /^(users|workspaces|webhooks|entityChangesExperimental|scheduling|schedulingDeprecated)\./;
const parsed = async reply => JSON.parse(await reply.text() || "null");

/** Compares a reply with the recorded one. A masked text has no value to compare. A recorded ID that is new is remembered. */
function same(actual, recorded, ids, at) {
    if (recorded === "redacted" || /\.(projectColor|workspaceWebhookCount)$/.test(at)) return;
    if (typeof recorded === "string" && /^[0-9a-f]{24}$/.test(recorded)) {
        if (!ids.has(recorded)) ids.set(recorded, actual);
        return assert.equal(actual, ids.get(recorded), at);
    }
    if (recorded === null || typeof recorded !== "object") return assert.equal(actual, recorded, at);
    if (Array.isArray(recorded)) {
        // A record of the developer workspace that the session did not make has a masked name.
        recorded = recorded.filter(row => row?.name !== "redacted");
        // The recorded days of one person, and the days that an assignment leaves out, come in no fixed order.
        if (/\.(totalHoursPerDay|excludeDays)$/.test(at)) [recorded, actual] = [recorded, actual].map(rows => rows.toSorted((a, b) => a.date.localeCompare(b.date)));
        assert.ok(Array.isArray(actual) && actual.length >= recorded.length, at);
    }
    for (const key of Object.keys(recorded)) same(actual?.[key], recorded[key], ids, at + "." + key);
}

/** Sends the requests of a recorded session in their order and compares each reply. `skip` names the cases that the twin does not answer. */
async function replay(e, name, { ids: known = {}, skip = [], before = {}, compare = same }) {
    const rows = recording(name), ids = new Map([[rows[0].request.path.split("/")[2], e.workspaceId], ...Object.entries(known)]);
    const mapped = value => JSON.parse(JSON.stringify(value).replace(recordedId, id => ids.get(id) ?? "f".repeat(20) + id.slice(-4)));
    for (const [index, row] of rows.entries()) {
        const at = `${name}#rows/${index} ${row.case} ${row.role}`;
        if (skip.some(name => name === row.case || name === row.case + " " + row.role)) continue;
        await before[row.case]?.();
        const { path, query, body } = mapped(row.request);
        const caller = row.role === "owner" ? e : e.asRole(row.role);
        const reply = await caller.fetch(path + (query ? "?" + new URLSearchParams(query) : ""),
            { method: row.method, ...(body !== undefined && { body: JSON.stringify(body) }) });
        const data = await parsed(reply);
        assert.equal(reply.status, row.status, at + " " + data?.message);
        if (!administration.test(e.requests.at(-1).action)) {
            if (data?.id) ids.set(row.response.id, data.id);
            continue;
        }
        if (row.status >= 400) assert.deepEqual({ code: data.code, message: data.message }, mapped(row.response), at);
        else {
            if (row.lastPage !== undefined && compare === same) assert.equal(reply.headers.get("Last-Page"), String(row.lastPage), at);
            compare(data, row.response, ids, at);
        }
        cites(e.requests.at(-1), row.status, at);
    }
}

/** A cited recording row must show Clockify answering the same operation with the same status. */
function cites({ source, action }, status, at) {
    if (!source?.startsWith("spec/evidence/recordings/")) return;
    const [file, index] = source.split(/#\/?rows\//);
    const row = evidence(file).rows[index];
    assert.equal(row.status, status, at + " cites " + source);
    assert.equal(matchRoute({ method: row.method, path: row.request.path })?.action, action, at + " cites " + source);
}

const quiet = { rateLimit: false };
const root = e => "/workspaces/" + e.workspaceId;
async function send(caller, path, method = "GET", body) {
    const reply = await caller.fetch(path, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: reply.status, data: await parsed(reply) };
}

test("assignments, their series and the schedule totals follow the recorded session", async () => {
    const e = createClockifyEmulator(quiet);
    await replay(e, "admin-domain-scheduling", { ids: { "000000000000000000000018": e.userId }, skip: ["roster", "project.gone"] });
    assert.deepEqual(e.state.assignments, []);
    await replay(e, "admin-domain-series", { ids: { "000000000000000000000018": e.userId }, skip: ["roster", "project.gone"] });
    assert.deepEqual(e.state.assignments, []);
});

test("webhooks of any event follow the recorded session", async () => {
    const e = createClockifyEmulator(quiet);
    // One webhook without a name existed in the recorded workspace. An empty list does not show what a page below 0 means.
    await replay(e, "admin-domain-webhooks", { skip: ["create.name-null", "logs.page-negative", "statuses.page-negative"] });
});

test("the list of created records shows them as they are now, and the lists of updates and deletes stay empty", async () => {
    const [, { response: [{ auditMetadata: created }] }, , , , { response: [{ auditMetadata: updated }] }] = recording("admin-domain-changes");
    const e = createClockifyEmulator({ ...quiet, now: created.createdAt });
    await replay(e, "admin-domain-changes", { skip: ["gone"],
        before: { update: () => e.advance(Date.parse(updated.updatedAt) - Date.parse(created.createdAt)) } });
});

test("reads and refused writes of people, changes and schedules answer the recorded status and text", async () => {
    const e = createClockifyEmulator(quiet);
    // The workspace of the recording holds other records, so a success is compared by its kind only. The recorded project manager
    // managed no project, and the local one manages one: another test compares the two.
    await replay(e, "admin-domain-reads", { ids: { "000000000000000000000002": e.fixtures.otherUserId },
        skip: ["schedule.list project_manager", "capacity.unknown project_manager", "on-project.unknown project_manager"],
        compare: (actual, recorded, _ids, at) => assert.equal(Array.isArray(actual), Array.isArray(recorded), at) });
});

test("a role grant and its removal change what the person may do", async () => {
    const e = createClockifyEmulator(quiet);
    const member = e.asRole("member"), project = e.fixtures.projects.public;
    const path = `${root(e)}/users/${member.userId}/roles`, body = { role: "PROJECT_MANAGER", entityId: project.id };
    assert.equal((await send(member, path, "POST", body)).status, 403);
    assert.deepEqual(await send(e, path, "POST", body), { status: 201,
        data: [{ workspaceId: e.workspaceId, userId: member.userId, role: { name: body.role, id: project.id, source: null } }] });
    cites(e.requests.at(-1), 201, "giveRole");
    assert.equal((await send(e, path, "POST", body)).data.message, "Roles were not updated because role already exists.");
    const manager = e.asUser(member.userId, { settings: e.settings });
    assert.equal(manager.role, "project_manager");
    assert.equal((await send(e, path, "DELETE", body)).status, 204);
    cites(e.requests.at(-1), 204, "removeRole");
    assert.equal((await send(e, path, "DELETE", body)).data.message, "Roles were not updated because role does not exist.");
    assert.equal(e.asUser(member.userId, { settings: e.settings }).role, "member");
    // No recording gives the administrator role.
    assert.equal((await send(e, path, "POST", { role: "WORKSPACE_ADMIN", entityId: e.workspaceId })).status, 501);
});

test("the owner's status change takes effect, and its repeat is refused", async () => {
    const e = createClockifyEmulator(quiet);
    const member = e.asRole("member"), path = `${root(e)}/users/${member.userId}`;
    for (const status of ["INACTIVE", "ACTIVE"]) {
        const { status: http, data } = await send(e, path, "PUT", { status });
        assert.equal(http, 200);
        assert.equal(data.id, e.workspaceId);
        assert.equal((await send(e, path, "PUT", { status })).status, 400);
        const listed = await send(e, `${root(e)}/users/info`, "POST", { status });
        assert.equal(listed.data.some(user => user.id === member.userId), true, status);
    }
});

test("a member's rate is stored for a person of the roster that had no rate before", async () => {
    const e = createClockifyEmulator(quiet);
    const member = e.asRole("member"), path = `${root(e)}/users/${member.userId}/`;
    for (const [field, tail, amount] of [["hourlyRate", "hourly-rate", 700], ["costRate", "cost-rate", 300]]) {
        const { status, data } = await send(e, path + tail, "PUT", { amount });
        assert.equal(status, 200);
        assert.equal(data.memberships.find(row => row.userId === member.userId)[field].amount, amount);
        cites(e.requests.at(-1), 200, tail);
        assert.equal((await send(member, path + tail, "PUT", { amount })).status, 403);
    }
});

test("a rate is stored for a person that only the membership list of the workspace names, as recorded", async () => {
    const file = "spec/evidence/cassettes/elevation/capabilities-sweep-targeted-admin-pages-team-core8-hooks-20261216062807658.json";
    const { rows } = evidence(file);
    for (const [index, field] of [[55, "hourlyRate"], [68, "costRate"]]) {
        const { request, status, response } = rows[index], id = request.path.split("/")[4];
        const e = createClockifyEmulator({ ...quiet, workspaceId: request.path.split("/")[2] });
        // The read before the write (row 50) shows the members and their rates.
        e.workspace.memberships = structuredClone(rows[50].response.memberships);
        const reply = await send(e, request.path, "PUT", request.body);
        assert.equal(reply.status, status);
        assert.deepEqual(reply.data.memberships.find(row => row.userId === id)[field], response.memberships.find(row => row.userId === id)[field]);
        assert.deepEqual(reply.data.hourlyRate, e.workspace.hourlyRate);
        assert.equal((await send(e, request.path.replace(id, "f".repeat(24)), "PUT", request.body)).data.message, "User doesn't belong to Workspace");
    }
});

test("with the scheduling module off, every role is refused every scheduling request", async () => {
    const e = createClockifyEmulator(quiet);
    e.configure({ settings: { schedulingEnabled: false } });
    const span = "?start=2099-06-01T00:00:00Z&end=2099-06-30T00:00:00Z", base = root(e) + "/scheduling/assignments/";
    for (const role of ["owner", "admin", "team_manager", "project_manager", "member"]) {
        const caller = role === "owner" ? e : e.asRole(role);
        for (const path of ["all" + span, "projects/totals" + span, `users/${caller.userId}/totals${span}`]) {
            assert.equal((await send(caller, base + path)).status, 403, role + " " + path);
        }
    }
});

test("only a manager of a project reads the schedule of others, and a person always reads the own hours", async () => {
    const e = createClockifyEmulator(quiet);
    const span = "?start=2099-06-01T00:00:00Z&end=2099-06-30T00:00:00Z", base = root(e) + "/scheduling/assignments/";
    const period = { start: "2099-06-01T00:00:00Z", end: "2099-06-30T00:00:00Z" };
    for (const [role, others] of [["admin", 200], ["project_manager", 200], ["team_manager", 403], ["member", 403]]) {
        const caller = e.asRole(role);
        assert.equal((await send(caller, base + "all" + span)).status, others, role);
        assert.equal((await send(caller, `${base}users/${e.userId}/totals${span}`)).status, others, role);
        assert.deepEqual(await send(caller, `${base}users/${caller.userId}/totals${span}`), { status: 200, data: null }, role);
        const { data } = await send(caller, base + "user-filter/totals", "POST", period);
        assert.deepEqual(data.map(row => [row.userId, row.capacityPerDay, row.totalHoursPerDay]),
            role === "admin" ? [] : [[caller.userId, null, []]], role);
    }
});
