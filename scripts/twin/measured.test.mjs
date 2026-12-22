import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { missingIdFiles, missingIdTable } from "../live/write-errors-claims.mjs";
import { MISSING_ID_REFUSALS } from "../../testkit/emulator-write-refusals.mjs";
import { colleagues } from "./callers.mjs";
import { measuredFiles, measuredPattern, measureRecorded, replaySession, summarize } from "./measured.mjs";
import { splitOf } from "./split.mjs";

const root = new URL("../../", import.meta.url);

test("every measured recording and repeat sample is replayed, none skipped", () => {
    const files = measuredFiles();
    const recordings = readdirSync(new URL("spec/evidence/recordings/", root)).filter(name => measuredPattern.test(name));
    const samples = readdirSync(new URL("spec/evidence/samples/", root)).filter(name => name.startsWith("write-refusals-repeat-"));
    assert.equal(files.length, recordings.length + samples.length);
    for (const name of ["write-errors-admin.json", "reads-worker-r1-member.json", "repeats-entries.json", "lag-core-admin.json",
        "omissions-expense-admin.json", "effects-w-e1.json", "input-limits-member.json", "settings-variation.json"]) {
        assert.ok(files.includes("spec/evidence/recordings/" + name), name);
    }
});

test("every recorded HTTP row is either scored or counted as unbound", async () => {
    const files = measuredFiles();
    let recorded = 0;
    for (const file of files) {
        const { rows = [] } = JSON.parse(readFileSync(new URL(file, root), "utf8"));
        recorded += rows.filter(row => Number.isInteger(row.status) && row.method).length;
    }
    const results = await measureRecorded(files);
    const summary = summarize(results);
    assert.equal(summary.rows, recorded);
    assert.equal(summary.rows, summary.scored + summary.unbound + summary.lacked);
    assert.equal(summary.scored, results.filter(r => !r.unbound && !r.lacked).length);
    assert.equal(summary.matched, results.filter(r => !r.unbound && !r.lacked && r.matched).length);
});

// A session where the record a row names is shown only by that row's own answer or a later row, then by an earlier one.
function session(dir) {
    const p = "000000000000000000000077", ws = "000000000000000000000001";
    const project = { id: p, name: "Seen project", workspaceId: ws, public: true, archived: false, billable: false };
    const get = { case: "get", method: "GET", path: "/workspaces/{workspaceId}/projects/{projectId}", status: 200,
        request: { path: `/workspaces/${ws}/projects/${p}` }, response: project };
    const list = { case: "list", method: "GET", path: "/workspaces/{workspaceId}/projects", status: 200,
        request: { path: `/workspaces/${ws}/projects` }, response: [project] };
    const file = join(dir, "reads-binding-fixture.json");
    writeFileSync(file, JSON.stringify({ context: { role: "owner", plan: "ENTERPRISE", tokenType: "apiKey" },
        rows: [get, list, get, { ...get, case: "missing", method: "PUT", request: { path: `/workspaces/${ws}/projects/000000000000000000000002`,
            body: { name: "Renamed" } }, status: 400, response: { code: 501, message: "Project doesn't belong to Workspace" },
            entity: { missingId: true } }] }));
    return file;
}

