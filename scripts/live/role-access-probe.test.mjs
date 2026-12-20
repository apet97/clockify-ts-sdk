import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createCaller, DEVELOPER_HOSTS, createPacedClient, createRecorder, groupsOf, mergeMatrix, PROBE_CASES, ProbeStop, PROFILES, readEnvironment, ROLE_KEYS, ROLES, workspaceFingerprint } from "./role-access-probe.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ID = "5f0c1a2b3c4d5e6f7a8b9c0d";
const pinOf = (id) => ({ schemaVersion: 1, algorithm: "sha256", workspaceIdSha256: createHash("sha256").update(id).digest("hex"), purpose: "test" });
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
    assert.throws(() => createRecorder({ role: "viewer", profile: "a", plan: "TRIAL" }), /unknown role/);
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

test("a read is sent once more after a 5xx or a network error and a pause, then stops the run", async () => {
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

test("every profile names groups that exist, and profile a runs all but the groups measured in one of profiles f to i alone", () => {
    const groups = new Set(PROBE_CASES.map((probeCase) => probeCase.group));
    assert.deepEqual(new Set(groupsOf("a")), new Set([...groups].filter((group) => !["required_fields", "switches_on", "rates_on", "project_rate_on", "expenses_for_others_on", "approver_on"].includes(group))));
    assert.deepEqual(groupsOf("f"), ["required_fields"]);
    for (const [id, profile] of Object.entries(PROFILES)) {
        if (profile.groups !== "all") for (const group of profile.groups) assert.equal(groups.has(group), true, id + " " + group);
        if (!"fghi".includes(id)) assert.ok(groupsOf(id).includes("identity"));
    }
    assert.deepEqual([...ROLES], ["owner", "member", "project_manager", "team_manager", "admin"]);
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

    calls.length = 0;
    const refused = context({ POST: { status: 403, body: { message: "Access Denied", code: 501 } } });
    const results = [];
    for (const probeCase of cases) results.push(await probeCase.run(refused));
    assert.equal(calls.length, 1, "a refused create leaves nothing to read or delete");
    assert.deepEqual(results.slice(1), [null, null]);
});

function plainContext(answers = {}, overrides = {}) {
    const calls = [];
    const c = {
        made: { entries: [], otherEntries: [], tags: [], clients: [], projects: [], expenses: [], approvals: [], categories: [], policies: [], groups: [], assignments: [], invoices: [] },
        self: "a".repeat(24),
        other: "b".repeat(24),
        otherAccount: "member",
        manager: "c".repeat(24),
        week: "2024-01-07",
        otherWeek: "2024-02-04",
        fx: { approvalPeriod: "WEEKLY" },
        openProject: "d".repeat(24),
        more: { project: "e".repeat(24), task: "4".repeat(24), client: "f".repeat(24), expense: "1".repeat(24) },
        name: (kind) => "zz-roleprobe " + kind,
        call: async (method, route, options = {}) => {
            const key = method + " " + route.replace(/[0-9a-f]{24}/g, "{id}");
            calls.push((options.as ?? "role") + " " + key);
            return answers[key] ?? { status: method === "DELETE" ? 204 : 200, body: method === "DELETE" ? null : { id: ID, billable: true } };
        },
        ...overrides,
    };
    return { c, calls };
}
const casesOf = (group) => PROBE_CASES.filter((probeCase) => probeCase.group === group);
const DENIED = { status: 403, body: { message: "Access Denied", code: 501 } };

test("the more-writes cases edit own entries in bulk, duplicate one, set a rate and make, change and delete an assignment", async () => {
    const cases = casesOf("more_writes");
    assert.deepEqual(
        cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]),
        [
            ["entry.create_own_plain", "POST", "/workspaces/{workspaceId}/user/{userId}/time-entries"],
            ["entries.bulk_edit_own", "PUT", "/workspaces/{workspaceId}/user/{userId}/time-entries"],
            ["entry.duplicate_own", "POST", "/workspaces/{workspaceId}/user/{userId}/time-entries/{timeEntryId}/duplicate"],
            ["project.user_rate_set", "PUT", "/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate"],
            ["assignment.create", "POST", "/workspaces/{workspaceId}/scheduling/assignments/recurring"],
            ["assignment.update", "PATCH", "/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}"],
            ["assignment.delete", "DELETE", "/workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}"],
        ],
    );
    assert.equal(groupsOf("a").includes("more_writes"), true);

    const allowed = plainContext();
    for (const probeCase of cases) await probeCase.run(allowed.c);
    assert.deepEqual(allowed.calls, [
        "role POST /workspaces/{workspaceId}/user/{id}/time-entries",
        "role PUT /workspaces/{workspaceId}/user/{id}/time-entries",
        "role POST /workspaces/{workspaceId}/user/{id}/time-entries/{id}/duplicate",
        "role PUT /workspaces/{workspaceId}/projects/{id}/users/{id}/hourly-rate",
        "role POST /workspaces/{workspaceId}/scheduling/assignments/recurring",
        "role PATCH /workspaces/{workspaceId}/scheduling/assignments/recurring/{id}",
        "role DELETE /workspaces/{workspaceId}/scheduling/assignments/recurring/{id}",
    ]);
    assert.equal(allowed.c.made.entries.length, 2, "the entry and its duplicate are left for the cleanup");
    assert.equal(allowed.c.made.assignment, null, "the assignment is gone");

    const refused = plainContext({ "POST /workspaces/{workspaceId}/scheduling/assignments/recurring": DENIED });
    const results = [];
    for (const probeCase of cases) results.push(await probeCase.run(refused.c));
    assert.deepEqual(results.slice(5), [null, null]);

    const unprepared = plainContext({}, { more: {} });
    for (const probeCase of cases) assert.equal(await probeCase.run(unprepared.c), null, probeCase.id);
    assert.equal(unprepared.calls.length, 0);
});

test("the single-read cases read one client, one expense, and an invoice and a webhook that do not exist", async () => {
    const cases = casesOf("single_reads");
    assert.deepEqual(
        cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]),
        [
            ["client.get", "GET", "/workspaces/{workspaceId}/clients/{clientId}"],
            ["expense.get_of_member", "GET", "/workspaces/{workspaceId}/expenses/{expenseId}"],
            ["invoice.get_unknown", "GET", "/workspaces/{workspaceId}/invoices/{invoiceId}"],
            ["webhook.get_unknown", "GET", "/workspaces/{workspaceId}/webhooks/{webhookId}"],
        ],
    );
    const { c, calls } = plainContext();
    for (const probeCase of cases) await probeCase.run(c);
    assert.deepEqual(calls, [
        "role GET /workspaces/{workspaceId}/clients/{id}",
        "role GET /workspaces/{workspaceId}/expenses/{id}",
        "role GET /workspaces/{workspaceId}/invoices/{id}",
        "role GET /workspaces/{workspaceId}/webhooks/{id}",
    ]);
});

test("the approval-withdraw case has the owner submit and approve a week of the other user, then withdraws the approval as the role", async () => {
    const cases = casesOf("approval_withdraw");
    assert.deepEqual(cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]), [["approval.withdraw_approval_other", "PATCH", "/workspaces/{workspaceId}/approval-requests/{approvalRequestId}"]]);
    const allowed = plainContext();
    await cases[0].run(allowed.c);
    assert.deepEqual(allowed.calls, [
        "owner POST /workspaces/{workspaceId}/user/{id}/time-entries",
        "owner POST /workspaces/{workspaceId}/approval-requests/users/{id}",
        "owner PATCH /workspaces/{workspaceId}/approval-requests/{id}",
        "role PATCH /workspaces/{workspaceId}/approval-requests/{id}",
    ]);
    assert.equal(allowed.c.made.otherApproval, null, "a withdrawn approval needs no cleanup of its own");
    assert.equal(allowed.c.made.otherEntries.length, 1);

    const refused = plainContext();
    let patches = 0;
    refused.c.call = async (method, route, options = {}) => (method === "PATCH" && (options.as ?? "role") === "role" && ++patches ? DENIED : { status: 200, body: { id: ID } });
    await cases[0].run(refused.c);
    assert.deepEqual(refused.c.made.otherApproval, { id: ID, state: "APPROVED" });
});

