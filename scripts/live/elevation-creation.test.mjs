import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { probeCreation } from "./elevation-creation.mjs";
import { workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const foreign = "b".repeat(24);
const prefix = "zz-sdk-test-20261213060300000-";
const expected = ["ADMINS", "EVERYONE", "ADMINS_AND_PROJECT_MANAGERS"];
const fields = {
    whoCanCreateProjectsAndClients: expected[0], whoCanCreateTags: expected[1], whoCanCreateTasks: expected[2],
};

// Scripted responses exercise the lane, not a claim about which role Clockify
// will authorize. Only in-memory fetch is available to the generated clients.
function sandbox({ fault, permissions = fields, after } = {}) {
    const settings = {
        entityCreationPermissions: permissions, forceProjects: false, forceTasks: false, forceTags: false,
        automaticLock: null, lockTimeEntries: null, onlyAdminsCreateTag: false,
    };
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: settings };
    const projection = projectEvidence(workspaceId);
    const rows = [{ case: "workspace", response: projection.clean(workspace) }];
    if (fault === "redacted") rows[0].response.workspaceSettings.entityCreationPermissions.whoCanCreateTags = "redacted";
    const users = roleNames.map((role, index) => ({
        id: String(index).padStart(24, "f"),
        roles: role === "member" ? [] : [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }],
    }));
    let marker;
    let sequence = 0;
    const next = () => (++sequence).toString(16).padStart(24, "0");
    const entries = new Set();
    const stores = { projects: new Map(), tasks: new Map(), tags: new Map(), clients: new Map() };
    const send = (role, index) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url } = elevationRoute(request, projection.path);
        const [resource, method] = op.name.split(".");
        const path = url.pathname.split("/");
        const body = request.body ? await request.json() : undefined;
        const row = { ...marker, operationId: op.operationId, action: op.name, role, body };
        rows.push(row);
        const reply = (data, status = 200) => {
            row.status = status;
            row.response = projection.clean(data);
            return Response.json(data, { status });
        };
        if (op.name === "users.list") return reply(users);
        if (op.name === "timeEntries.create") {
            const id = next();
            entries.add(id);
            return reply({ id, workspaceId, userId: users[index].id, description: body.description }, 201);
        }
        if (op.name === "timeEntries.delete") {
            assert.equal(role, "owner");
            assert.ok(entries.delete(path.at(-1)));
            return reply(null);
        }
        if (op.name === "workspaces.get") {
            assert.equal(role, "owner");
            assert.ok(!rows.some((r) => r.case === "probe"));
            return reply({ ...workspace, workspaceSettings: { ...settings, ...after } });
        }
        const store = stores[resource];
        assert.ok(store);
        if (resource === "tasks") assert.ok(stores.projects.has(path[6]));
        if (method === "create") {
            assert.ok(body.name.startsWith(prefix));
            assert.deepEqual(body, resource === "projects" ? { name: body.name, isPublic: true } : { name: body.name });
            if (role === "member" && resource !== "tags") return reply({}, 403);
            if (role === "team_manager" && resource === "clients") return reply({}, 409);
            const id = next();
            const item = resource === "tasks" ? { id, name: body.name, projectId: path[6], status: "ACTIVE" } :
                { id, workspaceId, name: body.name, archived: false };
            if (resource === "projects") {
                item.public = true;
                item.memberships = [{ targetId: id, userId: users[index].id, membershipStatus: "ACTIVE" }];
                if (fault === "occupant") item.memberships[0].userId = foreign;
            }
            if (resource === "tags" && fault === "foreign") return reply({ ...item, workspaceId: foreign }, 201);
            if (resource === "tasks" && fault === "wrong-parent") return reply({ ...item, projectId: foreign }, 201);
            if (resource === "tasks" && fault === "assigned") return reply({ ...item, assigneeIds: [foreign] }, 201);
            store.set(id, item);
            return reply(item, 201);
        }
        assert.equal(role, "owner");
        if (method === "list") {
            if (resource === "tasks") return reply([...store.values()]);
            assert.equal(url.searchParams.get("name"), prefix);
            if (fault === "incomplete") row.lastPage = false;
            return reply([...store.values()].filter((item) => String(item.archived) === url.searchParams.get("archived")));
        }
        const target = store.get(path.at(-1));
        assert.ok(target);
        if (op.name === "projects.get") return reply(target);
        if (op.name === "tasks.update") {
            assert.deepEqual(body, { name: target.name, status: "DONE" });
            target.status = "DONE";
            return reply(target);
        }
        if (method === "update") {
            assert.ok(["projects", "clients"].includes(resource));
            assert.equal(body.name, target.name);
            assert.equal(body.archived, true);
            target.archived = true;
            return reply(target);
        }
        assert.equal(method, "delete");
        if (resource === "tasks") assert.equal(target.status, "DONE");
        if (["projects", "clients"].includes(resource)) assert.ok(target.archived);
        if (fault !== "retained" || resource !== "tags") store.delete(target.id);
        return reply(null);
    });
    const clients = Object.fromEntries(roleNames.map((role, index) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role, index), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = {
        clients, workspaceId, workspace, prefix, project: projection.clean, calls: () => rows.length, last: () => rows.at(-1),
        mark(label, extra = {}) { marker = { case: label, ...extra }; },
    };
    return {
        rows, run: (values = expected, teamManagerCreation) => probeCreation(ctx, values, false, teamManagerCreation),
        clean() {
            assert.equal(entries.size, 0);
            assert.ok(Object.values(stores).every((store) => !store.size));
        },
    };
}

