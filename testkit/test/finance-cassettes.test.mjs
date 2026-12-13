import assert from "node:assert/strict";
import { Blob } from "node:buffer";
import test from "node:test";

import { createRecorder, createReplay, projectEvidence } from "../cassettes.mjs";

const workspaceId = "a".repeat(24);
const categoryId = "b".repeat(24);
const userId = "c".repeat(24);
const expenseId = "d".repeat(24);
const alias = "e".repeat(24);
const masked = "1".padStart(24, "0");
const address = (workspace) => "https://api.clockify.me/api/v1/workspaces/" + workspace;
const root = address(workspaceId);
const notes = "zz-sdk-test-20261210120102003-team-manager-other";
const date = "2026-12-10T12:00:00Z";
const expense = { amount: 1, billable: false, categoryId, userId, date };
const update = { changeFields: "NOTES", notes: notes + "-edit" };
const line = {
    description: "zz-sdk-test-20261210120102003-owner-line",
    applyTaxes: "NONE", itemType: "Service", quantity: 100, unitPrice: 0,
};

function form(extra = {}) {
    const body = new globalThis.FormData();
    for (const [key, value] of Object.entries({ ...expense, notes, ...extra })) body.set(key, String(value));
    return body;
}
const json = (body) => ({ method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });

test("records only projected expense data and replays equivalent forms across boundaries and workspace aliases", async () => {
    const credential = "zz-sdk-test-private-key";
    const sent = [];
    const recorder = createRecorder({
        workspaceId,
        async fetch(request) {
            assert.equal(request.redirect, "error");
            const data = await request.formData();
            sent.push(data.get("notes"));
            return Response.json({
                id: expenseId, workspaceId, categoryId, userId, notes: data.get("notes"), description: data.get("notes"),
                name: credential, email: "private@example.invalid", attachment: "private attachment", billable: false,
            }, { status: request.method === "POST" ? 201 : 200, headers: { "Set-Cookie": "session=private" } });
        },
    });
    const headers = { "X-Api-Key": credential, "X-Addon-Token": "private token" };
    const original = await recorder.fetch(root + "/expenses", { method: "POST", headers, body: form() });
    assert.equal((await original.json()).notes, notes);
    await recorder.fetch(root + "/expenses/" + expenseId, { method: "PUT", headers, body: form(update) });
    assert.deepEqual(sent, [notes, update.notes]);
    const serialized = JSON.stringify(recorder.cassette());
    for (const raw of [workspaceId, categoryId, userId, expenseId, notes, credential]) assert.equal(serialized.includes(raw), false);
    assert.doesNotMatch(serialized, /private|cookie|multipart|boundary|token|attachment|api-key/i);
    const tape = JSON.parse(serialized);
    const [create, edit] = tape.rows;
    const body = create.request.body;
    assert.equal(body.amount, 1);
    assert.equal(body.billable, false);
    assert.equal(body.date, date);
    assert.notEqual(body.categoryId, body.userId);
    assert.equal(body.categoryId, create.response.categoryId);
    assert.equal(body.userId, create.response.userId);
    assert.equal(edit.request.body.changeFields, "NOTES");
    assert.equal(edit.request.path, "/workspaces/" + masked + "/expenses/" + create.response.id);
    const replay = createReplay(tape, { workspaceId: alias });
    const createUrl = address(alias) + "/expenses";
    const projected = { categoryId: body.categoryId, userId: body.userId };
    for (const change of [
        { categoryId: body.userId }, { userId: body.categoryId }, { date: "2026-12-10T12:01:00Z" },
        { notes: notes.replace("other", "self") },
    ]) {
        await assert.rejects(replay.fetch(createUrl, { method: "POST", body: form({ ...projected, ...change }) }), /mismatch/);
    }
    await assert.rejects(replay.fetch(createUrl, json(body)), /mismatch/);
    assert.equal(replay.remaining, 2);
    const result = await replay.fetch(createUrl, { method: "POST", body: form(projected) });
    assert.equal(result.status, 201);
    assert.equal((await result.json()).workspaceId, alias);
    const editUrl = createUrl + "/" + create.response.id;
    await assert.rejects(replay.fetch(editUrl, { method: "PUT", body: form({ ...projected, changeFields: "NOTES" }) }), /mismatch/);
    assert.equal(replay.remaining, 1);
    assert.equal((await replay.fetch(editUrl, { method: "PUT", body: form({ ...projected, ...update }) })).status, 200);
    replay.assertDone();
});

test("rejects malformed, file, duplicate, foreign, billable and unrecognized forms before any dispatch", async () => {
    let calls = 0;
    const recorder = createRecorder({ workspaceId, fetch() { calls++; return Response.json({}); } });
    const path = root + "/expenses";
    const target = path + "/" + expenseId;
    const post = (body) => ({ method: "POST", body });
    const duplicate = form();
    duplicate.append("billable", "false");
    const file = form();
    file.set("notes", new Blob(["private"]), "private.txt");
    const incomplete = form();
    incomplete.delete("categoryId");
    for (const [url, init] of [
        [path, post(file)], [path, post(duplicate)], [path, post(incomplete)],
        [path, { ...post("private"), headers: { "Content-Type": "multipart/form-data; boundary=private" } }],
        [target, post(form())], [target, { method: "PATCH", body: form(update) }],
        [target, { method: "PUT", body: form() }], [target, { method: "PUT", body: form({ changeFields: "USER" }) }],
        [path + "?secret=private", post(form())], [root + "/projects", post(form())],
        [path + "/categories", { method: "PUT", body: form(update) }],
        [address(alias) + "/expenses", post(form())], ["https://reports.api.clockify.me/v1/workspaces/" + workspaceId + "/expenses", post(form())],
        ...[
            { amount: 2 }, { billable: true }, { changeFields: "NOTES" }, { workspaceId: alias }, { notes: "private" },
            { categoryId: "private" }, { userId: "private" }, { date: "2026-02-30T10:00:00Z" }, { extra: "private" },
        ].map((extra) => [path, post(form(extra))]),
    ]) {
        await assert.rejects(recorder.fetch(url, init), (error) => {
            assert.doesNotMatch(error.message, /private|https|multipart|boundary/);
            return true;
        });
    }
    assert.equal(calls, 0);
    assert.equal(recorder.cassette().rows.length, 0);
});

