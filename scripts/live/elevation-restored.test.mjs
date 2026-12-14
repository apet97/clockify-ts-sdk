import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { operations } from "@apet97/clockify115-sdk/operations";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { checkInventory, checkRestoration, verifyWorkspace } from "./elevation-restored.mjs";
import { createRecordInventory, recordInventory, unmarkedEntryWindows } from "./elevation-restored-records.mjs";
import { elevationRoute } from "./elevation.mjs";

const sample = new URL("../../spec/evidence/cassettes/elevation/capabilities-creation-start-20261213062807598.json", import.meta.url);
const before = JSON.parse(readFileSync(sample, "utf8")).rows[0].response;
const ctx = { workspaceId: before.id, project: (value) => value };

test("the restoration inventory accepts only the owner's scoped GETs", () => {
    const wire = { role: "owner", op: operations().get("workspaces.get") };
    checkRestoration(wire);
    for (const name of ["timeEntries.delete", "webhooks.update", "users.getCurrentUser", "users.list", "workspaces.list"]) {
        assert.throws(() => checkRestoration({ ...wire, op: operations().get(name) }));
    }
    for (const change of [{ role: "member" }, { dataSent: {} }, { op: { ...wire.op, method: "POST" } }]) {
        assert.throws(() => checkRestoration({ ...wire, ...change }), /unexpected_inventory_request/);
    }
});

test("restoration compares unordered permission lists and every original switch and currency", () => {
    const reordered = structuredClone(before);
    reordered.workspaceSettings.adminOnlyPages.reverse();
    reordered.workspaceSettings.approvalSettings.approvalRoles.reverse();
    verifyWorkspace(ctx, reordered);
    for (const change of [
        { id: "b".repeat(24) }, { currencies: [...before.currencies, { code: "EUR" }] },
        { featureSubscriptionType: "FREE" }, { workspaceSettings: { ...before.workspaceSettings, forceTasks: true } },
    ]) assert.throws(() => verifyWorkspace(ctx, { ...before, ...change }));
});

test("an incomplete list, a test timer or an unexpected listener cannot certify cleanup", () => {
    const check = (op, data, details) => checkInventory(op, data, { status: 200, ...details }, before.id);
    check("tags.list", [{ name: "untouched" }]);
    check("sharedReports.list", { count: 0, reports: [] });
    check("webhooks.list", { workspaceWebhookCount: 0, webhooks: [] });
    for (const input of [
        ["tags.list", [], { lastPage: false }], ["clients.list", [{ name: "zz-sdk-test-sample" }]],
        ["timeEntries.listInProgress", [{ description: "zz-sdk-test-timer" }]],
        ["expenseCategories.list", { count: 1, categories: [] }],
        ["sharedReports.list", { count: 1, reports: [{ workspaceId: "other", name: "untouched" }] }],
        ["webhooks.list", { workspaceWebhookCount: 1, webhooks: [
            { id: "a".repeat(24), workspaceId: before.id, webhookEvent: "NEW_TAG" },
        ] }],
    ]) assert.throws(() => check(...input));
});

async function recordCheck(mode, history, windows) {
    const { execute, beforeRequest } = createRecordInventory(windows);
    const actor = "b".repeat(24), other = "c".repeat(24);
    const client = createClockifyClient({ apiKey: "mock", retryPolicy: false, maxRetries: 0, fetch: async (request) => {
        const { op, url } = elevationRoute(request, (path) => path);
        const wire = { role: "owner", op, url };
        if (op.name === "timeEntries.listForUser" && mode === "tamper") url.searchParams.delete("description");
        beforeRequest(wire);
        assert.equal(request.method, "GET");
        history.push({ operation: op.name, status: 200 });
        switch (op.name) {
            case "workspaces.get": return Response.json(before);
            case "users.list": return Response.json([{ id: actor }, { id: other }]);
            case "timeEntries.listForUser":
                if (url.searchParams.has("start")) {
                    assert.equal(url.searchParams.has("description"), false);
                    assert.equal(url.searchParams.get("start"), "2026-11-16T00:00:00.000Z");
                    assert.equal(url.searchParams.get("end"), "2026-11-18T23:59:59.000Z");
                    const userId = url.pathname.split("/").at(-2);
                    const entry = { id: "d".repeat(24), userId, workspaceId: before.id, description: "",
                        timeInterval: { start: "2026-11-17T10:05:00Z" } };
                    if (mode === "partial") history.at(-1).lastPage = false;
                    return Response.json(userId === other ? [{ ...entry,
                        description: mode === "blank" ? "" : "Unrelated work" }] : []);
                }
                assert.equal(url.searchParams.get("description"), "zz-sdk-test-");
                return Response.json(mode === "leftover" ? [{ id: "d".repeat(24) }] : []);
            case "templateDeprecated.getTemplates":
            case "scheduling.list": return Response.json([]);
            case "expenses.list": return Response.json({ expenses: { count: 0, expenses: [] } });
            case "invoices.list": return Response.json({ total: 1, invoices: [{ id: "e".repeat(24), number: "local" }] });
            default: assert.fail("unplanned request");
        }
    } });
    return execute({
        ...ctx, clients: { owner: client }, workspace: await client.workspaces.get({ workspaceId: before.id }),
        mark() {}, last: () => history.at(-1), calls: () => history.length,
    });
}

test("scan all users with a fixed description filter and retain no record contents", async () => {
    const history = [];
    assert.deepEqual(await recordCheck("", history), { checks: 9, userScans: 2, matches: 0 });
    assert.ok(history.slice(1).every((item) => item.response === null));
    await assert.rejects(recordCheck("leftover", []), /record_inventory_needs_review/);
    const changed = [];
    await assert.rejects(recordCheck("tamper", changed), /unexpected_inventory_target/);
    assert.equal(changed.length, 2);
});

test("mismatched counts, foreign IDs and test-labelled records require investigation", () => {
    const item = { id: "f".repeat(24), number: "zz-sdk-test-invoice" };
    const check = (record, count) => recordInventory([record], { status: 200 }, before.id, { count, field: "number" });
    assert.throws(() => check(item, 1), /needs_review/);
    assert.throws(() => check(item, 2), /incomplete/);
    assert.throws(() => check({ ...item, workspaceId: "e".repeat(24) }, 1), /incomplete/);
});

test("blank receipts require a wide search, including for the last user, without saving unrelated records", async () => {
    const row = { operationId: operations().get("timeEntries.create").operationId, status: 201, method: "POST",
        response: { description: null, timeInterval: { start: "2026-11-17T10:05:00.000Z" } } };
    const windows = unmarkedEntryWindows([[row, row, { ...row, status: 403, response: null }]]);
    const history = [];
    assert.equal((await recordCheck("", history, windows)).checks, 11);
    assert.ok(history.slice(1).every(item => item.response === null));
    await assert.rejects(recordCheck("partial", [], windows), /incomplete/);
    const found = [];
    await assert.rejects(recordCheck("blank", found, windows), /needs_review/);
    assert.ok(found.slice(1).every(item => item.response === null));
});
