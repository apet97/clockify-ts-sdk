import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { validateElevationCassette } from "./elevation-evidence.mjs";
import { elevationRoute, projectEvidence } from "./elevation.mjs";
import { visibilityExperiment } from "./elevation-visibility.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const control = new URL("../../spec/evidence/cassettes/elevation/capabilities-sweep-reference-start-20261214001644316.json", import.meta.url);
const reference = JSON.parse(readFileSync(control));
const workspaceSettings = reference.rows[0].response.workspaceSettings;

function fixture(mode) {
    const workspaceId = "a".repeat(24), userId = "b".repeat(24);
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings };
    const totals = mode.startsWith("totals");
    const control = mode.startsWith("task-");
    if (control) workspace.workspaceSettings = { ...workspaceSettings, taskBillableEnabled: mode === "task-on" };
    const option = ["task-on", "task-drift"].includes(mode) ? "--task-billable-on" : "--task-billable-off";
    const experiment = visibilityExperiment(async () => {}, control ? [option] : totals ? ["--task-totals"] : []);
    let lag = mode === "totals-lag";
    const projection = projectEvidence(workspaceId);
    const rows = [], records = new Map();
    let first = true;
    const transport = (role, index) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url } = elevationRoute(request, projection.path);
        const dataSent = await scopedRequestBody(request, workspaceId);
        const [resource, method] = op.name.split(".");
        if (mode === "foreign" && method === "delete") url.pathname += "/unexpected";
        experiment.beforeRequest({ role, op, url, dataSent });
        const reply = (payload, status = 200) => {
            rows.push({ role, status, action: op.name, code: payload?.code });
            return status === 204 ? new Response(null, { status }) : Response.json(payload, { status });
        };
        if (resource === "webhooks") return reply({ workspaceWebhookCount: 0, webhooks: [] });
        if (resource === "workspaces") return reply(workspace);
        if ((totals || control) && resource === "users") {
            return reply(["WORKSPACE_OWN", "TEAM_MANAGER", "PROJECT_MANAGER", null].map((role, index) =>
                ({ id: "bcde"[index].repeat(24), status: "ACTIVE", roles: role ? [{ role }] : [] })));
        }
        if (totals && method === "listForUser") {
            assert.equal(url.searchParams.get("project"), [...records.values()].find(x => x.resource === "projects").id);
            assert.ok(url.pathname.includes("/user/" + userId + "/"));
            return reply([...records.values()].filter(item => item.resource === "timeEntries"));
        }
        if (mode === "task-foreign" && resource === "tasks" && method === "list") return reply([]);
        if (control && resource === "tasks" && method === "list") {
            return reply([...records.values()].filter(record => record.resource === resource)
                .map(record => ({ ...record, duration: mode === "task-timed" ? "PT1M" : null })));
        }
        if (totals && resource === "tasks" && method === "list") {
            const [entry] = [...records.values()].filter(item => item.resource === "tasks");
            assert.ok(url.pathname.endsWith("/" + entry.projectId + "/tasks"));
            assert.equal(url.searchParams.get("page-size"), "10");
            const minutes = [...records.values()].filter(item => item.resource === "timeEntries" && item.taskId === entry.id).length;
            return reply([{ ...entry, id: mode === "totals-foreign-list" ? "b".repeat(24) : entry.id,
                duration: minutes ? "PT" + minutes + "M" : null }]);
        }
        if (method === "list") return reply([...records.values()].filter(record => record.resource === resource));
        if (method === "create") {
            const id = String(rows.length).padStart(24, "0");
            const item = { ...dataSent, resource, workspaceId, userId, id, archived: false, status: "ACTIVE",
                public: dataSent.isPublic, projectId: url.pathname.split("/")[6],
                timeInterval: { start: dataSent.start, end: dataSent.end } };
            if (control) {
                item.duration = "PT0S";
                if (resource === "timeEntries") Object.assign(item, {
                    userId: "bcde"[index].repeat(24), projectId: null, taskId: null, tagIds: null, isLocked: false, type: "REGULAR",
                });
                if (resource === "tasks") {
                    item.status = dataSent.status;
                    item.billable = records.get(item.projectId).billable;
                }
            }
            if (totals && resource === "timeEntries") {
                item.projectId = dataSent.projectId;
                item.taskId = dataSent.taskId ?? null;
                item.isLocked = false;
                item.type = "REGULAR";
                item.timeInterval.duration = "PT1M";
            }
            records.set(id, item);
            return reply(item, 201);
        }
        const id = url.pathname.split("/").at(-1);
        const item = records.get(id);
        assert.equal(item.resource, resource);
        if (method === "get") {
            if (first) {
                first = false;
                if (mode === "lag") return reply({ code: 501 }, 400);
                if (mode === "denied") return reply({ code: 501 }, 403);
            }
            if (mode === "task-stale" && resource === "tasks" && item.name.endsWith("-renamed")) {
                return reply({ ...item, billable: !item.billable });
            }
            if (totals && resource === "timeEntries" && mode === "totals-change") {
                return reply({ ...item, taskId: "d".repeat(24) });
            }
            if (totals && ["tasks", "projects"].includes(resource)) {
                const minutes = [...records.values()].filter(record => record.resource === "timeEntries" &&
                    record[resource === "tasks" ? "taskId" : "projectId"] === id).length;
                let duration = minutes ? "PT" + minutes + "M" : "PT0S";
                if (minutes && mode === "totals-unseen" && resource === "projects") duration = "PT0S";
                if (minutes && mode === "totals-negative") duration = "PT-1M";
                if (minutes && resource === "tasks" && lag) {
                    duration = "PT0S";
                    lag = false;
                }
                if (mode === "totals-stuck" && !minutes && rows.some(r => r.action === "timeEntries.delete")) {
                    duration = "PT1M";
                }
                return reply({ ...item, duration });
            }
            return reply(item);
        }
        if (method === "update") return reply(Object.assign(item, dataSent));
        assert.equal(method, "delete");
        if (["projects", "clients"].includes(resource)) assert.ok(item.archived);
        records.delete(id);
        if (resource === "projects") {
            for (const task of records.values()) if (task.projectId === id) records.delete(task.id);
        }
        return reply(item, resource === "timeEntries" ? 204 : 200);
    });
    const clients = Object.fromEntries(["owner", "team_manager", "project_manager", "member"].map((role, index) => [
        role, createClockifyClient({ apiKey: "synthetic", fetch: transport(role, index), maxRetries: 0, retryPolicy: false }),
    ]));
    const execute = () => experiment.execute({ workspaceId, workspace, clients, project: value => value,
        prefix: "zz-sdk-test-20261201001000123-", mark() {}, last: () => rows.at(-1) });
    return { rows, records, execute, feature: experiment.feature };
}

