import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { createProjectTimerProbe } from "./elevation-project-timers.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const prefix = "zz-sdk-test-20261213091011000-";
const users = roleNames.map((role, index) => ({
    id: "b".repeat(23) + index, roles: role === "member" ? [] : [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }],
}));
const projectId = "d".repeat(24), taskId = "e".repeat(24), tagId = "f".repeat(24);
const settings = {
    forceTags: false, forceTasks: false, forceDescription: false, forceProjects: false,
    lockTimeEntries: null, automaticLock: null,
};

// Generated operations, workspace guard and recorder projection. No network transport.
function sandbox(mode, change) {
    const verify = mode === "verify";
    const { beforeRequest, execute } = createProjectTimerProbe(verify);
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: { ...settings } };
    const projection = projectEvidence(workspaceId);
    const rows = [], entries = new Map(), predictions = [];
    let marker, project, task, tag, serial = 0;
    const foreign = { id: "1".repeat(24), userId: users[0].id, workspaceId, description: "External", timeInterval: { end: null } };
    const send = (role, actor) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, projection.path);
        const body = await scopedRequestBody(request, workspaceId);
        const wire = { role, op, url: new URL(url), dataSent: structuredClone(body) };
        if (marker.case === "project-timer-attempt") change?.(wire);
        beforeRequest(wire);
        if (mode === "retry" && op.name === "timeEntries.updateForUser") beforeRequest(wire);
        const row = {
            ...marker, role, operationId: op.operationId, name: op.name,
            request: { path, query: projection.query(url.searchParams), body: projection.clean(body) },
        };
        rows.push(row);
        const respond = (value, status = 200) => {
            row.status = status;
            row.response = projection.clean(value);
            return status === 204 ? new Response(null, { status }) : Response.json(value, { status });
        };
        if (op.name !== "timeEntries.create" && op.name !== "timeEntries.listForUser" &&
            op.name !== "timeEntries.updateForUser") assert.equal(role, "owner");
        const key = url.pathname.split("/").at(-1);
        const userId = url.pathname.split("/").at(-2);
        const running = () => [...entries.values()].filter((entry) => !entry.timeInterval.end && entry.userId === actor.id);
        switch (op.name) {
            case "workspaces.get": return respond(mode === "settings" ?
                { ...workspace, workspaceSettings: { ...settings, forceTags: true } } : workspace);
            case "webhooks.list": return respond({ webhooks: [], workspaceWebhookCount: mode === "listener" ? 1 : 0 });
            case "users.list": return respond(mode === "role" ? users.slice(1) : users);
            case "timeEntries.listInProgress":
                row.lastPage = true;
                if (mode === "foreign" && project) return respond([{ ...foreign, projectId }]);
                return respond(mode === "busy" ? [foreign] : []);
            case "projects.list": return respond(project ? [project] : []);
            case "projects.create":
                assert.deepEqual(body, { name: prefix + "timer-project", isPublic: true, billable: false });
                project = {
                    name: body.name, id: projectId, public: true, workspaceId, duration: "PT0S", archived: false,
                    memberships: [{ userId: users[0].id, membershipStatus: "ACTIVE" }],
                };
                return respond(project, 201);
            case "projects.get":
                assert.equal(key, projectId);
                return respond(mode === "membership" ? { ...project, memberships: [{ userId: users[1].id }] } : project);
            case "projects.update":
                assert.equal(key, projectId);
                assert.deepEqual(body, { name: project.name, archived: true, isPublic: true });
                assert.equal(entries.size, 0);
                assert.equal(task, undefined);
                project.archived = true;
                return respond(project);
            case "projects.delete":
                assert.equal(key, projectId);
                assert.equal(project.archived, true);
                if (mode !== "retained") project = undefined;
                return respond(null, 204);
            case "tasks.create":
                assert.deepEqual(body, { name: prefix + "timer-task", status: "ACTIVE" });
                assert.equal(userId, projectId);
                task = { ...body, id: taskId, projectId, duration: "PT0S", assigneeIds: [], userGroupIds: [] };
                return respond(task, 201);
            case "tasks.get":
                assert.equal(key, taskId);
                if (mode === "new-task" && rows.filter(r => r.name === "tasks.get").length === 1) {
                    row.code = 501;
                    return respond({ code: 501 }, 400);
                }
                return respond(task);
            case "tasks.update":
                assert.equal(key, taskId);
                assert.deepEqual(body, { name: task.name, status: "DONE" });
                task.status = "DONE";
                return respond(task);
            case "tasks.delete":
                assert.equal(key, taskId);
                assert.equal(task.status, "DONE");
                task = undefined;
                return respond(null, 204);
            case "tasks.list": return respond(task ? [task] : []);
            case "tags.list": return respond(tag ? [tag] : []);
            case "tags.create":
                assert.deepEqual(body, { name: prefix + "timer-tag" });
                tag = { name: body.name, id: tagId, workspaceId, archived: false };
                return respond(tag, 201);
            case "tags.get":
                assert.equal(key, tagId);
                return respond(tag);
            case "tags.delete":
                assert.equal(key, tagId);
                tag = undefined;
                return respond(null, 204);
            case "timeEntries.listForUser": {
                if (url.searchParams.get("in-progress") === "true") {
                    assert.equal(actor.id, userId);
                    assert.equal(url.searchParams.get("page-size"), "2");
                    row.lastPage = mode !== "truncated";
                    const found = running();
                    if (role === "owner" && mode === "occupied") return respond([foreign]);
                    if (found.length && mode === "replaced") return respond([foreign]);
                    if (found.length && mode === "ambiguous") return respond([foreign, ...found]);
                    if (found.length && mode === "drift") return respond([{ ...found[0], taskId }]);
                    return respond(found);
                }
                assert.equal(role, "owner");
                const description = url.searchParams.get("description");
                assert.ok(description.startsWith(prefix));
                return respond([...entries.values()].filter((e) => e.userId === userId && e.description.startsWith(description)));
            }
            case "timeEntries.create": {
                if (row.case === "identity-entry") assert.ok(body.end);
                else {
                    assert.equal(body.projectId, projectId);
                    assert.equal(body.taskId, row.entity.task ? taskId : undefined);
                    assert.deepEqual(body.tagIds, row.entity.tag ? [tagId] : undefined);
                    assert.equal(rows.at(-2).case, "timer-check");
                    assert.deepEqual(rows.at(-2).response, []);
                    assert.equal(rows.at(-2).role, role);
                    if (body.end) {
                        assert.equal(Date.parse(body.end) - Date.parse(body.start), 60000);
                        assert.deepEqual(body.tagIds, [tagId]);
                    }
                    if (mode === "refused" && role === "member") return respond({ code: 501 }, 403);
                }
                assert.equal(running().length, 0);
                const value = {
                    id: (++serial).toString(16).padStart(24, "c"), workspaceId, userId: actor.id,
                    description: body.description, projectId: body.projectId, taskId: body.taskId ?? null,
                    tagIds: body.tagIds ?? null, isLocked: false, timeInterval: { start: body.start, end: body.end ?? null },
                };
                entries.set(value.id, value);
                if (mode === "lost-create" && !body.end) throw new TypeError("simulated_interruption");
                return respond(value, 201);
            }
            case "timeEntries.updateForUser": {
                assert.equal(userId, actor.id);
                assert.equal(rows.at(-2).case, "timer-check");
                assert.equal(rows.at(-2).role, role);
                assert.equal(rows.at(-2).response.length, 1);
                assert.deepEqual(body, { end: body.end });
                assert.equal(running().length, 1);
                const [entry] = running();
                assert.equal(rows.at(-2).response[0].id, projection.clean(entry.id));
                if (mode === "stop-refused") return respond({ code: 501 }, 403);
                entry.timeInterval.end = body.end;
                if (mode === "lost-stop") throw new TypeError("simulated_interruption");
                return respond(entry);
            }
            case "timeEntries.delete":
                assert.notEqual(key, foreign.id);
                assert.ok(entries.get(key).description.startsWith(prefix));
                entries.delete(key);
                return respond(null, 204);
            default: assert.fail("unexpected operation");
        }
    });
    const clients = Object.fromEntries(roleNames.map((role, i) => {
        const client = createClockifyClient({ apiKey: "synthetic", fetch: send(role, users[i]), retryPolicy: false, maxRetries: 0 });
        if (!verify) return [role, client];
        return [role, { workspace: (scope) => new Proxy(client.workspace(scope), {
            get(target, key) {
                if (key !== "can") return target[key];
                return (action, context) => {
                    predictions.push({ action, ...context });
                    return { status: "supported" };
                };
            },
        }) }];
    }));
    const run = () => execute({
        workspaceId, workspace, prefix, clients, project: projection.clean, mark(label, more = {}) { marker = { case: label, ...more }; },
        last: () => rows.at(-1), calls: () => rows.length,
    });
    const clean = () => {
        assert.equal(entries.size, 0);
        assert.equal(project, undefined);
        assert.equal(task, undefined);
        assert.equal(tag, undefined);
        assert.ok(!/[abcdef]{23}/.test(JSON.stringify(rows)));
    };
    return { run, rows, clean, predictions };
}

