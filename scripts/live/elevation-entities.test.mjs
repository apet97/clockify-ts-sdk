import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { probeEntities } from "./elevation-entities.mjs";
import { workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const unrelated = "b".repeat(24);
const prefix = "zz-sdk-test-20261213053000000-";

// In-memory transport. A project is scoped to one scenario until its removal.
// Reject any cleanup outside this fixture, including IDs from a previous run.
function sandbox({ fault, settings, after } = {}) {
    let serial = 0;
    const next = () => (++serial).toString(16).padStart(24, "0");
    const users = roleNames.map((role) => ({
        id: next(), roles: role === "member" ? [] : [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }],
    }));
    if (fault === "wrong-role") users.at(-1).roles.push({ role: "PROJECT_MANAGER" });
    if (fault === "duplicate") users[0].roles.push({ role: "TEAM_MANAGER" });
    const profile = {
        lockTimeEntries: null, automaticLock: null, forceProjects: false, forceTasks: false, forceTags: false,
        onlyAdminsCreateTask: false, adminOnlyPages: ["PROJECTS", "TIME"], ...settings,
    };
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: profile };
    const projection = projectEvidence(workspaceId);
    const entries = new Set();
    const tasks = new Map();
    const rows = [];
    let marker;
    let project;
    const send = (role, index) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url } = elevationRoute(request, projection.path);
        const path = url.pathname.split("/");
        const body = request.body ? await request.json() : undefined;
        const row = { ...marker, role, operationId: op.operationId, action: op.name, body, project: project?.id };
        rows.push(row);
        const reply = (value, status = 200) => {
            row.status = status;
            row.response = projection.clean(value);
            return Response.json(value, { status });
        };
        if (op.name === "users.list") return reply(users);
        if (op.name === "workspaces.get") {
            assert.equal(role, "owner");
            assert.equal(project, undefined);
            assert.ok(!rows.some((r) => r.case === "probe"));
            return reply({ ...workspace, workspaceSettings: { ...profile, ...after } });
        }
        if (op.name === "timeEntries.delete") {
            assert.equal(role, "owner");
            assert.ok(entries.delete(path.at(-1)));
            return reply(null);
        }
        if (op.name === "timeEntries.create") {
            const identity = marker.case === "identity-entry";
            assert.equal(entries.size, 0);
            assert.ok(body.description.startsWith(prefix));
            if (identity && fault === "foreign-identity") {
                return reply({ id: unrelated, workspaceId: unrelated, description: body.description }, 201);
            }
            if (!identity) {
                assert.equal(body.projectId, project.id);
                if (body.taskId) {
                    assert.ok(tasks.has(body.taskId));
                    row.linkedTask = tasks.get(body.taskId).status;
                }
                if (project.archived) return reply({ message: "Project is archived" }, 400);
            }
            const id = next();
            entries.add(id);
            return reply({
                ...body, workspaceId, id, userId: users[fault === "duplicate" && index === 1 ? 0 : index].id,
                isLocked: !identity && fault === "locked", timeInterval: { start: body.start, end: body.end },
            }, 201);
        }
        if (op.name === "projects.create") {
            assert.equal(role, "owner");
            assert.equal(project, undefined);
            assert.ok(body.name.startsWith(prefix));
            const id = next();
            if (fault === "foreign-project") return reply({ id: unrelated, workspaceId: unrelated, name: body.name }, 201);
            const member = { userId: users[fault === "member" ? 1 : 0].id, membershipStatus: "ACTIVE", targetId: id };
            if (fault === "wrong-target") member.targetId = unrelated;
            project = { id, name: body.name, workspaceId, public: body.isPublic, archived: false, memberships: [member] };
            row.project = id;
            return reply(fault === "reread" ? { ...project, memberships: undefined } : project, 201);
        }
        assert.ok(project);
        assert.equal(op.name === "scheduling.listOnProject" ? path.at(-1) : path[6], project.id);
        const task = tasks.get(path[8]);
        if (marker.case === "entity-attempt" && role !== "owner" && op.name === "tasks.updateCostRate") {
            return reply({}, 403);
        }
        switch (op.name) {
            case "projects.get": return reply(project);
            case "projects.updateEstimate": return reply(project);
            case "projects.update":
                project.archived = body.archived;
                project.name = body.name;
                return reply(project);
            case "projects.delete":
                if (!project.archived) return reply({ message: "Archive first" }, 400);
                if (marker.case === "entity-attempt" && role !== "owner") return reply({}, 403);
                assert.equal(entries.size, 0);
                if (fault === "cleanup-error") return reply({}, 503);
                tasks.clear();
                project = undefined;
                return reply(null);
            case "customFields.listForProject":
            case "scheduling.listOnProject": return reply([]);
            case "tasks.list": return reply([...tasks.values()]);
            case "tasks.create": {
                const id = next();
                const status = fault === "done-fallback" ? "ACTIVE" : body.status ?? "ACTIVE";
                const record = { id, projectId: project.id, name: body.name, status };
                tasks.set(id, record);
                return reply(record, 201);
            }
            case "tasks.get":
                if (project.archived && fault === "task-drift") return reply({ ...task, status: "DONE" });
                return reply(task);
            case "tasks.updateCostRate":
            case "tasks.updateBillableRate":
                if (fault === "task-mismatch") return reply({ ...task, projectId: unrelated });
                return reply(task);
            case "tasks.update":
                assert.ok(task);
                Object.assign(task, body);
                return reply(task);
            case "tasks.delete":
                assert.ok(tasks.delete(task.id));
                return reply(null);
            default: assert.fail("unexpected operation " + op.name);
        }
    });
    const clients = Object.fromEntries(roleNames.map((role, i) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role, i), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = {
        workspaceId, prefix, clients, workspace, project: projection.clean, calls: () => rows.length,
        mark(label, extra = {}) { marker = { case: label, ...extra }; }, last: () => rows.at(-1),
    };
    return {
        rows, run: (options) => probeEntities(ctx, options), probes: () => rows.filter((r) => r.case === "probe"),
        cleaned() {
            assert.equal(project, undefined);
            assert.equal(entries.size, 0);
            assert.equal(tasks.size, 0);
        },
    };
}

