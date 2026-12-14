import assert from "node:assert/strict";
import test from "node:test";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { createBillableProbe } from "./elevation-billable.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

// Synthetic permission responses exercise the classifier. None of these fixtures
// establishes Clockify's behavior with the workspace switch enabled.
function sandbox({ adminsOnly = false, verify = false, mode = "", tamper, initial = false } = {}) {
    let counter = 0;
    const id = () => "abcdef" + String(++counter).padStart(18, "0");
    const workspaceId = id();
    const prefix = "zz-sdk-test-20261213072544001-";
    const settings = {
        onlyAdminsCanChangeBillableStatus: mode === "wrong-profile" ? !adminsOnly : adminsOnly,
        lockTimeEntries: null, automaticLock: null, forceProjects: false, forceTasks: false, forceTags: false,
        forceDescription: false, onlyAdminsSeeAllTimeEntries: false,
    };
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: settings };
    const actors = Object.fromEntries(roleNames.map((role) => [role, {
        id: id(), status: "ACTIVE", roles: role === "member" ? [] : [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }],
    }]));
    // A member chosen by array position would be wrong.
    const roster = [{ ...actors.member, id: id() }, ...Object.values(actors)];
    const preexisting = { id: id(), userId: actors.owner.id, description: mode === "collision" ? prefix + "billable-owner-start" : "prior" };
    const entries = new Map([[preexisting.id, structuredClone(preexisting)]]);
    const rows = [], predictions = [];
    const { execute, beforeRequest } = createBillableProbe({ adminsOnly, verify, initial });
    const projection = projectEvidence(workspaceId);
    let marker = { case: "workspace" }, stale;
    function clientFor(role) {
        const fetch = workspaceOnlyFetch(workspaceId, async (request) => {
            const { op, url, path } = elevationRoute(request, projection.path);
            const body = await scopedRequestBody(request, workspaceId);
            const wire = { role, op, url: new URL(url), dataSent: structuredClone(body) };
            if (op.name === "timeEntries.update") {
                tamper?.(wire);
                if (mode === "retry") beforeRequest(wire);
            }
            if (mode === "alter-delete" && op.name === "timeEntries.delete") {
                wire.url.pathname = wire.url.pathname.replace(/[^/]+$/, preexisting.id);
            }
            beforeRequest(wire);
            const row = {
                ...marker, role, operationId: op.operationId, action: op.name, method: request.method,
                request: { path, query: projection.query(url.searchParams), body: projection.clean(body) },
            };
            rows.push(row);
            const reply = (value, status = 200) => {
                row.status = status;
                row.response = projection.clean(value);
                return status === 204 ? new Response(null, { status }) : Response.json(value, { status });
            };
            const target = url.pathname.split("/").at(-1);
            if (!["timeEntries.create", "timeEntries.update"].includes(op.name)) assert.equal(role, "owner");
            switch (op.name) {
                case "workspaces.get":
                    if (mode === "drift" && row.case === "billable-settings") settings.onlyAdminsSeeAllTimeEntries = true;
                    return reply(workspace);
                case "webhooks.list": return reply({ webhooks: [], workspaceWebhookCount: mode === "hooks" ? 1 : 0 });
                case "customFields.listForWorkspace":
                    assert.equal(url.searchParams.get("entity-type"), "TIMEENTRY");
                    return reply([{ workspaceId, required: mode === "required" }]);
                case "users.list":
                    row.lastPage = mode !== "partial-roster";
                    return reply(roster);
                case "timeEntries.listForUser": {
                    const userId = url.pathname.split("/").at(-2);
                    const description = url.searchParams.get("description");
                    assert.ok(description.startsWith(prefix + "billable-"));
                    row.lastPage = mode !== "partial-check";
                    if (stale) {
                        const previous = stale;
                        stale = undefined;
                        return reply([previous]);
                    }
                    return reply([...entries.values()].filter((item) => item.userId === userId && item.description.includes(description)));
                }
                case "timeEntries.create": {
                    assert.equal(entries.size, 1);
                    assert.deepEqual(body, { description: prefix + "billable-" + role.replace("_", "-") + "-start",
                        billable: initial, start: initial ? "2026-11-17T10:00:00.000Z" : "2026-11-17T10:00:00Z",
                        end: initial ? "2026-11-17T10:01:00.000Z" : "2026-11-17T10:01:00Z" });
                    const entry = { id: id(), workspaceId, userId: actors[mode === "wrong-key" ? "member" : role].id,
                        description: body.description, billable: initial, isLocked: false, type: "REGULAR", projectId: null,
                        taskId: null, tagIds: null, timeInterval: { start: body.start, end: body.end, duration: "PT1M" } };
                    entries.set(entry.id, entry);
                    if (mode === "lost-create") throw new Error("lost_response");
                    return reply(entry, 201);
                }
                case "timeEntries.get": {
                    assert.notEqual(target, preexisting.id);
                    const entry = entries.get(target);
                    assert.ok(entry);
                    if (mode === "changed-start" && rows.at(-2).action === "timeEntries.create") {
                        return reply({ ...entry, billable: !initial });
                    }
                    if (mode === "wrong-read" && !rows.some((item) => item.action === "timeEntries.get" && item.status)) {
                        return reply({ ...entry, workspaceId: id() });
                    }
                    return reply(entry);
                }
                case "timeEntries.update": {
                    assert.notEqual(target, preexisting.id);
                    const entry = entries.get(target);
                    assert.equal(entry.userId, actors[role].id);
                    assert.equal(entry.billable, initial);
                    assert.equal(rows.at(-2).action, "timeEntries.get");
                    assert.equal(rows.at(-2).response.id, projection.clean(entry.id));
                    const toggle = body.billable !== initial;
                    assert.equal(row.entity.changesBillable, toggle);
                    assert.equal(row.entity.billable, initial);
                    assert.deepEqual(body, { description: prefix + "billable-" + role.replace("_", "-") +
                        (toggle ? "-change" : "-control"), start: "2026-11-17T10:00:00Z",
                        end: "2026-11-17T10:01:00Z", billable: body.billable,
                        ...(verify && { type: "REGULAR", customFields: [],
                            ...(toggle && role === "owner" && { tagIds: [] }) }) });
                    if (body.billable && mode === "ambiguous") return reply({ code: 501 }, 400);
                    if (body.billable && mode === "changed-refusal") {
                        entry.billable = true;
                        return reply({ code: 501 }, 403);
                    }
                    if (body.billable && adminsOnly && role !== "owner") return reply({ code: 501 }, 403);
                    entry.description = body.description;
                    if (role === "owner") entry.tagIds = [];
                    entry.billable = mode === "ignored" ? false : body.billable;
                    if (mode === "lost-update") throw new Error("lost_response");
                    if (mode === "wrong-result") return reply({ ...entry, billable: !entry.billable });
                    return reply(entry);
                }
                case "timeEntries.delete":
                    assert.notEqual(target, preexisting.id);
                    if (mode === "delayed-cleanup" && entries.get(target).userId === actors.team_manager.id) stale = entries.get(target);
                    if (mode !== "retained") assert.ok(entries.delete(target));
                    return reply(null, 204);
                default: assert.fail("unexpected operation");
            }
        });
        const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, maxRetries: 0, fetch });
        const ws = client.workspace(workspaceId);
        ws.can = (name, { entity }) => {
            assert.ok(verify);
            assert.equal(name, initial && entity.mode === "manual" ? "timeEntries.create" : "timeEntries.update");
            predictions.push(entity);
            if (mode === "mismatch") return { status: "unknown" };
            return { status: adminsOnly && entity.changesBillable && role !== "owner" ? "restricted" : "supported" };
        };
        return { workspace: (scope) => { assert.equal(scope, workspaceId); return ws; } };
    }
    const clients = Object.fromEntries(roleNames.map((role) => [role, clientFor(role)]));
    const run = async () => execute({
        workspaceId, prefix, clients, workspace: await clients.owner.workspace(workspaceId).workspaces.get(),
        project: (settings) => mode === "redacted" ? {} : projection.clean(settings),
        calls: () => rows.length, last: () => rows.at(-1), mark(name, extra) { marker = { case: name, ...extra }; },
    });
    function clean() {
        assert.deepEqual([...entries.values()], [preexisting]);
        assert.doesNotMatch(JSON.stringify(rows), /abcdef\d{18}|offline/);
    }
    return { run, rows, predictions, clean };
}

