import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator, emulatorSettings, predictClockifyRequest, predictClockifyResponse } from "../emulator.mjs";

const form = local => ({
    clientId: local.state.clients[0].id, currency: "USD", number: "INV-01",
    issuedDate: "2026-12-16T11:50:00Z", dueDate: "2026-12-23T12:00:00Z",
});
const url = local => "/workspaces/" + local.workspaceId + "/invoices";
const filter = clientId => ({ clients: { contains: "CONTAINS", ids: [clientId], status: "ACTIVE" }, page: 1, pageSize: 1 });
const payments = "/payments?page-size=5";
const unchanged = { invoiceStatus: "UNSENT" };

async function send(actor, expected, method, path, body) {
    const response = await actor.fetch(path, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
    assert.equal(response.status, expected, method + " " + path);
    assert.equal(response.headers.get("X-Clockify-Emulator"),
        expected === 501 ? "unknown" : expected === 429 ? "synthetic" : "observed");
    const text = await response.text();
    const result = text ? JSON.parse(text) : null;
    if (expected === 403) assert.equal(result.code, 501);
    if (expected === 501) assert.equal(result.code, "emulator_unknown");
    if (expected === 200 && (path.endsWith(payments) || path.endsWith("/info"))) {
        assert.equal(response.headers.get("Last-Page"), "true");
    }
    return result;
}

test("the owner creates an empty USD draft, edits the note, and verifies deletion by client", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const base = url(local), input = form(local);
    const verify = () => send(local, 200, "POST", base + "/info", filter(input.clientId));
    assert.deepEqual(await verify(), { total: 0, invoices: [] });
    const created = await send(local, 201, "POST", base, input);
    assert.deepEqual(created, { id: created.id, clientId: input.clientId, currency: "USD" });
    const path = base + "/" + created.id;
    const current = await send(local, 200, "GET", path);
    assert.deepEqual(current, {
        ...input, id: created.id, userId: local.userId, status: "UNSENT", amount: 0, paid: null,
        containsImportedTimes: false, containsImportedExpenses: false, items: [],
    });
    assert.deepEqual(await send(local, 200, "GET", path + payments), []);
    assert.equal(await send(local, 200, "PATCH", path + "/status", unchanged), null);
    const edit = { ...input, note: "Local review" };
    const saved = await send(local, 200, "PUT", path, edit);
    assert.deepEqual(saved, { ...current, note: edit.note });
    assert.deepEqual(await send(local, 200, "GET", path), saved);
    assert.equal(await send(local, 200, "DELETE", path), null);
    assert.deepEqual(await verify(), { total: 0, invoices: [] });
    await send(local, 501, "GET", path);
    assert.equal(local.events.length, 0);
});

test("managers and members see the measured draft refusals without modifying the owner's records", async () => {
    const users = [["2", "TEAM_MANAGER"], ["3", "PROJECT_MANAGER"], ["4", null]].map(([key, role]) => ({
        id: key.repeat(24), name: "Caller " + key, status: "ACTIVE", roles: role ? [{ role }] : [],
    }));
    const local = createClockifyEmulator({ rateLimit: false, seed: { users } });
    const input = form(local), base = url(local);
    const { id } = await send(local, 201, "POST", base, input);
    const path = base + "/" + id;
    const original = await send(local, 200, "GET", path);
    for (const user of users) {
        const actor = local.asUser(user.id, { settings: local.settings });
        await send(actor, 403, "POST", base, { ...input, number: "INV-02" });
        await send(actor, 403, "GET", path);
        await send(actor, 403, "GET", path + payments);
        await send(actor, 403, "PUT", path, { ...input, note: "Not saved" });
        await send(actor, 403, "PATCH", path + "/status", unchanged);
        await send(actor, 403, "DELETE", path);
        await send(actor, 501, "PATCH", path + "/status", { invoiceStatus: "SENT" });
        await send(actor, 501, "POST", path + "/payments", { amount: 1 });
    }
    assert.deepEqual(local.state.invoices, [original]);
});

test("a disabled module only reports an HTTP denial with matching settings evidence", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const base = url(local), input = form(local);
    const { id } = await send(local, 201, "POST", base, input);
    const path = base + "/" + id;
    const original = structuredClone(local.state.invoices);
    local.settings.invoicingEnabled = false;
    const expected = local.recordedSettings === "0.11" ? 501 : 403;
    await send(local, expected, "POST", base, { ...input, number: "INV-02" });
    await send(local, expected, "GET", path);
    await send(local, expected, "GET", path + payments);
    await send(local, expected, "PUT", path, { ...input, note: "Not saved" });
    await send(local, expected, "PATCH", path + "/status", unchanged);
    await send(local, expected, "DELETE", path);
    assert.deepEqual(local.state.invoices, original);
});

