import assert from "node:assert/strict";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { probeReceipt } from "./elevation-receipt.mjs";
import { receiptBytes, recompressedReceipt } from "./elevation-receipt-bytes.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const categoryId = "b".repeat(24);
const expenseId = "c".repeat(24);
const fileId = "d".repeat(24);
const prefix = "zz-sdk-test-20261213054600000-";
const url = "https://api.clockify.me/api/v1/workspaces/" + workspaceId + "/expenses";
const users = roleNames.map((role, i) => ({
    id: String(i).padStart(24, "e"),
    roles: role === "member" ? [] : [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }],
}));
const options = { allowExpenseForms: "receipt" };
const fixture = () => {
    const body = new FormData();
    body.set("userId", users[0].id);
    body.set("categoryId", categoryId);
    body.set("notes", prefix + "owner-self");
    body.set("amount", "1");
    body.set("billable", "false");
    body.set("date", "2026-12-13T05:30:00Z");
    body.set("file", new File([receiptBytes], "zz-sdk-test.png", { type: "image/png" }));
    return body;
};

test("only the receipt lane accepts one exact PNG on a scoped expense creation", async () => {
    let sent = 0;
    const forward = async (request) => {
        sent++;
        const input = await scopedRequestBody(request, workspaceId, "receipt");
        assert.equal(input.file, "zz-sdk-test.png");
        assert.equal(input.amount, 1);
        assert.equal(input.billable, false);
        return new Response();
    };
    const send = workspaceOnlyFetch(workspaceId, forward, options);
    const method = "POST";
    const modified = Buffer.from(receiptBytes);
    modified[0] ^= 1;
    for (const mutate of [
        (f) => f.append("extra", "1"), (f) => f.append("file", f.get("file")),
        (f) => f.delete("file"), (f) => f.set("file", f.get("file"), "other.png"),
        (f) => f.set("file", new File([modified], "zz-sdk-test.png", { type: "image/png" })),
        (f) => f.set("file", new File([receiptBytes], "zz-sdk-test.png", { type: "text/plain" })),
        (f) => f.set("file", "zz-sdk-test.png"), (f) => f.set("billable", "true"),
        (f) => f.set("amount", "2"), (f) => f.set("projectId", expenseId),
    ]) {
        const body = fixture();
        mutate(body);
        await assert.rejects(send(url, { method, body }));
    }
    await assert.rejects(send(url.replace(workspaceId, expenseId), { method, body: fixture() }));
    await assert.rejects(send(url + "/" + expenseId, { method: "PUT", body: fixture() }));
    for (const allowExpenseForms of [false, true]) {
        await assert.rejects(workspaceOnlyFetch(workspaceId, forward, { allowExpenseForms })(url, { method, body: fixture() }));
    }
    assert.equal(sent, 0);
    await send(url, { method, body: fixture() });
    assert.equal(sent, 1);
});