for (const adminsOnly of [false, true]) {
    test("compares each role's two confirmed edits on one fresh entry, switch " + adminsOnly, async () => {
        const { run, rows, clean } = sandbox({ adminsOnly });
        assert.deepEqual(await run(), {
            supported: adminsOnly ? 5 : 8, restricted: adminsOnly ? 3 : 0, unknown: 0, mismatches: 0,
        });
        assert.equal(rows.filter((row) => row.case === "probe").length, 8);
        for (const role of roleNames) {
            const fixture = rows.find((row) => row.role === role && row.action === "timeEntries.create").response;
            const edits = rows.filter((row) => row.case === "probe" && row.role === role);
            assert.deepEqual(edits.map((row) => row.entity), [false, true].map((changesBillable) => ({
                subject: "self", project: false, approved: false, locked: false, billable: false, changesBillable,
                ...(adminsOnly && role.endsWith("_manager") && { managerBillableEdit: false }),
            })));
            assert.ok(edits.every((row) => row.request.path.endsWith("/" + fixture.id)));
            assert.equal(edits[0].observed, "description-only-confirmed");
            assert.equal(edits[1].observed, adminsOnly && role !== "owner" ? "refused-unchanged" : "false-to-true-confirmed");
        }
        clean();
    });
}

test("a verified true creation precedes each retained true and true-to-false control", async () => {
    for (const verify of [false, true]) {
        const { run, clean, rows, predictions } = sandbox({ initial: true, verify });
        assert.deepEqual(await run(), { supported: 12, restricted: 0, unknown: 0, mismatches: 0 });
        assert.equal(predictions.length, verify ? 12 : 0);
        for (const role of roleNames) {
            const probes = rows.filter((row) => row.role === role && row.case === (verify ? "billable-verified" : "probe"));
            assert.deepEqual(probes.map((p) => p.request.body.billable), [true, true, false]);
            assert.deepEqual(probes.map((p) => p.observed), [
                "billable-create-confirmed", "description-only-confirmed", "true-to-false-confirmed",
            ]);
            assert.equal(probes[0].entity.mode, "manual");
            assert.ok(probes.every((row) => row.entity.billable === true));
        }
        clean();
    }
});

