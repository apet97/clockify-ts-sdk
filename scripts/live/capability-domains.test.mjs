import assert from "node:assert/strict";
import { test } from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";

import { probeDomains } from "./capability-domains.mjs";
import { measureHoldoutPart, measureProfile, sweep } from "./capability-sweep.mjs";
import { receiptBytes } from "./elevation-receipt-bytes.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

// Exercise the actual SDK serializers, scope guard and disposable targets. The
// in-memory responses test the runner only and are never inputs to the ledger.
function sandbox(mode) {
    let serial = 0, mark, guard;
    const id = () => (++serial).toString(16).padStart(24, "f");
    const workspaceId = id();
    const prefix = "zz-sdk-test-20261213000000000-";
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const project = projectEvidence(workspaceId, { reports: true });
    const rows = [], records = new Map();
    const forResource = (name) => [...records.values()].filter((item) => item.resource === name);
    function send(role) {
        return async (request) => {
            const forms = mark.case.startsWith("receipt-") ? "receipt" : true;
            return workspaceOnlyFetch(workspaceId, async (scoped) => {
                const { op, url, path } = elevationRoute(scoped, project.path);
                const dataSent = await scopedRequestBody(scoped, workspaceId, forms);
                if (mode === "tamper" && op.name === "scheduling.publish") dataSent.notifyUsers = true;
                guard?.({ role, op, url, dataSent });
                const row = { ...mark, role, action: op.name, operationId: op.operationId, lastPage: true,
                    request: { path, body: project.clean(dataSent) } };
                rows.push(row);
                const reply = (data, status = 200) => {
                    row.status = status;
                    row.response = project.clean(data);
                    return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
                };
                const target = url.pathname.split("/").map((part) => records.get(part)).find(Boolean);
                const [resource, method] = op.name.split(".");
                const list = forResource(resource);
                const add = (facts) => {
                    const item = { ...facts, resource, workspaceId, id: id() };
                    records.set(item.id, item);
                    return item;
                };
                const reject = () => reply({ code: 501 }, 403);
                if (role === "owner" && row.case === "probe") {
                    if (op.name === "invoices.filter") {
                        if (mode === "no-total") return reply({ invoices: [] });
                        if (mode === "no-invoices") return reply({ total: 0 });
                        if (mode === "missing-invoice") return reply({ total: 1, invoices: [] });
                    }
                    if (op.name === "invoicePayments.list") {
                        if (mode === "denied-payments") return reject();
                        if (mode === "missing-payments") return reply(null);
                        if (mode === "partial-payments") row.lastPage = false;
                    }
                }
                if (mode === "no-inventory" && (["holidays.list", "userGroups.create", "invoices.filter"].includes(op.name) ||
                    (role === "member" && ["sharedReports.list", "templateDeprecated.getTemplates"].includes(op.name)))) return reject();
                if (mode === "off" && ["scheduling.list", "expenseCategories.create", "invoices.create"].includes(op.name)) {
                    return reject();
                }
                if (role !== "owner" && resource !== "templateDeprecated" && op.effect !== "read") return reject();
                if (["holidays.create", "timeOffPolicies.create"].includes(op.name) && !dataSent.userGroups.ids.length) {
                    return reply({ code: 501 }, 400);
                }
                if (op.name === "users.list") return reply(users);
                if (op.name === "invoiceSettings.get") return reply({});
                if (op.name === "scheduling.getUserCapacity") {
                    return reply(role === "owner" ? null : { userId: url.pathname.split("/").at(-2) });
                }
                if (op.name === "sharedReports.list") return reply({ count: list.length, reports: list });
                if (op.name === "invoices.filter") return reply({ total: list.length, invoices: list });
                if (op.name === "expenses.downloadReceipt") {
                    assert.ok(target.fileId && url.pathname.endsWith("/" + target.fileId));
                    row.status = 200;
                    return new Response(receiptBytes);
                }
                if (op.name === "invoices.export") {
                    assert.equal(target.status, "UNSENT");
                    row.status = 200;
                    return new Response("example");
                }
                if (resource === "holidays" && dataSent) {
                    dataSent.userGroupIds = dataSent.userGroups.ids;
                    delete dataSent.users;
                    delete dataSent.userGroups;
                }
                if (op.effect === "read") return reply(method === "get" || method === "getTemplate" ? target : list);
                if (op.name === "scheduling.publish") {
                    assert.equal(dataSent.notifyUsers, false);
                    assert.equal(list.length, 0);
                    return reply(null, 204);
                }
                if (op.name === "scheduling.createRecurring") return reply([add({ ...dataSent, published: false, recurring: null,
                    period: { start: dataSent.start, end: dataSent.end } })], 201);
                if (op.name === "scheduling.copy") return reply([add(target)], 201);
                if (op.name === "scheduling.updateRecurring" || op.name === "scheduling.changeRecurringPeriod") return reply([target]);
                if (op.name === "templateDeprecated.createMany") {
                    return reply([add({ ...dataSent[0], entries: [], userId: ids[role] })], 201);
                }
                if (op.name === "invoices.create") return reply(add({ ...dataSent, status: "UNSENT",
                    items: [], paid: null, amount: 0, containsImportedTimes: false, containsImportedExpenses: false }), 201);
                if (op.name === "invoices.duplicate") return reply(add({ ...target }), 201);
                if (op.name === "invoices.updateStatus" || resource === "invoiceItems") {
                    assert.equal(target.status, "UNSENT");
                    if (method === "create") target.items.push({ ...dataSent, order: 1 });
                    if (method === "delete") target.items = [];
                    return reply(target);
                }
                if (method === "create") {
                    const item = { ...dataSent, archived: false, userId: dataSent.userId ?? ids[role], userIds: [],
                        userGroupIds: dataSent.userGroupIds ?? dataSent.userGroups?.ids ?? [], visibleToUsers: null, visibleToUserGroups: null,
                        public: dataSent.isPublic, template: false, duration: "PT0S", memberships: [], locked: false };
                    if (resource === "projects" && !item.public) item.memberships.push({ userId: ids.owner, membershipStatus: "ACTIVE" });
                    if (dataSent.file) item.fileId = "a".repeat(35) + ".png";
                    if (mode === "occupied" && resource === "userGroups") item.userIds = [ids.member];
                    return reply(add(item), 201);
                }
                assert.ok(target, "only mutate an object created in this batch");
                if (op.method === "DELETE") {
                    assert.equal(target.resource, resource);
                    assert.ok(records.delete(target.id));
                    return reply(null, 204);
                }
                if (method === "updateStatus") target.archived = dataSent.status === "ARCHIVED";
                return reply(Object.assign(target, dataSent));
            }, { allowExpenseForms: forms })(request);
        };
    }
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { workspaceId, prefix, users, ids, clients, project: project.clean,
        workspace: { id: workspaceId, hourlyRate: { currency: "EUR" }, workspaceSettings: {
            forceTags: true, expensesEnabled: mode !== "off", invoicingEnabled: mode !== "off",
            schedulingEnabled: mode !== "off", lockTimeEntries: "2026-01-01T00:00:00Z",
        } },
        calls: () => rows.length, last: () => rows.at(-1), mark(label, fields) { mark = { case: label, ...fields }; },
        setGuard(check) { guard = check; },
        async probe(role, action, entity, call) {
            ctx.mark("probe", { entity });
            try {
                return await call();
            } catch (error) {
                if (error?.statusCode !== 403) throw error;
            } finally {
                assert.equal(ctx.last().action, action);
                assert.equal(ctx.last().role, role);
            }
        },
    };
    return { ctx, rows, records, guarded: () => !!guard, run: () => probeDomains(ctx) };
}

