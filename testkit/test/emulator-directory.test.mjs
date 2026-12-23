// The twin answers the requests of each recording as Clockify did: the recording is the request list and the expected answer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createClockifyEmulator, emulatorSettings } from "../emulator.mjs";
import { differences, sameReply } from "./recorded-session.mjs";

const read = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name, import.meta.url), "utf8"));
// Clockify gives names that differ only in letter case in no fixed order, and record IDs of one second in no known order.
// It lists custom fields by ID. A project's list ends with the fields that have a setting there.
const settled = (rows, byId) => rows.map((row, i) => [row, byId ? row.projectDefaultValues?.length ? 1 : 0 : row?.name?.toLowerCase() ?? i])
    .sort(([a, x], [b, y]) => x === y ? (a.id < b.id ? -1 : 1) : 0).map(([row]) => row);
const recordsCode = answer => [answer].flat().some(record => record && Object.hasOwn(record, "currencyCode"));
/** The IDs of a list by ID. Where Clockify gave IDs of one second in another order than the creates, only the first and the last one. */
const idOrder = (rows, recorded) => {
    const made = recorded.map(({ id }) => id), sorted = made.toSorted();
    const settledOrder = [sorted, sorted.toReversed()].some(order => order.join() === made.join());
    return rows.map(({ id }) => id).filter((_, at) => settledOrder || at === 0 || at === rows.length - 1);
};
const oneRecord = /^\/workspaces\/\{workspaceId\}\/(?:clients|tags|user-groups|custom-fields)|\/custom-fields/;

/** The request log cites a recording for each answer. A row of these recordings shows the same operation with the same status. */
function assertCited({ status, source }, row) {
    assert.ok(source, row.case + " cites no recording");
    const [, name, at] = /^spec\/evidence\/recordings\/([\w-]+\.json)#\/rows\/(\d+)$/.exec(source) ?? [];
    if (!name || status !== row.status) return;
    const cited = read(name).rows[at];
    assert.deepEqual([cited.method, cited.path, cited.status], [row.method, row.path, row.status]);
}

// The compared part of a project's members: the recording also holds their rates.
const memberIds = record => record?.memberships ? { ...record, memberships: record.memberships.map(row => row.userId) } : record;

/**
 * Sends each row of a recording to a new twin and compares the answers. `users` maps the recorded user IDs to roles. The
 * IDs that the twin gives to new records take the place of the recorded ones. A record of these kinds must hold every
 * recorded value and, where the recording leaves out the currency code, none. Of another record the test compares only `others`,
 * from the state for a read, and of a list of other records nothing. A project's member change is no operation of these
 * kinds, so the rows in `applied` write the recorded members into the state. A list by ID must have the recorded order.
 */