test("with the switches on, the entry made for another user is changed and deleted, and the schedule of a project is read", async () => {
    const cases = casesOf("switches_on");
    assert.deepEqual(
        cases.map((probeCase) => probeCase.id),
        ["scheduling.assignments_list_switch_on", "entry.create_for_other_switch_on", "entry.update_other_switch_on", "entry.delete_other_switch_on", "scheduling.project_totals_switch_on"],
    );
    const allowed = plainContext();
    for (const probeCase of cases) await probeCase.run(allowed.c);
    assert.deepEqual(allowed.calls.slice(2), [
        "role PUT /workspaces/{workspaceId}/time-entries/{id}",
        "role DELETE /workspaces/{workspaceId}/time-entries/{id}",
        "role GET /workspaces/{workspaceId}/scheduling/assignments/projects/totals/{id}",
    ]);
    assert.deepEqual(allowed.c.made.otherEntries, []);

    const refused = plainContext({ "POST /workspaces/{workspaceId}/user/{id}/time-entries": DENIED });
    const results = [];
    for (const probeCase of cases) results.push(await probeCase.run(refused.c));
    assert.deepEqual(results.slice(2, 4), [null, null]);
});

test("the manage-writes cases delete a task, edit and delete a tag and a client, and write on the project of prepare-more", async () => {
    const cases = casesOf("manage_writes");
    assert.deepEqual(
        cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]),
        [
            ["task.delete", "DELETE", "/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}"],
            ["tag.update", "PUT", "/workspaces/{workspaceId}/tags/{tagId}"],
            ["tag.delete", "DELETE", "/workspaces/{workspaceId}/tags/{tagId}"],
            ["client.update", "PUT", "/workspaces/{workspaceId}/clients/{clientId}"],
            ["client.delete", "DELETE", "/workspaces/{workspaceId}/clients/{clientId}"],
            ["expense_category.create", "POST", "/workspaces/{workspaceId}/expenses/categories"],
            ["project.delete_managed", "DELETE", "/workspaces/{workspaceId}/projects/{projectId}"],
            ["task.rate_set", "PUT", "/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}/hourly-rate"],
            ["task.cost_rate_set", "PUT", "/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}/cost-rate"],
            ["project.user_cost_rate_set", "PUT", "/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate"],
            ["project.template_set", "PATCH", "/workspaces/{workspaceId}/projects/{projectId}/template"],
            ["project.memberships_replace", "PATCH", "/workspaces/{workspaceId}/projects/{projectId}/memberships"],
            ["project.delete_not_managed", "DELETE", "/workspaces/{workspaceId}/projects/{projectId}"],
        ],
    );
    assert.equal(groupsOf("a").includes("manage_writes"), true);

    const manager = plainContext({}, { role: "project_manager" });
    for (const probeCase of cases) await probeCase.run(manager.c);
    assert.deepEqual(manager.calls, [
        "role POST /workspaces/{workspaceId}/projects/{id}/tasks",
        "role PUT /workspaces/{workspaceId}/projects/{id}/tasks/{id}",
        "role DELETE /workspaces/{workspaceId}/projects/{id}/tasks/{id}",
        "role POST /workspaces/{workspaceId}/tags",
        "role PUT /workspaces/{workspaceId}/tags/{id}",
        "role DELETE /workspaces/{workspaceId}/tags/{id}",
        "role POST /workspaces/{workspaceId}/clients",
        "role PUT /workspaces/{workspaceId}/clients/{id}",
        "role DELETE /workspaces/{workspaceId}/clients/{id}",
        "role POST /workspaces/{workspaceId}/expenses/categories",
        "role POST /workspaces/{workspaceId}/projects",
        "role PUT /workspaces/{workspaceId}/projects/{id}",
        "role DELETE /workspaces/{workspaceId}/projects/{id}",
        "role PUT /workspaces/{workspaceId}/projects/{id}/tasks/{id}/hourly-rate",
        "role PUT /workspaces/{workspaceId}/projects/{id}/tasks/{id}/cost-rate",
        "role PUT /workspaces/{workspaceId}/projects/{id}/users/{id}/cost-rate",
        "role PATCH /workspaces/{workspaceId}/projects/{id}/template",
        "owner PATCH /workspaces/{workspaceId}/projects/{id}/template",
        "role PATCH /workspaces/{workspaceId}/projects/{id}/memberships",
        "owner POST /workspaces/{workspaceId}/projects",
        "owner PUT /workspaces/{workspaceId}/projects/{id}",
        "role DELETE /workspaces/{workspaceId}/projects/{id}",
    ], "a project manager passes every write and deletes a project that it made itself");
    assert.deepEqual([manager.c.made.tags, manager.c.made.clients, manager.c.made.projects, manager.c.made.categories], [[], [], [], [ID]], "what was deleted needs no cleanup; the category does");

    const member = plainContext(
        {
            "DELETE /workspaces/{workspaceId}/tags/{id}": DENIED,
            "PUT /workspaces/{workspaceId}/clients/{id}": DENIED,
            "DELETE /workspaces/{workspaceId}/clients/{id}": DENIED,
            "POST /workspaces/{workspaceId}/expenses/categories": DENIED,
            "PATCH /workspaces/{workspaceId}/projects/{id}/template": DENIED,
            "DELETE /workspaces/{workspaceId}/projects/{id}": DENIED,
        },
        { role: "member" },
    );
    const refused = [];
    for (const probeCase of cases) refused.push(await probeCase.run(member.c));
    assert.equal(refused[6], null);
    assert.equal(member.calls.includes("role POST /workspaces/{workspaceId}/projects"), false);
    assert.equal(member.calls.includes("owner PUT /workspaces/{workspaceId}/clients/{id}"), true, "the owner archives the client that the member may not");
    assert.equal(member.calls.includes("owner PATCH /workspaces/{workspaceId}/projects/{id}/template"), false);
    assert.equal(member.calls.at(-1), "role DELETE /workspaces/{workspaceId}/projects/{id}");
    assert.deepEqual([member.c.made.tags, member.c.made.clients, member.c.made.projects, member.c.made.categories], [[ID], [ID], [ID], []], "what the member is refused stays for the cleanup");

    const unprepared = plainContext({}, { more: {}, role: "member" });
    for (const probeCase of cases.filter((probeCase) => /^(task\.|project\.(user_cost|template|memberships))/.test(probeCase.id))) assert.equal(await probeCase.run(unprepared.c), null, probeCase.id);
    assert.equal(unprepared.calls.length, 0);
});