test("a row is bound only from earlier rows: never from its own answer or a later row", async () => {
    const dir = mkdtempSync(join(tmpdir(), "measured-"));
    try {
        const [own, , after, missing] = await measureRecorded([session(dir)]);
        // Row 0's own answer shows the project and row 1 lists it later: row 0 stays unbound.
        assert.equal(own.unbound, true);
        assert.deepEqual(own.binding, []);
        // Row 2 follows the list, so the project is seeded from it and the twin answers the read.
        assert.equal(after.unbound, false);
        assert.deepEqual(after.binding, ["seeded"]);
        assert.equal(after.matched, true, JSON.stringify(after.twin));
        // The probe named the path ID as missing before sending: it is bound to an ID the twin holds no record for.
        assert.deepEqual(missing.binding, ["absent"]);
        assert.equal(missing.matched, true, JSON.stringify(missing.twin));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// Two users of one session: the caller, whom an entry of the caller names, and another one.
function people(dir, role) {
    const ws = "000000000000000000000001", caller = "000000000000000000000071", other = "000000000000000000000072";
    const start = "2026-12-19T08:00:00Z", end = "2026-12-19T09:00:00Z";
    const entry = { case: "entry", method: "POST", path: "/workspaces/{workspaceId}/time-entries", status: 201,
        request: { path: `/workspaces/${ws}/time-entries`, body: { start, end, description: "Seen entry" } },
        response: { id: "000000000000000000000073", userId: caller, description: "Seen entry" } };
    const list = user => ({ case: "list", method: "GET", path: "/workspaces/{workspaceId}/user/{userId}/time-entries", status: 200,
        request: { path: `/workspaces/${ws}/user/${user}/time-entries` }, response: [] });
    const file = join(dir, "reads-people-" + role + ".json");
    writeFileSync(file, JSON.stringify({ context: { role, plan: "ENTERPRISE", tokenType: "apiKey" }, rows: [list(caller), entry, list(caller), list(other)] }));
    return file;
}

test("a user ID is the caller when an entry of the caller names it, and else a member that only an administrator can name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "measured-"));
    try {
        const bindings = async role => (await measureRecorded([people(dir, role)])).map(row => row.unbound ? "unbound" : row.binding.join());
        assert.deepEqual(await bindings("member"), ["caller", "", "caller", "unbound"]);
        assert.deepEqual(await bindings("owner"), ["caller", "", "caller", "member"]);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("an ID in a query or a body is bound from earlier rows, and never when the probe named it as missing", async () => {
    const ws = "000000000000000000000001", tag = "000000000000000000000077", missing = "000000000000000000000078", nobody = "000000000000000000000079";
    const tags = { method: "GET", path: "/workspaces/{workspaceId}/tags", status: 200, response: [] };
    const query = { ...tags, case: "query", path: "/workspaces/{workspaceId}/expenses", request: { path: `/workspaces/${ws}/expenses`, query: { "user-id": nobody } } };
    const entry = (tagIds, more = {}) => ({ case: "body", method: "POST", path: "/workspaces/{workspaceId}/time-entries", status: 201, response: {},
        request: { path: `/workspaces/${ws}/time-entries`, body: { start: "2026-12-19T08:00:00Z", end: "2026-12-19T09:00:00Z", tagIds, ...more } } });
    const list = { ...tags, case: "list", request: { path: `/workspaces/${ws}/tags` }, response: [{ id: tag, name: "Seen tag", archived: false }] };
    const gone = { ...tags, case: "gone", path: tags.path + "/{tagId}", status: 400, request: { path: `/workspaces/${ws}/tags/${missing}` }, response: { code: 501 }, entity: { missingId: true } };
    const rows = [entry([tag]), list, entry([tag]), query, gone, entry([missing]),
        { ...entry([], { userId: "000000000000000000000080" }), entity: { missingId: true, refField: "userId" } }];
    const found = [];
    await replaySession("reads-references.json", { context: { role: "owner", plan: "ENTERPRISE", tokenType: "apiKey" }, rows }, new Map(),
        ({ binding }, row, { status, unshown }) => found.push([binding.join(), status, unshown]));
    // The tag of row 0 is shown only by row 1. The user of the query is a member of the workspace. Row 5 names the ID
    // that row 4 named as missing, and row 6 names a missing user in its body.
    assert.deepEqual(found.map(([binding]) => binding), ["", "", "seeded", "member", "absent", "", ""]);
    assert.deepEqual(found.map(([, , unshown]) => unshown), [true, false, false, false, false, false, true]);
    assert.equal(found[2][1], 201);
});

test("a case that is named never sends an ID that the workspace never had", async () => {
    const file = "spec/evidence/recordings/live-group-members.json", found = new Map();
    const run = JSON.parse(readFileSync(new URL(file, root), "utf8"));
    await replaySession(file, run, new Map(), ({ role, unbound, twin }, row) => {
        if (/never/.test(row.case)) found.set(row.case, { ...found.get(row.case), [role]: [unbound, twin.status, twin.message].join() });
    });
    const refused = text => ({ owner: text, admin: text, team_manager: "false,403,Access Denied", member: "false,403,Access Denied" });
    assert.deepEqual(Object.fromEntries(found), {
        "add.never-user": refused("false,400,User doesn't belong to Workspace"),
        "add.never-group": refused("false,400,User group doesn't belong to Workspace"),
        "remove.never-user": refused("false,404,USER with ID '000000000000000000000007' not found"),
        "remove.never-group": refused("false,400,User group doesn't belong to Workspace"),
    });
    // A person that an earlier answer showed stays a member there, and the word alone says nothing about an ID.
    const ws = "/workspaces/000000000000000000000001", person = "000000000000000000000081";
    const read = (name, query) => ({ case: name, role: "owner", method: "GET", path: ws + "/expenses", status: 200, response: {}, request: { path: ws + "/expenses", query } });
    const people = { ...read("people"), path: ws + "/users", request: { path: ws + "/users" }, response: [{ id: person, name: "Member", status: "ACTIVE" }] };
    const bindings = [];
    await replaySession("live-names.json", { context: { plan: "ENTERPRISE" }, rows: [people, read("list.never", { "user-id": person }), read("list.never-set", { "user-id": "000000000000000000000082" })] },
        new Map(), ({ binding }) => bindings.push(binding.join()));
    assert.deepEqual(bindings, ["", "member", "member"]);
});

test("a list of time-off requests does not show the request that the twin starts with", async () => {
    const file = "spec/evidence/recordings/live-time-off-details.json", found = [];
    const run = JSON.parse(readFileSync(new URL(file, root), "utf8"));
    await replaySession(file, { ...run, rows: run.rows.slice(0, 85) }, new Map(), (score, row, { body }) => {
        if (row.case === "list.everybody") found.push([body.count, row.response.count]);
    });
    assert.deepEqual(found, [[2, 2]]);
});

// The twin starts with a tag, a client, three projects, two entries, a policy and more of its own. A recorded workspace has none of them.
test("a replay starts without the records of the twin, and with its people", async () => {
    const ws = "/workspaces/000000000000000000000001", owner = "000000000000000000000002", shown = {};
    const lists = ["/tags", "/clients", "/projects", "/user-groups", "/time-off/policies", "/expenses/categories", "/approval-requests", "/user/" + owner + "/time-entries", "/users"];
    const rows = lists.map(path => ({ case: "list", role: "owner", method: "GET", path: ws + path, status: 200, response: [], request: { path: ws + path } }));
    await replaySession("live-start-example.json", { context: { plan: "ENTERPRISE", callers: { owner } }, rows }, new Map(),
        (score, row, { body }) => { shown[row.path.slice(ws.length)] = (body.categories ?? body).length; });
    assert.deepEqual(shown, { ...Object.fromEntries(lists.map(path => [path, 0])), "/users": 2 });
});

test("the ID of a balance assignment is the one that the twin made for the person and the policy", async () => {
    const file = "spec/evidence/recordings/live-balances.json", found = [];
    const run = JSON.parse(readFileSync(new URL(file, root), "utf8"));
    await replaySession(file, { ...run, rows: run.rows.slice(0, 136) }, new Map(), (score, row, { body }) => {
        if (/^grants\.after-(?:more|less)$/.test(row.case)) found.push([body.length, body[0].balance, row.response[0].balance]);
    });
    assert.deepEqual(found, [[1, 8.5, 8.5], [1, 7.5, 7.5]]);
    // When balances expire, a person has one assignment for each period. Row 49 shows two, and a deletion takes the one that it names.
    const other = "spec/evidence/recordings/live-leave-answers.json", { rows, ...head } = JSON.parse(readFileSync(new URL(other, root), "utf8")), [list, left] = [rows[49], []];
    for (const [gone, kept] of [list.response, list.response.toReversed()]) {
        const path = list.request.path.replace("/assignment/", "/assignment/" + gone.id + "/"), removal = { ...list, case: "remove.one", operationId: "deleteBalanceAssignment",
            method: "DELETE", path: list.path.replace("/assignment/", "/assignment/{balanceAssignmentId}/"), request: { path, body: { note: "zz" } }, response: null };
        await replaySession(other, { ...head, rows: [...rows.slice(0, 50), removal, { ...list, case: "left", response: [kept] }] }, new Map(), (score, row, { body }) => {
            if (row.case === "left") left.push([body.map(({ balance }) => balance), kept.balance]);
        });
    }
    assert.deepEqual(left, [[[3.5], 3.5], [[4], 4]]);
});

// Rows 41 and 103 read such an entry by its ID, and rows 43 and 105 list the entries of the person afterwards.
test("the ID of an entry that Clockify made by itself is the one that the twin made for the person and the time", async () => {
    const file = "spec/evidence/recordings/live-time-off-entries.json", found = [];
    await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), (score, row, { body }) => {
        if (["holiday.entries-after-delete", "fifth.entries-after-withdrawal"].includes(row.case)) found.push([body.map(({ type }) => type), row.response.map(({ type }) => type)]);
    });
    assert.deepEqual(found, [[["HOLIDAY"], ["HOLIDAY"]], [["TIME_OFF"], ["TIME_OFF"]]]);
});

/** Replays a recording and gives the number of the rows with such a case, and those of them that the twin answers in another way. */
async function unlike(name, pattern) {
    const file = "spec/evidence/recordings/" + name + ".json", found = [];
    let rows = 0;
    await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ index, role, matched, unbound, twin }, row) => {
        if (!pattern.test(row.case)) return;
        rows++;
        if (!matched || unbound) found.push([index, role, row.case, twin.status, twin.message].join(" "));
    });
    return [rows, ...found];
}

