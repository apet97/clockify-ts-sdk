import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { differences, sameAnswers, sameReply } from "./recorded-session.mjs";

const route = e => "/workspaces/" + e.workspaceId + "/expenses/categories";
const recorded = file => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + file + ".json", import.meta.url), "utf8")).rows;
const write = (actor, path, method, body) =>
    actor.fetch(path, { method, ...(body && { body: JSON.stringify(body) }) });

test("expense categories keep their wrapper and move between the active and archived lists", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const path = route(local);
    const member = local.asUser(local.fixtures.otherUserId, { settings: local.settings });
    const created = await write(local, path, "POST", { name: "Seaplane" });
    assert.equal(created.status, 201);
    const item = await created.json();
    assert.deepEqual(item, { name: "Seaplane", id: item.id, workspaceId: local.workspaceId, archived: false, hasUnitPrice: false, priceInCents: 0, unit: "" });
    const single = path + "/" + item.id;
    const denied = await write(member, single, "PUT", { name: "Other" });
    assert.equal(denied.status, 403);
    assert.deepEqual(await (await member.fetch(path + "?name=Seaplane")).json(), { count: 1, categories: [item] });
    const renamed = { ...item, name: "Rail" };
    assert.deepEqual(await (await write(local, single, "PUT", { name: "Rail" })).json(), renamed);
    assert.equal((await write(member, single + "/status", "PATCH", { archived: true })).status, 403);
    const archived = { ...renamed, archived: true };
    assert.deepEqual(await (await write(local, single + "/status", "PATCH", { archived: true })).json(), archived);
    // Without `archived` the list holds both kinds.
    assert.deepEqual(await (await local.fetch(path + "?name=Rail")).json(), { count: 1, categories: [archived] });
    assert.deepEqual(await (await local.fetch(path + "?archived=false&name=Rail")).json(), { count: 0, categories: [] });
    const selected = path + "?archived=true&name=Rail";
    assert.deepEqual(await (await local.fetch(selected)).json(), { count: 1, categories: [archived] });
    assert.equal((await write(member, single, "DELETE")).status, 403);
    assert.equal((await write(local, single, "DELETE")).status, 204);
    assert.deepEqual(await (await local.fetch(selected)).json(), { count: 0, categories: [] });
});

test("an archived category becomes active again, and names may differ only in letter case", async () => {
    const categoryReply = (body, { request }) => request.path.includes("/categories") ? body ?? undefined : undefined;
    await sameAnswers("live-expense-writes", categoryReply);
    // The rows about other records of this recording belong to other tests.
    await sameAnswers("live-small-refusals", categoryReply, /^(?!categor)/);
});

test("with expenses off no caller reads or changes a category", async () => {
    // Recorded in capabilities-sweep-targets-expenses-20261213221233896.json (rows 64 to 78) and -20261214020659164.json (rows 1149 and 1234).
    const id = "4".repeat(24), category = { id, name: "Hotels", archived: true };
    const local = createClockifyEmulator({ seed: { expenseCategories: [category] }, rateLimit: false });
    const path = route(local), item = path + "/" + id;
    local.settings.expensesEnabled = false;
    for (const [target, method, body] of [[path, "GET"], [path, "POST", { name: "Meals" }], [item, "PUT", { name: "Meals" }],
        [item + "/status", "PATCH", { archived: false }], [item, "DELETE"]]) {
        const response = await write(local, target, method, body);
        assert.equal(response.status, 403, method);
        assert.equal((await response.json()).code, 501, method);
    }
    assert.deepEqual(local.state.expenseCategories.at(-1), category);
});

test("a category request outside the recordings is not answered, and an exhausted budget cannot archive", async () => {
    const id = "4".repeat(24), category = { id, name: "Hotels", archived: false };
    const local = createClockifyEmulator({ seed: { expenseCategories: [category] }, rateLimit: { limit: 1, windowMs: 5000 } });
    const path = route(local), item = path + "/" + id;
    for (const [target, method, body, parameter] of [[path, "POST", { name: "Meals", priceInCents: true, unit: "km" }, "body.priceInCents"],
        [path, "POST", { name: "Meals", hasUnitPrice: true }, "body.unit"], [item, "PUT", { name: "Meals", priceInCents: 5 }, "body.unit"], [path + "?sort-column=UNIT", "GET", undefined, "query.sort-column"], [path + "?status=x", "GET", undefined, "query.status"]]) {
        const response = await write(local, target, method, body);
        assert.equal(response.status, 501, target);
        assert.equal((await response.json()).parameter, parameter);
    }
    const listed = async () => (await (await local.fetch(path + "?name=TEL")).json()).categories.map(row => row.archived);
    assert.deepEqual(await listed(), [false]);
    assert.equal((await write(local, item + "/status", "PATCH", { archived: true })).status, 429);
    await local.advance(5000);
    assert.deepEqual(await listed(), [false]);
});