test("the resubmit cases log an hour, submit the week, log another hour and add it to the submission without and with a type", async () => {
    const cases = casesOf("own_resubmit");
    assert.deepEqual(
        cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]),
        [
            ["approval.resubmit_own_without_type", "POST", "/workspaces/{workspaceId}/approval-requests/resubmit-entries-for-approval"],
            ["approval.resubmit_own", "POST", "/workspaces/{workspaceId}/approval-requests/resubmit-entries-for-approval"],
        ],
    );
    const bodies = [];
    const { c, calls } = plainContext();
    const answer = c.call;
    c.call = (method, route, options = {}) => (route.endsWith("/resubmit-entries-for-approval") && bodies.push(options.json), answer(method, route, options));
    const results = [];
    for (const probeCase of cases) results.push(await probeCase.run(c));
    assert.deepEqual(calls, [
        "role POST /workspaces/{workspaceId}/user/{id}/time-entries",
        "role POST /workspaces/{workspaceId}/approval-requests",
        "role POST /workspaces/{workspaceId}/user/{id}/time-entries",
        "role POST /workspaces/{workspaceId}/approval-requests/resubmit-entries-for-approval",
        "role POST /workspaces/{workspaceId}/approval-requests/resubmit-entries-for-approval",
        "role PATCH /workspaces/{workspaceId}/approval-requests/{id}",
    ]);
    assert.deepEqual(bodies, [
        { period: "WEEKLY", periodStart: "2024-01-07T00:00:00Z" },
        { period: "WEEKLY", periodStart: "2024-01-07T00:00:00Z", type: "TIMESHEET" },
    ]);
    assert.equal(results[1].response.status, 200);
    assert.deepEqual([c.made.entries.length, c.made.ownApproval], [2, null]);

    const stuck = plainContext({ "PATCH /workspaces/{workspaceId}/approval-requests/{id}": DENIED });
    for (const probeCase of cases) await probeCase.run(stuck.c);
    assert.equal(stuck.c.made.ownApproval, ID);

    const refused = plainContext({ "POST /workspaces/{workspaceId}/approval-requests": DENIED });
    assert.deepEqual([await cases[0].run(refused.c), await cases[1].run(refused.c)], [null, null], "without a submission there is nothing to add to");
});

const PREPARED = { project: "e".repeat(24), task: "4".repeat(24), categoryId: "2".repeat(24), policy: "3".repeat(24), group: "6".repeat(24), groupName: "zz-roleprobe more" };

test("the team-writes cases act for another user or for the team: a submission, an expense, time off, a balance, a policy, groups and a rate", async () => {
    const cases = casesOf("team_writes");
    assert.deepEqual(
        cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]),
        [
            ["approval.submit_for_other", "POST", "/workspaces/{workspaceId}/approval-requests/users/{userId}"],
            ["expense.create_for_other", "POST", "/workspaces/{workspaceId}/expenses"],
            ["time_off.request_for_other", "POST", "/workspaces/{workspaceId}/time-off/policies/{policyId}/users/{userId}/requests"],
            ["time_off.balance_change", "PATCH", "/workspaces/{workspaceId}/time-off/balance/policy/{policyId}"],
            ["time_off.policy_create", "POST", "/workspaces/{workspaceId}/time-off/policies"],
            ["group.create", "POST", "/workspaces/{workspaceId}/user-groups"],
            ["group.update", "PUT", "/workspaces/{workspaceId}/user-groups/{groupId}"],
            ["group.add_user", "POST", "/workspaces/{workspaceId}/user-groups/{groupId}/users"],
            ["group.delete", "DELETE", "/workspaces/{workspaceId}/user-groups/{groupId}"],
            ["user.rate_set_unknown", "PUT", "/workspaces/{workspaceId}/users/{userId}/hourly-rate"],
        ],
    );
    const { c, calls } = plainContext({}, { more: { ...PREPARED }, timeOffDay: "2031-03-10" });
    for (const probeCase of cases) await probeCase.run(c);
    assert.deepEqual(calls, [
        "owner POST /workspaces/{workspaceId}/user/{id}/time-entries",
        "role POST /workspaces/{workspaceId}/approval-requests/users/{id}",
        "role POST /workspaces/{workspaceId}/expenses",
        "role POST /workspaces/{workspaceId}/time-off/policies/{id}/users/{id}/requests",
        "role PATCH /workspaces/{workspaceId}/time-off/balance/policy/{id}",
        "role POST /workspaces/{workspaceId}/time-off/policies",
        "role POST /workspaces/{workspaceId}/user-groups",
        "role PUT /workspaces/{workspaceId}/user-groups/{id}",
        "role POST /workspaces/{workspaceId}/user-groups/{id}/users",
        "role DELETE /workspaces/{workspaceId}/user-groups/{id}",
        "role PUT /workspaces/{workspaceId}/users/{id}/hourly-rate",
    ]);
    assert.deepEqual(
        [c.made.approvals, c.made.expenses, c.made.requestedForOther, c.made.policies, c.made.groups, c.made.otherEntries.length, c.more.group],
        [[{ id: ID, state: "PENDING" }], [ID], ID, [ID], [ID], 1, null],
        "everything that passed is left for the cleanup; a group that the role deleted is gone for the next case",
    );

    const everything = Object.fromEntries(calls.filter((call) => call.startsWith("role ")).map((call) => [call.slice(5), DENIED]));
    const refused = plainContext(everything, { more: { ...PREPARED }, timeOffDay: "2031-03-10" });
    for (const probeCase of cases) await probeCase.run(refused.c);
    assert.deepEqual([refused.c.made.approvals, refused.c.made.expenses, refused.c.made.requestedForOther, refused.c.made.policies, refused.c.made.groups, refused.c.more.group], [[], [], undefined, [], [], PREPARED.group]);

    const routes = [];
    await cases.at(-1).run({ call: async (method, route) => (routes.push(method + " " + route), DENIED) });
    assert.deepEqual(routes, ["PUT /workspaces/{workspaceId}/users/5f5f5f5f5f5f5f5f5f5f5f5f/hourly-rate"], "the rate is asked for a user that does not exist, so that no rate can change");

    const unprepared = plainContext({}, { more: {} });
    for (const index of [1, 2, 3, 6, 7, 8]) assert.equal(await cases[index].run(unprepared.c), null, cases[index].id);
});

test("the expense-approval cases submit an expense of the role itself, and decide on one that the owner submitted for the other user", async () => {
    const cases = casesOf("expense_approvals");
    assert.deepEqual(
        cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]),
        [
            ["approval.submit_own_expense", "POST", "/workspaces/{workspaceId}/approval-requests/{approvalRequestId}"],
            ["approval.approve_other_expense", "PATCH", "/workspaces/{workspaceId}/approval-requests/{approvalRequestId}"],
        ],
    );
    const { c, calls } = plainContext({}, { more: { ...PREPARED } });
    for (const probeCase of cases) await probeCase.run(c);
    assert.deepEqual(calls, [
        "role POST /workspaces/{workspaceId}/expenses",
        "role POST /workspaces/{workspaceId}/approval-requests/EXPENSE",
        "role PATCH /workspaces/{workspaceId}/approval-requests/{id}",
        "owner POST /workspaces/{workspaceId}/expenses",
        "owner POST /workspaces/{workspaceId}/approval-requests/users/{id}/EXPENSE",
        "role PATCH /workspaces/{workspaceId}/approval-requests/{id}",
    ]);
    assert.deepEqual([c.made.expenses.length, c.made.approvals], [2, [{ id: ID, state: "APPROVED" }]], "the own submission is withdrawn; the approved one is left for the cleanup, which withdraws the approval");

    const refused = plainContext({ "PATCH /workspaces/{workspaceId}/approval-requests/{id}": DENIED }, { more: { ...PREPARED } });
    for (const probeCase of cases) await probeCase.run(refused.c);
    assert.deepEqual(refused.c.made.approvals, [{ id: ID, state: "PENDING" }, { id: ID, state: "PENDING" }]);

    const unprepared = plainContext({}, { more: {} });
    for (const probeCase of cases) assert.equal(await probeCase.run(unprepared.c), null, probeCase.id);
    assert.equal(unprepared.calls.length, 0);
});

