import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { probeDisabledScheduling } from "./capability-disabled-scheduling.mjs";
import { createProbe } from "./capability-sweep.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

// The generated SDK sends only to this in-memory transport. The prior project
// and assignment are never eligible for mutation, including during cleanup.
function sandbox(mode) {
    let sequence = 0, enabled = true, marker, guard;
    const id = () => (++sequence).toString(16).padStart(24, "f");
    const workspaceId = id(), prefix = "zz-sdk-test-20261213000000000-";
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const run = { feature: "capabilities", rows: [], settings: { on: { schedulingEnabled: true, forceTasks: false },
        off: { schedulingEnabled: false, forceTasks: mode === "settings-drift" } } };
    const rows = run.rows;
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: run.settings.on };
    const project = projectEvidence(workspaceId, { reports: true });
    const changes = [], projects = new Map(), assignments = new Map(), used = new Set();
    const prior = { id: id(), workspaceId, userId: id(), projectId: id(), note: "never-touch" };
    const readable = ["readable", "hidden", "notify", "no-flag", "occupied-july"].includes(mode);

    function send(role) {
        return workspaceOnlyFetch(workspaceId, async (request) => {
            const { op, url, path } = elevationRoute(request, project.path);
            const dataSent = await scopedRequestBody(request, workspaceId);
            if (mode === "substitute" && !enabled && op.name === "scheduling.updateRecurring") {
                url.pathname = url.pathname.replace(/[^/]+$/, prior.id);
            }
            if (mode === "series" && !enabled && op.name === "scheduling.deleteRecurring") {
                url.searchParams.set("seriesUpdateOption", "ALL");
            }
            if (mode === "filter" && op.name === "scheduling.list") url.searchParams.set("projectId", id());
            if (mode === "notify" && op.name === "scheduling.publish") dataSent.notifyUsers = true;
            if (mode === "no-flag" && op.name === "scheduling.publish") delete dataSent.notifyUsers;
            if (op.name !== "workspaces.get") assert.equal(typeof guard, "function");
            guard?.({ role, op, url: new URL(url), dataSent });
            const settings = enabled ? "on" : "off";
            const row = { ...marker, role, action: op.name, operationId: op.operationId, settings, plan: "TRIAL",
                request: { path, ...(dataSent !== undefined && { body: project.clean(dataSent) }),
                    query: project.query(url.searchParams) } };
            rows.push(row);
            const reply = (data, status = 200) => {
                row.status = status;
                row.response = project.clean(data);
                return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
            };
            if (op.name === "workspaces.get") return reply({ ...workspace, workspaceSettings: run.settings[settings] });
            if (op.name === "webhooks.list") {
                const hooks = mode === "listener" ? [{ id: id(), workspaceId, webhookEvent: "NEW_TAG" }] : [];
                return reply({ webhooks: hooks, workspaceWebhookCount: hooks.length });
            }
            const parts = url.pathname.split("/");
            const [resource, method] = op.name.split(".");
            if (resource === "projects") {
                assert.equal(role, "owner");
                if (!enabled) assert.equal(method, "get");
                if (method === "create") {
                    assert.deepEqual(dataSent, { name: dataSent.name, isPublic: true });
                    assert.ok(dataSent.name.startsWith(prefix));
                    const target = { id: id(), workspaceId, public: true, name: dataSent.name, archived: false,
                        memberships: [{ userId: ids.owner, membershipStatus: "ACTIVE" }] };
                    projects.set(target.id, target);
                    return reply(target, 201);
                }
                const target = projects.get(parts.at(-1));
                assert.ok(target && target.id !== prior.projectId);
                if (method === "get") return reply(target);
                assert.equal(assignments.size, 0);
                if (method === "update") {
                    assert.deepEqual(dataSent, { name: target.name, isPublic: true, archived: true });
                    target.archived = true;
                    return reply(target);
                }
                assert.equal(method, "delete");
                assert.equal(target.archived, true);
                assert.ok(projects.delete(target.id));
                return reply(null, 204);
            }
            assert.equal(resource, "scheduling");
            const refused = () => reply({ code: 501 }, 403);
            if (method === "list") {
                assert.equal(role, "owner");
                assert.deepEqual([...url.searchParams.keys()].sort(), ["end", "page", "page-size", "start"]);
                if (!enabled && !readable) return refused();
                row.lastPage = mode !== "partial";
                if (url.searchParams.get("start") === "2099-07-10T00:00:00Z") {
                    assert.equal(url.searchParams.get("end"), "2099-07-19T00:00:00Z");
                    return reply(mode === "occupied-july" ? [prior] : []);
                }
                assert.equal(url.searchParams.get("start"), "2099-06-12T00:00:00Z");
                assert.equal(url.searchParams.get("end"), "2099-06-21T00:00:00Z");
                if (!enabled && mode === "hidden") return reply([]);
                if (mode === "occupied") return reply([prior]);
                return reply([...assignments.values()].map((a) => ({ ...a, published: undefined, recurring: undefined })));
            }
            if (method === "publish") {
                assert.ok(!enabled && readable);
                assert.deepEqual(dataSent, { start: "2099-07-13T00:00:00Z", end: "2099-07-15T00:00:00Z", notifyUsers: false });
                assert.ok([...assignments.values()].every((a) => a.period.start.startsWith("2099-06-")));
                return role === "owner" ? reply(null, 204) : refused();
            }
            const target = parts.map((part) => assignments.get(part)).find(Boolean);
            if (method === "createRecurring") {
                assert.ok(projects.has(dataSent.projectId) && Object.values(ids).includes(dataSent.userId));
                assert.deepEqual(dataSent.recurringAssignment, { repeat: false, weeks: 1 });
                assert.ok(dataSent.note.startsWith(prefix));
            } else {
                assert.ok(target && target.id !== prior.id && target.published === false && target.recurring === null);
                if (method === "deleteRecurring") assert.equal(url.searchParams.get("seriesUpdateOption"), "THIS_ONE");
                if (method === "copy") assert.deepEqual(dataSent, { userId: ids[role], seriesUpdateOption: "THIS_ONE" });
                if (method === "updateRecurring") assert.equal(dataSent.seriesUpdateOption, "THIS_ONE");
                if (method === "changeRecurringPeriod") assert.deepEqual(dataSent, { repeat: false, weeks: 1 });
            }
            if (enabled) {
                assert.equal(role, "owner");
                assert.ok(["createRecurring", "deleteRecurring"].includes(method));
            } else {
                assert.equal(target?.userId ?? dataSent.userId, ids[role]);
                if (target) {
                    assert.ok(!used.has(target.id));
                    used.add(target.id);
                }
                if (mode === "interrupted" && method === "copy") return reply(null, 503);
                if (mode !== "allowed" || role !== "owner") return refused();
            }
            if (method === "createRecurring" || method === "copy") {
                const item = target ? { ...target, id: id() } : { ...dataSent, id: id(), workspaceId, published: false,
                    recurring: null, period: { start: dataSent.start, end: dataSent.end } };
                assignments.set(item.id, item);
                return reply([item], target ? 200 : 201);
            }
            if (method === "updateRecurring") target.hoursPerDay = dataSent.hoursPerDay;
            if (method === "deleteRecurring") assert.ok(assignments.delete(target.id));
            return reply([target]);
        });
    }

    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { ids, users, workspace, workspaceId, clients, prefix, project: project.clean,
        calls: () => rows.length, last: () => rows.at(-1), observations: () => structuredClone(run),
        mark(name, extra) { marker = { case: name, ...extra }; }, setGuard(fn) { guard = fn; } };
    ctx.probe = createProbe(ctx);
    async function change(key, value) {
        assert.equal(key, "schedulingEnabled");
        assert.ok(!guard);
        changes.push(value);
        enabled = value;
        if (!enabled) {
            assert.equal(assignments.size, 16);
            assert.ok([...assignments.values()].every((a) => !a.published && !a.recurring));
            if (mode === "callback-error") throw new Error("change_interrupted");
        } else if (mode === "changed-assignee") {
            assignments.values().next().value.userId = prior.userId;
        }
        ctx.mark("setting-check");
        await clients.owner.workspace(workspaceId).workspaces.get();
    }
    async function execute() {
        ctx.mark("before");
        await clients.owner.workspace(workspaceId).workspaces.get();
        return probeDisabledScheduling(ctx, change);
    }
    function clean() {
        assert.ok(enabled && !guard);
        assert.equal(assignments.size + projects.size, 0);
        assert.doesNotMatch(JSON.stringify(run), /f{22}|never-touch/);
    }
    return { execute, rows, clean, changes };
}

