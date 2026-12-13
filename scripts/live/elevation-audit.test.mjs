import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { createReplay } from "../../testkit/cassettes.mjs";
import { elevationRoute, projectEvidence } from "./elevation.mjs";
import { createAuditProbe } from "./elevation-audit.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const prefix = "zz-sdk-test-20261213080000000-";
const entryId = "b".repeat(24);
const actorId = "c".repeat(24);
const otherId = "d".repeat(24);
const ownerId = "e".repeat(24);
const audit = "auditLogReport.search";
const settings = {
    lockTimeEntries: null, automaticLock: null, forceProjects: false,
    forceTasks: false, forceDescription: false, forceTags: false,
};
const record = {
    action: "CREATE_TAG", workspaceId, userId: actorId, timestamp: "2026-11-10T11:00:00Z",
    amount: 198765, description: "zz-sdk-test-private-detail", userEmail: "hidden@example.invalid",
    content: "private detail", previousContent: "private detail",
};

// Place an unrelated actor with the identical role first. A roster lookup
// alone would pick the wrong author. All I/O goes through this local transport.
function sandbox({ role = "member", status = 200, mode, data = [], drift, alter } = {}) {
    const { execute, beforeRequest } = createAuditProbe(role);
    const workspace = { id: workspaceId, workspaceSettings: { ...settings, ...drift }, featureSubscriptionType: "TRIAL" };
    const actor = { id: actorId, status: "ACTIVE", roles: role === "member" ? [] : [{ role: role.toUpperCase() }] };
    const users = [{ ...actor, id: otherId }, actor,
        { id: ownerId, status: "ACTIVE", roles: [{ role: "WORKSPACE_OWN" }, { role: "WORKSPACE_ADMIN" }] }];
    const projection = projectEvidence(workspaceId);
    const rows = [];
    let entry, halted = false;
    let marker = { case: "workspace" };
    let workspaceReads = 0, rosterReads = 0;
    const transport = (sender) => workspaceOnlyFetch(workspaceId, async (request) => {
        assert.equal(halted, false);
        const { op, url, path } = elevationRoute(request, projection.path);
        const body = await scopedRequestBody(request, workspaceId);
        const wire = { op, url: new URL(url), role: sender, dataSent: structuredClone(body) };
        alter?.(wire);
        beforeRequest(wire);
        if (mode === "duplicate" && op.name === audit) beforeRequest(wire);
        const row = { ...marker, role: sender, method: request.method, operationId: op.operationId, action: op.name,
            request: { path, query: projection.query(url.searchParams), ...(body && { body: projection.clean(body) }) } };
        rows.push(row);
        const reply = (value, code = 200) => {
            row.status = code;
            row.response = projection.clean(value);
            if ([401, 402, 429].includes(code)) halted = true;
            if (mode === "transport-failure" && op.name === audit) throw new Error("private detail");
            return code === 204 ? new Response(null, { status: code }) : Response.json(value, { status: code });
        };
        assert.equal(sender, [audit, "timeEntries.create"].includes(op.name) ? role : "owner");
        switch (op.name) {
            case "workspaces.get":
                workspaceReads++;
                if (mode === "drift-" + workspaceReads) return reply({ ...workspace, workspaceSettings: { ...settings, forceTasks: true } });
                return reply(workspace);
            case "users.list":
                rosterReads++;
                if (mode === "roster-truncated") row.lastPage = false;
                if (mode === "duplicate-id") return reply([...users, actor]);
                if (mode === "role-drift" && rosterReads > 1) return reply([{ ...actor, status: "INACTIVE" }]);
                return reply(users);
            case "customFields.listForWorkspace":
                assert.equal(url.searchParams.get("entity-type"), "TIMEENTRY");
                if (mode === "fields-truncated") row.lastPage = false;
                return reply([{ workspaceId, entityType: "TIMEENTRY", required: mode === "required" }]);
            case "webhooks.list": return reply({ workspaceWebhookCount: mode === "listener" ? 1 : 0, webhooks: [] });
            case "timeEntries.create":
                assert.equal(entry, undefined);
                assert.deepEqual(body, {
                    description: prefix + "audit-" + role.replace("_", "-"),
                    start: "2026-11-12T10:00:00Z", end: "2026-11-12T10:01:00Z",
                });
                entry = { workspaceId, id: entryId, description: body.description, userId: mode === "wrong-role" ? ownerId : actorId,
                    isLocked: false, timeInterval: { start: body.start, end: body.end } };
                return reply(entry, 201);
            case "timeEntries.get":
                assert.ok(url.pathname.endsWith("/time-entries/" + entryId));
                return reply(mode === "changed-entry" ? { ...entry, description: "another" } : entry);
            case "timeEntries.delete":
                assert.equal(url.pathname.split("/").at(-1), entryId);
                assert.ok(entry);
                if (mode !== "retained") entry = undefined;
                return reply(null, 204);
            case "timeEntries.listForUser":
                assert.equal(url.searchParams.get("description"), prefix + "audit-" + role.replace("_", "-"));
                if (mode === "unconfirmed") row.lastPage = false;
                return reply(entry ? [entry] : []);
            case audit:
                assert.equal(entry, undefined);
                assert.equal(request.method, "POST");
                assert.equal(request.url, "https://auditlog-api.api.clockify.me/v1/workspaces/" + workspaceId + "/audit-log");
                assert.deepEqual(body, {
                    actions: ["CREATE_TAG"], authors: { contains: "CONTAINS", authorIds: [actorId] },
                    start: "2026-11-08T00:00:00Z", end: "2026-11-14T23:59:59.999Z", "page-size": 5,
                });
                return reply(status === 200 ? data : { message: "private detail", ...record }, status);
            default: throw new Error("unexpected synthetic request");
        }
    });
    const clients = Object.fromEntries(["owner", role].map((sender) => [sender, createClockifyClient({
        apiKey: "offline", retryPolicy: false, maxRetries: 0, fetch: transport(sender),
    })]));
    async function run() {
        const initial = await clients.owner.workspaces.get({ workspaceId });
        return execute({
            clients, prefix, workspaceId, workspace: initial, project: projection.clean,
            calls: () => rows.length, last: () => rows.at(-1), mark(name, extra) { marker = { case: name, ...extra }; },
        });
    }
    return { run, rows, empty: () => entry === undefined };
}

