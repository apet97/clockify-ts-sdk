import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator, predictClockifyRequest } from "../emulator.mjs";
import { seedWorkspace } from "../scenarios.mjs";

const get = (local, path) => local.fetch("/workspaces/" + local.workspaceId + path);
const ids = rows => rows.map(row => row.id);
async function list(local, path, lastPage = true) {
    const response = await get(local, path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("X-Clockify-Emulator"), "observed");
    assert.equal(response.headers.get("Last-Page"), String(lastPage));
    return response.json();
}
async function unknown(local, path) {
    const response = await get(local, path);
    assert.equal(response.status, 501, path);
    assert.equal(response.headers.get("X-Clockify-Emulator"), "unknown");
}

test("roster searches combine status, name and email before pagination and preserve the stored roles", async () => {
    const workspaceId = "100".padStart(24, "0");
    const user = (id, name, membershipStatus) => ({
        id, name, email: id + "@dept.example", status: "ACTIVE", roles: [],
        memberships: [{ userId: id, targetId: workspaceId, membershipType: "WORKSPACE", membershipStatus }],
    });
    const first = user("a", "Alex Brook", "INACTIVE");
    const second = user("b", "Alex Stone", "INACTIVE");
    const limited = { ...user("d", "Alex Lane", "INACTIVE"), status: "LIMITED" };
    const local = createClockifyEmulator({ workspaceId, seed: { users: [second, first,
        user("c", "Alex Hill", "ACTIVE"), limited] } });
    const filter = "/users?status=INACTIVE&name=Alex&email=dept.example&page-size=1";
    const [summary] = await list(local, filter + "&include-roles=false", false);
    assert.equal(summary.id, first.id);
    assert.equal(Object.hasOwn(summary, "roles"), false);
    assert.deepEqual(summary.memberships, []);
    const detail = "&include-roles=true&memberships=WORKSPACE";
    /** The seeded fields of the listed people. */
    const people = async path => (await list(local, path + detail)).map(row => Object.fromEntries(Object.keys(first).map(key => [key, row[key]])));
    assert.deepEqual(await people(filter + "&page=2"), [second]);
    assert.deepEqual(await people("/users?status=INACTIVE&name=Brook"), [first]);
    assert.deepEqual(await people("/users?status=INACTIVE&account-statuses=LIMITED"), [limited]);
    assert.deepEqual(await list(local, "/users?status=ACTIVE&name=Alex Brook"), []);
    assert.deepEqual(await list(local, "/users?email=unknown.example"), []);
    const all = await list(local, "/users?status=ALL&include-roles=true&page-size=200");
    assert.equal(all.length, 5);
    assert.equal(all.every(row => Array.isArray(row.roles)), true);
    // The default users hold an active membership, so the filter answers for the whole roster.
    assert.deepEqual(ids(await list(local, "/users?status=INACTIVE")), [first.id, second.id]);
    const saved = local.state.users.find(item => item.id === first.id);
    saved.memberships.push({ ...first.memberships[0], membershipStatus: "ACTIVE" });
    await unknown(local, "/users?status=INACTIVE&name=Brook");
});

function seeded() {
    const entry = (id, hour, taskId, tagIds) => ({
        id, projectId: "p", taskId, tagIds, description: "Review " + id,
        timeInterval: { start: "2026-12-08T" + hour + ":00:00Z", end: "2026-12-08T" + hour + ":01:00Z" },
    });
    return createClockifyEmulator({ seed: {
        projects: [{ id: "p", name: "New", public: true, archived: false, billable: true, template: false }],
        tasks: [
            { id: "a", name: "Setup", projectId: "p", status: "ACTIVE" },
            { id: "b", name: "Review", projectId: "p", status: "DONE" },
        ],
        tags: [{ id: "x", name: "Travel" }, { id: "y", name: "Staff" }],
        entries: [entry("first", "10", "a", ["x"]), entry("second", "11", "b", ["y"]),
            entry("last", "12", "a", ["x", "y"]), entry("unassigned", "13", null, null)],
    } });
}

