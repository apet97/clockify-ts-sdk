import assert from "node:assert/strict";
import { test } from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";

import { probeCrud } from "./elevation-crud.mjs";
import { roleNames } from "./elevation.mjs";

// These synthetic responses test target isolation and cleanup logic, not API permissions.
function sandbox({ populated = false, linked = false, leak = false, badRole = false, scoped, unavailable = [] } = {}) {
    let serial = 0;
    const id = () => (++serial).toString(16).padStart(24, "0");
    const workspaceId = id();
    const prefix = "zz-sdk-test-20261213000000000-";
    const users = roleNames.map((role) => ({ id: id(), roles: role === "member" ? [] : [
        { role: role === "owner" && !badRole ? "WORKSPACE_OWN" : role.toUpperCase() },
    ] }));
    const resources = ["timeEntries", "tags", "clients", "userGroups", "customFields", "projects"];
    const stores = Object.fromEntries(resources.map((name) => [name, new Map()]));
    const unrelated = { id: id(), workspaceId, name: "unrelated", type: "TXT", entityType: "TIMEENTRY", required: false, status: "INACTIVE" };
    if (scoped) stores.customFields.set(unrelated.id, unrelated);
    const endpoint = "/api/v1/workspaces/" + workspaceId + "/";
    const rows = [];
    let label;
    const clients = Object.fromEntries(roleNames.map((role, index) => [role, createClockifyClient({
        apiKey: "synthetic", maxRetries: 0, retryPolicy: false, baseUrl: "http://127.0.0.1/api/v1",
        fetch: async (request) => {
            const url = new URL(request.url);
            assert.equal(url.hostname, "127.0.0.1");
            assert.ok(url.pathname.startsWith(endpoint));
            const op = [...operations().values()].find((candidate) => candidate.method === request.method &&
                new RegExp("^/api/v1" + candidate.path.replace(/\{[^}]+\}/g, "[a-f0-9]{24}") + "$").test(url.pathname));
            assert.ok(op);
            const [resource, method] = op.name.split(".");
            const body = request.body ? await request.json() : undefined;
            if (["setMembers", "updateMemberships"].includes(method)) {
                const group = stores.userGroups.get(body.userGroups.ids[0]);
                assert.deepEqual(group.userIds, []);
                const empty = method === "setMembers" ? { userIds: [], remove: false } : { memberships: [] };
                assert.deepEqual(body, { ...empty, userGroups: { contains: "CONTAINS", ids: [group.id], status: "ACTIVE" } });
            } else assert.doesNotMatch(JSON.stringify(body ?? {}), /email|membership|userIds|assignee|teamManagers/i);
            const row = { role, operationId: op.operationId, action: op.name, ...label };
            rows.push(row);
            const reply = (value, status = 200) => {
                row.status = status;
                return status === 204 ? new Response(null, { status }) : Response.json(value, { status });
            };
            if (op.name === "users.list") return reply(users);
            const store = stores[resource];
            assert.ok(store);
            const [, targetId, , fieldId] = url.pathname.slice(endpoint.length).split("/");
            const probe = row.case === "crud-attempt";
            if (probe && role !== "owner" && request.method !== "GET" &&
                !["clients.create", "tags.create", "projects.createFromTemplate"].includes(op.name)) {
                return reply({ code: 403, message: "Synthetic refusal" }, 403);
            }
            if (method === "list" || method === "listForWorkspace" || method === "listForProject") {
                if (scoped && method === "listForProject") {
                    assert.equal(role, "owner");
                    assert.ok(stores.projects.has(targetId));
                    return reply([...store.values()].filter((item) => item.link === targetId));
                }
                if (scoped === "filtered" && method === "listForWorkspace" && !url.searchParams.has("status")) return reply([]);
                const name = url.searchParams.get("name") ?? "";
                const archived = url.searchParams.get("archived");
                return reply([...store.values()].filter((x) => x.name.includes(name) &&
                    (archived == null || String(x.archived) === archived)));
            }
            if (["create", "createFromTemplate", "createForWorkspace"].includes(method)) {
                const record = { id: id(), workspaceId, ...body };
                if (resource === "timeEntries") record.userId = users[index].id;
                else assert.ok(record.name.startsWith(prefix));
                if (resource === "projects") {
                    if (method === "createFromTemplate") assert.equal(store.get(body.templateProjectId).template, true);
                    Object.assign(record, { public: body.isPublic, archived: false, template: false,
                        memberships: [{ userId: users[linked ? 1 : 0].id, membershipStatus: "ACTIVE" }] });
                }
                if (resource === "customFields") {
                    assert.equal(record.required, false);
                    assert.equal(record.entityType, "TIMEENTRY");
                    assert.equal(record.type, "TXT");
                    if (scoped) {
                        assert.equal(record.status, "INACTIVE");
                        assert.equal(role, "owner");
                        if (scoped === "refuse-create") return reply({ code: 501, message: "Inactive private fixture" }, 400);
                        if (scoped === "reused") return reply({ ...record, id: unrelated.id }, 201);
                        if (scoped === "normalized") record.status = "VISIBLE";
                    }
                }
                if (resource === "userGroups") record.userIds = populated ? [users[0].id] : [];
                if (resource === "tags" || resource === "clients") record.archived = false;
                store.set(record.id, record);
                return reply(record, 201);
            }
            const target = store.get(fieldId ?? targetId);
            assert.ok(target, "an update or delete must reference a record made during this run");
            if (resource === "customFields") assert.notEqual(target.id, unrelated.id);
            if (probe && ["tags", "clients"].includes(resource)) assert.equal(row.entity.archived, target.archived);
            if (resource === "userGroups") assert.equal(target.userIds.length, 0);
            if (["setMembers", "updateMemberships"].includes(method)) {
                target.memberships.push({ userId: body.userGroups.ids[0], membershipStatus: "ACTIVE" });
                return reply(target);
            }
            if (op.name === "projects.get" && unavailable.length) {
                const status = unavailable.shift();
                return reply({ code: status === 400 ? 501 : status }, status);
            }
            if (method === "get") return reply(target);
            if (method === "updateTemplate") {
                if (probe) assert.equal(target.template, row.entity.template);
                target.template = body.isTemplate;
                return reply(target);
            }
            if (["updateForProject", "removeFromProject"].includes(method)) {
                assert.ok(stores.projects.has(targetId));
                if (scoped) {
                    assert.equal(target.status, "INACTIVE");
                    if (method === "updateForProject") {
                        assert.equal(role, "owner");
                        assert.deepEqual(body, { status: "VISIBLE", defaultValue: target.name + "-sample" });
                        if (scoped === "refuse-patch") return reply({ code: 501, message: "Invisible private fixture" }, 400);
                        target.link = targetId;
                        target.projectDefaultValues = [{
                            projectId: scoped === "foreign" ? id() : targetId,
                            status: scoped === "hidden" ? "INVISIBLE" : "VISIBLE",
                            value: scoped === "wrong-value" ? "private" : body.defaultValue,
                        }];
                    } else {
                        assert.equal(target.link, targetId);
                        assert.equal(target.projectDefaultValues.length, 1);
                        if (scoped === "refuse-remove") return reply({ code: 501, message: "Private value, all projects" }, 400);
                        if (scoped !== "silent") {
                            delete target.link;
                            target.projectDefaultValues = [];
                        }
                        if (scoped === "drift") return reply({ code: 501, message: "private" }, 400);
                    }
                    return reply(target);
                }
                if (method === "removeFromProject") assert.equal(target.link, targetId);
                target.link = method === "updateForProject" ? targetId : undefined;
                if (body?.defaultValue) target.projectDefaultValues = [{ projectId: targetId, value: body.defaultValue }];
                return reply(target);
            }
            if (method === "update" || method === "updateForWorkspace") {
                if (probe) assert.notEqual(target.name, body.name);
                return reply(Object.assign(target, body));
            }
            assert.ok(method === "delete" || method === "deleteForWorkspace");
            if ((resource === "clients" || resource === "projects") && !target.archived) {
                return reply({ code: 501, message: "Synthetic refusal" }, 400);
            }
            if (resource === "projects") assert.equal(target.template, false);
            if (!(leak && resource === "customFields")) store.delete(target.id);
            return reply(null, 204);
        },
    })]));
    const ctx = {
        clients, workspaceId, prefix, workspace: { workspaceSettings: {
            lockTimeEntries: null, automaticLock: null, forceProjects: false, forceTasks: false, forceTags: false,
        } },
        calls: () => rows.length, last: () => rows.at(-1),
        mark: (name, extra = {}) => { label = { case: name, ...extra }; },
    };
    return { ctx, rows, stores, unrelated };
}

