import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPacedClient, createRecorder, groupsOf, mergeMatrix, PROBE_CASES, ProbeStop, PROFILES, ROLES, workspaceFingerprint } from "./role-access-probe.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ID = "5f0c1a2b3c4d5e6f7a8b9c0d";
const sample = { id: "tasks.list_joined", method: "GET", route: "/workspaces/{workspaceId}/projects/{projectId}/tasks" };

test("a row keeps the public fields and nothing of the response body", () => {
    const recorder = createRecorder({ role: "member", profile: "b", plan: "TRIAL" });
    const row = recorder.record(sample, { status: 403, body: { code: 403, message: "Access Denied for Jane Roe, user " + ID, id: ID, name: "Design" } });
    assert.deepEqual(row, { case: "tasks.list_joined", method: "GET", route: sample.route, role: "member", profile: "b", plan: "TRIAL", status: 403, code: 403 });
    assert.equal(JSON.stringify(recorder.rows).includes(ID), false);
    assert.equal(JSON.stringify(recorder.rows).includes("Jane"), false);
});

test("a row keeps an observation from the fixed vocabulary only", () => {
    const recorder = createRecorder({ role: "member", profile: "a", plan: "TRIAL" });
    assert.equal(recorder.record(sample, { status: 200, body: [] }, "sees_joined+public,tasks_embedded").observed, "sees_joined+public,tasks_embedded");
    assert.throws(() => recorder.record(sample, { status: 200, body: [] }, "Design task"), /fixed vocabulary/);
    assert.throws(() => recorder.record(sample, { status: 200, body: [] }, ID), /fixed vocabulary/);
});

test("a row refuses a route that holds an id", () => {
    const recorder = createRecorder({ role: "owner", profile: "a", plan: "TRIAL" });
    assert.throws(() => recorder.record({ ...sample, route: "/workspaces/" + ID + "/projects" }, { status: 200, body: [] }), /template/);
});

test("a case without its prerequisite has no status, and a string code is not a code", () => {
    const recorder = createRecorder({ role: "team_manager", profile: "a", plan: "TRIAL" });
    assert.equal(recorder.record(sample, null, "prerequisite_missing").status, null);
    assert.equal(recorder.record(sample, { status: 400, body: { code: "x" } }).code, null);
    assert.throws(() => createRecorder({ role: "admin", profile: "a", plan: "TRIAL" }), /unknown role/);
    assert.throws(() => createRecorder({ role: "member", profile: "z", plan: "TRIAL" }), /unknown profile/);
});

function fakeClock() {
    let time = 1_000_000;
    const sleeps = [];
    return { now: () => time, sleep: async (ms) => void (sleeps.push(ms), (time += ms)), sleeps };
}
const answer = (status, headers = {}) => new Response(status === 204 ? null : "{}", { status, headers });

test("requests are at least the interval apart and a 4xx is sent once", async () => {
    const clock = fakeClock();
    const sent = [];
    const client = createPacedClient({ fetchImpl: async (url) => (sent.push(clock.now()), answer(sent.length === 2 ? 403 : 200)), minIntervalMs: 1100, budget: 10, ...clock });
    await client.request("https://example.invalid/a", {});
    const second = await client.request("https://example.invalid/b", {});
    await client.request("https://example.invalid/c", {});
    assert.equal(second.status, 403);
    assert.equal(client.count, 3);
    assert.ok(sent[1] - sent[0] >= 1100 && sent[2] - sent[1] >= 1100);
});

test("the budget, a 429, a 401 and a route that does not exist stop the run", async () => {
    const clock = fakeClock();
    const budget = createPacedClient({ fetchImpl: async () => answer(200), budget: 1, ...clock });
    await budget.request("https://example.invalid/", {});
    await assert.rejects(budget.request("https://example.invalid/", {}), (error) => error instanceof ProbeStop && error.reason === "budget_exhausted");
    for (const [status, reason] of [[429, "rate_limited"], [401, "unauthorized"], [405, "dead_route"]]) {
        let calls = 0;
        const client = createPacedClient({ fetchImpl: async () => (calls++, answer(status, { "retry-after": "7" })), budget: 5, ...clock });
        await assert.rejects(client.request("https://example.invalid/", {}), (error) => error instanceof ProbeStop && error.reason === reason);
        assert.equal(calls, 1);
    }
    const noRoute = createPacedClient({ fetchImpl: async () => new Response('{"code":3000,"message":"No static resource"}', { status: 404 }), budget: 5, ...clock });
    await assert.rejects(noRoute.request("https://example.invalid/", {}), (error) => error.reason === "dead_route");
    const noRecord = createPacedClient({ fetchImpl: async () => new Response('{"code":404}', { status: 404 }), budget: 5, ...clock });
    assert.equal((await noRecord.request("https://example.invalid/", {})).status, 404);
});

test("a 5xx and a network error are sent once more after a pause, then stop the run", async () => {
    const clock = fakeClock();
    let calls = 0;
    const recovered = createPacedClient({ fetchImpl: async () => answer(++calls === 1 ? 502 : 200), budget: 5, ...clock });
    assert.equal((await recovered.request("https://example.invalid/", {})).status, 200);
    assert.ok(clock.sleeps.includes(5000));
    calls = 0;
    const down = createPacedClient({ fetchImpl: async () => (calls++, answer(503)), budget: 5, ...clock });
    await assert.rejects(down.request("https://example.invalid/", {}), (error) => error.reason === "server_error");
    assert.equal(calls, 2);
    calls = 0;
    const offline = createPacedClient({ fetchImpl: async () => (calls++, Promise.reject(new Error("offline"))), budget: 5, ...clock });
    await assert.rejects(offline.request("https://example.invalid/", {}), (error) => error.reason === "network_error");
    assert.equal(calls, 2);
});

