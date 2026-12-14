import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { probeDisabledInvoicing } from "./capability-disabled-invoicing.mjs";
import { confirmModuleChange } from "./capability-disabled.mjs";
import { createProbe } from "./capability-sweep.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const source = new URL("../../spec/evidence/cassettes/elevation/capabilities-creation-start-20261213062807598.json", import.meta.url);
const baseline = JSON.parse(readFileSync(source)).rows[0].response.workspaceSettings;

// Synthetic workspace behind the real serialization, route and transition
// guards. No invoices or contact information leave this in-memory transport.
function sandbox(mode, tamper) {
    let serial = 0, enabled = true, marker, guard, client, project;
    const id = () => (++serial).toString(16).padStart(24, "e");
    const workspaceId = id(), prefix = "zz-sdk-test-20261213000000000-";
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL",
        workspaceSettings: baseline, hourlyRate: { currency: "USD" } };
    const run = { feature: "capabilities", rows: [], settings: { on: baseline,
        off: { ...baseline, invoicingEnabled: false, ...(mode === "drift" && { forceTags: !baseline.forceTags }) } } };
    const projection = projectEvidence(workspaceId, { reports: true });
    const { rows } = run;
    const drafts = new Map(), changes = [];

    const send = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, projection.path);
        const dataSent = await scopedRequestBody(request, workspaceId, true);
        const wire = { role, op, url: new URL(url), dataSent: structuredClone(dataSent) };
        if (!enabled) tamper?.(wire);
        if (op.name !== "workspaces.get") assert.equal(typeof guard, "function");
        guard?.(wire);
        assert.doesNotMatch(JSON.stringify(dataSent ?? {}), /address|email|recipient|payment|billFrom|notify|sendTo/i);
        const settings = enabled ? "on" : "off";
        const row = { ...marker, role, settings, plan: "TRIAL", action: op.name, operationId: op.operationId,
            request: { path, query: projection.query(url.searchParams), body: projection.clean(dataSent) } };
        rows.push(row);
        const reply = (data, status = 200) => {
            row.status = status;
            row.response = projection.clean(data);
            return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
        };
        const parts = url.pathname.split("/");
        const target = parts.at(-1);
        if (op.name === "workspaces.get") return reply({ ...workspace, workspaceSettings: run.settings[settings] });
        if (op.name === "webhooks.list") return reply({ workspaceWebhookCount: 0, webhooks: [] });
        if (row.case !== "probe") assert.equal(role, "owner");
        if (op.name.startsWith("clients.")) {
            if (op.name === "clients.list") return reply(client ? [client] : []);
            if (op.name === "clients.create") {
                assert.deepEqual(dataSent, { name: prefix + "empty-client" });
                client = { ...dataSent, workspaceId, id: id(), archived: false, email: mode === "contact" ? "private-address" : "" };
                return reply(client, 201);
            }
            assert.equal(target, client.id);
            if (op.name === "clients.get") return reply(client);
            assert.ok(!project && !drafts.size);
            if (op.name === "clients.update") return reply(Object.assign(client, dataSent));
            assert.equal(op.name, "clients.delete");
            assert.ok(client.archived);
            client = undefined;
            return reply(null);
        }
        if (op.name.startsWith("projects.")) {
            if (op.name === "projects.list") return reply(project ? [project] : []);
            if (op.name === "projects.create") {
                assert.deepEqual(dataSent, { name: prefix + "empty-project", clientId: client.id, billable: false, isPublic: false });
                project = { ...dataSent, workspaceId, id: id(), archived: false, public: false,
                    template: false, duration: "PT0S", memberships: [{ userId: ids.owner, membershipStatus: "ACTIVE" }] };
                return reply(project, 201);
            }
            assert.equal(target, project.id);
            if (op.name === "projects.get") return reply(project);
            assert.equal(drafts.size, 0);
            if (op.name === "projects.update") return reply(Object.assign(project, dataSent));
            assert.equal(op.name, "projects.delete");
            assert.ok(project.archived);
            project = undefined;
            return reply(null);
        }
        if (op.name === "invoices.filter") {
            assert.ok(enabled);
            assert.deepEqual(dataSent.clients, { contains: "CONTAINS", ids: [client.id], status: "ACTIVE" });
            const invoices = [...drafts.values()];
            return reply({ invoices, total: invoices.length });
        }
        if (op.name === "invoices.create") {
            assert.ok(enabled);
            assert.equal(dataSent.clientId, client.id);
            assert.ok(dataSent.number.startsWith(prefix));
            const draft = { ...dataSent, id: id(), status: "UNSENT", amount: 0, paid: null,
                containsImportedExpenses: false, containsImportedTimes: false, items: [] };
            drafts.set(draft.id, draft);
            return reply({ id: draft.id, clientId: client.id, currency: "USD" }, 201);
        }
        const invoice = drafts.get(parts[parts.indexOf("invoices") + 1]);
        assert.ok(invoice && invoice.clientId === client.id && invoice.status === "UNSENT");
        assert.equal(enabled, marker.case !== "probe");
        if (op.name === "invoiceItems.delete") assert.equal(Number(target), invoice.items[0].order);
        if (op.name === "invoiceItems.create") {
            assert.equal(dataSent.unitPrice, 0);
            assert.equal(dataSent.quantity, 100);
            assert.equal(dataSent.applyTaxes, "NONE");
        }
        if (op.name === "invoices.updateStatus") {
            assert.deepEqual(dataSent, { invoiceStatus: "UNSENT" });
            assert.deepEqual(invoice.items, []);
        }
        if (op.name === "invoiceItems.import") {
            assert.equal(dataSent.importExpenses, false);
            assert.deepEqual(dataSent.projectFilter, { contains: "CONTAINS", ids: [project.id], status: "ACTIVE" });
            assert.equal(dataSent.from, "2099-11-03T00:00:00Z");
            assert.deepEqual(invoice.items, []);
        }
        if (!enabled) {
            if (mode === "interrupt" && op.name === "invoices.export") return reply({}, 503);
            if (mode !== "allowed" || role !== "owner") return reply({ code: 501 }, 403);
        }
        switch (op.name) {
            case "invoices.get": return reply(invoice);
            case "invoicePayments.list":
                row.lastPage = mode !== "truncated";
                return reply(mode === "payment" ? [{ id: id() }] : []);
            case "invoices.export":
                row.status = 200;
                return new Response("private-export");
            case "invoices.duplicate": {
                const copy = { ...invoice, id: id(), number: "generated-number" };
                drafts.set(copy.id, copy);
                return reply(copy, 201);
            }
            case "invoices.update": return reply(Object.assign(invoice, dataSent));
            case "invoiceItems.create":
                invoice.items = [{ ...dataSent, order: 17 }];
                return reply(invoice);
            case "invoiceItems.delete":
                invoice.items = [];
                return reply(invoice);
            case "invoices.delete":
                assert.deepEqual(invoice.items, []);
                assert.ok(drafts.delete(invoice.id));
                return reply(null);
            case "invoiceItems.import": return reply(invoice);
            case "invoices.updateStatus": return reply(null);
            default: assert.fail("unexpected request " + op.name);
        }
    }, { allowExpenseForms: true });

    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { clients, workspace, workspaceId, ids, users, prefix, project: projection.clean,
        calls: () => rows.length, last: () => rows.at(-1), observations: () => structuredClone(run),
        mark(name, extra = {}) { marker = { case: name, ...extra }; }, setGuard(check) { guard = check; } };
    ctx.probe = createProbe(ctx);
    const change = confirmModuleChange(ctx, "invoicingEnabled", async (message) => {
        assert.ok(!guard);
        changes.push(message);
        enabled = message === "invoicingEnabled=true";
        if (!enabled) {
            assert.equal([...drafts.values()].filter((r) => r.items.length).length, 4);
            if (mode === "bad-ack") return "";
        } else if (mode === "foreign-line") {
            const invoice = [...drafts.values()].find((r) => r.items.length);
            invoice.items[0].description = "unrelated";
        }
        return message;
    });
    async function execute() {
        ctx.mark("before");
        await clients.owner.workspace(workspaceId).workspaces.get();
        return probeDisabledInvoicing(ctx, change);
    }
    function clean() {
        assert.ok(!guard && enabled && !client && !project && drafts.size === 0);
        assert.deepEqual(changes, ["invoicingEnabled=false", "invoicingEnabled=true"]);
        assert.doesNotMatch(JSON.stringify(run), /e{22}|private-export|generated-number|private-address/);
    }
    return { execute, clean, changes, rows };
}