for (const mode of ["named", "fields", "project-fields", "project-override", "templates", "memberships"]) {
    test(mode + " verifies all four roles and removes fixtures after accepted and refused requests", async () => {
        const { ctx, rows, stores } = sandbox();
        const result = await probeCrud(ctx, mode);
        assert.equal(result.probes, mode === "named" ? 72 : mode === "memberships" ? 8 : 12);
        assert.ok(result.forbidden > 0);
        const measured = rows.filter((row) => row.case === "probe");
        assert.equal(result.probes, measured.length);
        for (const action of new Set(measured.map((r) => r.action))) {
            assert.equal(new Set(measured.filter((r) => r.action === action).map((r) => r.role)).size, 4);
        }
        for (const store of Object.values(stores)) assert.equal(store.size, 0);
    });
}

test("refuses to change a populated group or use a project with unexpected members", async () => {
    for (const mode of ["named", "templates"]) {
        const { ctx, rows } = sandbox({ populated: true, linked: true });
        await assert.rejects(probeCrud(ctx, mode), /group_not_confirmed_empty|unexpected_project_assignment/);
        assert.ok(!rows.some((row) => [
            "userGroups.update", "userGroups.delete", "projects.createFromTemplate", "projects.update", "projects.delete",
        ].includes(row.action)));
        assert.ok(!rows.some((row) => row.case === "probe"));
    }
});

