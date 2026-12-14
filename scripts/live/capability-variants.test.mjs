import assert from "node:assert/strict";
import { test } from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { validateSweep } from "./capability-validation.mjs";
import { probeVariants, validateVariants } from "./capability-variants.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

// Real serialization, guard and projection. The only transport is this
// in-memory workspace, with an initially empty USER field inventory.
function sandbox(mode) {
    let serial = 0, guard, marker, field;
    const id = () => (++serial).toString(16).padStart(24, "f");
    const workspaceId = id();
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const settings = { forceTasks: true, forceProjects: true, forceTags: true };
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: settings };
    const prefix = "zz-sdk-test-20261213000000000-";
    const project = projectEvidence(workspaceId, { reports: true });
    const values = new Map();
    const rows = [];
    const run = { feature: mode === "measure" ? "capabilities" : "capabilities-validation", rows, settings: { mixed: settings } };

    const send = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, project.path);
        const dataSent = await scopedRequestBody(request, workspaceId);
        if (mode === "builtin" && op.name === "memberProfiles.update") dataSent.weekStart = "TUESDAY";
        guard?.({ role, op, dataSent, url: new URL(url) });
        const row = { ...marker, role, operationId: op.operationId, method: op.method,
            request: { path, query: project.query(url.searchParams), body: project.clean(dataSent) },
            plan: "TRIAL", region: "global", tokenType: "apiKey", settings: "mixed" };
        rows.push(row);
        const reply = (data, status = 200) => {
            row.status = status;
            row.response = project.clean(data);
            return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
        };
        if (op.name === "workspaces.get") return reply(workspace);
        if (op.name.startsWith("entityChangesExperimental.")) {
            assert.equal(op.method, "GET");
            if (mode === "history" && marker.case === "changes-attempt") return reply([{ name: "zz-sdk-test-sensitive" }]);
            return role === "owner" ? reply([]) : reply({ code: 501 }, 403);
        }
        if (op.name === "webhooks.list") {
            const hooks = mode === "listener" ? [{ id: id(), workspaceId, webhookEvent: "NEW_TAG" }] : [];
            return reply({ webhooks: hooks, workspaceWebhookCount: hooks.length });
        }
        if (op.name.startsWith("customFields.")) {
            assert.equal(role, "owner");
            if (op.name === "customFields.listForWorkspace") {
                assert.equal(url.searchParams.get("entity-type"), "USER");
                return reply(field ? [field] : []);
            }
            if (op.name === "customFields.createForWorkspace") {
                assert.equal(field, undefined);
                assert.deepEqual(dataSent, { name: prefix + "profile-admin", type: "TXT", entityType: "USER",
                    required: false, status: "VISIBLE", onlyAdminCanEdit: true });
                field = { ...dataSent, id: id(), workspaceId };
                return reply(field, 201);
            }
            assert.equal(op.name, "customFields.deleteForWorkspace");
            assert.ok(url.pathname.endsWith("/" + field.id));
            field = undefined;
            values.clear();
            return reply(null, 204);
        }
        const segments = url.pathname.split("/");
        const put = op.name === "users.updateUserCustomFieldValue";
        const userId = segments.at(put ? -4 : -1);
        assert.ok(Object.values(ids).includes(userId));
        if (op.name === "memberProfiles.get") {
            return reply({ userId, workspaceId, name: "zz-sdk-test-sensitive", weekStart: "SUNDAY",
                userCustomFieldValues: values.has(userId) ? [{ customFieldId: field.id, value: values.get(userId) }] : [] });
        }
        const item = put ? { customFieldId: segments.at(-2), ...dataSent } : dataSent.userCustomFields[0];
        assert.equal(item.customFieldId, field.id);
        assert.ok(item.value.startsWith(prefix));
        if (!put) {
            assert.equal(op.name, "memberProfiles.update");
            assert.deepEqual(dataSent, { userCustomFields: [item] });
        }
        if (role !== "owner") return reply({ code: 501 }, 403);
        values.set(userId, item.value);
        return reply({}, put ? 201 : 200);
    });
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { workspaceId, workspace, ids, users, clients, prefix, project: project.clean,
        observations: () => structuredClone(run), last: () => rows.at(-1), calls: () => rows.length,
        mark(label, extra) { marker = { case: label, ...extra }; }, setGuard(check) { guard = check; } };
    async function execute() {
        ctx.mark("probe", { entity: { changes: "PROJECTS" } });
        for (const role of roleNames) for (const method of ["listCreated", "listUpdated", "listDeleted"]) {
            try {
                await clients[role].workspace(workspaceId).entityChangesExperimental[method]({
                    start: "2026-12-08T03:17:00Z", end: "2026-12-08T03:18:00Z", type: ["PROJECTS"], limit: "1",
                });
            } catch (error) {
                if (error.statusCode !== 403) throw error;
            }
        }
        if (mode === "partial") rows.pop();
        return probeVariants(ctx);
    }
    return { run, execute, clean: () => !guard && !field && !values.size };
}

