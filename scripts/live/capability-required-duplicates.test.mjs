import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { probeRequiredDuplicates, validateDuplicates } from "./capability-required-duplicates.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

// Use the generated SDK and production request parser against memory only.
// No mocked observation is written to the evidence ledger.
function sandbox(key, mode) {
    let serial = 0, enabled = false, guard, marker;
    let delayed;
    const id = () => (++serial).toString(16).padStart(24, "f");
    const workspaceId = id(), prefix = "zz-sdk-test-20261213000000000-";
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const baseline = { timeTrackingMode: "DEFAULT", lockTimeEntries: null, automaticLock: null, expensesEnabled: true,
        forceProjects: key === "forceTasks", forceTasks: false, forceTags: false, forceDescription: false };
    const workspace = { id: workspaceId, workspaceSettings: baseline, featureSubscriptionType: "TRIAL" };
    const run = { rows: [], settings: { off: baseline, on: { ...baseline, [key]: true, expensesEnabled: mode !== "drift" } } };
    const { rows } = run;
    const redactor = projectEvidence(workspaceId, { reports: true });
    const prior = { id: id(), userId: ids.member, description: "never-touch" };
    const entries = new Map([[prior.id, prior]]), projects = new Map(), changes = [];
    const refusals = {
        forceProjects: "Project is required", forceTasks: "Task is required",
        forceTags: "Tags are either required or archived", forceDescription: "Description is required",
    };

    function send(role) {
        return workspaceOnlyFetch(workspaceId, async (request) => {
            const { op, url, path } = elevationRoute(request, redactor.path);
            const dataSent = await scopedRequestBody(request, workspaceId);
            if (enabled && op.name === "timeEntries.duplicate") {
                if (mode === "substitution") url.pathname = url.pathname.replace(/[^/]+\/duplicate$/, prior.id + "/duplicate");
                if (mode === "cross-user") url.pathname = url.pathname.replace(ids.owner, ids.member);
                if (mode === "notify") url.searchParams.set("notifyUsers", "true");
            }
            if (op.name !== "workspaces.get") assert.equal(typeof guard, "function");
            guard?.({ role, op, url: new URL(url), dataSent });
            const settings = enabled ? "on" : "off";
            const row = { ...marker, role, action: op.name, operationId: op.operationId, settings, plan: "TRIAL",
                request: { path, query: redactor.query(url.searchParams),
                    ...(dataSent !== undefined && { body: redactor.clean(dataSent) }) } };
            rows.push(row);
            const reply = (data, status = 200) => {
                row.status = status;
                if (status >= 400) row.response = { code: row.code = data.code };
                else row.response = redactor.clean(data);
                return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
            };
            if (op.name === "workspaces.get") return reply({ ...workspace, workspaceSettings: run.settings[settings] });
            if (op.name === "webhooks.list") {
                const hooks = mode === "listener" ? [{ id: id(), workspaceId, webhookEvent: "NEW_TIME_ENTRY" }] : [];
                return reply({ webhooks: hooks, workspaceWebhookCount: hooks.length });
            }

            const parts = url.pathname.split("/");
            if (!["timeEntries.create", "timeEntries.duplicate"].includes(op.name)) assert.equal(role, "owner");
            if (op.name === "projects.list") {
                row.lastPage = true;
                return reply([...projects.values()]);
            }
            if (op.name === "projects.create") {
                assert.ok(!enabled && dataSent.name.startsWith(prefix));
                assert.deepEqual(dataSent, { name: dataSent.name, isPublic: true, billable: false });
                const item = { id: id(), workspaceId, name: dataSent.name, archived: false, public: true, billable: false,
                    duration: "PT0S", memberships: [{ userId: ids.owner, membershipStatus: "ACTIVE" }] };
                projects.set(item.id, item);
                return reply(item, 201);
            }
            if (op.name.startsWith("projects.")) {
                const target = projects.get(parts.at(-1));
                assert.ok(target && !enabled);
                if (op.name === "projects.get") {
                    const minutes = [...entries.values()].filter(row => row.projectId === target.id).length;
                    if (minutes && mode?.startsWith("report-")) return reply(target);
                    if (!minutes && mode === "changed-empty" && rows.filter(r => r.action === op.name).length === 2) {
                        return reply({ ...target, duration: "PT1M" });
                    }
                    if (minutes && mode === "delayed-total" && !delayed) {
                        delayed = true;
                        return reply(target);
                    }
                    return reply({ ...target, duration: minutes ? "PT" + minutes + "M" : "PT0S" });
                }
                assert.equal(entries.size, 1);
                if (op.name === "projects.update") {
                    assert.deepEqual(dataSent, { name: target.name, isPublic: true, archived: true });
                    target.archived = true;
                    return reply(target);
                }
                assert.equal(op.name, "projects.delete");
                assert.ok(target.archived && projects.delete(target.id));
                return reply(target);
            }

            if (op.name === "reports.detailed") {
                const [projectId] = dataSent.projects.ids;
                assert.ok(projects.has(projectId));
                assert.equal(dataSent.amountShown, "HIDE_AMOUNT");
                const list = [...entries.values()].filter(e => e.projectId === projectId);
                const timeentries = list.map(e => ({ ...e, _id: e.id, timeInterval: { ...e.timeInterval, duration: 60 } }));
                if (mode === "report-id") timeentries[0]._id = prior.id;
                if (mode === "report-user") timeentries[0].userId = ids.member;
                if (mode === "report-flip" && rows.filter(r => r.action === op.name).length === 2) {
                    timeentries[0].timeInterval.duration = 59;
                }
                const totalTime = mode === "report-total" ? 0 : list.length * 60;
                return reply({ timeentries, totals: [{ entriesCount: list.length, totalTime, totalBillableTime: 0 }] });
            }

            if (op.name === "timeEntries.listForUser") {
                const user = parts.at(-2), project = url.searchParams.get("project"), label = url.searchParams.get("description");
                assert.ok(Object.values(ids).includes(user));
                assert.ok(project ? projects.has(project) : label.startsWith(prefix));
                const list = [...entries.values()].filter((e) => e.userId === user &&
                    (project ? e.projectId === project : e.description === label));
                row.lastPage = mode !== "truncated";
                if (project && mode === "wrong-list" && list.length === 1) {
                    return reply([{ ...list[0], id: id() }]);
                }
                if (mode === "delayed-copy" && !delayed && list.length === 2) {
                    delayed = true;
                    return reply(list.slice(0, 1));
                }
                if (mode === "delayed-removal" && delayed && delayed !== true) {
                    const previous = delayed;
                    delayed = true;
                    return reply([...list, previous]);
                }
                return reply(enabled && mode === "hidden" ? [] : list);
            }
            if (op.name === "timeEntries.create") {
                assert.ok(!enabled);
                const { start, end, description = null, projectId = null, ...other } = dataSent;
                assert.deepEqual(other, {});
                assert.ok(description?.startsWith(prefix) || (key === "forceDescription" && projects.has(projectId)));
                assert.equal(Date.parse(end) - Date.parse(start), 60_000);
                if (projectId) assert.ok(projects.has(projectId));
                if (key === "forceTasks") assert.ok(projectId);
                const entry = { id: id(), workspaceId, userId: ids[role], description, projectId, taskId: null, tagIds: null,
                    type: "REGULAR", billable: false, isLocked: false, timeInterval: { start, end } };
                entries.set(entry.id, entry);
                return reply(entry, 201);
            }
            if (op.name === "timeEntries.duplicate") {
                const source = entries.get(parts.at(-2));
                assert.ok(source && source.id !== prior.id);
                assert.equal(source.userId, ids[role]);
                assert.equal(parts.at(-4), ids[role]);
                assert.equal(dataSent, undefined);
                assert.equal(url.search, "");
                if (!enabled && mode === "baseline-refused") return reply({ code: 501 }, 403);
                if (enabled) {
                    if (mode === "projection") row.request.path = row.request.path.replace(/[^/]+\/duplicate$/, "redacted/duplicate");
                    if (mode === "empty") return reply([], 201);
                    if (mode === "same-id") return reply(source, 201);
                    if (mode === "foreign") return reply({ ...source, userId: ids.member, id: prior.id }, 201);
                    if (mode === "missing") return reply({ code: 404 }, 404);
                    if (mode === "forbidden") return reply({ code: 501 }, 403);
                    if (mode === "ambiguous") return reply({ code: 501, message: "Task is required. Tags are required." }, 400);
                    if (mode === "wrong-field") return reply({ code: 501, message: "Description is required" }, 400);
                    if (!["allow", "projection"].includes(mode) && !(key === "forceDescription" && source.description)) {
                        return reply({ code: 501, message: refusals[key] }, 400);
                    }
                }
                const copy = { ...source, id: id() };
                entries.set(copy.id, copy);
                return reply(copy, 201);
            }
            const entry = entries.get(parts.at(-1));
            assert.ok(entry && entry.id !== prior.id);
            if (op.name === "timeEntries.get") {
                if (enabled && mode === "changed") return reply({ ...entry, isLocked: true });
                return reply(entry);
            }
            assert.equal(op.name, "timeEntries.delete");
            if (mode === "delayed-removal" && !delayed) delayed = entry;
            assert.ok(!enabled && !entry.isLocked && entries.delete(entry.id));
            return reply(null, 204);
        });
    }

    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { clients, pause: async () => {}, workspaceId, workspace, prefix, ids, users, kiosk: false, project: redactor.clean,
        last: () => rows.at(-1), calls: () => rows.length, observations: () => structuredClone(run),
        mark(name, extra) { marker = { case: name, ...extra }; }, setGuard(fn) { guard = fn; } };
    async function change(name, value) {
        assert.ok(!guard);
        assert.equal(name, key);
        changes.push(value);
        enabled = value;
        if (enabled && mode === "interrupted") throw new Error("interrupted");
        if (enabled && mode === "no-readback") return;
        if (!enabled && mode === "changed-on-restore") {
            [...entries.values()].find((entry) => entry.userId === ids.owner).isLocked = true;
        }
        if (!enabled && mode === "restore-unverified") return;
        ctx.mark("settings-check");
        await clients.owner.workspace(workspaceId).workspaces.get();
    }
    const execute = () => probeRequiredDuplicates(ctx, key, change);
    function clean() {
        assert.ok(!guard && !enabled);
        assert.deepEqual([...entries.values()], [prior]);
        assert.equal(projects.size, 0);
        assert.doesNotMatch(JSON.stringify(run), /f{22}|never-touch|synthetic|either required/);
    }
    return { execute, clean, changes, rows, ctx, entries };
}