test("only invoice-item DELETE accepts a positive int32 order and retains exact order when replayed", async () => {
    let sent = 0;
    const recorder = createRecorder({ workspaceId, fetch() { sent++; return new Response(null, { status: 204 }); } });
    const path = "/invoices/" + expenseId + "/items/";
    const target = root + path;
    const remove = { method: "DELETE" };
    for (const order of ["0", "01", "-1", "1.2", "2147483648", "99999999999", userId, masked, "1/users", "import", "%31"]) {
        await assert.rejects(recorder.fetch(target + order, remove), /outside/);
    }
    for (const url of [
        root + "/projects/2", root + "/invoices/2/items/3", root + "/invoices/projects/items/3", root + "/expenses/" + expenseId + "/items/2",
        address(alias) + path + "2", target + "2?query=private",
    ]) await assert.rejects(recorder.fetch(url, remove), /outside/);
    await assert.rejects(recorder.fetch(target + "2", { ...remove, body: "{}" }), /outside/);
    for (const method of ["GET", "POST", "PUT", "PATCH"]) await assert.rejects(recorder.fetch(target + "2", { method }), /outside/);
    assert.equal(sent, 0);
    const orders = ["1", "34", "2147483647"];
    for (const order of orders) await recorder.fetch(target + order, remove);
    const tape = recorder.cassette();
    const { path: project } = projectEvidence(workspaceId);
    const base = "/workspaces/" + workspaceId + path;
    assert.deepEqual(tape.rows.map((row) => row.request.path), orders.map((order) => project(base + order)));
    assert.equal(JSON.stringify(tape).includes(expenseId), false);
    const replay = createReplay(tape);
    const recorded = "https://api.clockify.me/api/v1" + project(base.slice(0, -1)) + "/";
    await assert.rejects(replay.fetch(recorded + "3", remove), /mismatch/);
    assert.equal(replay.remaining, orders.length);
    for (const order of orders) assert.equal((await replay.fetch(recorded + order, remove)).status, 204);
    replay.assertDone();
});

test("keeps the zero-price invoice request separate from unrelated JSON and preserves invoice imports", async () => {
    const recorder = createRecorder({ workspaceId, fetch: () => Response.json({}) });
    const route = "/invoices/" + expenseId + "/items";
    await recorder.fetch(root + route, json(line));
    await recorder.fetch(root + route + "/import", json({ quantity: 100, unitPrice: 0, itemType: "Service" }));
    const tape = recorder.cassette();
    assert.deepEqual(tape.rows[0].request.body, line);
    assert.deepEqual(tape.rows[1].request.body, {});
    const replay = createReplay(tape);
    const target = "https://api.clockify.me/api/v1" + tape.rows[0].request.path;
    await assert.rejects(replay.fetch(target, json({ ...line, quantity: 99 })), /mismatch/);
    await replay.fetch(target, json(line));
    await replay.fetch(target + "/import", json({}));
    replay.assertDone();
});

test("accepts projected elevation finance rows as JSON or the exact limited SDK form and invoice payload", async () => {
    const path = "/workspaces/" + masked;
    const root = address(masked);
    const rows = [
        ["createExpense", "POST", "/expenses", expense],
        ["updateExpense", "PUT", "/expenses/" + expenseId, { ...expense, changeFields: "NOTES" }],
        ["addInvoiceItem", "POST", "/invoices/" + expenseId + "/items", { description: line.description, quantity: 100, unitPrice: 0 }],
    ].map(([operationId, method, tail, body]) => ({
        operationId, method, status: 403, response: { code: 501 }, request: { path: path + tail, query: {}, body },
    }));
    const playback = () => createReplay({ schemaVersion: 1, rows });
    const legacy = playback();
    for (const row of rows) {
        const response = await legacy.fetch("https://api.clockify.me/api/v1" + row.request.path, {
            method: row.method, body: JSON.stringify(row.request.body),
        });
        assert.equal(response.status, 403);
    }
    legacy.assertDone();
    const sdk = playback();
    await assert.rejects(sdk.fetch(root + "/expenses", { method: "POST", body: form({ categoryId: userId }) }), /mismatch/);
    await sdk.fetch(root + "/expenses", { method: "POST", body: form() });
    await sdk.fetch(root + "/expenses/" + expenseId, { method: "PUT", body: form(update) });
    const item = root + "/invoices/" + expenseId + "/items";
    await assert.rejects(sdk.fetch(item, json({ ...line, itemType: "Different" })), /mismatch/);
    await sdk.fetch(item, json(line));
    sdk.assertDone();
});