test("the paired scheduling control retains its drafts even when the list succeeds", async () => {
    const { ctx, run, rows, records, guarded } = sandbox();
    ctx.preseededScheduling = true;
    await run();
    assert.equal(records.size, 0);
    assert.equal(guarded(), false);
    for (const role of roleNames) {
        const calls = rows.filter((r) => r.role === role).map((r) => r.action);
        assert.ok(calls.includes("scheduling.list"));
        assert.ok(calls.includes("scheduling.listOnProject"));
        assert.ok(!calls.includes("scheduling.createRecurring"));
        assert.ok(!calls.includes("scheduling.publish"));
    }
});

test("a targeted creation comparison reads each module without seeding invoices or reports", async () => {
    const { ctx, rows, records } = sandbox();
    await probeDomains(ctx, { readsOnly: true });
    assert.equal(records.size, 0);
    assert.ok(rows.every((r) => operations().get(r.action).effect === "read"));
    for (const role of roleNames) {
        const actions = rows.filter((row) => row.case === "probe" && row.role === role).map((r) => r.action);
        for (const name of ["sharedReports.list", "invoices.list", "expenses.list", "timeOff.list", "scheduling.list"]) {
            assert.ok(actions.includes(name), role + " " + name);
        }
    }
    ctx.observations = () => ({ feature: "capabilities-validation" });
    const count = rows.length;
    await assert.rejects(measureProfile(ctx, { verify: true, permissions: true }), /targeted_training_only/);
    await assert.rejects(measureProfile(ctx, { permissions: true }), /targeted_training_only/);
    assert.equal(rows.length, count);
});