test("entry filters intersect single task and tag IDs, distinguish missing links, and page the results", async () => {
    const local = seeded();
    const path = "/user/" + local.userId + "/time-entries?";
    assert.deepEqual(ids(await list(local, path + "task=a&tags=y")), ["last"]);
    assert.deepEqual(ids(await list(local, path + "task=a&page-size=1", false)), ["last"]);
    assert.deepEqual(ids(await list(local, path + "task=a&page-size=1&page=2")), ["first"]);
    assert.deepEqual(ids(await list(local, path + "task=missing")), []);
    assert.deepEqual(ids(await list(local, path + "task-required=true")), ["last", "second", "first"]);
    assert.deepEqual(ids(await list(local, path + "project-required=true")), ["unassigned", "last", "second", "first"]);
    assert.deepEqual(ids(await list(local, path + "description=Review&tags=x")), ["last", "first"]);
    local.state.tasks.find(row => row.id === "a").assigneeIds = [local.userId];
    await unknown(local, path + "task=a");
});

test("in-progress=true answers the running timer whatever other filter or page the request names, and in-progress=false filters nothing", async () => {
    // developer-walk-001-20261221210901542.json rows 36, 383, 518, 544, 1120, 1448, 2037 (true) and 571, 2328 (false).
    const e = createClockifyEmulator({ rateLimit: false });
    const row = { workspaceId: e.workspaceId, userId: e.userId, description: "walk", projectId: null, taskId: null, tagIds: null, billable: false };
    e.state.entries.splice(0, Infinity,
        { ...row, id: "a".repeat(24), timeInterval: { start: "2026-12-14T08:40:00Z", end: null, duration: null } },
        { ...row, id: "b".repeat(24), timeInterval: { start: "2026-12-15T08:40:00Z", end: "2026-12-15T09:40:00Z", duration: "PT1H" } });
    const own = "/user/" + e.userId + "/time-entries?";
    for (const query of ["page=1", "description=other&project-required=true&page=3", "task-required=true&page-size=2&page=2",
        "start=2026-12-15T14:40:00Z&end=2026-12-15T18:20:00Z&page-size=200&page=2"]) {
        assert.deepEqual(ids(await list(e, own + "in-progress=true&" + query)), ["a".repeat(24)], query);
    }
    assert.deepEqual(ids(await list(e, own + "in-progress=false&page-size=1", false)), ["b".repeat(24)]);
    assert.deepEqual(ids(await list(e, own + "in-progress=false&page=2&page-size=1")), ["a".repeat(24)]);
});

test("a roster filter that a seeded user cannot answer names the parameter and what the seed lacks", async () => {
    // A seeded user without a workspace membership: the twin has no answer for a filter on its status.
    const local = createClockifyEmulator({ rateLimit: false,
        seed: { users: [{ id: "guest", name: "Guest", email: "guest@dept.example", status: "ACTIVE", roles: [] }] } });
    for (const [query, parameter] of [["status=ACTIVE", "status"], ["memberships=WORKSPACE", "memberships"]]) {
        const response = await get(local, "/users?" + query);
        assert.equal(response.status, 501, query);
        const { code, message } = await response.json();
        assert.equal(code, "emulator_unknown");
        assert.match(message, new RegExp("users\\.list.*`" + parameter + "`"), query);
        assert.match(message, /seed.*memberships.*WORKSPACE.*membershipStatus/s, query);
    }
    // With the membership seeded, the same filter answers.
    local.state.users.find(row => row.id === "guest").memberships = [{ userId: "guest", targetId: local.workspaceId,
        membershipType: "WORKSPACE", membershipStatus: "INACTIVE" }];
    assert.deepEqual(ids(await list(local, "/users?status=INACTIVE")), ["guest"]);
});

test("a user of the seed with a membership's status is refused at once, and the text shows the form that works", async () => {
    const workspaceId = "100".padStart(24, "0"), user = { id: "a", name: "Alex Brook", email: "a@dept.example", status: "INACTIVE", roles: [] };
    let form;
    assert.throws(() => createClockifyEmulator({ workspaceId, seed: { users: [user] } }), error => {
        form = /memberships: (\[.*\])/.exec(error.message)?.[1];
        return error instanceof TypeError && error.message.includes('The user a has the status "INACTIVE".');
    });
    const memberships = JSON.parse(form.replace(/(\w+):/g, '"$1":'));
    const local = createClockifyEmulator({ workspaceId, seed: { users: [{ ...user, status: "ACTIVE", memberships }] } });
    assert.deepEqual(ids(await list(local, "/users?status=INACTIVE")), ["a"]);
    // A test that writes the state itself gets the same text with the first list of people.
    local.state.users.find(row => row.id === "a").status = "INACTIVE";
    const response = await get(local, "/users");
    assert.equal(response.status, 501);
    assert.ok((await response.json()).message.includes("memberships: " + form));
});

