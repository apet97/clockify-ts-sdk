import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { confirmCategoryAccess, confirmDraftAccess, confirmExpenseAccess, createEmptyFinanceProbe, measureFinance } from "./elevation-finance.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const route = "https://api.clockify.me/api/v1/workspaces/" + workspaceId;
const prefix = "zz-sdk-test-20261210120102003-";
const valid = () => {
    const form = new FormData();
    for (const [name, value] of Object.entries({
        amount: 1, billable: false, categoryId: "b".repeat(24), userId: "c".repeat(24),
        date: "2026-12-10T12:00:00Z", notes: prefix + "owner-self",
    })) form.set(name, String(value));
    return form;
};

test("expense forms are opt-in, limited to one workspace, without files, hidden fields or billable data", async () => {
    let sent = 0;
    const forward = () => { sent++; return new Response(); };
    const post = { method: "POST", body: valid() };
    const target = route + "/expenses";
    await assert.rejects(workspaceOnlyFetch(workspaceId, forward)(target, post));
    const send = workspaceOnlyFetch(workspaceId, forward, { allowExpenseForms: true });
    for (const bad of [
        target.replace(workspaceId, "d".repeat(24)), target + "/categories", target + "?x=1",
        target.replace("api.clockify.me/api", "reports.api.clockify.me"), target.replace("api.clockify.me/api", "auditlog-api.api.clockify.me"),
    ]) await assert.rejects(send(bad, post));
    for (const [name, value] of [
        ["file", new Blob(["data"])], ["amount", "2"], ["billable", "true"], ["workspaceId", workspaceId],
        ["notes", "private"], ["categoryId", "x"], ["changeFields", "NOTES"], ["unknown", "data"],
    ]) {
        const body = valid();
        body.set(name, value);
        await assert.rejects(send(target, { method: "POST", body }));
    }
    const duplicate = valid();
    duplicate.append("amount", "1");
    await assert.rejects(send(target, { method: "POST", body: duplicate }));
    const update = valid();
    update.set("changeFields", "USER");
    await assert.rejects(send(target + "/" + "e".repeat(24), { method: "PUT", body: update }));
    assert.equal(sent, 0);
});

test("only the last invoice-item segment accepts a positive int32 order, with both IDs projected", () => {
    const { path } = projectEvidence(workspaceId);
    const id = "b".repeat(24);
    const item = (order, invoice = id) => elevationRoute(new Request(route + "/invoices/" + invoice + "/items/" + order, {
        method: "DELETE",
    }), path);
    for (const order of ["1", "20", "2147483647"]) {
        const matched = item(order);
        assert.equal(matched.op.operationId, "deleteInvoiceItem");
        assert.equal(matched.path, "/workspaces/" + "1".padStart(24, "0") + "/invoices/" + "2".padStart(24, "0") + "/items/" + order);
    }
    for (const order of ["0", "01", "-1", "3.5", "2147483648", id, "2/items"]) assert.throws(() => item(order));
    assert.throws(() => item("1", "2"));
});

