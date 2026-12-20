import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator, emulatorEvidence, parseReadAfterWrite } from "../emulator.mjs";
import { createClock, measuredVisibilityMs, replica } from "../emulator-time.mjs";
import { actorTiming } from "./actor-timing-fixture.mjs";

function timing() {
    const workspaceId = "a".repeat(24);
    const tag = { workspaceId, id: "b".repeat(24), name: "Private fixture name", archived: false };
    const path = "/workspaces/" + workspaceId + "/tags";
    const create = {
        case: "visibility-create", method: "POST", role: "owner", status: 201, path: "/workspaces/{workspaceId}/tags",
        request: { path }, response: tag, observed: { sentMs: 10, receivedMs: 50 },
    };
    const read = {
        case: "visibility-read", method: "GET", role: "owner", request: { path: path + "/" + tag.id },
    };
    return { schemaVersion: 1, feature: "testkit-timing", rows: [
        create,
        { ...read, status: 400, code: 501, observed: { sentMs: 90, receivedMs: 125 } },
        { ...read, status: 404, observed: { sentMs: 185, receivedMs: 225 } },
        { ...read, status: 200, response: structuredClone(tag), observed: { sentMs: 415, receivedMs: 520 } },
    ] };
}

test("timed misses bound visibility at dispatch, while success bounds it at receipt", () => {
    const run = timing();
    const samples = parseReadAfterWrite(run);
    assert.deepEqual(samples, [{
        resource: "tags", createRow: 0, readRow: 3, lowerBoundMs: 135, upperBoundMs: 470,
        misses: [{ row: 1, status: 400, lowerBoundMs: 40 }, { row: 2, status: 404, lowerBoundMs: 135 }],
    }]);
    assert.doesNotMatch(JSON.stringify(samples), /Private fixture name|[ab]{24}/);
    run.rows.splice(1, 2);
    const [confirmed] = parseReadAfterWrite(run);
    assert.equal(confirmed.lowerBoundMs, 0);
    assert.equal(confirmed.upperBoundMs, 470);
});

test("an interrupted run, another actor, a different target or a refusal cannot be a lag measurement", () => {
    for (const corrupt of [
        (run) => { run.feature = "testkit-timing-incomplete"; },
        (run) => run.rows.pop(),
        (run) => { run.rows[2].status = 403; },
        (run) => { run.rows[1].code = 4030; },
        (run) => { run.rows[1].request.path += "/wrong"; },
        (run) => { run.rows[1].observed.sentMs = 49; },
        (run) => { run.rows[3].observed.receivedMs = 400; },
        (run) => { run.rows[3].response.id = "x".repeat(24); },
        (run) => { run.rows[3].response.workspaceId = "c".repeat(24); },
        (run) => { run.rows[3].response.name = "different"; },
        (run) => { run.rows[3].role = "member"; },
    ]) {
        const run = timing();
        corrupt(run);
        assert.throws(() => parseReadAfterWrite(run), TypeError);
    }
});

test("owner reads of four distinct writers keep independent bounds and no account identifiers", () => {
    const run = actorTiming();
    const samples = parseReadAfterWrite(run);
    assert.equal(samples.length, 80);
    assert.deepEqual(samples.slice(0, 4).map(sample => sample.writer),
        ["owner", "team_manager", "project_manager", "member"]);
    assert.deepEqual(samples[1], {
        resource: "timeEntries", writer: "team_manager", createRow: 6, readRow: 9,
        lowerBoundMs: 12, upperBoundMs: 24,
        misses: [{ row: 7, status: 400, lowerBoundMs: 4 }, { row: 8, status: 404, lowerBoundMs: 12 }],
    });
    assert.equal(samples.filter(s => s.writer === "owner").length, 20);
    assert.doesNotMatch(JSON.stringify(samples), /zz-sdk|[a-f0-9]{24}/);
});