test("withholds observations if deletion appears to succeed but a fixture survives", async () => {
    const { ctx, rows } = sandbox({ leak: true });
    await assert.rejects(probeCrud(ctx, "fields"), /cleanup_unconfirmed/);
    assert.ok(!rows.some((row) => row.case === "probe"));
});

test("stops before fixture creation on a role mismatch and cleans up identity time", async () => {
    const { ctx, stores } = sandbox({ badRole: true });
    await assert.rejects(probeCrud(ctx, "named"), /incorrect_role_assignment/);
    for (const store of Object.values(stores)) assert.equal(store.size, 0);
});

for (const scoped of ["accepted", "refuse-remove"]) {
    test("an inactive field with an explicit visible project override is verified before and after " + scoped, async () => {
        const { ctx, rows, stores, unrelated } = sandbox({ scoped });
        assert.deepEqual(await probeCrud(ctx, "scoped-project-field"), {
            probes: 4, accepted: scoped === "accepted" ? 1 : 0, forbidden: 3, cleanup: true,
        });
        for (const role of roleNames) {
            const row = rows.find((item) => item.role === role && item.case === "probe");
            assert.equal(row.action, "customFields.removeFromProject");
            assert.deepEqual(row.entity, { archived: false, visibility: "public", managed: role === "owner",
                requiredCustomField: false, fieldTarget: "TIMEENTRY", fieldType: "TXT", fieldOverride: true, fieldStatus: "INACTIVE" });
            const position = rows.indexOf(row);
            assert.equal(rows[position - 1].observed, "visible-project-default-confirmed");
            const cleanup = rows.findIndex((item, i) => i > position && item.case === "cleanup-inactive-field");
            const check = rows.slice(position + 1, cleanup).findLast((item) => item.case === "project-field-list");
            assert.equal(check.observed, row.status === 200 ? "no-project-override" : "visible-project-default-confirmed");
            if (row.status === 400) assert.equal(row.observed, "field-validation-all-projects");
        }
        assert.doesNotMatch(JSON.stringify(rows), /private|sample/i);
        assert.deepEqual([...stores.customFields.values()], [unrelated]);
        assert.equal(stores.projects.size, 0);
    });
}

