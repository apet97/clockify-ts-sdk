// Time-entry rules that emulator-entry-rules.test.mjs does not replay. Each table names the recorded rows. The twin gets the
// recorded request, with the recorded role, settings and IDs, and must give the recorded answer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createClockifyEmulator } from "../emulator.mjs";

const files = new Map();
const load = file => {
    if (!files.has(file)) files.set(file, JSON.parse(readFileSync(new URL("../../spec/evidence/" + file + ".json", import.meta.url), "utf8")));
    return files.get(file);
};
const walk = "cassettes/elevation/developer-walk-001-20261221210901542";
const id = n => String(n).padStart(24, "0");
const developer = load("recordings/entry-rules-2026-12-22").context.workspaceSettings;
const past = { start: "2023-11-06T09:00:00Z", end: "2023-11-06T10:00:00Z", duration: "PT1H" };
const project = (n, more) => ({ id: id(n), name: "zz-" + n, public: true, archived: false, billable: false, memberships: [], ...more });
const entry = (n, userId, more) => ({ id: id(n), userId, projectId: null, taskId: null, tagIds: [], billable: false, type: "REGULAR", description: "",
    timeInterval: past, isLocked: false, customFieldValues: [], ...more });
const field = (n, type, more) => ({ id: id(n), name: "zz-" + n, type, entityType: "TIMEENTRY", status: "VISIBLE", required: false, ...more });