test("verify task PUT defaults on both projects, at both statuses and both settings", async () => {
    for (const option of ["on", "off"]) {
        const run = fixture("task-" + option);
        assert.equal(run.feature, "testkit-task-defaults");
        await run.execute();
        for (const role of ["owner", "team_manager", "project_manager", "member"]) {
            assert.equal(run.rows.filter(row => row.action === "tasks.update" && row.role === role).length, 4);
        }
        assert.equal(run.rows.filter(row => row.action === "tasks.get").length, 32);
        assert.equal(run.records.size, 0);
    }
    const wrong = fixture("task-drift");
    await assert.rejects(wrong.execute(), /unexpected_visibility_profile/);
    assert.equal(wrong.rows.length, 0);
    const stale = fixture("task-stale");
    await assert.rejects(stale.execute(), /changed_visibility_fixture/);
    assert.ok(!stale.rows.some(row => row.action === "projects.delete"));
    assert.equal(stale.rows.filter(row => row.action === "tasks.update").length, 1);
    const foreign = fixture("task-foreign");
    await assert.rejects(foreign.execute(), /unexpected_task_omission_inventory/);
    assert.ok(!foreign.rows.some(row => row.action === "projects.update"));
});

test("measure both totals on create and delete and repeat only the stale read", async () => {
    const normal = fixture("totals"), lagging = fixture("totals-lag");
    for (const run of [normal, lagging]) {
        assert.equal(run.feature, "testkit-totals");
        await run.execute();
        const actions = run.rows.map(row => row.action);
        for (const method of ["create", "get", "delete"]) {
            assert.equal(actions.filter(name => name === "timeEntries." + method).length, 6);
        }
        assert.equal(actions.filter(name => name === "tasks.list").length, 15);
        const first = actions.indexOf("timeEntries.create");
        assert.deepEqual(actions.slice(first + 1, first + 3), ["tasks.get", "projects.get"]);
        assert.equal(run.records.size, 0);
    }
    const tasks = run => run.rows.filter(row => row.action === "tasks.get").length;
    assert.equal(tasks(lagging), tasks(normal) + 1);
    assert.equal(lagging.rows.length, normal.rows.length + 1);
});

test("a different task in the source list stops the experiment before creating entries", async () => {
    const other = fixture("totals-foreign-list");
    await assert.rejects(other.execute(), /changed_visibility_fixture/);
    assert.ok(other.rows.every(row => !["timeEntries.create", "projects.delete"].includes(row.action)));
});

