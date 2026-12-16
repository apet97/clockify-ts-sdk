import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { createHookRotationProbe, probeHookAccess } from "./elevation-hook-access.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const callback = "https://synthetic.trycloudflare.com/" + "c".repeat(64);
const prefix = "zz-sdk-test-20261210120102003-";
const existing = { id: "f".repeat(24), workspaceId, name: "Private Hook", webhookEvent: "NEW_PROJECT" };
const ownerId = "b".repeat(24);

function sandbox(mode, url = callback, rotate = false, mutate) {
    let marker;
    let n = 0;
    const preexisting = !rotate || mode === "existing";
    const store = new Map(preexisting ? [[existing.id, { ...existing, ...(mode === "active" && { webhookEvent: "NEW_TAG" }) }]] : []);
    const rows = [];
    const listener = { opens: 0, closes: 0 };
    const project = projectEvidence(workspaceId);
    const receive = async (scope) => {
        assert.equal(scope, workspaceId);
        listener.opens++;
        return { url, close: async () => { listener.closes++; } };
    };
    const { execute, beforeRequest } = createHookRotationProbe(receive);
    const send = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url: route, path } = elevationRoute(request, project.path);
        const input = await scopedRequestBody(request, workspaceId, false);
        if (rotate) {
            const wire = { role, op: { ...op }, url: new URL(route), dataSent: structuredClone(input) };
            if (op.name === "webhooks.updateToken") mutate?.(wire);
            if (mode === "changed-registration" && op.name === "webhooks.create") wire.dataSent.url += "/other";
            if (mode === "changed-removal" && op.name === "webhooks.delete") {
                wire.url.pathname = "/api/v1/workspaces/" + workspaceId + "/webhooks/" + existing.id;
            }
            beforeRequest(wire);
            if (op.name === "webhooks.updateToken" && mode === "retry") beforeRequest(wire);
        }
        const row = {
            ...marker, operationId: op.operationId, role, name: op.name,
            request: { path, query: project.query(route.searchParams), ...(input !== undefined && { body: project.clean(input) }) },
        };
        rows.push(row);
        const response = (data, status = 200) => {
            row.status = status;
            row.response = project.clean(data);
            return Response.json(data, { status });
        };
        if (op.name === "webhooks.list") {
            assert.equal(role, "owner");
            if (["stale-list", "missing-list"].includes(mode) && store.size === Number(preexisting) &&
                rows.some(r => r.name === "webhooks.delete" && r.status === 200) &&
                (mode === "missing-list" || rows.every(r => r.status !== 404))) {
                row.code = 501;
                return response({ code: 501, message: "Missing" }, 404);
            }
            if (mode === "appeared" && rows.at(-2)?.name === "webhooks.get") {
                return response({ webhooks: [...store.values(), existing], workspaceWebhookCount: store.size + 1 });
            }
            return response({ webhooks: [...store.values()], workspaceWebhookCount: mode === "incomplete" ? 0 : store.size });
        }
        if (op.name === "users.list") {
            assert.equal(role, "owner");
            return response([{ id: ownerId, roles: [{ role: mode === "no-owner" ? "MEMBER" : "WORKSPACE_OWN" }] }]);
        }
        const id = route.pathname.split("/")[6];
        assert.notEqual(id, existing.id);
        if (op.name === "webhooks.create") {
            assert.deepEqual(input, {
                name: input.name, url: callback, webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: [],
            });
            assert.match(input.name, rotate ? /^zz-sdk-test-[0-9]{15}-[0-3]r$/ : /^zz-sdk-test-[0-9]{15}-[0-3]a$/);
            assert.equal(store.size, Number(preexisting));
            if (mode === "bad-request" && role === "member") return response({}, 400);
        } else assert.ok(store.has(id));
        if (mode !== "allow-all" && role !== "owner") return response({}, 403);
        const hook = store.get(id);
        switch (op.name) {
            case "webhooks.create": {
                const target = {
                    ...input, id: "d".repeat(23) + (++n).toString(16), workspaceId, authToken: "DUMMY_SIGNING_MATERIAL",
                    userId: ownerId, enabled: true, planEnabled: true, deliveryEnabled: true,
                };
                if (mode === "reused") target.id = "d".repeat(23) + "1";
                store.set(target.id, target);
                if (mode === "lost") throw new TypeError("lost_response");
                return response(mode === "collision" ? { ...target, id: existing.id } : target, 201);
            }
            case "webhooks.get":
                if (mode === "wrong-owner") return response({ ...hook, userId: existing.id });
                if (mode === "wrong-recipient") return response({ ...hook, url: callback + "/unexpected" });
                if (mode === "wrong-source") return response({ ...hook, triggerSource: [existing.id] });
                if (mode === "missing-value") return response({ ...hook, authToken: "" });
                if (mode === "lagging" && rows.at(-2)?.name === "webhooks.updateToken") {
                    return response({ ...hook, authToken: "DUMMY_SIGNING_MATERIAL" });
                }
                return response(hook);
            case "webhooks.updateToken":
                assert.equal(request.method, "PATCH");
                assert.equal(request.body, null);
                assert.equal(route.search, "");
                assert.equal(route.pathname, "/api/v1/workspaces/" + workspaceId + "/webhooks/" + hook.id + "/token");
                if (mode === "unchanged") return response(hook);
                if (mode === "stale") return response({ ...hook, authToken: "DUMMY_STALE" });
                hook.authToken = "DUMMY_CHANGED";
                if (mode === "lost-patch") throw Object.assign(new Error(callback), { cause: { code: hook.authToken } });
                if (mode === "other-hook") return response({ ...hook, id: existing.id });
                return response(hook);
            case "webhooks.update": {
                const { name, url, triggerSource, triggerSourceType, webhookEvent } = hook;
                assert.deepEqual(input, { name: name.slice(0, -1) + "b", url, triggerSource, triggerSourceType, webhookEvent });
                hook.name = input.name;
                return response(hook);
            }
            case "webhooks.searchLogs":
            case "webhooks.getWebhookEventStatusesWithLatestLog":
                if (op.method === "GET" && (mode === "lost-status" || mode === "lost-twice" || mode === "bad-status") &&
                    rows.filter((r) => r.name === op.name).length <= (mode === "lost-twice" ? 2 : 1)) {
                    if (mode === "bad-status") return response({}, 503);
                    row.status = null;
                    throw new TypeError("no_response");
                }
                if (mode === "log-error") return response({}, 503);
                if (mode === "unexpected" || (mode === "after" && hook.authToken === "DUMMY_CHANGED")) {
                    return response([{ requestBody: "DUMMY_BODY", responseBody: "DUMMY_BODY" }]);
                }
                return response([]);
            case "webhooks.delete":
                if (mode !== "retained") store.delete(id);
                return response(null);
            default: assert.fail("Unexpected operation " + op.name);
        }
    });
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "mock", fetch: send(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = {
        workspaceId, prefix, clients, workspace: { id: workspaceId, workspaceSettings: {}, featureSubscriptionType: "TRIAL" },
        mark(name, extra = {}) { marker = { case: name, ...extra }; },
        calls: () => rows.length, last: () => rows.at(-1),
    };
    const run = (verify = false) => rotate ? execute(ctx) : probeHookAccess(ctx, receive, verify);
    const clean = () => {
        assert.equal(store.size, Number(preexisting));
        if (preexisting) assert.deepEqual(store.get(existing.id), existing);
        assert.deepEqual(listener, { opens: 1, closes: 1 });
        assert.ok(!/trycloudflare|DUMMY_|Private Hook|a{24}|b{24}|f{24}|d{23}|authToken/.test(JSON.stringify(rows)));
    };
    return { rows, listener, run, clean, beforeRequest, ctx };
}