test("a refused owner inventory permits only the five isolated draft operations per role", async () => {
    const { execute, rows, changes, clean } = sandbox();
    assert.deepEqual(await execute(), { probes: 20, supported: 0, restricted: 20, unmeasured: ["scheduling.publish"] });
    assert.deepEqual(changes, [false, true]);
    assert.ok(!rows.some((r) => r.action === "scheduling.publish"));
    for (const role of roleNames) {
        const mine = rows.filter((r) => r.case === "probe" && r.role === role);
        assert.deepEqual(mine.map((r) => r.action), ["scheduling.createRecurring", "scheduling.updateRecurring",
            "scheduling.copy", "scheduling.changeRecurringPeriod", "scheduling.deleteRecurring"]);
        for (const row of mine) {
            assert.equal(row.settings, "off");
            assert.deepEqual(row.entity, { subject: "self", visibility: "public", archived: false,
                managed: role === "owner", published: false, recurring: false });
        }
    }
    clean();
});

test("unexpectedly successful creates, copies and edits are reconciled before restoration cleanup", async () => {
    const { execute, clean, rows } = sandbox("allowed");
    assert.deepEqual(await execute(), { probes: 20, supported: 5, restricted: 15, unmeasured: ["scheduling.publish"] });
    assert.equal(rows.filter((r) => r.case === "assignment-cleanup").length, 17);
    clean();
});