/** A workspace with the recorded workspace ID, seen by one user of the role. `state` replaces whole tables. */
function twin({ role = "owner", me = id(9001), settings, plan = "ENTERPRISE", entities, state = {}, ...options } = {}) {
    const seed = role === "team_manager" ? { users: [{ id: me, name: "zz-manager", status: "ACTIVE", roles: [{ role: "TEAM_MANAGER", ...(entities && { entities }) }] }] } : {};
    const e = createClockifyEmulator({ rateLimit: false, plan, role, userId: me, workspaceId: id(1), settings: { ...developer, forceProjects: false, ...settings }, seed, ...options });
    Object.assign(e.state, { entries: [], ...state });
    e.send = async (method, path, body) => {
        const response = await e.fetch(path, { method, ...(body !== undefined && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });
        const text = await response.text();
        return { status: response.status, reply: text ? JSON.parse(text) : null, log: e.requests.at(-1), guessed: response.headers.get("X-Clockify-Emulator-Evidence") === "inferred" };
    };
    return e;
}
const target = ({ request: { path, query } }) => path + (query && Object.keys(query).length ? "?" + new URLSearchParams(Object.entries(query)
    .flatMap(([key, values]) => [values].flat().map(value => [key, value]))) : "");

test("a request that Clockify refused gets the recorded status, code and message", async () => {
    const timer = { ...past, end: null, duration: null };
    const running = (n, more) => ({ entries: [entry(9100, id(n), { timeInterval: timer, projectId: id(3), ...more })], projects: [project(3)] });
    const limits = "recordings/input-limits-", errors = "recordings/write-errors-", settings = "recordings/settings-variation";
    const cases = [
        // forced fields of a new entry and of a stop
        [settings, 1, "owner", { state: { projects: [project(2)] } }], [settings, 4, "team_manager", { state: { projects: [project(2)] } }],
        [settings, 5, "owner", { state: { projects: [project(3)] } }], [settings, 7, "member", { state: { projects: [project(3)] } }],
        [settings, 31, "member", { state: { projects: [project(10)] } }],
        [settings, 10, "owner", { me: id(4), state: running(4) }], [settings, 14, "team_manager", { state: running(9001) }],
        [settings, 33, "member", { me: id(15), state: running(15) }],
        // lists of entry IDs
        [errors + "admin", 95, "admin"], [errors + "member", 95, "member"],
        [limits + "admin", 32, "admin"], [limits + "member", 32, "member"], [limits + "admin", 31, "admin"], [limits + "member", 31, "member"],
        // users of the path
        [errors + "admin", 107, "admin"], [errors + "member", 107, "member"], [errors + "admin", 114, "admin"], [errors + "admin", 106, "admin"],
        [errors + "admin", 110, "admin"], [errors + "admin", 113, "admin"], [errors + "admin", 117, "admin"], [errors + "admin", 120, "admin"],
        [errors + "admin", 85, "admin"], [errors + "member", 85, "member"],
        // page sizes
        ...[["owner", 195], ["admin", 195], ["team-manager", 171], ["project-manager", 171], ["member", 171]].flatMap(([role, row]) =>
            [row, row + 1].map(n => ["recordings/reads-role-" + role + "-paging", n, role.replace("-", "_")])),
        ...[[790, "member", 10], [1019, "owner", 2], [1432, "team_manager", 6], [1956, "owner", 2], [2319, "admin", 8]].map(([n, role, me]) =>
            [walk, n, role, { me: id(me) }]),
    ];
    for (const [file, n, role, options = {}] of cases) {
        const recorded = load(file).rows[n];
        const me = options.me ?? (/^\/workspaces\/[^/]+\/user\//.test(recorded.request.path) && options.state?.entries ? recorded.request.path.split("/")[4] : undefined);
        const state = options.state?.entries ? { ...options.state, entries: options.state.entries.map(row => ({ ...row, userId: me ?? row.userId })) } : options.state;
        const e = twin({ role, settings: recorded.setting, ...options, ...(me && { me }), state });
        const { status, reply } = await e.send(recorded.method, target(recorded), recorded.request.body);
        // The walk kept no text. live-other-entries.json row 54 has it for the same request.
        const text = recorded.response.message ?? "Page size must be a positive value";
        assert.deepEqual([status, reply.code, reply.message], [recorded.status, recorded.response.code, text], file + "#rows/" + n);
    }
    // effects-w-e1.json#rows/30 (administrator) and 68 (team manager) keep the path without its query. A request without the parameter has
    // another text (live-timers.json row 30).
    for (const [n, role] of [[30, "admin"], [68, "team_manager"]]) {
        const recorded = load("recordings/effects-w-e1").rows[n];
        const e = twin({ role });
        const { status, reply } = await e.send("DELETE", `/workspaces/${id(1)}/user/${id(9001)}/time-entries?time-entry-ids=`);
        assert.deepEqual([status, reply.message], [recorded.status, recorded.response.message], role);
    }
});

test("a write of an entry answers as in the recorded session", async () => {
    const edits = "sweep-manager-edit-20261214023458281", fixed = "sweep-locks-fixed-20261215210326909", stopwatch = "sweep-targets-timer-mode-20261214070656640";
    const automatic = "sweep-locks-automatic-20261215210538862", compact = "sweep-compact-duration-core-20261214073807902";
    const spot = "spot-check-sweep-checks-", reference = "sweep-reference-entries-20261214003318425", zone = "America/Los_Angeles";
    // The caller's ID, the owner of the entry that the request names, and what the recording hides or states elsewhere.
    const cases = [
        // canManagerEditUsersTime: a team manager writes for the people that it manages
        [edits, 400, { me: 8 }], [edits, 402, { me: 8, owner: 2 }], [edits, 2078, { me: 8, entities: [{ id: id(9) }] }],
        [edits, 2149, { me: 8, owner: 9, entities: [{ id: id(9) }] }], [edits, 2151, { me: 8, owner: 9 }],
        [edits, 2110, { me: 8, entities: [{ id: id(9) }] }], [edits, 2114, { me: 8, owner: 10, entities: [{ id: id(9) }] }],
        [edits, 2184, { me: 8, owner: 10, entities: [] }],
        // a lock date, fixed and set by an automatic lock
        ...[fixed, automatic].flatMap(file => [[file, 27, { me: 2 }], [file, 36, { me: 2, owner: 2 }], [file, 62, { me: 2 }], [file, 97, { me: 8 }]]),
        // whole minutes, timer-only tracking
        [compact, 427, { me: 2, timer: "2026-12-14" }], [stopwatch, 821, { me: 2, owner: 2 }], [stopwatch, 852, { me: 8, owner: 8 }],
        [spot + "20261216080727443", 117, { me: 2, owner: 2 }], [spot + "20261216082635429", 34, { me: 7, owner: 7 }],
        // a copy that lacks a forced field; the recorder writes "Example" for a description that it hides
        ["sweep-targets-forcedescription-20261213234252937", 85, { me: 2, owner: 2 }], ["sweep-targets-forcedescription-20261213234252937", 103, { me: 9, owner: 9 }],
        ["sweep-targets-forceprojects-20261213234615970", 50, { me: 2, owner: 2 }], ["sweep-targets-forcetasks-20261213234654219", 54, { me: 2, owner: 2 }],
        ["sweep-targets-forcetags-20261213234340151", 50, { me: 2, owner: 2 }],
        // a stop without the forced description, the billable flag of a member's entry, a timer without its required field
        ["sweep-force-description-20261213214911121", 298, { me: 2, timer: "2026-12-13" }],
        [spot + "20261216010821390", 16, { me: 9 }], [spot + "20261216081730910", 45, { me: 2 }],
        // The owner's time zone is not that of the member. The bulk edit keeps the zone of the entry, and the copy takes the owner's.
        [reference, 222, { me: 2, zone }], [reference, 225, { me: 2, zone }],
    ];
    for (const [file, n, { me, owner, timer, entities, zone: timeZone }] of cases) {
        const session = load("cassettes/elevation/capabilities-" + file), recorded = session.rows[n];
        // Every record that an earlier reply of the session shows, in its last form.
        const tables = { projects: new Map(), tasks: new Map(), tags: new Map(), "custom-fields": new Map(), "time-entries": new Map() };
        for (const { method, path, status, request, response } of session.rows.slice(0, n)) {
            const kind = path.split("/").filter(part => Object.hasOwn(tables, part)).at(-1);
            if (!kind || status >= 300) continue;
            if (method === "DELETE") tables[kind].delete(request.path.split("/").at(-1));
            else for (const row of [response].flat()) if (row?.id) tables[kind].set(row.id, { ...tables[kind].get(row.id), ...row });
        }
        const { "time-entries": entries, "custom-fields": customFields, ...rest } = tables;
        const named = /time-entries\/(0{20}\d{4})/.exec(recorded.request.path)?.[1] ?? [recorded.request.body].flat()[0]?.id;
        const held = [...entries.values()].filter(row => timer ? row.timeInterval?.end === null && row.userId === id(me) : row.id === named)
            .map(row => ({ ...row, ...(owner && { userId: id(owner) }), description: row.description === "Example" ? "" : row.description }));
        const e = twin({ role: recorded.role, me: id(me), plan: recorded.plan, entities, timeZone, settings: { forceProjects: false, ...session.settings[recorded.settings] },
            state: { ...Object.fromEntries(Object.entries(rest).map(([kind, rows]) => [kind, [...rows.values()]])), customFields: [...customFields.values()], entries: held } });
        const other = /\/user\/(0{20}\d{4})/.exec(recorded.request.path)?.[1] ?? (owner && id(owner));
        for (const user of [other, ...(entities ?? []).map(item => item.id)]) {
            if (user && !e.state.users.some(row => row.id === user)) e.state.users.push({ id: user, name: "zz-" + user, status: "ACTIVE", roles: [] });
        }
        const { status, reply, log } = await e.send(recorded.method, target(recorded), recorded.request.body);
        const name = file + "#rows/" + n;
        assert.deepEqual([status, status < 400 ? undefined : reply.code], [recorded.status, recorded.status < 400 ? undefined : recorded.code], name + " " + reply?.message);
        assert.equal(log.kind, "observed", name);
        for (const [at, want] of (recorded.status < 300 ? [recorded.response].flat() : []).entries()) {
            if (!want) continue;
            const got = [reply].flat()[at];
            assert.deepEqual([got.isLocked, got.billable, got.timeInterval.end, got.timeInterval.duration],
                [want.isLocked, want.billable, want.timeInterval.end, want.timeInterval.duration], name);
            if (timeZone) assert.equal(got.timeInterval.timeZone, want.timeInterval.timeZone, name);
        }
    }
});

test("an entry holds its tags in the order of their IDs, not in the order of the request", async () => {
    for (const [n, me] of [[32, 10], [1389, 2]]) {
        const { method, role, request, response } = load(walk).rows[n], tagIds = request.body.tagIds;
        const held = method === "PUT" ? [{ ...response, tagIds: [] }] : [];
        const e = twin({ role, me: id(me), state: { entries: held, tags: tagIds.map(tag => ({ id: tag, name: "zz-" + tag, archived: false })),
            projects: [{ ...project(24), id: response.projectId ?? id(24) }] } });
        const { reply } = await e.send(method, request.path, request.body);
        assert.deepEqual(reply.tagIds, response.tagIds, walk + "#rows/" + n + " " + reply.message);
        assert.deepEqual(reply.tagIds, tagIds.toReversed());
    }
});

test("a seeded entry without a time zone gets that of its person when an update or a stop writes it", async () => {
    // Each whole recorded entry has a zone. The replies that show none keep only 4 to 7 fields (invoice-units.json, omit-defaults.json, omit-defaults-roles.json).
    const e = twin({ timeZone: "America/New_York" }), [me, member] = [e.userId, id(9002)], entries = "/workspaces/" + id(1) + "/time-entries";
    e.state.users.push({ id: member, name: "zz-member", status: "ACTIVE", roles: [], settings: { timeZone: "Asia/Tokyo" } });
    e.state.entries.push(entry(9101, member), entry(9102, me, { timeInterval: { ...past, start: "2026-12-16T09:00:00Z", end: null, duration: null } }));
    const zoned = ({ status, reply: { timeInterval } }) => [status, timeInterval.timeZone, timeInterval.zonedStart, timeInterval.zonedEnd];
    const { start, end } = past;
    // The owner corrects the entry of the member, whose day in Tokyo has already 18 hours.
    assert.deepEqual(zoned(await e.send("PUT", entries + "/" + id(9101), { start, end, description: "again" })), [200, "Asia/Tokyo", "2023-11-06T18:00:00", "2023-11-06T19:00:00"]);
    assert.deepEqual(zoned(await e.send("PATCH", "/workspaces/" + id(1) + "/user/" + me + "/time-entries", { end: "2026-12-16T10:00:00Z" })),
        [200, "America/New_York", "2026-12-16T04:00:00", "2026-12-16T05:00:00"]);
});

test("a request whose answer no recording shows gets 501 and changes nothing", async () => {
    const { start, end } = past, own = id(9001), e1 = id(9100), base = "/workspaces/" + id(1), all = base + "/time-entries", one = all + "/" + e1, bulk = base + `/user/${own}/time-entries`;
    const fields = [field(1, "NUMBER"), field(2, "CHECKBOX"), field(3, "DROPDOWN_SINGLE", { allowedValues: ["A", "B"] }),
        field(4, "DROPDOWN_MULTIPLE", { allowedValues: ["A", "B"] }), field(5, "LINK"), field(6, "TXT")];
    const values = { 1: "7", 2: "true", 3: "zzz", 4: ["zzz"], 5: 5, 6: null };
    const withFields = { state: { customFields: fields, entries: [entry(9100, own, { customFieldValues: [{ customFieldId: id(6), timeEntryId: e1, value: "x", name: "zz-6", type: "TXT" }] })] } };
    const running = { state: { entries: [entry(9100, own, { timeInterval: { ...past, end: null } })] } };
    const complete = { start, end, billable: false }, held = { state: { entries: [entry(9100, own)] } };
    const other = id(9002), mixed = { state: { entries: [entry(9100, own), entry(9101, other)] } };
    const locked = { role: "member", settings: { lockTimeEntries: "2024-01-01T00:00:00Z" } };
    const approved = { state: { ...held.state, approvals: [{ id: id(1), status: { state: "APPROVED" }, owner: { userId: own }, dateRange: { start: "2023-11-06T00:00:00Z", end: "2023-11-12T23:59:59Z" } }] } };
    const cases = {
        ...Object.fromEntries(Object.entries(values).flatMap(([n, value]) => [["POST", all], ["PUT", one]].map(([method, path]) =>
            [`${method} value of field ${n}`, [withFields, method, path, { ...complete, customFields: [{ customFieldId: id(n), value }] }]]))),
        "required field": [{ state: { customFields: [field(1, "TXT", { required: true })] } }, "POST", all, complete],
        "stop without a required value": [{ state: { ...running.state, customFields: [field(1, "TXT", { required: true })] }, decisions: "recorded" }, "PATCH", bulk, { end }],
        "bulk edit of a billable entry without its flag": [{ state: { entries: [entry(9100, own, { billable: true })] } }, "PUT", bulk, [{ id: e1, start, end }]],
        "timer over one that starts later": [{ state: { entries: [entry(9100, own, { timeInterval: { start: "2027-01-01T00:00:00Z", end: null } })] } }, "POST", all, { start }],
        "timer over another where durations show whole minutes": [{ ...running, settings: { durationFormat: "COMPACT" } }, "POST", all, { start }],
        "a plan that was not measured": [{ plan: "PRO" }, "POST", all, { start, end, billable: true }],
        "member's timer where only administrators change the flag": [{ role: "member", settings: { onlyAdminsCanChangeBillableStatus: true }, state: { projects: [project(2, { billable: true })] }, decisions: "model" }, "POST", all, { start, projectId: id(2) }],
        "tags as an object": [held, "POST", all, { ...complete, tagIds: {} }], "tags as an object in an update": [held, "PUT", one, { ...complete, tagIds: {} }],
        "tags as text in a bulk edit": [held, "PUT", bulk, [{ id: e1, ...complete, tagIds: "x" }]], "tags as an object in a bulk edit": [held, "PUT", bulk, [{ id: e1, ...complete, tagIds: {} }]],
        "a field value of null": [held, "POST", all, { ...complete, customFields: [null] }],
        "no list of entries": [{}, "POST", all + "/batch", { timeEntryIds: 1 }],
        "bulk edit without an ID and a start": [held, "PUT", bulk, [{ end }]],
        "bulk edit of the entries of two people as their manager": [{ role: "team_manager", settings: { canManagerEditUsersTime: true }, ...mixed }, "PUT", bulk, [{ id: e1, ...complete }, { id: id(9101), ...complete }]],
        "bulk delete of the entries of two people as their manager": [{ role: "team_manager", settings: { canManagerEditUsersTime: true }, ...mixed }, "DELETE", bulk + `?time-entry-ids=${e1}&time-entry-ids=${id(9101)}`],
        "copy in a locked period without a project": [{ ...locked, settings: { ...locked.settings, forceProjects: true }, ...held }, "POST", bulk + `/${e1}/duplicate`],
        "approved entry with an unknown project": [approved, "PUT", one, { ...complete, projectId: id(77) }],
        ...Object.fromEntries(["page-size=x", "page-size=-1", "page=-3"].map(query => [query, [{ decisions: "model" }, "GET", bulk + "?in-progress=true&" + query]])),
    };
    for (const [name, [options, method, path, body]] of Object.entries(cases)) {
        const e = twin(options), before = structuredClone(e.state.entries);
        const { status, reply } = await e.send(method, path, body);
        assert.equal(status, 501, name + ": " + JSON.stringify(reply));
        assert.deepEqual(e.state.entries, before, name);
    }
});

test("a write in an approved week is refused as recorded, or it gets a 501 with the reason", async () => {
    // live-open-approved-week.json row 55 (the owner's delete), and role-access-matrix.json row 163 (the owner's update), 347 and 348 (a member's update and delete) and 349 (a member's new entry). No other write is recorded.
    const { start, end } = past, own = id(9001), e1 = id(9100), e2 = id(9101), all = "/workspaces/" + id(1) + "/time-entries";
    const week = userId => ({ id: id(1), status: { state: "APPROVED" }, owner: { userId }, dateRange: { start: "2023-11-06T00:00:00Z", end: "2023-11-12T23:59:59Z" } });
    const text = { start, end, billable: false, description: "new" }, later = { start: "2023-11-14T09:00:00Z", end: "2023-11-14T10:00:00Z", duration: "PT1H" };
    const writes = who => {
        const list = `/workspaces/${id(1)}/user/${who}/time-entries`;
        return { update: ["PUT", all + "/" + e1, text], delete: ["DELETE", all + "/" + e1], deleteMany: ["DELETE", list + "?time-entry-ids=" + e1], bulk: ["PUT", list, [{ id: e1, ...text }]],
            duplicate: ["POST", `${list}/${e1}/duplicate`], invoiced: ["PATCH", all + "/invoiced", { timeEntryIds: [e1], invoiced: true }], stop: ["PATCH", list, { end }],
            createForUser: ["POST", list, text], move: ["PUT", all + "/" + e2, text], "move in a list": ["PUT", list, [{ id: e2, ...text }]] };
    };
    const adds = { create: ["POST", all, text], timer: ["POST", all, { start, billable: false }] };
    const matrix = "role-access-matrix.json#/rows/", recorded = { owner: { update: matrix + 163, delete: "recordings/live-open-approved-week.json#/rows/55" }, member: { update: matrix + 347, delete: matrix + 348 } }, refused = { status: 403, code: 4005, message: "Can't edit approved time entry." };
    for (const decisions of ["recorded", "model"]) for (const role of ["owner", "admin", "team_manager", "project_manager", "member"]) for (const whose of ["own", "other"]) {
        for (const name of Object.keys({ ...writes(own), ...(whose === "own" && adds) })) {
            const e = twin({ role, decisions, settings: { canManagerEditUsersTime: false } }), who = whose === "own" ? own : e.fixtures.otherUserId, what = [decisions, role, whose, name].join(" ");
            const [method, path, body] = { ...writes(who), ...adds }[name], time = name === "stop" ? { ...past, end: null, duration: null } : past;
            Object.assign(e.state, { entries: [entry(9100, who, { timeInterval: time }), entry(9101, who, { timeInterval: later })], approvals: [week(who)] });
            const before = structuredClone(e.state.entries), { status, reply, log, guessed } = await e.send(method, path, body), row = recorded[role]?.[name];
            if (role === "member" && name === "create") {
                assert.equal(status, 201, what);
                continue;
            }
            assert.deepEqual(e.state.entries, before, what);
            // A role that may not write another person's entry, or mark one as invoiced, is refused as everywhere.
            if (!["owner", "admin"].includes(role) && (whose === "other" || name === "invoiced")) assert.deepEqual([status, reply.code], [403, 501], what);
            // The owner's update and delete are recorded for the entry of a member, so the refusal for an own one is inferred.
            else if (row) assert.deepEqual([{ status, ...reply }, log.source, guessed], [refused, "spec/evidence/" + row, role === "owner" && whose === "own"], what);
            else assert.deepEqual([status, log.refusal?.parameter, /^No recording shows this write in an approved week\./.test(log.refusal?.reason)], [501, "seed.approvals", true], what);
        }
    }
    // A timer without a start begins now, in an approved week. One that starts after such a week stops the timer that runs in it. A lock date comes with an approval.
    const seen = async (options, ...request) => {
        const e = twin({ role: "member", now: "2023-11-08T12:00:00Z", decisions: "model", ...options, state: { approvals: [week(own)], ...options.state } }), before = structuredClone(e.state.entries);
        const { status, log } = await e.send(...request);
        assert.deepEqual(e.state.entries, before);
        return [status, log.refusal?.parameter];
    };
    const running = { entries: [entry(9100, own, { timeInterval: { ...past, end: null, duration: null } })] };
    assert.deepEqual(await seen({}, "POST", all, { billable: false }), [501, "seed.approvals"]);
    assert.deepEqual(await seen({ now: "2023-11-14T12:00:00Z", state: running }, "POST", all, { billable: false }), [501, "seed.approvals"]);
    assert.deepEqual(await seen({ settings: { lockTimeEntries: "2024-01-01T00:00:00Z" }, state: { entries: [entry(9100, own)] } }, "DELETE", all + "/" + e1), [501, "seed.approvals"]);
    assert.deepEqual(await seen({ state: { entries: [entry(9100, own)] } }, "PUT", all + "/" + e1, { end, billable: false }), [501, "seed.approvals"]);
});

test("before the lock date the lock answers, not the content of the request", async () => {
    // Only the single faults are recorded: the lock (settings-variation.json) and the content (entry-rules-2026-12-22.json).
    const { start, end } = past, own = id(9001), path = "/workspaces/" + id(1) + "/time-entries";
    const options = { role: "member", settings: { lockTimeEntries: "2024-01-01T00:00:00Z", forceProjects: true },
        state: { projects: [project(2, { public: false }), project(3)], entries: [entry(9100, own)] } };
    for (const [method, more] of [["PUT", { end: "2023-11-06T08:00:00Z", projectId: id(3) }], ["PUT", { projectId: id(77) }], ["PUT", { projectId: id(2) }], ["PUT", {}],
        ["POST", { projectId: id(2) }]]) {
        const { status, reply } = await twin(options).send(method, method === "PUT" ? path + "/" + id(9100) : path, { start, end, ...more });
        assert.deepEqual([status, reply.code], [403, 1003], method + " " + JSON.stringify(more));
    }
});

test("an administrator reads the rate of the member on the project, then the project's, then the member's in the workspace", async () => {
    const rules = load("recordings/entry-rules-2026-12-22").rows, walked = load(walk).rows;
    const rates = ({ hourlyRate, costRate }) => ({ hourlyRate, costRate });
    const [, own, withRates, costOnly] = [null, walked[0].response.memberships[0], walked[5].response, walked[8].response];
    const read = async (recorded, { projects, billable = true, member }) => {
        const me = recorded.userId, e = twin({ me, state: { projects } });
        e.workspace.memberships = [{ userId: me, membershipType: "WORKSPACE", membershipStatus: "ACTIVE", ...member }];
        e.workspace.workspaceSettings.isCostRateActive = true;
        const path = "/workspaces/" + id(1) + "/time-entries";
        const made = await e.send("POST", path, { start: past.start, end: past.end, projectId: recorded.projectId, billable });
        assert.equal(made.status, 201);
        return rates((await e.send("GET", path + "/" + made.reply.id)).reply);
    };
    // rows 379 and 380: before and after the member got a rate on the project
    const [before, after] = [rules[379].response, rules[380].response];
    const shared = { id: before.projectId, name: "zz-rates", public: true, archived: false, billable: true, ...rates(before) };
    assert.deepEqual(await read(before, { projects: [{ ...shared, memberships: [] }], member: rates(own) }), rates(before));
    assert.deepEqual(await read(after, { projects: [{ ...shared, memberships: [{ userId: after.userId, ...rates(after) }] }], member: rates(own) }), rates(after));
    // walk rows: a project with both rates and one with a cost rate only
    const projects = [withRates, costOnly].map(row => ({ name: "zz-" + row.id, public: true, archived: false, memberships: [], ...row }));
    for (const shown of [...walked[40].response, walked[138].response, walked[38].response]) {
        assert.deepEqual(await read(shown, { projects, billable: shown.billable, member: rates(own) }), rates(shown), shown.id);
    }
    // No recording shows the rate of a task on an entry, so the reply holds none.
    const taskRate = twin({ state: { projects: [{ ...shared, memberships: [] }], tasks: [{ id: id(8), projectId: shared.id, name: "zz", status: "ACTIVE", hourlyRate: { amount: 9900 } }] } });
    const path = "/workspaces/" + id(1) + "/time-entries";
    const { reply } = await taskRate.send("POST", path, { start: past.start, end: past.end, projectId: shared.id, taskId: id(8), billable: true });
    assert.equal((await taskRate.send("GET", path + "/" + reply.id)).reply.hourlyRate?.amount, undefined);
});