// Use the generated resource clients with in-memory fetch only. Exercise observed 403s,
// one inconclusive result and an item at a non-default order.
function sandbox(mode) {
    let sequence = 0;
    const id = () => (++sequence).toString(16).padStart(24, "0");
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const roles = { owner: "WORKSPACE_OWN", team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER" };
    const users = roleNames.map((role) => ({ id: ids[role], roles: roles[role] ? [{ role: roles[role] }] : [] }));
    const rows = [];
    const store = new Map();
    const { path } = projectEvidence(workspaceId);
    let marker;
    const send = (role) => workspaceOnlyFetch(workspaceId, async (r) => {
        const { op, url } = elevationRoute(r, path);
        const request = await scopedRequestBody(r, workspaceId, true);
        assert.doesNotMatch(JSON.stringify(request ?? {}), /email|recipient|billFrom|address|payment|sendTo/i);
        const row = { ...marker, operationId: op.operationId, role, name: op.name };
        rows.push(row);
        const response = (value, status = 200) => {
            row.status = status;
            return status === 204 ? new Response(null, { status }) : Response.json(value, { status });
        };
        const add = (body) => {
            const record = { id: id(), workspaceId, ...body };
            store.set(record.id, record);
            return response(record, 201);
        };
        const target = url.pathname.split("/").map((part) => store.get(part)).find(Boolean);
        if (row.case === "probe" && role !== "owner") {
            if (mode === "bad-request" && role === "member" && op.name === "invoices.update") return response({}, 400);
            if (!op.name.startsWith("expenses.") || (request?.userId ?? target?.userId) !== ids[role]) return response({}, 403);
        }
        switch (op.name) {
            case "users.list": return response(users);
            case "timeEntries.create":
                assert.equal(request.billable, false);
                return add({ ...request, userId: ids[role] });
            case "clients.create":
            case "expenseCategories.create": return add({ ...request, archived: false });
            case "expenses.create":
                assert.equal(request.billable, false);
                assert.equal(request.amount, 1);
                assert.ok(store.has(request.categoryId));
                return add({ ...request, locked: false });
            case "expenses.get":
                if (["expense-lag", "expense-lag-400"].includes(mode) && rows.filter((r) => r.name === op.name).length === 1) {
                    row.code = 501;
                    return response({ code: 501 }, mode === "expense-lag" ? 404 : 400);
                }
                return response(target);
            case "invoices.get":
                if (mode === "read-lag" && rows.filter(r => r.name === op.name).length === 1) {
                    row.code = 501;
                    return response({ code: 501 }, 400);
                }
                if (mode === "read-denied") return response({ code: 501 }, 403);
                if (mode === "line-lag" && rows.at(-2)?.case === "setup-invoice-item" &&
                    rows.filter(r => r.case === "setup-invoice-item").length === 3) {
                    return response({ ...target, items: [] });
                }
                return response(target);
            case "invoicePayments.list":
                assert.equal(r.method, "GET");
                assert.equal(target.status, "UNSENT");
                if (mode === "payment") return response([{ id: id() }]);
                return response([]);
            case "invoices.export":
                assert.equal(url.searchParams.get("userLocale"), "en-US");
                assert.equal(target.status, "UNSENT");
                return response("example");
            case "invoices.duplicate":
                assert.equal(target.status, "UNSENT");
                return add({ clientId: target.clientId, status: "UNSENT", items: [] });
            case "expenses.update":
                assert.equal(request.changeFields, "NOTES");
                return response(Object.assign(target, request));
            case "clients.update":
                if (mode === "archive-pending") return response(target);
                return response(Object.assign(target, request));
            case "expenseCategories.archive":
            case "expenseCategories.update":
            case "invoices.update": return response(Object.assign(target, request));
            case "invoices.create":
                assert.equal(store.get(request.clientId).name, prefix + "drafts");
                return add({ ...request, status: mode === "sent" ? "SENT" : "UNSENT", items: [] });
            case "invoiceItems.create":
                assert.equal(request.unitPrice, 0);
                assert.equal(request.quantity, 100);
                assert.equal(request.applyTaxes, "NONE");
                if (mode === "refuse-free") return response({}, 400);
                target.items.push({ ...request, order: 3 });
                return response(target);
            case "invoiceItems.delete":
                assert.ok(url.pathname.endsWith("/items/3"));
                target.items = [];
                return response(target);
            case "clients.delete":
            case "expenses.delete":
            case "timeEntries.delete":
            case "expenseCategories.delete":
            case "invoices.delete":
                if (op.name === "invoices.delete") assert.equal(target.status, "UNSENT");
                assert.ok(store.delete(target.id));
                return response(null, 204);
            default: throw new Error("unexpected_operation");
        }
    }, { allowExpenseForms: true });
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role), retryPolicy: false,
    })]));
    return {
        rows, store, ids,
        context: {
            clients, workspaceId, prefix, workspace: { workspaceSettings: {}, hourlyRate: { currency: "EUR" } },
            mark(name, extra = {}) { marker = { case: name, ...extra }; },
            calls: () => rows.length, last: () => rows.at(-1),
        },
    };
}