test("silent publishing requires independent empty owner scans immediately around every attempt", async () => {
    const { execute, clean, rows } = sandbox("readable");
    assert.deepEqual(await execute(), { probes: 24, supported: 1, restricted: 23, unmeasured: [] });
    for (const [index, row] of rows.entries()) {
        if (row.action !== "scheduling.publish") continue;
        assert.deepEqual(row.entity, { empty: true, notifyUsers: false });
        for (const scan of [rows[index - 1], rows[index + 1]]) {
            assert.equal(scan.action, "scheduling.list");
            assert.equal(scan.role, "owner");
            assert.equal(scan.lastPage, true);
            assert.deepEqual(scan.response, []);
        }
    }
    clean();
});

test("a pre-existing assignment, webhook, incomplete or narrowed scan prevents all writes", async () => {
    for (const mode of ["occupied", "listener", "partial", "filter"]) {
        const { execute, clean, rows, changes } = sandbox(mode);
        await assert.rejects(execute());
        assert.deepEqual(changes, []);
        assert.ok(!rows.some((r) => r.action === "projects.create"));
        clean();
    }
});

test("invalid transitions, interruptions and altered or unsafe requests restore the module and withhold probes", async () => {
    for (const mode of ["callback-error", "settings-drift", "substitute", "series", "interrupted",
        "hidden", "notify", "no-flag", "occupied-july"]) {
        const { execute, clean, rows, changes } = sandbox(mode);
        await assert.rejects(execute());
        assert.deepEqual(changes, [false, true], mode);
        assert.ok(!rows.some((row) => row.case === "probe" || row.action === "scheduling.publish"), mode);
        clean();
    }
});

test("a changed assignee quarantines the run before any owner cleanup", async () => {
    const { execute, rows, changes } = sandbox("changed-assignee");
    await assert.rejects(execute(), /unconfirmed_schedule_draft/);
    assert.deepEqual(changes, [false, true]);
    assert.ok(!rows.some((r) => r.case === "probe" || r.case === "assignment-cleanup" || r.action === "projects.delete"));
});