test("a single settings batch measures all 66 domain operations for each role and disposes its fixtures", async () => {
    const { run, rows, records, guarded } = sandbox();
    await run();
    assert.equal(records.size, 0);
    assert.equal(guarded(), false);
    for (const role of roleNames) {
        const probes = rows.filter((row) => row.role === role && row.case === "probe");
        const actions = new Set(probes.map((row) => row.action));
        assert.equal(actions.size, 66);
        assert.equal(probes.length, 80);
        assert.equal(probes.filter((row) => row.status === 400).length, role === "owner" ? 2 : 0);
        const schedules = rows.filter((row) => row.role === role && row.action === "scheduling.listOnProject");
        assert.equal(schedules.length, 4);
        for (const { entity } of schedules.filter((row) => row.entity.visibility === "private")) {
            assert.equal(entity.projectMember, role === "owner");
        }
        const capacities = rows.filter((row) => row.role === role && row.action === "scheduling.getUserCapacity");
        assert.deepEqual(capacities.map((row) => row.entity.subject).sort(), ["other", "self"]);
        for (const action of ["expenses.downloadReceipt", "invoiceItems.import", "scheduling.publish",
            "userGroups.delete", "timeOffPolicies.update", "holidays.create", "templateDeprecated.update"]) {
            assert.ok(actions.has(action), action);
        }
    }
    assert.ok(rows.every((row) => !row.action.startsWith("timeEntries.")));
    assert.doesNotMatch(JSON.stringify(rows), /f{22}|iVBOR/);
});

test("finance and administration use independent inventories and retain the full four-role domain panel", async (t) => {
    const whole = sandbox(), finance = sandbox(), administration = sandbox();
    await whole.run();
    for (const [name, batch] of [["finance", finance], ["administration", administration]]) {
        batch.ctx.observations = () => ({ feature: "capabilities-validation" });
        await measureHoldoutPart(batch.ctx, name);
        assert.equal(batch.records.size, 0);
        assert.equal(batch.guarded(), false);
    }
    const observations = rows => rows.map(({ role, action, entity, status, observed, case: marker }) =>
        JSON.stringify([role, action, marker, entity, status, observed])).sort();
    assert.deepEqual(observations([...finance.rows, ...administration.rows]), observations(whole.rows));
    for (const role of roleNames) {
        const measured = rows => new Set(rows.filter(r => r.role === role && r.case === "probe").map(r => r.action));
        const first = measured(finance.rows), second = measured(administration.rows);
        assert.equal(first.size + second.size, 66);
        assert.ok([...first].every(action => !second.has(action)));
        for (const name of ["expenses.downloadReceipt", "invoices.filter", "invoiceItems.import"]) assert.ok(first.has(name));
        for (const name of ["userGroups.list", "sharedReports.list", "scheduling.publish"]) assert.ok(second.has(name));
    }
    t.diagnostic("finance " + finance.rows.length + " calls, administration " + administration.rows.length + " calls");
});

test("a separate training part retains owner checks and cannot stand in for a validation or targeted read", async () => {
    const finance = sandbox("no-inventory");
    await probeDomains(finance.ctx, { part: "finance" });
    assert.ok(finance.rows.some(r => r.action === "invoices.filter"));
    assert.ok(!finance.rows.some(r => ["invoiceItems.import", "scheduling.list", "timeOff.list"].includes(r.action)));
    assert.equal(finance.records.size, 0);
    const administration = sandbox("off");
    await probeDomains(administration.ctx, { part: "administration" });
    assert.ok(administration.rows.some(r => r.action === "scheduling.list" && r.status === 403));
    assert.ok(!administration.rows.some(r => ["scheduling.publish", "expenses.list", "invoices.create"].includes(r.action)));
    assert.equal(administration.records.size, 0);
    const { ctx, rows } = sandbox();
    for (const part of ["finance", "administration", "timers", "domains"]) {
        await assert.rejects(sweep("holdout-a", ["kioskEnabled"], true, false, undefined, [], false, false, false,
            false, part), /invalid_training_part/);
        await assert.rejects(probeDomains(ctx, { part, readsOnly: true }), /invalid_domain_part/);
    }
    assert.equal(rows.length, 0);
});

