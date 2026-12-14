import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";

import { confirmedEntityRefusal, probeEntities } from "./capability-entities.mjs";
import { createProbe } from "./capability-sweep.mjs";
import { measurementContext } from "./capability-validation.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

// Exercise the SDK and workspace transport entirely in memory. An unexpected
// id, actor, recipient, crossed project or pre-existing target fails the test.
function sandbox(fault) {
    let serial = 0, marker;
    const id = () => (++serial).toString(16).padStart(24, "f");
    const workspaceId = id();
    const prefix = "zz-sdk-test-20261214000000000-";
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const projection = projectEvidence(workspaceId);
    const rows = [];
    const settings = { lockTimeEntries: "2026-12-10T08:00:00Z", forceDescription: true };
    const fixtures = new Map(), before = [{ case: "workspace", settings: "held-out" }];
    const guard = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, projection.path);
        const body = await scopedRequestBody(request, workspaceId);
        assert.doesNotMatch(JSON.stringify(body ?? {}), /email|recipient|users|memberships|notify|payment|assignee/i);
        const row = { ...marker, action: op.name, operationId: op.operationId, role, settings: "held-out",
            region: "global", plan: "TRIAL", tokenType: "apiKey", request: { path, body: projection.clean(body) } };
        rows.push(row);
        const reply = (value, status = 200) => {
            row.status = status;
            row.response = projection.clean(value);
            if (status === 400) row.code = value.code;
            return Response.json(value, { status });
        };
        const [resource, method] = op.name.split(".");
        const parts = url.pathname.split("/");
        const target = fixtures.get(resource === "tasks" ? parts[8] : parts[6]);
        const project = fixtures.get(parts[6]);
        const deny = () => reply({ code: 501 }, 403);
        const invalid = () => reply({ code: 501 }, 400);
        const create = (value) => {
            const record = { id: id(), workspaceId, ...value, resource };
            fixtures.set(record.id, record);
            return reply(record, 201);
        };
        if (op.name === "projects.create") {
            assert.equal(role, "owner");
            assert.ok(body.name.startsWith(prefix));
            assert.equal(fixtures.size, 0);
            const actor = fault === "member" ? ids.member : ids.owner;
            return create({ name: body.name, archived: false, public: body.isPublic, template: false,
                memberships: body.isPublic ? [] : [{ userId: actor, membershipStatus: "ACTIVE" }] });
        }
        if (op.name === "timeEntries.create") {
            const parent = fixtures.get(body.projectId), task = fixtures.get(body.taskId);
            assert.equal(parent.resource, "projects");
            if (body.taskId) assert.equal(task.projectId, parent.id);
            assert.equal(Date.parse(body.end) - Date.parse(body.start), 60000);
            assert.ok(Date.parse(body.start) > Date.parse(settings.lockTimeEntries));
            assert.ok(body.description.startsWith(prefix));
            if (role !== "owner" && (!parent.public || parent.archived || task?.status === "DONE")) return invalid();
            return create({ ...body, userId: ids[role], isLocked: fault === "locked", timeInterval: {
                start: body.start, end: body.end,
            } });
        }
        if (op.name === "customFields.listForProject") {
            assert.equal(project.resource, "projects");
            return reply([]);
        }
        if (resource === "tasks") {
            assert.equal(project.resource, "projects");
            if (role !== "owner" && (!project.public || method.endsWith("Rate") || method === "delete")) return deny();
            if (method === "list") return reply([...fixtures.values()].filter((f) => f.projectId === project.id));
            if (method === "create") return create({ ...body, projectId: project.id,
                status: fault === "initially-active" ? "ACTIVE" : body.status ?? "ACTIVE" });
            assert.equal(target.projectId, project.id);
            if (method === "delete" && target.status === "ACTIVE") return invalid();
            if (method.endsWith("Rate")) return reply(target);
        }
        if (["tags", "clients"].includes(resource) && method === "create") {
            assert.equal(role, "owner");
            assert.ok(body.name.startsWith(prefix));
            if (fault === "foreign-id") return reply({ ...body, id: ids.member, workspaceId, archived: false }, 201);
            return create({ ...body, archived: false });
        }
        assert.equal(target.resource, resource);
        if (fault === "delayed" && op.name === "projects.get" && rows.filter((r) => r.action === op.name).length === 1) {
            return invalid();
        }
        if (op.name === "clients.get" && role === "owner") {
            if (fault === "client-delay" && rows.filter(r => r.action === op.name).length === 1) return invalid();
            if (fault === "changed-client") return reply({ ...target, name: "unrelated" });
        }
        if (op.name === "clients.update" && fault === "client-archive") return invalid();
        if (method === "get") return reply(target);
        if (role !== "owner" && resource !== "tasks") return deny();
        if (method === "delete") {
            if (["projects", "clients"].includes(resource) && !target.archived) return invalid();
            if (resource === "projects") {
                assert.equal(target.template, false);
                for (const item of fixtures.values()) if (item.projectId === target.id) {
                    assert.equal(item.resource, "tasks");
                    fixtures.delete(item.id);
                }
            }
            assert.ok(fixtures.delete(target.id));
            return reply(target);
        }
        if (method === "updateTemplate") target.template = body.isTemplate;
        if (method === "update") Object.assign(target, body);
        return reply(target);
    });
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: guard(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = {
        clients, ids, users, workspaceId, prefix,
        workspace: { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: settings },
        calls: () => rows.length, last: () => rows.at(-1),
        mark(name, extra) { marker = { case: name, ...extra }; },
        observations: () => ({ feature: fault === "compilation" ? "capabilities" : "capabilities-validation",
            rows: before, settings: { "held-out": settings } }),
    };
    ctx.probe = createProbe(ctx);
    return { before, ctx, rows, fixtures, probes: () => rows.filter((r) => r.case === "probe"),
        run: (choose = () => true) => probeEntities(ctx, (action, context) => ({
            status: choose(action, context) ? "supported" : "unknown",
        })) };
}

