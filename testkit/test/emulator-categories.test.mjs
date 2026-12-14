import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

const route = e => "/workspaces/" + e.workspaceId + "/expenses/categories";
const write = (actor, path, method, body) =>
    actor.fetch(path, { method, ...(body && { body: JSON.stringify(body) }) });

test("expense categories keep their wrapper and move between the active and archived lists", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const path = route(local);
    const member = local.asUser(local.fixtures.otherUserId, { settings: local.settings });
    const created = await write(local, path, "POST", { name: "Seaplane" });
    assert.equal(created.status, 201);
    const item = await created.json();
    assert.deepEqual(item, { name: "Seaplane", id: item.id, workspaceId: local.workspaceId, archived: false });
    const single = path + "/" + item.id;
    const denied = await write(member, single, "PUT", { name: "Other" });
    assert.equal(denied.status, 403);
    assert.deepEqual(await (await member.fetch(path + "?name=Seaplane")).json(), { count: 1, categories: [item] });
    const renamed = { ...item, name: "Rail" };
    assert.deepEqual(await (await write(local, single, "PUT", { name: "Rail" })).json(), renamed);
    assert.equal((await write(member, single + "/status", "PATCH", { archived: true })).status, 403);
    const archived = { ...renamed, archived: true };
    assert.deepEqual(await (await write(local, single + "/status", "PATCH", { archived: true })).json(), archived);
    assert.deepEqual(await (await local.fetch(path + "?name=Rail")).json(), { count: 0, categories: [] });
    const selected = path + "?archived=true&name=Rail";
    assert.deepEqual(await (await local.fetch(selected)).json(), { count: 1, categories: [archived] });
    assert.equal((await write(member, single, "DELETE")).status, 403);
    assert.equal((await write(local, single, "DELETE")).status, 204);
    assert.deepEqual(await (await local.fetch(selected)).json(), { count: 0, categories: [] });
});

test("unmeasured categories abstain and an exhausted owner budget cannot archive", async () => {
    const id = "4".repeat(24);
    const category = { id, name: "Hotels", archived: false };
    const seed = { expenseCategories: [category] };
    const local = createClockifyEmulator({ seed, rateLimit: { limit: 1, windowMs: 5000 } });
    const path = route(local);
    const item = path + "/" + id;
    assert.equal((await write(local, item, "DELETE")).status, 501);
    assert.equal((await write(local, item + "/status", "PATCH", { archived: false })).status, 501);
    assert.equal((await write(local, path, "POST", { name: "Meals", hasUnitPrice: true, priceInCents: 75 })).status, 501);
    assert.equal((await local.fetch(path + "?name=tels")).status, 501);
    assert.equal((await local.fetch(path + "?page=2")).status, 501);
    const filter = path + "?name=Hot&archived=false&page-size=200";
    assert.deepEqual(await (await local.fetch(filter)).json(), { count: 1, categories: [category] });
    assert.equal((await write(local, item + "/status", "PATCH", { archived: true })).status, 429);
    await local.advance(5000);
    assert.deepEqual(await (await local.fetch(filter)).json(), { count: 1, categories: [category] });
});

test("a category tied to a saved expense is outside the empty category controls", async () => {
    const id = "3".repeat(24);
    const local = createClockifyEmulator({ seed: {
        expenseCategories: [{ id, name: "Supplies", archived: true }],
        expenses: [{ id: "5".repeat(24), categoryId: id }],
    } });
    assert.equal((await write(local, route(local) + "/" + id, "DELETE")).status, 501);
    assert.ok(local.state.expenseCategories.some(row => row.id === id));
});