// The only fetch implementation is the generated client's in-memory transport.
function sandbox(mode, returnedId = fileId) {
    const rows = [];
    const entries = new Set();
    const project = projectEvidence(workspaceId);
    let marker;
    let category;
    let expense;
    const send = (role, index) => workspaceOnlyFetch(workspaceId, async (request) => {
        assert.equal(request.redirect, "error");
        const { op, path } = elevationRoute(request, project.path);
        const input = await scopedRequestBody(request, workspaceId, "receipt");
        const row = { ...marker, role, path, operationId: op.operationId, action: op.name };
        rows.push(row);
        const respond = (value, status = 200) => {
            row.status = status;
            row.response = project.clean(value);
            return Response.json(value, { status });
        };
        if (op.name === "timeEntries.create") {
            const id = String(index).padStart(24, "f");
            entries.add(id);
            return respond({ id, description: input.description, workspaceId, userId: users[index].id }, 201);
        }
        if (op.name === "expenses.downloadReceipt") {
            assert.equal(request.url, url + "/" + expenseId + "/files/" + returnedId);
            assert.equal(request.method, "GET");
            if (mode === "error") return respond({}, 503);
            if (mode !== "bytes" && role !== "owner") return respond({ message: "private" }, 403);
            const changed = Buffer.from(receiptBytes);
            changed[8] ^= 1;
            const data = [receiptBytes, changed, receiptBytes.subarray(0, -1), Buffer.concat([receiptBytes, Buffer.of(1)])][index];
            row.status = 200;
            return new Response(new ReadableStream({
                start(controller) {
                    controller.enqueue(data.subarray(0, 8));
                    controller.enqueue(data.subarray(8));
                    controller.close();
                },
            }), { headers: { "content-type": "application/octet-stream" } });
        }
        assert.equal(role, "owner");
        switch (op.name) {
            case "users.list": return respond(users);
            case "timeEntries.delete":
                assert.ok(entries.delete(request.url.split("/").at(-1)));
                return respond(null);
            case "expenseCategories.create":
                assert.equal(category, undefined);
                category = { id: categoryId, name: input.name, workspaceId, archived: false };
                return respond(category, 201);
            case "expenses.create":
                assert.equal(expense, undefined);
                assert.equal(input.userId, users[0].id);
                assert.equal(input.categoryId, category.id);
                assert.equal(input.notes, prefix + "owner-self");
                assert.equal(input.file, "zz-sdk-test.png");
                assert.equal(input.amount, 1);
                assert.equal(input.billable, false);
                expense = { ...input, id: expenseId, workspaceId, fileId: returnedId, quantity: 1, locked: false };
                return respond(expense, 201);
            case "expenses.get":
                assert.equal(request.url, url + "/" + expenseId);
                return respond({ ...expense, ...mode });
            case "expenses.delete":
                assert.equal(request.url, url + "/" + expenseId);
                expense = undefined;
                return respond(null);
            case "expenseCategories.archive":
                assert.equal(expense, undefined);
                assert.ok(request.url.includes(category.id));
                category.archived = true;
                return respond(category);
            case "expenseCategories.delete":
                assert.equal(category.archived, true);
                assert.ok(request.url.endsWith(category.id));
                category = undefined;
                return respond(null);
            default: assert.fail("unexpected operation " + op.name);
        }
    }, options);
    const clients = Object.fromEntries(roleNames.map((role, i) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role, i), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = {
        workspaceId, clients, prefix, workspace: { id: workspaceId, workspaceSettings: { expensesEnabled: true } },
        calls: () => rows.length, last: () => rows.at(-1),
        mark(label, extra = {}) { marker = { case: label, ...extra }; },
    };
    return {
        run: () => probeReceipt(ctx), rows,
        clean() {
            assert.equal(entries.size, 0);
            assert.equal(expense, undefined);
            assert.equal(category, undefined);
            assert.doesNotMatch(JSON.stringify(rows), /a{24}|b{24}|c{24}|d{24}|e{23}|f{23}|private|iVBOR|image\/png/);
        },
    };
}

test("the owner and three other roles download only the independently confirmed fixture", async () => {
    const { run, rows, clean } = sandbox();
    assert.deepEqual(await run(), { supported: 1, restricted: 3, unknown: 0, mismatches: 0 });
    assert.equal(rows.filter((r) => r.action === "expenses.create").length, 1);
    const probes = rows.filter((r) => r.case === "probe");
    assert.deepEqual(probes.map((r) => r.role), roleNames);
    for (const row of probes) {
        assert.deepEqual(row.entity, { subject: row.role === "owner" ? "self" : "other", billable: false, project: false, receipt: true });
    }
    clean();
});

test("the live dotted file ID shape is scoped to receipt downloads and replaced in both paths and metadata", async () => {
    const wireId = "r".repeat(35) + ".png";
    const { run, rows, clean } = sandbox(undefined, wireId);
    assert.equal((await run()).supported, 1);
    const projected = rows.find((r) => r.action === "expenses.get").response.fileId;
    assert.match(projected, /^0{20}\d{4}$/);
    assert.ok(rows.filter((r) => r.case === "probe").every((r) => r.path.endsWith("/files/" + projected)));
    assert.ok(!JSON.stringify(rows).includes(wireId));
    clean();
    const send = workspaceOnlyFetch(workspaceId, () => assert.fail("invalid receipt request"), options);
    const base = url + "/" + expenseId + "/files/";
    for (const suffix of [wireId + "?file=1", wireId + "1", "r".repeat(34) + "..png", "r".repeat(35) + "%2epng"]) {
        await assert.rejects(send(base + suffix));
    }
    await assert.rejects(send(base + wireId, { method: "DELETE" }));
    await assert.rejects(send(url + "/categories/" + wireId));
    await assert.rejects(workspaceOnlyFetch(workspaceId, () => assert.fail("opt in required"))(base + wireId));
});

test("recognizes a lossless recoding but rejects corrupt checksums, another pixel and trailing bytes", () => {
    const png = (gray) => {
        const image = Buffer.from(receiptBytes);
        deflateSync(Buffer.of(0, gray, 255)).copy(image, 41);
        image.writeUInt32BE(crc32(image.subarray(37, 52)), 52);
        return image;
    };
    const sample = png(0);
    assert.notDeepEqual(sample, receiptBytes);
    assert.ok(recompressedReceipt(sample));
    assert.ok(!recompressedReceipt(png(1)));
    assert.ok(!recompressedReceipt(Buffer.concat([sample, Buffer.of(0)])));
    sample[55] ^= 1;
    assert.ok(!recompressedReceipt(sample));
});

test("altered, shortened, and extended files never establish support even on 200", async () => {
    const { run, rows, clean } = sandbox("bytes");
    assert.deepEqual(await run(), { supported: 1, restricted: 0, unknown: 3, mismatches: 0 });
    assert.equal(rows.filter((r) => r.case === "probe").length, 1);
    clean();
});

test("foreign or changed metadata blocks every download and clears only the original fixture", async () => {
    for (const change of [
        { id: fileId }, { workspaceId: expenseId }, { userId: users[1].id }, { categoryId: expenseId },
        { notes: "private" }, { projectId: fileId }, { billable: true }, { fileId: expenseId }, { fileId: null },
    ]) {
        const { run, rows, clean } = sandbox(change);
        await assert.rejects(run(), /unexpected_receipt_expense|unconfirmed_receipt/);
        assert.ok(!rows.some((r) => r.action === "expenses.downloadReceipt"));
        clean();
    }
});

test("download failure still removes the verified expense before its category", async () => {
    const { run, rows, clean } = sandbox("error");
    await assert.rejects(run());
    assert.equal(rows.filter((r) => r.action === "expenses.downloadReceipt").length, 1);
    clean();
});