test("a refused or normalized inactive field never substitutes a visible control", async () => {
    for (const scoped of ["refuse-create", "normalized", "refuse-patch", "hidden", "wrong-value", "reused"]) {
        const { ctx, rows, stores, unrelated } = sandbox({ scoped });
        await assert.rejects(probeCrud(ctx, "scoped-project-field"));
        assert.ok(rows.every((row) => row.action !== "customFields.removeFromProject" && row.case !== "probe"));
        if (scoped === "refuse-create") assert.ok(rows.some((row) => row.observed === "field-validation-inactive"));
        if (scoped === "refuse-patch") assert.ok(rows.some((row) => row.observed === "field-validation-visibility"));
        assert.deepEqual([...stores.customFields.values()], [unrelated]);
        assert.equal(stores.projects.size, 0);
    }
});

test("a field linked to another project is never removed or deleted as cleanup", async () => {
    const { ctx, rows, stores, unrelated } = sandbox({ scoped: "foreign" });
    await assert.rejects(probeCrud(ctx, "scoped-project-field"), /unexpected_field_assignment/);
    assert.ok(rows.every((row) => !["customFields.deleteForWorkspace", "customFields.removeFromProject"].includes(row.action)));
    assert.equal(stores.customFields.size, 2);
    assert.equal(stores.customFields.get(unrelated.id), unrelated);
});

test("a DELETE result contradicted by a fresh project read cannot establish permission", async () => {
    for (const scoped of ["silent", "drift"]) {
        const { ctx, rows, stores, unrelated } = sandbox({ scoped });
        await assert.rejects(probeCrud(ctx, "scoped-project-field"), /project_field_absence_unconfirmed|visible_override_unconfirmed/);
        assert.ok(rows.every((row) => row.case !== "probe"));
        if (scoped === "drift") assert.ok(rows.some((row) => row.observed === "field-validation-other"));
        assert.deepEqual([...stores.customFields.values()], [unrelated]);
    }
});

test("explicit INACTIVE reads find a field hidden from default lists and detect a failed cleanup", async () => {
    const { ctx, stores, unrelated } = sandbox({ scoped: "filtered" });
    assert.equal((await probeCrud(ctx, "scoped-project-field")).probes, 4);
    assert.deepEqual([...stores.customFields.values()], [unrelated]);
    const stale = sandbox({ scoped: "filtered", leak: true });
    await assert.rejects(probeCrud(stale.ctx, "scoped-project-field"), /cleanup_unconfirmed/);
    assert.ok(stale.rows.every((row) => row.case !== "probe"));
});

test("a delayed field source can be checked again without repeating any measured action", async () => {
    const { ctx, rows, stores } = sandbox({ scoped: "accepted", unavailable: [404, 400] });
    const result = await probeCrud(ctx, "scoped-project-field");
    assert.equal(result.probes, 4);
    assert.equal(stores.projects.size, 0);
    assert.equal(rows.filter(row => row.action === "projects.create").length, 4);
    assert.equal(rows.filter(row => row.case === "probe").length, 4);
    assert.deepEqual(rows.filter(row => row.case === "verify-field-project").slice(0, 3).map(row => row.status), [404, 400, 200]);
});

test("a denied source check aborts field setup without a retry", async () => {
    const { ctx, rows, stores } = sandbox({ scoped: "accepted", unavailable: [403] });
    await assert.rejects(probeCrud(ctx, "scoped-project-field"));
    assert.equal(stores.projects.size, 0);
    assert.equal(rows.filter(row => row.case === "verify-field-project").length, 1);
    assert.equal(rows.filter(row => row.case === "probe").length, 0);
});