test("a bulk delete names the entry that a list showed before, and an entry that went with its day off stays gone", async () => {
    assert.deepEqual(await unlike("live-day-off-writes", /^(?:day-off|own)\.bulk-delete/), [6]);
    assert.deepEqual(await unlike("live-time-off-entries", /^fourth\./), [7]);
});

test("a project that the recorder archived without a row can be deleted, and the ID of nobody is that of no member", async () => {
    // The list of the tasks of such a project gets one of two refusals at random (live-absent-projects.json).
    assert.deepEqual(await unlike("live-project-writes", /^(?:gone\.delete|project\.gone)$/), [5]);
    assert.deepEqual(await unlike("live-project-details", /^entries-of-nobody\./), [8]);
    assert.deepEqual(await unlike("live-plan-lists", /^(?:people|refused)\..*unknown/), [8]);
});

test("the schedule takes each recorded form of a time, and its totals cover the caller's weeks or whole days, as recorded", async () => {
    assert.deepEqual(await unlike("live-time-forms", /^(?:assignments?|capacity|publish)\./), [57]);
    assert.deepEqual(await unlike("live-edges-of-a-period", /^(?!managers)/), [165]);
    assert.deepEqual(await unlike("live-more-time-forms", /^(?:assignment|changes|deliveries)\b/), [65]);
});

test("each list and single read takes a query parameter without a value as recorded", async () => {
    // The form of a shared report with an empty exportType is recorded once, and the twin does not answer it.
    assert.deepEqual(await unlike("live-empty-filters", /\.(?!exportType$)/), [210]);
});

test("a replayed attendance report has neither the twin's own time entries nor a managed person who has left the workspace", async () => {
    const counted = (body) => body.totals?.[0]?.entriesCount ?? body.totals, totals = async (name, rows) => {
        const file = "spec/evidence/recordings/" + name + ".json", found = [];
        await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ index }, row, { status, body }) => {
            if (rows.includes(index)) found.push([index, [status, counted(body)], [row.status, counted(row.response)]]);
        });
        return found;
    };
    for (const [name, rows] of [["live-automatic-days", [55, 56, 57, 58, 59]], ["live-manager-attendance", [16, 17, 18]]]) {
        const found = await totals(name, rows);
        assert.equal(found.length, rows.length, name);
        for (const [index, twin, recorded] of found) assert.deepEqual(twin, recorded, name + " " + index);
    }
});

test("a replayed report shows the second in which Clockify changed an approval", async () => {
    for (const [name, at, field] of [["live-approval-columns", 46, "approvalTime"], ["live-moved-records", 65, "approvalSubmissionTime"]]) {
        const file = "spec/evidence/recordings/" + name + ".json", times = (body) => body.timeentries.map((entry) => entry[field]);
        let found;
        await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ index }, row, { body }) => {
            if (index === at) found = [times(body), times(row.response)];
        });
        assert.ok(found[1].some(Boolean), name);
        assert.deepEqual(found[0], found[1], name);
    }
});

test("the head of a recording names its callers with their time zones and rates", async () => {
    const ws = "000000000000000000000001", owner = "000000000000000000000002", member = "000000000000000000000003";
    const create = { case: "create", role: "member", method: "POST", path: "/workspaces/{workspaceId}/time-entries", status: 201, response: {},
        request: { path: `/workspaces/${ws}/time-entries`, body: { start: "2026-12-19T08:00:00Z", end: "2026-12-19T09:00:00Z", billable: true } } };
    const list = { case: "list", role: "owner", method: "GET", path: "/workspaces/{workspaceId}/user/{userId}/time-entries", status: 200, response: [],
        request: { path: `/workspaces/${ws}/user/${member}/time-entries` } };
    const read = (name, tail, query) => ({ case: name, role: "owner", method: "GET", path: "/workspaces/{workspaceId}" + tail, status: 200, response: {}, request: { path: `/workspaces/${ws}${tail}`, query } });
    const replay = async more => {
        const found = [];
        await replaySession("live-callers.json", { context: { plan: "ENTERPRISE", ...more }, rows: [create, list, read("workspace", ""), read("people", "/users", { memberships: "WORKSPACE" })] }, new Map(), (score, row, { body }) => found.push([score.binding.join(), body]));
        return found.slice(1);
    };
    const rate = amount => ({ hourlyRate: { amount, currency: "USD" } });
    const [[binding, entries], [, { hourlyRate }], [, people]] = await replay({ callers: { owner, member }, timeZones: { member: "Europe/Belgrade" }, rates: { workspace: rate(50), member: rate(1200) } });
    assert.deepEqual([binding, entries.at(-1).timeInterval.timeZone, hourlyRate.amount], ["caller", "Europe/Belgrade", 50]);
    assert.equal(people.find(({ id }) => id === entries.at(-1).userId).memberships[0].hourlyRate.amount, 1200);
    // Without the head, the replay takes the member of the path for another person, who has no entries.
    assert.deepEqual((await replay({}))[0], ["member", []]);
});

test("a recording of repeated requests is replayed with its settings, and its paths name its callers", async () => {
    const ws = "000000000000000000000001", self = "000000000000000000000002", { context } = JSON.parse(readFileSync(new URL("spec/evidence/recordings/repeats-member-entries.json", root), "utf8"));
    const row = (name, method, path, tail, body, status) => ({ case: name, method, path: "/workspaces/{workspaceId}" + path, status, response: {}, request: { path: `/workspaces/${ws}${tail}`, body } });
    const rows = [row("entries", "GET", "/user/{userId}/time-entries", `/user/${self}/time-entries`, undefined, 200), row("project", "POST", "/projects", "/projects", { name: "zz-replay", isPublic: true }, 201)];
    // Only administrators create projects with the recorded settings, and everyone with those of the twin.
    for (const [settings, status] of [[context.settings, 403], [undefined, 201]]) {
        const shown = [];
        await replaySession("repeats-example.json", { producer: "scripts/live/repeat-probe.mjs", context: { ...context, settings }, rows }, new Map(), ({ binding }, recorded, answer) => shown.push(binding.join(), answer.status));
        assert.deepEqual(shown, ["caller", 200, "", status]);
    }
});