test("an incomplete roster, reused writer, wrong target or unverified cleanup invalidates the actor series", () => {
    for (const corrupt of [
        rows => rows.splice(2, 1),
        rows => { rows[2].response = []; },
        rows => { rows[2].lastPage = false; },
        rows => { rows[2].request.query["include-roles"] = "false"; },
        rows => { rows[6].role = "member"; },
        rows => { rows[6].response.userId = rows[9].response.userId = rows[3].response.userId; },
        rows => { rows[17].response.userId = rows[18].response.userId = "b".repeat(24); },
        rows => { rows[3].response.id = rows[3].response.userId; },
        rows => { rows[4].response.billable = true; },
        rows => { rows[4].response.timeInterval.end = rows[4].response.timeInterval.start; },
        rows => { rows[4].response.timeInterval.duration = "PT60S"; },
        rows => { rows[5].request.path = rows[10].request.path; },
        rows => { rows[5].status = 200; },
        rows => { rows[6].request.body.userId = rows[6].response.userId; },
        rows => { rows[7].role = "team_manager"; },
        rows => { rows[7].code = 502; },
        rows => { rows[9].response.userId = rows[3].response.userId; },
        rows => { rows[10].role = "team_manager"; },
        rows => { rows[10].settings = "changed"; },
        rows => { rows[11].plan = "PRO"; },
        rows => { rows[12].region = "use2"; },
        rows => { rows.at(-1).response.workspaceSettings.forceDescription = true; },
        rows => rows.splice(-5, 3),
        rows => rows.pop(),
    ]) {
        const run = actorTiming();
        corrupt(run.rows);
        assert.throws(() => parseReadAfterWrite(run), TypeError);
    }
});

test("two writers' overlapping entry writes advance only their own timing series", async () => {
    const clock = createClock("2026-12-13T12:00:00Z");
    const view = replica(clock, { entries: [] }, {}, parseReadAfterWrite(actorTiming()));
    view.write("entries", "slow", { id: "slow" }, "team_manager");
    view.write("entries", "first", { id: "first" }, "owner");
    view.write("entries", "second", { id: "second" }, "team_manager");
    await clock.advance(8);
    assert.deepEqual(view.read("entries").map(row => row.id), ["first", "second"]);
    await clock.advance(16);
    assert.deepEqual(view.read("entries").map(row => row.id), ["slow", "first", "second"]);
});

test("create samples cycle independently, and a delayed creation can never resurrect a deleted row", async () => {
    const clock = createClock("2026-12-13T12:00:00Z");
    const data = { tags: [], clients: [] };
    const samples = [
        ...parseReadAfterWrite(timing()), { resource: "tags", upperBoundMs: 12 }, { resource: "clients", upperBoundMs: 19 },
    ];
    const view = replica(clock, data, {}, samples);
    view.write("tags", "first", { id: "first" });
    view.write("tags", "second", { id: "second" });
    view.write("tags", "third", { id: "third" });
    view.write("clients", "client", { id: "client" });
    view.write("tags", "first", null);
    await clock.advance(12);
    assert.deepEqual(view.read("tags"), [{ id: "second" }]);
    assert.deepEqual(view.read("clients"), []);
    await clock.advance(7);
    assert.deepEqual(view.read("clients"), [{ id: "client" }]);
    await clock.advance(451);
    assert.deepEqual(view.read("tags"), [{ id: "second" }, { id: "third" }]);
    view.write("tags", "second", { id: "second", archived: true });
    assert.equal(view.read("tags")[0].archived, true);
});

test("the package exposes registered timing receipts separately from permissions", async () => {
    const { timing: measures, sources } = emulatorEvidence();
    const ledger = JSON.parse(readFileSync(new URL("../../spec/evidence/live-probe-ledger.json", import.meta.url)));
    const completed = ledger.elevation.runs.filter((run) => run.feature === "testkit-timing");
    assert.equal(measures.length, completed.length);
    for (const run of completed) {
        const capture = measures.find(({ file }) => file === run.cassette);
        assert.equal(capture.sha256, run.sha256);
        assert.ok(!sources.some(({ file }) => file === run.cassette));
        assert.ok(capture.samples.length > 0);
        assert.ok(capture.samples.every((sample) => sample.lowerBoundMs <= sample.upperBoundMs));
    }
    if (!measures.some(capture => capture.samples.some(sample => sample.writer))) {
        assert.throws(() => createClockifyEmulator({ readAfterWrite: "actor-upper-bound" }), /completed visibility/);
    }
    if (!completed.length) {
        assert.throws(() => createClockifyEmulator({ readAfterWrite: "upper-bound" }), /completed visibility/);
        return;
    }
    const users = ["team_manager", "project_manager", "member"].map((role, i) => ({
        id: String(401 + i).padStart(24, "0"), name: role, status: "ACTIVE",
        roles: role === "member" ? [] : [{ role: role.toUpperCase() }],
    }));
    const engines = new Map();
    for (const capture of measures) {
        const { rows } = JSON.parse(readFileSync(new URL("../../" + capture.file, import.meta.url)));
        const actors = rows[2].case === "visibility-roster";
        const mode = actors ? "actor-upper-bound" : "upper-bound";
        if (!engines.has(mode)) engines.set(mode, createClockifyEmulator({
            readAfterWrite: mode, rateLimit: false, ...(actors && { seed: { users } }),
        }));
        const e = engines.get(mode);
        let parentId;
        for (const { resource, createRow, upperBoundMs, writer } of capture.samples) {
            assert.equal(writer, actors ? rows[createRow].role : undefined);
            const userId = actors && writer !== "owner" ? users.find(user => user.name === writer).id : e.userId;
            const caller = userId === e.userId ? e : e.asUser(userId, { settings: e.settings });
            const path = rows[createRow].path.replace("{workspaceId}", e.workspaceId).replace("{projectId}", parentId);
            const created = await caller.fetch(path, { method: "POST", body: JSON.stringify(rows[createRow].request.body) });
            assert.equal(created.status, 201);
            const { id } = await created.json();
            if (resource === "projects") parentId = id;
            const read = () => e.fetch(path + "/" + id);
            if (upperBoundMs) {
                await e.advance(upperBoundMs - 1);
                const pending = await read();
                assert.equal(pending.status, 400);
                assert.equal(pending.headers.get("X-Clockify-Emulator"), "synthetic");
                await e.advance(1);
            }
            const visible = await read();
            assert.equal(visible.status, 200);
            const result = await visible.json();
            assert.equal(result.id, id);
            if (actors) assert.equal(result.userId, userId);
        }
    }
});