test("an isolated category comparison confirms all four roles and cleans up without creating expenses", async () => {
    const { context, rows, store } = sandbox();
    context.workspace.workspaceSettings.expensesEnabled = true;
    const control = { ...context, observations: () => ({ feature: "capabilities" }) };
    await assert.rejects(confirmCategoryAccess({ ...control, observations: () => ({ feature: "capabilities-validation" }) }),
        /unexpected_category_control/);
    assert.equal(rows.length, 0);
    await confirmCategoryAccess(control);
    assert.ok(rows.every(row => row.name.startsWith("expenseCategories.")));
    for (const role of roleNames) {
        assert.deepEqual(rows.filter(r => r.case === "probe" && r.role === role).map(r => r.name.split(".")[1]),
            ["create", "update", "archive", "delete"]);
    }
    assert.equal(store.size, 0);
});

for (const [mode, status] of [["expense-lag", 404], ["expense-lag-400", 400]])
test("a stale setup expense read never repeats a measured request or a write (" + status + ")", async () => {
    const { context, rows, store, ids } = sandbox(mode);
    context.workspace.workspaceSettings.expensesEnabled = true;
    const control = { ...context, ids, observations: () => ({ feature: "capabilities" }) };
    await confirmExpenseAccess(control);
    const reads = rows.filter((r) => r.name === "expenses.get");
    assert.deepEqual(reads.slice(0, 3).map((r) => [r.case, r.status]),
        [["setup-expense", status], ["setup-expense", 200], ["probe", 200]]);
    assert.equal(reads.filter((r) => r.case === "probe").length, 8);
    assert.equal(rows.filter((r) => r.name === "expenses.create" && r.status === 201).length, 8);
    assert.equal(store.size, 0);
    await assert.rejects(confirmExpenseAccess({ ...control, observations: () => ({ feature: "capabilities-validation" }) }),
        /unexpected_expense_control/);
});

test("each role exercises all 17 actions, even after refusals, and 400 stays unknown", async () => {
    const { context, rows, store } = sandbox("bad-request");
    const count = await measureFinance(context);
    assert.equal(count.unknown, 1);
    assert.equal(store.size, 0);
    for (const role of roleNames) {
        const measured = rows.filter((r) => r.role === role && r.case === "probe");
        assert.equal(measured.length, 21);
        assert.equal(new Set(measured.map((r) => r.name)).size, 17);
        assert.deepEqual(measured.filter((r) => r.name === "expenses.update").map((r) => r.entity.subject), ["self", "other"]);
        for (const row of measured.filter((r) => r.name === "invoiceItems.delete" || r.name === "invoices.delete")) {
            assert.deepEqual(row.entity, { invoiceStatus: "UNSENT" });
            const success = row.name === "invoiceItems.delete" ? 200 : 204;
            assert.equal(row.status, role === "owner" ? success : 403);
        }
    }
});

test("a 200 response showing an active client prevents deletion after draft disposal", async () => {
    const { context, rows, store } = sandbox("archive-pending");
    await assert.rejects(measureFinance(context), /invoice_client_not_archived/);
    assert.equal(rows.at(-1).name, "clients.update");
    assert.equal(store.size, 1);
    assert.equal([...store.values()][0].archived, false);
});

test("a missing first owner read never repeats invoice creation or a measured call", async () => {
    const { context, rows, store } = sandbox("read-lag");
    await measureFinance(context);
    const calls = rows.filter(r => r.name.startsWith("invoices."));
    assert.deepEqual(calls.slice(0, 4).map(r => [r.name, r.status, r.case]), [
        ["invoices.create", 201, "probe"], ["invoices.get", 400, "confirm-unsent"],
        ["invoices.get", 200, "confirm-unsent"], ["invoices.get", 200, "probe"],
    ]);
    assert.equal(calls.filter(r => r.name === "invoices.create" && r.status === 201).length, 4);
    assert.equal(calls.filter(r => r.name === "invoices.get" && r.case === "probe").length, 4);
    assert.equal(store.size, 0);
});

test("an owner denial prevents a retry and leaves the client attached to the unverified invoice", async () => {
    const { context, rows, store } = sandbox("read-denied");
    await assert.rejects(measureFinance(context), { statusCode: 403 });
    assert.equal(rows.at(-1).name, "invoices.get");
    assert.equal(rows.filter(r => r.name === "invoices.get").length, 1);
    assert.equal(store.size, 2);
});

test("a non-draft response blocks any invoice mutation", async () => {
    const { context, rows } = sandbox("sent");
    await assert.rejects(measureFinance(context), /unexpected_invoice_state/);
    assert.deepEqual(rows.filter((r) => r.name.startsWith("invoice")).map((r) => r.name), ["invoices.create", "invoices.get"]);
});

