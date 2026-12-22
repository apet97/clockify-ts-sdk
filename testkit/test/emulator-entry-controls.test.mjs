import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator, emulatorSettings, predictClockifyRequest } from "../emulator.mjs";

const capture = "spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json";
const modern = existsSync(new URL("../../" + capture, import.meta.url));
const roles = ["owner", "team_manager", "project_manager", "member"];
const path = e => "/workspaces/" + e.workspaceId + "/time-entries";
const context = e => ({ role: e.role, userId: e.userId, workspaceId: e.workspaceId,
    settings: e.settings, recordedSettings: e.recordedSettings, seed: e.state, scope: e.scope });
const post = (e, body) => e.fetch(path(e), { method: "POST", body: JSON.stringify(body) });

function receipt(source) {
    const [file, offset] = source.split("#rows/");
    return JSON.parse(readFileSync(new URL("../../" + file, import.meta.url))).rows[Number(offset)];
}

function manual(e, billable) {
    const projectId = e.fixtures.projects.public.id;
    const taskId = e.fixtures.tasks.public.id;
    e.state.projects.find(row => row.id === projectId).billable = billable;
    e.state.tasks.find(row => row.id === taskId).billable = billable;
    return { projectId, taskId, tagIds: [e.state.tags[0].id], description: "Client call",
        start: "2026-12-14T08:00:00Z", end: "2026-12-14T08:01:00Z" };
}

test("complete compact manual entries use a measured POST even without a Kiosk setting", async () => {
    for (const role of roles) {
        const e = createClockifyEmulator({ role, recordedSettings: "0.11" });
        const body = manual(e, false);
        const request = { method: "POST", path: path(e), body };
        const prediction = predictClockifyRequest(request, context(e));
        assert.equal(prediction.http, 201);
        const compact = { ...context(e), scope: { kiosk: undefined } };
        assert.equal(predictClockifyRequest(request, compact).http, 201);
        assert.equal(receipt(prediction.source).role, role);
        assert.equal(Object.hasOwn(receipt(prediction.source).request.body, "billable"), false);
        const created = await post(e, body);
        assert.equal(created.status, 201);
        assert.equal((await created.json()).billable, false);
        const explicit = await post(e, { ...body, billable: false });
        assert.equal(explicit.status, modern ? 201 : 501);
        if (modern) assert.equal(receipt(e.requests.at(-1).source).request.body.billable, false);
        const entries = structuredClone(e.state.entries);
        assert.equal((await post(e, { ...body, tagIds: [body.tagIds[0], body.tagIds[0]] })).status, 501);
        assert.deepEqual(e.state.entries, entries);
    }
});

test("omitted billability preserves the measured project, task and stored entry flags", async () => {
    for (const adminOnly of [false, true]) {
        const settings = { ...emulatorSettings(), onlyAdminsCanChangeBillableStatus: adminOnly };
        const e = createClockifyEmulator({ role: "member", settings });
        const body = manual(e, true);
        const created = await post(e, body);
        assert.equal(created.status, modern || !adminOnly ? 201 : 501);
        if (created.status === 201) {
            const reference = receipt(e.requests.at(-1).source);
            assert.equal(reference.request.body.billable, undefined);
            assert.equal(reference.response.billable, adminOnly);
            const saved = await created.json();
            assert.equal(saved.billable, adminOnly);
            assert.equal(e.state.entries.find(entry => entry.id === saved.id).billable, adminOnly);
        }
        // Without the setting an omitted flag is false whatever the project and task hold (entry-rules-2026-12-22.json).
        const entries = structuredClone(e.state.entries);
        e.state.tasks.find(t => t.id === body.taskId).billable = false;
        for (const next of [body, { ...body, billable: false }]) {
            const reply = await post(e, next);
            assert.equal(reply.status, adminOnly ? 501 : 201);
            if (!adminOnly) assert.equal((await reply.json()).billable, false);
        }
        if (adminOnly) assert.deepEqual(e.state.entries, entries);
    }
});

function linkedTarget(options = {}) {
    const e = createClockifyEmulator({ role: "owner", ...options });
    const entry = e.state.entries.find(r => r.id === e.fixtures.entries.other.id);
    const { projectId, taskId, tagIds } = manual(e, true);
    Object.assign(entry, { projectId, taskId, tagIds });
    const request = { method: "DELETE", path: path(e) + "/" + entry.id };
    return { e, entry, request, remove: () => e.fetch(request.path, { method: "DELETE" }) };
}