test("the rows of an older recording show whose keys sent them", async () => {
    // Clockify accepts each of these rows because the caller names itself. The heads of the recordings do not name the callers.
    const shown = {
        "reads-nulls.json": [13], // GET /user
        "entry-rules-2026-12-22.json": [290, 318], // a new entry without a user
        "repeats-approvals.json": [10, 12, 18, 20], "repeats-projects.json": [12, 14, 16, 18], "input-limits.json": [68],
        "omissions-balances-member.json": [17, 19], "omissions-expense-member.json": [5, 10], // the only person in the accepted requests of a probe
        "probe-reads-by-id.json": [18, 21, 29], "directory-clients.json": [63, 66], "directory-client-links.json": [17],
        "omit-defaults-roles.json": [82, 111], "effects-r13-effect.json": [79], // named in callers.mjs
    };
    assert.deepEqual(await wrongRows(shown), []);
});

/** The rows with these places in each recording: its name, the place, whether it names a record that no row shows, whether the twin gives the answer, and both statuses. */
async function rowsAt(places) {
    const results = await measureRecorded(Object.keys(places).map(name => "spec/evidence/recordings/" + name)), nameOf = file => file.split("/").at(-1);
    return results.filter(({ file, index }) => places[nameOf(file)].includes(index)).map(({ file, index, unbound, matched, recorded, twin }) => [nameOf(file), index, unbound, matched, recorded.status, twin.status]);
}
/** Those of them whose status, code or text the twin does not give, or that it cannot judge. */
const wrongRows = async places => (await rowsAt(places)).filter(([, , unbound, matched]) => unbound || !matched);

test("a recording that states no settings of the developer workspace, or only a part, has the others from another recording", async () => {
    // The first one states none: the rates of tasks are off, and an entry needs a project. The other two state six settings: neither the page of the kiosk
    // nor the default for new projects is among them.
    assert.deepEqual(await wrongRows({ "omit-defaults.json": [21, 24, 30, 67], "directory-custom-field-required.json": [0, 5, 6, 8, 16, 18], "directory-clients.json": [50, 53, 56, 59] }), []);
});

test("a recording that states a few settings directly keeps their values", async () => {
    // money-settings.json has its settings in this form. The developer workspace asks for a project.
    const statusWith = async settings => {
        const row = { case: "entry", method: "POST", path: "/workspaces/{workspaceId}/time-entries", status: 201,
            request: { path: "/workspaces/000000000000000000000001/time-entries", body: { start: "2026-12-19T08:00:00Z", end: "2026-12-19T09:00:00Z" } } };
        let found;
        await replaySession("money-example.json", { environment: "developer", context: { plan: "ENTERPRISE", settings }, rows: [row] }, new Map(), (score, _, { status }) => found = status);
        return found;
    };
    const round = { round: "Round to nearest", minutes: "15" };
    assert.deepEqual([await statusWith({ forceProjects: true, round }), await statusWith({ forceProjects: false, round })], [400, 201]);
});

test("the admin's key sends the reads of a recording that says so", async () => {
    // "An admin read, the write, an admin read": the rows name the role of the write for all three.
    assert.deepEqual(await wrongRows({ "omissions-gap3-member.json": [2, 3, 5, 6, 8], "clears-r13-effect.json": [57, 59, 66, 68, 75, 77] }), []);
});

test("a list of IDs in one text, the people of a task and the entries of a bulk update are bound as records", async () => {
    assert.deepEqual(await wrongRows({ "reads-writes-admin.json": [9], "reads-writes-member.json": [9], "probe-project-writes.json": [6] }), []);
    // The entry of this bulk update was there before the recording began, so the twin cannot know it.
    const shown = new Map();
    await measureRecorded(["spec/evidence/recordings/lag-entries.json"], ({ index }, row, { unshown }) => shown.set(index, [Array.isArray(row.request.body), unshown]));
    const bulk = [...shown.values()].filter(([list]) => list);
    assert.deepEqual([bulk.length, bulk.every(([, unshown]) => unshown)], [10, true]);
});

test("the record that a case name calls unknown is missing in the rows before it too", async () => {
    // directory-user-groups.json row 2 creates a group with the person whom row 16 calls unknown. The other rows ask about a record that no reply shows.
    assert.deepEqual(await wrongRows({ "directory-user-groups.json": [2, 16, 26, 81], "admin-domain-reads.json": [49, 81, 83, 84, 86, 87], "directory-clients.json": [94, 95] }), []);
    // "status-unknown" is about the status: the policy is there, and no row shows it.
    const [[, , unbound]] = await rowsAt({ "input-limits-admin.json": [50] });
    assert.equal(unbound, true);
});

test("an expense has a note only when the recording shows one", async () => {
    // money-expenses.json row 9 creates an expense without a note, and row 25 of the other recording reads one after an update that leaves the note out.
    const notes = [], rows = { "money-expenses.json": 9, "omissions-expense-member.json": 25 };
    await measureRecorded(Object.keys(rows).map(name => "spec/evidence/recordings/" + name), ({ file, index }, row, { body }) => {
        if (rows[file.split("/").at(-1)] === index) notes.push([body.notes, row.response.notes]);
    });
    assert.deepEqual(notes, [[null, null], [null, null]]);
});

test("the form of an expense is sent from each place where a probe kept it", async () => {
    // The project manager's expenses are refused, and the list of row 6 names the project manager.
    assert.deepEqual(await wrongRows({ "repeats-admin-finance.json": [9, 11], "reads-effect-e1-member.json": [45], "repeats-project-manager-finance.json": [5, 7] }), []);
});

test("the list with an entry that the caller made is the list of the caller", async () => {
    // No row of lag-entries.json names the person behind the key. Row 9 lists the entries of one person, and the entry of row 0 is among them.
    let listed;
    await measureRecorded(["spec/evidence/recordings/lag-entries.json"], ({ index }, row, { body, recordedIds }) => {
        if (index === 9) listed = body.map(({ id }) => recordedIds.get(id));
    });
    assert.ok(listed.includes("000000000000000000000003"), String(listed));
});

test("the one member of a new project is the caller who made it", async () => {
    // probe-project-records.json names the caller in no other way. Row 1 makes the project, and row 12 changes its budget.
    const members = [];
    await measureRecorded(["spec/evidence/recordings/probe-project-records.json"], ({ index }, row, { body, recordedIds }) => {
        if ([1, 12].includes(index)) members.push([body.memberships.map(({ userId }) => recordedIds.get(userId)), row.response.memberships.map(({ userId }) => userId)]);
    });
    assert.deepEqual(members, [[["000000000000000000000005"], ["000000000000000000000005"]], [["000000000000000000000005"], ["000000000000000000000005"]]]);
});