test("held-out projects cover both visibilities, archive states and both task states for every role", async () => {
    const { run, probes, fixtures } = sandbox("initially-active");
    await run();
    assert.equal(fixtures.size, 0);
    for (const role of roleNames) {
        const rows = probes().filter((r) => r.role === role);
        for (const action of ["projects.get", "projects.delete", "tasks.create", "customFields.listForProject"]) {
            assert.equal(rows.filter((r) => r.action === action).length, 4, action);
        }
        assert.equal(rows.filter((r) => r.action === "timeEntries.create").length, 12);
        assert.ok(rows.filter((r) => r.entity.visibility === "private").every((r) =>
            r.entity.projectMember === (role === "owner")));
        for (const action of ["tasks.get", "tasks.update", "tasks.updateBillableRate", "tasks.updateCostRate", "tasks.delete"]) {
            for (const taskStatus of ["ACTIVE", "DONE"]) {
                assert.equal(rows.filter((r) => r.action === action && r.entity.taskStatus === taskStatus).length, 4, action);
            }
        }
        assert.ok(rows.some((r) => r.action === "projects.updateTemplate" && r.entity.template));
        assert.ok(rows.some((r) => r.action === "tags.get" && r.entity.archived));
        assert.ok(rows.some((r) => r.action === "clients.update" && r.entity.archived));
    }
});

test("unknown and already measured contexts do not allocate fixtures", async () => {
    const { before, rows, run, probes, fixtures } = sandbox();
    before.push({ case: "probe", role: "member", operationId: operations().get("tags.get").operationId,
        settings: "held-out", entity: { archived: true } });
    await run((action, { role }) => action === "tags.get" && role === "member");
    assert.equal(rows.length, 0);
    await run((action, { role }) => action === "tags.get" && role !== "owner");
    assert.deepEqual(probes().map((r) => r.role).sort(), ["project_manager", "team_manager"]);
    assert.equal(fixtures.size, 0);
});

test("required descriptions select the same public entry for planning, scoring and duplicate suppression", async () => {
    const { ctx, before, rows, run, probes, fixtures } = sandbox();
    let planned;
    const choose = (action, { role, entity }) => {
        if (action !== "timeEntries.create" || role !== "owner" || entity.visibility !== "public" ||
            entity.archived || entity.taskStatus || entity.description !== true) return false;
        planned = entity;
        return true;
    };
    await run(choose);
    assert.equal(probes().length, 1);
    const row = probes()[0];
    assert.deepEqual(measurementContext({ ...ctx.observations(), rows }, row).context.entity, planned);
    before.push(row);
    const count = rows.length;
    await run(choose);
    assert.equal(rows.length, count);
    assert.equal(fixtures.size, 0);
});

test("a rejected deletion needs the successful alternate state on this actor and target", async () => {
    const { run, probes, fixtures } = sandbox();
    await run((action, { role, entity }) => role === "owner" &&
        (action === "tasks.delete" ? entity.taskStatus === "ACTIVE" :
            ["clients.delete", "projects.delete"].includes(action) && !entity.archived));
    assert.equal(fixtures.size, 0);
    const rows = probes();
    for (const action of ["tasks.delete", "clients.delete", "projects.delete"]) {
        const row = rows.find((r) => r.action === action && r.status === 400);
        assert.equal(confirmedEntityRefusal(action, row, rows), true);
        assert.equal(confirmedEntityRefusal(action, row, rows.map((r) => ({ ...r, role: "member" }))), false);
        assert.equal(confirmedEntityRefusal(action, row, rows.map((r) => ({ ...r, settings: "other" }))), false);
        assert.equal(confirmedEntityRefusal(action, row, rows.map((r) => ({ ...r, request: { path: "elsewhere" } }))), false);
        assert.equal(confirmedEntityRefusal(action, { ...row, code: 500 }, rows), false);
    }
});