test("the expense-resubmit case submits an expense, records a second one and adds it to the submission with the expense type", async () => {
    const cases = casesOf("expense_resubmit");
    assert.deepEqual(cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]), [["approval.resubmit_own_expense", "POST", "/workspaces/{workspaceId}/approval-requests/resubmit-entries-for-approval"]]);
    assert.equal(groupsOf("a").includes("expense_resubmit"), true);
    const bodies = [];
    const { c, calls } = plainContext({}, { more: { ...PREPARED } });
    const answer = c.call;
    c.call = (method, route, options = {}) => (route.endsWith("/resubmit-entries-for-approval") && bodies.push(options.json), answer(method, route, options));
    const result = await cases[0].run(c);
    assert.deepEqual(calls, [
        "role POST /workspaces/{workspaceId}/expenses",
        "role POST /workspaces/{workspaceId}/approval-requests/EXPENSE",
        "role POST /workspaces/{workspaceId}/expenses",
        "role POST /workspaces/{workspaceId}/approval-requests/resubmit-entries-for-approval",
        "role PATCH /workspaces/{workspaceId}/approval-requests/{id}",
    ]);
    assert.deepEqual(bodies, [{ period: "WEEKLY", periodStart: "2024-01-21T00:00:00Z", type: "EXPENSE" }]);
    assert.equal(result.response.status, 200);
    assert.deepEqual([c.made.expenses.length, c.made.approvals], [2, []]);

    const stuck = plainContext({ "PATCH /workspaces/{workspaceId}/approval-requests/{id}": DENIED }, { more: { ...PREPARED } });
    await cases[0].run(stuck.c);
    assert.deepEqual(stuck.c.made.approvals, [{ id: ID, state: "PENDING" }]);

    const unprepared = plainContext({}, { more: {} });
    assert.equal(await cases[0].run(unprepared.c), null);
    assert.equal(unprepared.calls.length, 0);
});

test("profiles g, h and i hold the cases that need a switch: expenses for others, the other rates, approvals by a project manager", async () => {
    assert.deepEqual(groupsOf("g"), ["switches_on", "expenses_for_others_on"]);
    assert.deepEqual(groupsOf("h"), ["rates_on", "project_rate_on"]);
    assert.deepEqual(groupsOf("i"), ["approver_on"]);
    assert.deepEqual(
        casesOf("rates_on").map((probeCase) => [probeCase.id, probeCase.route]),
        [
            ["project.user_rate_set_switch_on", "/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate"],
            ["task.rate_set_switch_on", "/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}/hourly-rate"],
            ["task.cost_rate_set_switch_on", "/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}/cost-rate"],
            ["project.user_cost_rate_set_switch_on", "/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate"],
        ],
    );

    const expenses = casesOf("expenses_for_others_on");
    assert.deepEqual(expenses.map((probeCase) => [probeCase.id, probeCase.method]), [["expense.create_for_other_switch_on", "POST"], ["expense.update_other_switch_on", "PUT"], ["expense.delete_other_switch_on", "DELETE"]]);
    const team = plainContext({}, { more: { ...PREPARED } });
    for (const probeCase of expenses) await probeCase.run(team.c);
    assert.deepEqual(team.calls, ["role POST /workspaces/{workspaceId}/expenses", "role PUT /workspaces/{workspaceId}/expenses/{id}", "role DELETE /workspaces/{workspaceId}/expenses/{id}"]);
    assert.deepEqual([team.c.made.otherExpense, team.c.made.expenses], [null, []]);
    const refused = plainContext({ "POST /workspaces/{workspaceId}/expenses": DENIED }, { more: { ...PREPARED } });
    const results = [];
    for (const probeCase of expenses) results.push(await probeCase.run(refused.c));
    assert.deepEqual(results.slice(1), [null, null]);

    const approver = casesOf("approver_on");
    assert.deepEqual(approver.map((probeCase) => probeCase.id), ["approvals.list_pending_switch_on", "approval.approve_other_switch_on", "approval.withdraw_approval_other_switch_on"]);
    const manager = plainContext({}, { more: { ...PREPARED } });
    for (const probeCase of approver) await probeCase.run(manager.c);
    assert.deepEqual(manager.calls, [
        "owner POST /workspaces/{workspaceId}/user/{id}/time-entries",
        "owner POST /workspaces/{workspaceId}/approval-requests/users/{id}",
        "role GET /workspaces/{workspaceId}/approval-requests",
        "role PATCH /workspaces/{workspaceId}/approval-requests/{id}",
        "role PATCH /workspaces/{workspaceId}/approval-requests/{id}",
    ]);
    assert.deepEqual([manager.c.made.approvals, manager.c.made.otherEntries.length], [[], 1]);
});

test("the case that creates a project runs last, because it makes its creator a project manager", () => {
    assert.equal(PROBE_CASES.at(-1).id, "project.create");
});

test("the others-writes cases change a project of others, set the rate of a project and add to another user's submitted week", async () => {
    const cases = casesOf("others_writes");
    assert.deepEqual(
        cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]),
        [
            ["project.update_not_managed", "PUT", "/workspaces/{workspaceId}/projects/{projectId}"],
            ["project.rate_set", "PUT", "/workspaces/{workspaceId}/projects/{projectId}"],
            ["approval.resubmit_for_other_without_type", "POST", "/workspaces/{workspaceId}/approval-requests/users/{userId}/resubmit-entries-for-approval"],
            ["approval.resubmit_for_other", "POST", "/workspaces/{workspaceId}/approval-requests/users/{userId}/resubmit-entries-for-approval"],
        ],
    );
    const bodies = [];
    const { c, calls } = plainContext({}, { more: { ...PREPARED, projectName: "zz-roleprobe project" } });
    const plainCall = c.call;
    c.call = (method, route, options = {}) => {
        if (!options.as) bodies.push(options.json);
        return plainCall(method, route, options);
    };
    const results = [];
    for (const probeCase of cases) results.push(await probeCase.run(c));
    assert.deepEqual(calls, [
        "owner POST /workspaces/{workspaceId}/projects",
        "role PUT /workspaces/{workspaceId}/projects/{id}",
        "owner PUT /workspaces/{workspaceId}/projects/{id}",
        "role PUT /workspaces/{workspaceId}/projects/{id}",
        "owner POST /workspaces/{workspaceId}/user/{id}/time-entries",
        "owner POST /workspaces/{workspaceId}/approval-requests/users/{id}",
        "owner POST /workspaces/{workspaceId}/user/{id}/time-entries",
        "role POST /workspaces/{workspaceId}/approval-requests/users/{id}/resubmit-entries-for-approval",
        "role POST /workspaces/{workspaceId}/approval-requests/users/{id}/resubmit-entries-for-approval",
    ]);
    assert.deepEqual([c.made.projects, c.made.approvals, c.made.otherEntries.length], [[ID], [{ id: ID, state: "PENDING" }], 2], "the project of others is left for the cleanup, and so are the submission and its two entries");
    assert.deepEqual(bodies[1], { name: "zz-roleprobe project", isPublic: true, hourlyRate: { amount: 200 } }, "the rate goes to the project that the manager's account made, with the fields that a project update replaces");
    assert.equal(results[1].observed, "rate_not_set", "the owner sets another rate first, so that the role's update changes it: an update that keeps the rate passes");
    assert.deepEqual(bodies.slice(2), [
        { period: "WEEKLY", periodStart: "2024-02-25T00:00:00Z" },
        { period: "WEEKLY", periodStart: "2024-02-25T00:00:00Z", type: "TIMESHEET" },
    ], "the two additions differ in the type alone, three weeks after the other account's week");

    const bare = plainContext({ "POST /workspaces/{workspaceId}/approval-requests/users/{id}": DENIED }, { more: {}, openProject: undefined });
    const bareResults = [];
    for (const probeCase of cases) bareResults.push(await probeCase.run(bare.c));
    assert.deepEqual(bareResults.slice(1), [null, null, null], "without the prepared project there is no rate to set, and without a submission nothing to add to");
});