test("manager comparisons include other-user expenses and private reports without creating billing or schedule fixtures", async () => {
    const { ctx, run, rows, records, guarded } = sandbox();
    ctx.explicitManagers = true;
    ctx.observations = () => ({ feature: "capabilities-validation" });
    await run();
    assert.equal(records.size, 0);
    assert.equal(guarded(), false);
    assert.equal(rows.some((r) => /^(invoices|scheduling)\./.test(r.action)), false);
    for (const role of ["team_manager", "project_manager"]) {
        const probes = rows.filter((r) => r.case === "probe" && r.role === role && r.entity?.subject === "other");
        const actions = new Set(probes.map((r) => r.action));
        for (const name of ["expenses.create", "expenses.update", "expenses.downloadReceipt",
            "balances.getForUser", "sharedReports.update", "sharedReports.delete"]) assert.ok(actions.has(name), name);
    }
});

test("refused owner setup leaves dependent measurements absent and unrelated probes still complete", async () => {
    const { run, rows, records } = sandbox("off");
    await run();
    assert.equal(records.size, 0);
    for (const role of roleNames) {
        const probes = rows.filter((row) => row.role === role && row.case === "probe");
        for (const action of ["scheduling.list", "expenseCategories.create", "invoices.create"]) {
            assert.equal(probes.find((row) => row.action === action).status, 403);
        }
        assert.ok(probes.some((row) => row.action === "holidays.delete"));
    }
    assert.ok(rows.every((row) => !["invoiceItems.import", "scheduling.publish", "expenses.create"].includes(row.action)));
});

test("refused inventories block only fixtures that depend on them", async () => {
    const { run, rows, records } = sandbox("no-inventory");
    await run();
    assert.equal(records.size, 0);
    assert.equal(rows.filter((row) => row.action === "userGroups.create").length, 4);
    assert.ok(rows.every((row) => !["invoiceItems.import", "holidays.create"].includes(row.action)));
    assert.ok(rows.some((row) => row.action === "invoices.delete"));
    assert.ok(rows.some((row) => row.role === "owner" && row.action === "sharedReports.create"));
    assert.ok(rows.every((row) => row.role !== "member" ||
        !["sharedReports.create", "templateDeprecated.createMany"].includes(row.action)));
});

test("a missing owner inventory or unconfirmed payment list prevents empty-draft fixture setup", async () => {
    for (const mode of ["no-total", "no-invoices", "missing-invoice", "denied-payments", "missing-payments", "partial-payments"]) {
        const { run, rows, records } = sandbox(mode);
        await run();
        assert.equal(records.size, 0, mode);
        assert.equal(rows.filter((row) => row.action === "clients.create").length, 1, mode);
        assert.ok(rows.every((row) => !["invoiceItems.import", "invoices.updateStatus"].includes(row.action)), mode);
        for (const role of roleNames) {
            assert.ok(rows.some((row) => row.role === role && row.action === "invoices.delete"), mode);
        }
        assert.ok(rows.some((row) => row.action === "scheduling.publish"), mode);
    }
});

test("a mismatched roster or duplicate identity stops the batch before any request", async () => {
    for (const mode of ["roster", "duplicate", "scope"]) {
        const { ctx, rows, run } = sandbox();
        if (mode === "roster") ctx.users[2].roles = [];
        if (mode === "duplicate") ctx.ids.member = ctx.ids.owner;
        if (mode === "scope") ctx.workspace.id = ctx.ids.owner;
        await assert.rejects(run(), /incorrect_role_assignment|invalid_domain_scope/);
        assert.equal(rows.length, 0);
    }
});

test("a newly occupied group is never edited or deleted", async () => {
    const { run, rows } = sandbox("occupied");
    await assert.rejects(run(), /group_not_confirmed_empty/);
    assert.ok(rows.every((row) => !["userGroups.update", "userGroups.delete"].includes(row.action)));
});

test("the batch rejects a changed notification flag before dispatch and releases the guard", async () => {
    const { run, rows, guarded } = sandbox("tamper");
    await assert.rejects(run());
    assert.equal(guarded(), false);
    assert.ok(rows.some((row) => row.action === "scheduling.createRecurring"));
    assert.ok(rows.every((row) => row.action !== "scheduling.publish"));
});

test("the shared sweep keeps list checks while the paired time-off batch owns all policy fixtures", async () => {
    const { ctx, run, rows, records, guarded } = sandbox();
    ctx.workspace.workspaceSettings.timeOff = { active: false, regularUserCanSeeOtherUsersTimeOff: false };
    await run();
    assert.equal(records.size, 0);
    assert.equal(guarded(), false);
    assert.equal(rows.some((row) => row.action === "timeOffPolicies.create"), false);
    for (const role of roleNames) {
        const read = rows.filter((row) => row.role === role && row.case === "probe").map((row) => row.action);
        for (const action of ["timeOffPolicies.list", "timeOff.list", "balances.getForUser", "holidays.list"]) {
            assert.ok(read.includes(action), action);
        }
    }
});