test("a category write or a sort that no recording has gets a 501 that names the value, and changes nothing", async () => {
    const id = "4".repeat(24), other = "5".repeat(24);
    const seed = { expenseCategories: [{ id, name: "Hotels", archived: true }, { id: other, name: "Meals", archived: false }] };
    const local = createClockifyEmulator({ seed, rateLimit: false });
    const path = route(local), status = "/status", before = structuredClone(local.state.expenseCategories);
    for (const [target, method, body, parameter] of [
        [path, "POST", { name: "Taxi", colour: "red" }, "body.colour"], [path + "/" + other, "PUT", { name: "Meals", archived: true }, "body.archived"],
        [path + "/" + other + status, "PATCH", { archived: true, name: "Meals" }, "body.name"], [path + "?sort-column=NAME&sort-order=UP", "GET", undefined, "query.sort-order"],
        [path + "?sort-column=NAME", "GET", undefined, "query.sort-order"], [path + "?sort-order=UP", "GET", undefined, "query.sort-order"],
        [path + "?sort-column=ID&sort-order=ASCENDING", "GET", undefined, "query.sort-column"]]) {
        const response = await write(local, target, method, body);
        assert.equal(response.status, 501, method + " " + JSON.stringify(body) + " " + target);
        assert.equal((await response.json()).parameter, parameter);
    }
    assert.deepEqual(local.state.expenseCategories, before);
    // Recorded: an empty body makes an archived category active, like the flag false (omissions-expense-owner.json rows 24 to 27).
    const restored = await write(local, path + "/" + id + status, "PATCH", {});
    assert.equal(restored.status, 200);
    assert.equal((await restored.json()).archived, false);
    const sorted = async order => (await (await local.fetch(path + "?name=el&sort-column=NAME&sort-order=" + order)).json()).categories.map(row => row.name);
    assert.deepEqual([await sorted("ASCENDING"), await sorted("DESCENDING")], [["Hotels", "Mock Travel"], ["Mock Travel", "Hotels"]]);
});

test("a category with a price needs a unit only when it has a unit price, and an order without a column sorts the list by name", async () => {
    const seen = [], observed = (row, reply) => seen.push(row.case) && sameReply(row, reply);
    assert.deepEqual(await differences("live-category-forms", ({ request }) => request.path.includes("/expenses/categories"), observed), []);
    // A new category with a price and without the flag.
    assert.deepEqual(await differences("live-small-gaps", ({ request }) => request.path.includes("/expenses/categories"), observed), []);
    assert.deepEqual(seen, ["price-without-unit", "price-without-unit.update", "category.c", "category.a", "list.no-sort", "list.only-order.DESCENDING", "list.only-order.ASCENDING", "list.name.DESCENDING",
        "category.create", "category.read"]);
});

test("a category is archived twice, restored, and renamed to another one's name in other letter case, as recorded", async () => {
    const local = createClockifyEmulator({ rateLimit: false }), path = route(local), ids = new Map();
    /** Sends the recorded request and compares the reply, but for its IDs. */
    async function replay(row) {
        const id = row.request.path.split("/")[5], target = path + (id ? "/" + ids.get(id) : "") + (row.path.endsWith("/status") ? "/status" : "");
        const response = await write(local, target + (row.request.query ? "?" + new URLSearchParams(row.request.query) : ""), row.method, row.request.body);
        const reply = await response.json(), shown = value => value.id ? { ...value, id: undefined, workspaceId: undefined } : value;
        const [actual, expected] = [reply, row.response].map(body => body.categories ? { ...body, categories: body.categories.map(shown) } : shown(body));
        assert.equal(response.status, row.status, row.case);
        assert.deepEqual(actual, expected, row.case);
        if (row.method === "POST") ids.set(row.response.id, reply.id);
    }
    for (const row of recorded("live-expense-writes").slice(11, 36)) await replay(row);
    for (const row of recorded("live-small-refusals").slice(4, 11)) await replay(row);
});