test("the admin-writes cases change, archive and delete a category and a policy of the owner, grant a balance and set a user's rate", async () => {
    const cases = casesOf("admin_writes");
    assert.deepEqual(
        cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]),
        [
            ["expense_category.update", "PUT", "/workspaces/{workspaceId}/expenses/categories/{categoryId}"],
            ["expense_category.archive", "PATCH", "/workspaces/{workspaceId}/expenses/categories/{categoryId}/status"],
            ["expense_category.delete", "DELETE", "/workspaces/{workspaceId}/expenses/categories/{categoryId}"],
            ["time_off.policy_update", "PUT", "/workspaces/{workspaceId}/time-off/policies/{policyId}"],
            ["time_off.balance_assignment_create", "POST", "/workspaces/{workspaceId}/time-off/balance/assignment"],
            ["time_off.balance_assignments_list", "GET", "/workspaces/{workspaceId}/time-off/balance/assignment/user/{userId}/policy/{policyId}"],
            ["time_off.policy_archive", "PATCH", "/workspaces/{workspaceId}/time-off/policies/{policyId}"],
            ["time_off.policy_delete", "DELETE", "/workspaces/{workspaceId}/time-off/policies/{policyId}"],
            ["user.rate_set", "PUT", "/workspaces/{workspaceId}/users/{userId}/hourly-rate"],
        ],
    );
    const refused = Object.fromEntries(
        [
            "PUT /workspaces/{workspaceId}/expenses/categories/{id}",
            "PATCH /workspaces/{workspaceId}/expenses/categories/{id}/status",
            "DELETE /workspaces/{workspaceId}/expenses/categories/{id}",
            "PUT /workspaces/{workspaceId}/time-off/policies/{id}",
            "POST /workspaces/{workspaceId}/time-off/balance/assignment",
            "GET /workspaces/{workspaceId}/time-off/balance/assignment/user/{id}/policy/{id}",
            "PATCH /workspaces/{workspaceId}/time-off/policies/{id}",
            "DELETE /workspaces/{workspaceId}/time-off/policies/{id}",
            "PUT /workspaces/{workspaceId}/users/{id}/hourly-rate",
        ].map((key) => [key, DENIED]),
    );
    const bodies = [];
    const { c, calls } = plainContext(refused, { role: "member" });
    const plainCall = c.call;
    c.call = (method, route, options = {}) => {
        if (!options.as) bodies.push([method, options.json]);
        return plainCall(method, route, options);
    };
    for (const probeCase of cases) await probeCase.run(c);
    assert.deepEqual(calls, [
        "owner POST /workspaces/{workspaceId}/expenses/categories",
        "role PUT /workspaces/{workspaceId}/expenses/categories/{id}",
        "role PATCH /workspaces/{workspaceId}/expenses/categories/{id}/status",
        "role DELETE /workspaces/{workspaceId}/expenses/categories/{id}",
        "owner POST /workspaces/{workspaceId}/time-off/policies",
        "role PUT /workspaces/{workspaceId}/time-off/policies/{id}",
        "role POST /workspaces/{workspaceId}/time-off/balance/assignment",
        "role GET /workspaces/{workspaceId}/time-off/balance/assignment/user/{id}/policy/{id}",
        "role PATCH /workspaces/{workspaceId}/time-off/policies/{id}",
        "role DELETE /workspaces/{workspaceId}/time-off/policies/{id}",
        "role PUT /workspaces/{workspaceId}/users/{id}/hourly-rate",
    ], "for a refused role the owner makes the two records and the role's requests follow");
    assert.deepEqual([c.made.categories, c.made.policies], [[ID], [ID]], "both records of a refused role stay for the cleanup");
    assert.deepEqual(bodies[0], ["PUT", { name: "zz-roleprobe category-of-owner, edited" }], "the edits carry a new name, so that a caller who may edit is not told that the name exists");
    assert.deepEqual(bodies[1], ["PATCH", { archived: true }]);
    assert.equal(bodies[3][1].name, "zz-roleprobe policy-of-owner, edited");
    for (const field of ["allowHalfDay", "allowNegativeBalance", "approve", "archived", "everyoneIncludingNew", "hasExpiration", "userGroups", "users"]) assert.notEqual(bodies[3][1][field], undefined, field);
    assert.equal(bodies[3][1].timeUnit, undefined);
    assert.deepEqual(bodies[4], ["POST", { policyId: ID, userIds: [c.other], balance: 1, note: "Granted by the role probe" }]);
    assert.deepEqual(bodies[6], ["PATCH", { status: "ARCHIVED" }]);
    assert.deepEqual(bodies[8], ["PUT", { amount: 100 }]);
    assert.equal(calls.at(-1).includes("/users/{id}/hourly-rate"), true);

    const owner = plainContext({}, { role: "owner" });
    const results = [];
    for (const probeCase of cases) results.push(await probeCase.run(owner.c));
    assert.deepEqual([owner.c.made.categories, owner.c.made.policies], [[], []], "a caller who deletes the two records leaves nothing for the cleanup");
    assert.equal(results.at(-1), null);
    assert.equal(owner.calls.some((call) => call.includes("/hourly-rate")), false, "the owner is not sent the rate of a user: no route sets a rate back to empty");

    const bare = plainContext({ "POST /workspaces/{workspaceId}/expenses/categories": DENIED, "POST /workspaces/{workspaceId}/time-off/policies": DENIED }, { role: "member" });
    const bareResults = [];
    for (const probeCase of cases) bareResults.push(await probeCase.run(bare.c));
    assert.deepEqual(bareResults.slice(0, 8), [null, null, null, null, null, null, null, null], "without the two records nothing is sent for them");
});

test("the cases of a project manager on a project of others send every project write to a project of the owner", async () => {
    const cases = casesOf("others_project_writes");
    assert.deepEqual(
        cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]),
        [
            ["project.estimate_not_managed", "PATCH", "/workspaces/{workspaceId}/projects/{projectId}/estimate"],
            ["project.add_member_not_managed", "POST", "/workspaces/{workspaceId}/projects/{projectId}/memberships"],
            ["project.memberships_replace_not_managed", "PATCH", "/workspaces/{workspaceId}/projects/{projectId}/memberships"],
            ["project.template_set_not_managed", "PATCH", "/workspaces/{workspaceId}/projects/{projectId}/template"],
            ["project.user_rate_set_not_managed", "PUT", "/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/hourly-rate"],
            ["project.user_cost_rate_set_not_managed", "PUT", "/workspaces/{workspaceId}/projects/{projectId}/users/{userId}/cost-rate"],
            ["task.rate_set_not_managed", "PUT", "/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}/hourly-rate"],
            ["task.cost_rate_set_not_managed", "PUT", "/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}/cost-rate"],
            ["task.update_not_managed", "PUT", "/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}"],
            ["task.delete_not_managed", "DELETE", "/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}"],
        ],
    );
    const OWNER = "9".repeat(24);
    const project = { status: 201, body: { id: ID, memberships: [{ userId: OWNER }] } };
    const bodies = [];
    const { c, calls } = plainContext({ "POST /workspaces/{workspaceId}/projects": project }, { role: "project_manager" });
    const plainCall = c.call;
    c.call = (method, route, options = {}) => {
        if (!options.as) bodies.push([route.includes(OWNER), options.json]);
        return plainCall(method, route, options);
    };
    for (const probeCase of cases) await probeCase.run(c);
    assert.deepEqual(calls, [
        "owner POST /workspaces/{workspaceId}/projects",
        "owner POST /workspaces/{workspaceId}/projects/{id}/tasks",
        "role PATCH /workspaces/{workspaceId}/projects/{id}/estimate",
        "role POST /workspaces/{workspaceId}/projects/{id}/memberships",
        "role PATCH /workspaces/{workspaceId}/projects/{id}/memberships",
        "role PATCH /workspaces/{workspaceId}/projects/{id}/template",
        "owner PATCH /workspaces/{workspaceId}/projects/{id}/template",
        "role PUT /workspaces/{workspaceId}/projects/{id}/users/{id}/hourly-rate",
        "role PUT /workspaces/{workspaceId}/projects/{id}/users/{id}/cost-rate",
        "role PUT /workspaces/{workspaceId}/projects/{id}/tasks/{id}/hourly-rate",
        "role PUT /workspaces/{workspaceId}/projects/{id}/tasks/{id}/cost-rate",
        "role PUT /workspaces/{workspaceId}/projects/{id}/tasks/{id}",
        "owner PUT /workspaces/{workspaceId}/projects/{id}/tasks/{id}",
        "role DELETE /workspaces/{workspaceId}/projects/{id}/tasks/{id}",
    ]);
    assert.deepEqual(c.made.projects, [ID]);
    assert.deepEqual(bodies[2], [false, { memberships: [{ userId: OWNER }] }], "the member list is replaced by the one member the project has, its owner");
    assert.deepEqual([bodies[4], bodies[5]], [[true, { amount: 100 }], [true, { amount: 100 }]], "the role is asked to set the rates of the project's owner");

    for (const role of ["owner", "member", "team_manager"]) {
        const other = plainContext({}, { role });
        for (const probeCase of cases) assert.equal(await probeCase.run(other.c), null, role + " " + probeCase.id);
        assert.deepEqual(other.calls, [], role + " is measured on a project of others by the cases of the other groups");
    }
});