test("both managers exercise the six owner-targeted questions under confirmed visibility", async () => {
    const pairs = new Set();
    for (const rotate of [false, true]) {
        const { ctx, run, clean, rows } = sandbox(undefined, callback, rotate);
        Object.assign(ctx, { explicitManagers: true, managerEntryVisibility: "all" });
        await run();
        for (const row of rows.filter(r => r.case === "probe")) {
            assert.ok(["team_manager", "project_manager"].includes(row.role));
            if (row.name === "webhooks.create") assert.equal(row.entity.managerEntryVisibility, undefined);
            else {
                assert.equal(row.entity.managerEntryVisibility, "all");
                assert.equal(row.entity.subject, "other");
                assert.equal(row.status, 403);
                pairs.add(row.name + "/" + row.role);
            }
        }
        clean();
    }
    assert.equal(pairs.size, 12);
});

test("four roles exercise only fresh registrations and distinguish the creator after explicit refusals", async () => {
    const { run, rows, clean } = sandbox();
    assert.deepEqual(await run(), { supported: 6, restricted: 18, unknown: 0, mismatches: 0 });
    for (const role of roleNames) {
        const probes = rows.filter((r) => r.case === "probe" && r.role === role);
        assert.deepEqual(probes.map((r) => r.name), [
            "webhooks.create", "webhooks.get", "webhooks.update", "webhooks.searchLogs",
            "webhooks.getWebhookEventStatusesWithLatestLog", "webhooks.delete",
        ]);
        assert.deepEqual(probes[0].entity, { webhookEvent: "NEW_TAG" });
        for (const row of probes.slice(1)) {
            assert.deepEqual(row.entity, { webhookEvent: "NEW_TAG", subject: role === "owner" ? "self" : "other" });
        }
    }
    for (const label of ["hook-setup", "hook-cleanup"]) {
        assert.equal(rows.filter((r) => r.case === label && r.role === "owner").length, 3);
    }
    assert.equal(rows.filter((r) => r.observed === "hook-inventory-restored").length, 4);
    clean();
});