test("a changed entry or unsettled total blocks removal of its project", async () => {
    const changed = fixture("totals-change");
    await assert.rejects(changed.execute(), /changed_visibility_fixture/);
    assert.ok(changed.rows.every(row => !row.action.endsWith(".delete")));
    const stuck = fixture("totals-stuck");
    await assert.rejects(stuck.execute(), /totals_not_settled/);
    assert.equal(stuck.rows.filter(row => row.action === "timeEntries.delete").length, 3);
    assert.ok(stuck.rows.every(row => !["projects.delete", "projects.update"].includes(row.action)));
});

test("an invisible first read retries only the GET and leaves no fixtures", async () => {
    const { rows, records, execute } = fixture("lag");
    await execute();
    assert.equal(records.size, 0);
    const count = action => rows.filter(r => r.action === action).length;
    for (const resource of ["projects", "tasks", "clients", "tags", "timeEntries"]) {
        assert.equal(count(resource + ".create"), 12);
    }
    assert.equal(count("users.list"), 0);
    assert.equal(count("clients.get"), count("clients.create") + 1);
    assert.equal(count("clients.create"), count("clients.delete"));
    assert.ok(count("tasks.get") > 0 && count("timeEntries.get") > 0 && count("tags.get") > 0);
});

test("an access refusal stops the experiment after cleanup and a foreign delete never leaves the client", async () => {
    const denied = fixture("denied");
    await assert.rejects(denied.execute(), { statusCode: 403 });
    assert.equal(denied.records.size, 0);
    assert.equal(denied.rows.filter(r => r.action === "clients.get").length, 1);
    const foreign = fixture("foreign");
    await assert.rejects(foreign.execute(), /unexpected_visibility_request/);
    assert.ok(!foreign.rows.some(r => r.action.endsWith(".delete")));
});

const roles = ["owner", "team_manager", "project_manager", "member"];
const prefix = "zz-sdk-test-20261201001000123-";

