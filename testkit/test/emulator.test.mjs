import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { tsImport } from "tsx/esm/api";

import {
    createClockifyEmulator, emulatorEvidence, emulatorSettings, predictClockifyRequest, predictClockifyResponse,
} from "../index.mjs";

const minute = { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:01:00Z", description: "Evidence review" };
const path = (e, resource) => "/workspaces/" + e.workspaceId + resource;
const submit = (e, resource, body, method = "POST") =>
    e.fetch(path(e, resource), { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
const get = (e, resource) => e.fetch(path(e, resource));
const json = async (response, expected) => {
    const result = await response;
    assert.equal(result.status, expected, await result.clone().text());
    return result.json();
};

test("a new task has a zero duration on create and detail, but null in the list", async () => {
    const local = createClockifyEmulator();
    const path = "/projects/" + local.fixtures.projects.public.id + "/tasks";
    const task = await json(submit(local, path, { name: "Planning" }), 201);
    assert.equal(task.duration, "PT0S");
    const listed = await json(get(local, path + "?page-size=50"), 200);
    assert.equal(listed.find(row => row.id === task.id).duration, null);
    const detail = await json(get(local, path + "/" + task.id), 200);
    assert.equal(detail.duration, "PT0S");
});

test("assigned tasks cannot borrow an unassigned request, also not inside a new project", async () => {
    const e = createClockifyEmulator();
    const projectId = e.fixtures.projects.public.id;
    const taskId = e.fixtures.tasks.public.id;
    const tasks = "/projects/" + projectId + "/tasks";
    const task = e.state.tasks.find(row => row.id === taskId);
    const context = { workspaceId: e.workspaceId, role: e.role, userId: e.userId,
        seed: e.state, settings: e.settings, recordedSettings: e.recordedSettings };
    const decision = (url, body, method = "POST") => predictClockifyRequest({ method, path: path(e, url), body }, context);
    const create = { name: "Unassigned" };
    const project = { name: "Project", isPublic: true };
    assert.equal(decision(tasks, create).http, 201);
    assert.equal(decision("/projects", project).http, 201);
    // A task inside a new project is recorded with a name only: probe-project-writes.json row 23.
    const nested = decision("/projects", { ...project, tasks: [create] });
    assert.deepEqual([nested.http, nested.source], [201, "spec/evidence/recordings/probe-project-writes.json#/rows/23"]);
    const assigned = { ...project, tasks: [{ ...create, assigneeIds: [e.userId] }] };
    assert.equal(decision("/projects", assigned).http, null);
    assert.equal((await submit(e, "/projects", assigned)).status, 501);
    const linked = { ...minute, description: "Linked", projectId, taskId };
    assert.equal(decision("/time-entries", linked).http, 201);
    // The answer to an unassigned request proves nothing about an assigned task: each of these cites a row of its own.
    const plain = [decision(tasks, create), decision(tasks + "/" + taskId, create, "PUT"), decision(tasks + "/" + taskId, undefined, "GET"), decision("/time-entries", linked)].map(({ source }) => source);
    const cited = (reply) => { assert.ok(reply.source && !plain.includes(reply.source), JSON.stringify(reply)); return reply.http; };
    for (const assignment of [{ assigneeId: e.userId }, { assigneeIds: [e.userId] }]) {
        const body = { ...create, ...assignment };
        assert.equal(cited(decision(tasks, body)), 201);
        assert.equal(cited(decision(tasks + "/" + task.id, body, "PUT")), 200);
        Object.assign(task, { assigneeIds: [e.userId] });
        assert.equal(cited(decision(tasks + "/" + task.id, create, "PUT")), 200);
        assert.equal(cited(decision(tasks + "/" + task.id, undefined, "GET")), 200);
        assert.equal(cited(decision("/time-entries", linked)), 201);
        Object.assign(task, { assigneeIds: [] });
    }
    // No recording has an entry on a task of a group, or a group ID that is no ID. An unknown group is refused: probe-project-writes.json row 5.
    const counts = () => [e.state.tasks.length, e.state.projects.length, e.state.entries.length], before = counts();
    for (const [userGroupIds, status] of [[["f".repeat(24)], 400], [["group"], 501]]) {
        const body = { ...create, userGroupIds };
        assert.equal(decision(tasks, body).http, status === 400 ? 400 : null);
        assert.equal((await submit(e, tasks, body)).status, status);
        Object.assign(task, { userGroupIds });
        assert.equal(decision("/time-entries", linked).http, null);
        assert.equal((await submit(e, "/time-entries", linked)).status, 501);
        Object.assign(task, { userGroupIds: [] });
    }
    assert.deepEqual(counts(), before);
});

test("evidence counts only SDK observations while retaining the admin exception's HTTP receipt", async () => {
    const { CAPABILITY_ROWS, COMBINED_ROWS } = await tsImport("../../wrapper/internal/capability-data.ts", import.meta.url);
    const count = (rows) => rows.reduce((total, row) => total + row[3].length, 0);
    assert.equal(emulatorEvidence().cases, count(CAPABILITY_ROWS) + count(COMBINED_ROWS));
    const refusal = predictClockifyResponse("users.removeRole", { role: "admin", plan: "TRIAL", tokenType: "apiKey",
        settings: emulatorSettings(), entity: { targetRole: "admin", assignedRole: "WORKSPACE_ADMIN" } });
    assert.equal(refusal.http, 400);
    assert.match(refusal.httpSource, /#rows\/17$/);
});

test("the admission model identifies its registered sources without shipping request bodies", () => {
    const receipt = emulatorEvidence();
    const ledger = JSON.parse(readFileSync(new URL("../../spec/evidence/live-probe-ledger.json", import.meta.url)));
    const byName = new Map(ledger.elevation.runs.map((run) => [run.cassette, run]));
    assert.ok(receipt.cases > 0 && receipt.historicalScenarios > 0);
    for (const { file, sha256 } of receipt.sources) {
        if (!file.endsWith("role-access-matrix.json")) {
            const run = byName.get(file);
            assert.ok(run && !run.feature.includes("validation"));
            assert.doesNotMatch(file, /holdout|reports-measures-subjects-verify/);
            assert.equal(run.sha256, sha256);
        }
        const bytes = readFileSync(new URL("../../" + file, import.meta.url));
        assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
    }
    receipt.sources.length = 0;
    assert.ok(emulatorEvidence().sources.length > 0);
    const context = { role: "member", plan: "TRIAL", tokenType: "apiKey", region: "global",
        historical: { profile: "a", case: "entry.delete_in_approved_week" } };
    const blocked = predictClockifyResponse("timeEntries.delete", context);
    assert.equal(blocked.http, 403);
    assert.equal(blocked.code, 4005);
    assert.match(blocked.source, /role-access-matrix\.json#a\/member\/entry.delete_in_approved_week$/);
    assert.equal(predictClockifyResponse("timeEntries.delete", { ...context, settings: emulatorSettings() }).http, null);
});

test("admission requires the role, settings, target state and operation to agree", () => {
    const input = { method: "DELETE", path: "/workspaces/work/projects/source/tasks/first" };
    const local = { role: "owner", userId: "owner-id", workspaceId: "work", settings: emulatorSettings(), seed: {
        projects: [{ id: "source", archived: false, public: true }],
        tasks: [{ id: "first", projectId: "source", status: "ACTIVE" }],
    } };
    const denied = predictClockifyRequest(input, local);
    assert.equal(denied.action, "tasks.delete");
    assert.equal(denied.http, 400);
    assert.equal(denied.code, 501);
    assert.match(denied.reason, /active task/i);
    assert.equal(predictClockifyRequest(input, { ...local, role: "member" }).http, 403);
    local.seed.tasks[0].status = "DONE";
    assert.equal(predictClockifyRequest(input, local).http, 200);
    for (const changed of [{ seed: {} }, { workspaceId: "elsewhere" }, { role: "missing" }, { settings: {} }]) {
        const result = predictClockifyRequest(input, { ...local, ...changed });
        assert.equal(result.status, "unknown");
        assert.equal(result.http, null);
    }
    local.seed.tasks[0].projectId = "elsewhere";
    assert.equal(predictClockifyRequest(input, local).status, "unknown");
});

test("an incomplete weekly request cannot borrow a full report's permission result", () => {
    const entity = { role: "owner", userId: "actor", workspaceId: "work", settings: emulatorSettings(),
        seed: { projects: [{ id: "public", archived: false, public: true }] } };
    const body = { users: { ids: ["actor"] }, projects: { contains: "CONTAINS", ids: ["public"] },
        amountShown: "HIDE_AMOUNT", weeklyFilter: { group: "USER", subgroup: "TIME" }, dateRangeStart: "2026-12-06T00:00:00Z", dateRangeEnd: "2026-12-06T23:59:59.999Z" };
    const request = { method: "POST", path: "/workspaces/work/reports/weekly", body };
    assert.equal(predictClockifyRequest(request, entity).http, 400);
    body.dateRangeEnd = "2026-12-12T23:59:59.999Z";
    assert.equal(predictClockifyRequest(request, entity).http, 200);
});

test("an audit-log request retains the SDK plan decision without turning a 401 into a permission", () => {
    const context = { role: "owner", plan: "PRO", workspaceId: "work", settings: emulatorSettings(), tokenType: "apiKey" };
    const request = { method: "POST", path: "/workspaces/work/audit-log", body: {} };
    const decision = predictClockifyResponse("auditLogReport.search", context);
    const wire = predictClockifyRequest(request, context);
    assert.equal(wire.http, null);
    assert.equal(wire.code, null);
    assert.notEqual(wire.evidence, "observed");
    assert.equal(wire.status, decision.status);
    assert.equal(wire.requiredPlan, decision.requiredPlan);
    assert.equal(wire.recovery, decision.recovery);
});

test("team manager creation uses the independent UI grant and no refusal creates a record", async () => {
    const replay = { recordedSettings: "0.11" };
    const settings = {
        ...emulatorSettings(replay), onlyAdminsCreateProject: true, onlyAdminsCreateTask: true, onlyAdminsCreateTag: true,
        entityCreationPermissions: {
            whoCanCreateProjectsAndClients: "ADMINS", whoCanCreateTags: "ADMINS", whoCanCreateTasks: "ADMINS",
        },
    };
    const e = createClockifyEmulator({ ...replay, role: "team_manager", settings, scope: { teamManagerCreation: false } });
    const before = structuredClone(e.state.tags);
    assert.equal((await submit(e, "/tags", { name: "QA" })).status, 403);
    assert.deepEqual(e.state.tags, before);
    e.scope.teamManagerCreation = true;
    const tag = await json(submit(e, "/tags", { name: "QA" }), 201);
    assert.equal(tag.name, "QA");
    assert.equal(e.state.tags.length, before.length + 1);
    assert.equal(e.requests[0].kind, "observed");
    assert.notEqual(e.requests[0].source, e.requests[1].source);
});

test("unknown operations, incomplete settings and unmeasured writes never reach a permissive mock", async () => {
    const e = createClockifyEmulator({ settings: {} });
    const initial = structuredClone(e.state);
    for (const response of [
        await submit(e, "/projects", { name: "Example" }),
        await e.fetch("/workspaces/elsewhere/tags", { method: "POST", body: JSON.stringify({ name: "Example" }) }),
        await e.fetch("/workspaces/" + e.workspaceId + "/users", { method: "POST", body: JSON.stringify({ email: "new@example.invalid" }) }),
        await e.fetch("/not-a-route", { headers: { "x-mock-status": "200" } }),
    ]) {
        assert.equal(response.status, 501);
        assert.equal(response.headers.get("X-Clockify-Emulator"), "unknown");
    }
    assert.deepEqual(e.state, initial);
});

test("loopback and injected fetch share the same state and role restrictions", async (t) => {
    const e = createClockifyEmulator({ role: "member" });
    t.after(() => e.close());
    const base = await e.listen();
    const created = await json(fetch(base + path(e, "/tags"), {
        method: "POST", body: JSON.stringify({ name: "Referenced" }),
    }), 201);
    const route = "/tags/" + created.id;
    assert.deepEqual(await json(get(e, route), 200), created);
    const denied = await fetch(base + path(e, route), { method: "DELETE", headers: { "x-mock-status": "204" } });
    assert.equal(denied.status, 403);
    assert.equal((await json(get(e, route), 200)).name, "Referenced");
    assert.deepEqual(e.requests.map((r) => r.status), [201, 200, 403, 200]);
});

test("archive and completion are separate transitions and a task inherits its project’s billable flag", async () => {
    const e = createClockifyEmulator();
    const project = await json(submit(e, "/projects", { isPublic: true, name: "Migration" }), 201);
    assert.equal(project.template, false);
    const projectPath = "/projects/" + project.id;
    const task = await json(submit(e, projectPath + "/tasks", { name: "Audit" }), 201);
    assert.equal(task.billable, true);
    const taskPath = projectPath + "/tasks/" + task.id;
    assert.equal((await submit(e, taskPath, undefined, "DELETE")).status, 400);
    const done = await json(submit(e, taskPath, { name: task.name, status: "DONE" }, "PUT"), 200);
    assert.deepEqual(await json(submit(e, taskPath, undefined, "DELETE"), 200), done);
    assert.equal((await submit(e, projectPath, undefined, "DELETE")).status, 400);
    const archived = await json(submit(e, projectPath, { isPublic: true, name: project.name, archived: true }, "PUT"), 200);
    assert.equal(archived.public, true);
    assert.equal(archived.billable, false);
    assert.deepEqual(await json(submit(e, projectPath, undefined, "DELETE"), 200), archived);
    assert.equal(e.state.projects.some((p) => p.id === project.id), false);
});

test("project visibility follows the recorded request variant and the caller's workspace setting", async () => {
    const sources = emulatorEvidence().sources.filter(({ file }) =>
        /\/capabilities-(?:measure-20261213022107426|sweep-visibility-(?:default|private)-\d+)\.json$/.test(file));
    const actors = new Set();
    for (const { file } of sources) {
        const run = JSON.parse(readFileSync(new URL("../../" + file, import.meta.url)));
        const replay = file.endsWith("capabilities-measure-20261213022107426.json") ? { recordedSettings: "0.11" } : {};
        for (const row of run.rows.filter((r) => r.case === "probe" && r.operationId === "createProject")) {
            const e = createClockifyEmulator({ ...replay, role: row.role, settings: run.settings[row.settings] });
            const response = await submit(e, "/projects", { ...row.request.body, name: "Visibility check" });
            assert.equal(response.status, row.status);
            actors.add(row.role);
            if (response.ok) {
                const record = await response.json();
                assert.equal(record.public, row.response.public);
                assert.equal(record.billable, row.response.billable);
                assert.equal(record.archived, row.response.archived);
                if (row.response.memberships?.length === 1) {
                    assert.deepEqual(record.memberships, [{ userId: e.userId, membershipStatus: "ACTIVE", hourlyRate: null, costRate: null,
                        targetId: record.id, membershipType: "PROJECT" }]);
                }
                assert.equal(e.state.projects.find((p) => p.id === record.id).public, record.public);
            }
        }
    }
    assert.equal(actors.size, 4);
});

test("project totals drop stale cached durations and count local completed entries only", async () => {
    const project = { id: "local", name: "Review", archived: false, public: true, duration: "PT2H" };
    const e = createClockifyEmulator({ seed: { projects: [project] } });
    const path = "/projects/local";
    assert.equal((await json(get(e, path), 200)).duration, "PT0S");
    await json(submit(e, "/time-entries", { ...minute, projectId: project.id }), 201);
    assert.equal((await json(get(e, path), 200)).duration, "PT1M");
    const body = { name: "After review", isPublic: true, archived: false };
    assert.equal((await json(submit(e, path, body, "PUT"), 200)).duration, "PT1M");
    assert.equal(project.duration, "PT2H");
});

test("an owner can create a nonbillable public project and its task inherits that value", async () => {
    const e = createClockifyEmulator();
    const body = { name: "Volunteer", billable: false, isPublic: true };
    const project = await json(submit(e, "/projects", body), 201);
    assert.equal(project.billable, false);
    assert.ok(project.memberships.some((m) => m.userId === e.userId && m.membershipStatus === "ACTIVE"));
    const task = await json(submit(e, "/projects/" + project.id + "/tasks", { name: "Outreach" }), 201);
    assert.equal(task.billable, false);
    const member = createClockifyEmulator({ role: "member" });
    const before = member.state.projects.length;
    assert.equal((await submit(member, "/projects", body)).status, 501);
    assert.equal(member.state.projects.length, before);
});

test("the owner and an admin read running entries with a null end and duration, other roles only their own", async () => {
    const start = "2026-12-16T11:00:00Z";
    for (const role of ["owner", "admin", "team_manager", "project_manager", "member"]) {
        const other = { id: "e0000000000000000000a001", userId: "0000000000000000000000b2", timeInterval: { start, end: null } };
        const seed = { entries: [other] };
        const e = createClockifyEmulator({ role, seed });
        const own = await json(submit(e, "/time-entries", { start, description: "Timer" }), 201);
        for (const id of [own.id, other.id]) {
            const read = get(e, "/time-entries/" + id);
            // entry-rules-2026-12-22.json, update.no-end.read: every role reads its own running entry.
            if (role === "owner" || role === "admin" || id === own.id) {
                // A local write stamps the caller's zone and replies with zoned wall-clock times; the seeded entry has none.
                assert.deepEqual((await json(read, 200)).timeInterval, { start, end: null, duration: null,
                    ...(id === own.id && { timeZone: "UTC", zonedStart: "2026-12-16T11:00:00", zonedEnd: null }) });
            } else assert.equal((await json(read, 501)).code, "emulator_unknown");
        }
    }
});

test("a seeded entry reads back with the recorded duration form", async () => {
    const entries = [
        { id: "e0000000000000000000a002", timeInterval: { start: "2026-12-14T09:00:00Z", end: "2026-12-14T10:30:00Z" } },
        { id: "e0000000000000000000a003", timeInterval: { start: "2026-12-14T11:00:00Z", end: "2026-12-14T11:00:45Z" } },
    ];
    const e = createClockifyEmulator({ seed: { entries } });
    const durations = [];
    for (const { id } of entries) durations.push((await json(get(e, "/time-entries/" + id), 200)).timeInterval.duration);
    assert.deepEqual(durations, ["PT1H30M", "PT45S"]);
    // A seed without the fields every recorded reply carries reads back with Clockify's empty values,
    // so the full-update helper can carry them.
    const read = await json(get(e, "/time-entries/" + entries[0].id), 200);
    assert.deepEqual([read.projectId, read.taskId, read.type, read.customFieldValues], [null, null, "REGULAR", []]);
});

test("an owner's API-key read of a missing or malformed ID answers the measured 400, and a member's entry and project reads answer as recorded", async () => {
    const e = createClockifyEmulator();
    const project = e.fixtures.projects.public.id;
    for (const id of ["64b7f0c0000000000000dead", "not-an-id"]) {
        for (const [path, message] of [["/time-entries/", "Time entry doesn't belong to Workspace"],
            ["/projects/", "Project doesn't belong to Workspace"], ["/clients/", "Client doesn't belong to Workspace"],
            ["/tags/", "Tag doesn't belong to Workspace"], ["/projects/" + project + "/tasks/", "Task doesn't belong to Project"]]) {
            assert.deepEqual(await json(get(e, path + id), 400), { code: 501, message }, path);
        }
    }
    const member = createClockifyEmulator({ role: "member" });
    assert.equal((await json(get(member, "/time-entries/64b7f0c0000000000000dead"), 400)).message, "Time entry doesn't belong to Workspace");
    assert.deepEqual(await json(get(member, "/projects/64b7f0c0000000000000dead"), 403), { code: 501, message: "Access Denied" });
    assert.deepEqual(await json(get(member, "/projects/64b7f0c0000000000000dead/tasks"), 403), { code: 501, message: "Access Denied" });
    // Below administrator the form of the ID decides: rows 35 to 37 and 62 to 64.
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-mixed-entries.json", import.meta.url), "utf8"));
    const malformed = rows.filter(row => row.case.startsWith("no-id."));
    assert.equal(malformed.length, 6);
    for (const { role, request, status, response } of malformed) {
        assert.deepEqual(await json(e.asRole(role).fetch(request.path.replace(/^\/workspaces\/\w+/, "/workspaces/" + e.workspaceId)), status), response, role + request.path);
    }
    // For the task list Clockify changes between this answer and a 404, from one request to the next (live-absent-projects.json rows 6 and 22).
    assert.deepEqual(await json(get(e, "/projects/not-an-id/tasks"), 400), { code: 501, message: "Project doesn't belong to Workspace" });
});

test("an owner's replace update without its needed field answers the measured 400 and changes nothing", async () => {
    const e = createClockifyEmulator();
    const project = e.fixtures.projects.public.id;
    const tag = await json(submit(e, "/tags", { name: "Sprint" }), 201);
    const client = await json(submit(e, "/clients", { name: "Acme" }), 201);
    const task = await json(submit(e, "/projects/" + project + "/tasks", { name: "Plan" }), 201);
    const entry = await json(submit(e, "/time-entries", { ...minute, projectId: project }), 201);
    for (const [route, body, message] of [["/tags/" + tag.id, { archived: true }, "Tag name is required"],
        ["/tags/" + tag.id, { name: "", archived: true }, "Tag name is required"],
        ["/clients/" + client.id, { archived: true }, "Client name is required"],
        ["/projects/" + project + "/tasks/" + task.id, { status: "DONE" }, "Task name is required"]]) {
        assert.deepEqual(await json(submit(e, route, body, "PUT"), 400), { code: 501, message }, route);
    }
    const refused = await json(submit(e, "/time-entries/" + entry.id, { end: minute.end, projectId: project }, "PUT"), 400);
    assert.equal(refused.code, 501);
    assert.match(refused.message, /^You entered invalid value for field : \[start\]/);
    assert.equal((await json(get(e, "/tags/" + tag.id), 200)).archived, false);
    assert.equal((await json(submit(e, "/tags/" + tag.id, { name: "Sprint", archived: true }, "PUT"), 200)).archived, true);
    const member = createClockifyEmulator({ role: "member" });
    // The name comes before the role (directory-tags.json rows update.role-no-name).
    assert.deepEqual(await json(submit(member, "/tags/" + member.fixtures.tag.id, { archived: true }, "PUT"), 400), { code: 501, message: "Tag name is required" });
});

test("an owner's write with an empty body answers the measured refusal, other roles only where measured", async () => {
    const e = createClockifyEmulator();
    for (const [route, method, message] of [["/expenses/categories", "POST", "Category name is required"],
        ["/user-groups", "POST", "User group name is required"],
        ["/approval-requests", "POST", "The periodStart parameter is required."]]) {
        assert.deepEqual(await json(submit(e, route, {}, method), 400), { code: 501, message }, route);
    }
    assert.notEqual((await submit(e, "/user-groups", { name: "Ops" })).status, 400);
    // Every role key's empty group body got the owner's answer (spec/evidence/samples/write-refusals-repeat-people.json).
    const member = createClockifyEmulator({ role: "member" });
    assert.deepEqual(await json(submit(member, "/user-groups", {}), 400), { code: 501, message: "User group name is required" });
});

test("an empty and a blank text get an answer that Clockify gave to the same request", async () => {
    const recorded = file => JSON.parse(readFileSync(new URL(`../../spec/evidence/recordings/${file}.json`, import.meta.url), "utf8")).rows;
    const e = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false }), everybody = { ids: [], contains: "CONTAINS", status: "ALL" };
    const field = { type: "TXT", onlyAdminCanEdit: false, required: false, status: "VISIBLE", entityType: "TIMEENTRY" };
    const holiday = { datePeriod: { startDate: "2027-01-04", endDate: "2027-01-04" }, everyoneIncludingNew: true, occursAnnually: false };
    const policy = { allowHalfDay: false, allowNegativeBalance: true, approve: { requiresApproval: true, specificMembers: false, teamManagers: false, userIds: [] },
        archived: false, everyoneIncludingNew: true, timeUnit: "DAYS", users: everybody, userGroups: everybody };
    const make = async (route, body) => {
        const response = await submit(e, route, body);
        assert.ok(response.ok, route);
        return route + "/" + (await response.json()).id;
    };
    const project = await make("/projects", { name: "zz-project" }), template = await make("/projects", { name: "zz-template" });
    assert.equal((await submit(e, template + "/template", { isTemplate: true }, "PATCH")).status, 200);
    const invoice = { clientId: (await make("/clients", { name: "zz-client" })).split("/").at(-1), number: "zz-1", currency: "USD",
        issuedDate: "2027-01-01T00:00:00Z", dueDate: "2027-01-31T00:00:00Z" };
    const text = { project: "Project name is required", task: "Task name has to be between 1 and 1000 characters long", field: "Name can't be empty",
        holiday: "must not be blank", policy: "Name is required", currency: "Currency is required" };

    const rows = recorded("live-empty-names").filter(({ status }) => status === 400), seen = new Set();
    for (const [name, method, route, body, message, at = "name"] of [
        ["project.create", "POST", "/projects", {}, text.project],
        ["project.update", "PUT", project, {}, text.project],
        ["from-template.create", "POST", "/projects/from-template", { templateProjectId: template.split("/").at(-1) }, text.project],
        ["task.create", "POST", project + "/tasks", {}, text.task],
        ["task.update", "PUT", await make(project + "/tasks", { name: "zz-task" }), {}, text.task],
        ["field.create", "POST", "/custom-fields", field, text.field],
        ["field.update", "PUT", await make("/custom-fields", { ...field, name: "zz-field" }), field, text.field],
        ["holiday.create", "POST", "/holidays", holiday, text.holiday],
        ["holiday.update", "PUT", await make("/holidays", { ...holiday, name: "zz-day" }), holiday, text.holiday],
        ["policy.create", "POST", "/time-off/policies", policy, text.policy],
        ["policy.update", "PUT", await make("/time-off/policies", { ...policy, name: "zz-leave" }), policy, text.policy],
        ["invoice.currency", "POST", "/invoices", invoice, text.currency, "currency"],
    ]) for (const [form, value] of [["empty", ""], ["blank", "  "]]) {
        const label = `${name}.${form}`, answers = rows.filter(row => row.case === label && row.request.body[at] === value).map(({ response }) => response);
        // Clockify can give two texts to the same request, so the twin's answer is one of those that are recorded for it.
        assert.ok(answers.some(answer => answer.code === 501 && answer.message === message), label);
        assert.deepEqual(await json(submit(e, route, { ...body, [at]: value }, method), 400), { code: 501, message }, label);
        seen.add(label);
    }
    assert.deepEqual([...new Set(rows.map(row => row.case))].filter(name => !seen.has(name)), [], "each recorded case is asked");

    const numbers = recorded("input-limits-repeats").filter(row => row.request.body?.number === "").map(({ response }) => response);
    assert.equal(new Set(numbers.map(({ message }) => message)).size, 2);
    const answer = await json(submit(e, "/invoices", { ...invoice, number: "" }), 400);
    assert.ok(numbers.some(({ code, message }) => code === answer.code && message === answer.message));
    // A short text breaks one rule only (input-limits.json row 35).
    assert.deepEqual(await json(submit(e, "/projects", { name: "z" }), 400), { code: 501, message: "Project name has to be between 2 and 250 characters long" });
    // The update of an invoice with such a currency has one answer (live-empty-texts.json rows 205 and 206).
    const existing = await make("/invoices", invoice);
    for (const currency of ["", "  "]) assert.deepEqual(await json(submit(e, existing, { ...invoice, currency }, "PUT"), 400), { code: 501, message: "Currency is required" });
});

test("an owner's write past a measured input limit or with a taken name answers as Clockify did", async () => {
    const e = createClockifyEmulator({ rateLimit: false });
    const project = e.fixtures.projects.public.id;
    const refused = async (route, body, message, method = "POST") =>
        assert.deepEqual(await json(submit(e, route, body, method), 400), { code: 501, message }, route + " " + message);
    await refused("/tags", { name: "x".repeat(101) }, "Tag name cannot be longer than 100.");
    await refused("/tags", { name: "   " }, "Tag name is required");
    await refused("/tags", { name: "a<b>" }, "You entered wrong value. Don't use \"<\" and \">\" characters");
    await refused("/clients", { name: "Acme", note: "n".repeat(3001) }, "Client note cannot be longer than 3000.");
    await refused("/projects", { name: "z" }, "Project name has to be between 2 and 250 characters long");
    await refused("/projects", { name: "Rated", hourlyRate: { amount: -1 } }, "Amount has to be a positive value.");
    await refused("/projects/" + project + "/tasks", { name: "t".repeat(1001) }, "Task name has to be between 1 and 1000 characters long");
    await refused("/time-entries", { ...minute, projectId: project, description: "d".repeat(3001) }, "Description must be less than 3000 characters long");
    await refused("/time-entries", { start: "2026-12-01T10:00:00Z", end: "2026-12-01T09:00:00Z", projectId: project },
        "Start datetime 2026-12-01T10:00:00Z is greater than end datetime 2026-12-01T09:00:00Z.");
    await refused("/time-entries", { start: "2026-10-01T00:00:00Z", end: "2026-11-12T00:00:00Z", projectId: project }, "Time entry cannot have duration more than 999 hours.");
    const dated = await json(submit(e, "/time-entries", { start: "2026-12-01", end: "2026-12-01", projectId: project }), 400);
    assert.match(dated.message, /^You entered invalid value for field : \[start\]/);
    // Names are trimmed and compared case-sensitively against every record of the kind.
    const tag = await json(submit(e, "/tags", { name: "  Sprint  " }), 201);
    await refused("/tags", { name: "Sprint " }, "Tag with name 'Sprint' already exists");
    assert.notEqual((await json(submit(e, "/tags", { name: "SPRINT" }), 201)).id, tag.id);
    await json(submit(e, "/clients", { name: "Acme" }), 201);
    await refused("/clients", { name: "Acme" }, "Client with name 'Acme' already exists");
    await json(submit(e, "/projects/" + project + "/tasks", { name: "Plan" }), 201);
    await refused("/projects/" + project + "/tasks", { name: "Plan" }, "Task with name 'Plan' already exists");
    // A project name is taken per client: under the same client it is refused, naming the client; without one,
    // a name only a client's project holds is free, and a name a client-less project holds is refused.
    const joined = e.state.projects.find(row => row.clientId);
    const owner = e.state.clients.find(row => row.id === joined.clientId);
    await refused("/projects", { name: " " + joined.name + " ", clientId: owner.id }, `${joined.name} project for client ${owner.name} already exists.`);
    await json(submit(e, "/projects", { name: joined.name, isPublic: true }), 201);
    await refused("/projects", { name: joined.name, isPublic: true }, `${joined.name} project for client  already exists.`);
    // Clockify accepted a zero-length entry (PT0S) and one over 24 hours (PT26H), as the recordings show.
    for (const [end, duration] of [["2026-12-02T10:00:00Z", "PT0S"], ["2026-12-03T12:00:00Z", "PT26H"]]) {
        const entry = await json(submit(e, "/time-entries", { start: "2026-12-02T10:00:00Z", end, projectId: project }), 201);
        assert.deepEqual([entry.timeInterval.start, entry.timeInterval.end, entry.timeInterval.duration], ["2026-12-02T10:00:00Z", end, duration]);
        assert.ok(e.state.entries.some(row => row.id === entry.id));
    }
    const member = createClockifyEmulator({ role: "member" });
    // The length comes before the role too (input-limits-member.json).
    assert.equal((await submit(member, "/tags/" + member.fixtures.tag.id, { name: "x".repeat(101) }, "PUT")).status, 400);
});

test("an owner's write that names no record, leaves out the name, reuses a name or deletes an active record answers the measured refusal", async () => {
    const e = createClockifyEmulator({ rateLimit: false });
    const project = e.fixtures.projects.public.id;
    const missing = "64b7f0c0000000000000dead";
    const client = await json(submit(e, "/clients", { name: "Acme" }), 201);
    const archived = await json(submit(e, "/clients", { name: "Old" }), 201);
    await json(submit(e, "/clients/" + archived.id, { name: "Old", archived: true }, "PUT"), 200);
    const tag = await json(submit(e, "/tags", { name: "Sprint" }), 201);
    const shelved = await json(submit(e, "/tags", { name: "Shelved" }), 201);
    await json(submit(e, "/tags/" + shelved.id, { name: "Shelved", archived: true }, "PUT"), 200);
    const task = await json(submit(e, "/projects/" + project + "/tasks", { name: "Plan" }), 201);
    const cases = [
        ["/clients", {}, "POST", "Client name is required"],
        ["/clients", { name: "Acme" }, "POST", "Client with name 'Acme' already exists"],
        ["/clients/" + missing, { name: "x" }, "PUT", "Client doesn't belong to Workspace"],
        ["/clients/" + client.id, undefined, "DELETE", "Cannot delete an active client"],
        ["/tags", { name: "" }, "POST", "Tag name is required"],
        ["/tags", { name: "Sprint" }, "POST", "Tag with name 'Sprint' already exists"],
        ["/tags/not-an-id", undefined, "DELETE", "Tag doesn't belong to Workspace"],
        ["/projects", {}, "POST", "Project name is required"],
        ["/projects", { name: "xx", clientId: missing }, "POST", "Client doesn't belong to Workspace"],
        ["/projects", { name: "xx", clientId: archived.id }, "POST", "You can not create entities for archived client."],
        ["/projects/" + project, { name: "xx", clientId: archived.id }, "PUT", "Can't set archived client."],
        ["/projects/" + missing, undefined, "DELETE", "Project doesn't belong to Workspace"],
        ["/projects/" + project, undefined, "DELETE", "Cannot delete an active project"],
        ["/projects/" + missing + "/tasks", { name: "x" }, "POST", "Project doesn't belong to Workspace"],
        ["/projects/" + project + "/tasks", {}, "POST", "Task name is required"],
        ["/projects/" + project + "/tasks", { name: "Plan" }, "POST", "Task with name 'Plan' already exists"],
        ["/projects/" + project + "/tasks/" + missing, undefined, "DELETE", "Task doesn't belong to Project"],
        ["/time-entries", { ...minute, projectId: missing }, "POST", "Project doesn't belong to Workspace"],
        ["/time-entries", { ...minute, tagIds: [missing] }, "POST", "Tag doesn't belong to Workspace"],
        ["/time-entries", { ...minute, tagIds: [shelved.id] }, "POST", "You can not create entities for archived tag"],
    ];
    for (const [route, body, method, message] of cases) {
        const response = method === "DELETE" ? e.fetch(path(e, route), { method }) : submit(e, route, body, method);
        assert.deepEqual(await json(response, 400), { code: 501, message }, method + " " + route);
    }
    assert.equal((await e.fetch(path(e, "/projects/" + project + "/tasks/" + missing), { method: "PUT",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "x" }) })).status, 404);
    assert.equal((await json(get(e, "/tags/" + tag.id), 200)).name, "Sprint");
    assert.equal((await json(get(e, "/projects/" + project + "/tasks/" + task.id), 200)).name, "Plan");
    assert.equal((await e.fetch(path(e, "/tags/" + tag.id), { method: "DELETE" })).status, 200);
    // An admin got the owner's answers; every role got the name and entry-reference checks before its role refusal.
    const admin = createClockifyEmulator({ role: "admin", rateLimit: false });
    const held = await json(submit(admin, "/clients", { name: "Acme" }), 201);
    assert.deepEqual(await json(admin.fetch(path(admin, "/clients/" + held.id), { method: "DELETE" }), 400),
        { code: 501, message: "Cannot delete an active client" });
    for (const role of ["team_manager", "project_manager", "member"]) {
        const local = createClockifyEmulator({ role, rateLimit: false });
        for (const [route, message] of [["/clients", "Client name is required"], ["/tags", "Tag name is required"],
            ["/projects", "Project name is required"]]) {
            assert.deepEqual(await json(submit(local, route, {}), 400), { code: 501, message }, role + " " + route);
        }
        assert.deepEqual(await json(submit(local, "/time-entries", { ...minute, tagIds: [missing] }), 400),
            { code: 501, message: "Tag doesn't belong to Workspace" }, role);
    }
});

test("an approved entry is readable, and an update is refused, whether it changes something or not", async () => {
    for (const role of ["owner", "team_manager", "project_manager", "member"]) {
        const e = createClockifyEmulator({ role, scenarios: ["approved"] });
        const route = "/time-entries/" + e.fixtures.entries.other.id;
        const original = await json(get(e, route), 200);
        assert.notEqual(original.userId, e.userId);
        const { description, billable, projectId, taskId, tagIds, type, timeInterval: { start, end } } = original;
        const same = { description, billable, projectId, taskId, tagIds, type, start, end };
        const refusal = await json(submit(e, route, same, "PUT"), 403);
        assert.equal(refusal.code, role === "owner" ? 4005 : 501);
        // A role below administrator writes no entry of another user, whatever it changes. The owner's refused update changed the description (role-access-matrix.json row 163).
        const changed = await json(submit(e, route, { ...same, description: "Different" }, "PUT"), 403);
        assert.equal(changed.code, role === "owner" ? 4005 : 501);
        assert.deepEqual(await json(get(e, route), 200), original);
    }
});

test("each required control blocks an omitted field without storing an entry", async () => {
    for (const role of ["owner", "team_manager", "project_manager", "member"]) {
        for (const key of ["forceDescription", "forceTags", "forceProjects", "forceTasks"]) {
            const settings = { ...emulatorSettings(), [key]: true };
            if (key === "forceTasks") settings.forceProjects = true;
            const e = createClockifyEmulator({ role, settings });
            const entry = { ...minute };
            if (key === "forceDescription") delete entry.description;
            if (key === "forceTasks") entry.projectId = e.fixtures.projects.public.id;
            const before = e.state.entries.length;
            const error = await json(submit(e, "/time-entries", entry), 400);
            assert.equal(error.code, 501);
            assert.equal(e.state.entries.length, before);
            if (key === "forceDescription") entry.description = "Now complete";
            if (key === "forceTags") entry.tagIds = [e.fixtures.tag.id];
            if (key === "forceProjects") entry.projectId = e.fixtures.projects.public.id;
            if (key === "forceTasks") entry.taskId = e.fixtures.tasks.public.id;
            const created = await json(submit(e, "/time-entries", entry), 201);
            assert.equal(created.timeInterval.duration, "PT1M");
            assert.equal(e.state.entries.length, before + 1);
        }
    }
});

test("an impossible date leaves the entries as they are, and a stop drops the parts of a second", async () => {
    const e = createClockifyEmulator();
    const original = structuredClone(e.state.entries);
    for (const body of [
        { ...minute, start: "2026-02-30T09:00:00Z", end: "2026-02-30T09:01:00Z" },
        { ...minute, start: "2026-11-30T24:00:00Z" },
    ]) {
        assert.equal((await submit(e, "/time-entries", body)).status, 501);
        assert.deepEqual(e.state.entries, original);
    }
    const timer = await json(submit(e, "/time-entries", { start: minute.start, description: minute.description }), 201);
    const user = "/user/" + e.userId + "/time-entries";
    assert.equal(e.state.entries.find(row => row.id === timer.id).timeInterval.end, null);
    const stopped = await json(submit(e, user, { end: "2026-12-01T10:01:00.665Z" }, "PATCH"), 200);
    assert.equal(stopped.timeInterval.end, minute.end);
    assert.equal(stopped.timeInterval.duration, "PT1M");
});

test("a timer can stop in the second of its start, and without model decisions too the entry can then be read, changed and deleted", async () => {
    const at = part => "2026-12-01T10:00:00" + part + "Z", interval = ({ timeInterval: { start, end, duration } }) => [start, end, duration];
    for (const decisions of ["recorded", "model"]) for (const role of ["owner", "member"]) {
        const e = createClockifyEmulator({ role, decisions }), own = "/user/" + e.userId + "/time-entries";
        // live-same-second.json rows 11 to 30 and 38 to 57.
        for (const [start, end] of [[".200", ".900"], [".900", ".200"], ["", ""]]) {
            const { id } = await json(submit(e, "/time-entries", { start: at(start), description: "Short" }), 201);
            assert.deepEqual(interval(await json(submit(e, own, { end: at(end) }, "PATCH"), 200)), [at(""), at(""), "PT0S"]);
            assert.deepEqual(interval(await json(get(e, "/time-entries/" + id), 200)), [at(""), at(""), "PT0S"]);
            assert.deepEqual(interval(await json(submit(e, "/time-entries/" + id, { ...minute, billable: false }, "PUT"), 200)), [minute.start, minute.end, "PT1M"]);
            assert.equal((await submit(e, "/time-entries/" + id, undefined, "DELETE")).status, 204);
        }
        // Rows 34, 61, 74 and 78: a start later than its end by a part of a second is refused, and the refusal names both as they were sent.
        const { id } = await json(submit(e, "/time-entries", minute), 201), late = { ...minute, billable: false, start: at(".900"), end: at(".200") };
        for (const [path, body, method] of [["/time-entries", late], ["/time-entries/" + id, late, "PUT"], [own, [{ ...late, id }], "PUT"]]) {
            assert.equal((await json(submit(e, path, body, method), 400)).message, `Start datetime ${at(".900")} is greater than end datetime ${at(".200")}.`);
        }
    }
});

test("a stop drops the parts of a second that an update gave the start of its timer, and in the second of that start it is unknown", async () => {
    const e = createClockifyEmulator({ decisions: "model" }), own = "/user/" + e.userId + "/time-entries";
    const { id } = await json(submit(e, "/time-entries", { start: minute.start, description: "Open" }), 201), start = "2026-12-01T10:00:00.750Z";
    assert.equal((await json(submit(e, "/time-entries/" + id, { start, description: "Open" }, "PUT"), 200)).timeInterval.start, start);
    assert.match((await json(submit(e, own, { end: "2026-12-01T10:00:00.900Z" }, "PATCH"), 501)).message, /in the same second/);
    assert.equal((await json(submit(e, own, { end: "2026-12-01T10:00:00.200Z" }, "PATCH"), 400)).message,
        `Start datetime ${start} is greater than end datetime 2026-12-01T10:00:00.200Z.`);
    // live-update-part-of-a-second.json row 27.
    const { timeInterval } = await json(submit(e, own, { end: "2026-12-01T10:00:02.200Z" }, "PATCH"), 200);
    assert.deepEqual([timeInterval.start, timeInterval.end, timeInterval.duration], [minute.start, "2026-12-01T10:00:02Z", "PT2S"]);
});

test("a required custom value blocks completion, leaves the running entry intact and accepts explicit false", async () => {
    const e = createClockifyEmulator({ role: "member", scenarios: ["required-custom-fields"], customFieldType: "CHECKBOX" });
    const user = "/user/" + e.userId + "/time-entries";
    const input = { ...minute, customFields: [
        { sourceType: "WORKSPACE", customFieldId: e.state.customFields[0].id, value: false },
    ] };
    assert.equal((await submit(e, user, minute)).status, 400);
    const saved = await json(submit(e, user, input), 201);
    assert.equal(saved.customFieldValues[0].value, false);
    const timer = await json(submit(e, "/time-entries", { start: minute.start, description: "Still open" }), 201);
    assert.equal(timer.timeInterval.end, null);
    const [{ id: customFieldId, name, type }] = e.state.customFields;
    assert.deepEqual(timer.customFieldValues, [{ customFieldId, timeEntryId: timer.id, value: null, name, type }]);
    assert.equal((await submit(e, user, { end: minute.end }, "PATCH")).status, 400);
    assert.equal(e.state.entries.find((row) => row.id === timer.id).timeInterval.end, null);
});

test("an active task alone cannot satisfy the paired project and task requirements", async () => {
    const settings = { ...emulatorSettings(), forceProjects: true, forceTasks: true };
    const e = createClockifyEmulator({ role: "member", settings });
    const before = e.state.entries.length;
    const input = { ...minute, taskId: e.fixtures.tasks.public.id };
    assert.equal((await json(submit(e, "/time-entries", input), 400)).code, 501);
    assert.equal((await submit(e, "/time-entries", { ...input, taskId: "unknown" })).status, 400);
    assert.equal(e.state.entries.length, before);
    const linked = await json(submit(e, "/time-entries", { ...input, projectId: e.fixtures.projects.public.id }), 201);
    assert.equal(linked.taskId, input.taskId);
    assert.equal(e.state.entries.length, before + 1);
});

test("automatic locking checks the captured cutoff, even after advancing the local clock", async () => {
    const now = "2026-12-16T00:00:00Z";
    for (const role of ["owner", "team_manager", "project_manager", "member"]) {
        const e = createClockifyEmulator({ role, now, scenarios: ["locked"], lockSchedule: "weekly" });
        const before = { ...minute, start: "2026-12-07T07:58:00Z", end: "2026-12-07T07:59:00Z",
            projectId: e.fixtures.projects.public.id };
        const response = await json(submit(e, "/time-entries", before), role === "owner" ? 201 : 403);
        if (role === "owner") assert.equal(response.isLocked, true);
        else assert.equal(response.code, 1003);
        await e.advance(86400000);
        const at = { ...before, start: "2026-12-07T08:00:00Z", end: "2026-12-07T08:01:00Z" };
        assert.equal((await json(submit(e, "/time-entries", at), 201)).isLocked, false);
    }
});

test("an explicit billable change and a description edit exercise different permission controls", async () => {
    const settings = { ...emulatorSettings(), onlyAdminsCanChangeBillableStatus: true };
    const e = createClockifyEmulator({ role: "member", settings });
    const id = e.fixtures.entries.own.id;
    const original = e.state.entries.find((row) => row.id === id);
    const input = { description: "Updated", start: original.timeInterval.start, end: original.timeInterval.end, billable: false };
    const path = "/time-entries/" + id;
    const saved = await json(submit(e, path, input, "PUT"), 200);
    assert.equal(saved.description, "Updated");
    assert.equal((await submit(e, path, { ...input, billable: true }, "PUT")).status, 400);
    assert.equal(e.state.entries.find((row) => row.id === id).billable, false);
});

test("a single completed bulk edit replaces the original without starting a timer", async () => {
    const e = createClockifyEmulator({ role: "member" });
    const original = await json(submit(e, "/time-entries", minute), 201);
    const input = { id: original.id, ...minute, description: "Finished", billable: false };
    const own = "/user/" + e.userId + "/time-entries";
    const before = structuredClone(e.state.entries);
    for (const unmeasured of [[null], [input, input], [{ ...input, end: "2027-02-30T10:00:00Z" }]]) {
        assert.equal((await submit(e, own, unmeasured, "PUT")).status, 501);
        assert.deepEqual(e.state.entries, before);
    }
    const [updated] = await json(submit(e, own, [input], "PUT"), 200);
    assert.equal(updated.id, original.id);
    assert.equal(updated.description, "Finished");
    assert.deepEqual(updated.tagIds, []);
    assert.equal(updated.timeInterval.duration, "PT1M");
    assert.equal(e.state.entries.length, before.length);
    assert.deepEqual(await json(get(e, "/time-entries/" + original.id), 200), { ...updated, hourlyRate: null, costRate: null });
});

test("paired invoice and delete operations verify both IDs and preserve the entries on refusal", async () => {
    for (const role of ["owner", "member"]) {
        const e = createClockifyEmulator({ role });
        const entries = await Promise.all(["First", "Second"].map((description) =>
            json(submit(e, "/time-entries", { ...minute, description }), 201)));
        const ids = entries.map((entry) => entry.id);
        const before = structuredClone(e.state.entries);
        const own = "/user/" + e.userId + "/time-entries?time-entry-ids=";
        const remove = (pair) => submit(e, own + pair.join("&time-entry-ids="), undefined, "DELETE");
        for (const [invalid, status] of [[[ids[0], ids[0]], 501], [[ids[0], "other"], 400]]) {
            assert.equal((await remove(invalid)).status, status);
        }
        const mark = await submit(e, "/time-entries/invoiced", { invoiced: false, timeEntryIds: ids }, "PATCH");
        assert.equal(mark.status, role === "owner" ? 200 : 403);
        assert.deepEqual(e.state.entries, before);
        const removed = await json(remove(ids), 200);
        assert.deepEqual(removed.map((entry) => entry.id).sort(), ids.sort());
        assert.deepEqual(e.state.entries, before.filter((item) => !ids.includes(item.id)));
    }
});

test("a local caller can identify itself on either transport without a permission prediction", async (t) => {
    const e = createClockifyEmulator({ seed: { users: [{ id: "editor", name: "Editor", status: "ACTIVE", roles: [] }] },
        rateLimit: { limit: 1, windowMs: 1000 } });
    t.after(() => e.close());
    const base = await e.listen();
    const member = e.asUser("editor", { settings: e.settings });
    assert.equal((await member.fetch("/user?include-accounts=true")).status, 501);
    const current = await member.fetch("/user");
    assert.equal(current.headers.get("X-Clockify-Emulator"), "observed");
    const { id, name } = await json(current, 200);
    assert.deepEqual({ id, name }, { id: member.userId, name: "Editor" });
    assert.equal((await member.fetch("/user")).status, 429);
    const primary = await json(fetch(base + "/user"), 200);
    assert.equal(primary.id, e.userId);
    assert.ok(primary.email);
    assert.equal(primary.roles, undefined);
    assert.equal(e.requests.at(-1).source, "spec/evidence/recordings/live-roles.json#/rows/0");
    assert.equal(predictClockifyRequest({ method: "GET", path: "/user" },
        { userId: e.userId, workspaceId: e.workspaceId, settings: e.settings, role: e.role, plan: "TRIAL" }).http, null);
    await e.advance(1000);
    e.state.users.find(row => row.id === member.userId).status = "INACTIVE";
    assert.equal((await member.fetch("/user")).status, 501);
});

test("the saved minutes of a deleted task or project stay and lose their link", async () => {
    // probe-project-writes.json rows 28 to 36.
    const e = createClockifyEmulator({ rateLimit: false });
    const project = await json(submit(e, "/projects", { name: "Scope", isPublic: true }), 201);
    const path = "/projects/" + project.id;
    const task = await json(submit(e, path + "/tasks", { name: "Write" }), 201);
    const target = path + "/tasks/" + task.id;
    const entry = await json(submit(e, "/time-entries", { ...minute, projectId: project.id, taskId: task.id }), 201);
    await json(submit(e, target, { name: task.name, status: "DONE" }, "PUT"), 200);
    await json(submit(e, target, undefined, "DELETE"), 200);
    const link = async () => { const { projectId, taskId } = await json(get(e, "/time-entries/" + entry.id), 200); return { projectId, taskId }; };
    assert.deepEqual(await link(), { projectId: project.id, taskId: null });
    await json(submit(e, path, { name: project.name, isPublic: true, archived: true }, "PUT"), 200);
    await json(submit(e, path, undefined, "DELETE"), 200);
    assert.deepEqual(await link(), { projectId: null, taskId: null });
});

test("unmodeled detail options never consume the caller's allowance for plain reads", async () => {
    const e = createClockifyEmulator({ rateLimit: { limit: 2, windowMs: 1000 } });
    const entry = "/time-entries/" + e.fixtures.entries.own.id;
    const project = "/projects/" + e.fixtures.projects.public.id;
    for (const query of [entry + "?hydrated=yes", entry + "?consider-duration-format=true",
        project + "?expense-limit=many"]) assert.equal((await get(e, query)).status, 501);
    assert.equal((await get(e, entry)).status, 200);
    assert.equal((await get(e, project)).status, 200);
    assert.equal((await get(e, entry)).status, 429);
});