test("the second member of a report recording is another person than the first", async () => {
    // Rows 19 and 22 of report-surface-detailed.json create an entry with the key of a member. The head says that row 22 has the key of another person.
    const people = {};
    await measureRecorded(["spec/evidence/recordings/report-surface-detailed.json"], ({ index, role }, row, { body, recordedIds }) => {
        if ([19, 22].includes(index)) people[index] = [role, recordedIds.get(body.userId) === row.response.userId, body.userId];
    });
    assert.deepEqual(Object.values(people).map(([role, same]) => [role, same]), [["member", true], ["member", true]]);
    assert.notEqual(people[19][2], people[22][2]);
    // A group by week needs the first day of this person's week, which only the profile shows.
    assert.deepEqual(await wrongRows({ "report-surface-edges.json": [94, 95, 96] }), []);
});

test("the first entry of a caller shows its time zone", async () => {
    const zones = async timeZone => {
        const start = "2026-12-19T08:00:00Z", end = "2026-12-19T09:00:00Z", shown = [];
        const entry = { case: "entry", role: "member", method: "POST", path: "/workspaces/{workspaceId}/time-entries", status: 201, request: { path: "/workspaces/000000000000000000000001/time-entries", body: { start, end } },
            response: { id: "000000000000000000000073", userId: "000000000000000000000071", timeInterval: { start, end, timeZone } } };
        await replaySession("reports-example.json", { context: { plan: "ENTERPRISE" }, rows: [entry] }, new Map(), (score, row, { body }) => shown.push(body.timeInterval.timeZone, body.timeInterval.zonedStart));
        return shown;
    };
    assert.deepEqual(await zones("Asia/Tokyo"), ["Asia/Tokyo", "2026-12-19T17:00:00"]);
    assert.deepEqual(await zones("redacted"), await zones(undefined), "The recorder hid the time zone in some recordings.");
});

test("the callers of a live recording have their own first day of the week", async () => {
    const ws = "000000000000000000000001", owner = "000000000000000000000002", weeks = [];
    const send = (name, tail, body, response) => ({ case: name, role: "owner", method: "POST", path: "/workspaces/{workspaceId}" + tail, status: 201, response, request: { path: `/workspaces/${ws}${tail}`, body } });
    await replaySession("live-weeks.json", { environment: "developer", context: { plan: "ENTERPRISE", callers: { owner }, timeZones: { owner: "Europe/Belgrade" }, settings: { forceProjects: false } }, rows: [
        send("entry", "/time-entries", { start: "2016-08-10T08:00:00Z", end: "2016-08-10T09:00:00Z", billable: true }, {}),
        send("submit", "/approval-requests", { periodStart: "2016-08-08T00:00:00Z", period: "WEEKLY" }, {})] },
    new Map(), (score, row, { body }) => weeks.push(body.dateRange));
    // The owner's week starts on Wednesday (live-approval-weeks.json row 0).
    assert.deepEqual(weeks[1], { start: "2016-08-09T22:00:00Z", end: "2016-08-16T21:59:59Z" });
});

test("a request for approval of the current week does not hold the default twin's own entries", async () => {
    const file = "spec/evidence/recordings/live-running-in-request.json", run = JSON.parse(readFileSync(new URL(file, root), "utf8")), lists = [], recorded = [];
    // The items of the submitted week. The default twin has a request of its own for an older one.
    const entries = items => items.filter(({ approvalRequest }) => approvalRequest.dateRange.start === "2026-12-21T00:00:00Z").map(item => item.entries.length);
    await replaySession(file, run, new Map(), (score, row, { status, body }) => {
        if (!row.case.startsWith("list.")) return;
        lists.push([status, status === 200 ? entries(body) : body]);
        recorded.push([200, entries(row.response)]);
    });
    assert.deepEqual(lists, recorded);
});

test("the callers of a live recording have their recorded names and working time, and those of the recording that shows them come from another one", async () => {
    const ws = "000000000000000000000001", owner = "000000000000000000000002", member = "000000000000000000000003", admin = "000000000000000000000004";
    const row = id => ({ case: "profile", role: "owner", method: "GET", path: "/workspaces/{workspaceId}/member-profile/{userId}", status: 200, response: {},
        request: { path: `/workspaces/${ws}/member-profile/${id}` } });
    const profiles = async (name, environment) => {
        const found = [];
        await replaySession("spec/evidence/recordings/" + name + ".json", { environment, context: { plan: "ENTERPRISE", callers: { owner, admin, member } }, rows: [member, owner, admin].map(row) }, new Map(),
            (score, recorded, { body }) => found.push([body.name, body.workCapacity, body.weekStart]));
        return found;
    };
    const own = [["Person 01", "PT7H", "MONDAY"], ["Person 04", "PT8H", "WEDNESDAY"]];
    assert.deepEqual(await profiles("live-example", "developer"), [...own, ["Person 06", null, null]]);
    // live-addon-week-starts.json rows 0 and 1 read the profiles of the owner and the member, and no other recording reads the administrator's.
    const [first, second, [name]] = await profiles("live-member-profiles", "developer");
    assert.deepEqual([first, second], own);
    assert.notEqual(name, "Person 06");
    assert.deepEqual((await profiles("live-example", "test")).map(([, hours]) => hours), [null, null, null]);
});

test("the webhook that the recorder deleted without a record is gone in the row after it", async () => {
    const file = "spec/evidence/recordings/live-webhooks.json", shown = [];
    await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ index }, { case: name, response }, { status, body }) => {
        if (/^(?:list|logs)\.after-delete$/.test(name)) shown.push([index, status, body.message ?? body.webhooks.length, response.message ?? response.webhooks.length]);
    });
    assert.deepEqual(shown, [[88, 200, 1, 1], [89, 400, "Webhook doesn't belong to Workspace", "Webhook doesn't belong to Workspace"]]);
});

test("each case of the recorded series begins without the series of the case before", async () => {
    const file = "spec/evidence/recordings/live-series-update.json", recorded = [], shown = [];
    await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), (score, { case: name, response }, { body, recordedIds }) => {
        if (!name.endsWith(".list")) return;
        recorded.push([name, ...response.map(({ id, period }) => id + " " + period.start)]);
        shown.push([name, ...body.map(({ id, period }) => recordedIds.get(id) + " " + period.start)]);
    });
    assert.equal(recorded.length, 12);
    assert.deepEqual(shown, recorded);
});