function actorFixture(mode) {
    const workspaceId = "a".repeat(24);
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings };
    if (mode === "settings") workspace.workspaceSettings = { ...workspaceSettings, forceDescription: true };
    if (mode === "plan") workspace.featureSubscriptionType = "FREE";
    const users = ["b", "c", "d", "e", "f"].map((letter, index) => ({
        id: letter.repeat(24), name: "Unused roster name", status: "ACTIVE",
        roles: [["WORKSPACE_OWN", "WORKSPACE_ADMIN"], ["TEAM_MANAGER"], ["PROJECT_MANAGER"], [], ["TEAM_MANAGER"]][index]
            .map(role => ({ role })),
    }));
    if (mode === "inactive") users[1].status = "INACTIVE";
    if (mode === "ambiguous") users[2].roles.push({ role: "WORKSPACE_ADMIN" });
    if (mode === "duplicate") users.push(users[0]);
    const entries = new Map(), rows = [], delays = [];
    const projection = projectEvidence(workspaceId);
    const experiment = visibilityExperiment(async ms => { delays.push(ms); }, ["--actor-entries"]);
    let label = "workspace", writes = 0, reads = 0, hooks = 0;
    const clients = Object.fromEntries(roles.map((role, index) => {
        const fetch = workspaceOnlyFetch(workspaceId, async request => {
            const { op, url, path } = elevationRoute(request, projection.path);
            const dataSent = await scopedRequestBody(request, workspaceId);
            if (mode === "body" && dataSent) dataSent.description = "unexpected";
            const writer = mode === "wrong-client" && role === "team_manager" ? "member" : role;
            const reader = mode === "wrong-reader" && op.name === "timeEntries.get" ? "member" : writer;
            experiment.beforeRequest({ role: reader, op, url, dataSent });
            const reply = (response, status = 200) => {
                const sentMs = 200 * rows.length;
                rows.push({ operationId: op.operationId, method: op.method, path: op.path, role, status,
                    region: "global", tokenType: "apiKey", plan: "TRIAL", settings: reference.rows[0].settings,
                    case: label, request: { path, query: projection.query(url.searchParams),
                        ...(dataSent && { body: projection.clean(dataSent) }) },
                    response: projection.clean(response), observed: { sentMs, receivedMs: sentMs + 85 },
                    ...(response?.code && { code: response.code }),
                    ...(op.name === "users.list" && { lastPage: mode !== "partial" }) });
                return status === 204 ? new Response(null, { status }) : Response.json(response, { status });
            };
            if (op.name === "workspaces.get") {
                if (mode === "drift" && writes) return reply({ ...workspace,
                    workspaceSettings: { ...workspaceSettings, forceDescription: true } });
                return reply(workspace);
            }
            if (op.name === "webhooks.list") {
                hooks++;
                if (mode === "listener" || (mode === "late-listener" && hooks > 1)) {
                    return reply({ workspaceWebhookCount: 1,
                        webhooks: [{ id: "1".repeat(24), workspaceId, webhookEvent: "NEW_TIME_ENTRY" }] });
                }
                return reply({ workspaceWebhookCount: 0, webhooks: [] });
            }
            if (op.name === "users.list") return reply(users);
            if (op.name === "timeEntries.create") {
                assert.equal(entries.size, 0, "the previous entry must be removed before another POST");
                const id = (mode === "reused" ? 1 : writes + 1).toString(16).padStart(24, "0");
                const actor = mode === "swapped" && index === 1 ? users[0] :
                    mode === "changed" && index === 1 && writes > 4 ? users[4] : users[index];
                const item = { id, workspaceId, userId: actor.id, type: "REGULAR", isLocked: false,
                    description: dataSent.description, billable: dataSent.billable, tagIds: null,
                    taskId: null, projectId: null, customFieldValues: [],
                    timeInterval: { start: dataSent.start, end: dataSent.end, duration: "PT30S" } };
                entries.set(id, item);
                writes++;
                reads = 0;
                return reply(item, 201);
            }
            const key = url.pathname.split("/").at(-1);
            const item = entries.get(key);
            assert.ok(item);
            if (op.name === "timeEntries.get") {
                reads++;
                if (mode === "lag" && writes === 2 && reads <= 2) {
                    return reads === 1 ? reply({ code: 501 }, 400) : reply({}, 404);
                }
                if (mode === "missing") return reply({}, 404);
                if (mode === "different-code") return reply({ code: 502 }, 400);
                if (mode === "wrong-user") return reply({ ...item, userId: users[3].id });
                if (mode === "wrong-description") return reply({ ...item, description: "Another entry" });
                return reply(item);
            }
            assert.equal(op.name, "timeEntries.delete");
            assert.equal(role, "owner");
            if (mode === "cleanup-error") return reply({ code: 501 }, 400);
            entries.delete(key);
            return reply(null, 204);
        });
        return [role, createClockifyClient({ apiKey: "synthetic-" + role, fetch, maxRetries: 0, retryPolicy: false })];
    }));
    const execute = async () => experiment.execute({ workspaceId, clients, workspace: await clients.owner.workspaces.get({ workspaceId }),
        prefix: mode === "prefix" ? "not-a-fixture" : prefix, mark(name) { label = name; },
        project: value => value, last: () => rows.at(-1) });
    return { execute, entries, rows, delays };
}

test("actor timing preserves every owner read and measures all four writers in order", async () => {
    const { execute, rows, entries, delays } = actorFixture("lag");
    await execute();
    assert.equal(entries.size, 0);
    assert.equal(rows.length, 247);
    assert.deepEqual(rows.slice(0, 3).map(row => row.case), ["workspace", "visibility-listeners", "visibility-roster"]);
    assert.deepEqual(rows.slice(-2).map(row => row.case), ["visibility-listeners", "visibility-workspace"]);
    assert.deepEqual(rows[2].request.query, { "include-roles": "true", "page-size": "200" });
    assert.deepEqual([rows[1].response, rows[2].response, rows.at(-2).response], [null, null, null]);
    assert.ok(rows.every(row => row.method === "POST" || row.role === "owner"));
    const seen = new Set(), actors = new Map();
    let cursor = 3;
    for (let i = 0; i < 80; i++) {
        const created = rows[cursor++];
        assert.equal(created.case, "visibility-create");
        assert.equal(created.role, roles[i % 4]);
        assert.equal(created.status, 201);
        assert.equal(created.path, "/workspaces/{workspaceId}/time-entries");
        assert.equal(created.request.body.description, prefix + "visibility-actors-" + String(i).padStart(2, "0"));
        assert.equal(created.request.body.billable, false);
        const start = Date.parse(created.request.body.start);
        assert.equal(start, Date.parse("2026-12-01T08:00:00Z") + i * 60000);
        assert.equal(Date.parse(created.request.body.end) - start, 30000);
        const { id, userId } = created.response;
        assert.ok(!seen.has(id));
        seen.add(id);
        if (!actors.has(created.role)) actors.set(created.role, userId);
        assert.equal(actors.get(created.role), userId);
        const target = created.request.path + "/" + id;
        for (const status of i === 1 ? [400, 404, 200] : [200]) {
            const read = rows[cursor++];
            assert.equal(read.case, "visibility-read");
            assert.equal(read.request.path, target);
            assert.equal(read.status, status);
            if (status === 400) assert.equal(read.code, 501);
            if (status === 200) assert.deepEqual(read.response, created.response);
        }
        const removed = rows[cursor++];
        assert.equal(removed.method, "DELETE");
        assert.equal(removed.status, 204);
        assert.equal(removed.request.path, target);
        assert.equal(removed.case, "visibility-cleanup");
    }
    assert.equal(new Set(actors.values()).size, 4);
    assert.deepEqual(delays.filter(delay => delay !== 850), [100, 300]);
    assert.ok(!JSON.stringify(rows).includes("Unused roster name"));
    validateElevationCassette({ schemaVersion: 1, workspaceIdSha256: reference.workspaceIdSha256,
        feature: "testkit-timing", recordedAt: reference.recordedAt, settings: reference.settings, rows });
});