test("every dependent invoice action runs for each role against a seeded unsent target", async () => {
    const { execute, clean, rows } = sandbox();
    assert.deepEqual(await execute(), { probes: 40, supported: 0, restricted: 40 });
    // Initial workspace read, the two transition reads, then the panel's
    // requests across setup, measurements and independently verified disposal.
    assert.equal(rows.filter((row) => row.action !== "workspaces.get").length, 223);
    for (const role of roleNames) {
        const probes = rows.filter((r) => r.role === role && r.case === "probe");
        assert.deepEqual(probes.map((r) => r.action).sort(), [
            "invoiceItems.create", "invoiceItems.delete", "invoiceItems.import", "invoicePayments.list",
            "invoices.delete", "invoices.duplicate", "invoices.export", "invoices.get", "invoices.update", "invoices.updateStatus",
        ]);
        assert.ok(probes.every((r) => r.entity.invoiceStatus === "UNSENT" && r.status === 403 && r.settings === "off"));
        const status = probes.find((r) => r.action === "invoices.updateStatus");
        const incoming = probes.find((r) => r.action === "invoiceItems.import");
        assert.ok(status.entity.unchanged && status.entity.empty && incoming.entity.empty);
        assert.notEqual(status.request.path.split("/")[4], incoming.request.path.split("/")[4]);
    }
    clean();
});