test("a delayed first task read repeats only the owner GET on the newly issued ID", async () => {
    const { run, rows, clean } = sandbox("new-task");
    assert.equal((await run()).supported, 40);
    const first = rows.findIndex(row => row.name === "tasks.get");
    assert.deepEqual(rows.slice(first, first + 2).map(row => [row.name, row.role, row.status]),
        [["tasks.get", "owner", 400], ["tasks.get", "owner", 200]]);
    assert.deepEqual(rows[first + 1].request, rows[first].request);
    assert.equal(rows.filter(row => row.name === "tasks.create").length, 1);
    clean();
});

test("four role keys start and stop every task and tag combination, and log both tagged minutes", async () => {
    const { run, rows, clean } = sandbox();
    assert.deepEqual(await run(), { supported: 40, restricted: 0, unknown: 0, mismatches: 0, skipped: 0 });
    for (const role of roleNames) {
        const probes = rows.filter((r) => r.case === "probe" && r.role === role);
        assert.equal(probes.length, 10);
        const base = { subject: "self", approved: false, locked: false, visibility: "public", archived: false, project: true };
        const expected = [];
        for (const task of [false, true]) for (const tag of [false, true]) {
            const entity = { ...base, ...(task && { task: true, taskStatus: "ACTIVE" }), ...(tag && { tag: true }) };
            expected.push({ ...entity, mode: "timer" }, { ...entity, running: true });
            if (tag) expected.push({ ...entity, mode: "manual" });
        }
        assert.deepEqual(new Set(probes.map((r) => r.entity)), new Set(expected));
        for (const stop of probes.filter((r) => r.entity.running)) {
            const source = probes.find((r) => r.entity.mode === "timer" && r.response.id === stop.response.id);
            assert.equal(stop.request.path.split("/").at(-2), source.response.userId);
        }
    }
    clean();
});

