import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { probeAddonFilter } from "./capability-addon.mjs";
import { createProbe } from "./capability-sweep.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "f".repeat(24);
const empty = { workspaceWebhookCount: 0, webhooks: [] };
const occupied = { workspaceWebhookCount: 1, webhooks: [
    { workspaceId, id: "a".repeat(24), webhookEvent: "NEW_TAG", authToken: "synthetic" },
] };

function sandbox({ inventory = empty, filtered = empty, statuses = {}, alter } = {}) {
    const ids = Object.fromEntries(roleNames.map((role, i) => [role, String(i + 1).repeat(24)]));
    const users = roleNames.map((role) => ({ id: ids[role], roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const rows = [];
    const projection = projectEvidence(workspaceId);
    let pending, guard;
    const transport = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url } = elevationRoute(request, projection.path);
        const wire = { role, op, url, dataSent: await scopedRequestBody(request, workspaceId) };
        const list = op.name === "webhooks.list";
        if (!list) alter?.(wire, guard);
        guard(wire);
        assert.equal(request.method, "GET");
        assert.equal(request.body, null);
        const status = list ? 200 : statuses[role] ?? 200;
        const data = status >= 400 ? { code: 501 } : list ? inventory : filtered;
        rows.push({ ...pending, role, operationId: op.operationId, url: url.href, status, response: data });
        return Response.json(data, { status });
    });
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: transport(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { workspaceId, workspace: { id: workspaceId }, ids, users, clients, prefix: "zz-sdk-test-20261213090909000-",
        mark(name, extra) { pending = { case: name, ...extra }; }, calls: () => rows.length, last: () => rows.at(-1),
        setGuard(value) { guard = value; } };
    ctx.probe = createProbe(ctx);
    return { ctx, rows, clean() {
        assert.equal(guard, undefined);
        assert.ok(rows.every((r) => r.response === null));
    } };
}

test("one owner inventory precedes four exact zero-filter GETs and no webhook response is retained", async () => {
    const { ctx, rows, clean } = sandbox({ statuses: { team_manager: 403, project_manager: 400, member: 409 } });
    assert.deepEqual(await probeAddonFilter(ctx), { probes: 4, unconfirmed: 2 });
    clean();
    const root = "https://api.clockify.me/api/v1/workspaces/" + workspaceId;
    assert.equal(rows[0].url, root + "/webhooks");
    assert.equal(rows[0].role, "owner");
    assert.equal(rows[0].entity, undefined);
    assert.deepEqual(rows.slice(1).map((r) => [r.role, r.case]), [
        ["owner", "probe"], ["team_manager", "probe"],
        ["project_manager", "core-unconfirmed"], ["member", "core-unconfirmed"],
    ]);
    for (const row of rows.slice(1)) {
        assert.equal(row.url, root + "/addons/000000000000000000000000/webhooks");
        assert.deepEqual(row.entity, { addonFilter: "zero-id" });
    }
});

test("an owner inventory alone cannot confirm 403s on the filtered route", async () => {
    const statuses = { owner: 403, team_manager: 403, project_manager: 404, member: 422 };
    const { ctx, rows, clean } = sandbox({ statuses });
    assert.deepEqual(await probeAddonFilter(ctx), { probes: 4, unconfirmed: 4 });
    assert.ok(rows.slice(1).every((row) => row.case === "core-unconfirmed"));
    clean();
});

test("incomplete or nonempty collections abort before another read and leave no signing material", async () => {
    for (const options of [{ inventory: occupied }, { inventory: { ...empty, workspaceWebhookCount: 1 } },
        { filtered: occupied }, { filtered: {} }]) {
        const { ctx, rows, clean } = sandbox(options);
        await assert.rejects(probeAddonFilter(ctx), /hook_inventory/);
        assert.equal(rows.length, options.inventory ? 1 : 2);
        clean();
    }
});

test("the guard rejects a substituted target, query, actor, body or repeated dispatch", async () => {
    for (const alter of [
        (w) => { w.url.pathname = w.url.pathname.replace(/0{24}/, "c".repeat(24)); },
        (w) => { w.url.search = "?type=WORKSPACE"; },
        (w) => { w.role = "member"; },
        (w) => { w.dataSent = {}; },
        (w, guard) => guard(w),
    ]) {
        const { ctx, rows, clean } = sandbox({ alter });
        await assert.rejects(probeAddonFilter(ctx), /unexpected_addon_request/);
        assert.equal(rows.length, 1);
        clean();
    }
});

test("invalid role assignments and credential failures stop the control", async () => {
    const duplicate = sandbox();
    duplicate.ctx.ids.member = duplicate.ctx.ids.owner;
    await assert.rejects(probeAddonFilter(duplicate.ctx), /incorrect_role_assignment/);
    assert.equal(duplicate.rows.length, 0);
    duplicate.clean();
    const { ctx, rows, clean } = sandbox({ statuses: { owner: 401 } });
    await assert.rejects(probeAddonFilter(ctx), { statusCode: 401 });
    assert.equal(rows.length, 2);
    clean();
});
