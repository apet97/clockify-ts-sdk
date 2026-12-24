import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator, emulatorSettings, predictClockifyRequest, predictClockifyResponse } from "../emulator.mjs";
import { differences, recordedSession, sameAnswers, sameReply } from "./recorded-session.mjs";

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
        ["POST", base, { ...input, issuedDate: "2026-02-31T12:00:00Z" }, "body.issuedDate"], ["POST", base, { ...input, timeViewMode: "TIME_SENSITIVE_VIEW" }, "body.timeViewMode"],
        ["POST", base, [input], "body"], ["POST", base + "/info", { ...filter(input.clientId), companies: {} }, "body.companies"],
        ["POST", base + "/info", { clients: { contains: "CONTAINS", status: "ALL" } }, "body.clients.ids"],
        ["PUT", path, { ...input, visibleZeroFields: {} }, "body.visibleZeroFields"],
        ["POST", path + "/items", { description: "Line", itemType: "service", quantity: 100, unitPrice: 1, applyTaxes: "NONE" }, "body.itemType"],
        ["DELETE", path + "?notify=true", undefined, "query.notify"], ["DELETE", path, { extra: true }, "body"],
    ]) assert.equal((await send(local, 501, method, route, data)).parameter, parameter, method + " " + route);
    assert.deepEqual(local.state.invoices, original);
    assert.equal(local.events.length, 0);
});