test("the callers of a live recording have the settings of their own pages, and those of the recording that shows them come from another one", async () => {
    const owner = "000000000000000000000002", row = { case: "caller", role: "owner", method: "GET", path: "/user", status: 200, response: {}, request: { path: "/user" } };
    const dashboard = async (name, environment) => {
        let found;
        await replaySession("spec/evidence/recordings/" + name + ".json", { environment, context: { plan: "ENTERPRISE", callers: { owner } }, rows: [row] }, new Map(),
            (score, recorded, { body: { settings } }) => { found = [settings.dashboardSelection, settings.timeTrackingManual]; });
        return found;
    };
    // live-roles.json row 0, and the same in live-addon-week-starts.json row 4.
    for (const name of ["live-example", "live-roles"]) assert.deepEqual(await dashboard(name, "developer"), ["TEAM", true], name);
    assert.deepEqual(await dashboard("live-example", "test"), ["ME", false]);
});

test("the team manager of a live recording manages none of the callers that the head names", async () => {
    const owner = "000000000000000000000002", lead = "000000000000000000000004", ask = {};
    const row = { case: "list", role: "team_manager", method: "POST", path: "/workspaces/{workspaceId}/time-off/requests", status: 401,
        response: { message: "Unauthorized", code: 401 }, request: { path: "/workspaces/000000000000000000000001/time-off/requests",
            body: { page: 1, pageSize: 200, statuses: ["ALL"], users: [owner], start: "2027-06-01T00:00:00Z", end: "2027-07-31T23:59:59Z" } } };
    for (const environment of ["developer", "test"]) {
        await replaySession("live-managed.json", { environment, context: { plan: "ENTERPRISE", callers: { owner, team_manager: lead } }, rows: [row] },
            new Map(), (score, recorded, { status }) => { ask[environment] = status; });
    }
    // The team manager of the test workspace manages somebody, and no recording says whom.
    assert.deepEqual(ask, { developer: 401, test: 501 });
});

test("an answer about records that the workspace had before the recording is not scored", async () => {
    const row = { case: "list", role: "owner", method: "GET", path: "/workspaces/{workspaceId}/tags", status: 200, response: [], request: { path: "/workspaces/000000000000000000000001/tags" } };
    const scores = [];
    await replaySession("live-existing.json", { context: { plan: "ENTERPRISE" }, rows: [row, { ...row, existing: true }] }, new Map(), score => scores.push(score.unbound));
    assert.deepEqual(scores, [false, true]);
});

test("each record of an answer that lists several new ones is known to the rows after it", async () => {
    const id = number => String(number).padStart(24, "0"), ws = "/workspaces/" + id(1), at = ws + "/scheduling/assignments/";
    const row = (name, method, path, status, response, request) => ({ case: name, role: "owner", method, path, status, response, request: { path, ...request } });
    const start = "2099-06-02T00:00:00Z", week = "2099-06-09T00:00:00Z";
    const assignment = (number, date) => ({ id: id(number), userId: id(3), projectId: id(2), hoursPerDay: 2, period: { start: date, end: date }, published: false });
    const rows = [
        row("project", "POST", ws + "/projects", 201, { id: id(2), name: "zz-a", public: true }, { body: { name: "zz-a", isPublic: true } }),
        row("series", "POST", at + "recurring", 201, [assignment(11, start), assignment(12, week)],
            { body: { userId: id(3), projectId: id(2), start, end: start, hoursPerDay: 2, recurringAssignment: { repeat: true, weeks: 2 } } }),
        row("delete", "DELETE", at + "recurring/" + id(12), 200, [assignment(12, week)], { query: { seriesUpdateOption: "THIS_ONE" } }),
        row("list", "GET", at + "all", 200, [assignment(11, start)], { query: { start, end: week } }),
    ];
    const shown = [];
    await replaySession("live-list-example.json", { recordedAt: "2026-12-22T10:00:00Z", context: { plan: "ENTERPRISE", callers: { owner: id(3) } }, rows }, new Map(),
        ({ binding }, { case: name }, { status, body }) => shown.push([name, status, binding, Array.isArray(body) ? body.map(({ period }) => period.start) : undefined]));
    // The deletion takes the second assignment of the twin's own series, and no copy of it that the replay adds.
    assert.deepEqual(shown.slice(1), [["series", 201, [], [start, week]], ["delete", 200, [], [week]], ["list", 200, [], [start]]]);
});

test("an expense is sent with its recorded file, and the rows after it find its receipt", async () => {
    const file = "spec/evidence/recordings/live-expense-receipts.json", shown = new Map();
    await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ unbound }, { case: name, role }, { status }) => shown.set(role + " " + name, [status, unbound]));
    assert.deepEqual(shown.get("owner create"), [201, false]);
    assert.deepEqual(shown.get("owner download.of-owner"), [200, false]);
    assert.deepEqual(shown.get("member download.replace-file.new"), [200, false]); // an update brought this receipt
});

test("the rows after a list of managers know whom the team manager manages, and the list itself does not", async () => {
    const file = "spec/evidence/recordings/live-other-roles.json", shown = new Map();
    await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), (score, { request, response, status }, { body }) => {
        if (/\/managers$/.test(request.path) && status === 200 && response.length) shown.set(request.path, [...shown.get(request.path) ?? [], body.map(({ id }) => id).length]);
    });
    assert.deepEqual([...shown.values()], [[0, 1], [0, 1]]);
});

test("the callers have IDs with the places of the real ones, so the people of a policy and of a holiday stand in the recorded order", async () => {
    for (const [name, least] of [["live-rare-days", 4], ["live-balances", 4], ["live-holiday-days", 1]]) {
        const file = "spec/evidence/recordings/" + name + ".json", orders = [];
        await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ index }, { response, status }, { body, recordedIds }) => {
            if (status < 300 && response?.userIds?.length > 1) orders.push([index, body.userIds.map(id => recordedIds.get(id)), response.userIds]);
        });
        assert.ok(orders.length >= least, name + " has " + orders.length);
        for (const [index, twin, recorded] of orders) assert.deepEqual(twin, recorded, name + " " + index);
    }
});

test("a text for an empty body is right when Clockify gave it for the same repeated request", async () => {
    // Clockify names any one of the missing fields. samples/write-refusals-repeat-calendar.json has the first two texts for one request; the third
    // is for a holiday that has its fields and nobody.
    const file = "spec/evidence/recordings/live-holidays.json", run = JSON.parse(readFileSync(new URL(file, root), "utf8")), row = run.rows[30], right = [];
    const texts = ["must not be null", "must not be blank", "At least one user or user group must be assigned"];
    assert.deepEqual([row.request.body, texts.includes(row.response.message)], [{}, true]);
    await replaySession(file, { ...run, rows: texts.map(message => ({ ...row, response: { ...row.response, message } })) }, new Map(), ({ same }) => right.push(same.message));
    assert.deepEqual(right, [true, true, false]);
});