test("a payment on a newly created draft stops the batch without touching the invoice or its client", async () => {
    const { context, rows, store } = sandbox("payment");
    await assert.rejects(measureFinance(context), /unexpected_invoice_payments/);
    assert.equal(rows.at(-1).name, "invoicePayments.list");
    assert.equal(rows.at(-1).response, null);
    assert.equal(store.size, 2);
});

test("a stale empty draft after line creation needs another confirmed read before the member delete", async () => {
    const { context, rows, store } = sandbox("line-lag");
    context.workspace.workspaceSettings.invoicingEnabled = true;
    await confirmDraftAccess({ ...context, observations: () => ({ feature: "capabilities" }) });
    const index = rows.findLastIndex(row => row.case === "setup-invoice-item");
    assert.deepEqual(rows.slice(index + 1, index + 4).map(row => [row.role, row.name]), [
        ["owner", "invoices.get"], ["owner", "invoices.get"], ["member", "invoiceItems.delete"],
    ]);
    assert.equal(rows.filter(r => r.name === "invoiceItems.create" && r.role === "owner").length, 4);
    assert.equal(rows.filter(r => r.name === "invoiceItems.delete" && r.case === "probe").length, 4);
    assert.equal(store.size, 0);
    await assert.rejects(confirmDraftAccess({ ...context, observations: () => ({ feature: "capabilities-validation" }) }),
        /unexpected_draft_control/);
});

test("a refused zero-price line never escalates to a priced line or a fabricated delete", async () => {
    const { context, rows, store } = sandbox("refuse-free");
    await measureFinance(context);
    assert.equal(rows.some((row) => row.name === "invoiceItems.delete"), false);
    assert.equal(store.size, 0);
});