test("entry refusal needs the owner's success on the target and the actor's active public control", async () => {
    const { run, probes, fixtures } = sandbox();
    const action = "timeEntries.create";
    await run((name, { role, entity }) => name === action && role === "member" &&
        entity.visibility === "private" && entity.archived && entity.taskStatus === "DONE");
    assert.equal(fixtures.size, 0);
    const rows = probes();
    const refused = rows.find((row) => row.status === 400);
    assert.equal(rows.length, 3);
    assert.equal(confirmedEntityRefusal(action, refused, rows), true);
    for (const positive of rows.filter((r) => r.status === 201)) {
        assert.equal(confirmedEntityRefusal(action, refused, rows.filter((r) => r !== positive)), false);
    }
    const changed = structuredClone(rows);
    changed.find((r) => r.role === "owner").request.body.projectId = "a".repeat(24);
    assert.equal(confirmedEntityRefusal(action, refused, changed), false);
    assert.equal(confirmedEntityRefusal(action, { ...refused, role: "owner" }, rows), false);
});

test("no compilation, unverified actor, foreign target or changed membership can trigger a measurement", async () => {
    for (const fault of ["compilation", "roster", "foreign-id", "member"]) {
        const { ctx, run, probes, rows } = sandbox(fault);
        if (fault === "roster") ctx.ids.member = ctx.ids.owner;
        await assert.rejects(run((action, { entity }) => action === "tags.get" ||
            (fault === "member" && action === "projects.get" && entity.visibility === "private")),
        /invalid_entity_batch|unconfirmed_entity_id|unexpected_memberships/);
        assert.equal(probes().length, 0);
        assert.equal(rows.some((r) => r.action.endsWith(".delete")), false);
    }
});

test("an unexpected lock stops measurement and still removes the confirmed synthetic entry", async () => {
    const { run, fixtures } = sandbox("locked");
    await assert.rejects(run((action) => action === "timeEntries.create"), /unexpected_entity_entry/);
    assert.equal(fixtures.size, 0);
});

test("the owner's first read may lag a create without repeating the write or the actor's measurement", async () => {
    const { rows, run, fixtures, probes } = sandbox("delayed");
    await run((action, { role, entity }) => action === "timeEntries.create" && role === "owner" &&
        entity.visibility === "public" && !entity.archived && !entity.taskStatus);
    assert.equal(rows.filter((r) => r.action === "projects.create").length, 1);
    assert.deepEqual(rows.filter((r) => r.action === "projects.get").slice(0, 2).map((r) => r.status), [400, 200]);
    assert.equal(probes().length, 1);
    assert.equal(fixtures.size, 0);
});

test("a linked team manager request carries the known grant without adding the grant to the HTTP body", async () => {
    const { ctx, rows, probes, run, fixtures } = sandbox();
    Object.assign(ctx.workspace.workspaceSettings, { onlyAdminsCreateTask: true, onlyAdminsCreateProject: true });
    const actions = ["clients.get", "projects.updateTemplate", "tasks.update"];
    const select = (action, { role, entity }) => role === "team_manager" && actions.includes(action) &&
        entity.teamManagerCreation === true && (entity.archived || entity.template);
    await assert.rejects(run(select), /missing_creation_control/);
    assert.equal(rows.length, 0);
    ctx.teamManagerCreation = true;
    await run(select);
    assert.deepEqual(new Set(probes().map(r => r.action)), new Set(actions));
    for (const row of probes()) {
        const { context } = measurementContext({ ...ctx.observations(), rows }, row);
        assert.equal(context.entity.teamManagerCreation, true);
        assert.equal(row.request.body?.teamManagerCreation, undefined);
    }
    assert.equal(fixtures.size, 0);
});

const memberClient = (action, { role, entity }) => action === "clients.delete" && role === "member" && !entity.archived;
test("a delayed client is readable before a member's single delete and the owner's archive", async () => {
    const { rows, run, fixtures, probes } = sandbox("client-delay");
    await run(memberClient);
    assert.deepEqual(rows.filter(row => row.action === "clients.get").map(row => row.status), [400, 200]);
    assert.equal(probes().filter(row => row.action === "clients.delete").length, 1);
    assert.equal(rows.filter(row => row.action === "clients.update").length, 1);
    assert.equal(fixtures.size, 0);
});

test("a different client or unconfirmed archive never triggers a blind cleanup write", async () => {
    for (const mode of ["changed-client", "client-archive"]) {
        const { run, rows } = sandbox(mode);
        await assert.rejects(run(memberClient));
        assert.equal(rows.filter(row => row.action === "clients.update").length, mode === "changed-client" ? 0 : 1);
        assert.ok(!rows.some(row => row.action === "clients.delete" && row.role === "owner"));
    }
});
