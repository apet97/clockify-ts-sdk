import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator, predictClockifyRequest } from "../emulator.mjs";

const full = existsSync(new URL("../../spec/evidence/cassettes/elevation/" +
    "capabilities-sweep-full-baseline-20261214001756817.json", import.meta.url));
const route = local => "/workspaces/" + local.workspaceId + "/expenses";
const input = (local, userId = local.userId) => ({
    amount: 1, billable: false, userId, categoryId: local.state.expenseCategories[0].id,
    date: "2026-12-16T11:50:00Z", notes: "Airport bus",
});
const asMember = local => local.asUser(local.fixtures.otherUserId, {
    settings: local.settings, recordedSettings: local.recordedSettings,
});
function form(fields) {
    const data = new globalThis.FormData();
    for (const [name, value] of Object.entries(fields)) data.append(name, value);
    return data;
}
const send = (actor, path, fields) => actor.fetch(path, { method: "POST", body: form(fields) });
const edit = (actor, path, fields) => actor.fetch(path, { method: "PUT", body: form({ ...fields, changeFields: "NOTES" }) });
async function create(local, fields) {
    const response = await send(local, route(local), fields);
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("X-Clockify-Emulator"), "observed");
    return response.json();
}

test("a multipart expense belongs to the selected user and holds its category until deletion", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const member = asMember(local);
    const base = route(local);
    const category = await (await local.fetch(base + "/categories", {
        method: "POST", body: JSON.stringify({ name: "Transit" }),
    })).json();
    const fields = { ...input(local, member.userId), categoryId: category.id };
    const denied = await send(member, base, fields);
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, 403);
    assert.equal(local.state.expenses.length, 0);
    const item = await create(local, fields);
    assert.deepEqual(item, {
        id: item.id, workspaceId: local.workspaceId, categoryId: category.id, userId: member.userId,
        quantity: 1, notes: fields.notes, billable: false, date: fields.date,
        fileId: null, taskId: null, projectId: null, locked: false,
    });
    const path = base + "/" + item.id;
    const target = local.state.users.find(user => user.id === member.userId);
    target.status = "INACTIVE";
    assert.equal((await local.fetch(path, { method: "DELETE" })).status, 501);
    target.status = "ACTIVE";
    const archive = () => local.fetch(base + "/categories/" + category.id + "/status", {
        method: "PATCH", body: JSON.stringify({ archived: true }),
    });
    assert.equal((await archive()).status, 501);
    const corrected = { ...fields, notes: "Airport bus – return" };
    assert.equal((await edit(member, path, corrected)).status, 403);
    assert.deepEqual(await (await member.fetch(path)).json(), item);
    const saved = await edit(local, path, corrected);
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { ...item, notes: corrected.notes });
    assert.deepEqual(await (await member.fetch(path)).json(), { ...item, notes: corrected.notes });
    const deleted = await member.fetch(path, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    assert.equal(await deleted.text(), "");
    assert.equal(local.state.expenses.length, 0);
    assert.equal((await local.fetch(path)).status, 501);
    assert.equal((await archive()).status, 200);
    assert.equal(JSON.stringify(local.requests).includes(fields.notes), false);
});

test("another user's readable expense cannot be transferred, changed or deleted by a member", async t => {
    const local = createClockifyEmulator({ rateLimit: false });
    const member = asMember(local);
    t.after(() => local.close());
    const url = await local.listen();
    const fields = input(local);
    const response = await fetch(url + route(local), { method: "POST", body: form(fields) });
    assert.equal(response.status, 201);
    const item = await response.json();
    const path = route(local) + "/" + item.id;
    assert.deepEqual(await (await member.fetch(path)).json(), item);
    const edited = { ...fields, notes: "Taxi" };
    for (const refused of [
        await send(member, route(local), fields),
        await edit(member, path, edited),
        await member.fetch(path, { method: "DELETE" }),
    ]) {
        assert.equal(refused.status, 403);
        assert.equal((await refused.json()).code, 501);
    }
    assert.equal((await edit(member, path, { ...edited, userId: member.userId })).status, 501);
    assert.deepEqual(await (await fetch(url + path)).json(), item);
    assert.equal((await local.fetch(path, { method: "DELETE" })).status, 200);
});