const measured = name => JSON.parse(readFileSync(new URL(`../../spec/evidence/drift/${name}.json`, import.meta.url), "utf8"));
/** The two emulators of this package, each opened on its default seed with the owner as the caller. */
const emulators = {
    twin() {
        const local = createClockifyEmulator({ rateLimit: false });
        return { state: local.state, userId: local.userId, workspaceId: local.workspaceId, get: path => get(local, path), close() {} };
    },
    async "mock server"() {
        const mock = seedWorkspace();
        const workspace = await mock.listen() + "/workspaces/" + mock.workspaceId;
        return { state: mock.state, userId: mock.userId, workspaceId: mock.workspaceId, get: path => fetch(workspace + path), close: () => mock.close() };
    },
};
test("a roster filter still answers after asRole adds a member to the default seed", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const manager = local.asRole("team_manager");
    assert.equal(local.state.users.length, 3);
    assert.equal(ids(await list(local, "/users?status=ACTIVE")).includes(manager.userId), true);
});

// reads-role-member-nulls.json: the membership of one active member of a real workspace, as a member read it.
const recordedMembership = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/reads-role-member-nulls.json", import.meta.url), "utf8"))
    .rows.find(row => row.case === "nulls.getWorkspaceInfo").response.memberships.find(row => row.membershipStatus === "ACTIVE");

for (const [name, open] of Object.entries(emulators)) {
    test(`the ${name} answers a roster filter on its default seed, where each user holds one workspace membership`, async () => {
        const local = await open();
        try {
            const listed = async (query) => {
                const response = await local.get("/users?" + query);
                assert.equal(response.status, 200, query);
                return response.json();
            };
            const other = local.state.users.find(row => row.id !== local.userId);
            assert.equal(local.state.users.length, 2);
            assert.deepEqual(ids(await listed("status=ACTIVE")).sort(), [local.userId, other.id].sort());
            assert.deepEqual(await listed("status=INACTIVE"), []);
            // A row carries no membership unless memberships are asked for. Recorded lists hold an empty list there;
            // the twin leaves the key out unless its decisions come from the model.
            for (const row of await listed("status=ACTIVE")) assert.deepEqual(row.memberships ?? [], []);
            for (const row of await listed("memberships=WORKSPACE")) {
                assert.deepEqual(row.memberships, [{ ...recordedMembership, userId: row.id, targetId: local.workspaceId }]);
            }
            // The filter reads the membership, not the account: an active account can hold an inactive membership.
            other.memberships[0].membershipStatus = "INACTIVE";
            assert.equal(other.status, "ACTIVE");
            assert.deepEqual(ids(await listed("status=ACTIVE")), [local.userId]);
            assert.deepEqual(ids(await listed("status=INACTIVE")), [other.id]);
        } finally {
            await local.close();
        }
    });
}

/**
 * What an emulator answers to a measured list: the caller in callerZone, and one 10-minute entry of the listed user
 * at each offset in hours from origin. The answer is the offsets of the returned entries, or the refusal's status.
 */
async function replay(open, { callerZone, listedZone = callerZone, own = true, origin, offsets, start, end }) {
    const local = await open();
    try {
        const caller = local.state.users.find(row => row.id === local.userId);
        const other = local.state.users.find(row => row.id !== local.userId);
        caller.settings = { ...caller.settings, timeZone: callerZone };
        other.settings = { ...other.settings, timeZone: listedZone };
        const listed = own ? caller.id : other.id;
        const [template] = local.state.entries;
        local.state.entries.length = 0;
        for (const hours of offsets) {
            const at = Date.parse(origin) + hours * 3_600_000;
            local.state.entries.push({ ...structuredClone(template), id: String(hours), userId: listed,
                timeInterval: { ...template.timeInterval, start: new Date(at).toISOString(), end: new Date(at + 600_000).toISOString() } });
        }
        const response = await local.get("/user/" + listed + "/time-entries?" + new URLSearchParams({ start, end }));
        if (response.status !== 200) return response.status;
        return (await response.json()).map(row => Number(row.id)).sort((a, b) => a - b);
    } finally {
        await local.close();
    }
}

