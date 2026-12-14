import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { isEntryRestriction, probeEntries } from "./capability-entries.mjs";
import { createProbe } from "./capability-sweep.mjs";
import { isMeasurement, measurementContext } from "./capability-validation.mjs";
import { probeBillableStart } from "./elevation-billable.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

// The generated SDK and real transport guards use disposable local objects.
// No network connection or recorded evidence is produced by this fixture.
function sandbox({ lag, settings = {}, feature = "capabilities-validation", tamper, billable = {} } = {}) {
    let serial = 0, guard, observation;
    const id = () => (++serial).toString(16).padStart(24, "d");
    const workspaceId = id();
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], status: "ACTIVE", roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const workspaceSettings = { forceDescription: false, forceTags: false, forceTasks: false, forceProjects: false,
        lockTimeEntries: null, automaticLock: null, onlyAdminsCanChangeBillableStatus: false, invoicingEnabled: true,
        timeTrackingMode: "DEFAULT", ...settings };
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings };
    const projection = projectEvidence(workspaceId);
    const rows = [], entries = new Map(), links = new Map();
    function transport(role) {
        return workspaceOnlyFetch(workspaceId, async (request) => {
            const { op, url, path } = elevationRoute(request, projection.path);
            const body = await scopedRequestBody(request, workspaceId);
            const wire = { role, op, url: new URL(url), dataSent: structuredClone(body) };
            tamper?.(wire);
            guard?.(wire);
            const row = { ...observation, role, action: op.name, operationId: op.operationId, settings: "held-out",
                method: op.method, plan: "TRIAL", region: "global", tokenType: "apiKey",
                request: { path, query: projection.query(url.searchParams), body: projection.clean(body) }, lastPage: true };
            rows.push(row);
            function respond(data, status = 200) {
                row.status = status;
                row.response = projection.clean(data);
                if (status >= 400) row.response = { code: row.code = data.code };
                return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
            }
            function invalid(data) {
                if (data.taskId && !data.projectId) return respond({ code: 501, message: "Invalid request" }, 400);
                for (const [name, key, value] of [["Project", "forceProjects", data.projectId], ["Task", "forceTasks", data.taskId],
                    ["Tag", "forceTags", data.tagIds?.length], ["Description", "forceDescription", data.description]]) {
                    if (settings[key] && !value) return respond({ code: 501, message: name + " is required" }, 400);
                }
            }
            const pathParts = url.pathname.split("/");
            const target = pathParts.at(-1);
            const actor = ids[role];
            const userId = pathParts.at(-2);
            function create(data) {
                const entry = { ...data, id: id(), workspaceId, type: "REGULAR", isLocked: false };
                entries.set(entry.id, entry);
                return respond(entry, 201);
            }
            switch (op.name) {
                case "webhooks.list": return respond({ workspaceWebhookCount: 0, webhooks: [] });
                case "workspaces.get": return respond(workspace);
                case "users.list": return respond(users);
                case "customFields.listForWorkspace": return respond([]);
                case "projects.list":
                case "tasks.list":
                case "tags.list": return respond([]);
                case "projects.create":
                case "tags.create":
                case "tasks.create": {
                    const link = { id: id(), ...body, workspaceId, public: body.isPublic, archived: false, status: "ACTIVE",
                        duration: "PT0S", memberships: [], ...(op.name === "tasks.create" && { projectId: userId }) };
                    links.set(link.id, link);
                    return respond(link, 201);
                }
                case "projects.get":
                case "tasks.get":
                case "tags.get": return respond(links.get(target));
                case "tasks.update":
                case "projects.update": return respond(Object.assign(links.get(target), body));
                case "projects.delete":
                    assert.equal(links.get(target).archived, true);
                    for (const item of links.values()) if (item.projectId === target) links.delete(item.id);
                    assert.ok(links.delete(target));
                    return respond(null, 204);
                case "tasks.delete":
                case "tags.delete":
                    assert.ok(links.delete(target));
                    return respond(null, 204);
                case "timeEntries.listInProgress": return respond([]);
                case "timeEntries.get": {
                    const item = entries.get(target);
                    if (row.case === "linked-entry-confirm" && lag === "read") {
                        lag = undefined;
                        return respond({ ...item, description: item.description + "-original" });
                    }
                    return respond(item);
                }
                case "timeEntries.listForUser": {
                    const match = url.searchParams.get("description");
                    const active = url.searchParams.has("in-progress");
                    return respond([...entries.values()].filter((e) => e.userId === userId &&
                        (active ? !e.timeInterval.end : e.description?.startsWith(match))));
                }
                case "timeEntries.create":
                case "timeEntries.createForUser": {
                    const error = body.end && invalid(body);
                    if (error) return error;
                    if (body.billable && billable[role]) {
                        if (billable[role] === "refuse") return respond({ code: 501, message: "Billable is restricted" }, 400);
                        if (billable[role] === "generic") return respond({ code: 501, message: "Invalid input" }, 400);
                        if (billable[role] === "forbid") return respond({ code: 101 }, 403);
                        if (billable[role] === "rewrite") body.billable = false;
                    }
                    return create({ ...body, userId: op.name === "timeEntries.create" ? actor : userId,
                        billable: body.billable ?? false, timeInterval: { start: body.start, end: body.end ?? null } });
                }
                case "timeEntries.duplicate": {
                    const item = entries.get(userId);
                    if (lag === "duplicate" && item.description?.endsWith("-linked-owner")) {
                        return create({ ...item, description: item.description + "-original" });
                    }
                    return create(item);
                }
                case "timeEntries.updateForUser": {
                    const item = [...entries.values()].find((e) => e.userId === userId && !e.timeInterval.end);
                    const error = invalid(item);
                    if (error) return error;
                    item.timeInterval.end = body.end;
                    return respond(item);
                }
                case "timeEntries.startTimer":
                    assert.equal(body.length, 1);
                    assert.equal(entries.get(body[0].id).userId, userId);
                    return respond([Object.assign(entries.get(body[0].id), body[0])]);
                case "timeEntries.update": {
                    const entry = entries.get(target);
                    if (role === "member" && settings.onlyAdminsCanChangeBillableStatus &&
                        body.billable === true && !entry.billable) return respond({ code: 501, message: "Not permitted" }, 400);
                    return respond(Object.assign(entry, body));
                }
                case "timeEntries.markInvoiced":
                    assert.equal(body.timeEntryIds.length, 2);
                    return role === "owner" ? respond(null, 204) : respond({ code: 101 }, 403);
                case "timeEntries.deleteMany": {
                    const deleted = url.searchParams.getAll("time-entry-ids").map((key) => entries.get(key));
                    assert.equal(deleted.length, 2);
                    for (const item of deleted) {
                        assert.equal(item.userId, userId);
                        assert.ok(entries.delete(item.id));
                    }
                    return respond(deleted);
                }
                case "timeEntries.delete":
                    assert.ok(entries.delete(target));
                    return respond(null, 204);
                default: assert.fail("Unexpected request to " + op.name);
            }
        });
    }
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: transport(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { clients, workspaceId, workspace, ids, users, pause: async () => {}, project: projection.clean, managerBillableEdit: true,
        prefix: "zz-sdk-test-20261213090909000-", kiosk: false, observations: () => ({ feature, rows: structuredClone(rows) }),
        setGuard(fn) { guard = fn; }, mark(name, extra) { observation = { case: name, ...extra }; },
        calls: () => rows.length, last: () => rows.at(-1) };
    ctx.probe = createProbe(ctx);
    return { rows, run: () => probeEntries(ctx), starts: () => probeBillableStart(ctx), clean() {
        assert.equal(entries.size, 0);
        assert.equal(links.size, 0);
        assert.equal(guard, undefined);
        assert.doesNotMatch(JSON.stringify(rows), /d{18}/);
    } };
}