// A separate synthetic transport for --empty. No payment, export, real contacts or live API.
function emptySandbox({ tamper, scenario } = {}) {
    const { beforeRequest, execute } = createEmptyFinanceProbe();
    const projection = projectEvidence(workspaceId);
    const rows = [], identities = new Set();
    let n = 0, marker, client, project, invoice;
    const id = () => (++n).toString(16).padStart(24, "e");
    const users = roleNames.map((role) => ({ id: id(), roles: role === "member" ? []
        : [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const send = (role, user) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, projection.path);
        const body = await scopedRequestBody(request, workspaceId);
        const wire = { role, op, url: new URL(url), dataSent: structuredClone(body) };
        tamper?.(wire);
        beforeRequest(wire);
        if (scenario === "retry" && op.name === "invoiceItems.import") beforeRequest(wire);
        const row = { ...marker, role, operationId: op.operationId, action: op.name, request: { path,
            query: projection.query(url.searchParams), ...(body && { body: projection.clean(body) }) } };
        rows.push(row);
        const respond = (data, status = 200) => {
            row.status = status;
            row.response = projection.clean(data);
            return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
        };
        const target = url.pathname.split("/").at(-1);
        assert.doesNotMatch(JSON.stringify(body ?? {}), /address|email|recipient|payment|billFrom|notify|sendTo/i);
        if (op.name === "users.list") return respond(users);
        if (op.name === "timeEntries.create") {
            assert.equal(body.billable, false);
            const item = { ...body, userId: user.id, id: id(), workspaceId };
            identities.add(item.id);
            return respond(item, 201);
        }
        if (op.name === "timeEntries.delete") {
            assert.ok(identities.delete(target));
            return respond(null, 204);
        }
        assert.equal(identities.size, 0);
        if (op.name === "invoiceItems.import" || op.name === "invoices.updateStatus") {
            assert.equal(rows.at(-2).action, "invoices.get");
            assert.equal(invoice.status, "UNSENT");
            assert.deepEqual(invoice.items, []);
            assert.equal(url.search, "");
            if (op.name === "invoiceItems.import") {
                assert.equal(url.href, route + "/invoices/" + invoice.id + "/items/import");
                assert.equal(body.importExpenses, false);
                assert.deepEqual(body.projectFilter, { contains: "CONTAINS", ids: [project.id], status: "ACTIVE" });
                assert.ok(Date.parse(body.from) > Date.parse("2099-01-01") && Date.parse(body.from) < Date.parse(body.to));
                if (scenario === "populated") invoice.items.push({ amount: 0 });
                if (scenario === "imported") invoice.containsImportedTimes = true;
                if (scenario === "expense") invoice.containsImportedExpenses = true;
            } else {
                assert.equal(url.href, route + "/invoices/" + invoice.id + "/status");
                assert.deepEqual(body, { invoiceStatus: "UNSENT" });
                if (scenario === "moved") invoice.status = "SENT";
            }
            if (role !== "owner") return respond({ code: 501 }, 403);
            if (scenario === "unresolved") return respond({ code: 501 }, 400);
            return respond(op.name === "invoiceItems.import" ? invoice : null);
        }
        assert.equal(role, "owner");
        switch (op.name) {
            case "clients.list": return respond(client ? [client] : []);
            case "projects.list": return respond(project ? [project] : []);
            case "clients.create":
                assert.deepEqual(body, { name: prefix + "empty-client" });
                client = { ...body, id: id(), workspaceId, archived: false, email: scenario === "contact" ? "synthetic" : "" };
                return respond(client, 201);
            case "clients.get":
                assert.equal(target, client.id);
                return respond(client);
            case "projects.create":
                assert.deepEqual(body, { name: prefix + "empty-project", isPublic: false, billable: false, clientId: client.id });
                project = { id: id(), workspaceId, name: body.name, clientId: client.id, public: false, archived: false,
                    billable: false, template: false, duration: scenario === "tracked" ? "PT1M" : "PT0S", memberships: [] };
                return respond(project, 201);
            case "projects.get":
                assert.equal(target, project.id);
                return respond(project);
            case "invoices.filter":
                assert.deepEqual(body.clients, { contains: "CONTAINS", ids: [client.id], status: "ACTIVE" });
                return respond({ total: invoice ? 1 : 0, invoices: invoice ? [invoice] : [] });
            case "invoices.create":
                assert.equal(invoice, undefined);
                assert.equal(body.clientId, client.id);
                invoice = { ...body, id: id(), status: scenario === "sent" ? "SENT" : "UNSENT", items: [],
                    paid: scenario === "paid" ? 1 : scenario === "zero" ? 0 : null,
                    amount: 0, containsImportedTimes: false, containsImportedExpenses: false };
                if (scenario === "omitted") delete invoice.paid;
                if (scenario === "sparse") delete invoice.containsImportedTimes;
                return respond({ id: invoice.id, clientId: client.id }, 201);
            case "invoicePayments.list":
                assert.equal(url.pathname, new URL(route).pathname + "/invoices/" + invoice.id + "/payments");
                return respond(scenario === "payments" ? [{ amount: 1 }] : []);
            case "invoices.get":
                assert.equal(target, invoice.id);
                assert.equal(rows.at(-2).observed, "zero-payments");
                return respond(invoice);
            case "invoices.delete":
                assert.equal(target, invoice.id);
                assert.equal(invoice.status, "UNSENT");
                assert.equal(invoice.items.length, 0);
                assert.equal(rows.at(-2).action, "invoices.get");
                if (scenario !== "leak") invoice = undefined;
                return respond(null, 204);
            case "projects.update":
                assert.equal(target, project.id);
                assert.equal(invoice, undefined);
                return respond(Object.assign(project, body));
            case "projects.delete":
                assert.equal(project.archived, true);
                assert.equal(target, project.id);
                project = undefined;
                return respond(null, 204);
            case "clients.update":
                assert.equal(project, undefined);
                assert.equal(target, client.id);
                return respond(Object.assign(client, body));
            case "clients.delete":
                assert.equal(client.archived, true);
                assert.equal(target, client.id);
                client = undefined;
                return respond(null, 204);
            default: throw new Error("unexpected_operation");
        }
    });
    const clients = Object.fromEntries(roleNames.map((role, i) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role, users[i]), retryPolicy: false, maxRetries: 0,
    })]));
    const run = () => execute({
        clients, workspaceId, prefix, project: projection.clean,
        workspace: { hourlyRate: { currency: "USD" }, workspaceSettings: { automaticLock: null, lockTimeEntries: null,
            forceProjects: false, forceTasks: false, forceTags: false } },
        mark(name, extra = {}) { marker = { case: name, ...extra }; },
        calls: () => rows.length, last: () => rows.at(-1),
    });
    return { rows, run, cleaned: () => !client && !project && !invoice && identities.size === 0 };
}