test("a rerun replaces the rows of the same case, and the order does not depend on the runs", () => {
    const row = (role, profile, status) => ({ case: "user.current", method: "GET", route: "/user", role, profile, plan: "TRIAL", status, code: null });
    const meta = { plan: "TRIAL", groups: ["identity"], workspace: workspaceFingerprint(ID), measuredOn: "2026-12-09" };
    let one = mergeMatrix(null, { ...meta, role: "member", profile: "b", rows: [row("member", "b", 200)] });
    one = mergeMatrix(one, { ...meta, role: "owner", profile: "a", rows: [row("owner", "a", 200)] });
    one = mergeMatrix(one, { ...meta, role: "member", profile: "b", rows: [row("member", "b", 403)] });
    let two = mergeMatrix(null, { ...meta, role: "owner", profile: "a", rows: [row("owner", "a", 200)] });
    two = mergeMatrix(two, { ...meta, role: "member", profile: "b", rows: [row("member", "b", 403)] });
    assert.deepEqual(one, two);
    assert.deepEqual(one.rows.map((entry) => [entry.profile, entry.role, entry.status]), [["a", "owner", 200], ["b", "member", 403]]);
    const other = { case: "tags.list", method: "GET", route: "/workspaces/{workspaceId}/tags", role: "member", profile: "b", plan: "TRIAL", status: 200, code: null };
    const partial = mergeMatrix(one, { ...meta, role: "member", profile: "b", groups: ["tags_clients"], rows: [other] });
    assert.deepEqual(partial.rows.filter((entry) => entry.role === "member").map((entry) => entry.case), ["user.current", "tags.list"]);
    assert.deepEqual(partial.runs.find((run) => run.role === "member").groups, ["identity", "tags_clients"]);
    assert.equal(one.workspace.startsWith("sha256:"), true);
    assert.equal(JSON.stringify(one).includes(ID), false);
});

test("every case has its own name and calls a route of the corrected spec", () => {
    const operations = JSON.parse(fs.readFileSync(path.join(root, "spec/surface/openapi-operations.json"), "utf8")).operations;
    const known = new Set(operations.map((operation) => operation.method + " " + operation.path));
    const ids = PROBE_CASES.map((probeCase) => probeCase.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const probeCase of PROBE_CASES) {
        assert.equal(known.has(probeCase.method + " " + probeCase.route.split("?")[0]), true, probeCase.id);
        assert.equal(/[0-9a-f]{24}/.test(probeCase.route), false, probeCase.id);
    }
});

test("every profile names groups that exist, and profile a runs all but the groups measured in profile f or g alone", () => {
    const groups = new Set(PROBE_CASES.map((probeCase) => probeCase.group));
    assert.deepEqual(new Set(groupsOf("a")), new Set([...groups].filter((group) => group !== "required_fields" && group !== "switches_on")));
    assert.deepEqual(groupsOf("f"), ["required_fields"]);
    assert.deepEqual(groupsOf("g"), ["switches_on"]);
    for (const [id, profile] of Object.entries(PROFILES)) {
        if (profile.groups !== "all") for (const group of profile.groups) assert.equal(groups.has(group), true, id + " " + group);
        if (id !== "f" && id !== "g") assert.ok(groupsOf(id).includes("identity"));
    }
    assert.deepEqual([...ROLES], ["owner", "member", "project_manager", "team_manager"]);
});

test("the sharing cases make, read and delete one shared report of the role itself, on the reports host", async () => {
    const cases = PROBE_CASES.filter((probeCase) => probeCase.group === "sharing");
    assert.deepEqual(
        cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]),
        [
            ["shared_report.create_own", "POST", "/workspaces/{workspaceId}/shared-reports"],
            ["shared_report.view_own", "GET", "/shared-reports/{sharedReportId}"],
            ["shared_report.delete_own", "DELETE", "/workspaces/{workspaceId}/shared-reports/{sharedReportId}"],
        ],
    );
    assert.equal(groupsOf("a").includes("sharing"), true);
    const calls = [];
    const answers = { POST: { status: 200, body: { id: ID } }, GET: { status: 200, body: {} }, DELETE: { status: 204, body: null } };
    const context = (overrides = {}) => ({
        made: {},
        name: (kind) => "zz-roleprobe " + kind,
        call: async (method, route, options) => {
            calls.push([method, route, options.host, options.json?.type ?? null, options.json?.isPublic ?? null]);
            return overrides[method] ?? answers[method];
        },
    });

    const c = context();
    for (const probeCase of cases) await probeCase.run(c);
    const reports = "https://reports.api.clockify.me/v1";
    assert.deepEqual(calls, [
        ["POST", "/workspaces/{workspaceId}/shared-reports", reports, "SUMMARY", false],
        ["GET", "/shared-reports/" + ID, reports, null, null],
        ["DELETE", "/workspaces/{workspaceId}/shared-reports/" + ID, reports, null, null],
    ]);
    assert.equal(c.made.sharedReport, null);

    // A refused create leaves nothing to read or delete.
    calls.length = 0;
    const refused = context({ POST: { status: 403, body: { message: "Access Denied", code: 501 } } });
    const results = [];
    for (const probeCase of cases) results.push(await probeCase.run(refused));
    assert.equal(calls.length, 1);
    assert.deepEqual(results.slice(1), [null, null]);
});

test("the case that creates a project runs last, because it makes its creator a project manager", () => {
    assert.equal(PROBE_CASES.at(-1).id, "project.create");
});