test("a delayed copy and its removal can each be confirmed without repeating a write", async () => {
    for (const mode of ["delayed-copy", "delayed-removal"]) {
        const { execute, rows, clean } = sandbox("forceTags", mode);
        assert.deepEqual(await execute(), { probes: 8, supported: 4, restricted: 4, unconfirmed: 0 });
        assert.equal(rows.filter(r => r.action === "timeEntries.duplicate").length, 8);
        assert.equal(rows.filter(r => r.action === "timeEntries.delete").length, 8);
        clean();
    }
});

for (const [key, expected] of Object.entries({ forceProjects: "required-field", forceTags: "required-tag",
    forceTasks: "required-task", forceDescription: "required-description" })) {
    test(key + " compares each actor on the same verified source, restores and leaves no copies", async () => {
        const { execute, rows, changes, clean } = sandbox(key);
        const n = key === "forceDescription" ? 16 : 8;
        assert.deepEqual(await execute(), { probes: n, supported: n - 4, restricted: 4, unconfirmed: 0 });
        assert.deepEqual(changes, [true, false]);
        const probes = rows.filter((r) => r.case === "probe");
        assert.equal(probes.length, n);
        for (const role of roleNames) {
            const active = probes.filter((r) => r.role === role && r.settings === "on");
            assert.equal(active.filter((r) => r.observed === expected).length, 1);
            for (const row of active) {
                const control = probes.find((r) => r.role === role && r.settings === "off" && r.request.path === row.request.path);
                assert.equal(control.status, 201);
                assert.deepEqual(control.request, row.request);
                assert.deepEqual(control.entity, row.entity);
                if (!row.entity.project) {
                    assert.deepEqual(row.entity, { subject: "self", approved: false, locked: false, project: false });
                } else {
                    assert.equal(row.entity.visibility, "public");
                    assert.equal(row.entity.task, false);
                    assert.equal(row.entity.tag, false);
                    assert.equal(row.entity.description, key !== "forceDescription");
                }
                const before = rows[rows.indexOf(row) - 1];
                assert.equal(before.action, "timeEntries.get");
                assert.ok(row.request.path.endsWith("/user/" + before.response.userId + "/time-entries/" + before.response.id + "/duplicate"));
            }
        }
        clean();
    });
}