test("unsupported expense bodies, references and dates stay unknown without consuming quota", async () => {
    const local = createClockifyEmulator({ rateLimit: { limit: 1, windowMs: 5000 } });
    const fields = input(local);
    const base = route(local);
    const post = body => local.fetch(base, { method: "POST", body });
    const duplicate = form(fields);
    duplicate.append("userId", fields.userId);
    const empty = form(fields);
    empty.append("file", new globalThis.Blob([]), "example.png");
    const text = form(fields);
    text.append("file", "example.png");
    const redacted = { ...fields };
    delete redacted.notes;
    assert.equal(predictClockifyRequest({ method: "POST", path: base, body: redacted }, {
        workspaceId: local.workspaceId, role: local.role, userId: local.userId,
        settings: local.settings, recordedSettings: local.recordedSettings, seed: local.state,
    }).http, null);
    for (const body of [duplicate, empty, text, form(redacted), JSON.stringify(fields), form({ ...fields, notes: "" }),
        form({ ...fields, notes: "x".repeat(3001) }), form({ ...fields, amount: "1.5" }),
        form({ ...fields, billable: true }), form({ ...fields, categoryId: "missing" }),
        form({ ...fields, userId: "missing" }), form({ ...fields, date: "2026-02-30T00:00:00Z" }),
        form({ ...fields, projectId: local.fixtures.projects.public.id }), form({ ...fields, taskId: "" })]) {
        const response = await post(body);
        assert.equal(response.status, 501);
        assert.equal(response.headers.get("X-Clockify-Emulator"), "unknown");
    }
    const invalid = await local.fetch(base, {
        method: "POST", headers: { "Content-Type": "multipart/form-data; boundary=test" }, body: "missing",
    });
    assert.equal(invalid.status, 501);
    assert.equal((await post(form({ ...fields, notes: "x".repeat(1048576) }))).status, 501);
    const category = local.state.expenseCategories[0];
    category.hasUnitPrice = true;
    assert.equal((await post(form(fields))).status, 501);
    category.hasUnitPrice = false;
    category.archived = true;
    assert.equal((await post(form(fields))).status, 501);
    category.archived = false;
    const item = await create(local, fields);
    const path = base + "/" + item.id;
    assert.equal((await edit(local, path, { ...fields, notes: "Deferred" })).status, 429);
    assert.equal((await local.fetch(path, { method: "DELETE" })).status, 429);
    assert.equal((await post(form(fields))).status, 429);
    assert.deepEqual(local.state.expenses, [item]);
    await local.advance(5000);
    assert.equal((await local.fetch(path, { method: "DELETE" })).status, 200);
});

test("edits require a notes change on the exact unlocked expense and no other fields", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const fields = input(local);
    const item = await create(local, fields);
    const path = route(local) + "/" + item.id;
    const changed = { ...fields, notes: "Other", changeFields: "NOTES" };
    const repeated = form(changed);
    repeated.append("changeFields", "AMOUNT");
    for (const body of [repeated, form({ ...changed, date: "2026-12-16T11:55:00Z" }),
        form({ ...changed, changeFields: "DATE" }), form({ ...changed, categoryId: "other" }),
        form({ ...changed, notes: fields.notes }), form({ ...fields, notes: "Missing change" })]) {
        assert.equal((await local.fetch(path, { method: "PUT", body })).status, 501);
    }
    assert.equal((await local.fetch(path + "?hydrated=true")).status, 501);
    assert.equal((await local.fetch(route(local) + "?page-size=5")).status, 501);
    for (const patch of [{ locked: true }, { fileId: "file" }, { projectId: "project" },
        { approvalStatus: "APPROVED" }, { invoiced: true }, { quantity: 2 }, { billable: true }]) {
        local.state.expenses[0] = { ...item, ...patch };
        // A receipt is visible to a read; it still blocks edits and deletes.
        assert.equal((await local.fetch(path)).status, patch.fileId ? 200 : 501);
        assert.equal((await edit(local, path, changed)).status, 501);
        assert.equal((await local.fetch(path, { method: "DELETE" })).status, 501);
        assert.deepEqual(local.state.expenses, [{ ...item, ...patch }]);
    }
    local.state.expenses[0] = item;
    const context = { workspaceId: local.workspaceId, userId: local.userId, role: local.role,
        settings: local.settings, recordedSettings: local.recordedSettings, seed: local.state };
    assert.equal(predictClockifyRequest({ method: "PUT", path, body: changed }, context).http, 200);
    assert.equal(predictClockifyRequest({ method: "DELETE", path }, {
        ...context, settings: { ...local.settings, lockTimeEntries: "2026-12-17T00:00:00Z" },
    }).http, null);
    local.state.users.find(row => row.id === item.userId).status = "INACTIVE";
    assert.equal((await local.fetch(path, { method: "DELETE" })).status, 501);
    assert.deepEqual(local.state.expenses, [item]);
});

