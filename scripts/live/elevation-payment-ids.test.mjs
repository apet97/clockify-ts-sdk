import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";

import { validateElevationCassette } from "./elevation-evidence.mjs";
import { createPaymentIdProbe } from "./elevation-payment-ids.mjs";
import { elevationRoute, projectEvidence } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const workspaceId = "a".repeat(24);
const invoiceId = "b".repeat(24);
const paymentId = "c".repeat(24);
const first = { id: invoiceId, status: "PARTIALLY_PAID", clientName: "Sensitive", paid: 17567 };
const page = { total: 2, invoices: [first, { id: "d".repeat(24), status: "PAID" }] };
const payment = { id: paymentId, author: "Sensitive", note: "Sensitive", amount: 17567 };
const digest = createHash("sha256").update(workspaceId).digest("hex");

function fixture({ invoices = page, payments = [payment], alter, denied, partial, pin = digest } = {}) {
    const rows = [];
    const { beforeRequest, execute } = createPaymentIdProbe(pin);
    const projection = projectEvidence(workspaceId, { reports: true });
    let label = "workspace";
    const owner = createClockifyClient({
        apiKey: "offline", retryPolicy: false, maxRetries: 0,
        fetch: workspaceOnlyFetch(workspaceId, async (request) => {
            const { op, url, path } = elevationRoute(request, projection.path);
            const dataSent = await scopedRequestBody(request, workspaceId);
            const wire = { role: "owner", op, url: new URL(url), dataSent: structuredClone(dataSent) };
            alter?.(wire);
            beforeRequest(wire);
            assert.throws(() => beforeRequest(wire), /unexpected_payment_probe_operation/);
            assert.equal(request.redirect, "error");
            const response = {
                "workspaces.get": { id: workspaceId, featureSubscriptionType: "TRIAL" },
                "invoices.filter": invoices, "invoicePayments.list": payments,
            }[op.name];
            const status = op.name === denied ? 403 : 200;
            const row = {
                operationId: op.operationId, role: "owner", plan: "TRIAL", settings: "sample",
                method: request.method, path: op.path, case: label, status, region: "global", tokenType: "apiKey",
                request: { path, query: projection.query(url.searchParams) },
                lastPage: partial !== op.name, response: projection.clean(response),
            };
            if (dataSent) row.request.body = projection.clean(dataSent);
            rows.push(row);
            if (op.name === "invoicePayments.list") {
                assert.equal(url.pathname, "/api/v1/workspaces/" + workspaceId + "/invoices/" + invoiceId + "/payments");
            }
            return Response.json(response, { status });
        }),
    });
    const run = async () => {
        const workspace = await owner.workspaces.get({ workspaceId });
        const ctx = {
            clients: { owner }, workspaceId, workspace,
            mark(name) { label = name; }, calls: () => rows.length, last: () => rows.at(-1),
        };
        const result = await execute(ctx);
        await assert.rejects(execute(ctx), /payment_probe_reused/);
        return result;
    };
    return { run, rows };
}

function checkPrivacy(rows) {
    for (const row of rows) assert.equal(row.response, null);
    const text = JSON.stringify(rows);
    for (const value of [workspaceId, invoiceId, paymentId, "Sensitive", "17567"]) assert.ok(!text.includes(value));
    const { workspaceIdSha256 } = JSON.parse(readFileSync(new URL("../../spec/evidence/live-sandbox-fingerprint.json", import.meta.url)));
    validateElevationCassette({
        schemaVersion: 1, workspaceIdSha256, feature: "domain", recordedAt: new Date().toISOString(),
        settings: { sample: {} }, rows,
    });
}

test("an empty first page ends the sample without a payments request or a fabricated ID", async () => {
    const { run, rows } = fixture({ invoices: { total: 0, invoices: [] } });
    assert.equal(await run(), "no-paid-sample");
    assert.deepEqual(rows.map((row) => row.operationId), ["getWorkspaceInfo", "filterInvoices"]);
    assert.equal(rows[1].observed, "no-paid-sample");
    assert.deepEqual(rows[1].request.body, { page: 1, pageSize: 5, statuses: ["PAID", "PARTIALLY_PAID"] });
    checkPrivacy(rows);
});