function recording(name) {
    const url = new URL("../../spec/evidence/cassettes/elevation/capabilities-" + name + ".json", import.meta.url);
    return JSON.parse(readFileSync(url, "utf8")).rows;
}

test("wait for the edited source and clean both copies if duplication still uses the old description", async () => {
    const staleRead = sandbox({ lag: "read" });
    await staleRead.run();
    staleRead.clean();
    const reads = staleRead.rows.filter(r => r.case === "linked-entry-confirm");
    assert.ok(reads[0].response.description.endsWith("-original"));
    assert.equal(reads[0].response.id, reads[1].response.id);
    assert.equal(reads[0].response.description, reads[1].response.description + "-original");
    const staleCopy = sandbox({ lag: "duplicate" });
    await assert.rejects(staleCopy.run(), /stale_public_duplicate/);
    staleCopy.clean();
});

test("held-out entry checks cover the recorded public, projectless, paired, billable and timer cases", async (t) => {
    const { rows, run, clean } = sandbox();
    await run();
    clean();
    const probes = rows.filter((r) => r.case === "probe");
    t.diagnostic(probes.length + " probes in " + rows.length + " calls");
    for (const file of ["baseline-20261213022839566", "verify-20261213022655692",
        "time-entries-20261213052308810", "time-timers-20261213052526416",
        "batch-20261213053738688", "billable-everyone-20261213080916569", "billable-from-true-20261213091252300",
        "project-timers-20261213065831388", "fields-baseline-20261213060435134"]) {
        const source = recording(file);
        // The first baseline archive also made the project private. No
        // subsequent row in that run is a public project control.
        const changed = source.findIndex((r) => r.operationId === "updateProject" && r.response?.public === false);
        const recorded = source.filter((r, i) => (changed < 0 || i < changed) &&
            ["probe", "settings-probe"].includes(r.case) && r.path.includes("time-entries") && r.method !== "GET");
        assert.ok(recorded.length);
        for (const { role, operationId, entity: original } of recorded) {
            const entity = { ...original };
            if (file.startsWith("fields-") || file.startsWith("baseline-")) {
                entity.mode = "manual";
                if (entity.project) entity.visibility = "public";
            }
            // Fully linked timers and the single-ID GET are covered in the
            // main sweep. Their setup calls are not scored twice.
            if (file.startsWith("project-timers") && entity.task && entity.tag && entity.mode !== "manual") continue;
            assert.ok(probes.some((r) => r.role === role && r.operationId === operationId && isDeepStrictEqual(r.entity, entity)),
                file + " " + role + " " + operationId + " " + JSON.stringify(entity));
        }
    }
});