test("an incomplete or extended invoice request never turns a permission into a transport success", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const base = url(local), input = form(local);
    const context = { role: "owner", plan: "TRIAL", region: "global", tokenType: "apiKey",
        settings: emulatorSettings(), workspaceId: local.workspaceId, userId: local.userId, seed: local.state };
    assert.equal(predictClockifyResponse("invoices.create", { ...context, entity: {} }).http, 201);
    for (const invalid of [
        { clientId: input.clientId, currency: "USD" }, { ...input, currency: "EUR" }, { ...input, number: "" },
        { ...input, dueDate: input.issuedDate }, { ...input, issuedDate: "2026-02-31T12:00:00Z" },
        { ...input, clientId: "9".repeat(24) }, { ...input, timeViewMode: "DECIMAL" }, { ...input, note: "Early" },
    ]) {
        assert.equal(predictClockifyRequest({ method: "POST", path: base, body: invalid }, context).http, null);
        // An empty invoice number is refused as recorded (spec/evidence/recordings/input-limits.json).
        await send(local, invalid.number === "" ? 400 : 501, "POST", base, invalid);
    }
    const { id } = await send(local, 201, "POST", base, input);
    const path = base + "/" + id;
    const original = structuredClone(local.state.invoices);
    const body = { ...input, note: "Edit" };
    for (const [method, route, data] of [
        ["POST", base, input], ["POST", base + "/info", filter(input.clientId)], ["GET", base],
        ["PUT", path, input], ["PUT", path, { ...body, number: "Different" }], ["PUT", path, { ...body, taxPercent: 0 }],
        ["PUT", path, { ...body, clientAddress: "elsewhere" }], ["PUT", path, { ...body, subject: "extra" }],
        ["PATCH", path + "/status", { invoiceStatus: "SENT" }], ["PATCH", path + "/status", { invoiceStatus: "PAID" }],
        ["POST", path + "/duplicate"], ["GET", path + "/export"], ["GET", path + "/payments"], ["GET", path + "/payments?page-size=10"],
        ["DELETE", path + "?notify=true"], ["DELETE", path, { extra: true }],
    ]) await send(local, 501, method, route, data);
    // Empty item and payment bodies are refused as recorded (testkit/emulator-write-refusals.mjs, write-errors-invoices.json).
    assert.equal((await send(local, 400, "POST", path + "/items", {})).message, "Description is required.");
    assert.match((await send(local, 400, "POST", path + "/payments", {})).message, /\[paymentDate\]/);
    assert.deepEqual(local.state.invoices, original);
    assert.equal(local.events.length, 0);
});

test("seeded invoice reads require an explicit empty, unpaid draft and an active, local client", async () => {
    const first = createClockifyEmulator();
    const header = form(first);
    const draft = {
        id: "6".repeat(24), userId: first.userId, clientId: header.clientId, status: "UNSENT", currency: "USD",
        amount: 0, paid: null, items: [], containsImportedTimes: false, containsImportedExpenses: false,
    };
    const local = createClockifyEmulator({ seed: { invoices: [draft] }, rateLimit: false });
    const path = url(local) + "/" + draft.id;
    assert.deepEqual(await send(local, 200, "GET", path), draft);
    await send(local, 501, "PUT", path, { ...header, note: "No prior header" });
    for (const patch of [
        { items: undefined }, { items: [{ amount: 0 }] }, { status: "SENT" }, { status: "PAID" },
        { userId: local.fixtures.otherUserId }, { amount: 100 }, { paid: 1 }, { containsImportedExpenses: true },
        { containsImportedTimes: true }, { currency: "EUR" }, { payments: [] },
    ]) {
        local.state.invoices[0] = { ...draft, ...patch };
        await send(local, 501, "GET", path);
        await send(local, 501, "GET", path + payments);
        await send(local, 501, "DELETE", path);
        assert.deepEqual(local.state.invoices[0], { ...draft, ...patch });
    }
    local.state.invoices[0] = draft;
    const [client] = local.state.clients;
    for (const patch of [{ archived: true }, { currencyCode: "EUR" }, { currencyId: "other" }, { ccEmails: ["local"] }]) {
        local.state.clients[0] = { ...client, ...patch };
        await send(local, 501, "DELETE", path);
    }
    local.state.clients[0] = client;
    local.workspace.currencies.push({ id: "8".repeat(24), code: "EUR", isDefault: false });
    await send(local, 501, "DELETE", path);
    assert.deepEqual(local.state.invoices, [draft]);
});

test("quota checks precede draft writes and abstentions leave the budget untouched", async () => {
    const local = createClockifyEmulator({ rateLimit: { limit: 1, windowMs: 5000 } });
    const base = url(local), input = form(local);
    await send(local, 501, "POST", base, { ...input, clientId: "" });
    const { id } = await send(local, 201, "POST", base, input);
    const path = base + "/" + id;
    await send(local, 429, "POST", base, { ...input, number: "INV-02" });
    await send(local, 429, "PUT", path, { ...input, note: "Should not persist" });
    await send(local, 429, "DELETE", path);
    await local.advance(5000);
    assert.equal((await send(local, 200, "GET", path)).note, undefined);
    assert.equal(local.state.invoices.length, 1);
    await local.advance(5000);
    await send(local, 200, "DELETE", path);
    assert.deepEqual(local.state.invoices, []);
});

test("model decisions export a draft as a PDF and import an empty range without changing it", async () => {
    const local = createClockifyEmulator({ rateLimit: false, decisions: "model" });
    const base = url(local), input = form(local);
    const created = await send(local, 201, "POST", base, input);
    const path = base + "/" + created.id;
    const exported = await local.fetch(path + "/export?userLocale=en-US");
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get("Content-Type"), "application/pdf");
    assert.match(await exported.text(), /^%PDF-/);
    const range = { from: "2099-11-03T00:00:00Z", to: "2099-11-04T00:00:00Z", importExpenses: false,
        projectFilter: { contains: "CONTAINS", ids: [local.state.projects[0].id], status: "ACTIVE" },
        roundTimeEntryDuration: false, timeEntryGroupType: "GROUPED", timeEntryPrimaryGroupBy: "PROJECT",
        timeEntrySecondaryGroupBy: "TASK" };
    const imported = await local.fetch(path + "/items/import", { method: "POST", body: JSON.stringify(range) });
    assert.equal(imported.status, 200);
    const draft = await imported.json();
    assert.deepEqual(draft.items, []);
    assert.equal(draft.containsImportedTimes, false);
    local.configure({ settings: { ...local.settings, invoicingEnabled: false } });
    assert.equal((await local.fetch(path + "/export?userLocale=en-US")).status, 403);
});