test("with the rates switch on, the rate of a project is changed through the project update", async () => {
    const cases = casesOf("project_rate_on");
    assert.deepEqual(cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]), [["project.rate_set_switch_on", "PUT", "/workspaces/{workspaceId}/projects/{projectId}"]]);
    const answers = { "PUT /workspaces/{workspaceId}/projects/{id}": { status: 200, body: { id: ID, hourlyRate: { amount: 200 } } } };
    const { c, calls } = plainContext(answers, { more: { ...PREPARED, projectName: "zz-roleprobe project" } });
    const result = await cases[0].run(c);
    assert.deepEqual(calls, ["owner PUT /workspaces/{workspaceId}/projects/{id}", "role PUT /workspaces/{workspaceId}/projects/{id}"]);
    assert.equal(result.observed, "rate_set");
    assert.equal(await cases[0].run(plainContext({}, { more: {} }).c), null);
});

test("the named-writes and manager-rights cases cover the last routes that the list of web app actions names", async () => {
    const cases = [...casesOf("named_writes"), ...casesOf("manager_rights")];
    assert.deepEqual(casesOf("manager_rights").map((probeCase) => probeCase.id), ["user.role_grant", "user.role_revoke", "project.create_from_template"]);
    assert.deepEqual(
        cases.map((probeCase) => [probeCase.id, probeCase.method, probeCase.route]),
        [
            ["entries.delete_many_own", "DELETE", "/workspaces/{workspaceId}/user/{userId}/time-entries"],
            ["entries.delete_many_other", "DELETE", "/workspaces/{workspaceId}/user/{userId}/time-entries"],
            ["approval.submit_for_other_expense", "POST", "/workspaces/{workspaceId}/approval-requests/users/{userId}/{type}"],
            ["group.remove_user", "DELETE", "/workspaces/{workspaceId}/user-groups/{groupId}/users/{userId}"],
            ["scheduling.project_totals_all", "GET", "/workspaces/{workspaceId}/scheduling/assignments/projects/totals"],
            ["scheduling.project_totals_search", "POST", "/workspaces/{workspaceId}/scheduling/assignments/projects/totals"],
            ["assignment.copy", "POST", "/workspaces/{workspaceId}/scheduling/assignments/{assignmentId}/copy"],
            ["assignment.series_change", "PUT", "/workspaces/{workspaceId}/scheduling/assignments/series/{assignmentId}"],
            ["assignments.publish", "PUT", "/workspaces/{workspaceId}/scheduling/assignments/publish"],
            ["shared_report.update", "PUT", "/workspaces/{workspaceId}/shared-reports/{sharedReportId}"],
            ["member_profile.update_own", "PATCH", "/workspaces/{workspaceId}/member-profile/{userId}"],
            ["member_profile.update_other", "PATCH", "/workspaces/{workspaceId}/member-profile/{userId}"],
            ["user.status_set", "PUT", "/workspaces/{workspaceId}/users/{userId}"],
            ["user.cost_rate_set", "PUT", "/workspaces/{workspaceId}/users/{userId}/cost-rate"],
            ["workspace.rate_set_same", "PUT", "/workspaces/{workspaceId}/hourly-rate"],
            ["workspace.cost_rate_set_same", "PUT", "/workspaces/{workspaceId}/cost-rate"],
            ["invoice.create", "POST", "/workspaces/{workspaceId}/invoices"],
            ["user.role_grant", "POST", "/workspaces/{workspaceId}/users/{userId}/roles"],
            ["user.role_revoke", "DELETE", "/workspaces/{workspaceId}/users/{userId}/roles"],
            ["project.create_from_template", "POST", "/workspaces/{workspaceId}/projects/from-template"],
        ],
    );
    const answers = {
        "GET /workspaces/{workspaceId}/member-profile/{id}": { status: 200, body: { workCapacity: "PT8H" } },
        "GET /workspaces/{workspaceId}": { status: 200, body: { hourlyRate: { amount: 0, currency: "GBP" }, costRate: { amount: 0, currency: "GBP" } } },
    };
    const more = { ...PREPARED, client: "f".repeat(24) };

    const bodies = {};
    const allowed = plainContext(answers, { more, role: "project_manager" });
    const allowedCall = allowed.c.call;
    allowed.c.call = (method, route, options = {}) => {
        if (!options.as) bodies[method + " " + route.replace(/[0-9a-f]{24}/g, "{id}").replace("/workspaces/{workspaceId}", "")] = options.json ?? options.query;
        return allowedCall(method, route, options);
    };
    for (const probeCase of cases) await probeCase.run(allowed.c);
    assert.deepEqual(allowed.calls, [
        "role POST /workspaces/{workspaceId}/time-entries",
        "role DELETE /workspaces/{workspaceId}/user/{id}/time-entries",
        "owner POST /workspaces/{workspaceId}/user/{id}/time-entries",
        "role DELETE /workspaces/{workspaceId}/user/{id}/time-entries",
        "owner POST /workspaces/{workspaceId}/expenses",
        "role POST /workspaces/{workspaceId}/approval-requests/users/{id}/EXPENSE",
        "owner POST /workspaces/{workspaceId}/user-groups",
        "owner POST /workspaces/{workspaceId}/user-groups/{id}/users",
        "role DELETE /workspaces/{workspaceId}/user-groups/{id}/users/{id}",
        "role GET /workspaces/{workspaceId}/scheduling/assignments/projects/totals",
        "role POST /workspaces/{workspaceId}/scheduling/assignments/projects/totals",
        "owner POST /workspaces/{workspaceId}/scheduling/assignments/recurring",
        "role POST /workspaces/{workspaceId}/scheduling/assignments/{id}/copy",
        "role PUT /workspaces/{workspaceId}/scheduling/assignments/series/{id}",
        "role PUT /workspaces/{workspaceId}/scheduling/assignments/publish",
        "owner POST /workspaces/{workspaceId}/shared-reports",
        "role PUT /workspaces/{workspaceId}/shared-reports/{id}",
        "owner GET /workspaces/{workspaceId}/member-profile/{id}",
        "role PATCH /workspaces/{workspaceId}/member-profile/{id}",
        "owner GET /workspaces/{workspaceId}/member-profile/{id}",
        "role PATCH /workspaces/{workspaceId}/member-profile/{id}",
        "role PUT /workspaces/{workspaceId}/users/{id}",
        "role PUT /workspaces/{workspaceId}/users/{id}/cost-rate",
        "owner GET /workspaces/{workspaceId}",
        "role PUT /workspaces/{workspaceId}/hourly-rate",
        "role PUT /workspaces/{workspaceId}/cost-rate",
        "role POST /workspaces/{workspaceId}/invoices",
        "role POST /workspaces/{workspaceId}/users/{id}/roles",
        "role DELETE /workspaces/{workspaceId}/users/{id}/roles",
        "owner PATCH /workspaces/{workspaceId}/projects/{id}/template",
        "role POST /workspaces/{workspaceId}/projects/from-template",
        "owner PATCH /workspaces/{workspaceId}/projects/{id}/template",
    ], "a caller who may do everything sends one request of the role per case, after what the owner has to set up");
    assert.deepEqual([allowed.c.made.entries, allowed.c.made.otherEntries], [[], []], "nothing of the deleted entries is left");
    assert.deepEqual(
        [allowed.c.made.approvals, allowed.c.made.groups, allowed.c.made.assignments, allowed.c.made.sharedReport, allowed.c.made.projects, allowed.c.made.invoices],
        [[{ id: ID, state: "PENDING" }], [ID], [ID], ID, [ID], [ID]],
        "the submission, the group, the assignment, the report, the project and the invoice are left for the cleanup",
    );
    assert.equal(allowed.c.made.roleGranted, false, "the grant was taken back");
    assert.deepEqual(bodies["DELETE /user/{id}/time-entries"], { "time-entry-ids": ID });
    assert.deepEqual(bodies["POST /scheduling/assignments/{id}/copy"], { userId: allowed.c.self, seriesUpdateOption: "THIS_ONE" });
    assert.deepEqual(bodies["PUT /scheduling/assignments/series/{id}"], { repeat: false, weeks: 1 });
    assert.deepEqual(bodies["PUT /scheduling/assignments/publish"], { start: "2099-06-01T00:00:00Z", end: "2099-06-03T00:00:00Z", notifyUsers: false });
    assert.deepEqual(bodies["POST /users/{id}/roles"], { role: "PROJECT_MANAGER", entityId: more.project }, "a project manager gives the rights on the project it manages");
    assert.equal(bodies["POST /projects/from-template"].templateProjectId, more.project, "the managed project is the template");

    const ownerMade = [];
    const other = plainContext(answers, { more, role: "team_manager" });
    const otherCall = other.c.call;
    other.c.call = (method, route, options = {}) => {
        if (options.as === "owner" && method === "POST" && route.endsWith("/projects")) ownerMade.push(options.json.isPublic);
        return otherCall(method, route, options);
    };
    await casesOf("manager_rights")[0].run(other.c);
    assert.deepEqual(ownerMade, [true], "for every other role the owner makes a public project: the rights go only to a user who can see it");
    assert.deepEqual(bodies["PATCH /member-profile/{id}"], { workCapacity: "PT8H" }, "the profile gets the working time it has, so a success changes nothing");
    assert.deepEqual(bodies["PUT /users/{id}"], { status: "ACTIVE" }, "the user gets the status it has, so a success changes nothing");
    assert.deepEqual([bodies["PUT /hourly-rate"], bodies["PUT /cost-rate"]], [{ amount: 0 }, { amount: 0 }], "the workspace gets the rates it has, so a success changes nothing");
    assert.deepEqual([bodies["POST /invoices"].clientId, bodies["POST /invoices"].currency], [more.client, "GBP"]);

    const refused = plainContext(answers, { more, role: "member" });
    const refusedCall = refused.c.call;
    refused.c.call = async (method, route, options = {}) => {
        const answer = await refusedCall(method, route, options);
        return options.as ? answer : DENIED;
    };
    const results = [];
    for (const probeCase of cases) results.push(await probeCase.run(refused.c));
    assert.equal(results[0], null);
    assert.deepEqual(
        refused.calls.filter((call) => call.startsWith("owner ")),
        [
            "owner POST /workspaces/{workspaceId}/user/{id}/time-entries",
            "owner POST /workspaces/{workspaceId}/expenses",
            "owner POST /workspaces/{workspaceId}/user-groups",
            "owner POST /workspaces/{workspaceId}/user-groups/{id}/users",
            "owner POST /workspaces/{workspaceId}/scheduling/assignments/recurring",
            "owner POST /workspaces/{workspaceId}/shared-reports",
            "owner GET /workspaces/{workspaceId}/member-profile/{id}",
            "owner GET /workspaces/{workspaceId}/member-profile/{id}",
            "owner GET /workspaces/{workspaceId}",
            "owner POST /workspaces/{workspaceId}/projects",
            "owner POST /workspaces/{workspaceId}/users/{id}/roles",
            "owner PATCH /workspaces/{workspaceId}/projects/{id}/template",
            "owner PATCH /workspaces/{workspaceId}/projects/{id}/template",
        ],
        "for a role that is refused everything and is no project manager, the owner makes the project and the grant that the role is then asked to use and to take back",
    );
    assert.deepEqual([refused.c.made.otherEntries, refused.c.made.assignments, refused.c.made.projects, refused.c.made.roleGranted], [[ID], [ID], [ID], true], "the grant stays for the cleanup");
    assert.equal(results.slice(1).every((result) => (result.response ?? result).status === 403), true);

    const owner = plainContext(answers, { more, role: "owner" });
    for (const id of ["user.cost_rate_set", "workspace.rate_set_same", "workspace.cost_rate_set_same"]) assert.equal(await cases.find((probeCase) => probeCase.id === id).run(owner.c), null);
    assert.deepEqual(owner.calls, [], "the owner is not sent the three rate changes: no route sets a rate back to empty");
});

