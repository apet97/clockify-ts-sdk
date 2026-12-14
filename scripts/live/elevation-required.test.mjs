import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { probeRequired, recordRequired } from "./elevation-required.mjs";
import { workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const projectId = "b".repeat(24);
const taskId = "c".repeat(24);
const tagId = "d".repeat(24);
const prefix = "zz-sdk-test-20261213050000000-";
const cutoff = "2026-11-16T00:00:00+01:00";
const automatic = {
    lockTimeEntries: cutoff, automaticLock: { changeDay: "OLDER_THAN", olderThanPeriod: "DAYS", olderThanValue: 7 },
};
const required = { forceProjects: true, forceTasks: true, forceTags: true, forceDescription: true };

// In-memory SDK transport. The scripted controls below test the evidence
// process only, independently of any live workspace permission.
function sandbox({ profile, after, fault } = {}) {
    const settings = {
        forceProjects: false, forceTasks: false, forceTags: false, forceDescription: false,
        lockTimeEntries: null, automaticLock: null, lockTimeZone: "Europe/Belgrade", expensesEnabled: true, ...profile,
    };
    const workspace = { id: workspaceId, workspaceSettings: settings, featureSubscriptionType: "TRIAL" };
    const users = roleNames.map((role, index) => ({
        id: String(index).padStart(24, "e"),
        roles: role === "member" ? [] : [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }],
    }));
    const project = projectEvidence(workspaceId);
    const rows = [{ case: "workspace", response: project.clean(workspace) }];
    const pending = new Map();
    let reads = 0;
    const issued = [];
    let marker;
    let archived = false;
    const send = (role, index) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url } = elevationRoute(request, project.path);
        const body = request.body ? await request.json() : undefined;
        const row = { ...marker, action: op.name, operationId: op.operationId, role, body };
        rows.push(row);
        const reply = (value, status = 200) => {
            row.status = status;
            if (value?.code) row.code = value.code;
            row.response = project.clean(value);
            return Response.json(value, { status });
        };
        if (op.name === "timeEntries.create") {
            assert.equal(pending.size, 0);
            if (fault === "first-refused") return reply({ code: 501 }, 400);
            if (fault === "unexpected-lock" && issued.length === 1 && index === 0) return reply({ code: 1003 }, 403);
            if (settings.lockTimeEntries && Date.parse(body.start) < Date.parse(settings.lockTimeEntries) && role !== "owner") {
                return reply({ code: 1003 }, 403);
            }
            if (settings.forceProjects && !body.projectId) return reply({ code: 501, message: "Project is required" }, 400);
            if (settings.forceTasks && !body.taskId) return reply({ code: 501, message: "Task is required" }, 400);
            if (settings.forceTags && !body.tagIds) return reply({
                code: 501, message: fault === "ambiguous" ? "Project is required" : "Tags are either required or unavailable",
            }, 400);
            if (fault === "foreign-blank" && !body.description && !body.projectId) {
                return reply({
                    id: "9".repeat(24), workspaceId, userId: users[1].id,
                    timeInterval: { start: body.start, end: body.end },
                }, 201);
            }
            if (settings.forceDescription && !body.description) return reply({
                code: 501, message: fault === "ambiguous" ? "Invalid input" : "Description is required",
            }, 400);
            const entry = {
                ...body, id: (issued.length + 1).toString(16).padStart(24, "f"), workspaceId, userId: users[index].id,
                timeInterval: { start: body.start, end: body.end },
            };
            if (fault === "foreign-entry") return reply({ ...entry, workspaceId: taskId }, 201);
            if (fault === "wrong-description") return reply({ ...entry, description: "other" }, 201);
            if (fault === "wrong-blank-time" && !body.description) {
                return reply({ ...entry, timeInterval: { start: body.start, end: body.start } }, 201);
            }
            if (fault === "duplicate" && issued.length) return reply({ ...entry, id: issued[0] }, 201);
            if (fault === "actor-drift" && issued.length === 1) entry.userId = users[1].id;
            if (fault === "wrong-role") entry.userId = users.at(-1).id;
            if (fault === "wrong-time") entry.timeInterval.end = entry.timeInterval.start;
            issued.push(entry.id);
            pending.set(entry.id, entry);
            return reply(entry, 201);
        }
        assert.equal(role, "owner");
        const key = url.pathname.split("/").at(-1);
        switch (op.name) {
            case "users.list": return reply(users);
            case "projects.create":
                assert.equal(body.isPublic, true);
                return reply({ id: projectId, name: body.name, workspaceId, public: true, archived: false }, 201);
            case "tasks.create": return reply({ id: taskId, projectId, status: "ACTIVE" }, 201);
            case "tags.create": return reply({ id: tagId, workspaceId, name: body.name, archived: false }, 201);
            case "timeEntries.get": {
                const entry = pending.get(key);
                assert.ok(entry);
                if (fault === "lag" && ++reads === 1) return reply({ code: 501 }, 400);
                if (fault === "wrong-owner-view") return reply({ ...entry, userId: users.at(-1).id });
                return reply({ ...entry, description: entry.description ?? "" });
            }
            case "timeEntries.delete":
                assert.ok(pending.delete(key));
                return reply(null);
            case "webhooks.list":
                return reply({ webhooks: [], workspaceWebhookCount: fault === "incomplete-hooks" ? 1 : 0 });
            case "workspaces.get":
                assert.equal(pending.size, 0);
                assert.ok(!rows.some((r) => r.case === "settings-probe"));
                return reply({ ...workspace, workspaceSettings: { ...settings, ...after } });
            case "tags.delete":
                assert.equal(key, tagId);
                return fault === "tag-cleanup" ? reply({}, 503) : reply(null);
            case "projects.update":
                assert.equal(key, projectId);
                assert.equal(body.archived, true);
                archived = true;
                return reply({ id: projectId, workspaceId, archived, public: true, name: body.name });
            case "projects.delete":
                assert.equal(key, projectId);
                assert.ok(archived);
                return reply(null);
            default: assert.fail("unexpected operation " + op.name);
        }
    });
    const clients = Object.fromEntries(roleNames.map((role, index) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role, index), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = {
        clients, workspaceId, workspace, prefix, project: project.clean,
        mark(label, extra = {}) { marker = { case: label, ...extra }; }, last: () => rows.at(-1), calls: () => rows.length,
    };
    return {
        rows, run: (mode, kioskOff = false) => probeRequired(ctx, mode, { kioskOff }),
        supplement: () => probeRequired({ ...ctx, observations: () => ({ feature: "capabilities-validation" }) },
            "baseline", { supplement: true }),
        standalone: mode => recordRequired(ctx, mode, true),
        probes: () => rows.filter((r) => r.case === "settings-probe"),
        cleaned() {
            assert.equal(pending.size, 0);
            assert.equal(rows.at(-1).action, "projects.delete");
            assert.equal(rows.filter((r) => r.action === "timeEntries.delete").length, issued.length);
        },
    };
}

