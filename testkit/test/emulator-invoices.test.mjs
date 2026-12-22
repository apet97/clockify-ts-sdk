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
    assert.deepEqual(created, { ...input, id: created.id, billFrom: local.workspace.name });
    const path = base + "/" + created.id;
    const current = await send(local, 200, "GET", path);
    assert.deepEqual([current.status, current.amount, current.paid, current.note, current.items], ["UNSENT", 0, null, "", []]);
    assert.deepEqual(await send(local, 200, "GET", path + payments), []);
    assert.equal(await send(local, 200, "PATCH", path + "/status", unchanged), null);
    const edit = { ...input, note: "Local review" };
    const saved = await send(local, 200, "PUT", path, edit);
    // The update replaces the header, so the subject and the company that it leaves out are gone.
    assert.deepEqual(saved, { ...current, note: edit.note, subject: null, companyId: null, billFrom: null });
    assert.deepEqual(await send(local, 200, "GET", path), saved);
    assert.equal(await send(local, 200, "DELETE", path), null);
    assert.deepEqual(await verify(), { total: 0, invoices: [] });
    await send(local, 400, "GET", path);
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
        await send(actor, 403, "PATCH", path + "/status", { invoiceStatus: "SENT" });
        // The body is checked before the role.
        await send(actor, 400, "POST", path + "/payments", { amount: 1 });
    }
    assert.deepEqual(await send(local, 200, "GET", path), original);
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

test("an invoice request outside the recordings is not answered and changes nothing", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const base = url(local), input = form(local);
    const context = { role: "owner", plan: "TRIAL", region: "global", tokenType: "apiKey",
        settings: emulatorSettings(), workspaceId: local.workspaceId, userId: local.userId, seed: local.state };
    assert.equal(predictClockifyResponse("invoices.create", { ...context, entity: {} }).http, 201);
    for (const invalid of [{ ...input, currency: "EUR" }, { ...input, number: "" }, { ...input, clientId: "9".repeat(24) }]) {
        assert.equal(predictClockifyRequest({ method: "POST", path: base, body: invalid }, context).http, null);
    }
    const { id } = await send(local, 201, "POST", base, input);
    const path = base + "/" + id, original = structuredClone(local.state.invoices);
    for (const [method, route, data, parameter] of [
        ["POST", base, { ...input, issuedDate: "2026-02-31T12:00:00Z" }, "body.issuedDate"], ["POST", base, { ...input, timeViewMode: "DECIMAL" }, "body.timeViewMode"],
        ["POST", base, [input], "body"], ["POST", base + "/info", { ...filter(input.clientId), companies: {} }, "body.companies"],
        ["POST", base + "/info", { clients: { contains: "CONTAINS", status: "ALL" } }, "body.clients.ids"],
        ["PUT", path, { ...input, visibleZeroFields: {} }, "body.visibleZeroFields"], ["POST", path + "/payments", { paymentDate: input.dueDate }, "body.amount"],
        ["POST", path + "/items", { description: "Line", itemType: "service", quantity: 100, unitPrice: 1, applyTaxes: "NONE" }, "body.itemType"],
        ["DELETE", path + "?notify=true", undefined, "query.notify"], ["DELETE", path, { extra: true }, "body"],
    ]) assert.equal((await send(local, 501, method, route, data)).parameter, parameter, method + " " + route);
    assert.deepEqual(local.state.invoices, original);
    assert.equal(local.events.length, 0);
});

test("a seed invoice may leave fields out, and what the twin cannot know about it is not answered", async () => {
    const { userId, state: { clients: [{ id: clientId, name }] } } = createClockifyEmulator();
    const id = "6".repeat(24), dates = { issuedDate: "2026-11-16T00:00:00Z", dueDate: "2026-12-15T00:00:00Z" };
    const twin = row => createClockifyEmulator({ seed: { invoices: [{ id, userId, clientId, number: "A-1", currency: "USD", ...dates, ...row }] }, rateLimit: false });
    const plain = twin({ items: [{ order: 1, description: "Work", quantity: 150, unitPrice: 333 }], amount: 500 }), path = url(plain) + "/" + id;
    const read = await send(plain, 200, "GET", path);
    assert.deepEqual([read.status, read.amount, read.balance, read.clientName], ["UNSENT", 500, 500, name]);
    const line = { description: "More", itemType: "Service", quantity: 100, unitPrice: 200, applyTaxes: "NONE" };
    // The seed line has no amount: 1.5 hours of 3.33 are 5.00.
    assert.equal((await send(plain, 200, "POST", path + "/items", line)).amount, 700);
    // A sent invoice whose due date has passed is overdue, whatever the seed calls it.
    assert.equal((await send(twin({ status: "SENT" }), 200, "GET", path)).status, "OVERDUE");
    const paid = twin({ status: "PAID", amount: 100, paid: 100 });
    assert.equal((await send(paid, 501, "GET", path + "/payments")).parameter, "seed.invoices");
    assert.equal((await send(paid, 501, "POST", path + "/payments", { amount: 1, paymentDate: dates.dueDate })).parameter, "seed.invoices");
    const stranger = twin({ clientId: "9".repeat(24) });
    assert.equal((await send(stranger, 501, "GET", path)).parameter, "seed.clients");
    assert.equal((await send(stranger, 501, "GET", url(stranger))).parameter, "seed.clients");
    await send(stranger, 200, "DELETE", path);
    // The list has the order of the numbers, a read names the creator, and a sent invoice can be overdue.
    assert.match((await send(twin({ number: undefined }), 501, "GET", url(plain))).reason, /no number/);
    assert.match((await send(twin({ userId: undefined }), 501, "GET", path)).reason, /no userId/);
    assert.match((await send(twin({ status: "SENT", dueDate: undefined }), 501, "GET", path)).reason, /no dueDate/);
});