function redacted(rows) {
    assert.ok(!/[a-e]{24}|private|198765|hidden@example|userEmail|previousContent/.test(JSON.stringify(rows)));
}

test("a missing, owner or unknown role cannot start a run", () => {
    for (const role of [undefined, "owner", "admin", "member ", "toString", ["member"]]) {
        assert.throws(() => createAuditProbe(role), /invalid_audit_role/);
    }
});

for (const role of ["team_manager", "project_manager", "member"]) test(role + " selects its own verified author and cleans up first", async () => {
    const { run, rows, empty } = sandbox({ role });
    assert.deepEqual(await run(), { status: 200 });
    assert.equal(empty(), true);
    const probes = rows.filter((r) => r.case === "probe");
    assert.equal(probes.length, 1);
    const row = probes[0];
    assert.equal(row.action, audit);
    assert.equal(row.role, role);
    assert.deepEqual(row.entity, { subject: "self" });
    assert.equal(row.observed, "empty-audit-log");
    assert.deepEqual(row.response, []);
    const identity = rows.find((r) => r.case === "audit-identity");
    assert.deepEqual(row.request.body.authors.authorIds, [identity.response.userId]);
    assert.equal(row.request.body["page-size"], 5);
    const cleanup = rows.findIndex((r) => r.action === "timeEntries.listForUser");
    assert.ok(cleanup > 0 && cleanup < rows.indexOf(row));
    assert.deepEqual(rows[cleanup].response, []);
    assert.deepEqual(rows.filter((r) => r.method !== "GET").map((r) => r.action), ["timeEntries.create", "timeEntries.delete", audit]);
    redacted(rows);
    const replay = createReplay({ schemaVersion: 1, rows: [row] });
    const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch: replay.fetch });
    assert.deepEqual(await client.workspace(identity.response.workspaceId).auditLogReport.search(row.request.body), []);
    replay.assertDone();
});