test("16 creation requests use the exact contexts and owner-only cleanup before promotion", async () => {
    for (const permissions of [fields, { ...fields, whoCanCreateTasks: { value: expected[2], creators: [] } }]) {
        const { run, rows, clean } = sandbox({ permissions });
        assert.deepEqual(await run(), { supported: 12, restricted: 3, unknown: 1, mismatches: 0 });
        for (const role of roleNames) {
            const probes = rows.filter((r) => r.role === role && r.case === "probe");
            assert.deepEqual(probes.map((r) => r.action), ["tasks.create", "clients.create", "tags.create", "projects.create"]);
            assert.deepEqual(probes[0].entity, { visibility: "public", archived: false, managed: role === "owner" });
            for (const row of probes.slice(1)) assert.deepEqual(row.entity, {});
        }
        assert.equal(rows.filter((r) => r.case === "creation-cleanup-check").length, 6);
        assert.equal(rows.at(-1).action, "workspaces.get");
        clean();
    }
});

test("the separate team manager UI control accompanies every observation when supplied", async () => {
    for (const enabled of [true, false]) {
        const { run, rows, clean } = sandbox();
        await run(expected, enabled);
        const probes = rows.filter((r) => r.case === "probe");
        assert.equal(probes.length, 16);
        assert.ok(probes.every((r) => r.entity.teamManagerCreation === enabled));
        clean();
    }
});

test("missing, mismatched, redacted and named-creator permissions prevent even identity writes", async () => {
    for (const options of [
        { fault: "redacted" }, { permissions: {} }, { permissions: { ...fields, whoCanCreateTags: "ADMINS" } },
        { permissions: { ...fields, whoCanCreateTasks: { value: expected[2], creators: [foreign] } } },
        { permissions: { ...fields, whoCanCreateTags: { value: "EVERYONE", unknown: true } } },
    ]) {
        const { run, rows } = sandbox(options);
        await assert.rejects(run(), /unexpected_creation_permissions|incomplete_permissions/);
        assert.equal(rows.length, 1);
    }
    const { run, rows } = sandbox();
    await assert.rejects(run(expected.slice(1)), /unexpected_creation_baseline/);
    await assert.rejects(run(["unknown", ...expected.slice(1)]), /unexpected_creation_baseline/);
    assert.equal(rows.length, 1);
});

test("an unverified task or tag cannot become a deletion target", async () => {
    for (const fault of ["foreign", "wrong-parent", "assigned"]) {
        const { run, rows, clean } = sandbox({ fault });
        await assert.rejects(run(), /unverified_creation/);
        const method = fault === "foreign" ? "tags.delete" : "tasks.delete";
        assert.ok(!rows.some((r) => r.action === method || r.case === "probe"));
        clean();
    }
});

test("an unexpected project member prevents all task attempts and any project removal", async () => {
    const { run, rows } = sandbox({ fault: "occupant" });
    await assert.rejects(run(), /project_changed/);
    assert.ok(!rows.some((r) => ["tasks.create", "projects.update", "projects.delete"].includes(r.action)));
});

test("a residual fixture, incomplete listing or changed profile withholds all observations", async () => {
    for (const options of [{ fault: "retained" }, { fault: "incomplete" }, { after: { onlyAdminsCreateTag: true } }]) {
        const { run, rows } = sandbox(options);
        await assert.rejects(run(), options.after ? /settings_changed/ : /cleanup_unconfirmed/);
        assert.ok(!rows.some((r) => r.case === "probe"));
    }
});