async function replay(name, { users = {}, others = [], applied = [] }) {
    const { rows, context } = read(name);
    const scope = { teamManagerCreation: false };
    const twin = createClockifyEmulator({ settings: { ...emulatorSettings(), ...context.workspaceSettings }, plan: context.plan,
        rateLimit: false, visibilityDelayMs: {}, decisions: "model", scope });
    const callers = Object.fromEntries(["owner", "admin", "team_manager", "member"].map(role => [role, twin.asRole(role, { scope })]));
    // The recordings have two people without a role. The second one is a member of no recorded project.
    const second = { ...twin.state.users.find(user => user.id === callers.member.userId), id: "00000000000000000000a002", name: "Second member", memberships: undefined };
    twin.state.users.push(second);
    callers.second_member = twin.asUser(second.id, { settings: twin.settings });
    const ids = new Map([[rows[0].request.path.split("/")[2], twin.workspaceId]]);
    for (const [id, role] of Object.entries(users)) ids.set(id, callers[role].userId);
    const local = value => {
        const text = JSON.stringify(value);
        return text === undefined ? undefined : JSON.parse(text.replace(/[0-9a-f]{24}/g, id => ids.get(id) ?? id));
    };
    const tables = ["projects", "tasks", "entries", "invoices"];
    for (const table of ["clients", "tags", "groups", "customFields", ...tables]) twin.state[table].length = 0;
    const failures = [];
    for (const [index, row] of rows.entries()) {
        if (applied.includes(row.case)) {
            const { id, memberships } = local(row.response);
            twin.state.projects.find(project => project.id === id).memberships = memberships;
            continue;
        }
        const { path, query, body } = local(row.request);
        const search = new URLSearchParams(Object.entries(query ?? {}).flatMap(([key, value]) => [value].flat().map(item => [key, item])));
        const response = await callers[row.caller ?? row.role].fetch("https://api.clockify.me/api/v1" + path + (search.size ? "?" + search : ""),
            { method: row.method, ...(body !== undefined && { body: JSON.stringify(body) }) });
        // The recording also lists fields that the run did not make. Its own lists are the ones that the twin can hold.
        const fields = row.path.endsWith("/custom-fields"), foreign = fields && Array.isArray(row.response);
        const known = answer => foreign && Array.isArray(answer) ? answer.filter(({ id }) => !id.startsWith("field-")) : answer;
        const exact = oneRecord.test(row.path);
        // The twin's project holds no clientName, so only an invoice shows the client's name and address.
        const compared = row.path.includes("/invoices") ? [...others, "clientName", "clientAddress"] : others;
        const actual = memberIds(exact || row.method !== "GET" ? known(await response.json().catch(() => null)) :
            tables.flatMap(table => twin.state[table]).find(record => path.endsWith(record.id)));
        const learn = (recorded, mine) => {
            if (recorded?.id && mine?.id && !ids.has(recorded.id)) ids.set(recorded.id, mine.id);
            if (recorded?.currencyId && mine?.currencyId) ids.set(recorded.currencyId, mine.currencyId);
        };
        learn(row.response, actual);
        const expected = memberIds(local(foreign ? row.response.filter(({ id }) => ids.has(id)) : row.response));
        if (!exact && Array.isArray(expected)) continue;
        const kept = (recorded, mine) => recorded && mine && typeof recorded === "object" && typeof mine === "object" ?
            Object.fromEntries(Object.keys(recorded).filter(key => exact || compared.includes(key)).map(key => [key, recorded[key] === "redacted" ? "redacted" : mine[key]])) : mine;
        const wanted = recorded => exact || !recorded || row.status >= 400 ? recorded :
            Object.fromEntries(Object.entries(recorded).filter(([key]) => compared.includes(key)));
        const byId = query?.["sort-column"] === "ID" || (fields && (row.path.includes("/projects/") || row.method === "GET"));
        const status = exact || row.method !== "GET" ? response.status : row.status;
        const page = row.headers?.["last-page"] ?? null;
        try {
            if (exact) assertCited(twin.requests.at(-1), row);
            if (exact && status < 300 && !recordsCode(row.response)) assert.ok(!recordsCode(actual), "The answer holds a currencyCode that Clockify leaves out.");
            if (query?.["sort-column"] === "ID") assert.deepEqual(idOrder(expected, row.response), idOrder(actual, row.response));
            assert.deepEqual({ status, page: page && response.headers.get("Last-Page"),
                answer: status >= 400 ? actual : Array.isArray(expected) && Array.isArray(actual) ? settled(actual, byId).map((item, i) => kept(settled(expected, byId)[i] ?? item, item)) : kept(expected, actual) },
            { status: row.status, page, answer: Array.isArray(expected) ? settled(expected, byId).map(wanted) : wanted(expected) });
        } catch (error) {
            failures.push(index + " " + row.role + " " + row.case + "\n" + error.message);
        }
    }
    assert.equal(failures.length, 0, failures.length + " of " + rows.length + " rows differ\n" + failures.join("\n"));
}

test("clients answer as recorded", () => replay("directory-clients.json", { others: ["clientId", "archived", "status"], applied: ["member.of-private"],
    users: { "000000000000000000000011": "member", "000000000000000000000012": "team_manager" } }));