test("the team manager role sends the key of its own account", () => {
    assert.equal(ROLE_KEYS.team_manager, "CLOCKIFY_TEAM_MANAGER_API_KEY");
    const env = { CLOCKIFY_ROLES_WORKSPACE_ID: ID, CLOCKIFY_ROLE_PROBE_ACK: "1", CLOCKIFY_OWNER_API_KEY: "o", CLOCKIFY_MEMBER_API_KEY: "m", CLOCKIFY_MANAGER_API_KEY: "p", CLOCKIFY_TEAM_MANAGER_API_KEY: "t" };
    const { keys } = readEnvironment(env, { rolePin: pinOf(ID) });
    assert.deepEqual(keys, { owner: "o", member: "m", manager: "p", team_manager: "t", admin: "" });
    assert.equal(readEnvironment({ ...env, CLOCKIFY_ADMIN_API_KEY: "a" }, { rolePin: pinOf(ID) }).keys.admin, "a");
});

test("the developer workspace passes by its own pin and answers on the developer hosts", () => {
    const env = { CLOCKIFY_ROLES_WORKSPACE_ID: ID, CLOCKIFY_ROLE_PROBE_ACK: "1", CLOCKIFY_OWNER_API_KEY: "o" };
    const other = { algorithm: "sha256", workspaceIdSha256: "0".repeat(64) };
    assert.equal(readEnvironment(env, { rolePin: other, developerPin: pinOf(ID) }).developer, true);
    assert.equal(readEnvironment(env, { rolePin: pinOf(ID), developerPin: other }).developer, false);
    assert.throws(() => readEnvironment(env, { rolePin: other, developerPin: other }), (error) => error instanceof ProbeStop && error.reason === "not_the_pinned_role_test_workspace");
    assert.equal(DEVELOPER_HOSTS.api, "https://developer.clockify.me/api/v1");
});