test("quota checks precede draft writes and abstentions leave the budget untouched", async () => {
    const local = createClockifyEmulator({ rateLimit: { limit: 1, windowMs: 5000 } });
    const base = url(local), input = form(local);
    await send(local, 501, "POST", base, { ...input, timeViewMode: "DECIMAL" });
    const { id } = await send(local, 201, "POST", base, input);
    const path = base + "/" + id;
    await send(local, 429, "POST", base, { ...input, number: "INV-02" });
    await send(local, 429, "PUT", path, { ...input, note: "Should not persist" });
    await send(local, 429, "DELETE", path);
    await local.advance(5000);
    assert.equal((await send(local, 200, "GET", path)).note, "");
    assert.equal(local.state.invoices.length, 1);
    await local.advance(5000);
    await send(local, 200, "DELETE", path);
    assert.deepEqual(local.state.invoices, []);
});

test("model decisions export a draft as a PDF and import a range without time without changing it", async () => {
    const local = createClockifyEmulator({ rateLimit: false, decisions: "model" });
    const base = url(local), input = form(local);
    const created = await send(local, 201, "POST", base, input);
    const path = base + "/" + created.id;
    const exported = await local.fetch(path + "/export?userLocale=en-US");
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get("Content-Type"), "application/octet-stream");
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

test("what no recording has in a date or in the number of an invoice is not answered", async () => {
    const local = createClockifyEmulator({ rateLimit: false, decisions: "model" }), [project] = local.state.projects;
    const base = url(local), input = { ...form(local), clientId: project.clientId }, nanoseconds = "2026-12-01T09:00:00.123456789Z";
    const answer = async (method, route, body) => {
        const response = await local.fetch(route, { method, body: JSON.stringify(body) });
        const reply = await response.json();
        return response.ok ? reply.items?.flatMap((line) => line.timeEntryIds) ?? reply.id : [response.status, reply.parameter];
    };
    const path = base + "/" + await answer("POST", base, input);
    const change = { ...input, note: "", visibleZeroFields: [] };
    assert.deepEqual(await answer("PUT", path, { ...change, dueDate: nanoseconds }), [501, "body.dueDate"]);
    // Clockify refuses an empty number. One of spaces only is not recorded.
    assert.deepEqual([await answer("POST", base, { ...input, number: "  " }), await answer("PUT", path, { ...change, number: "  " })], [[501, "body.number"], [501, "body.number"]]);
    // An entry that starts in the very second of `to`. The recorded imports have no parts of a second there, so nothing says whether they count.
    const [own] = local.state.entries, start = "2026-12-01T09:00:00Z";
    local.state.users.find(({ id }) => id === local.userId).settings.timeZone = "UTC";
    local.state.entries.splice(0, Infinity, { ...own, projectId: project.id, billable: true, hourlyRate: { amount: 5000, currency: "USD" },
        timeInterval: { start, end: "2026-12-01T10:00:00Z", duration: "PT1H" } });
    const range = (from, to) => answer("POST", path + "/items/import", { from, to, importExpenses: false, roundTimeEntryDuration: false,
        projectFilter: { contains: "CONTAINS", ids: [project.id], status: "ALL" }, timeEntryGroupType: "SINGLE_ITEM" });
    assert.deepEqual(await range("2026-12-01T00:00:00Z", nanoseconds), [501, "body.to"]);
    assert.deepEqual(await range("2026-12-01T00:00:00Z", "2026-12-01T09:00:00.750Z"), [501, "body.to"]);
    assert.deepEqual(await range("2026-12-01T00:00:00Z", start), []);
    assert.deepEqual(await range("2026-12-01T09:00:01.750Z", "2026-12-02T00:00:00.750Z"), []);
    assert.deepEqual(await range("2026-12-01T09:00:00.750Z", "2026-12-02T00:00:00.750Z"), [own.id]);
});