test("successful writes retain exact zero-line orders, dispose of copies and discard exports", async () => {
    const { execute, clean, rows } = sandbox("allowed");
    assert.deepEqual(await execute(), { probes: 40, supported: 10, restricted: 30 });
    assert.ok(rows.some((r) => r.observed === "nonempty-export-discarded"));
    clean();
});

test("a failed acknowledgement, settings drift or interruption restores the module before cleanup", async () => {
    for (const mode of ["bad-ack", "drift", "interrupt"]) {
        const { execute, clean } = sandbox(mode);
        await assert.rejects(execute());
        clean();
    }
});

test("a broader import, status change, substituted order or notification cannot reach transport", async () => {
    for (const [name, alter] of [
        ["invoiceItems.import", (wire) => { wire.dataSent.importExpenses = true; }],
        ["invoices.updateStatus", (wire) => { wire.dataSent.invoiceStatus = "SENT"; }],
        ["invoiceItems.delete", (wire) => { wire.url.pathname = wire.url.pathname.replace(/17$/, "1"); }],
        ["invoices.update", (wire) => { wire.dataSent.sendEmail = true; }],
    ]) {
        const { execute, clean, rows } = sandbox(undefined, (wire) => { if (wire.op.name === name) alter(wire); });
        await assert.rejects(execute());
        assert.ok(rows.every((r) => r.settings !== "off" || r.action !== name));
        clean();
    }
});

test("a real contact, payment or truncated inventory blocks the flip and destructive cleanup", async () => {
    for (const mode of ["contact", "payment", "truncated"]) {
        const { execute, rows, changes } = sandbox(mode);
        await assert.rejects(execute(), /unsafe_invoice_client|unsafe_invoice_payments/);
        assert.deepEqual(changes, []);
        assert.ok(rows.every((r) => !r.action.endsWith(".delete")));
    }
});

test("an altered line cannot be removed using the original order alone", async () => {
    const { execute, rows, changes } = sandbox("foreign-line");
    await assert.rejects(execute(), /unsafe_invoice_line/);
    assert.deepEqual(changes, ["invoicingEnabled=false", "invoicingEnabled=true"]);
    assert.ok(rows.every((r) => !(r.settings === "on" && r.action === "invoiceItems.delete")));
});