test("the caller sends nothing to another workspace and allows the global reads of the account", async () => {
    const sent = [];
    const client = { request: async (url, init, meta) => (sent.push([String(url), meta]), { status: 200, body: {} }) };
    const call = createCaller({ client, workspaceId: ID, keys: { owner: "o", member: "m" }, role: "member" });
    const other = "6a0c1a2b3c4d5e6f7a8b9c0d";
    await assert.rejects(call("GET", "/workspaces/" + other + "/tags", { as: "owner" }), (error) => error instanceof ProbeStop && error.reason === "foreign_workspace");
    await assert.rejects(call("GET", "/workspaces/" + other), (error) => error.reason === "foreign_workspace");
    await assert.rejects(call("GET", "/users/" + ID), (error) => error.reason === "foreign_workspace");
    assert.equal(sent.length, 0);
    await call("GET", "/user");
    await call("GET", "/workspaces", { as: "owner" });
    await call("PUT", "/workspaces/{workspaceId}/time-entries/" + other, { json: {}, label: "step-1" });
    assert.deepEqual(
        sent.map(([url, meta]) => [url.replace(ID, "{ws}"), meta.account, meta.method, meta.route, meta.step]),
        [
            ["https://api.clockify.me/api/v1/user", "member", "GET", "/user", ""],
            ["https://api.clockify.me/api/v1/workspaces", "owner", "GET", "/workspaces", ""],
            ["https://api.clockify.me/api/v1/workspaces/{ws}/time-entries/" + other, "member", "PUT", "/workspaces/{workspaceId}/time-entries/{id}", "step-1"],
        ],
    );
});

test("with a reserve, measuring stops at the budget less the reserve and the cleanup spends the rest", async () => {
    const clock = fakeClock();
    const client = createPacedClient({ fetchImpl: async () => answer(200), budget: 3, reserve: 1, ...clock });
    await client.request("https://example.invalid/", {});
    await client.request("https://example.invalid/", {});
    await assert.rejects(client.request("https://example.invalid/", {}), (error) => error instanceof ProbeStop && error.reason === "measure_budget_exhausted");
    client.startCleanup();
    await client.request("https://example.invalid/", {});
    await assert.rejects(client.request("https://example.invalid/", {}), (error) => error.reason === "budget_exhausted");
    assert.equal(client.count, 3);
});

test("a write is never sent again after a 5xx or a network error", async () => {
    const clock = fakeClock();
    let calls = 0;
    const created = createPacedClient({ fetchImpl: async () => answer(++calls === 1 ? 502 : 201), budget: 5, ...clock });
    await assert.rejects(created.request("https://example.invalid/", { method: "POST" }), (error) => error instanceof ProbeStop && error.reason === "server_error");
    assert.equal(calls, 1);
    calls = 0;
    const offline = createPacedClient({ fetchImpl: async () => (calls++, Promise.reject(new Error("offline"))), budget: 5, ...clock });
    await assert.rejects(offline.request("https://example.invalid/", { method: "DELETE" }), (error) => error.reason === "network_error");
    assert.equal(calls, 1);
    assert.ok(!clock.sleeps.includes(5000));
});

test("without the server-error retry, the first 5xx stops the run", async () => {
    const clock = fakeClock();
    let calls = 0;
    const client = createPacedClient({ fetchImpl: async () => (calls++, answer(502)), budget: 5, retryServerError: false, ...clock });
    await assert.rejects(client.request("https://example.invalid/", {}), (error) => error instanceof ProbeStop && error.reason === "server_error");
    assert.equal(calls, 1);
});

test("every request sent reaches the ledger with its status and time, a stopping 429 too, and an accepted 401 is an answer", async () => {
    const clock = fakeClock();
    const lines = [];
    const statuses = [200, 401, 401, 429];
    const client = createPacedClient({ fetchImpl: async () => (clock.sleep(40), answer(statuses.shift())), budget: 9, onRequest: (line) => lines.push(line), ...clock });
    const meta = { account: "owner", method: "GET", route: "/workspaces/{workspaceId}/tags", step: "s" };
    await client.request("https://example.invalid/", {}, meta);
    assert.equal((await client.request("https://example.invalid/", {}, { ...meta, accept: [401] })).status, 401);
    await assert.rejects(client.request("https://example.invalid/", {}, meta), (error) => error.reason === "unauthorized");
    await assert.rejects(client.request("https://example.invalid/", {}, meta), (error) => error.reason === "rate_limited");
    assert.deepEqual(
        lines.map(({ n, role, method, pathTemplate, status, step }) => [n, role, method, pathTemplate, status, step]),
        [1, 2, 3, 4].map((n, index) => [n, "owner", "GET", "/workspaces/{workspaceId}/tags", [200, 401, 401, 429][index], "s"]),
    );
    assert.ok(lines.every((line) => typeof line.ms === "number" && /^\d{4}-\d\d-\d\dT/.test(line.at)));
});


test("only the pinned role-test workspace passes, whatever the ACK and the keys say", () => {
    const env = { CLOCKIFY_ROLES_WORKSPACE_ID: ID, CLOCKIFY_ROLE_PROBE_ACK: "1", CLOCKIFY_OWNER_API_KEY: "o" };
    assert.equal(readEnvironment(env, { rolePin: pinOf(ID) }).workspaceId, ID);
    const refused = (error) => error instanceof ProbeStop && error.reason === "not_the_pinned_role_test_workspace";
    for (const other of ["0".repeat(24), "6a0c1a2b3c4d5e6f7a8b9c0d"]) assert.throws(() => readEnvironment({ ...env, CLOCKIFY_ROLES_WORKSPACE_ID: other }, { rolePin: pinOf(ID) }), refused);
    assert.throws(() => readEnvironment(env), refused, "the committed pin is not the fixture id");
    for (const rolePin of [{}, { algorithm: "sha256", workspaceIdSha256: "" }, { algorithm: "md5", workspaceIdSha256: pinOf(ID).workspaceIdSha256 }]) assert.throws(() => readEnvironment(env, { rolePin }), refused);
});

test("a budget, a reserve or an interval that is not a whole number in range stops the client before its first request", async () => {
    let calls = 0;
    const fetchImpl = async () => (calls++, answer(200));
    for (const options of [{ budget: Number("typo") }, { budget: 0 }, { budget: 1.5 }, { budget: 10, reserve: -1 }, { budget: 10, reserve: 10 }, { budget: 10, reserve: Number.NaN }, { budget: 10, minIntervalMs: Number.NaN }, { budget: 10, minIntervalMs: -1 }]) {
        assert.throws(() => createPacedClient({ fetchImpl, ...options }), (error) => error instanceof ProbeStop && error.reason === "invalid_limits", String(Object.entries(options)));
    }
    assert.equal(calls, 0);
});

test("a run record keeps the day of the groups that were not sent again, and a group has one day", () => {
    const row = (id, status) => ({ case: id, method: "GET", route: "/user", role: "owner", profile: "a", plan: "TRIAL", status, code: null });
    const meta = { role: "owner", profile: "a", plan: "TRIAL", workspace: workspaceFingerprint(ID) };
    let matrix = mergeMatrix(null, { ...meta, groups: ["identity", "projects"], rows: [row("user.current", 200)], measuredOn: "2026-12-09" });
    matrix = mergeMatrix(matrix, { ...meta, groups: ["projects", "round_only"], rows: [row("user.current", 403)], measuredOn: "2026-12-10" });
    assert.deepEqual(matrix.runs.map((run) => [run.groups.join(","), run.measuredOn]), [["identity", "2026-12-09"], ["projects,round_only", "2026-12-10"]]);
    matrix = mergeMatrix(matrix, { ...meta, groups: ["identity"], rows: [], measuredOn: "2026-12-10" });
    assert.deepEqual(matrix.runs.map((run) => [run.groups.join(","), run.measuredOn]), [["identity,projects,round_only", "2026-12-10"]]);
});