test("empty draft mode independently compares only one project import and unchanged status for every role", async () => {
    const { run, rows, cleaned } = emptySandbox();
    assert.deepEqual(await run(), { supported: 2, restricted: 6, unknown: 0, mismatches: 0 });
    assert.ok(cleaned());
    const probes = rows.filter((row) => row.case === "probe");
    assert.equal(probes.length, 8);
    const project = rows.find((row) => row.action === "projects.create").response;
    const client = rows.find((row) => row.action === "clients.create").response;
    const checks = rows.filter((row) => row.observed === "zero-invoices-for-client");
    assert.equal(checks.length, 5);
    for (const row of checks) assert.deepEqual(row.request.body.clients.ids, [client.id]);
    const invoices = new Set();
    for (const role of roleNames) {
        const [imported, status] = probes.filter((row) => row.role === role);
        assert.deepEqual(imported.entity, { invoiceStatus: "UNSENT", empty: true });
        assert.deepEqual(status.entity, { invoiceStatus: "UNSENT", empty: true, unchanged: true });
        assert.deepEqual(imported.request.body.projectFilter.ids, [project.id]);
        assert.deepEqual(status.request.body, { invoiceStatus: "UNSENT" });
        invoices.add(status.request.path);
    }
    assert.equal(invoices.size, 4);
    assert.equal(rows.filter((row) => row.observed === "unsent-zero-lines-no-imports").length, 13);
    assert.equal(rows.filter((row) => row.observed === "zero-payments").length, 12);
    assert.equal((await emptySandbox({ scenario: "zero" }).run()).unknown, 0);
    assert.equal((await emptySandbox({ scenario: "unresolved" }).run()).unknown, 2);
});

test("empty draft wire checks block wider imports, wrong recipients, other statuses and retries", async () => {
    const { beforeRequest } = createEmptyFinanceProbe();
    for (const name of ["invoiceItems.import", "invoices.updateStatus", "invoicePayments.create", "invoices.update"]) {
        assert.throws(() => beforeRequest({ role: "owner", op: { name } }), /unverified_empty_invoice_request/);
    }
    for (const [action, alter] of [
        ["invoiceItems.import", (w) => { w.dataSent.importExpenses = true; }],
        ["invoiceItems.import", (w) => { w.dataSent.projectFilter.ids.push(workspaceId); }],
        ["invoiceItems.import", (w) => { w.dataSent.projectFilter.contains = "DOES_NOT_CONTAIN"; }],
        ["invoiceItems.import", (w) => { w.dataSent.from = "2026-01-01T00:00:00Z"; }],
        ["invoices.updateStatus", (w) => { w.dataSent.invoiceStatus = "SENT"; }],
        ["invoices.updateStatus", (w) => { w.dataSent.recipient = "invalid"; }],
        ["invoices.updateStatus", (w) => { w.url.searchParams.set("send", "true"); }],
        ["invoices.updateStatus", (w) => { w.role = "member"; }],
    ]) {
        const { run, rows } = emptySandbox({ tamper(wire) { if (wire.op.name === action) alter(wire); } });
        await assert.rejects(run);
        assert.equal(rows.some((row) => row.action === action || row.case === "probe"), false);
    }
    const retry = emptySandbox({ scenario: "retry" });
    await assert.rejects(retry.run);
    assert.equal(retry.rows.some((row) => row.action === "invoiceItems.import"), false);
});

test("empty draft checks withhold probes on contact, activity, import, payment, changed status or cleanup drift", async () => {
    for (const scenario of ["tracked", "contact", "populated", "imported", "expense", "sent", "paid", "payments",
        "omitted", "sparse", "moved", "leak"]) {
        const { run, rows } = emptySandbox({ scenario });
        await assert.rejects(run, /unexpected_empty|invoice_cleanup_unconfirmed/);
        assert.equal(rows.some((row) => row.case === "probe"), false);
        if (scenario !== "leak") assert.equal(rows.some((row) => row.action === "invoices.delete"), false);
    }
});