test("a user whom the probe calls unknown stays unknown, so a policy for that user is refused", async () => {
    const file = "spec/evidence/recordings/live-leave-answers.json", { rows, ...head } = JSON.parse(readFileSync(new URL(file, root), "utf8")), found = [];
    await replaySession(file, { ...head, rows: rows.slice(66) }, new Map(), (score, row, { body }) => found.push([body.code, body.message.replace(/=\w+/, "")]));
    assert.deepEqual(found, Array(2).fill([501, "Invalid User IDs: [AbstractId[id]]"]));
});

test("the replay knows the names of the other people, who of them administers the workspace, and who has left it", async () => {
    const replies = new Map();
    for (const name of ["live-settings-entries", "live-group-shared-report"]) {
        const file = "spec/evidence/recordings/" + name + ".json";
        await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ index }, { response }, { body, recordedIds }) => {
            replies.set(name + " " + index, [response, body, (id) => recordedIds.get(id)]);
        });
    }
    // A report of all people has the eight who have not left the workspace, by name.
    for (const row of [108, 137]) {
        const [recorded, twin] = replies.get("live-settings-entries " + row).slice(0, 2).map(({ totals, entities }) => [totals.capacity, totals.entriesCount, entities.map(({ userName, date }) => userName + " " + date)]);
        assert.deepEqual(twin, recorded, "row " + row);
    }
    // After the deletion of its group, a report belongs to the three administrators. The list has their names, and the link their IDs.
    const [list, twinList] = replies.get("live-group-shared-report 33").slice(0, 2).map(({ reports: [{ visibleToUsers }] }) => visibleToUsers.map(({ name }) => name));
    assert.deepEqual([twinList, list.length], [list, 3]);
    const [link, twinLink, recordedId] = replies.get("live-group-shared-report 32");
    assert.deepEqual(twinLink.filters.visibleToUsers.map(recordedId), link.filters.visibleToUsers);
});

test("the replay takes the custom fields that the workspace had before from the first link of a detailed report", async () => {
    const file = "spec/evidence/recordings/live-shared-reports.json", replies = new Map();
    await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ index }, { response }, { body, recordedIds, learned }) => {
        replies.set(index, { response, body, learned, recorded: (id) => recordedIds.get(id) });
    });
    assert.equal(replies.get(33).learned, true);
    for (const row of [43, 62, 63, 64]) {
        const { response, body, learned, recorded } = replies.get(row);
        assert.deepEqual([learned, body.filters.exportVisibleCustomFieldIds.map(recorded)], [false, response.filters.exportVisibleCustomFieldIds], "row " + row);
        assert.deepEqual(body.customFields.map((field) => ({ ...field, id: recorded(field.id) })), response.customFields, "row " + row);
    }
});

test("a session that names nobody else still shows who the six others are: it asks for their managers in the order of the workspace's list", () => {
    const { rows } = JSON.parse(readFileSync(new URL("spec/evidence/recordings/live-settings-overtime.json", root), "utf8")), who = colleagues(rows);
    const others = rows.filter(({ case: name }) => /^managers\.of-person-\d$/.test(name)).map(({ request }) => who(request.path.split("/").at(-2)));
    assert.deepEqual(others.map(({ name, membershipStatus, roles }) => [name, membershipStatus, ...roles.map(({ role }) => role)]), [["Person 07", "INACTIVE"], ["Person 03", "ACTIVE"],
        ["Person 08", "INACTIVE"], ["Person 02", "ACTIVE"], ["Person 10", "ACTIVE", "WORKSPACE_ADMIN"], ["Person 09", "ACTIVE"]]);
});

test("lists by a value that several people share have the recorded order, and the rows after the holidays of a person know the order of the IDs", async () => {
    const differing = async (file, operations, valuesOf) => {
        const rows = [];
        await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ index, operationId }, { request, response, status }, { body }) => {
            if (operations.includes(operationId) && status === 200 && JSON.stringify(valuesOf(body, request)) !== JSON.stringify(valuesOf(response, request))) rows.push(index);
        });
        return rows;
    };
    // Rows 73 to 88 sort by values that several people share.
    assert.deepEqual(await differing("spec/evidence/recordings/live-balances.json", ["getBalancesForPolicy"], ({ balances }) => balances.map(({ balance, used }) => [balance, used])), []);
    // Row 32 is the first list of a person.
    assert.deepEqual(await differing("spec/evidence/recordings/live-holidays.json", ["getWorkspaceHolidays", "getWorkspaceHolidaysInPeriod"],
        (list, { query }) => query?.["assigned-to"] ? list.map(({ name, datePeriod }) => [name, datePeriod]) : []), [32]);
    // idRanks tells the order of the IDs before the first list of a person, and row 10 the one holiday that the workspace had before.
    assert.deepEqual(await differing("spec/evidence/recordings/live-many-holidays.json", ["getWorkspaceHolidays", "getWorkspaceHolidaysInPeriod"],
        list => list.map(({ name, datePeriod }) => [name, datePeriod])), []);
});

test("the ranks of the IDs in another list than the holidays bring nothing into the twin", async () => {
    for (const name of ["live-page-sizes", "live-assignments-order"]) {
        const file = "spec/evidence/recordings/" + name + ".json", ranked = [];
        await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), (score, { idRanks }, { learned }) => idRanks && ranked.push(learned));
        assert.ok(ranked.length > 10, name);
        assert.ok(!ranked.includes(true), name);
    }
});

test("a payment is known to the rows after the list that shows it", async () => {
    const file = "spec/evidence/recordings/live-invoice-parts.json", shown = new Map();
    await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ unbound }, { case: name, role }, { status }) => shown.set(role + " " + name, [status, unbound]));
    assert.deepEqual(shown.get("admin payment.delete"), [200, false]);
});

test("the company and the item types are known to the rows after the read of the invoice settings", async () => {
    const file = "spec/evidence/recordings/live-invoice-parts.json", shown = new Map();
    await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ unbound }, { case: name, role }, { status }) => shown.set(role + " " + name, [status, unbound]));
    assert.deepEqual(shown.get("admin settings.same"), [200, false]);
});