test("required-description validation includes the original omissions and verified self and other timers", async () => {
    const settings = { forceDescription: true, forceProjects: false, forceTasks: false, forceTags: false };
    const { run, rows, clean } = sandbox({ settings });
    await run();
    clean();
    const capture = { rows, settings: { "held-out": settings } };
    const samples = rows.filter(isMeasurement).map((row) => measurementContext(capture, row));
    const original = recording("fields-description-20261213062321408").filter((row) => row.case === "settings-probe");
    assert.equal(original.length, 20);
    for (const { role, entity } of original) {
        const expected = { ...entity, mode: "manual", ...(entity.project && { visibility: "public" }) };
        assert.ok(samples.some(({ action, context }) => action === "timeEntries.create" && context.role === role &&
            isDeepStrictEqual(context.entity, expected)), role + " " + JSON.stringify(expected));
    }
    for (const role of roleNames) for (const subject of ["self", "other"]) {
        for (const method of ["createForUser", "update", "startTimer", "updateForUser"]) {
            assert.ok(samples.some(({ action, context }) => action === "timeEntries." + method && context.role === role &&
                context.entity.subject === subject && context.entity.description === true && context.entity.project === false),
            role + " " + subject + " " + method);
        }
    }
});

test("held-out refusal checks require an unchanged entry after a matching successful edit", async () => {
    const { run, rows, clean } = sandbox({ settings: { forceDescription: true, onlyAdminsCanChangeBillableStatus: true } });
    await run();
    clean();
    const refusal = rows.find((r) => r.case === "probe" && r.role === "member" && r.entity?.changesBillable && r.status === 400);
    assert.equal(isEntryRestriction(refusal, rows), true);
    for (const role of roleNames) {
        assert.ok(rows.some((r) => r.role === role && r.case === "probe" && r.observed === "billable-create-confirmed"));
        assert.ok(rows.some((r) => r.case === "probe" && r.role === role && r.entity.description === false &&
            r.entity.project === false && r.observed === "required-description"));
    }
    const at = rows.indexOf(refusal);
    rows[at + 1].response.billable = true;
    assert.equal(isEntryRestriction(refusal, rows), false);
    rows[at + 1].response.billable = false;
    rows[at - 2].role = "owner";
    assert.equal(isEntryRestriction(refusal, rows), false);
});

