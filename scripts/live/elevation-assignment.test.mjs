import assert from "node:assert/strict";
import { test } from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { createAssignmentProbe } from "./elevation-assignment.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";

function sandbox(mode, publish = false) {
    const { beforeRequest, execute } = createAssignmentProbe({ publish });
    let serial = 0, label, published = 0;
    const id = () => (++serial).toString(16).padStart(24, "0");
    const workspaceId = id();
    const prefix = "zz-sdk-test-20261213000000000-";
    const { path } = projectEvidence(workspaceId);
    const users = roleNames.map((role) => ({ id: id(), roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const projects = new Map(), assignments = new Map(), rows = [];
    let removed;
    const clients = Object.fromEntries(roleNames.map((role, i) => [role, createClockifyClient({
        apiKey: "synthetic", maxRetries: 0, retryPolicy: false,
        fetch: async (request) => {
            const { op, url } = elevationRoute(request, path);
            const body = request.body ? await request.json() : undefined;
            if (op.name === "scheduling.publish") {
                if (mode === "notify") body.notifyUsers = true;
                if (mode === "omit") delete body.notifyUsers;
                if (mode === "expand") body.end = "2099-12-31T00:00:00Z";
            }
            if (mode === "swap" && op.name === "scheduling.updateRecurring") url.pathname += id();
            if (mode === "filter" && op.name === "scheduling.list") url.searchParams.append("name", prefix);
            beforeRequest({ role, op, url, dataSent: body });
            const row = { ...label, role, operationId: op.operationId, action: op.name, body };
            rows.push(row);
            const reply = (data, status = 200) => {
                row.status = status;
                return data === undefined ? new Response(null, { status }) : Response.json(data, { status });
            };
            const target = url.pathname.split("/").at(-1);
            if (op.name === "users.list") return reply(users);
            if (op.name === "timeEntries.create") return reply({ ...body, workspaceId, userId: users[i].id, id: id() }, 201);
            if (op.name === "timeEntries.delete") return reply(undefined, 204);
            if (op.name.startsWith("projects.")) {
                assert.equal(role, "owner");
                if (op.name === "projects.create") {
                    assert.deepEqual(body, { name: body.name, isPublic: true });
                    assert.ok(body.name.startsWith(prefix));
                    const project = { id: id(), name: body.name, public: true, archived: false,
                        workspaceId, memberships: [{ userId: users[mode === "member" ? 1 : 0].id, membershipStatus: "ACTIVE" }] };
                    projects.set(project.id, project);
                    return reply(project, 201);
                }
                const project = projects.get(target);
                assert.ok(project);
                if (op.name === "projects.get") return reply(project);
                assert.equal(assignments.size, 0);
                if (op.name === "projects.update") {
                    assert.deepEqual(body, { name: project.name, isPublic: true, archived: true });
                    project.archived = true;
                    return reply({ ...project, memberships: undefined });
                }
                assert.equal(op.name, "projects.delete");
                assert.equal(project.archived, true);
                projects.delete(target);
                return reply(undefined, 204);
            }
            if (op.name === "scheduling.list") {
                assert.equal(role, "owner");
                assert.deepEqual([...url.searchParams.keys()].sort(), ["end", "page", "page-size", "start"]);
                if (mode !== "missing-page") row.lastPage = mode !== "multiple";
                if (mode === "delayed" && assignments.size === 1 && rows.at(-2)?.action === "scheduling.createRecurring" &&
                    rows.filter(r => r.action === "scheduling.createRecurring").length === 1) return reply([]);
                if (mode === "occupied" || (published && mode === "after")) return reply([{ id: id() }]);
                const lagging = mode === "slow-delete" && removed ? [removed] : [];
                removed = undefined;
                return reply([...assignments.values(), ...lagging].map((item) => ({ ...item,
                    userId: mode === "drift" ? id() : item.userId, published: undefined, recurring: undefined })));
            }
            const refused = role === "team_manager" || role === "member";
            if (op.name === "scheduling.publish") {
                assert.equal(assignments.size, 0);
                assert.deepEqual(body, { start: "2099-07-13T00:00:00Z", end: "2099-07-15T00:00:00Z", notifyUsers: false });
                published++;
                return refused ? reply({ code: 501 }, 403) : reply(undefined);
            }
            assert.equal(publish, false);
            if (row.case === "assignment-seed") {
                assert.equal(role, "owner");
                assert.equal(op.name, "scheduling.createRecurring");
                assert.equal(body.userId, users[roleNames.indexOf(rows.findLast((r) => r.case === "assignment-attempt").role)].id);
            } else if (row.case === "assignment-attempt") {
                if (body?.userId) assert.equal(body.userId, users[i].id);
                if (refused) return reply({ code: 501 }, 403);
            }
            if (op.name === "scheduling.createRecurring") {
                assert.deepEqual(body.recurringAssignment, { repeat: false, weeks: 1 });
                assert.ok(projects.has(body.projectId));
                const item = { id: id(), workspaceId, projectId: body.projectId, userId: body.userId, note: body.note,
                    period: { start: body.start, end: body.end }, published: mode === "public",
                    recurring: mode === "repeat" ? { repeat: true } : null };
                if (mode === "foreign") item.workspaceId = id();
                assignments.set(item.id, item);
                if (mode === "ambiguous" && row.case === "assignment-seed") return reply(null, 201);
                return reply([item], 201);
            }
            const source = assignments.get(op.name === "scheduling.copy" ? url.pathname.split("/").at(-2) : target);
            assert.ok(source);
            if (row.case === "assignment-attempt") assert.equal(source.userId, users[i].id);
            if (op.name === "scheduling.updateRecurring") {
                assert.equal(body.seriesUpdateOption, "THIS_ONE");
                return reply([source]);
            }
            if (op.name === "scheduling.copy") {
                assert.deepEqual(body, { userId: source.userId, seriesUpdateOption: "THIS_ONE" });
                if (mode === "invalid-copy") return reply({ code: 501 }, 400);
                const copied = { ...source, id: mode === "reused" ? source.id : id() };
                assignments.set(copied.id, copied);
                return reply([copied]);
            }
            if (op.name === "scheduling.changeRecurringPeriod") {
                assert.deepEqual(body, { repeat: false, weeks: 1 });
                return reply([source]);
            }
            assert.equal(op.name, "scheduling.deleteRecurring");
            assert.equal(url.searchParams.get("seriesUpdateOption"), "THIS_ONE");
            if (mode !== "leak") assignments.delete(target);
            removed = source;
            return reply([source]);
        },
    })]));
    const workspace = { id: workspaceId, workspaceSettings: { schedulingEnabled: true, automaticLock: null,
        lockTimeEntries: null, forceProjects: false, forceTasks: false, forceTags: false, forceDescription: false } };
    const context = { clients, workspaceId, prefix, workspace, calls: () => rows.length, last: () => rows.at(-1),
        mark: (name, extra = {}) => { label = { case: name, ...extra }; } };
    return { run: () => execute(context), rows, assignments, projects };
}

test("isolates each actor's draft, checks owner seeding and removes each copy and project", async () => {
    const { run, rows, assignments, projects } = sandbox();
    assert.deepEqual(await run(), { supported: 10, restricted: 10, unknown: 0, mismatches: 0 });
    assert.equal(assignments.size + projects.size, 0);
    assert.equal(rows.filter((row) => row.case === "assignment-seed").length, 2);
    for (const role of roleNames) {
        const probes = rows.filter((row) => row.case === "probe" && row.role === role);
        assert.deepEqual(probes.map((row) => row.operationId), ["createRecurringAssignment", "updateRecurringAssignment",
            "copyScheduledAssignment", "changeRecurringPeriod", "deleteRecurringAssignment"]);
        for (const row of probes) assert.deepEqual(row.entity, { subject: "self", visibility: "public", archived: false,
            managed: role === "owner", published: false, recurring: false });
    }
});

test("a fresh draft missing on the first complete page is confirmed before the first edit", async () => {
    const { run, rows, assignments, projects } = sandbox("delayed");
    await run();
    const start = rows.findIndex(r => r.action === "scheduling.createRecurring");
    assert.ok(start > 0);
    assert.deepEqual(rows.slice(start, start + 4).map(r => r.action),
        ["scheduling.createRecurring", "scheduling.list", "scheduling.list", "scheduling.updateRecurring"]);
    assert.equal(assignments.size + projects.size, 0);
});

test("reads again while a deleted assignment is still listed, without repeating the deletion", async () => {
    const { run, rows, assignments, projects } = sandbox("slow-delete");
    assert.deepEqual(await run(), { supported: 10, restricted: 10, unknown: 0, mismatches: 0 });
    assert.equal(assignments.size + projects.size, 0);
    const deletions = rows.flatMap((row, i) => row.action === "scheduling.deleteRecurring" && row.status === 200 ? [i] : []);
    assert.equal(deletions.length, 6);
    for (const i of deletions) {
        assert.deepEqual(rows.slice(i + 1, i + 3).map((row) => row.action), ["scheduling.list", "scheduling.list"]);
    }
});

test("only publishes on an empty interval checked immediately before and after every role", async () => {
    const { run, rows } = sandbox("", true);
    assert.deepEqual(await run(), { supported: 2, restricted: 2, unknown: 0, mismatches: 0 });
    assert.ok(rows.every((r) => !r.action.startsWith("projects.")));
    for (const [i, row] of rows.entries()) {
        if (row.case !== "probe") continue;
        assert.equal(row.action, "scheduling.publish");
        assert.deepEqual(row.entity, { empty: true, notifyUsers: false });
        for (const check of [rows[i - 1], rows[i + 1]]) {
            assert.equal(check.action, "scheduling.list");
            assert.equal(check.lastPage, true);
        }
    }
});

test("refuses occupied, incompletely inspected, filtered or altered publish requests before sending", async () => {
    for (const mode of ["occupied", "missing-page", "multiple", "filter", "notify", "omit", "expand"]) {
        const { run, rows } = sandbox(mode, true);
        await assert.rejects(run());
        assert.ok(rows.every((r) => r.action !== "scheduling.publish"));
    }
    const { run, rows } = sandbox("after", true);
    await assert.rejects(run(), /assignment_window_unconfirmed/);
    assert.equal(rows.filter((r) => r.action === "scheduling.publish").length, 1);
    assert.ok(rows.every((r) => r.case !== "probe"));
});

test("never changes unrelated, published or repeating records, or a substituted ID", async () => {
    for (const mode of ["member", "foreign", "drift", "repeat", "public", "swap", "reused", "leak"]) {
        const { run, rows } = sandbox(mode);
        await assert.rejects(run());
        assert.ok(rows.every((r) => r.case !== "probe" && r.action !== "projects.delete"));
        if (mode !== "leak") assert.ok(rows.every((r) => r.action !== "scheduling.deleteRecurring"));
        if (!["reused", "leak"].includes(mode)) assert.ok(rows.every((r) => r.action !== "scheduling.updateRecurring"));
    }
});

test("an invalid copy is unknown and never causes a second deletion", async () => {
    const { run, assignments, projects } = sandbox("invalid-copy");
    assert.deepEqual(await run(), { supported: 8, restricted: 10, unknown: 2, mismatches: 0 });
    assert.equal(assignments.size + projects.size, 0);
});

test("an ambiguous owner seed cannot authorize a substitute edit or project removal", async () => {
    const { run, assignments, projects, rows } = sandbox("ambiguous");
    await assert.rejects(run(), /ambiguous_assignment_creation/);
    assert.equal(rows.at(-1).case, "assignment-seed");
    assert.equal(assignments.size, 1);
    assert.equal(projects.size, 1);
});