test("a standalone measurement verifies the kiosk setting and listeners before any fixtures", async () => {
    const profile = { ...required, kioskEnabled: false };
    const valid = sandbox({ profile });
    await valid.standalone("all");
    assert.equal(valid.rows[0].observed, "ui-kiosk-off");
    assert.ok(roleNames.every(role => valid.probes().some(r => r.role === role && r.status === 201)));
    valid.cleaned();
    for (const scenario of [
        { profile: required }, { profile: { ...profile, kioskEnabled: true } },
        { profile, fault: "incomplete-hooks" }, { profile, after: { forceProjects: false } },
    ]) {
        const { rows, standalone } = sandbox(scenario);
        await assert.rejects(standalone("all"), /unexpected_kiosk_control|webhook_inventory_incomplete|settings_changed/);
        assert.ok(!rows.some(r => r.action === "projects.create"));
    }
});

test("the mixed project profiles cover every named omission for each role", async () => {
    for (const [mode, task, tag, description] of [
        ["project-tag", false, true, false], ["project-description", false, false, true],
        ["project-tag-description", false, true, true], ["project-task-tag", true, true, false],
        ["project-task-description", true, false, true],
    ]) {
        const { run, probes, cleaned } = sandbox({ profile: {
            forceProjects: true, forceTasks: task, forceTags: tag, forceDescription: description,
        } });
        await run(mode, true);
        for (const role of roleNames) {
            const subset = probes().filter((r) => r.role === role);
            assert.ok(subset.some((r) => r.status === 201 && r.body.taskId && r.body.projectId));
            const refused = new Set(subset.filter((r) => r.status === 400).map((r) => r.observed));
            assert.ok(refused.has("required-field"));
            assert.equal(refused.has("required-task"), task);
            assert.equal(refused.has("required-tag"), tag);
            assert.equal(refused.has("required-description"), description);
        }
        cleaned();
    }
});

test("four actors supply controls and omissions, with field-specific refusals from the actual error text", async () => {
    const { run, rows, probes, cleaned } = sandbox({ profile: required });
    await run("all", true);
    assert.equal(rows[0].observed, "ui-kiosk-off");
    for (const role of roleNames) {
        const group = probes().filter((r) => r.role === role);
        const control = group.find((r) => r.status === 201);
        assert.deepEqual(control.body.tagIds, [tagId]);
        assert.equal(control.body.taskId, taskId);
        assert.equal(control.body.projectId, projectId);
        assert.equal(control.entity.kiosk, false);
        assert.deepEqual(new Set(group.map((r) => r.observed).filter(Boolean)),
            new Set(["required-field", "required-task", "required-tag", "required-description"]));
    }
    cleaned();
});

test("a generic 501 or an error naming a supplied field cannot establish the missing field", async () => {
    const { run, probes, cleaned } = sandbox({ profile: required, fault: "ambiguous" });
    await run("all", true);
    const failures = probes().filter((r) => r.status === 400 && r.body.projectId && r.body.taskId);
    assert.equal(failures.length, 8);
    assert.ok(failures.every((r) => !r.observed));
    cleaned();
});