test("project and task totals may trail an already readable entry by different intervals", async () => {
    const clock = createClock("2026-12-14T12:00:00Z");
    const view = replica(clock, { entries: [] }, {}, [], [
        { resource: "projects", operation: "create", linked: true, upperBoundMs: 130 },
        { resource: "tasks", operation: "create", linked: true, upperBoundMs: 500 },
        { resource: "projects", operation: "delete", linked: true, upperBoundMs: 25 },
        { resource: "tasks", operation: "delete", linked: true, upperBoundMs: 110 },
    ]);
    const entry = { id: "saved", type: "REGULAR", projectId: "p", taskId: "t",
        timeInterval: { start: "2026-12-01T15:00:00Z", end: "2026-12-01T15:01:00Z" } };
    const visible = () => [view.read("entries"), view.totals("projects"), view.totals("tasks")].map(rows => rows.length);
    view.write("entries", entry.id, entry, "owner", "create");
    assert.deepEqual(visible(), [1, 0, 0]);
    await clock.advance(130);
    assert.deepEqual(visible(), [1, 1, 0]);
    await clock.advance(370);
    assert.deepEqual(visible(), [1, 1, 1]);
    view.write("entries", entry.id, null, "owner", "delete");
    assert.deepEqual(visible(), [0, 1, 1]);
    await clock.advance(25);
    assert.deepEqual(visible(), [0, 0, 1]);
    await clock.advance(85);
    assert.deepEqual(visible(), [0, 0, 0]);

    view.write("entries", "quick", { ...entry, id: "quick" }, "owner", "create");
    await clock.advance(10);
    view.write("entries", "quick", null, "owner", "delete");
    await clock.advance(1000);
    assert.deepEqual(visible(), [0, 0, 0], "a faster deletion cannot be undone by a pending POST becoming visible");
});

// The twin's default lag is the slowest visibility the observed lag claims
// record for each resource, so the default changes only with new measurements.
const lagResource = (path) => /\/tasks(\/|$)/.test(path) ? "tasks" : /\/time-entries(\/|$)/.test(path) ? "timeEntries" :
    /\/workspaces\/\{workspaceId\}\/(clients|tags|projects)(\/|$)/.exec(path)?.[1];

test("the default twin lag equals the measured read-after-write lag", async () => {
    const folder = new URL("../../spec/model/operations/", import.meta.url);
    const slowest = {};
    for (const file of readdirSync(folder)) {
        const op = JSON.parse(readFileSync(new URL(file, folder)));
        const resource = lagResource(op.official.path);
        if (!resource) continue;
        for (const claim of op.claims.lag) {
            if (claim.label !== "observed" || claim.context.role !== "owner") continue;
            slowest[resource] = Math.max(slowest[resource] ?? 0, claim.value.visibleByMs);
        }
    }
    assert.deepEqual(Object.keys(slowest).sort(), Object.keys(measuredVisibilityMs).sort());
    assert.deepEqual(slowest, { ...measuredVisibilityMs });
    const e = createClockifyEmulator({ rateLimit: false });
    const created = await e.fetch(`/workspaces/${e.workspaceId}/tags`, { method: "POST", body: JSON.stringify({ name: "zz-lag" }) });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    assert.equal((await e.fetch(`/workspaces/${e.workspaceId}/tags/${id}`)).status, 200);
});