test("paired billable starts distinguish refusal from silently cleared values without editing entries", async () => {
    const { starts, rows, clean } = sandbox({ feature: "capabilities", settings: { onlyAdminsCanChangeBillableStatus: true },
        billable: { member: "refuse", team_manager: "forbid", project_manager: "rewrite" } });
    const result = await starts();
    clean();
    assert.deepEqual(result, { supported: 1, restricted: 2, unknown: 1, mismatches: 0 });
    assert.ok(!rows.some((r) => r.action === "timeEntries.update"));
    const matched = rows.filter((r) => r.entity?.billable);
    assert.equal(matched.length, 4);
    assert.equal(matched.find((r) => r.role === "project_manager").case, "core-unconfirmed");
    assert.equal(matched.find((r) => r.role === "owner").observed, "billable-create-confirmed");
    const refusal = matched.find((r) => r.role === "member");
    assert.equal(isEntryRestriction(refusal, rows), true);
    rows[rows.indexOf(refusal) + 1].response = [{}];
    assert.equal(isEntryRestriction(refusal, rows), false);
    const other = sandbox({ billable: { member: "generic" } });
    await other.starts();
    other.clean();
    const opaque = other.rows.find((r) => r.status === 400);
    assert.equal(opaque.observed, "billable-create-unconfirmed");
    assert.equal(isEntryRestriction(opaque, other.rows), false);
});

test("task-only refusals require named controls for the same actor, entry and project", async () => {
    const { run, rows, clean } = sandbox({ settings: {
        forceDescription: true, forceProjects: true, forceTasks: true, forceTags: true,
    } });
    await run();
    clean();
    const taskOnly = rows.filter((r) => r.case === "probe" && r.entity.project === false && r.entity.task === true);
    assert.deepEqual(taskOnly.map((r) => r.role), roleNames);
    assert.ok(taskOnly.every((r) => isEntryRestriction(r, rows)));
    const refusal = taskOnly.at(-1);
    const named = rows.find((r) => r.role === refusal.role && r.observed === "required-task");
    named.observed = undefined;
    assert.equal(isEntryRestriction(refusal, rows), false);
    assert.ok(!rows.some((r) => r.action === "timeEntries.deleteMany"));
});

test("training captures and changed user-scoped requests cannot enter the validation panel", async () => {
    const wrong = sandbox({ feature: "capabilities" });
    await assert.rejects(wrong.run(), /expected_held_out_capture/);
    assert.equal(wrong.rows.length, 0);
    for (const settings of [{ timeTrackingMode: "STOPWATCH_ONLY" }, { lockTimeEntries: "2026-11-18T00:00:00Z", forceTags: true }]) {
        const blocked = sandbox({ settings });
        await assert.rejects(blocked.run(), /unexpected_entry_profile/);
        assert.equal(blocked.rows.length, 0);
    }
    for (const name of ["timeEntries.updateForUser", "timeEntries.startTimer"]) {
        const { run, rows, clean } = sandbox({ tamper(wire) {
            if (wire.op.name === name) wire.url.searchParams.set("extra", "1");
        } });
        await assert.rejects(run(), /unexpected_timer_request/);
        assert.ok(!rows.some((r) => r.action === name));
        clean();
    }
});