test("held-out comparisons test three source shapes for each actor without switching profiles", async () => {
    const { ctx, rows, changes, clean } = sandbox("forceDescription");
    await assert.rejects(validateDuplicates(ctx), /expected_held_out_capture/);
    const capture = ctx.observations;
    ctx.observations = () => ({ ...capture(), feature: "capabilities-validation" });
    await validateDuplicates(ctx);
    assert.deepEqual(changes, []);
    for (const role of roleNames) {
        const copies = rows.filter((r) => r.case === "probe" && r.role === role);
        assert.deepEqual(copies.map((r) => [r.entity.project, r.entity.description, r.status]),
            [[false, undefined, 201], [true, false, 201], [true, true, 201]]);
    }
    clean();
});

test("a changed empty project or a different listed entry blocks duplication", async () => {
    for (const [mode, error] of [
        ["changed-empty", /changed_duplicate_project/], ["wrong-list", /unexpected_duplicate_inventory/],
    ]) {
        const { ctx, rows, clean } = sandbox("forceDescription", mode);
        const capture = ctx.observations;
        ctx.observations = () => ({ ...capture(), feature: "capabilities-validation" });
        await assert.rejects(validateDuplicates(ctx), error);
        assert.ok(!rows.some(row => row.action === "timeEntries.duplicate"));
        if (mode === "changed-empty") assert.ok(!rows.some(row => row.action === "timeEntries.create"));
        clean();
    }
});