test("only the named mode accepts an actor POST, with unchanged settings and a complete active roster", async () => {
    for (const args of [["--member"], ["--actor-entries", "--actor-entries"], ["--actor-entries", "20"]]) {
        assert.throws(() => visibilityExperiment(undefined, args), /invalid_visibility_mode/);
    }
    for (const mode of ["settings", "plan", "prefix", "listener", "ambiguous", "partial", "duplicate", "body"]) {
        const { execute, rows } = actorFixture(mode);
        await assert.rejects(execute, /visibility/);
        assert.ok(!rows.some(row => row.method === "POST"), mode);
        assert.ok(rows.filter(row => row.case === "visibility-roster").every(row => row.response === null));
    }
    for (const mode of ["swapped", "changed", "inactive"]) {
        const { execute, entries } = actorFixture(mode);
        await assert.rejects(execute, /incorrect_visibility_actor/);
        assert.equal(entries.size, 0);
    }
});

test("the guard rejects alternate clients, reused IDs and unconfirmed deletion targets", async () => {
    for (const [mode, error, deleted] of [
        ["wrong-client", /visibility_requires_owner/, 1], ["wrong-reader", /visibility_requires_owner/, 0],
        ["reused", /reused_visibility_fixture/, 1], ["wrong-user", /unexpected_visibility_interval/, 0],
        ["wrong-description", /changed_visibility_fixture/, 0], ["different-code", { statusCode: 400 }, 0],
        ["missing", { statusCode: 404 }, 0], ["cleanup-error", { statusCode: 400 }, 1],
    ]) {
        const { execute, rows } = actorFixture(mode);
        await assert.rejects(execute, error);
        assert.equal(rows.filter(row => row.method === "DELETE").length, deleted, mode);
        if (mode === "missing") assert.equal(rows.filter(row => row.status === 404).length, 6);
        if (mode === "different-code") assert.equal(rows.filter(row => row.status === 400).length, 1);
    }
    for (const [mode, error] of [["late-listener", /unexpected_visibility_listener/], ["drift", /settings_changed/]]) {
        const { execute, entries } = actorFixture(mode);
        await assert.rejects(execute, error);
        assert.equal(entries.size, 0);
    }
});

test("a saved first minute missing from all project reads stops further timing until verified empty", async () => {
    const run = fixture("totals-unseen");
    await run.execute();
    const actions = run.rows.map(row => row.action);
    assert.equal(actions.filter(name => name === "timeEntries.create").length, 1);
    assert.equal(actions.filter(name => name === "timeEntries.delete").length, 1);
    const samples = actions.slice(actions.indexOf("timeEntries.create") + 1, actions.indexOf("timeEntries.delete"));
    assert.equal(samples.filter(name => name === "projects.get").length, 12);
    assert.equal(samples.filter(name => name === "tasks.get").length, 1);
    assert.deepEqual(samples.slice(-3), ["tasks.list", "timeEntries.listForUser", "timeEntries.get"]);
    assert.equal(run.records.size, 0);
});

test("a negative duration cannot masquerade as an unseen first minute", async () => {
    const run = fixture("totals-negative");
    await assert.rejects(run.execute(), /unexpected_initial_total/);
    assert.equal(run.rows.filter(row => row.action === "timeEntries.delete").length, 1);
    assert.ok(run.rows.every(row => row.action !== "projects.delete"));
});

test("the task controls never archive a project when a renamed task has acquired time", async () => {
    const changed = fixture("task-timed");
    await assert.rejects(changed.execute(), /changed_visibility_fixture/);
    assert.ok(!changed.rows.some(row => row.action === "projects.update" || row.action === "projects.delete"));
});