// One table of measured lists drives both emulators.
for (const [name, open] of Object.entries(emulators)) {
    test(`the ${name} answers each of the 72 measured entry lists as Clockify did, whoever calls and however the bound is written`, async () => {
        const evidence = measured("time-entry-list-caller-zone-2026-12-21");
        assert.equal(evidence.rows.length, 72);
        for (const row of evidence.rows) {
            // An add-on token acts as the user who installed the add-on.
            const own = row.listedUser === (row.installedBy ?? row.caller);
            assert.deepEqual(await replay(open, { callerZone: row.callerTimeZone, listedZone: row.listedUserTimeZone, own,
                origin: evidence.cases[row.case], offsets: evidence.entryOffsetsHours, start: row.start, end: row.end }),
            row.returnedOffsetsHours, `${row.caller} lists ${row.listedUser} from ${row.start} to ${row.end}`);
        }
    });

    test(`the ${name} answers each of the 36 measured lists at a clock change and at an entry's own start as Clockify did`, async () => {
        const evidence = measured("time-entry-list-bound-edges-2026-12-21");
        assert.equal(evidence.rows.length, 36);
        assert.deepEqual([...new Set(evidence.rows.map(row => row.case))], ["skipped", "twice", "plain"]);
        for (const row of evidence.rows) {
            assert.deepEqual(await replay(open, { callerZone: row.callerTimeZone, origin: evidence.cases[row.case],
                offsets: evidence.entryOffsetsHours, start: row.start, end: row.end }),
            row.returnedOffsetsHours, `${row.case}: from ${row.start} to ${row.end}`);
        }
    });
}

test("entry windows read each bound as wall-clock time in the caller's zone, for any listed user", async () => {
    const local = seeded();
    const path = "/user/" + local.userId + "/time-entries?";
    const window = "start=2026-12-08T10:30:00Z&end=2026-12-08T11:30:00.000Z";
    assert.deepEqual(ids(await list(local, path + window)), ["second"]);
    const settings = local.state.users.find(row => row.id === local.userId).settings;
    settings.timeZone = "America/Los_Angeles";
    // The digits of each bound's UTC instant are read on the caller's clock: 10:30Z is 10:30 in Los Angeles.
    assert.deepEqual(await list(local, path + window), []);
    const shifted = "start=2026-12-08T02:30:00Z&end=2026-12-08T03:30:00Z";
    assert.deepEqual(ids(await list(local, path + shifted)), ["second"]);
    // time-entry-list-caller-zone-2026-12-21: another user's list follows the caller's zone, not the listed user's.
    const other = local.state.users.find(row => row.id !== local.userId);
    local.state.entries.push({ ...structuredClone(local.state.entries.find(row => row.id === "second")), id: "theirs",
        userId: other.id });
    const theirs = "/user/" + other.id + "/time-entries?";
    for (const listed of ["UTC", "Asia/Kolkata", "America/Los_Angeles"]) {
        other.settings = { ...other.settings, timeZone: listed };
        assert.deepEqual(await list(local, theirs + window), [], listed);
        assert.deepEqual(ids(await list(local, theirs + shifted)), ["theirs"], listed);
    }
    settings.timeZone = "UTC";
    assert.deepEqual(ids(await list(local, theirs + window)), ["theirs"]);
    assert.deepEqual(await list(local, theirs + shifted), []);
    // A caller without a recorded zone has no reading for an entry that starts near a bound.
    delete settings.timeZone;
    await unknown(local, path + window);
    assert.deepEqual(await list(local, path + "start=2027-03-01T00:00:00Z&end=2027-03-02T00:00:00Z"), []);
    settings.timeZone = "UTC";
    delete local.state.entries.find(row => row.id === "first").tagIds;
    await unknown(local, path + "tags=x");
    const entry = local.state.entries.find(row => row.id === "second");
    for (const start of [undefined, "not-an-instant", "2026-02-30T01:00:00Z"]) {
        entry.timeInterval.start = start;
        await unknown(local, path + window);
        await unknown(local, "/time-entries/status/in-progress");
    }
    const partial = createClockifyEmulator({ seed: { users: [{ id: "partial", status: "ACTIVE" }] } });
    await unknown(partial, "/users?email=dept.example");
    await unknown(partial, "/users?include-roles=true");
});