test("a team manager's assignment applies only to the saved user and must agree with the roster", async () => {
    const managed = { id: "5".repeat(24), status: "ACTIVE", name: "Traveler", roles: [] };
    const manager = { id: "6".repeat(24), status: "ACTIVE", name: "Manager",
        roles: [{ role: "TEAM_MANAGER", entities: [{ type: "USER", id: managed.id }] }] };
    const local = createClockifyEmulator({ seed: { users: [managed, manager] }, rateLimit: false });
    const assigned = await create(local, input(local, managed.id));
    const unassigned = await create(local, input(local));
    const remove = (item, userId, managedUser) => local.asUser(manager.id, {
        settings: { ...local.settings, canManagerEditUsersTime: true }, recordedSettings: local.recordedSettings,
        scope: { userId, managedUser },
    }).fetch(route(local) + "/" + item.id, { method: "DELETE" });
    assert.equal((await remove(unassigned, managed.id, true)).status, 501);
    assert.equal((await remove(unassigned, local.userId, true)).status, 501);
    assert.equal((await remove(assigned, managed.id, false)).status, 501);
    assert.equal((await remove(unassigned, local.userId, false)).status, full ? 403 : 501);
    assert.deepEqual(local.state.expenses, [assigned, unassigned]);
    assert.equal((await remove(assigned, managed.id, true)).status, full ? 200 : 501);
    assert.deepEqual(local.state.expenses, full ? [unassigned] : [assigned, unassigned]);
});

test("a disabled workspace preserves existing expenses and never fabricates list contents", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const fields = input(local);
    const item = await create(local, fields);
    const base = route(local);
    const path = base + "/" + item.id;
    local.settings.expensesEnabled = false;
    for (const response of [await send(local, base, fields), await local.fetch(path),
        await edit(local, path, { ...fields, notes: "Later" }), await local.fetch(path, { method: "DELETE" }),
        await local.fetch(base + "?page-size=5")]) {
        assert.equal(response.status, full ? 403 : 501);
    }
    // With the module off every list read is refused before its filters (spec/evidence/recordings/settings-variation.json).
    assert.equal((await local.fetch(base + "?page-size=5&project-id=other")).status, 403);
    assert.equal((await local.fetch(base + "?page-size=200&user-id=" + local.userId)).status, 403);
    assert.deepEqual(local.state.expenses, [item]);
});

test("a receipt denial binds the file to the expense without simulating a successful download", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const member = asMember(local);
    const item = await create(local, input(local));
    const path = route(local) + "/" + item.id;
    const fileId = "a".repeat(24) + ".9876543210.png";
    const receipt = path + "/files/" + fileId;
    assert.equal((await member.fetch(receipt)).status, 501);
    local.state.expenses[0].fileId = fileId;
    assert.equal((await member.fetch(receipt)).status, 403);
    assert.equal((await local.fetch(receipt)).status, 501);
    assert.equal((await local.fetch(path, { method: "DELETE" })).status, 501);
    assert.equal(local.state.expenses[0].fileId, fileId);
});

test("a receipt uploaded with an expense gets its own file ID and downloads as the uploaded bytes", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const body = form(input(local));
    body.append("file", new globalThis.Blob(["receipt bytes"], { type: "image/png" }), "receipt.png");
    const response = await local.fetch(route(local), { method: "POST", body });
    assert.equal(response.status, 201);
    const item = await response.json();
    assert.equal(typeof item.fileId, "string");
    assert.notEqual(item.fileId, item.id);
    const path = route(local) + "/" + item.id;
    assert.equal((await local.fetch(path)).status, 200);
    const download = await local.fetch(path + "/files/" + item.fileId);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("Content-Type"), "image/png");
    assert.equal(await download.text(), "receipt bytes");
    assert.equal((await local.fetch(path + "/files/" + "b".repeat(24))).status, 501);
});