test("only the first matching invoice receives a one-item scoped read with a shape-only observation", async () => {
    for (const [payments, label] of [
        [[payment], "payment-id-24hex"], [[{ id: "Sensitive" }], "payment-id-other-string"],
        [[{ author: "Sensitive" }], "payment-id-unconfirmed"], [[], "no-payment-sample"],
    ]) {
        const { run, rows } = fixture({ payments });
        assert.equal(await run(), label);
        assert.deepEqual(rows.map((row) => row.operationId), ["getWorkspaceInfo", "filterInvoices", "getInvoicePayments"]);
        assert.equal(rows[2].observed, label);
        assert.deepEqual(rows[2].request.query, { page: "1", "page-size": "1" });
        checkPrivacy(rows);
    }
});

test("rejects incomplete or inconsistent invoice summaries before selecting a payment route", async () => {
    for (const invoices of [
        [], { invoices: [] }, { total: 1, invoices: [] }, { total: 0, invoices: [first] },
        { total: 6, invoices: Array(6).fill(first) }, { total: 2, invoices: [first, first] },
        ...[{ id: workspaceId }, { id: "../other" }, { status: "UNSENT" }, { workspaceId: invoiceId }]
            .map((fields) => ({ total: 1, invoices: [{ ...first, ...fields }] })),
    ]) {
        const { run, rows } = fixture({ invoices });
        await assert.rejects(run(), /invalid_paid_invoice_page/);
        assert.equal(rows.length, 2);
        checkPrivacy(rows);
    }
});

test("rejects contradictory pagination and unscoped payment responses without retaining them", async () => {
    for (const options of [
        { partial: "invoices.filter", invoices: { total: 0, invoices: [] } },
        { partial: "invoicePayments.list", payments: [] }, { payments: { payments: [payment] } },
        { payments: [payment, payment] }, { payments: [{ ...payment, invoiceId: workspaceId }] },
        { payments: [{ ...payment, workspaceId: invoiceId }] }, { payments: [{ id: invoiceId }] },
    ]) {
        const { run, rows } = fixture(options);
        await assert.rejects(run(), /invalid_(paid_invoice_page|payment_scope|payment_page)/);
        checkPrivacy(rows);
    }
});

test("a refused scoped read leaves no projected financial fields and causes no fallback", async () => {
    for (const [denied, count] of [["invoices.filter", 2], ["invoicePayments.list", 3]]) {
        const { run, rows } = fixture({ denied });
        await assert.rejects(run());
        assert.equal(rows.length, count);
        checkPrivacy(rows);
    }
});

test("blocks a different workspace, role, operation, payload, page size or invoice before dispatch", async () => {
    const mismatch = fixture({ pin: "0".repeat(64) });
    await assert.rejects(mismatch.run());
    assert.equal(mismatch.rows.length, 0);
    for (const [name, count, mutate] of [
        ["workspaces.get", 0, (wire) => { wire.role = "member"; }],
        ["workspaces.get", 0, (wire) => wire.url.searchParams.append("extra", "1")],
        ["invoices.filter", 1, (wire) => { wire.role = "team_manager"; }],
        ["invoices.filter", 1, (wire) => { wire.op = operations().get("invoices.create"); }],
        ["invoices.filter", 1, (wire) => { wire.dataSent.statuses.push("UNSENT"); }],
        ["invoices.filter", 1, (wire) => { wire.dataSent.clients = {}; }],
        ["invoices.filter", 1, (wire) => { wire.url.pathname = wire.url.pathname.replace(workspaceId, invoiceId); }],
        ["invoicePayments.list", 2, (wire) => { wire.op = operations().get("invoicePayments.create"); }],
        ["invoicePayments.list", 2, (wire) => { wire.url.pathname = wire.url.pathname.replace(invoiceId, paymentId); }],
        ["invoicePayments.list", 2, (wire) => wire.url.searchParams.set("page-size", "5")],
    ]) {
        const { run, rows } = fixture({ alter: (wire) => { if (wire.op.name === name) mutate(wire); } });
        await assert.rejects(run());
        assert.equal(rows.length, count);
    }
});