test("a seeded project without public takes the measured default visibility of the workspace", async () => {
    const project = { id: "q", name: "Seeded", billable: true };
    const local = createClockifyEmulator({ seed: { projects: [project] } });
    const saved = local.state.projects.find(row => row.id === "q");
    assert.equal(saved.public, local.workspace.workspaceSettings.isProjectPublicByDefault);
    assert.equal(saved.archived, false);
    assert.equal((await get(local, "/projects/q")).status, 200);
    assert.equal((await get(local, "/user/" + local.userId + "/time-entries?project=q")).status, 200);
    const stated = createClockifyEmulator({ seed: { projects: [{ ...project, public: false }] } });
    assert.equal(stated.state.projects.find(row => row.id === "q").public, false);
});

test("workspace timers require an explicit page size when the contract defaults disagree", async () => {
    const entries = Array.from({ length: 11 }, (_, index) => ({
        id: "timer-" + index, userId: "person-" + index, timeInterval: { start: "2026-12-08T10:00:00Z", end: null },
    }));
    const local = createClockifyEmulator({ seed: { entries } });
    const path = "/time-entries/status/in-progress";
    await unknown(local, path);
    assert.equal((await list(local, path + "?page-size=10", false)).length, 10);
    assert.equal((await list(local, path + "?page=2&page-size=10")).length, 1);
});

test("task state, project flags, tag exclusions and policy filters constrain the visible lists", async () => {
    const local = seeded();
    const tasks = "/projects/p/tasks?";
    assert.deepEqual(ids(await list(local, tasks + "is-active=true")), ["a"]);
    assert.deepEqual(ids(await list(local, tasks + "is-active=false&name=Rev")), ["b"]);
    assert.deepEqual(await list(local, tasks + "is-active=true&name=Review"), []);
    assert.deepEqual(ids(await list(local, "/projects?billable=true&access=PUBLIC")), ["p"]);
    // Clockify ignores access (spec/evidence/recordings/probe-project-lists.json, rows 27 and 28).
    assert.equal((await list(local, "/projects?access=PRIVATE&name=New")).length, 1);
    assert.deepEqual(ids(await list(local, "/tags?excluded-ids=x&name=Staff")), ["y"]);
    assert.deepEqual(await list(local, "/tags?excluded-ids=x&name=Travel"), []);
    assert.deepEqual(await list(local, "/time-off/policies?status=ARCHIVED"), []);
    assert.deepEqual(await list(local, "/time-off/policies?name=Unknown&status=ALL"), []);
});

test("unmodeled list controls cannot borrow a permission, consume quota, or return an unfiltered list", async () => {
    const local = createClockifyEmulator({ rateLimit: { limit: 1, windowMs: 1000 } });
    const prefix = "/user/" + local.userId + "/time-entries?";
    for (const path of [
        "/users?status=ACTIVE&status=INACTIVE", "/users?project-id=test",
        "/users?sort-column=STATUS", "/users?include-roles=yes",
        "/projects?hydrated=yes", "/projects?user-groups=" + local.userId, "/projects?users=all", "/projects?name=New&name=Old",
        "/projects/" + local.fixtures.projects.public.id + "/tasks?is-active=all",
        "/shared-reports?name=Review",
        prefix + "task=a&task=b", prefix + "project=p&project=q", prefix + "tags=x,y",
        prefix + "timeViewMode=AGGREGATED_TIME_VIEW", prefix + "start=2026-02-30T00:00:00Z",
    ]) await unknown(local, path);
    const prediction = predictClockifyRequest({ method: "GET", path: "/workspaces/" + local.workspaceId + "/users",
        query: { status: ["ACTIVE", "INACTIVE"] } }, local);
    assert.equal(prediction.status, "unknown");
    assert.equal(prediction.http, null);
    assert.deepEqual(await list(local, "/users?email=absent.example"), []);
    assert.equal((await get(local, "/users")).status, 429);
});