test("successful non-owner creates use that role's own registration until verified removal", async () => {
    const { run, rows, clean } = sandbox("allow-all");
    assert.equal((await run()).supported, 24);
    assert.equal(rows.filter((r) => r.entity?.subject === "self").length, 20);
    assert.equal(rows.filter((r) => r.name === "webhooks.create").length, 4);
    clean();
});

test("an inconclusive creation never invents a restriction or substitutes the owner's fixture", async () => {
    const { run, rows, clean } = sandbox("bad-request");
    assert.deepEqual(await run(), { supported: 6, restricted: 12, unknown: 1, mismatches: 0 });
    assert.deepEqual(rows.filter((r) => r.role === "member").map((r) => r.name), ["webhooks.create"]);
    clean();
});

test("incomplete inventory or an active tag listener stops before opening the relay", async () => {
    for (const mode of ["incomplete", "active"]) {
        const { run, rows, listener } = sandbox(mode);
        await assert.rejects(run(), /webhook_inventory_incomplete|other_tag_listener/);
        assert.equal(listener.opens, 0);
        assert.equal(rows.length, 1);
    }
});

test("a missing cleanup listing requires successful confirmation and never repeats DELETE", async () => {
    for (const rotate of [false, true]) {
        const { run, rows, clean } = sandbox("stale-list", callback, rotate);
        await run();
        const index = rows.findIndex(r => r.status === 404);
        assert.equal(rows[index - 1].name, "webhooks.delete");
        assert.equal(rows[index + 1].name, "webhooks.list");
        assert.equal(rows[index + 1].observed, "hook-inventory-restored");
        assert.equal(rows.filter(r => r.name === "webhooks.delete" && r.status === 200).length, 4);
        clean();

        const missing = sandbox("missing-list", callback, rotate);
        await assert.rejects(missing.run(), rotate ? /disposable_hook_unconfirmed/ : { statusCode: 404 });
        assert.equal(missing.rows.filter(r => r.status === 404).length, 2);
        assert.equal(missing.rows.filter(r => r.name === "webhooks.delete").length, 1);
        missing.clean();
    }
});

test("a malformed callback is closed before any registration", async () => {
    for (const url of ["https://example.invalid/" + "c".repeat(64), callback + "?other", callback + "/other"]) {
        const { run, rows, clean } = sandbox(undefined, url);
        await assert.rejects(run(), /invalid_receiver_url/);
        assert.equal(rows.length, 1);
        clean();
    }
});

