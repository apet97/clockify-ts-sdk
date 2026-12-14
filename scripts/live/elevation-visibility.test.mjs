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
    const experiment = visibilityExperiment(async () => {});
    const projection = projectEvidence(workspaceId);
    const rows = [], records = new Map();
    let first = true;
    const fetch = workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url } = elevationRoute(request, projection.path);
        const dataSent = await scopedRequestBody(request, workspaceId);
        const [resource, method] = op.name.split(".");
        if (mode === "foreign" && method === "delete") url.pathname += "/unexpected";
        experiment.beforeRequest({ role: "owner", op, url, dataSent });
        const reply = (payload, status = 200) => {
            rows.push({ status, action: op.name, code: payload?.code });
            return status === 204 ? new Response(null, { status }) : Response.json(payload, { status });
        };
        if (resource === "webhooks") return reply({ workspaceWebhookCount: 0, webhooks: [] });
        if (resource === "workspaces") return reply(workspace);
        if (method === "list") return reply([...records.values()].filter(record => record.resource === resource));
        if (method === "create") {
            const id = String(rows.length).padStart(24, "0");
            const item = { ...dataSent, resource, workspaceId, userId, id, archived: false, status: "ACTIVE",
                public: dataSent.isPublic, projectId: url.pathname.split("/")[6],
                timeInterval: { start: dataSent.start, end: dataSent.end } };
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
    const owner = createClockifyClient({ apiKey: "synthetic", fetch, maxRetries: 0, retryPolicy: false });
    const execute = () => experiment.execute({ workspaceId, workspace, clients: { owner }, project: value => value,
        prefix: "zz-sdk-test-20261201001000123-", mark() {}, last: () => rows.at(-1) });
    return { rows, records, execute };
}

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