test("a payment without an amount is stored although its answer is 500, and it counts nothing", async () => {
    // money-payments.json: row 22 is the answer 500, and the list in row 28 shows that Clockify stored this payment, with the amount null. The payments of rows 25
    // to 27 are counted without it. The invoice keeps its status and what was paid (live-null-fields.json rows 310 and 313).
    const local = createClockifyEmulator({ rateLimit: false }), base = url(local), input = form(local), paymentDate = input.dueDate;
    const { id } = await send(local, 201, "POST", base, input), path = base + "/" + id, before = await send(local, 200, "GET", path);
    for (const amount of [undefined, null]) {
        const response = await local.fetch(path + "/payments", { method: "POST", body: JSON.stringify({ amount, paymentDate, note: "None" }) });
        assert.deepEqual([response.status, await response.json()], [500, { code: 500, message: "Internal server error." }]);
    }
    const [first, second] = await send(local, 200, "GET", path + payments);
    assert.deepEqual([first.amount, first.note, second.amount], [null, "None", null]);
    assert.deepEqual(await send(local, 200, "GET", path), before);
    await send(local, 201, "POST", path + "/payments", { amount: 100, paymentDate });
    const { paid, status } = await send(local, 200, "GET", path);
    assert.deepEqual([paid, status], [100, "PAID"]);
    // No recording shows what a deletion does then.
    const listed = await send(local, 200, "GET", path + payments);
    assert.equal((await send(local, 501, "DELETE", path + "/payments/" + first.id)).parameter, "path.paymentId");
    assert.deepEqual(await send(local, 200, "GET", path + payments), listed);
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
    await send(local, 501, "POST", base, { ...input, timeViewMode: "TIME_SENSITIVE_VIEW" });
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

// The invoices of a filtered list. Their amounts follow from imports that other tests compare.
const listed = (body, { case: name }) => name.startsWith("issued.") ? { total: body.total, numbers: body.invoices.map(({ number }) => number) } : undefined;

test("the filter by issue date reads two bounds as wall-clock times, takes no other form of a time than an instant, and one bound alone filters nothing", async () => {
    // The refusal of two wrong bounds names either of them (rows 91 to 108).
    await sameAnswers("live-invoiced-cases", listed, /^(?!issued\.(?!both))/);
    const { rows, send: repeat, twin } = recordedSession("live-invoiced-cases");
    for (const row of rows.slice(0, 16)) await repeat(row);
    const refused = async (row) => (({ status, body }) => [status, body.code, body.message.replaceAll(/issue-date-(start|end)/g, "(a bound)")])(await repeat(row));
    const both = rows.filter((row) => row.case.startsWith("issued.both."));
    assert.equal(both.length, 12);
    for (const row of both) assert.deepEqual(await refused(row), [row.status, row.response.code, row.response.message.replaceAll(/issue-date-(start|end)/g, "(a bound)")], row.case);
    await twin.close();
    // Both bounds are included: one time as both of them finds the invoice of that second, and none of another one.
    const totals = {};
    assert.deepEqual(await differences("live-invoice-date-bounds", (row) => row.case.startsWith("issued."), (row, reply) => {
        totals[row.case.slice(7)] = reply.body.total;
        return sameReply(row, reply);
    }), []);
    assert.deepEqual(totals, { "both-at-the-issue": 1, "both-a-second-before": 0, "both-at-midnight": 0, "a-second-around": 1 });
});

test("an empty text and null in a field of an invoice, a line, a payment or an import get the recorded answer", async () => {
    // Clockify keeps no order of the entries in a line, and the list of payments lost its rows in the recording.
    const judged = (row) => /^(?:invoice|item|payment|import)\./.test(row.case);
    const lines = (body) => body?.items ? { ...body, items: body.items.map((line) => ({ ...line, timeEntryIds: line.timeEntryIds.toSorted() })) } : body;
    const right = (row, reply) => sameReply({ ...row, response: lines(row.response) }, { ...reply, body: lines(reply.body) });
    for (const name of ["live-empty-texts", "live-null-fields"]) assert.deepEqual(await differences(name, judged, right), [], name);
});

test("the lines of a seeded invoice without numbers count by their place", async () => {
    const line = description => ({ description, quantity: 100, unitPrice: 1000, itemType: "Service", applyTaxes: "NONE" });
    const id = "1".repeat(24), local = createClockifyEmulator({ rateLimit: false });
    local.state.invoices.push({ ...form(local), id, workspaceId: local.workspaceId, userId: local.userId, status: "UNSENT", amount: 3000, items: ["a", "b", "c"].map(line) });
    const path = url(local) + "/" + id, lines = ({ amount, items }) => [amount, items.map(({ order, description }) => order + description)];
    assert.deepEqual(lines(await send(local, 200, "GET", path)), [3000, ["1a", "2b", "3c"]]);
    // live-invoice-parts.json row 114: the answer to the deletion keeps the numbers of the other lines, and the next read counts them anew.
    assert.deepEqual(lines(await send(local, 200, "DELETE", path + "/items/2")), [2000, ["1a", "3c"]]);
    assert.deepEqual(lines(await send(local, 200, "GET", path)), [2000, ["1a", "2c"]]);
});

test("an invoice charges a tax only while visibleZeroFields names it, and a tax that an update begins to show goes on every line", async () => {
    assert.deepEqual(await differences("live-open-tax-lines", () => true), []);
    assert.deepEqual(await differences("live-open-money", row => row.case.startsWith("tax.")), []);
});

test("an import into an invoice of another currency keeps the number of the rate", async () => {
    assert.deepEqual(await differences("live-open-money", row => row.case.startsWith("currency.")), []);
});

test("a charged tax beside a discount or another tax type is not answered, and a rounded one is inferred", async () => {
    const local = createClockifyEmulator({ rateLimit: false }), base = url(local), input = form(local);
    const { id } = await send(local, 201, "POST", base, input), path = base + "/" + id;
    const line = { description: "Work", itemType: "Service", quantity: 100, unitPrice: 1234, applyTaxes: "TAX1" };
    await send(local, 200, "POST", path + "/items", line);
    const before = await send(local, 200, "GET", path), taxed = { ...input, taxPercent: 10, visibleZeroFields: ["TAX"] };
    assert.equal((await send(local, 501, "PUT", path, { ...taxed, discountPercent: 5 })).parameter, "body.discountPercent");
    assert.equal((await send(local, 501, "PUT", path, { ...taxed, taxType: "COMPOUND" })).parameter, "body.taxType");
    assert.deepEqual(await send(local, 200, "GET", path), before);
    const response = await local.fetch(path, { method: "PUT", body: JSON.stringify(taxed) }), { taxAmount, amount } = await response.json();
    assert.deepEqual([response.headers.get("X-Clockify-Emulator-Evidence"), taxAmount, amount], ["inferred", 123, 1357]);
});

test("a tax of 0 percent that an update begins to show is put on the lines as an inferred answer", async () => {
    const local = createClockifyEmulator({ rateLimit: false }), base = url(local), input = form(local);
    const { id } = await send(local, 201, "POST", base, input), path = base + "/" + id;
    await send(local, 200, "POST", path + "/items", { description: "Work", itemType: "Service", quantity: 100, unitPrice: 1000, applyTaxes: "NONE" });
    const marks = [];
    // live-open-money.json row 35 shows taxes of 0 percent only on lines that had both taxes already.
    for (const visibleZeroFields of [["TAX"], ["TAX"], []]) {
        const response = await local.fetch(path, { method: "PUT", body: JSON.stringify({ ...input, visibleZeroFields }) }), { items: [{ applyTaxes }], taxAmount } = await response.json();
        marks.push([response.headers.get("X-Clockify-Emulator-Evidence"), applyTaxes, taxAmount]);
    }
    assert.deepEqual(marks, [["inferred", "TAX1", 0], [null, "TAX1", 0], [null, "TAX1", 0]]);
});

test("a seeded invoice shows the taxes that its lines and its amount give", async () => {
    const id = "1".repeat(24), local = createClockifyEmulator({ rateLimit: false });
    local.state.invoices.push({ ...form(local), id, workspaceId: local.workspaceId, userId: local.userId, status: "UNSENT", tax: 1000, visibleZeroFields: ["TAX"], amount: 1100,
        items: [{ description: "Work", quantity: 100, unitPrice: 1000, itemType: "Service", applyTaxes: "TAX1" }] });
    const { subtotal, taxAmount, discountAmount, amount } = await send(local, 200, "GET", url(local) + "/" + id);
    assert.deepEqual([subtotal, taxAmount, discountAmount, amount], [1000, 100, 0, 1100]);
});