test("a client's currency and links answer as recorded", () => replay("directory-client-links.json", { others: ["clientId", "archived"],
    applied: ["project.assign-group"], users: { "000000000000000000000011": "member" } }));
test("tags answer as recorded", () => replay("directory-tags.json", { others: ["tagIds"] }));
test("user groups answer as recorded", () => replay("directory-user-groups.json", { others: ["name", "memberships"], applied: ["project.assign-group"],
    users: { "000000000000000000000008": "owner", "000000000000000000000010": "member", "000000000000000000000011": "team_manager" } }));
test("custom fields answer as recorded", () => replay("directory-custom-fields.json", {}));
test("each role's field lists, and the defaults of an update, answer as recorded", () => replay("directory-custom-field-use.json", {}));
test("required fields and the statuses that a project gives answer as recorded", () => replay("directory-custom-field-required.json", {}));
test("both reads of the workspace list each person once, whether the seed states the membership with the person or with the workspace", async () => {
    // live-roles.json rows 4 to 7: the rows have this form, and the list of workspaces shows no role a rate.
    const form = ["costRate", "hourlyRate", "membershipStatus", "membershipType", "targetId", "userId"], rate = { amount: 5000, currency: "USD" };
    const e = createClockifyEmulator({ role: "owner", decisions: "model" }), other = e.fixtures.otherUserId, own = e.state.users.find(({ id }) => id === other).memberships[0];
    Object.assign(own, { hourlyRate: rate });
    const members = async (actor, path) => [await (await actor.fetch(path)).json()].flat()[0].memberships;
    const check = async (what) => {
        for (const [actor, shown] of [[e, rate], [e.asUser(other, { settings: e.settings }), null]]) {
            const listed = await members(actor, "/workspaces"), read = await members(actor, "/workspaces/" + e.workspaceId);
            assert.deepEqual([listed, read].map(rows => rows.map(({ userId }) => userId).sort()), [[e.userId, other].sort(), [e.userId, other].sort()], what);
            assert.deepEqual(Object.keys(listed[0]).sort(), form, what);
            assert.deepEqual([listed, read].map(rows => rows.find(({ userId }) => userId === other).hourlyRate), [null, shown], what);
        }
    };
    await check("with the person");
    e.workspace.memberships.push({ ...own });
    await check("in both places");
});

test("a deactivated person counts as one in each rule, whether the seed states the membership with the person or with the workspace", async () => {
    const period = { start: "2026-12-14T00:00:00Z", end: "2026-12-18T23:59:59.999Z" };
    for (const place of ["person", "workspace"]) {
        const e = createClockifyEmulator({ role: "owner", decisions: "model", now: "2026-12-21T12:00:00Z" });
        const member = e.asRole("member").userId, manager = e.asRole("team_manager").userId, person = id => e.state.users.find(user => user.id === id);
        const own = { userId: member, targetId: e.workspaceId, membershipType: "WORKSPACE", membershipStatus: "INACTIVE" };
        e.workspace.memberships = place === "workspace" ? [own] : [];
        person(member).memberships = place === "person" ? [own] : [];
        person(manager).roles = [{ role: "TEAM_MANAGER", entities: [{ id: member }] }];
        e.state.assignments.push({ id: "0000000000000000000000a1", workspaceId: e.workspaceId, userId: member, projectId: e.fixtures.projects.public.id,
            period: { start: "2026-12-15T00:00:00Z", end: "2026-12-16T00:00:00Z" }, hoursPerDay: 4, published: true });
        const send = async (path, body) => (await e.fetch("/workspaces/" + e.workspaceId + path, body && { method: "POST", body: JSON.stringify(body) })).json();
        const attendance = await send("/reports/attendance", { dateRangeStart: period.start, dateRangeEnd: period.end, attendanceFilter: { page: 1, pageSize: 50 } });
        assert.deepEqual([attendance.entities.length > 0, attendance.entities.some(({ userId }) => userId === member)], [true, false], place);
        const totals = "/scheduling/assignments/user-filter/totals", page = { ...period, page: 1, pageSize: 50 };
        assert.deepEqual((await send(totals, page)).filter(({ userId }) => userId === member).map(({ userStatus }) => userStatus), ["INACTIVE"], place);
        assert.equal((await send(totals, { ...page, userFilter: { ids: [member], contains: "CONTAINS", status: "ACTIVE" } })).parameter, "body.userFilter.status", place);
        const { roles: [{ entities: [managed] }] } = (await send("/users?include-roles=true")).find(({ id }) => id === manager);
        assert.deepEqual([managed.id, managed.membershipStatus], [member, "INACTIVE"], place);
    }
});