test("skip a busy actor and refuse a replacement, ambiguous or truncated response without stopping any timer", async () => {
    for (const mode of ["busy", "occupied", "truncated", "ambiguous", "replaced", "drift"]) {
        const { run, rows, clean } = sandbox(mode);
        if (mode === "occupied") {
            assert.equal((await run()).skipped, 1);
            assert.ok(!rows.some((r) => r.case === "probe" && r.role === "owner"));
        } else {
            await assert.rejects(run());
            assert.ok(!rows.some((r) => r.name === "timeEntries.updateForUser"));
            assert.ok(!rows.some((r) => r.case === "probe"));
        }
        clean();
    }
});

test("a lost start or stop is never repeated and cleanup deletes only the verified fixture", async () => {
    for (const mode of ["lost-create", "lost-stop"]) {
        const { run, rows, clean } = sandbox(mode);
        await assert.rejects(run());
        assert.equal(rows.filter((r) => r.name === "timeEntries.create" && r.case === "project-timer-attempt").length, 1);
        assert.equal(rows.filter((r) => r.name === "timeEntries.updateForUser").length, Number(mode === "lost-stop"));
        assert.equal(rows.filter((r) => r.case === "timer-recovery").length, 1);
        clean();
    }
});

test("timer dispatch rejects changed project, wrong actor, different end, wider PATCH and repeated request", async () => {
    for (const change of [
        (wire) => { wire.dataSent.projectId = tagId; },
        (wire) => { if (wire.op.method === "PATCH") wire.role = "member"; },
        (wire) => { if (wire.op.method === "PATCH") wire.dataSent.end = "2026-01-01T12:00:00Z"; },
        (wire) => { if (wire.op.method === "PATCH") wire.dataSent.projectId = projectId; },
        (wire) => { if (wire.op.method === "PATCH") wire.url.pathname = wire.url.pathname.replace(users[0].id, users[1].id); },
        undefined,
    ]) {
        const { run, rows, clean } = sandbox(change ? undefined : "retry", change);
        await assert.rejects(run(), /unexpected_timer_request/);
        assert.ok(!rows.some((r) => r.name === "timeEntries.updateForUser" || r.case === "probe"));
        clean();
    }
});

test("no phantom stop after creation refusal, no retry on PATCH refusal and no evidence from verification", async () => {
    for (const mode of ["refused", "stop-refused", "verify"]) {
        const { run, rows, clean, predictions } = sandbox(mode);
        const counts = await run();
        if (mode === "refused") {
            assert.equal(counts.restricted, 6);
            assert.ok(!rows.some((r) => r.role === "member" && r.name === "timeEntries.updateForUser"));
        } else if (mode === "stop-refused") {
            assert.equal(counts.restricted, 16);
            assert.equal(rows.filter((r) => r.name === "timeEntries.updateForUser").length, 16);
        } else {
            assert.equal(predictions.length, 40);
            assert.equal(rows.filter((r) => r.case === "project-timer-verified").length, 40);
            assert.ok(rows.every((r) => r.case !== "probe"));
        }
        clean();
    }
});

test("abort on active listeners, identity drift, unexpected membership, settings changes or failed deletion", async () => {
    for (const mode of ["listener", "role", "membership", "settings", "retained", "foreign"]) {
        const { run, rows, clean } = sandbox(mode);
        await assert.rejects(run());
        assert.ok(!rows.some((r) => r.case === "probe"));
        if (["membership", "foreign"].includes(mode)) assert.ok(!rows.some((r) => r.name === "projects.delete"));
        if (!["retained", "membership", "foreign"].includes(mode)) clean();
    }
});