test("a persistently stale counter requires a stable report with all exact entries and totals", async () => {
    for (const mode of ["report-ok", "report-id", "report-total", "report-user", "report-flip"]) {
        const { ctx, rows, clean } = sandbox("forceDescription", mode);
        const capture = ctx.observations;
        ctx.observations = () => ({ ...capture(), feature: "capabilities-validation" });
        if (mode === "report-ok") {
            await validateDuplicates(ctx);
            assert.equal(rows.filter(r => r.action === "timeEntries.duplicate").length, 12);
            assert.equal(rows.filter(r => r.action === "projects.delete").length, 2);
        } else {
            await assert.rejects(validateDuplicates(ctx), /duplicate_report/);
            assert.ok(!rows.some(r => r.action === "timeEntries.duplicate"));
        }
        assert.ok(rows.some(r => r.action === "reports.detailed"));
        for (const row of rows.filter(r => r.action === "projects.update")) {
            assert.equal(rows[rows.indexOf(row) - 1].response.duration, "PT0S");
        }
        clean();
    }
});

test("a stale linked total triggers a read, never a second copy or an early archive", async () => {
    const { ctx, rows, clean } = sandbox("forceDescription", "delayed-total");
    const capture = ctx.observations;
    ctx.observations = () => ({ ...capture(), feature: "capabilities-validation" });
    await validateDuplicates(ctx);
    const first = rows.findIndex(row => row.case === "duplicate-total");
    assert.ok(first > 0);
    assert.deepEqual(rows.slice(first, first + 2).map(row => [row.action, row.response.duration]),
        [["projects.get", "PT0S"], ["projects.get", "PT1M"]]);
    assert.equal(rows.filter(row => row.action === "timeEntries.duplicate").length, 12);
    for (const row of rows.filter(r => r.action === "projects.update")) {
        assert.equal(rows[rows.indexOf(row) - 1].response.duration, "PT0S");
    }
    clean();
});

test("a confirmed copy can succeed, but ambiguous field errors never become named restrictions", async () => {
    for (const mode of ["allow", "forbidden", "ambiguous", "wrong-field"]) {
        const { execute, clean, rows } = sandbox("forceTags", mode);
        const result = await execute();
        assert.equal(result.supported, mode === "allow" ? 8 : 4);
        assert.equal(result.restricted, mode === "forbidden" ? 4 : 0);
        assert.equal(result.unconfirmed, ["ambiguous", "wrong-field"].includes(mode) ? 4 : 0);
        assert.ok(rows.every((row) => !row.observed));
        clean();
    }
});

test("unsafe baselines, listeners and partial inventories stop before any write or transition", async () => {
    for (const mode of ["listener", "truncated", "kiosk", "locked", "another-switch"]) {
        const { execute, clean, changes, rows, ctx } = sandbox("forceProjects", mode);
        if (mode === "kiosk") ctx.kiosk = true;
        if (mode === "locked") ctx.workspace.workspaceSettings.lockTimeEntries = "2026-12-01T00:00:00Z";
        if (mode === "another-switch") ctx.workspace.workspaceSettings.forceTags = true;
        await assert.rejects(execute());
        assert.deepEqual(changes, []);
        assert.ok(rows.every((r) => !r.action.endsWith("create")));
        clean();
    }
});

test("interrupted toggles, substituted requests and missing or hidden targets cannot yield a probe", async () => {
    for (const mode of ["baseline-refused", "substitution", "cross-user", "notify", "empty", "same-id", "foreign",
        "missing", "interrupted", "drift", "no-readback", "hidden", "changed", "projection"]) {
        const { execute, clean, rows, changes } = sandbox("forceTasks", mode);
        await assert.rejects(execute(), undefined, mode);
        assert.deepEqual(changes, mode === "baseline-refused" ? [] : [true, false]);
        assert.ok(!rows.some((row) => row.case === "probe"));
        clean();
    }
});

test("a changed target is left untouched while independent receipts are cleaned", async () => {
    const { execute, entries, rows } = sandbox("forceProjects", "changed-on-restore");
    await assert.rejects(execute(), /unconfirmed_duplicate_cleanup/);
    assert.equal(entries.size, 2);
    assert.equal([...entries.values()].filter((e) => e.isLocked).length, 1);
    assert.ok(!rows.some((row) => row.case === "probe"));
});

test("unverified restoration cannot authorize cleanup or publish measurements", async () => {
    const { execute, changes, rows, entries } = sandbox("forceTags", "restore-unverified");
    await assert.rejects(execute(), /unconfirmed_duplicate_settings/);
    assert.deepEqual(changes, [true, false]);
    assert.equal(entries.size, 5);
    assert.ok(!rows.some((row) => row.case === "probe"));
});
