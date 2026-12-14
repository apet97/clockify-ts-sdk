import assert from "node:assert/strict";
import { test } from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { probeTemplates } from "./elevation-templates.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";

// No sockets. The SDK serializes the requests and an in-memory transport checks the target.
function sandbox(mode) {
    const id = (n) => String(n).padStart(24, "0");
    const workspaceId = id(50), prefix = "zz-sdk-test-20261213000000000-";
    const users = roleNames.map((role, i) => ({ id: id(10 + i), roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const { clean, path, query } = projectEvidence(workspaceId);
    const rows = [], records = new Map();
    let label, project, stale;
    const clients = Object.fromEntries(roleNames.map((role, i) => [role, createClockifyClient({
        apiKey: "synthetic", retryPolicy: false, maxRetries: 0,
        fetch: async (request) => {
            const { op, url, path: route } = elevationRoute(request, path);
            assert.ok(url.pathname.startsWith("/api/v1/workspaces/" + workspaceId + "/"));
            const body = request.body ? await request.json() : undefined;
            const row = { ...label, role, operationId: op.operationId, request: { path: route,
                query: query(url.searchParams), ...(body && { body: clean(body) }) } };
            rows.push(row);
            const reply = (data, status = 200) => {
                row.status = status;
                // The recorder sees parsed wire JSON, which omits undefined DTO fields.
                row.response = clean(JSON.parse(JSON.stringify(data)));
                return Response.json(data, { status });
            };
            if (op.name === "users.list") {
                assert.equal(role, "owner");
                return reply(users);
            }
            if (op.name.startsWith("projects.") || op.name.startsWith("tasks.")) {
                assert.equal(role, "owner");
                const name = prefix + "source";
                if (op.name === "projects.list") {
                    assert.equal(url.searchParams.get("name"), name);
                    row.lastPage = true;
                    if (stale && url.searchParams.get("archived") === "true") {
                        const result = reply([stale]);
                        stale = undefined;
                        return result;
                    }
                    return reply(project && String(project.archived) === url.searchParams.get("archived") ? [project] : []);
                }
                if (op.name === "projects.create") {
                    assert.equal(project, undefined);
                    assert.deepEqual(body, { name, isPublic: true });
                    project = { id: id(60), workspaceId, name, duration: "PT0S", public: true, archived: false, template: false,
                        memberships: [{ userId: users[0].id, membershipStatus: "ACTIVE" }] };
                    return reply(project);
                }
                assert.ok(project && url.pathname.includes("/projects/" + project.id));
                if (op.name === "tasks.list") {
                    assert.equal(request.method, "GET");
                    if (mode === "done-task" && url.searchParams.get("is-active") === "false") return reply([{ id: id(77) }]);
                    return reply([]);
                }
                if (op.name === "projects.get") {
                    if (mode === "membership") return reply({ ...project, memberships: [{ userId: users[1].id, membershipStatus: "ACTIVE" }] });
                    if (mode === "activity" && rows.some((r) => r.operationId === "createMany")) return reply({ ...project, duration: "PT1M" });
                    return reply(project);
                }
                assert.equal(records.size, 0, "template cleanup must precede project archival");
                if (op.name === "projects.update") {
                    assert.deepEqual(body, { name, archived: true });
                    return reply(Object.assign(project, body));
                }
                assert.equal(op.name, "projects.delete");
                assert.equal(project.archived, true);
                const result = reply(project);
                if (mode === "project-lag") stale = project;
                if (mode === "wrong-result") stale = { ...project, id: id(79) };
                if (mode !== "project-leak") project = undefined;
                return result;
            }
            const name = prefix + role.replace("_", "-");
            const current = records.get(role);
            if (op.name === "templateDeprecated.getTemplates") {
                assert.equal(url.searchParams.get("name"), row.case === "template-confirm-list" ? current.name : name);
                return reply(mode === "collision" ? [{ name, id: id(99) }] : current ? [current] : []);
            }
            if (op.name === "templateDeprecated.createMany") {
                assert.deepEqual(body, [{ name, projectsAndTasks: project ? [{ projectId: project.id }] : [] }]);
                if (mode === "refuse-create") return reply({ code: 501 }, 400);
                const record = {
                    ...body[0], workspaceId, id: id(mode === "duplicate" ? 20 : 20 + i), entries: [],
                    userId: users[mode === "role" ? 1 : i].id,
                };
                if (mode === "foreign") record.workspaceId = id(99);
                if (mode === "unconfirmed") delete record.projectsAndTasks;
                records.set(role, record);
                if (mode === "sparse") return reply([{ ...record, projectsAndTasks: undefined }]);
                if (mode === "ids-only") return reply([{ id: record.id }]);
                return reply(mode === "many" ? [record, record] : [record]);
            }
            assert.ok(current);
            assert.equal(url.pathname.split("/").at(-1), current.id);
            if (op.name === "templateDeprecated.getTemplate") {
                if (mode === "linked") return reply({ ...current, projectsAndTasks: [{ projectId: id(88) }] });
                if (mode === "ids-only") return reply({ id: current.id });
                if (mode === "extra-project") return reply({ ...current, projectsAndTasks: [...current.projectsAndTasks, { projectId: id(90) }] });
                if (mode === "task") return reply({ ...current, projectsAndTasks: [{ projectId: project.id, taskId: id(91) }] });
                if (mode === "extra-person") return reply({ ...current, userIds: [users[1].id] });
                if (mode === "entries") return reply({ ...current, entries: [{ id: id(89) }] });
                if (mode === "changed") return reply({ ...current, userId: id(91) });
                return reply(current);
            }
            if (op.name === "templateDeprecated.update") {
                assert.deepEqual(body, { name: name + "-edit" });
                if (mode === "refuse-update") return reply({ code: 403 }, 403);
                Object.assign(current, body);
                if (mode === "sparse") return reply({ ...current, projectsAndTasks: undefined });
                if (mode === "ids-only") return reply({ id: current.id });
                return reply(current);
            }
            assert.equal(op.name, "templateDeprecated.delete1");
            if (mode !== "leak") records.delete(role);
            return reply(mode === "ids-only" ? { id: current.id } : current);
        },
    })]));
    const context = { clients, workspaceId, prefix, calls: () => rows.length, last: () => rows.at(-1),
        mark: (name, extra = {}) => { label = { case: name, ...extra }; } };
    return { context, records, rows };
}

test("checks four distinct template owners and retains empty collections in sanitized evidence", async () => {
    const { context, records, rows } = sandbox();
    assert.deepEqual(await probeTemplates(context), { probes: 16, accepted: 16, forbidden: 0, other: 0, removed: 4 });
    assert.equal(records.size, 0);
    for (const role of roleNames) {
        const probes = rows.filter((row) => row.case === "probe" && row.role === role);
        assert.deepEqual(probes.map((row) => row.operationId), ["createMany", "getTemplate", "update", "delete_1"]);
        for (const row of probes) assert.deepEqual(row.entity, { empty: true });
        assert.deepEqual(probes[0].request.body[0].projectsAndTasks, []);
        assert.deepEqual(probes[1].response.entries, []);
        assert.deepEqual(probes[1].response.projectsAndTasks, []);
        assert.notEqual(probes[1].response.workspaceId, context.workspaceId);
    }
});

test("a refused create does not trigger a write to a substitute or imply a reason", async () => {
    const { context, rows } = sandbox("refuse-create");
    assert.equal((await probeTemplates(context)).probes, 0);
    assert.equal(rows.filter((row) => row.operationId === "createMany").length, 4);
    assert.ok(rows.every((row) => ["findWorkspaceUsers", "getTemplates", "createMany"].includes(row.operationId)));
});

test("a refused rename still removes the original checked template", async () => {
    const { context, records } = sandbox("refuse-update");
    assert.equal((await probeTemplates(context)).forbidden, 4);
    assert.equal(records.size, 0);
});

test("checks omitted project lists by ID and never inserts an unobserved array in the evidence", async () => {
    const { context, rows } = sandbox("sparse");
    assert.equal((await probeTemplates(context)).removed, 4);
    assert.equal(rows.filter((row) => row.case === "template-confirm-edit").length, 4);
    assert.equal(rows.find((row) => row.operationId === "createMany").response[0].projectsAndTasks, undefined);
});

test("never edits or deletes an ambiguous, changed or unrelated template", async () => {
    for (const mode of ["collision", "role", "foreign", "many", "linked", "entries", "changed", "unconfirmed"]) {
        const { context, rows } = sandbox(mode);
        await assert.rejects(probeTemplates(context), /template|incorrect_role_assignment/);
        assert.ok(rows.every((row) => row.case !== "probe" && !["update", "delete_1"].includes(row.operationId)));
    }
});

test("rejects reused create IDs and unconfirmed cleanup", async () => {
    const reused = sandbox("duplicate");
    await assert.rejects(probeTemplates(reused.context), /unverified_created_template/);
    assert.equal(reused.rows.filter((row) => row.operationId === "delete_1").length, 1);
    const leaked = sandbox("leak");
    await assert.rejects(probeTemplates(leaked.context), /template_absence_unconfirmed/);
    assert.equal(leaked.rows.filter((row) => row.case === "probe").length, 0);
});

test("one public owner project supplies four exact project-only templates, including sparse replies", async () => {
    for (const mode of ["complete", "sparse", "ids-only", "refuse-create"]) {
        const { context, rows, records } = sandbox(mode);
        const result = await probeTemplates(context, "--project");
        assert.equal(result.removed, mode === "refuse-create" ? 0 : 4);
        assert.equal(records.size, 0);
        assert.equal(rows.filter((row) => row.operationId === "createProject").length, 1);
        assert.equal(rows.filter((row) => row.operationId === "deleteProject").length, 1);
        const projectId = rows.find((row) => row.operationId === "createProject").response.id;
        const requests = rows.filter((row) => row.operationId === "createMany");
        assert.deepEqual(requests.map((row) => row.role), roleNames);
        for (const row of requests) assert.deepEqual(row.request.body[0].projectsAndTasks, [{ projectId }]);
        const probes = rows.filter((row) => row.case === "probe");
        assert.equal(probes.length, mode === "refuse-create" ? 0 : 16);
        for (const row of probes) assert.deepEqual(row.entity, { empty: false, project: true, visibility: "public", archived: false });
        if (mode === "ids-only") assert.equal(rows.filter((row) => row.case === "template-confirm-list").length, 8);
    }
});

test("project cleanup confirms a stale archived list without repeating the deletion", async () => {
    const { context, rows } = sandbox("project-lag");
    await probeTemplates(context, "--project");
    assert.equal(rows.filter(r => r.operationId === "deleteProject").length, 1);
    assert.deepEqual(rows.filter(r => r.case === "template-project-absence").map(r => r.response.length),
        [0, 0, 0, 1, 0]);
    const wrong = sandbox("wrong-result");
    await assert.rejects(probeTemplates(wrong.context, "--project"), /template_project_present/);
    assert.ok(wrong.rows.every(row => row.case !== "probe"));
});

test("project mode refuses extra work, other people and unrelated links before mutating their targets", async () => {
    for (const mode of ["membership", "done-task", "linked", "task", "extra-project", "entries", "extra-person", "activity", "leak"]) {
        const { context, rows } = sandbox(mode);
        await assert.rejects(probeTemplates(context, "--project"), /template/);
        assert.ok(rows.every((row) => !["updateProject", "deleteProject"].includes(row.operationId)));
        assert.ok(rows.every((row) => row.case !== "probe"));
        if (mode !== "activity" && mode !== "leak") {
            assert.ok(rows.every((row) => !["update", "delete_1"].includes(row.operationId)));
        }
    }
    const { context, rows } = sandbox("project-leak");
    await assert.rejects(probeTemplates(context, "--project"), /template_project_present/);
    assert.ok(rows.every((row) => row.case !== "probe"));
});
