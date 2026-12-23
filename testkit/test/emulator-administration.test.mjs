import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { administrationRules } from "../emulator-administration.mjs";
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

// Of two bounds that are no time, Clockify names either one in the answer to a body, and both in the answer to a query, in no fixed order.
const eitherBound = row => /\.both\./.test(row.case);
const anyBound = ({ code, message }) => ({ code, message: message.replace(/\[(start|end|You entered date in invalid format\. [^\]]*)\]/g, "[a bound]") });

/** Sends the requests of a recorded session in their order and compares each reply. `skip` names the cases that the twin does not answer. */
async function replay(e, name, { ids: known = {}, skip = [], before = {}, compare = same, rows = recording(name) }) {
    const ids = new Map([[rows[0].request.path.split("/")[2], e.workspaceId], ...Object.entries(known)]);
    const mapped = value => JSON.parse(JSON.stringify(value).replace(recordedId, id => ids.get(id) ?? "f".repeat(20) + id.slice(-4)));
    for (const [index, row] of rows.entries()) {
        const at = `${name}#rows/${index} ${row.case} ${row.role}`;
        if (skip.some(name => name === row.case || name === row.case + " " + row.role)) continue;
        await before[row.case]?.();
        const { path, query, body } = mapped(row.request);
        const caller = row.role === "owner" ? e : e.asRole(row.role);
        const parameters = Object.entries(query ?? {}).flatMap(([key, value]) => [value].flat().map(item => [key, item]));
        const reply = await caller.fetch(path + (query ? "?" + new URLSearchParams(parameters) : ""),
            { method: row.method, ...(body !== undefined && { body: JSON.stringify(body) }) });
        const data = await parsed(reply);
        assert.equal(reply.status, row.status, at + " " + data?.message);
        if (!administration.test(e.requests.at(-1).action)) {
            if (data?.id) ids.set(row.response.id, data.id);
            continue;
        }
        if (row.status >= 400) {
            // A refusal of a request that lacks several fields names one of them, and not always the same one: each text of live-missing-fields.json is right.
            const undated = body && !Date.parse(body.start) && !Date.parse(body.end) && row.operationId;
            const texts = undated ? recording("live-missing-fields").filter(({ operationId }) => operationId === row.operationId).map(({ response }) => response.message) : [];
            if (body && !Object.keys(body).length) assert.equal(data.code, row.response.code, at);
            else if (eitherBound(row)) assert.deepEqual(anyBound(data), anyBound(row.response), at);
            else if (texts.length) assert.ok(data.code === row.response.code && texts.includes(data.message), at + " " + data.message);
            else assert.deepEqual({ code: data.code, message: data.message }, { code: row.response.code, message: mapped(row.response).message }, at);
        }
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

/** An answer must cite a row, in a recording or a cassette, where Clockify answered the same operation with the same status. */
function showsStatus({ source, action }, status) {
    assert.match(source ?? "", /^spec\/evidence\/.+#\/?rows\/\d+$/, action + " " + status);
    const [file, index] = source.split(/#\/?rows\//);
    const row = evidence(file).rows[index];
    assert.equal(row.status, status, action + " cites " + source);
    assert.equal(matchRoute({ method: row.method, path: (row.request?.path ?? row.path).replace("{workspaceId}", "0") })?.action, action, action + " cites " + source);
}

const quiet = { rateLimit: false };
const root = e => "/workspaces/" + e.workspaceId;
async function send(caller, path, method = "GET", body) {
    const reply = await caller.fetch(path, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: reply.status, data: await parsed(reply) };
}

test("assignments, their series and the schedule totals follow the recorded session", async () => {
    const e = createClockifyEmulator(quiet);
    // The owner of the recorded workspace has a working time of the own profile. This session does not read it.
    const { workCapacity, workingDays } = recording("reads-role-owner-nulls")[17].response;
    e.state.memberProfiles.push({ id: e.userId, workCapacity, workingDays });
    await replay(e, "admin-domain-scheduling", { ids: { "000000000000000000000018": e.userId }, skip: ["roster", "project.gone"] });
    assert.deepEqual(e.state.assignments, []);
    await replay(e, "admin-domain-series", { ids: { "000000000000000000000018": e.userId }, skip: ["roster", "project.gone"] });
    assert.deepEqual(e.state.assignments, []);
});

/** The people of a live recording in the twin, with the names, pictures, time zones and working times that they have there, and the map of their IDs. */
function staffed(name) {
    const { context: { callers, timeZones = {}, workspaceSettings: { schedulingSettings } = {} } } = evidence(`spec/evidence/recordings/${name}.json`), ids = {};
    const e = createClockifyEmulator({ ...quiet, decisions: "model", plan: "ENTERPRISE" });
    if (schedulingSettings) e.configure({ settings: { schedulingSettings } });
    const { context: { callers: people }, rows: profiles } = evidence("spec/evidence/recordings/live-member-profiles.json");
    for (const [role, id] of Object.entries(callers)) {
        const { userId } = role === "owner" ? e : e.asRole(role), profile = profiles.find(row => row.request.path.endsWith("/member-profile/" + people[role])).response;
        const { workCapacity, workingDays, weekStart } = profile;
        const user = e.state.users.find(user => user.id === userId);
        Object.assign(user, { name: profile.name, profilePicture: "https://example.invalid/image.png", settings: { ...user.settings, ...(timeZones[role] && { timeZone: timeZones[role] }) } });
        e.state.memberProfiles.push({ id: userId, workingDays, ...(workCapacity && { workCapacity, weekStart }) });
        ids[id] = userId;
    }
    return { e, ids };
}
const listLength = (actual, recorded, ids, at) => {
    if (Array.isArray(recorded)) assert.equal(actual?.length, recorded.length, at);
    same(actual, recorded, ids, at);
};
/** The recorder left out the days of a project that it read alone, because they name no record of the run (`dropped`). */
const withoutDropped = ({ dropped, response, ...row }) => {
    const { assignments, ...kept } = response ?? {};
    return { ...row, response: dropped && assignments ? kept : response };
};

for (const name of ["live-assignment-filters", "live-assignments-order", "live-capacity", "live-edges-of-a-period", "live-list-pages", "live-missing-fields", "live-plan-order", "live-plan-lists", "live-schedule-days",
    "live-settings-all-assignments"]) {
    test("the schedule follows the recorded session " + name, async () => {
        const { e, ids } = staffed(name), other = /^(managers|field|project-fields|invoice|payment|payments|tag|updated|deleted)\b/;
        // Before the last page, equal assignments stand in another order on each page, unless the request sorts by ID.
        const unsettled = row => /^list\.pages-of-[23]\.(?!by-id)/.test(row.case) && row.headers["last-page"] === "false";
        // The recording holds a letter that is in the name of one person only. Its replacement here has the same place in the name that the recording gives that person.
        const rows = recording(name).filter(row => !other.test(row.case)).map(withoutDropped).map(row => JSON.parse(JSON.stringify(row).replace(/"(name|search)":"u"/, '"$1":"n 01"').replace('"name":"U"', '"name":"N 01"')));
        await replay(e, name, { ids, rows: rows.filter(row => !unsettled(row)), compare: listLength });
        const pages = rows.filter(unsettled);
        assert.equal(pages.length, name === "live-assignments-order" ? 12 : 0);
        for (const { request: { query } } of pages) {
            const { status, data } = await send(e, schedule(e) + "all?" + new URLSearchParams(query));
            assert.deepEqual([status, data.parameter], [501, "query.sort-column"], JSON.stringify(query));
        }
    });
}

test("the schedule takes a time in each recorded form, and gives it back in UTC", async () => {
    const { e, ids } = staffed("live-time-forms");
    // Rows 94 to 150 with the client and the project of the run. The other rows belong to entries, days off, rates and invoices.
    const rows = recording("live-time-forms").filter(row => /^(client|project|assignments?|capacity|publish)\b/.test(row.case));
    assert.equal(rows.length, 59);
    await replay(e, "live-time-forms", { ids, rows, compare: listLength });
});

test("null in a field of an assignment or of the totals counts as left out, and an assignment keeps an empty task, as recorded", async () => {
    for (const [name, count] of [["live-empty-texts", 15], ["live-null-fields", 28]]) {
        const { e, ids } = staffed(name), rows = recording(name).filter(row => /^(client|project|task)$|^(assignment|totals)\b/.test(row.case));
        assert.equal(rows.length, count, name);
        // The totals of people hold nobody whom the run made, so the recorder left those rows out. The status is compared.
        await replay(e, name, { ids, rows });
    }
});

test("an update of an assignment, the lists of changes and the deliveries of a webhook take and refuse the recorded forms of a time", async () => {
    const { e, ids } = staffed("live-more-time-forms");
    const rows = recording("live-more-time-forms").filter(row => /^(client|project|webhook)$|^(assignment|changes|deliveries)\b/.test(row.case));
    assert.equal(rows.length, 68);
    await replay(e, "live-more-time-forms", { ids, rows, compare: listLength });
});

test("the schedule and the lists of changes answer the other recorded forms, null and a filter that names nobody as Clockify does", async () => {
    const { e, ids } = staffed("live-plan-forms");
    // The managers of the people belong to another test.
    const rows = recording("live-plan-forms").filter(row => !/^managers\b/.test(row.case)).map(withoutDropped);
    assert.equal(rows.length, 156);
    assert.equal(rows.filter(eitherBound).length, 28);
    await replay(e, "live-plan-forms", { ids, rows, compare: listLength });
});

test("a schedule request with a flag as its time and one with a number as its start time have a reason", async () => {
    const e = createClockifyEmulator(quiet), end = "2099-06-17T00:00:00Z", [{ id }] = await assigned(e), before = structuredClone(e.state.assignments);
    const create = { userId: e.userId, projectId: e.fixtures.projects.public.id, hoursPerDay: 1, ...span };
    for (const [method, path, body, at] of [["PATCH", "recurring/" + id, { hoursPerDay: 1, start: true, end }, "body.start"], ["PUT", "publish", { start: true, end }, "body.start"],
        ["POST", "recurring", { ...create, end: true }, "body.end"], ["POST", "recurring", { ...create, startTime: 9 }, "body.startTime"],
        ["PATCH", "recurring/" + id, { hoursPerDay: 1, ...span, startTime: 9 }, "body.startTime"]]) {
        const { status, data } = await send(e, schedule(e) + path, method, body);
        assert.deepEqual([status, data.parameter], [501, at], method + " " + path + " " + at);
    }
    assert.deepEqual(e.state.assignments, before);
});

test("the lists of people join the memberships of the workspace, the projects and the groups as recorded", async () => {
    const { e, ids } = staffed("live-people-filters"), { context: { callers, rates } } = evidence("spec/evidence/recordings/live-people-filters.json");
    const rows = recording("live-people-filters").slice(0, 45);
    for (const [role, id] of Object.entries(callers)) {
        const person = e.state.users.find(user => user.id === ids[id]);
        // The recording keeps no email, but the lists stand by it.
        person.email = `person-${rows[12].response.findIndex(user => user.id === id)}@example.invalid`;
        Object.assign(person.memberships.find(({ membershipType }) => membershipType === "WORKSPACE"), rates[role]);
    }
    const held = new Set(Object.values(ids)), order = (a, b) => a.targetId < b.targetId ? -1 : 1;
    await replay(e, "live-people-filters", { ids, rows, compare(actual, recorded, known, at) {
        if (!Array.isArray(recorded)) return known.set(recorded.id, actual.id);
        // The recording leaves out the people who are no caller. The memberships come in another order from call to call.
        // The twin's workspace has projects and a group from before, and the recorded one has none.
        const targets = new Set(known.values()), people = actual.filter(({ id }) => held.has(id))
            .map(user => ({ ...user, memberships: user.memberships.filter(({ targetId }) => targets.has(targetId)) }));
        const inOrder = list => list.map(user => ({ ...user, memberships: [...user.memberships].sort(order) }));
        const mapped = JSON.parse(JSON.stringify(recorded).replace(recordedId, id => known.get(id) ?? id));
        assert.deepEqual(people.map(({ id }) => id), mapped.map(({ id }) => id), at);
        assert.deepEqual(inOrder(people).map(({ memberships }) => memberships), inOrder(mapped).map(({ memberships }) => memberships), at);
    } });
});

test("the lists of people stand in the order that the request asks for, as recorded", async () => {
    const rows = recording("live-people-filters"), places = name => rows.find(row => row.case === name).response.map(({ id }) => id);
    const byId = places("sort.ID.ASCENDING.list"), byEmail = places("sort.EMAIL.ASCENDING.list"), byName = places("sort.NAME.ASCENDING.list");
    const { callers, rates } = evidence("spec/evidence/recordings/live-people-filters.json").context;
    const e = createClockifyEmulator(quiet), [owner] = e.state.users.filter(({ id }) => id === e.userId), ids = {};
    assert.equal(byId[0], callers.owner);
    // One person who is no caller has no rate, and the others have the rate of the callers (rows 71 and 74).
    const [without] = places("sort.HOURLYRATE.ASCENDING.list"), usual = { hourlyRate: { amount: 50, currency: "USD" }, costRate: null };
    e.state.users = byId.map((id, index) => {
        const role = Object.keys(callers).find(role => callers[role] === id), person = structuredClone(owner), number = place => String(place.indexOf(id)).padStart(2, "0");
        ids[id] = index ? "5f" + String(index).padStart(22, "0") : owner.id;
        const [binding] = person.memberships = person.memberships.filter(({ membershipType }) => membershipType === "WORKSPACE");
        Object.assign(binding, { userId: ids[id] }, role ? rates[role] : id === without ? { hourlyRate: null, costRate: null } : usual);
        // In the recorded workspace the names are in no binary order: letter case counts for nothing.
        const name = (index % 2 ? "person " : "Person ") + number(byName);
        return { ...person, id: ids[id], email: `person-${number(byEmail)}@example.invalid`, name, roles: role === "owner" ? person.roles : [] };
    });
    const asked = rows.filter(row => /^(sort|empty)\./.test(row.case)).concat(recording("live-change-types").filter(row => row.case.startsWith("people.")));
    assert.equal(asked.length, 25);
    for (const row of asked) {
        const { query, body } = row.request, path = `${root(e)}/users${body ? "/info" : ""}?${new URLSearchParams(query)}`;
        const { status, data } = await send(e, path, row.method, body);
        assert.equal(status, 200, row.case);
        // The people of live-change-types.json have other numbers, so its rows are checked against the order by email of this workspace.
        const expected = row.case.startsWith("people.") ? (row.case.includes("DESCENDING") ? byEmail.toReversed() : byEmail) : row.response.map(({ id }) => id);
        assert.deepEqual(data.map(({ id }) => id), expected.map(id => ids[id]), row.case);
    }
});

test("a list of people finds a name in any letter case, shows the settings and not the day of the member profile, and marks the roles of a project manager as inferred", async () => {
    const e = createClockifyEmulator(quiet), person = e.state.users.find(({ id }) => id === e.userId);
    e.state.memberProfiles.push({ id: e.userId, weekStart: "WEDNESDAY" });
    const { data: self } = await send(e, "/user"), list = async query => send(e, `${root(e)}/users?${new URLSearchParams(query)}`);
    const { data: found } = await list({ name: person.name.toUpperCase() }), { data: mailed } = await list({ email: person.email.toUpperCase() });
    assert.deepEqual([found, mailed].map(rows => rows.map(({ id, settings }) => [id, settings.weekStart])), [[[e.userId, "MONDAY"]], [[e.userId, "MONDAY"]]]);
    // live-addon-week-starts.json rows 0 to 4: the profile and the caller's own read have the day, the lists do not.
    assert.equal(self.settings.weekStart, "WEDNESDAY");
    const labels = async () => {
        const { headers } = await e.fetch(`${root(e)}/users?include-roles=true`);
        return ["X-Clockify-Emulator", "X-Clockify-Emulator-Evidence"].map(name => headers.get(name));
    };
    assert.deepEqual(await labels(), ["observed", null]);
    e.asRole("project_manager");
    // The status is recorded, and a part of the reply is not. A reply marked synthetic would leave the comparison of the agreement gate.
    assert.deepEqual(await labels(), ["observed", "inferred"]);
});

test("a list of people does not say that a manager manages nobody when the seed does not say whom he manages", async () => {
    for (const [role, formatterRoleName] of [["TEAM_MANAGER", "Team manager"], ["PROJECT_MANAGER", "Project manager"]]) {
        const e = createClockifyEmulator(quiet), member = e.asRole("member"), { userId } = e.asRole(role.toLowerCase()), manager = e.state.users.find(({ id }) => id === userId);
        const shown = async () => {
            const [list, filter] = [await e.fetch(root(e) + "/users?include-roles=true"), await e.fetch(root(e) + "/users/info", { method: "POST", body: JSON.stringify({ includeRoles: true }) })];
            const [{ roles }, other] = await Promise.all([list, filter].map(async reply => (await reply.json()).find(({ id }) => id === userId)));
            assert.deepEqual(other.roles, roles);
            return [roles, list.headers.get("X-Clockify-Emulator-Evidence")];
        };
        assert.deepEqual(manager.roles, [{ role }]);
        assert.deepEqual(await shown(), [[{ formatterRoleName, role }], "inferred"]);
        const { data: managers } = await send(e, `${root(e)}/users/${member.userId}/managers`);
        assert.deepEqual(managers.map(({ id }) => id), role === "TEAM_MANAGER" ? [userId] : []);
        manager.roles = [{ role, entities: [] }];
        assert.deepEqual(await shown(), [[{ formatterRoleName, role, entities: [] }], role === "TEAM_MANAGER" ? null : "inferred"]);
    }
});

test("webhooks of any event follow the recorded session", async () => {
    const e = createClockifyEmulator(quiet);
    // An empty list does not show what a page below 0 means.
    await replay(e, "admin-domain-webhooks", { skip: ["logs.page-negative", "statuses.page-negative"] });
});

test("the reads and writes of webhooks, their log and their statuses follow the session live-webhooks", async () => {
    // The receiver of the recorded webhook does not exist, so nobody answered a delivery. The filter `type` has its own test.
    // Of the missing fields of an empty update, Clockify names one, and not always the same one (write-errors-config.json rows 30 to 34).
    const { recordedAt, rows: all } = evidence("spec/evidence/recordings/live-webhooks.json"), rows = all.filter(row => !row.case.startsWith("list."));
    const e = createClockifyEmulator({ ...quiet, now: recordedAt });
    const before = Object.fromEntries(rows.map(row => [row.case, () => e.advance(1000)]));
    // The recorder removed its last webhook before this read, and has no row for that.
    before["logs.after-delete"] = () => send(e, `${root(e)}/webhooks/${e.state.webhooks.at(-1).id}`, "DELETE");
    const masked = /^(authToken|requestBody|respondedAt|workspaceWebhookCount)$/;
    const plain = value => JSON.parse(JSON.stringify(value), (key, item) => masked.test(key) ? undefined : item);
    await replay(e, "live-webhooks", { rows, before, compare: (actual, recorded, ids, at) => {
        if (Array.isArray(recorded)) assert.equal(actual.length, recorded.length, at);
        same(plain(actual), plain(recorded), ids, at);
    } });
});

test("the list of created records shows them as they are now, and the lists of updates and deletes stay empty", async () => {
    const [, { response: [{ auditMetadata: created }] }, , , , { response: [{ auditMetadata: updated }] }] = recording("admin-domain-changes");
    const e = createClockifyEmulator({ ...quiet, now: created.createdAt });
    await replay(e, "admin-domain-changes", { skip: ["gone"],
        before: { update: () => e.advance(Date.parse(updated.updatedAt) - Date.parse(created.createdAt)) } });
});

for (const name of ["live-entity-changes", "live-change-order", "live-change-types"]) {
    test("the lists of created, updated and deleted records follow the session " + name, async () => {
        const { recordedAt, rows, context: { callers, timeZones = {} } } = evidence(`spec/evidence/recordings/${name}.json`);
        const e = createClockifyEmulator({ ...quiet, decisions: "model", now: recordedAt, timeZone: "Europe/Belgrade" });
        for (const [role, timeZone] of Object.entries(timeZones)) {
            const { userId } = role === "owner" ? e : e.asRole(role), person = e.state.users.find(user => user.id === userId);
            person.settings = { ...person.settings, timeZone };
        }
        const ids = Object.fromEntries(Object.entries(callers).map(([role, id]) => [id, role === "owner" ? e.userId : e.asRole(role).userId]));
        // A reply arrived some 15 ms after Clockify stamped the record: the seconds of all stamps of both sessions fit that.
        const before = Object.fromEntries(rows.map(row => [row.case, () =>
            e.advance(Math.max(0, Date.parse(recordedAt) + row.observed.receivedMs - 15 - e.now()))]));
        // A new project has a random colour, and Clockify deleted the task of a project 21 ms after the project.
        const alike = value => JSON.parse(JSON.stringify(value).replace(/"color":"#\w{6}"/g, '"color":"#"').replace(/(:\d\d)\.\d{3}Z/g, "$1Z"));
        await replay(e, name, { ids, before, rows: rows.filter(row => !row.case.startsWith("people.")), compare: (actual, recorded, ids, at) => {
            assert.equal(actual.length, recorded.length, at);
            same(alike(actual), alike(recorded), ids, at);
        } });
    });
}

test("the lists of changes show a single draft assignment as recorded, and give a reason for another one", async () => {
    const { rows, recordedAt, context: { callers, rates } } = evidence("spec/evidence/recordings/live-assignment-changes.json");
    const make = async () => {
        const e = createClockifyEmulator({ ...quiet, now: recordedAt }), ids = {};
        for (const [role, id] of Object.entries(callers)) ids[id] = role === "owner" ? e.userId : e.asRole(role).userId;
        const person = e.state.users.find(user => user.id === ids[callers.member]), own = person.memberships.find(row => row.membershipType === "WORKSPACE");
        person.name = rows.find(row => row.case === "made").response[0].userName;
        return { e, ids, own: Object.assign(own, rates.member) };
    };
    const { e, ids, own } = await make(), [, , updated, deleted] = ["changes.created", "changes.created", "changes.updated", "changes.deleted"].map(name => rows.find(row => row.case === name));
    const at = time => () => e.advance(Date.parse(time) - e.now()), { auditMetadata: { createdAt, updatedAt } } = updated.response[0];
    const shown = rows.slice(10, 36).filter(row => row.case !== "project");
    // The project stands in the twin with the recorded ID and rates, because the reply of its creation is not the subject here.
    const project = await send(e, root(e) + "/projects", "POST", rows[10].request.body);
    ids[rows[10].response.id] = project.data.id;
    const alike = value => JSON.parse(JSON.stringify(value).replace(/"projectColor":"#\w{6}"/g, '"projectColor":"#"'));
    await replay(e, "live-assignment-changes", { ids, rows: shown, before: { assignment: at(createdAt), "update-3.by-owner": at(updatedAt), delete: at(deleted.response[0].deletedAt) },
        compare: (actual, recorded, known, where) => { assert.equal(actual.length, recorded.length, where); same(alike(actual), alike(recorded), known, where); } });

    // A series, a published assignment, two assignments, a second type and a person without an own cost rate are not recorded.
    const plan = { ...rows[11].request.body, userId: ids[callers.member], projectId: project.data.id }, list = async (kind, ...types) => {
        const { status, data } = await send(e, `${root(e)}/entities/${kind}?` + new URLSearchParams([...types.map(type => ["type", type]), ["start", new Date(since).toISOString()], ["end", new Date(e.now()).toISOString()]]));
        return status === 501 ? data.parameter : data.length;
    };
    let since;
    const next = async body => { await e.advance(5000); since = e.now(); await e.advance(1000); return (await send(e, schedule(e) + "recurring", "POST", { ...plan, ...body })).data; };
    const remove = async ([{ id }], option = "THIS_ONE") => assert.equal((await send(e, schedule(e) + "recurring/" + id + "?seriesUpdateOption=" + option, "DELETE")).status, 200);
    const series = await next({ recurringAssignment: { repeat: true, weeks: 2 } });
    assert.equal(await list("created", "SCHEDULED_ASSIGNMENT"), "seed.assignments");
    await remove(series, "ALL");
    let draft = await next();
    assert.equal(await list("created", "SCHEDULED_ASSIGNMENT"), 1);
    assert.equal(await list("created", "SCHEDULED_ASSIGNMENT", "TAGS"), "query.type");
    own.costRate = null;
    assert.equal(await list("created", "SCHEDULED_ASSIGNMENT"), "seed.users");
    own.costRate = rates.member.costRate;
    // A rate that changed after the write, and an assignment to a task with its own rate while task rates are on.
    const rate = amount => send(e, `${root(e)}/users/${ids[callers.member]}/hourly-rate`, "PUT", { amount });
    assert.equal((await rate(7700)).status, 200);
    assert.equal(await list("created", "SCHEDULED_ASSIGNMENT"), "seed.users");
    assert.equal((await rate(rates.member.hourlyRate.amount)).status, 200);
    assert.equal(await list("created", "SCHEDULED_ASSIGNMENT"), 1);
    const task = e.state.tasks.find(({ projectId }) => projectId === project.data.id) ?? (await send(e, `${root(e)}/projects/${project.data.id}/tasks`, "POST", { name: "Task" })).data;
    const taskRates = taskRateEnabled => e.configure({ settings: { taskRateEnabled } });
    taskRates(true);
    assert.equal((await send(e, `${root(e)}/projects/${project.data.id}/tasks/${task.id}/hourly-rate`, "PUT", { amount: 9900 })).status, 200);
    await remove(draft);
    const tasked = await next({ taskId: task.id });
    assert.equal(await list("created", "SCHEDULED_ASSIGNMENT"), "seed.users");
    taskRates(false);
    await remove(tasked);
    draft = await next();
    const another = await send(e, schedule(e) + "recurring", "POST", plan);
    assert.equal(await list("created", "SCHEDULED_ASSIGNMENT"), "seed.assignments");
    await remove(another.data);
    assert.equal((await send(e, schedule(e) + "publish", "PUT", { start: plan.start, end: plan.end })).status, 200);
    assert.equal(await list("created", "SCHEDULED_ASSIGNMENT"), "seed.assignments");
    await remove(draft);
});

test("a changed seeded record is older than any period, and a change list that no recording shows is refused", async () => {
    const e = createClockifyEmulator(quiet), { id } = e.fixtures.projects.public, period = { start: "2026-12-16T00:00:00Z", end: "2026-12-17T00:00:00Z" };
    const list = (kind, query) => send(e, `${root(e)}/entities/${kind}?${new URLSearchParams(query)}`);
    await send(e, `${root(e)}/projects/${id}`, "PUT", { name: "Changed" });
    assert.deepEqual((await list("created", { type: "PROJECTS", ...period })).data, []);
    const { data } = await list("updated", { type: "PROJECTS", ...period });
    assert.deepEqual(data.map(row => [row.id, row.name, row.auditMetadata]),
        [[id, "Changed", { updatedAt: "2026-12-16T12:00:00Z", createdAt: "1970-01-01T00:00:00Z" }]]);
    // A seeded project without a colour has the same one in the list and in its own reply, and the other fields that the seed leaves out.
    for (const key of ["color", "timeEstimate", "budgetEstimate", "note"]) delete e.state.projects.find(row => row.id === id)[key];
    const [listed] = (await list("updated", { type: "PROJECTS", ...period })).data, read = (await send(e, `${root(e)}/projects/${id}`)).data;
    for (const key of ["color", "estimate", "timeEstimate", "budgetEstimate", "note", "clientName"]) assert.deepEqual(listed[key], read[key], key);

    // A running entry that is older than the period and was changed in it is in no list (live-change-types.json row 12).
    const running = structuredClone(e.state.entries[0]);
    Object.assign(running, { id: "5".padStart(24, "0"), timeInterval: { ...running.timeInterval, end: null, duration: null } });
    e.state.entries.push(running);
    const { start } = running.timeInterval;
    assert.equal((await send(e, `${root(e)}/time-entries/${running.id}`, "PUT", { start, projectId: running.projectId, description: "still running" })).status, 200);
    const refused = [["updated", { type: "INVOICES", ...period }, "query.type"], ["updated", { type: "PROJECTS", end: period.end }, "query.start"],
        ["deleted", { type: "PROJECTS", start: period.start }, "query.end"]];
    for (const [kind, query, parameter] of refused) {
        const { status, data } = await list(kind, query);
        assert.deepEqual([status, data.parameter], [501, parameter], kind + " " + query.type);
    }
    assert.deepEqual((await list("updated", { type: "TIME_ENTRY", ...period })).data, []);
});

test("a mark as invoiced and its removal are no update of the entry", async () => {
    // live-invoiced-changes.json: the list shows the entry that changed after the mark, and never the marked one (rows 3 to 6 and 8 to 11).
    const e = createClockifyEmulator(quiet), entries = root(e) + "/time-entries", span = { start: "2018-06-05T08:00:00Z", end: "2018-06-05T09:00:00Z" };
    const add = async description => (await send(e, entries, "POST", { ...span, description })).data.id;
    const updated = async since => (await send(e, `${root(e)}/entities/updated?` + new URLSearchParams({ type: "TIME_ENTRY",
        start: since, end: new Date(e.now()).toISOString() }))).data.map(row => [row.id, row.auditMetadata.updatedAt]);
    const marked = await add("marked"), changed = await add("changed");
    await e.advance(60_000);
    const since = new Date(e.now()).toISOString();
    await e.advance(1000);
    await send(e, entries + "/" + marked, "PUT", { ...span, description: "changed first" });
    const first = await updated(since);
    assert.deepEqual(first, [[marked, "2026-12-16T12:01:01Z"]]);
    for (const invoiced of [true, false]) {
        await e.advance(60_000);
        const start = new Date(e.now()).toISOString();
        assert.equal((await send(e, entries + "/invoiced", "PATCH", { timeEntryIds: [marked], invoiced })).status, 200);
        await send(e, entries + "/" + changed, "PUT", { ...span, description: "changed " + invoiced });
        await e.advance(10_000);
        assert.deepEqual((await updated(start)).map(([id]) => id), [changed], "invoiced: " + invoiced);
    }
    // The time of the last update of the marked entry is still the one before the marks.
    assert.deepEqual((await updated(since)).filter(([id]) => id === marked), first);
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

test("the reply to a status change lists each person of the workspace with the status from before the change", async () => {
    const rowsOf = name => evidence(`spec/evidence/cassettes/elevation/capabilities-${name}.json`).rows;
    const [before, , change] = rowsOf("new-actions-target-restore-20261216035229926"), [next] = rowsOf("sweep-new-actions-user-status-20261216035329273");
    const shown = ({ memberships }) => memberships.map(row => [row.userId, row.membershipStatus]);
    for (const place of ["workspace", "person"]) {
        const e = createClockifyEmulator(quiet), id = change.request.path.split("/").at(-1);
        const rows = before.response.memberships.map(row => ({ hourlyRate: null, costRate: null, targetId: e.workspaceId, membershipType: "WORKSPACE", ...row }));
        e.state.users = rows.map(row => ({ ...e.state.users[0], id: row.userId, status: row.membershipStatus, roles: row.userId === e.userId ? e.state.users[0].roles : [],
            memberships: place === "person" ? [row] : [] }));
        if (place === "workspace") e.workspace.memberships = rows;
        const { status, data } = await send(e, `${root(e)}/users/${id}`, change.method, change.request.body);
        assert.deepEqual([status, shown(data), data.currencies], [change.status, shown(change.response), change.response.currencies], place);
        assert.deepEqual(shown((await send(e, root(e))).data), shown(next.response), place);
        assert.equal((await send(e, `${root(e)}/users/${id}`, change.method, change.request.body)).status, 400, place);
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

test("no rate is stored for a member who is not active, because each recorded one is active", async () => {
    const e = createClockifyEmulator(quiet), member = e.asRole("member"), path = `${root(e)}/users/${member.userId}/`;
    assert.equal((await send(e, path + "hourly-rate", "PUT", { amount: 700 })).status, 200);
    assert.equal((await send(e, path.slice(0, -1), "PUT", { status: "INACTIVE" })).status, 200);
    for (const field of ["hourly-rate", "cost-rate"]) {
        const { status, data } = await send(e, path + field, "PUT", { amount: 900 });
        assert.equal(status, 501, field);
        assert.match(data.message, /path\.userId.*active/s);
        // The refusals of the amount and of an unknown person come first, as recorded.
        assert.equal((await send(e, path + field, "PUT", {})).status, 400);
        assert.equal((await send(e, `${root(e)}/users/${"f".repeat(24)}/${field}`, "PUT", { amount: 900 })).status, 400);
    }
    const { memberships } = (await send(e, root(e))).data;
    assert.deepEqual(memberships.find(row => row.userId === member.userId).hourlyRate, { amount: 700, currency: "USD" });
    // The state of a person that only the user table holds counts too.
    const invited = { id: "a".repeat(24), name: "Invited", email: "invited@dept.example", status: "ACTIVE", roles: [] };
    const membership = { userId: invited.id, targetId: e.workspaceId, membershipType: "WORKSPACE", membershipStatus: "PENDING" };
    e.state.users.push({ ...invited, memberships: [membership] });
    assert.equal((await send(e, `${root(e)}/users/${invited.id}/hourly-rate`, "PUT", { amount: 900 })).status, 501);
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

/** The fields of a value: each path with the kind of its values. A list stands for all its items. */
function shape(value, at = "", out = new Set()) {
    if (Array.isArray(value)) for (const item of value) shape(item, at + "[]", out);
    else if (value !== null && typeof value === "object") for (const [key, item] of Object.entries(value)) shape(item, at + "." + key, out);
    else out.add(at + " " + (value === null ? "null" : typeof value));
    return [...out].sort();
}

test("a person has the recorded fields as the caller, in a list and in a filter, and the recorded settings when nobody changed them", async () => {
    const rows = recording("live-roles"), e = createClockifyEmulator(quiet);
    const [{ response: owner }, { response: unchanged }] = rows;
    for (const role of ["owner", "admin", "team_manager", "member"]) {
        const caller = role === "owner" ? e : e.asRole(role);
        const { status, data } = await send(caller, "/user");
        assert.equal(status, 200);
        assert.deepEqual(shape(data), shape(owner), role);
        assert.equal(data.id, caller.userId);
        assert.equal(e.requests.at(-1).source, "spec/evidence/recordings/live-roles.json#/rows/0");
    }
    // A person that asRole adds changed no setting but the time zone.
    assert.deepEqual((await send(e.asRole("admin"), "/user")).data.settings, { ...unchanged.settings, timeZone: "UTC" });
    const [list, filter] = [await send(e, root(e) + "/users?include-roles=true"), await send(e, root(e) + "/users/info", "POST", { includeRoles: true })];
    assert.deepEqual(filter, list);
    const { roles, ...person } = list.data.find(user => user.id === e.userId);
    assert.deepEqual(roles.map(({ role }) => role).sort(), ["WORKSPACE_ADMIN", "WORKSPACE_OWN"]);
    assert.deepEqual(person, (await send(e, "/user")).data);
});

test("the filter of people takes their roles and the status of their accounts", async () => {
    const rows = recording("live-roles"), e = createClockifyEmulator(quiet), path = root(e) + "/users/info";
    const admin = e.asRole("admin"), manager = e.asRole("team_manager"), member = e.asRole("member");
    const ids = async body => (await send(e, path, "POST", body)).data.map(({ id }) => id).sort();
    assert.deepEqual(await ids({ roles: ["WORKSPACE_ADMIN"] }), [e.userId, admin.userId].sort());
    assert.deepEqual(await ids({ roles: ["OWNER"] }), [e.userId]);
    assert.deepEqual(await ids({ roles: ["TEAM_MANAGER"] }), [manager.userId]);
    assert.deepEqual(await ids({ roles: ["PROJECT_MANAGER"] }), []);
    assert.deepEqual(await ids({ accountStatuses: ["ACTIVE"] }), [e.userId, admin.userId, manager.userId, member.userId].sort());
    for (const row of rows.slice(21, 26)) {
        const { status, data } = await send(e, path, "POST", row.request.body);
        assert.equal(status, row.status, row.case);
        assert.deepEqual(data, row.response, row.case);
    }
});

test("the list of people takes the same account statuses as the filter, so not those of deleted accounts", async () => {
    const rows = recording("live-people-filters").slice(53, 59), e = createClockifyEmulator(quiet), { ACTIVE, ...others } = Object.fromEntries(rows
        .map(({ request: { query }, status, response }) => [query["account-statuses"], { status, data: response }]));
    const list = status => send(e, root(e) + "/users?" + new URLSearchParams({ "account-statuses": status }));
    assert.deepEqual([ACTIVE.status, await list("ACTIVE")], [200, await send(e, root(e) + "/users")]);
    assert.deepEqual(Object.values(others).map(({ status }) => status), [200, 200, 200, 400, 400]);
    for (const [status, recorded] of Object.entries(others)) {
        assert.deepEqual(await list(status), recorded, status);
        assert.equal((await send(e, root(e) + "/users/info", "POST", { accountStatuses: [status] })).status, recorded.status, status);
    }
    // Without a value the parameter counts as left out (live-empty-filters.json). No recording sends it twice.
    assert.deepEqual(await list(""), await send(e, root(e) + "/users"));
    assert.equal((await send(e, root(e) + "/users?account-statuses=ACTIVE&account-statuses=DELETED")).status, 501);
});

test("both lists of people show an inactive member with an active account, and its membership when the request asks for it", async () => {
    const rows = recording("live-inactive-members"), e = createClockifyEmulator(quiet), member = e.asRole("member");
    assert.equal((await send(e, `${root(e)}/users/${member.userId}`, "PUT", { status: "INACTIVE" })).status, 200);
    for (const row of rows.slice(0, 8)) {
        const { method, request: { query, body } } = row, tail = row.request.path.split("/").slice(3).join("/");
        const { status, data } = await send(e, `${root(e)}/${tail}${query ? "?" + new URLSearchParams(query) : ""}`, method, body);
        assert.equal(status, 200, row.case);
        const states = ({ response = data } = {}) => [...new Set(response.map(user => user.status + " " + user.memberships.map(item => item.membershipStatus)))].sort();
        assert.deepEqual(states(), states(row), row.case);
    }
});

test("the list of workspaces holds the workspace, without the rates of its members, for every role", async () => {
    const { response } = recording("live-roles")[4], e = createClockifyEmulator(quiet), member = e.asRole("member");
    assert.equal((await send(e, `${root(e)}/users/${member.userId}/hourly-rate`, "PUT", { amount: 700 })).status, 200);
    // Each caller is a person of the workspace too.
    const callers = [e, e.asRole("admin"), e.asRole("team_manager"), member], { data: { memberships, ...workspace } } = await send(e, root(e));
    assert.deepEqual(memberships.map(row => row.userId).sort(), callers.map(caller => caller.userId).sort());
    for (const caller of callers) {
        const { status, data } = await send(caller, "/workspaces");
        assert.equal(status, 200);
        assert.deepEqual(data, [{ ...workspace, memberships: memberships.map(row => ({ ...row, hourlyRate: null, costRate: null })) }]);
        assert.deepEqual(Object.keys(data[0]).sort(), Object.keys(response[0]).sort());
        assert.equal(e.requests.at(-1).source, "spec/evidence/recordings/live-roles.json#/rows/4");
    }
    // No recording has a filter on this list.
    assert.equal((await send(e, "/workspaces?roles=OWNER")).status, 501);
});

test("two settings decide who reads the rates of the people in the workspace", async () => {
    const elevation = name => evidence(`spec/evidence/cassettes/elevation/capabilities-${name}.json`).rows;
    const people = { owner: 0, team_manager: 37, project_manager: 51, member: 65 }, live = { owner: 180, admin: 147, team_manager: 114, member: 81 };
    const switched = elevation("spot-check-sweep-checks-20261216011301508"), rates = rows => rows.map(({ hourlyRate, costRate }) => [hourlyRate, costRate]);
    // The rows of each role, and the row in which the owner read what the workspace holds. In the last recording the switch for cost rates goes off.
    for (const [rows, at, settings, held = rows[at.owner]] of [
        [elevation("sweep-member-rates-on-20261214044552030"), people, { onlyAdminsSeeBillableRates: false }],
        [elevation("sweep-task-rates-off-20261214010011932"), people, { onlyAdminsSeeBillableRates: true }],
        [recording("live-settings-rates"), live, { onlyAdminsSeeBillableRates: false }],
        [recording("live-settings-task-rates"), live, { onlyAdminsSeeBillableRates: true }],
        [switched, { owner: 53 }, { onlyAdminsSeeBillableRates: true, isCostRateActive: false }, switched[0]],
    ]) {
        const e = createClockifyEmulator({ ...quiet, decisions: "model", settings: { isCostRateActive: true, ...settings } });
        const callers = ["owner", "admin", "team_manager", "project_manager", "member"].map(role => [role, role === "owner" ? e : e.asRole(role)]).slice(0, held.response.memberships.length);
        const own = callers.map(([, { userId }]) => e.state.users.find(({ id }) => id === userId).memberships.find(row => row.membershipType === "WORKSPACE"));
        for (const [i, [hourlyRate, costRate]] of rates(held.response.memberships).slice(0, own.length).entries()) Object.assign(own[i], { hourlyRate, costRate });
        for (const [role, caller] of callers.filter(([role]) => Object.hasOwn(at, role))) {
            const { status, data } = await send(caller, root(e)), recorded = rows[at[role]];
            assert.deepEqual([status, recorded.role], [200, role]);
            assert.deepEqual(rates(callers.map(([, { userId }]) => data.memberships.find(row => row.userId === userId))), rates(recorded.response.memberships).slice(0, own.length), JSON.stringify([role, settings]));
        }
    }
    // The stored cost rate is not lost while cost rates are off (row 85 of the last recording). No recording leaves the other setting out.
    const e = createClockifyEmulator({ ...quiet, decisions: "model", settings: { isCostRateActive: false, onlyAdminsSeeBillableRates: true } });
    const member = e.asRole("member"), costRate = { amount: 500, currency: "USD" };
    const read = async caller => (await send(caller, root(e))).data.memberships?.find(row => row.userId === member.userId).costRate;
    e.state.users.find(({ id }) => id === member.userId).memberships[0].costRate = costRate;
    assert.equal(await read(e), null);
    e.workspace.workspaceSettings.isCostRateActive = true;
    assert.deepEqual([await read(e), await read(member)], [costRate, null]);
    delete e.workspace.workspaceSettings.onlyAdminsSeeBillableRates;
    const { status, data } = await send(e.asRole("team_manager"), root(e));
    assert.deepEqual([status, data.parameter], [501, "settings.onlyAdminsSeeBillableRates"]);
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
            ["admin", "project_manager"].includes(role) ? [] : [[caller.userId, null, []]], role);
    }
    // What a project manager sees of a plan (live-project-manager.json rows 45 to 55): no draft, then the assignments of everybody and the own hours only.
    const day = { start: "2099-06-02T00:00:00Z", end: "2099-06-02T23:59:59Z" }, project = e.state.projects[0], { userId: planning } = e.asRole("project_manager");
    e.state.users.find(user => user.id === planning).roles[0].entities = [{ id: project.id }];
    const planner = e.asUser(planning, { settings: e.settings });
    const seen = async (published, ...people) => {
        e.state.assignments = people.map((userId, index) => ({ id: "a5".repeat(11) + "0" + index, workspaceId: e.workspaceId, userId, projectId: project.id, period: day, hoursPerDay: 2, published }));
        const list = await send(planner, base + "all" + span), totals = await send(planner, base + "user-filter/totals", "POST", period);
        const own = await send(planner, `${base}users/${planner.userId}/totals${span}`), onProject = await send(planner, `${base}projects/totals/${project.id}${span}`);
        return [list.data.map(row => row.userId).sort(), totals.status === 200 ? totals.data.map(row => row.userId) : totals.status, own.data?.userId ?? null, onProject.data?.totalHours ?? null];
    };
    assert.deepEqual(await seen(false, planner.userId, e.userId), [[], [], null, null]);
    assert.deepEqual(await seen(true, planner.userId, e.userId), [[e.userId, planner.userId].sort(), [planner.userId], planner.userId, 4]);
    assert.deepEqual(await seen(true, e.userId), [[e.userId], 501, null, 2]);
    e.state.assignments = [];
    // Clockify gives this role by project, so no recording has a project manager who manages none.
    const manager = e.asRole("project_manager");
    e.state.users.find(user => user.id === manager.userId).roles[0].entities = [];
    const idle = e.asUser(manager.userId, { settings: e.settings });
    assert.equal((await send(idle, base + "all" + span)).status, 403);
    assert.equal((await send(idle, base + "user-filter/totals", "POST", period)).status, 501);
});

test("the Team page for administrators only refuses the user lists to a member, and to nobody else", async () => {
    // Recorded: capabilities-sweep-member-team-off-20261214043658590.json, rows 39, 40, 52, 53, 66 and 67.
    const e = createClockifyEmulator(quiet);
    e.configure({ settings: { adminOnlyPages: ["TEAM"] } });
    for (const [role, status] of [["admin", 200], ["team_manager", 200], ["project_manager", 200], ["member", 403]]) {
        const caller = e.asRole(role);
        for (const [path, method, body] of [["/users?page-size=5&include-roles=true"], ["/users/info", "POST", { page: 1, pageSize: 5 }]]) {
            const reply = await send(caller, root(e) + path, method, body);
            assert.equal(reply.status, status, role + " " + path);
            if (status !== 403) continue;
            assert.deepEqual(reply.data, { code: 501, message: "Access Denied" });
            showsStatus(e.requests.at(-1), status);
        }
    }
});

test("a body that is no object gets the twin's own 501, and never an error", async () => {
    const e = createClockifyEmulator(quiet);
    for (const [path, method] of [["/users/info", "POST"], ["/scheduling/assignments/user-filter/totals", "POST"],
        ["/scheduling/assignments/projects/totals", "POST"], ["/scheduling/assignments/recurring", "POST"], ["/webhooks", "POST"],
        [`/users/${e.fixtures.otherUserId}/roles`, "POST"], ["/scheduling/assignments/publish", "PUT"]]) {
        for (const body of [null, [], 5, "x"]) assert.equal((await send(e, root(e) + path, method, body)).status, 501, path + " " + JSON.stringify(body));
    }
});

test("a webhook with a trigger source that the workspace does not hold is never stored", async () => {
    const e = createClockifyEmulator(quiet), unknown = "f".repeat(24);
    for (const webhookEvent of ["NEW_TAG", "NEW_TASK"]) {
        for (const triggerSourceType of ["USER_ID", "TAG_ID", "TASK_ID", "WORKSPACE_ID", "ASSIGNMENT_ID", "EXPENSE_ID"]) {
            const { status, data } = await send(e, root(e) + "/webhooks", "POST",
                { name: "zz-source", url: "https://example.invalid/zz", webhookEvent, triggerSourceType, triggerSource: [unknown] });
            assert.deepEqual([status, data.parameter], [501, "body.triggerSource"], webhookEvent + " " + triggerSourceType);
        }
    }
    assert.deepEqual(e.state.webhooks, []);
});

test("empty, blank and null fields of a tag, a webhook and the search of its log are answered as recorded", async () => {
    const texts = recording("live-empty-texts"), nulls = recording("live-null-fields"), of = (rows, kind) => rows.filter(row => row.case.startsWith(kind));
    for (const [name, rows] of [["live-empty-texts", of(texts, "tag.")], ["live-empty-texts", of(texts, "webhook.")], ["live-null-fields", of(nulls, "webhook")]]) {
        assert.ok(rows.length >= 7, name);
        await replay(createClockifyEmulator(quiet), name, { rows });
    }
});

test("an update without a name takes the name of a webhook away", async () => {
    const e = createClockifyEmulator(quiet), { id } = e.fixtures.projects.public;
    const rows = recording("omissions-webhook-owner"), row = name => rows.find(row => row.case === name);
    const body = name => JSON.parse(JSON.stringify(row(name).request.body).replace(recordedId, id));
    const { data: hook } = await send(e, root(e) + "/webhooks", "POST", body("fixture.webhook")), at = `${root(e)}/webhooks/${hook.id}`;
    assert.equal((await send(e, at, "PUT", body("omit.name"))).status, row("omit.name").status);
    assert.equal((await send(e, at)).data.name, row("after.name").response.name);
    assert.equal((await send(e, at, "PUT", body("restore.name"))).data.name, row("restore.name").request.body.name);
});

test("a webhook without its URL, event, source type or source is refused as recorded", async () => {
    const e = createClockifyEmulator(quiet), { id } = e.fixtures.projects.public;
    const own = value => JSON.parse(JSON.stringify(value).replace(recordedId, id));
    const rows = recording("omissions-webhook-admin"), fixture = rows.find(row => row.case === "fixture.webhook");
    const { data: hook } = await send(e, root(e) + "/webhooks", "POST", own(fixture.request.body));
    for (const field of ["url", "webhookEvent", "triggerSourceType", "triggerSource"]) {
        const { request, response, status } = rows.find(row => row.case === "omit." + field);
        assert.equal(status, 400);
        assert.deepEqual(await send(e, `${root(e)}/webhooks/${hook.id}`, "PUT", own(request.body)),
            { status, data: { code: response.code, message: response.message } }, field);
    }
});

const span = { start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z" };
const schedule = e => root(e) + "/scheduling/assignments/";
async function assigned(e, body = {}) {
    const { status, data } = await send(e, schedule(e) + "recurring", "POST",
        { userId: e.userId, projectId: e.fixtures.projects.public.id, hoursPerDay: 1, ...span, ...body });
    assert.equal(status, 201);
    return data;
}

test("an update without billable takes the flag of the project", async () => {
    // Recorded: a project that is not billable (capabilities-sweep-default-billability-off-domains-20261214090806242.json rows 636 to 641)
    // and a billable project with an assignment that is not (omissions-scheduling-owner.json rows 0, 21, 22 and 23).
    const [, , , , , , patched] = evidence("spec/evidence/cassettes/elevation/capabilities-sweep-default-billability-off-domains-20261214090806242.json").rows.slice(635);
    assert.equal(patched.response[0].billable, false);
    assert.equal(recording("omissions-scheduling-owner")[23].response.billable, true);
    for (const [project, stored] of [[false, undefined], [true, false]]) {
        const e = createClockifyEmulator(quiet);
        e.state.projects.find(row => row.id === e.fixtures.projects.public.id).billable = project;
        const [row] = await assigned(e, { ...(stored !== undefined && { billable: stored }) });
        assert.equal(row.billable, false);
        const { status, data } = await send(e, schedule(e) + "recurring/" + row.id, "PATCH", { ...patched.request.body });
        assert.deepEqual([status, data[0].billable], [200, project]);
    }
});

test("an assignment write with a value that no recording shows changes nothing", async () => {
    const e = createClockifyEmulator(quiet), unknown = "f".repeat(24);
    const { id } = e.fixtures.projects.public;
    const rows = await assigned(e, { recurringAssignment: { repeat: true, weeks: 3 } });
    const before = structuredClone(e.state.assignments);
    const create = { userId: e.userId, projectId: id, hoursPerDay: 1, ...span }, update = { hoursPerDay: 2, ...span };
    const values = [{ hoursPerDay: false }, { note: 5 }, { billable: 1 }, { startTime: 9 }, { includeNonWorkingDays: 1 }];
    const one = "recurring/" + rows[0].id, series = "series/", copy = rows[0].id + "/copy", period = { start: "2099-06-01T00:00:00Z", end: "2099-06-30T00:00:00Z" };
    const cases = [
        ...values.map(value => ["recurring", "POST", { ...create, ...value }, value]),
        ...values.map(value => [one, "PATCH", { ...update, ...value }, value]),
        [one, "PATCH", { ...update, seriesUpdateOption: true }, { seriesUpdateOption: 0 }],
        [copy, "POST", { userId: e.userId, seriesUpdateOption: true }, { seriesUpdateOption: 0 }],
        ["publish", "PUT", { ...period, viewType: 5 }, { viewType: 0 }],
        // Clockify ignores the two dates of this request. Only texts are recorded.
        [series + rows[0].id, "PUT", { repeat: true, weeks: 3, start: 5 }, { start: 0 }],
        [series + rows[0].id, "PUT", { repeat: true, weeks: 3, end: 5 }, { end: 0 }],
        // A publication with a search that is no text, and with a filter of a form that no recording has.
        ["publish", "PUT", { ...period, search: 5 }, { search: 0 }],
        ["publish", "PUT", { ...period, userFilter: { ids: [e.userId] } }, { userFilter: 0 }],
    ];
    for (const [path, method, body, field] of cases) {
        const { status, data } = await send(e, schedule(e) + path, method, body);
        assert.deepEqual([status, data.parameter], [501, "body." + Object.keys(field)[0]], method + " " + path + " " + JSON.stringify(body));
    }
    // A filter that names nobody, beside another one, is recorded only with CONTAINS.
    const both = { userFilter: { ids: [e.userId], contains: "CONTAINS" }, userGroupFilter: { ids: [unknown], contains: "DOES_NOT_CONTAIN" } };
    assert.equal((await send(e, schedule(e) + "publish", "PUT", { ...period, ...both })).data.parameter, "body.userGroupFilter.contains");
    assert.deepEqual(e.state.assignments, before);
    const roles = `${root(e)}/users/${e.fixtures.otherUserId}/roles`;
    assert.equal((await send(e, roles, "POST", { role: "PROJECT_MANAGER", entityId: id, sourceType: "BOGUS" })).data.parameter, "body.sourceType");
});

test("nobody plans work on an archived project, and a finished task or a deactivated person changes nothing", async () => {
    const e = createClockifyEmulator(quiet), { data: project } = await send(e, root(e) + "/projects", "POST", { name: "Ferry", isPublic: true });
    const { data: task } = await send(e, `${root(e)}/projects/${project.id}/tasks`, "POST", { name: "Paint" });
    const work = { userId: e.userId, projectId: project.id, hoursPerDay: 2, ...span }, plan = body => send(e, schedule(e) + "recurring", "POST", { ...work, ...body });
    // Measured 2026-12-23 on developer.clockify.me, each of the three.
    assert.equal((await send(e, `${root(e)}/projects/${project.id}/tasks/${task.id}`, "PUT", { name: "Paint", status: "DONE" })).status, 200);
    assert.equal((await plan({ taskId: task.id })).status, 201);
    assert.equal((await send(e, `${root(e)}/users/${e.fixtures.otherUserId}`, "PUT", { status: "INACTIVE" })).status, 200);
    const { status, data: [row] } = await plan({ userId: e.fixtures.otherUserId });
    assert.equal(status, 201);
    assert.equal((await send(e, `${root(e)}/projects/${project.id}`, "PUT", { name: "Ferry", archived: true })).status, 200);
    const before = structuredClone(e.state.assignments), refused = await plan();
    assert.deepEqual([refused.status, refused.data], [400, { message: "You can not create entities for archived project", code: 501 }]);
    // A copy of an earlier assignment is refused too, and a longer series is not (measured 2026-12-23).
    const copy = await send(e, schedule(e) + row.id + "/copy", "POST", { userId: e.userId });
    assert.deepEqual([copy.status, copy.data], [refused.status, refused.data]);
    assert.deepEqual(e.state.assignments, before);
    const series = await send(e, schedule(e) + "series/" + row.id, "PUT", { repeat: true, weeks: 2 });
    assert.deepEqual([series.status, series.data.map(({ id }) => id === row.id)], [200, [true, false]]);
    assert.equal((await send(e, schedule(e) + "recurring/" + row.id, "DELETE")).status, 200);
});

test("a shorter series drops its last rows", async () => {
    // Recorded for a series of two (admin-domain-scheduling.json rows 33 and 34).
    const e = createClockifyEmulator(quiet);
    const [first] = await assigned(e, { recurringAssignment: { repeat: true, weeks: 2 } });
    const { data } = await send(e, schedule(e) + "series/" + first.id, "PUT", { repeat: true, weeks: 1 });
    assert.deepEqual(data.map(row => [row.id, row.recurring.weeks]), [[first.id, 1]]);
    assert.deepEqual(e.state.assignments.map(row => row.id), [first.id]);
});

test("a list refuses a page, a size or a bound that no recording shows, also when it is empty", async () => {
    const e = createClockifyEmulator(quiet), period = "start=2099-06-01T00:00:00Z&end=2099-06-30T00:00:00Z";
    for (const kind of ["created", "updated", "deleted"]) {
        // One time that is no time gets the recorded refusal (live-more-time-forms.json rows 340 to 378).
        for (const query of ["start=garbage", "end=x"]) assert.equal((await send(e, `${root(e)}/entities/${kind}?type=TAGS&${query}`)).status, 400, kind + " " + query);
        for (const query of ["limit=abc", "page=x"]) {
            const { status, data } = await send(e, `${root(e)}/entities/${kind}?type=TAGS&${query}`);
            assert.deepEqual([status, data.parameter], [501, "query." + query.split("=")[0]], kind + " " + query);
        }
        // Page 0 is recorded (admin-domain-reads.json row 32, reads-worker-r1-admin.json row 140).
        assert.deepEqual(await send(e, `${root(e)}/entities/${kind}?type=TAGS&page=0&${period}`), { status: 200, data: [] });
    }
    // The list of assignments has the recorded refusal of such a page (live-plan-forms.json rows 63 and 64).
    for (const path of [`projects/totals?${period}`, `users/${e.userId}/totals?${period}`]) {
        for (const query of ["page=abc", "page-size=abc"]) assert.equal((await send(e, schedule(e) + path + "&" + query)).status, 501, path + query);
    }
    assert.equal((await send(e, schedule(e) + "projects/totals", "POST", { ...span, pageSize: true })).status, 501);
});

test("a role grant follows the group source and the members of a private project", async () => {
    const e = createClockifyEmulator(quiet), { otherUserId: userId, group } = e.fixtures;
    const path = `${root(e)}/users/${userId}/roles`;
    // Recorded: reads-effect-e1-admin.json row 38.
    const body = { role: "TEAM_MANAGER", entityId: group.id, sourceType: "USER_GROUP" };
    const source = { type: "USER_GROUP", id: group.id };
    assert.deepEqual(await send(e, path, "POST", body), { status: 201,
        data: [{ workspaceId: e.workspaceId, userId, role: { name: "TEAM_MANAGER", id: group.id, source } }] });
    // Recorded: repeats-fixes2.json rows 1 and 3.
    const hidden = e.state.projects.find(row => row.public === false);
    hidden.memberships = hidden.memberships.filter(row => row.userId !== userId);
    const { response } = recording("repeats-fixes2")[1];
    assert.deepEqual(await send(e, path, "POST", { role: "PROJECT_MANAGER", entityId: hidden.id }),
        { status: 403, data: { code: response.code, message: response.message.replace(/[0-9a-f]{24}/, hidden.id) } });
});

test("a changed status is in the user lists and in the members of the workspace", async () => {
    const e = createClockifyEmulator(quiet), { otherUserId: id } = e.fixtures;
    const members = async body => (await send(e, root(e) + "/users/info", "POST", body)).data.map(user => user.id);
    await send(e, `${root(e)}/users/${id}`, "PUT", { status: "INACTIVE" });
    assert.deepEqual((await send(e, root(e))).data.memberships.map(row => [row.userId, row.membershipStatus]), [[e.userId, "ACTIVE"], [id, "INACTIVE"]]);
    assert.deepEqual(await members({ status: "ACTIVE" }), [e.userId]);
    // Without a status the list holds everyone.
    assert.deepEqual((await members({})).sort(), [e.userId, id].sort());
});

test("the user lists filter, page and show the roles as asked", async () => {
    const e = createClockifyEmulator(quiet), { otherUserId: id } = e.fixtures;
    const filter = body => send(e, root(e) + "/users/info", "POST", body), info = async body => (await filter(body)).data;
    assert.deepEqual((await info({ name: "Other" })).map(user => user.id), [id]);
    assert.equal("roles" in (await info({ name: "Other" }))[0], false);
    assert.deepEqual((await info({ name: "Other", includeRoles: true }))[0].roles, []);
    // A group that does not exist has nobody (live-everyday-gaps.json row 88).
    assert.deepEqual(await info({ userGroups: ["f".repeat(24)] }), []);
    // An empty list asks nothing (live-people-filters.json rows 77 to 79). No recording has another key, or another value than these.
    const everyone = await info({});
    for (const key of ["roles", "accountStatuses", "userGroups"]) assert.deepEqual(await info({ [key]: [] }), everyone, key);
    for (const [body, parameter] of [[{ userGroups: ["f".repeat(24), "e".repeat(24)] }, "body.userGroups"], [{ sortColumn: "STATUS" }, "body.sortColumn"],
        [{ sortOrder: "UP" }, "body.sortOrder"], [{ roles: ["MEMBER"] }, "body.roles"]]) {
        const { status, data } = await filter(body);
        assert.equal(status, 501, parameter);
        assert.equal(data.parameter, parameter);
    }
    // Page 0 and a page below it are the first page (admin-domain-reads.json rows 4, 5 and 9).
    const firstPage = (await send(e, root(e) + "/users?page-size=1&page=1")).data.map(user => user.id);
    assert.equal(firstPage.length, 1);
    for (const page of [0, -1]) assert.deepEqual((await send(e, `${root(e)}/users?page-size=1&page=${page}`)).data.map(user => user.id), firstPage);
    assert.equal((await info({ page: 0, pageSize: 1 })).length, 1);
});

test("a team manager is listed for the people it manages, and reads their hours", async () => {
    const e = createClockifyEmulator(quiet), manager = e.asRole("team_manager"), { otherUserId: id } = e.fixtures;
    const binding = e.state.users.find(user => user.id === manager.userId).roles[0];
    const managers = async of => (await send(e, `${root(e)}/users/${of}/managers`)).data.map(user => user.id);
    binding.entities = [{ id, name: "Other User", source: null }];
    assert.deepEqual([await managers(id), await managers(e.userId)], [[manager.userId], []]);
    const caller = e.asUser(manager.userId, { settings: e.settings });
    await assigned(e, { userId: id });
    await assigned(e);
    const drafts = await send(caller, schedule(e) + "user-filter/totals", "POST", span);
    assert.deepEqual([drafts.status, drafts.data.parameter], [501, "seed.assignments"]);
    assert.equal((await send(e, schedule(e) + "publish", "PUT", span)).status, 200);
    const hours = async (body, by = caller) => (await send(by, schedule(e) + "user-filter/totals", "POST", { ...span, ...body })).data.map(row => row.userId).sort();
    // Recorded: a team manager gets the own row and one more (reads-role-team-manager-nulls.json row 44).
    assert.deepEqual(await hours({}), [id, manager.userId].sort());
    const only = ids => ({ userFilter: { contains: "CONTAINS", ids, status: "ALL" }, statusFilter: "ALL" });
    // A filter for one person gives an administrator that person, and gives nothing to a team manager that does not manage
    // the person (effects-r13-effect.json rows 53 and 56).
    assert.deepEqual(await hours(only([id]), e), [id]);
    assert.deepEqual(await hours(only([e.userId])), []);
});

test("a manager gets the whole weeks of a person's totals too, and the label says where no recording shows them", async () => {
    const e = createClockifyEmulator(quiet), manager = e.asRole("team_manager");
    await assigned(e, { userId: manager.userId });
    assert.equal((await send(e, schedule(e) + "publish", "PUT", span)).status, 200);
    const read = async period => {
        const reply = await manager.fetch(`${schedule(e)}users/${manager.userId}/totals?${new URLSearchParams(period)}`);
        return [reply.headers.get("x-clockify-emulator-evidence"), (await reply.json()).totalHoursPerDay.length];
    };
    const [label] = await read(span);
    assert.notEqual(label, "inferred");
    assert.deepEqual(await read({ start: "2099-06-16T12:00:00Z", end: "2099-06-16T13:00:00Z" }), ["inferred", 3]);
});

test("while everyone sees all assignments, a project manager's list and a member's write have no recorded answer", async () => {
    const e = createClockifyEmulator(quiet);
    e.configure({ settings: { schedulingSettings: { everyoneCanSeeAllAssignments: true, whoCanCreateAssignments: "ADMINS" } } });
    const list = `${schedule(e)}all?${new URLSearchParams(span)}`, statusOf = async (role, ...request) => (await send(e.asRole(role), ...request)).status;
    assert.deepEqual([await statusOf("member", list), await statusOf("project_manager", list)], [200, 501]);
    assert.equal(await statusOf("member", schedule(e) + "publish", "PUT", span), 501);
});

/** Gives the team manager of the twin a team with these people. */
const lead = (e, ...people) => { e.state.users.find(({ id }) => id === e.asRole("team_manager").userId).roles = [{ role: "TEAM_MANAGER", entities: people.map(id => ({ id })) }]; };
const planWith = (e, whoCanCreateAssignments, more) => e.configure({ settings: { schedulingSettings: { enabled: true, everyoneCanSeeAllAssignments: false, whoCanCreateAssignments, ...more } } });

for (const [name, value] of [["live-settings-who-plans", "ADMINS_AND_PROJECT_MANAGERS"], ["live-settings-everyone-plans", "ANYONE"]]) {
    test("a member and a team manager plan as recorded while the setting is " + value, async () => {
        const { e, ids } = staffed(name), rows = recording(name).filter(row => !/^(managers|settings)\b/.test(row.case)), everyone = value === "ANYONE";
        assert.equal(evidence(`spec/evidence/recordings/${name}.json`).context.workspaceSettings.schedulingSettings.whoCanCreateAssignments, value);
        // Rows 5 and 6 of both sessions: these two people are the team.
        lead(e, "0".repeat(22) + "07", "0".repeat(22) + "08");
        planWith(e, "ADMINS");
        // With ANYONE row 98 has drafts of other people in its period, and no later row shows what became of them.
        await replay(e, name, { ids, rows, compare: listLength, before: { "member.list.before": () => planWith(e, value) }, skip: everyone ? ["team_manager.publish"] : [] });
        if (everyone) assert.ok(e.requests.some(({ source, role }) => role === "team_manager" && source?.endsWith("live-settings-everyone-plans.json#/rows/96")));
    });
}

test("settings that do not say who plans work have ADMINS", async () => {
    for (const role of ["member", "team_manager"]) {
        const sources = new Set();
        for (const settings of [{}, { schedulingSettings: { enabled: true } }, { schedulingSettings: { whoCanCreateAssignments: "ADMINS" } }]) {
            const e = createClockifyEmulator(quiet);
            e.configure({ settings });
            const caller = e.asRole(role), body = { userId: caller.userId, projectId: e.fixtures.projects.public.id, hoursPerDay: 1, ...span };
            assert.equal((await send(caller, schedule(e) + "recurring", "POST", body)).status, 403);
            sources.add(e.requests.at(-1).source);
        }
        assert.equal(sources.size, 1, role);
    }
});

test("while everyone plans, a team manager's publication leaves the own drafts unpublished, and one that reaches the drafts of others has no recorded effect", async () => {
    const e = createClockifyEmulator(quiet), manager = e.asRole("team_manager");
    planWith(e, "ANYONE");
    lead(e);
    const [draft] = await assigned(e, { userId: manager.userId }), publish = body => send(e.asRole("team_manager"), schedule(e) + "publish", "PUT", { ...span, notifyUsers: false, ...body });
    const list = async () => (await send(e.asRole("team_manager"), `${schedule(e)}all?${new URLSearchParams(span)}`)).data;
    assert.deepEqual([(await publish()).status, await list(), draft.published], [200, [], false]);
    const [other] = await assigned(e), own = { userFilter: { ids: [manager.userId], contains: "CONTAINS", status: "ALL" } };
    const { status, data } = await publish();
    assert.deepEqual([status, data.parameter], [501, "body.userFilter"]);
    assert.equal((await publish(own)).status, 200);
    assert.deepEqual([draft, other].map(({ id }) => e.state.assignments.find(row => row.id === id).published), [false, false]);
});

test("what no recording shows of planning below administrator is unanswered, with its reason", async () => {
    const e = createClockifyEmulator(quiet), { public: open, hidden } = e.fixtures.projects, [member, manager, leader] = ["member", "team_manager", "project_manager"].map(role => e.asRole(role).userId);
    const create = (role, body) => send(e.asRole(role), schedule(e) + "recurring", "POST", { projectId: open.id, hoursPerDay: 1, ...span, ...body });
    const [mine] = await assigned(e, { userId: member }), [concealed] = await assigned(e, { userId: member, projectId: hidden.id }), change = (role, { id }) => send(e.asRole(role), schedule(e) + "recurring/" + id, "PATCH", { ...span, hoursPerDay: 2 });
    const copy = (role, id) => send(e.asRole(role), `${schedule(e)}${id}/copy`, "POST", { userId: member }), asked = async reply => { const { status, data } = await reply; return [status, status === 501 ? data.parameter : data.code]; };
    // A team manager and somebody who may be in the team: the seed does not say who is, or it names the member.
    planWith(e, "ANYONE");
    for (const named of [false, true]) {
        if (named) lead(e, member);
        for (const reply of [create("team_manager", { userId: member }), change("team_manager", mine), copy("team_manager", mine.id)]) assert.deepEqual(await asked(reply), [501, "seed.users"]);
    }
    e.state.assignments.find(({ id }) => id === mine.id).published = true;
    assert.deepEqual(await asked(send(e.asRole("team_manager"), `${schedule(e)}all?${new URLSearchParams(span)}`)), [501, "seed.users"]);
    // Somebody who is not in the team is refused, as recorded.
    lead(e, leader);
    for (const reply of [create("team_manager", { userId: member }), change("team_manager", mine), copy("team_manager", mine.id)]) assert.deepEqual(await asked(reply), [403, 501]);
    // The own work in a private project, an assignment that does not exist, and a project manager.
    assert.deepEqual(await asked(change("member", concealed)), [501, "seed.projects"]);
    e.state.projects.find(({ id }) => id === hidden.id).memberships = [{ userId: member, membershipType: "PROJECT", membershipStatus: "ACTIVE", targetId: hidden.id }];
    assert.deepEqual(await asked(create("member", { userId: member, projectId: hidden.id })), [501, "seed.projects"]);
    const gone = "1".repeat(24), at = schedule(e) + "recurring/" + gone;
    for (const reply of [copy("member", gone), change("member", { id: gone }), send(e.asRole("member"), at, "DELETE"),
        send(e.asRole("team_manager"), schedule(e) + "series/" + gone, "PUT", { repeat: true, weeks: 2 })]) assert.deepEqual(await asked(reply), [501, "path.assignmentId"]);
    for (const value of ["ANYONE", "ADMINS_AND_PROJECT_MANAGERS"]) {
        planWith(e, value);
        assert.deepEqual(await asked(create("project_manager", { userId: leader })), [501, "role"]);
        // Who plans and who sees everything were changed only one at a time.
        planWith(e, value, { everyoneCanSeeAllAssignments: true });
        for (const role of ["member", "team_manager"]) assert.deepEqual(await asked(create(role, { userId: manager })), [501, "settings.schedulingSettings"]);
    }
    // The official specification names EVERYONE, and no recording has it.
    planWith(e, "EVERYONE");
    assert.deepEqual(await asked(create("member", { userId: member })), [501, "settings.schedulingSettings"]);
});

test("the days of a person's hours stand in no order, as Clockify gives them", async () => {
    // Two recorded reads of one schedule give two orders (live-capacity.json rows 17 and 26).
    const e = createClockifyEmulator(quiet), { otherUserId: id } = e.fixtures;
    await assigned(e, { userId: id });
    const { data: [people] } = await send(e, schedule(e) + "user-filter/totals", "POST", span);
    const { data: own } = await send(e, `${schedule(e)}users/${id}/totals?${new URLSearchParams(span)}`);
    for (const { totalHoursPerDay } of [people, own]) {
        const days = totalHoursPerDay.map(({ date }) => date);
        assert.deepEqual(days.toSorted(), [span.start, "2099-06-16T00:00:00Z", span.end]);
        assert.notEqual(days[0], span.start);
    }
});

test("the project totals search the name of a project", async () => {
    // Recorded: effects-r13-effect.json row 52.
    const e = createClockifyEmulator(quiet), { name } = e.fixtures.projects.public;
    await assigned(e);
    await assigned(e, { projectId: e.state.projects.find(row => row.public === false).id });
    const totals = async body => (await send(e, schedule(e) + "projects/totals", "POST", { ...span, ...body })).data.map(row => row.projectName);
    assert.equal((await totals({})).length, 2);
    assert.deepEqual(await totals({ search: name, statusFilter: "ALL", page: 1, pageSize: 50 }), [name]);
});

test("the list of created records has a range, pages, and the ID of a client as _id", async () => {
    const e = createClockifyEmulator({ ...quiet, now: "2026-12-22T00:00:00Z" });
    const created = async query => (await send(e, `${root(e)}/entities/created?${query}`)).data;
    for (const name of ["zz-a", "zz-b"]) {
        await send(e, root(e) + "/clients", "POST", { name });
        await e.advance(60_000);
    }
    // A list without a start holds the seeded client too.
    const rows = await created("type=CLIENTS");
    // Recorded: admin-domain-reads.json row 34.
    const [client] = recording("admin-domain-reads")[34].response;
    assert.deepEqual(["_id" in client, "id" in client], [true, false]);
    for (const row of rows) assert.deepEqual(["_id" in row, "id" in row], [true, false]);
    assert.deepEqual(rows.map(row => row.name), ["Mock Client", "zz-a", "zz-b"]);
    assert.deepEqual((await created("type=CLIENTS&start=2026-12-22T00:00:30Z&end=2026-12-22T00:05:00Z")).map(row => row.name), ["zz-b"]);
    const pages = [await created("type=CLIENTS&limit=1&page=1"), await created("type=CLIENTS&limit=1&page=2")];
    assert.deepEqual(pages.map(page => page.length), [1, 1]);
    assert.notEqual(pages[0][0].name, pages[1][0].name);
    assert.deepEqual(await created("type=CLIENTS&limit=50&page=1000"), []);
});

test("an update of a series builds it again from its first assignment, whichever assignment the request names", async () => {
    const rows = recording("live-series-update"), e = createClockifyEmulator(quiet), { otherUserId } = e.fixtures;
    e.state.users.find(user => user.id === otherUserId).name = rows[3].response[0].userName;
    // The probe deleted the assignments of each case, and its recording does not show that.
    const clear = () => { e.state.assignments.length = 0; };
    const before = Object.fromEntries(rows.filter(row => row.case.endsWith(".create")).map(row => [row.case, clear]));
    await replay(e, "live-series-update", { ids: { "000000000000000000000003": e.userId, "000000000000000000000004": otherUserId }, before });
});

test("a publish takes the drafts that its filters name, and the project totals tell drafts from published assignments", async () => {
    const [, , , , , , , { response: list }] = recording("live-scheduling-publish"), e = createClockifyEmulator(quiet), member = e.asRole("member");
    for (const [index, id] of [member.userId, e.userId].entries()) e.state.users.find(user => user.id === id).name = list[index].userName;
    await replay(e, "live-scheduling-publish", { ids: { "000000000000000000000003": e.userId, "000000000000000000000005": member.userId } });
    assert.deepEqual(e.state.assignments, []);
});

test("the totals of a schedule refuse a period without a date, with a text that is no date, or with the end before the start", async () => {
    const e = createClockifyEmulator(quiet), rows = recording("live-capacity"), { callers } = evidence("spec/evidence/recordings/live-capacity.json").context;
    const ids = Object.fromEntries(Object.entries(callers).map(([role, id]) => [id, role === "owner" ? e.userId : e.asRole(role).userId]));
    ids[rows[11].response.id] = e.fixtures.projects.public.id;
    // Rows 53 to 72: four totals with the start missing, the end missing, the end before the start, and "zz" for both.
    await replay(e, "live-capacity", { ids, skip: rows.filter((_, index) => index < 53 || index > 72).map(row => row.case) });
    assert.equal(e.requests.length, 20);
    // A lower role is refused for its role first.
    const { path, query } = rows[66].request, member = e.asRole("member");
    assert.equal((await send(member, root(e) + path.slice(path.indexOf("/scheduling")) + "?" + new URLSearchParams(query))).status, 403);
});

test("an assignment without a start or an end is refused, and the assignments of a deleted project are gone", async () => {
    const rows = recording("live-assignments"), e = createClockifyEmulator(quiet), { otherUserId } = e.fixtures;
    e.state.users.find(user => user.id === otherUserId).name = rows[18].response[0].userName;
    await replay(e, "live-assignments", { ids: { "000000000000000000000003": e.userId, "000000000000000000000004": otherUserId } });
});

test("publish changes the assignments of its period only", async () => {
    const e = createClockifyEmulator(quiet);
    const [inside] = await assigned(e), [outside] = await assigned(e, { start: "2099-08-01T00:00:00Z", end: "2099-08-02T00:00:00Z" });
    // Recorded: clears-r13-effect.json row 25.
    assert.equal((await send(e, schedule(e) + "publish", "PUT", { ...span, notifyUsers: false, viewType: "PROJECTS" })).status, 200);
    assert.deepEqual([inside, outside].map(({ id }) => e.state.assignments.find(row => row.id === id).published), [true, false]);
});

test("the list of webhooks holds the type that the request names, as recorded", async () => {
    const rows = recording("live-webhooks"), e = createClockifyEmulator(quiet);
    const list = (query = "", caller = e) => send(caller, root(e) + "/webhooks" + query);
    for (const { role, request } of rows.slice(0, 2)) {
        assert.equal((await send(role === "owner" ? e : e.asRole(role), root(e) + "/webhooks", "POST", request.body)).status, 201);
    }
    const names = ({ webhooks }) => webhooks.map(({ name }) => name);
    const { data: all } = await list();
    assert.deepEqual(names(all), names(rows[4].response));
    // Without a type the list holds the webhooks that users created, with the same count (rows 4 and 32).
    assert.equal(rows[4].response.workspaceWebhookCount, rows[32].response.workspaceWebhookCount);
    assert.deepEqual(await list("?type=USER_CREATED"), { status: 200, data: all });
    for (const index of [33, 35]) {
        const { status, response, request } = rows[index];
        assert.deepEqual(await list("?type=" + request.query.type), { status, data: response });
    }
    assert.equal((await list("?type=ADDON", e.asRole("member"))).status, 403);
    // Without a value the type counts as left out (live-empty-filters.json).
    assert.deepEqual(await list("?type="), { status: 200, data: all });
    // The recorded list of add-on webhooks (row 34) is cut, so no twin answers with the webhooks of users instead.
    for (const twin of [e, createClockifyEmulator({ ...quiet, decisions: "model" })]) {
        const { status, data } = await list("?type=ADDON", twin);
        assert.deepEqual([status, data.parameter], [501, "query.type"]);
    }
});

test("a list of webhooks without a type leaves out those of an add-on", async () => {
    const [{ response: hook }] = recording("live-webhooks");
    const e = createClockifyEmulator({ ...quiet, seed: { webhooks: [hook, { ...hook, id: "a".repeat(24), addonId: "b".repeat(24) }] } });
    const { data } = await send(e, root(e) + "/webhooks");
    assert.deepEqual([data.workspaceWebhookCount, data.webhooks.map(({ id }) => id)], [1, [hook.id]]);
});

test("the pages of webhook logs and statuses hold more than 200 rows", async () => {
    // Recorded: reads-role-admin-paging.json rows 75, 78, 83 and 86.
    const e = createClockifyEmulator(quiet);
    const { data: { id } } = await send(e, root(e) + "/webhooks", "POST",
        { name: "zz-pages", url: "https://example.invalid/zz", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: [] });
    for (const size of [201, 5000]) {
        assert.equal((await send(e, `${root(e)}/webhooks/${id}/logs?size=${size}`, "POST", {})).status, 200);
        assert.equal((await send(e, `${root(e)}/webhooks/${id}/statuses?size=${size}`)).status, 200);
    }
});

test("an operation whose reply was never recorded says so", async () => {
    const e = createClockifyEmulator(quiet);
    for (const [path, method, words] of [["/file/image", "POST", /without the reply/]]) {
        const { status, data } = await send(e, path, method);
        assert.equal(status, 501);
        assert.match(data.reason, words);
    }
});

test("every refusal of an administration rule names a recording row that shows it", async () => {
    // Each operation as each role: with an unknown record in the path, with an empty body, and with the scheduling module off.
    const { operations } = evidence("spec/surface/operation-parity.json"), unknown = "f".repeat(24);
    const query = "?type=TAGS&start=2099-06-01T00:00:00Z&end=2099-06-30T00:00:00Z", seen = new Set();
    for (const schedulingEnabled of [true, false]) {
        const e = createClockifyEmulator(quiet);
        e.configure({ settings: { schedulingEnabled, adminOnlyPages: ["TEAM"] } });
        for (const role of ["owner", "admin", "team_manager", "project_manager", "member"]) {
            const caller = role === "owner" ? e : e.asRole(role);
            for (const { sdk, method, path } of operations.filter(row => administrationRules.includes(row.sdk.slice(7)))) {
                const target = path.replace("{workspaceId}", e.workspaceId).replace(/\{\w+\}/g, unknown) +
                    (method === "GET" && !sdk.startsWith("client.users.") ? query : "");
                for (const body of method === "GET" ? [undefined] : [{}, span]) {
                    const { status, data } = await send(caller, target, method, body);
                    assert.doesNotMatch(data?.reason ?? "", /no recording shows that refusal/, `${role} ${sdk} ${JSON.stringify(body)}`);
                    if (status < 400 || status === 501) continue;
                    showsStatus(e.requests.at(-1), status);
                    seen.add(sdk.slice(7));
                }
            }
        }
    }
    assert.deepEqual(administrationRules.filter(action => !seen.has(action)), []);
});

test("a request that nobody may record gets a 501 that says what to do instead", async () => {
    const twin = createClockifyEmulator({ decisions: "model" }), person = twin.fixtures.otherUserId, before = structuredClone(twin.state);
    const ask = async (method, path, body) => {
        const response = await twin.fetch(path, { method, ...(body && { body: JSON.stringify(body) }) });
        return [response.status, (await response.json()).reason];
    };
    const root = "/workspaces/" + twin.workspaceId;
    for (const [method, path, body, instead] of [
        ["POST", root + "/users", { email: "new@example.invalid" }, /seed\.users/],
        ["POST", root + "/limited-users", { users: [{ name: "New" }] }, /seed\.users/],
        ["DELETE", root + "/users/" + person, undefined, /seed\.users/],
        ["POST", `${root}/users/${person}/roles`, { role: "WORKSPACE_ADMIN", entityId: twin.workspaceId }, /seed\.users/],
        ["POST", "/workspaces", { name: "New" }, /second twin/],
        ["POST", root + "/projects", { name: "New", isPublic: true, hourlyRate: { amount: 100, currency: "EUR" } }, /in the currency of the workspace/],
        ["POST", root + "/shared-reports", { name: "New", isPublic: true, type: "SUMMARY", filter: { dateRangeStart: "2026-12-01T00:00:00Z",
            dateRangeEnd: "2026-12-02T00:00:00Z", summaryFilter: { groups: ["PROJECT"] }, customFields: [] } }, /Leave it out/],
    ]) {
        const [status, reason] = await ask(method, path, body);
        assert.equal(status, 501, path);
        assert.match(reason, instead, path);
    }
    assert.deepEqual(twin.state, before);
});