test("the held-out panel completes the history matrix and checks the admin-only field without touching built-ins", async () => {
    const { run, execute, clean } = sandbox();
    assert.deepEqual(await execute(), { history: 228, adminFields: 16 });
    assert.equal(run.rows.length, 12 + 290);
    assert.ok(clean());
    assert.doesNotMatch(JSON.stringify(run), /f{22}|zz-sdk-test-sensitive|weekStart/);
    const score = validateSweep(run, true, (_, { role }) => ({ status: role === "owner" ? "supported" : "restricted" }));
    assert.deepEqual(score, { probes: 244, actions: 5, pairs: 20, predicted: 244, supported: 61, restricted: 183, actorChecks: 0, mismatches: [] });
    const reversed = run.rows.find((r) => r.entity?.changes?.[0] === "TAGS");
    reversed.request.query.type.reverse();
    assert.throws(() => validateVariants(run), /unconfirmed_variant_history/);
    reversed.request.query.type.reverse();
    const query = reversed.request.query;
    reversed.request.query = { ...query, limit: "2" };
    assert.throws(() => validateVariants(run), /unconfirmed_variant_history/);
    reversed.request.query = query;
    for (const role of ["owner", "member"]) {
        const index = run.rows.findIndex((r) => r.case === "probe" && r.role === role && r.entity.onlyAdminCanEdit);
        const read = run.rows[index + 1];
        const values = read.response.userCustomFieldValues;
        read.response.userCustomFieldValues = [{ ...values[0], value: "zz-sdk-test-unexpected" }];
        assert.throws(() => validateVariants(run), /unconfirmed_variant_profile_field/);
        read.response.userCustomFieldValues = values;
    }
    delete run.rows.find((r) => r.case === "probe" && r.entity.onlyAdminCanEdit).observed;
    assert.throws(() => validateVariants(run), /unconfirmed_variant_profile_field/);
});

test("measurement runs, missing core controls, unexpected history and listeners block profile writes", async () => {
    for (const mode of ["measure", "partial", "history", "listener"]) {
        const { run, execute, clean } = sandbox(mode);
        await assert.rejects(execute(), /expected_held_out_capture|missing_variant_history|unexpected_change_records|nonempty_hook_inventory/);
        assert.ok(clean());
        assert.ok(run.rows.every((row) => row.method === "GET"));
        assert.doesNotMatch(JSON.stringify(run), /zz-sdk-test-sensitive/);
    }
});

test("a modified profile payload is stopped before transmission and the fresh field is removed", async () => {
    const { run, execute, clean } = sandbox("builtin");
    await assert.rejects(execute());
    assert.ok(clean());
    assert.ok(run.rows.every((row) => row.operationId !== "updateMemberProfile"));
    assert.equal(run.rows.filter((row) => row.operationId === "deleteWorkspaceCustomField").length, 1);
});