test("a member lists no user groups when only admins open the team page", async () => {
    // capabilities-sweep-member-team-off-20261214043658590.json rows 1122, 1144 and 1166.
    const twin = createClockifyEmulator({ settings: { ...emulatorSettings(), adminOnlyPages: ["TEAM"] } });
    const status = async role => (await twin.asRole(role).fetch("/workspaces/" + twin.workspaceId + "/user-groups")).status;
    assert.deepEqual(await Promise.all(["team_manager", "project_manager", "member"].map(status)), [200, 200, 403]);
});
test("an update keeps the currency of a client when the workspace does not list that currency", async () => {
    // capabilities-validation-sweep-holdout-d-entities-20261214154159073.json row 206.
    const client = { id: "0000000000000000000000c1", name: "zz-before", archived: true, currencyId: "0000000000000000000000c2" };
    const twin = createClockifyEmulator({ settings: emulatorSettings(), seed: { clients: [client] } });
    const reply = await twin.fetch("/workspaces/" + twin.workspaceId + "/clients/" + client.id, { method: "PUT",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "zz-after", archived: true }) });
    const { name, archived, currencyId } = await reply.json();
    assert.deepEqual([reply.status, name, archived, currencyId], [200, "zz-after", true, client.currencyId]);
});

const json = body => ({ headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const restricted = { ...emulatorSettings(), onlyAdminsCreateProject: true,
    entityCreationPermissions: { ...emulatorSettings().entityCreationPermissions, whoCanCreateProjectsAndClients: "ADMINS" } };
const id = last => "0000000000000000000000" + last;
const client = { id: id("c1"), name: "zz-one", archived: false }, group = { id: id("b1"), name: "zz-group", userIds: [], teamManagers: [] };
const field = (last, name, more) => ({ id: id(last), name, type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE", required: false, ...more });
const seedOf = ({ clients = [client], groups = [group], ...more } = {}) => ({ clients, groups, tags: [{ id: id("a1"), name: "zz-tag", archived: false }],
    customFields: [field("f1", "zz-first"), field("f2", "zz-second"), field("f3", "zz-user", { entityType: "USER" })], projects: [], tasks: [], entries: [], ...more });

/**
 * Sends one request to a new twin, with recorded and with model decisions, and returns both answers. With `euro` the
 * workspace has the default currency USD and the second one EUR, and the text "EUR" in the seed and the body stands for its ID.
 */
async function ask({ role = "owner", settings = emulatorSettings(), scope, seed = {}, euro, roles }, method, tail, body) {
    const answers = [];
    for (const decisions of ["recorded", "model"]) {
        const twin = createClockifyEmulator({ settings, decisions });
        if (euro) twin.configure({ currencies: [{ code: "USD", isDefault: true }, { code: "EUR" }] });
        const { currencies } = await (await twin.fetch("/workspaces/" + twin.workspaceId)).json();
        const local = value => euro ? JSON.parse(JSON.stringify(value).replaceAll('"EUR"', JSON.stringify(currencies.find(({ code }) => code === "EUR").id))) : value;
        for (const [table, rows] of Object.entries(local(seedOf(seed)))) {
            twin.state[table].splice(0, Infinity, ...rows.map(row => ({ workspaceId: twin.workspaceId, ...structuredClone(row) })));
        }
        if (roles) twin.state.users.push({ id: id("d1"), name: "Manager", status: "ACTIVE", roles });
        const caller = roles ? twin.asUser(id("d1"), { settings, scope }) : twin.asRole(role, { scope });
        const reply = await caller.fetch("/workspaces/" + twin.workspaceId + tail, { method, ...(body && json(local(body))) });
        answers.push({ sent: local(body ?? null), status: reply.status, answer: await reply.json(), parameter: twin.requests.at(-1).refusal?.parameter });
    }
    return answers;
}

test("a request that no recording decides answers 501 and names what decides", async () => {
    const linked = { clients: [client], projects: [{ id: id("e1"), name: "zz-private", clientId: client.id, public: false, archived: false, memberships: [] }] };
    const manager = role => [{ role, entities: [{ id: id("e1") }] }];
    const tm = { role: "team_manager", settings: restricted }, pm = { role: "project_manager", settings: restricted };
    const managed = { seed: { groups: [{ ...group, teamManagers: [{ userId: id("d1") }] }] } };
    const { adminOnlyPages: _, ...noPages } = emulatorSettings();
    const at = "/clients/" + client.id, tag = "/tags/" + id("a1"), first = "/custom-fields/" + id("f1"), groups = "/user-groups";
    const named = body => ({ name: "zz-new", ...body }), text = body => ({ name: "zz-new", type: "TXT", ...body });
    const cases = [
        // A JSON type that no recorded write has.
        ...[["email", true], ["note", true], ["address", true], ["ccEmails", 5], ["ccEmails", [5]], ["archived", 1], ["currencyId", 5], ["name", 5]]
            .flatMap(([key, value]) => [["POST", "/clients"], ["PUT", at]].map(([method, tail]) => [{}, method, tail, named({ [key]: value }), "body." + key])),
        ...[["archived", 1], ["name", 5]].flatMap(([key, value]) => [["POST", "/tags"], ["PUT", tag]].map(([method, tail]) => [{}, method, tail, named({ [key]: value }), "body." + key])),
        [{}, "POST", groups, { name: 5 }, "body.name"], [{}, "PUT", groups + "/" + group.id, { name: 5 }, "body.name"],
        [{}, "POST", groups + "/" + group.id + "/users", { userId: true }, "body.userId"],
        ...[["description", 5], ["placeholder", true], ["onlyAdminCanEdit", 1], ["allowedValues", [1, 2]], ["required", 1], ["status", true], ["entityType", true], ["type", true], ["name", 5], ["workspaceDefaultValue", {}]]
            .flatMap(([key, value]) => [["POST", "/custom-fields"], ["PUT", first]].map(([method, tail]) => [{}, method, tail, text({ [key]: value }), "body." + key])),
        [{ seed: linked }, "PATCH", "/projects/" + id("e1") + first, { status: true }, "body.status"],
        // A list parameter that no recording shows at work on this list, or that is sent twice.
        [{}, "GET", groups + "?archived=false", undefined, "query.archived"], [{}, "GET", groups + "?excluded-ids=" + group.id, undefined, "query.excluded-ids"],
        [{}, "GET", groups + "?name=zz&strict-name-search=true", undefined, "query.strict-name-search"],
        [{}, "GET", "/clients?excluded-ids=" + client.id, undefined, "query.excluded-ids"],
        [{}, "GET", "/clients?name=zz-one&name=zz-two", undefined, "query.name"], [{}, "GET", "/tags?archived=true&archived=false", undefined, "query.archived"],
        [{}, "GET", "/custom-fields?name=a&name=b", undefined, "query.name"], [{ seed: linked }, "GET", "/projects/" + id("e1") + "/custom-fields?status=VISIBLE&status=VISIBLE", undefined, "query.status"],
        // The currency of a client.
        [{ euro: true }, "POST", "/clients", named({ currencyId: "EUR" }), "body.currencyId"],
        [{ euro: true, seed: { clients: [{ ...client, currencyId: "EUR" }] } }, "PUT", at, named(), "body.currencyId"],
        // The clients that a role sees.
        [tm, "GET", "/clients", undefined, "scope.teamManagerCreation"], [tm, "GET", at, undefined, "scope.teamManagerCreation"],
        [pm, "GET", "/clients", undefined, "role"], [pm, "GET", at, undefined, "role"],
        [{ ...tm, seed: { clients: [{ ...client, note: "zz" }], projects: [{ ...linked.projects[0], public: true }] } }, "GET", at, undefined, "scope.teamManagerCreation"],
        [{ role: "member", seed: { clients: [{ ...client, note: "zz" }] } }, "GET", at, undefined, "seed.clients"],
        ...["/clients", at].map(tail => [{ roles: manager("TEAM_MANAGER"), settings: restricted, scope: { teamManagerCreation: false }, seed: linked }, "GET", tail, undefined, "seed.projects"]),
        ...["PROJECT_MANAGER", "TEAM_MANAGER"].map(role => [{ roles: manager(role), seed: linked }, "GET", "/projects/" + id("e1") + "/custom-fields", undefined, "seed.projects"]),
        // User groups.
        [managed, "GET", groups, undefined, "seed.groups"], [managed, "GET", groups + "?includeTeamManagers=true", undefined, "seed.groups"],
        [managed, "PUT", groups + "/" + group.id, { name: "zz-new" }, "seed.groups"], [managed, "DELETE", groups + "/" + group.id, undefined, "seed.groups"],
        [{ role: "member", settings: noPages }, "GET", groups, undefined, "settings.adminOnlyPages"],
        // A name of a wrong length is recorded for the owner only (directory-user-groups.json rows 5 to 7), and a missing one for every role.
        ...["project_manager", "team_manager", "member"].flatMap(role => ["", " ", "z".repeat(101)].flatMap(name =>
            [["POST", groups], ["PUT", groups + "/" + group.id]].map(([method, tail]) => [{ role }, method, tail, { name }, "body.name"]))),
        // A client update that names the client's projects.
        [{ seed: linked }, "PUT", at + "?archive-projects=true", named(), "body.archived"], [{ seed: linked }, "PUT", at + "?mark-tasks-as-done=true", named({ archived: true }), "query.mark-tasks-as-done"],
        // Custom fields.
        [{}, "PUT", first, { name: "zz-second", type: "TXT" }, "body.name"], [{}, "POST", "/custom-fields", { name: "zz-user", type: "TXT" }, "body.name"],
        [{ role: "project_manager" }, "GET", "/custom-fields", undefined, "role"],
        [{ settings: { ...emulatorSettings(), kioskEnabled: true } }, "PUT", first, text({ status: "VISIBLE", required: true, onlyAdminCanEdit: false }), "settings.kioskEnabled"],
        [{}, "PUT", "/custom-fields/" + id("f3"), text({ status: "VISIBLE", required: true }), "body.onlyAdminCanEdit"],
    ];
    const failures = [];
    for (const [state, method, tail, body, parameter] of cases) {
        for (const got of await ask(state, method, tail, body)) if (got.status !== 501 || got.parameter !== parameter) failures.push([method, tail, JSON.stringify(body), got.status, got.parameter, "not", parameter].join(" "));
    }
    assert.deepEqual(failures, []);
});

test("the recorded neighbours of those requests keep their answers", async () => {
    const names = async (...request) => (await ask(...request)).map(({ answer }) => answer.map(row => row.name));
    const statuses = async (...request) => (await ask(...request)).map(({ status }) => status);
    // directory-user-groups.json row 47 and directory-clients.json row 38: an unknown parameter changes nothing.
    assert.deepEqual(await names({}, "GET", "/user-groups?zz-unknown=1"), [["zz-group"], ["zz-group"]]);
    // repeats-roles-member.json row 13: strict-name-search on a client list where no name holds the text.
    assert.deepEqual(await names({}, "GET", "/clients?name=zz-none&strict-name-search=true"), [[], []]);
    // live-everyday-gaps.json rows 90 and 91: it also changes nothing where a longer name holds the text.
    for (const strict of [true, false]) assert.deepEqual(await names({}, "GET", "/clients?name=zz&strict-name-search=" + strict), [["zz-one"], ["zz-one"]]);
    // capabilities-sweep-member-projects-off-20261214024724146.json rows 57 and 246: a project manager who may create clients.
    const settings = { ...restricted, entityCreationPermissions: { ...restricted.entityCreationPermissions, whoCanCreateProjectsAndClients: "ADMINS_AND_PROJECT_MANAGERS" } };
    assert.deepEqual(await names({ role: "project_manager", settings }, "GET", "/clients"), [["zz-one"], ["zz-one"]]);
    assert.deepEqual(await statuses({ role: "project_manager", settings }, "GET", "/clients/" + client.id), [200, 200]);
    // reports-verify-20261213035909229.json row 8: an update to a second currency of the workspace.
    const moved = await ask({ euro: true }, "PUT", "/clients/" + client.id, { name: "zz-one", archived: false, currencyId: "EUR" });
    for (const { status, answer, sent } of moved) assert.deepEqual([status, answer.currencyId], [200, sent.currencyId]);
    // clears-roles-member.json row 5 and write-refusals-repeat-people.json: the missing name of a user group comes before the role.
    for (const role of ["project_manager", "team_manager", "member"]) {
        for (const { status, answer } of await ask({ role }, "PUT", "/user-groups/" + group.id, {})) assert.deepEqual([status, answer.message], [400, "User group name is required"], role);
    }
    // directory-custom-fields.json row 121: a time-entry field takes the name of a USER field.
    assert.deepEqual(await statuses({}, "PUT", "/custom-fields/" + id("f1"), { name: "zz-user", type: "TXT" }), [200, 200]);
});

test("an empty text and null in a field of a client or a group get the recorded answer", async () => {
    const judged = row => /^(?:client|group)\./.test(row.case);
    for (const name of ["live-empty-texts", "live-null-fields"]) assert.deepEqual(await differences(name, judged, sameReply), [], name);
    // Null in these two fields is recorded only for the update of an active client.
    const seed = { clients: [{ ...client, archived: true }] };
    for (const [state, method, path, body, field] of [[{ seed }, "PUT", "/clients/" + client.id, { name: "zz-one", archived: null }, "archived"],
        [{}, "POST", "/clients", { name: "zz-two", archived: null }, "archived"], [{}, "POST", "/clients", { name: "zz-two", ccEmails: null }, "ccEmails"]]) {
        for (const { status, parameter } of await ask(state, method, path, body)) assert.deepEqual([status, parameter], [501, "body." + field], method + " " + field);
    }
});

test("a policy that keeps a creation from a member counts also while the older flag is false", async () => {
    // capabilities-creation-20261213063218389.json rows 31, 32, 37 and 39 have the refusals of a member while both say so.
    for (const who of ["ADMINS", "ADMINS_AND_PROJECT_MANAGERS"]) {
        const settings = { ...emulatorSettings(), entityCreationPermissions: { whoCanCreateTasks: who, whoCanCreateProjectsAndClients: who, whoCanCreateTags: who } };
        assert.deepEqual([settings.onlyAdminsCreateProject, settings.onlyAdminsCreateTag, settings.onlyAdminsCreateTask], [false, false, false]);
        const e = createClockifyEmulator({ rateLimit: false, role: "member", settings }), root = "/workspaces/" + e.workspaceId, before = structuredClone(e.state);
        for (const path of ["/projects", "/clients", "/tags", `/projects/${e.fixtures.projects.public.id}/tasks`]) {
            const { status } = await e.fetch(root + path, { method: "POST", body: JSON.stringify({ name: "New" }) });
            assert.equal(status, 403, who + " " + path);
        }
        assert.deepEqual([e.state.clients, e.state.tags], [before.clients, before.tags]);
    }
});