test("the project and the group that an accepted role grant names are there", async () => {
    const file = "spec/evidence/recordings/reads-effect-e1-admin.json", shown = [];
    await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ operationId }, { status, response }, answer) => {
        if (operationId === "giveUserManagerRole" && status === 201) shown.push([response, answer]);
    });
    const form = ([{ role: { name, source } }]) => [name, source?.type];
    assert.deepEqual(shown.map(([recorded]) => form(recorded)), [["TEAM_MANAGER", "USER_GROUP"], ["PROJECT_MANAGER", undefined]]);
    for (const [recorded, { status, body, unshown }] of shown) assert.deepEqual([status, unshown, form(body)], [201, false, form(recorded)]);
});

test("the field whose value an accepted write sets is there, and a masked value is sent as a text", async () => {
    const file = "spec/evidence/recordings/reads-effect-e1-admin.json", shown = [];
    await replaySession(file, JSON.parse(readFileSync(new URL(file, root), "utf8")), new Map(), ({ operationId, unbound }, { status, response }, answer) => {
        if (operationId === "updateUserCustomFieldValue" && status === 201) shown.push([response, answer, unbound]);
    });
    assert.deepEqual(shown.map(([{ value }]) => value), ["redacted", null]);
    for (const [recorded, { status, body }, unbound] of shown) {
        assert.deepEqual([status, unbound, Object.keys(body).sort(), body.customFieldType], [201, false, Object.keys(recorded).sort(), recorded.customFieldType]);
    }
    assert.deepEqual(shown.map(([, { body: { value } }]) => value), ["Withheld value", null]);
});

test("the custom fields that a profile shows are known to the rows after it", async () => {
    const file = "spec/evidence/recordings/reads-r13-admin.json", session = JSON.parse(readFileSync(new URL(file, root), "utf8")), shown = [];
    await replaySession(file, session, new Map(), (score, { response }, { body }) => shown.push([response, body]));
    const fields = ({ userCustomFieldValues }) => userCustomFieldValues.map(({ type, value, customField: { status, entityType } }) => [type, value, status, entityType]);
    const [recorded, answer] = shown[1];
    assert.deepEqual([fields(answer).length, fields(answer)], [8, fields(recorded)]);
});

test("the clock of the twin follows the recorded time of each request", async () => {
    const ws = "/workspaces/000000000000000000000001", tag = ws + "/tags";
    const write = (sentMs, method, path, name) => ({ case: name, role: "owner", method, path, status: 200, response: { id: "000000000000000000000077" }, request: { path, body: { name } }, observed: { sentMs, receivedMs: sentMs + 200 } });
    const query = { type: "TAGS", start: "2026-12-22T10:00:05Z", end: "2026-12-22T10:01:00Z" };
    const list = { case: "list", role: "owner", method: "GET", path: ws + "/entities/updated", status: 200, response: [], request: { path: ws + "/entities/updated", query }, observed: { sentMs: 11_000 } };
    const shown = [], rows = [write(0, "POST", tag, "zz-a"), write(10_000, "PUT", tag + "/000000000000000000000077", "zz-b"), list];
    await replaySession("live-clock-example.json", { recordedAt: "2026-12-22T10:00:00Z", context: { plan: "ENTERPRISE" }, rows }, new Map(), (score, row, { body }) => shown.push(body));
    // The list shows a record that is older than its period and changed inside it. With a clock that stands still it is empty.
    assert.deepEqual(shown[2].map(row => [row.name, row.auditMetadata]), [["zz-b", { updatedAt: "2026-12-22T10:00:10Z", createdAt: "2026-12-22T10:00:00Z" }]]);
});

test("a row of the time before a changed setting runs under the baseline", async () => {
    const ws = "/workspaces/000000000000000000000001";
    const settings = role => ({ case: "settings", role, method: "GET", path: "/workspaces/{workspaceId}", status: 200, response: {}, request: { path: ws } });
    const { workspaceSettings } = JSON.parse(readFileSync(new URL("spec/evidence/recordings/live-roles.json", root), "utf8")).context;
    const context = { plan: "ENTERPRISE", workspaceSettings: { ...workspaceSettings, forceProjects: false, timeOff: { ...workspaceSettings.timeOff, active: false } },
        baseline: { forceProjects: true, "timeOff.active": true } };
    const shown = [];
    await replaySession("live-settings-example.json", { context, rows: ["owner", "member"].flatMap(role => [{ ...settings(role), settings: "baseline" }, settings(role)]) }, new Map(),
        (score, row, { body }) => shown.push([body.workspaceSettings.forceProjects, body.workspaceSettings.timeOff.active]));
    assert.deepEqual(shown, [[true, true], [false, false], [true, true], [false, false]]);
});

test("a setup row the owner made in another role's recording runs as the owner", async () => {
    const file = "spec/evidence/recordings/repeats-member-finance.json";
    const { rows } = JSON.parse(readFileSync(new URL(file, root), "utf8"));
    const results = await measureRecorded([file]);
    assert.deepEqual(results.map(r => r.role), results.map(r => rows[r.index].actor ?? "member"));
    assert.equal(results.filter(r => r.role === "owner").length, 7);
});

test("a quoted ID that the replay never bound is no difference", async () => {
    const results = await measureRecorded(["spec/evidence/recordings/effects-r13-effect.json"]);
    // Row 23: "Cannot resubmit entries for user <the caller>, workspace ...".
    const quoted = results.find(r => r.index === 23);
    assert.match(quoted.recorded.message, /^Cannot resubmit entries for user 0{20}\d{4}, workspace/);
    assert.equal(quoted.matched, true, JSON.stringify(quoted));
});

test("the twin's missing-id table reads no held-out session", () => {
    const files = missingIdFiles();
    assert.ok(files.some(([file]) => splitOf(file) === "held-out"), "the inputs include held-out files");
    assert.deepEqual(missingIdTable(files), missingIdTable(files.filter(([file]) => splitOf(file) === "tuning")));
    assert.deepEqual(missingIdTable(files), MISSING_ID_REFUSALS);
});

test("the summary counts a held-out recording that a module or a test names apart from the others", () => {
    const row = (file, split, matched, unbound = false) => ({ file, split, unbound, matched, same: { status: matched }, binding: [] });
    const results = [row("a", "tuning", false, true), row("b", "held-out", true), row("b", "held-out", true), row("c", "held-out", false), row("d", "held-out", true)];
    const { splits } = summarize(results, 25, new Map([["a", "named by a module"], ["b", "named by a module"], ["c", "named only by a test"], ["d", "named by none"]]));
    assert.deepEqual(Object.entries(splits).map(([name, { recordings, unbound, scored, matched }]) => [name, recordings, unbound, scored, matched]),
        [["tuning", 1, 1, 0, 0], ["held-out, named by a module", 1, 0, 2, 2], ["held-out, named only by a test", 1, 0, 1, 0], ["held-out, named by none", 1, 0, 1, 1]]);
});