test("automatic and manual controls bracket the explicit instant and include the boundary itself", async () => {
    for (const mode of ["locked", "automatic"]) {
        const { run, probes, cleaned } = sandbox({ profile: mode === "automatic" ? automatic : { lockTimeEntries: cutoff } });
        await run(mode);
        assert.equal(probes().length, 24);
        for (const row of probes()) {
            const start = Date.parse(row.body.start);
            assert.equal(Date.parse(row.body.end) - start, 60000);
            assert.equal(row.entity.locked, start < Date.parse(cutoff));
            if (row.status === 403) assert.equal(row.observed, "locked");
        }
        assert.equal(probes().filter((r) => Date.parse(r.body.start) === Date.parse(cutoff)).length, 8);
        assert.equal(probes().filter((r) => r.observed === "locked").length, 6);
        cleaned();
    }
});

test("1003 outside a locked sample cannot be relabeled as an observed lock", async () => {
    const { run, probes, cleaned } = sandbox({ fault: "unexpected-lock" });
    await run("baseline");
    const refused = probes().filter((r) => r.code === 1003);
    assert.ok(refused.length);
    assert.ok(refused.every((r) => !r.observed));
    cleaned();
});

test("missing or incompletely projected automatic settings, kiosk mismatch and wrong mode prevent writes", async () => {
    for (const profile of [{}, { automaticLock: automatic.automaticLock }, { ...automatic, lockTimeEntries: "2026-11-16" },
        { ...automatic, automaticLock: { ...automatic.automaticLock, unprojected: true } }]) {
        const { rows, run } = sandbox({ profile });
        await run("automatic");
        assert.equal(rows.length, 1);
        assert.match(rows[0].observed, /^automatic-/);
    }
    const { run, rows } = sandbox({ profile: required });
    await assert.rejects(run("baseline"), /unexpected_required_fields/);
    await assert.rejects(run("all"), /unexpected_kiosk_control/);
    assert.equal(rows.length, 1);
});

test("a moving cutoff, changed zone or other projected setting prevents promotion and retains cleanup", async () => {
    for (const after of [{ lockTimeEntries: "2026-11-17T00:00:00+01:00" }, { lockTimeZone: "UTC" },
        { expensesEnabled: false }, { automaticLock: { ...automatic.automaticLock, olderThanValue: 6 } }]) {
        const { run, probes, cleaned } = sandbox({ profile: automatic, after });
        await assert.rejects(run("automatic"), /settings_changed/);
        assert.equal(probes().length, 0);
        cleaned();
    }
});

test("missing positive controls, actor drift and changed entry identity never establish evidence", async () => {
    for (const [fault, reason] of [
        ["first-refused", /positive_control_failed/], ["actor-drift", /unexpected_entry_state/],
        ["wrong-time", /unexpected_entry_state/], ["wrong-role", /incorrect_role_assignment/],
        ["duplicate", /unverified_entry/], ["foreign-entry", /unverified_entry/],
    ]) {
        const { run, cleaned, probes } = sandbox({ fault });
        await assert.rejects(run("baseline"), reason);
        assert.equal(probes().length, 0);
        cleaned();
    }
});

test("cleanup never follows a forged description, mismatched blank interval or unrelated projectless response", async () => {
    for (const fault of ["wrong-description", "wrong-blank-time", "foreign-blank"]) {
        const blank = fault === "foreign-blank";
        const { run, cleaned, probes } = sandbox({ fault, profile: { forceDescription: blank } });
        await assert.rejects(run(blank ? "description" : "baseline", blank), /unverified_entry/);
        assert.equal(probes().length, 0);
        cleaned();
    }
});

test("a tag cleanup error still removes the disposable project and withholds evidence", async () => {
    const { run, cleaned, probes } = sandbox({ fault: "tag-cleanup" });
    await assert.rejects(run("baseline"), (error) => error.statusCode === 503);
    assert.equal(probes().length, 0);
    cleaned();
});

test("a delayed owner read can confirm a held-out entry without repeating a write", async () => {
    const { supplement, cleaned, rows } = sandbox({ fault: "lag" });
    await supplement();
    cleaned();
    const writes = rows.filter(row => row.action === "timeEntries.create");
    assert.equal(new Set(writes.map(r => r.response.id)).size, writes.length);
    assert.equal(rows.filter(row => row.action === "timeEntries.get").length, writes.length + 1);
    assert.ok(writes.every(row => row.case === "probe"));
    assert.ok(rows.some(row => row.role === "member" && row.action === "timeEntries.create" && !row.body.description));
});

test("a different user on owner readback blocks removal and promotion", async () => {
    const { supplement, rows } = sandbox({ fault: "wrong-owner-view" });
    await assert.rejects(supplement(), /changed_cleanup_entry/);
    assert.ok(!rows.some(row => row.action === "timeEntries.delete" || row.case === "probe"));
});