test("reject a different stored flag before allowing any comparison or edit", async () => {
    const { run, rows, clean } = sandbox({ initial: true, mode: "changed-start" });
    await assert.rejects(run(), /changed_billable_fixture/);
    assert.ok(!rows.some((r) => r.method === "PUT" || r.case === "probe"));
    clean();
    assert.throws(() => createBillableProbe({ initial: true, adminsOnly: true }));
});

test("verification checks eight predictions and never trains on the verification lane", async () => {
    const { run, rows, predictions, clean } = sandbox({ adminsOnly: true, verify: true });
    assert.equal((await run()).mismatches, 0);
    assert.equal(predictions.length, 8);
    assert.equal(rows.filter((row) => row.case === "billable-verified").length, 8);
    assert.ok(rows.every((row) => row.case !== "probe"));
    clean();
});

test("an ignored flag or generic validation error does not prove support or restriction", async () => {
    for (const mode of ["ignored", "ambiguous"]) {
        const { run, rows, clean } = sandbox({ mode });
        assert.deepEqual(await run(), { supported: 4, restricted: 0, unknown: 4, mismatches: 0 });
        assert.equal(rows.filter((row) => row.case === "billable-attempt" && row.entity.changesBillable).length, 4);
        clean();
    }
});

test("unexpected settings, partial reads, listeners and existing fixtures prevent all writes", async () => {
    for (const mode of ["wrong-profile", "redacted", "hooks", "partial-roster", "required", "partial-check", "collision"]) {
        const { run, rows, clean } = sandbox({ mode });
        await assert.rejects(run());
        assert.ok(rows.every((row) => row.method === "GET"));
        clean();
    }
});

test("only an exact actor, operation, path and body may consume the update grant", async () => {
    for (const tamper of [
        (wire) => { wire.role = "member"; },
        (wire) => { wire.url.pathname = wire.url.pathname.replace(/[^/]+$/, "1".repeat(24)); },
        (wire) => { wire.dataSent.billable = true; },
        (wire) => { wire.dataSent.projectId = "2".repeat(24); },
        (wire) => { wire.op = { ...wire.op, method: "DELETE" }; },
    ]) {
        const { run, rows, clean } = sandbox({ tamper });
        await assert.rejects(run(), /unexpected_billable_request/);
        assert.ok(rows.every((row) => row.method !== "PUT"));
        clean();
    }
});

test("lost writes, changed actors and inconsistent responses clean up without promoting observations", async () => {
    for (const mode of ["lost-create", "lost-update", "retry", "wrong-key", "wrong-read", "wrong-result",
        "changed-refusal", "drift", "mismatch"]) {
        const { run, rows, clean } = sandbox({ mode, verify: mode === "mismatch" });
        await assert.rejects(run());
        assert.ok(rows.every((row) => row.case !== "probe" && row.case !== "billable-verified"));
        if (mode.startsWith("lost-")) {
            assert.equal(rows.filter((row) => row.method === "POST").length, 1);
            assert.equal(rows.filter((row) => row.method === "PUT").length, mode === "lost-create" ? 0 : 1);
            assert.equal(rows.filter((row) => row.method === "DELETE").length, 1);
        }
        clean();
    }
});

test("a transient post-deletion result for the same billable entry needs only a fresh list", async () => {
    const { run, rows, clean } = sandbox({ mode: "delayed-cleanup" });
    assert.equal((await run()).unknown, 0);
    const removed = rows.filter(row => row.method === "DELETE");
    assert.equal(removed.length, 4);
    const after = rows.indexOf(removed[1]) + 1;
    assert.equal(rows[after].response.length, 1);
    assert.deepEqual(rows[after + 1].response, []);
    clean();
});

test("an altered or ineffective cleanup cannot produce a successful measurement", async () => {
    for (const mode of ["alter-delete", "retained"]) {
        const { run, rows } = sandbox({ mode });
        await assert.rejects(run(), mode === "retained" ? /billable_cleanup_failed/ : /unexpected_billable_request/);
        assert.ok(rows.every((row) => row.case !== "probe"));
        if (mode === "alter-delete") assert.ok(rows.every((row) => row.method !== "DELETE"));
    }
});