test("lost POST, spoofed existing ID, failed logs or unexpected activity clean only the new registration", async () => {
    for (const mode of ["lost", "collision", "log-error", "unexpected"]) {
        const { run, rows, clean } = sandbox(mode);
        await assert.rejects(run());
        assert.equal(rows.filter((r) => r.name === "webhooks.create").length, 1);
        assert.equal(rows.filter((r) => r.name === "webhooks.delete" && r.case === "hook-cleanup").length, 1);
        clean();
    }
});

test("a successful DELETE without removal fails closed before the next role", async () => {
    const { run, rows, listener } = sandbox("retained");
    await assert.rejects(run(), /webhook_cleanup_unverified/);
    assert.equal(rows.filter((r) => r.name === "webhooks.create").length, 1);
    assert.equal(listener.closes, 1);
});

test("rotation checks four owner-created registrations and records only the independently verified PATCH outcomes", async () => {
    for (const mode of ["owner-only", "allow-all"]) {
        const { run, rows, clean } = sandbox(mode, callback, true);
        const allowed = mode === "allow-all" ? 4 : 1;
        assert.deepEqual(await run(), { supported: allowed, restricted: 4 - allowed, unknown: 0, mismatches: 0 });
        const probes = rows.filter((row) => row.case === "probe");
        assert.deepEqual(probes.map((row) => row.role), roleNames);
        assert.equal(new Set(probes.map((row) => row.request.path)).size, 4);
        for (const row of probes) {
            assert.equal(row.name, "webhooks.updateToken");
            assert.deepEqual(row.entity, { webhookEvent: "NEW_TAG", subject: row.role === "owner" ? "self" : "other" });
            assert.equal(row.observed, row.status === 200 ? "changed-and-confirmed" : "unchanged");
            assert.equal("body" in row.request, false);
            assert.match(row.request.path, /^\/workspaces\/0{23}1\/webhooks\/0{22}\d{2}\/token$/);
            const id = row.request.path.split("/")[4];
            assert.ok(rows.some((r) => r.name === "webhooks.create" && r.response.id === id && r.role === "owner"));
            assert.ok(rows.some((r) => r.name === "webhooks.delete" && r.request.path.endsWith("/" + id) && r.role === "owner"));
        }
        assert.equal(rows.filter((row) => row.observed === "hook-inventory-restored").length, 4);
        assert.equal(rows.filter((row) => row.case === "hook-activity").length, 16);
        clean();
    }
});

test("a read that still shows the old value is repeated without another PATCH", async () => {
    const { run, rows, clean } = sandbox("lagging", callback, true);
    assert.deepEqual(await run(), { supported: 1, restricted: 3, unknown: 0, mismatches: 0 });
    assert.equal(rows.filter((r) => r.name === "webhooks.updateToken").length, 4);
    assert.equal(rows.filter((r) => r.name === "webhooks.get").length, 13);
    clean();
});

test("a lost read-only status response permits one repeat, without repeating any mutation", async () => {
    for (const mode of ["lost-status", "lost-twice", "bad-status"]) {
        const { run, rows, clean } = sandbox(mode, callback, true);
        if (mode === "lost-status") await run();
        else await assert.rejects(run(), /disposable_hook_unconfirmed/);
        const reads = rows.filter((r) => r.name === "webhooks.getWebhookEventStatusesWithLatestLog");
        assert.equal(reads.length, mode === "lost-status" ? 9 : mode === "lost-twice" ? 2 : 1);
        assert.equal(reads.filter((r) => r.observed === "no-http-response").length, mode === "bad-status" ? 0 : 1);
        assert.equal(rows.filter((r) => r.name === "webhooks.updateToken").length, mode === "lost-status" ? 4 : 0);
        assert.equal(rows.filter((r) => r.name === "webhooks.create").length, mode === "lost-status" ? 4 : 1);
        clean();
    }
});

