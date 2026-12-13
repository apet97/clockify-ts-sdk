import assert from "node:assert/strict";
import { test } from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";

import { probeTime } from "./elevation-time.mjs";
import { roleNames } from "./elevation.mjs";

// Synthetic transport only. The scripted status codes exercise control flow, never API evidence.
function sandbox({ timer, wrongRole = false, duplicateSource = false } = {}) {
    let serial = 0;
    const id = () => (++serial).toString(16).padStart(24, "0");
    const workspaceId = id();
    const prefix = "zz-sdk-test-20261213000000000-";
    const users = roleNames.map((role) => ({
        id: id(), roles: role === "member" ? [] : [{ role: role === "owner" && !wrongRole ? "WORKSPACE_OWN" : role.toUpperCase() }],
    }));
    const settings = {
        lockTimeEntries: null, automaticLock: null,
        forceProjects: false, forceTasks: false, forceTags: false, forceDescription: false,
    };
    const entries = new Map();
    const rows = [];
    const mutations = new Set();
    const endpoint = "/api/v1/workspaces/" + workspaceId;
    let tag;
    function client(role, actor) {
        return createClockifyClient({
            apiKey: "synthetic", baseUrl: "http://127.0.0.1/api/v1", retryPolicy: false, maxRetries: 0,
            fetch: async (req) => {
                const url = new URL(req.url);
                assert.equal(url.hostname, "127.0.0.1");
                assert.ok(url.pathname.startsWith(endpoint + "/"));
                const op = [...operations().values()].find((item) => item.method === req.method &&
                    new RegExp("^/api/v1" + item.path.replace(/\{[^}]+\}/g, "[a-f0-9]{24}") + "$").test(url.pathname));
                assert.ok(op);
                const body = req.body ? await req.json() : undefined;
                const row = { role, operationId: op.operationId, action: op.name, ...tag };
                rows.push(row);
                const reply = (data, status = 200) => {
                    row.status = status;
                    return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
                };
                if (op.name === "users.list") return reply(users);
                const parts = url.pathname.slice(endpoint.length + 1).split("/");
                const entryId = parts[0] === "user" ? parts[3] ?? body?.[0]?.id : parts[1];
                const target = parts[0] === "user" ? parts[1] : entries.get(entryId)?.userId ?? actor.id;
                const running = () => [...entries.values()].filter((e) => e.userId === target && !e.timeInterval.end);
                function create(data) {
                    assert.ok(data.description.startsWith(prefix));
                    const entry = {
                        id: id(), workspaceId, userId: target, description: data.description,
                        isLocked: false, billable: false, timeInterval: { start: data.start, end: data.end ?? null },
                    };
                    entries.set(entry.id, entry);
                    return reply(entry, 201);
                }
                if (row.case === "entry-attempt") {
                    assert.equal(row.entity.subject, target === actor.id ? "self" : "other");
                    if (target !== actor.id && role !== "owner") return reply({ code: 403, message: "Synthetic refusal" }, 403);
                }
                if (op.name === "timeEntries.listForUser") {
                    assert.equal(target, actor.id);
                    assert.equal(url.searchParams.get("in-progress"), "true");
                    if (timer === "truncated") row.lastPage = false;
                    const found = running();
                    if (timer === "busy" || (timer === "replaced" && found.length)) {
                        return reply([{
                            ...found[0], id: id(), workspaceId, userId: target, description: "External",
                            timeInterval: { start: "2026-12-12T00:00:00Z", end: null },
                        }]);
                    }
                    return reply(found);
                }
                if (op.name === "timeEntries.create" || op.name === "timeEntries.createForUser") return create(body);
                if (op.name === "timeEntries.updateForUser") {
                    assert.equal(timer, undefined);
                    const [current] = running();
                    assert.ok(current.description.startsWith(prefix));
                    current.timeInterval.end = body.end;
                    return reply(current);
                }
                const entry = entries.get(entryId);
                assert.ok(entry, "writes may only reference a fixture from this test");
                if (op.name === "timeEntries.get") return reply(entry);
                if (row.case === "entry-attempt") {
                    assert.ok(!mutations.has(entry.id), "every mutating probe needs a fresh target");
                    mutations.add(entry.id);
                }
                if (op.name === "timeEntries.delete") {
                    entries.delete(entryId);
                    return reply(null, 204);
                }
                if (op.name === "timeEntries.duplicate") {
                    return duplicateSource ? reply(entry, 201) : create({ ...entry.timeInterval, description: entry.description });
                }
                const bulk = op.name === "timeEntries.startTimer";
                assert.ok(bulk || op.name === "timeEntries.update");
                if (bulk) assert.equal(body.length, 1);
                const edited = bulk ? body[0] : body;
                assert.ok(edited.end);
                entry.description = edited.description;
                return reply(bulk ? [entry] : entry);
            },
        });
    }
    const clients = Object.fromEntries(roleNames.map((role, index) => [role, client(role, users[index])]));
    const ctx = {
        workspace: { workspaceSettings: settings }, workspaceId, clients, prefix,
        calls: () => rows.length, last: () => rows.at(-1),
        mark: (label, extra = {}) => { tag = { case: label, ...extra }; },
    };
    return { ctx, entries, rows };
}

test("measures four roles and both targets using fresh fixtures and cleans up refused edits", async () => {
    const { ctx, entries, rows } = sandbox();
    const result = await probeTime(ctx);
    assert.equal(entries.size, 0);
    assert.equal(result.probes, 64);
    assert.equal(result.forbidden, 21);
    const probes = rows.filter((row) => row.case === "probe");
    for (const row of probes) {
        const entity = { subject: row.entity.subject, locked: false, approved: false, project: false };
        if (row.action === "timeEntries.create") entity.mode = "timer";
        if (row.action === "timeEntries.updateForUser") entity.running = true;
        assert.deepEqual(row.entity, entity);
    }
    for (const role of roleNames) for (const subject of ["self", "other"]) {
        const cases = probes.filter((r) => r.role === role && r.entity.subject === subject);
        for (const name of ["get", "update", "startTimer", "duplicate", "delete", "createForUser", "updateForUser"]) {
            assert.equal(cases.filter((r) => r.action === "timeEntries." + name).length, 1);
        }
    }
});

for (const timer of ["busy", "truncated", "replaced"]) {
    test("does not stop or delete an unrelated timer when the current timer is " + timer, async () => {
        const { ctx, rows, entries } = sandbox({ timer });
        const result = await probeTime(ctx, "--timers");
        assert.equal(result.timersSkipped, 8);
        assert.equal(rows.some((r) => r.action === "timeEntries.updateForUser"), false);
        assert.equal(rows.filter((r) => r.entity?.mode === "timer").length, timer === "replaced" ? 8 : 0);
        assert.equal(entries.size, 0);
    });
}

test("rejects an unexpected role or duplicate ID without deleting anything twice", async () => {
    for (const options of [{ wrongRole: true }, { duplicateSource: true }]) {
        const { ctx, entries } = sandbox(options);
        await assert.rejects(probeTime(ctx, "--entries"), options.wrongRole ? /incorrect_role_assignment/ : /unverified_created_entry/);
        assert.equal(entries.size, 0);
    }
});

test("checks lock settings before issuing any requests", async () => {
    const { ctx, rows } = sandbox();
    ctx.workspace.workspaceSettings.automaticLock = { type: "OLDER_THAN" };
    await assert.rejects(probeTime(ctx), /unlocked_baseline_required/);
    assert.equal(rows.length, 0);
});