test("locks, requirements, listeners and uncertain rosters halt before any write", async () => {
    for (const options of [
        ...["listener", "required", "fields-truncated", "roster-truncated", "duplicate-id", "drift-2"].map((mode) => ({ mode })),
        { drift: { automaticLock: {} } }, { drift: { lockTimeEntries: "2026-12-01T10:00:00Z" } },
        ...["forceTasks", "forceTags", "forceProjects", "forceDescription"].map((field) => ({ drift: { [field]: true } })),
    ]) {
        const { run, rows } = sandbox(options);
        await assert.rejects(run);
        assert.ok(rows.every((r) => r.method === "GET"));
    }
});

test("the one-use wire guard blocks altered identity writes and audit requests before dispatch", async () => {
    const reverse = (wire) => { wire.role = "owner"; };
    const scope = (wire) => { wire.url.pathname = wire.url.pathname.replace(workspaceId, otherId); };
    const extra = (wire) => { wire.url.searchParams.set("extra", "true"); };
    const swaps = [
        ["timeEntries.create", [reverse, scope, extra, (wire) => { wire.dataSent.projectId = otherId; },
            (wire) => { delete wire.dataSent.end; }]],
        [audit, [reverse, scope, extra, (wire) => { wire.dataSent.authors.authorIds = [otherId]; },
            (wire) => { wire.dataSent.actions.push("DELETE_TAG"); }, (wire) => { wire.dataSent["page-size"] = 50; },
            (wire) => { wire.url.host = "api.clockify.me"; }, (wire) => { wire.dataSent.start = wire.dataSent.end; }]],
    ];
    for (const [name, changes] of swaps) for (const change of changes) {
        const { run, rows, empty } = sandbox({ alter(wire) { if (wire.op.name === name) change(wire); } });
        await assert.rejects(run);
        assert.equal(empty(), true);
        assert.ok(!rows.some((r) => r.action === name || r.action === audit));
    }
    const { run, rows } = sandbox({ mode: "duplicate" });
    await assert.rejects(run);
    assert.ok(!rows.some((r) => r.action === audit));
});

test("the audit host is never contacted without verified actor, cleanup and settings", async () => {
    for (const mode of ["wrong-role", "role-drift", "retained", "unconfirmed", "changed-entry", "drift-3"]) {
        const { run, rows, empty } = sandbox({ mode });
        await assert.rejects(run);
        assert.ok(!rows.some((r) => r.action === audit));
        if (mode === "changed-entry") assert.ok(!rows.some((r) => r.method === "DELETE"));
        else if (mode !== "retained") assert.equal(empty(), true);
    }
});

test("an HTTP 401 is the last call and remains unknown along with all other unclassified failures", async () => {
    for (const status of [400, 401, 402, 404, 429, 500]) {
        const { run, rows, empty } = sandbox({ status });
        await assert.rejects(run, { message: "audit_request_failed", statusCode: status });
        assert.equal(empty(), true);
        const attempt = rows.at(-1);
        assert.equal(attempt.case, "audit-attempt");
        assert.equal(attempt.status, status);
        assert.equal(attempt.response, null);
        assert.equal(rows.filter((r) => r.action === audit).length, 1);
        assert.ok(!rows.some((r) => r.case === "probe"));
        redacted(rows);
    }
});

test("a verified permission result retains no audit contents", async () => {
    for (const status of [200, 403]) {
        const { run, rows } = sandbox({ status, data: [record] });
        assert.deepEqual(await run(), { status });
        const row = rows.find((r) => r.case === "probe");
        assert.equal(row.status, status);
        assert.equal(row.response, null);
        if (status === 200) assert.equal(row.observed, "audit-content-discarded");
        redacted(rows);
    }
});

test("discard all contents on an unrelated audit response, transport failure or late drift", async () => {
    for (const options of [
        { data: { items: [record] } }, { data: [null] }, { data: Array(6).fill(record) },
        { data: [{ ...record, action: "DELETE_TAG" }] }, { data: [{ ...record, userId: otherId }] },
        { data: [{ ...record, workspaceId: otherId }] }, { data: [{ ...record, timestamp: "invalid" }] },
        { data: [{ ...record, timestamp: "2026-11-15T00:00:00Z" }] },
        { data: [record], mode: "transport-failure" }, { data: [record], mode: "drift-4" },
    ]) {
        const { run, rows } = sandbox(options);
        await assert.rejects(run);
        assert.ok(!rows.some((r) => r.case === "probe"));
        assert.equal(rows.find((r) => r.action === audit).response, null);
        redacted(rows);
    }
});