test("private projects distinguish membership, management and archive state with separate empty delete controls", async () => {
    const { run, probes, cleaned, rows } = sandbox({ fault: "reread" });
    const result = await run({ isPublic: false });
    assert.equal(result.probes, 104);
    assert.equal(result.forbidden, 9);
    assert.equal(new Set(probes().map((r) => r.project)).size, 16);
    assert.ok(rows.some((r) => r.action === "projects.get" && r.case === "setup"));
    for (const role of roleNames) for (const archived of [false, true]) {
        const group = probes().filter((r) => r.role === role && r.entity.archived === archived);
        assert.equal(group.length, 13);
        assert.ok(group.every((r) => r.entity.visibility === "private" &&
            r.entity.projectMember === (role === "owner") && r.entity.managed === (role === "owner")));
        const empty = group.find((r) => r.action === "projects.delete");
        assert.equal(group.filter((r) => r.project === empty.project).length, 1);
    }
    cleaned();
});

test("the done lane establishes task state before measuring edits and omits unrelated controls", async () => {
    const { run, probes, cleaned, rows } = sandbox({ fault: "done-fallback" });
    await run({ done: true });
    assert.equal(probes().length, 40);
    assert.ok(probes().every((r) => r.entity.taskStatus === "DONE" && r.action.startsWith("tasks.")));
    assert.equal(rows.filter((r) => r.case === "setup" && r.action === "tasks.update" && r.body.status === "DONE").length, 8);
    cleaned();
});

test("entry probes distinguish taskless, active and completed links and remove only created entries", async () => {
    for (const isPublic of [true, false]) {
        const { run, probes, cleaned, rows } = sandbox({ after: { adminOnlyPages: ["TIME", "PROJECTS"] } });
        await run({ entries: true, isPublic });
        const entries = probes().filter((r) => r.action === "timeEntries.create");
        assert.equal(entries.length, 24);
        assert.equal(probes().length, isPublic ? 40 : 24);
        assert.equal(entries.filter((r) => r.observed === "archived" && r.entity.archived).length, 12);
        for (const row of entries) {
            assert.equal(row.entity.subject, "self");
            assert.equal(row.entity.projectMember, isPublic ? undefined : row.role === "owner");
            assert.equal(row.entity.task, row.body.taskId ? true : undefined);
            assert.equal(row.entity.taskStatus, row.linkedTask);
        }
        assert.equal(rows.filter((r) => r.case === "cleanup-entry").length, 12);
        cleaned();
    }
});

test("required settings or a manual or automatic lock prevent any discovery and mutation", async () => {
    for (const settings of [
        { forceTasks: true }, { forceProjects: true }, { forceTags: true }, { automaticLock: { olderThanValue: 1 } },
        { lockTimeEntries: "2026-12-01T00:00:00Z" },
    ]) {
        const { run, rows } = sandbox({ settings });
        await assert.rejects(run(), /unlocked_optional_project_required/);
        assert.equal(rows.length, 0);
    }
});

test("changed workspace settings withhold the entire run after all disposable projects are removed", async () => {
    const { run, probes, rows, cleaned } = sandbox({ after: { onlyAdminsCreateTask: true } });
    await assert.rejects(run({ done: true }), /settings_changed/);
    assert.equal(probes().length, 0);
    assert.equal(rows.at(-1).action, "workspaces.get");
    cleaned();
});

test("foreign IDs, a mismatched roster or a duplicated actor block the first entity observation", async () => {
    for (const [fault, reason] of [
        ["wrong-role", /incorrect_role_assignment/], ["duplicate", /duplicate_actor/],
        ["foreign-identity", /unverified_identity_entry/], ["foreign-project", /unverified_created_project/],
    ]) {
        const { run, rows, probes, cleaned } = sandbox({ fault });
        await assert.rejects(run(), reason);
        assert.equal(probes().length, 0);
        assert.equal(rows.filter((r) => r.action === "projects.delete").length, 0);
        cleaned();
    }
});

test("unexpected memberships, changed tasks or locked entries trigger cleanup without promotion", async () => {
    for (const [fault, reason] of [
        ["member", /unexpected_memberships/], ["wrong-target", /unexpected_memberships/],
        ["task-drift", /unexpected_task_state/], ["task-mismatch", /unexpected_task_state/],
        ["locked", /unexpected_entry_state/],
    ]) {
        const { run, probes, cleaned } = sandbox({ fault });
        await assert.rejects(run({ entries: fault === "locked" }), reason);
        assert.equal(probes().length, 0);
        cleaned();
    }
});

test("an unresolved project cleanup prevents further fixtures or promotion", async () => {
    const { run, probes, rows } = sandbox({ fault: "cleanup-error" });
    await assert.rejects(run(), (error) => error.statusCode === 503);
    assert.equal(probes().length, 0);
    assert.equal(rows.filter((r) => r.action === "projects.create").length, 1);
    assert.equal(rows.at(-1).action, "projects.delete");
});