test("rotation only permits an initial owner workspace read before the guarded run", async () => {
    const { beforeRequest } = sandbox(undefined, callback, true);
    const url = new URL("https://api.clockify.me/api/v1/workspaces/" + workspaceId);
    const op = { name: "workspaces.get", method: "GET" };
    beforeRequest({ role: "owner", op, url });
    assert.throws(() => beforeRequest({ role: "member", op, url }));
    assert.throws(() => beforeRequest({ role: "owner", op, url, dataSent: {} }));
    assert.throws(() => beforeRequest({ role: "owner", op: { name: "webhooks.updateToken", method: "PATCH" }, url }));
});

test("rotation rejects changed registration and removal targets and rechecks the inventory immediately before mutation", async () => {
    for (const mode of ["changed-registration", "changed-removal", "appeared"]) {
        const { run, rows, listener } = sandbox(mode, callback, true);
        await assert.rejects(run());
        assert.equal(rows.filter((row) => row.name === "webhooks.create").length, mode === "changed-registration" ? 0 : 1);
        assert.equal(rows.filter((row) => row.name === "webhooks.updateToken").length, mode === "changed-removal" ? 1 : 0);
        assert.equal(rows.filter((row) => row.name === "webhooks.delete").length, mode === "appeared" ? 1 : 0);
        assert.ok(rows.every((row) => row.case !== "probe"));
        assert.equal(listener.closes, 1);
    }
});

test("rotation refuses existing registrations, an unconfirmed owner, a foreign recipient or a reused ID", async () => {
    for (const mode of ["existing", "no-owner", "wrong-owner", "wrong-recipient", "wrong-source", "reused"]) {
        const { run, rows, listener } = sandbox(mode, callback, true);
        await assert.rejects(run(), /disposable_hook_unconfirmed/);
        const allowed = mode === "reused" ? 1 : 0;
        assert.equal(rows.filter((row) => row.name === "webhooks.updateToken").length, allowed);
        assert.equal(rows.filter((row) => row.name === "webhooks.delete").length, allowed);
        assert.equal(rows.filter((row) => row.case === "probe").length, 0);
        if (["existing", "no-owner"].includes(mode)) assert.equal(listener.opens, 0);
        assert.equal(listener.closes, listener.opens);
    }
    const invalid = sandbox(undefined, callback + "?foreign", true);
    await assert.rejects(invalid.run());
    assert.ok(!invalid.rows.some((row) => row.name === "webhooks.create"));
    invalid.clean();
});

test("rotation requires the exact one-shot PATCH at dispatch and rejects all other targets or payloads", async () => {
    for (const mutate of [
        (wire) => { wire.role = "member"; },
        (wire) => { wire.url.pathname = "/api/v1/workspaces/" + workspaceId + "/webhooks/" + existing.id + "/token"; },
        (wire) => { wire.url.search = "?unexpected=1"; },
        (wire) => { wire.dataSent = {}; },
        (wire) => { wire.dataSent = { authToken: "DUMMY_BODY" }; },
        (wire) => { wire.op.method = "PUT"; },
        (wire) => { wire.op.name = "webhooks.update"; },
        undefined,
    ]) {
        const { run, rows, clean } = sandbox(mutate ? undefined : "retry", callback, true, mutate);
        await assert.rejects(run());
        assert.ok(!rows.some((row) => row.name === "webhooks.updateToken"));
        clean();
    }
});

test("rotation withholds evidence on activity, sparse responses, lost transport or cleanup failure", async () => {
    for (const mode of ["lost", "missing-value", "unexpected", "log-error", "unchanged", "stale", "other-hook", "lost-patch", "after", "retained"]) {
        const { run, rows, clean, listener } = sandbox(mode, callback, true);
        await assert.rejects(run(), (error) => error.message === "disposable_hook_unconfirmed" && !error.cause);
        assert.equal(rows.filter((r) => r.name === "webhooks.create").length, 1);
        assert.equal(rows.filter((r) => r.name === "webhooks.updateToken").length,
            ["lost", "missing-value", "unexpected", "log-error"].includes(mode) ? 0 : 1);
        assert.equal(rows.filter((r) => r.case === "probe").length, 0);
        assert.equal(rows.filter((r) => r.name === "webhooks.delete").length, 1);
        assert.equal(listener.closes, 1);
        if (mode !== "retained") clean();
    }
});