test("an owner needs a confirmed target and a failed DELETE preserves the entry and receipt", async () => {
    const { e, entry, request, remove } = linkedTarget({ rateLimit: { limit: 1, windowMs: 1000 } });
    const before = structuredClone(e.state.entries);
    assert.equal(predictClockifyRequest(request, context(e)).http, null);
    const read = await e.fetch(request.path);
    assert.equal(read.status, 200);
    assert.equal((await remove()).status, modern ? 429 : 501);
    assert.deepEqual(e.state.entries, before);
    await e.advance(1000);
    const entryReceipt = { method: "GET", status: 200, entry: await read.json() };
    const prediction = predictClockifyRequest(request, { ...context(e), entryReceipt });
    assert.equal(prediction.http, modern ? 204 : null);
    assert.equal((await remove()).status, modern ? 204 : 501);
    if (modern) {
        const prior = receipt(prediction.entryReceiptSource);
        const target = receipt(prediction.source);
        assert.equal(prior.status, 200);
        assert.equal(prior.method, "GET");
        assert.equal(prior.response.id, target.request.path.split("/").at(-1));
        assert.equal(prior.response.billable, false);
        assert.equal(target.method, "DELETE");
        assert.equal(target.status, 204);
        assert.equal(e.requests.at(-1).entryReceiptSource, prediction.entryReceiptSource);
        assert.deepEqual(e.state.entries, before.filter(row => row.id !== entry.id));
    } else assert.deepEqual(e.state.entries, before);
});

test("stale, speculative or unrelated confirmations cannot authorize an owner deletion", async () => {
    const { e, entry, request } = linkedTarget();
    const confirmed = { method: "GET", status: 200, entry: await (await e.fetch(request.path)).json() };
    const check = (entryReceipt, options, fields) =>
        predictClockifyRequest({ ...request, ...fields }, { ...context(e), entryReceipt, ...options }).http;
    assert.equal(check(confirmed), modern ? 204 : null);
    for (const extra of [{ method: "POST" }, { status: 404 }, { entry: { ...entry, id: "different" } }]) {
        assert.equal(check({ ...confirmed, ...extra }), null);
    }
    assert.equal(check(confirmed, {}, { query: { force: "true" } }), null);
    assert.equal(check(confirmed, {}, { body: {} }), null);
    assert.equal(check(confirmed, { settings: { ...e.settings, forceDescription: undefined } }), null);
    assert.equal(check(confirmed, { role: "member" }), null);
    for (const change of [{ billable: true }, { isLocked: true }, { approved: true }, { kioskId: "kiosk" },
        { customFieldValues: [{}] }, { timeInterval: { ...entry.timeInterval, end: null } }]) {
        const altered = { ...entry, ...change };
        assert.equal(check({ ...confirmed, entry: altered }, { seed: { ...e.state, entries: [altered] } }), null);
    }
    entry.description = "Edited after read";
    assert.equal(check(confirmed), null);
});

/** A delete that a recording of the same target confirms cites that recording. The measured entry rules admit the others. */
async function deletes({ e, remove }, confirmed) {
    const reply = await remove();
    assert.equal(reply.status, 204);
    assert.equal(reply.headers.get("X-Clockify-Emulator"), "observed");
    assert.equal(e.requests.at(-1).source === "spec/evidence/recordings/entry-rules-2026-12-22.json#/rows/83", !(confirmed && modern));
}

test("a different settings profile requires its own target confirmation", async () => {
    for (const again of [false, true]) {
        const { e, request, remove } = linkedTarget();
        assert.equal((await e.fetch(request.path)).status, 200);
        e.settings.forceProjects = true;
        if (again) assert.equal((await e.fetch(request.path)).status, 200);
        await deletes({ e, remove }, again);
    }
});

test("a member read cannot confirm an owner delete", async () => {
    const reader = { id: "reader", name: "Reader", status: "ACTIVE", roles: [] };
    for (const owned of [false, true]) {
        const { e, entry, request, remove } = linkedTarget({ seed: { users: [reader] } });
        for (const id of [entry.userId, reader.id]) {
            assert.equal((await e.asUser(id, { settings: e.settings }).fetch(request.path)).status, 200);
        }
        if (owned) assert.equal((await e.fetch(request.path)).status, 200);
        await deletes({ e, remove }, owned);
    }
});

test("the prediction of an entry update with a tag speaks for itself alone, because the twin answers that update", async () => {
    const e = createClockifyEmulator();
    const interval = { start: "2026-12-14T08:00:00Z", end: "2026-12-14T08:01:00Z" };
    const { id } = await (await post(e, { ...interval, description: "Call", billable: false })).json();
    const request = { method: "PUT", path: path(e) + "/" + id,
        body: { ...interval, description: "Call", billable: false, tagIds: [e.state.tags[0].id] } };

    const { status, parameter, reason } = predictClockifyRequest(request, context(e));
    assert.deepEqual([status, parameter], ["unknown", "body.tagIds"]);
    assert.match(reason, /^This prediction covers an update only when .* The twin itself answers more updates\.$/);
    assert.equal((await e.fetch(request.path, { method: "PUT", body: JSON.stringify(request.body) })).status, 200);
});
