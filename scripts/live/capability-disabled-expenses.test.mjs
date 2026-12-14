import assert from "node:assert/strict";
import { test } from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { probeDisabledExpenses } from "./capability-disabled-expenses.mjs";
import { createProbe } from "./capability-sweep.mjs";
import { receiptBytes } from "./elevation-receipt-bytes.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

// The real SDK, multipart allowlist and receipt file-key guard terminate at
// this in-memory sandbox. Nothing here is ingested as permission evidence.
function sandbox(mode) {
    let serial = 0, enabled = true, marker, guard, toggled = false;
    const id = () => (++serial).toString(16).padStart(24, "f");
    const workspaceId = id(), prefix = "zz-sdk-test-20261213000000000-";
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const run = { feature: "capabilities", rows: [], settings: { on: { expensesEnabled: true, forceTags: false },
        off: { expensesEnabled: false, forceTags: mode === "settings-drift" } } };
    const { rows } = run;
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: run.settings.on };
    const project = projectEvidence(workspaceId, { reports: true });
    const categories = new Map(), expenses = new Map(), changes = [];
    const fileId = "0".repeat(35) + ".png";
    const priorCategory = id(), priorExpense = id();
    categories.set(priorCategory, { id: priorCategory, name: "never-touch", workspaceId, archived: false });
    expenses.set(priorExpense, { id: priorExpense, notes: "never-touch", workspaceId, userId: ids.owner, categoryId: priorCategory });

    function send(role) {
        return (input, init) => {
            const forms = marker.case.startsWith("receipt-") ? "receipt" : true;
            return workspaceOnlyFetch(workspaceId, async (request) => {
                const { op, url, path } = elevationRoute(request, project.path);
                const dataSent = await scopedRequestBody(request, workspaceId, forms);
                if (!enabled && mode === "substitution" && op.name === "expenses.delete") {
                    url.pathname = url.pathname.replace(/[^/]+$/, priorExpense);
                }
                if (op.name !== "workspaces.get") assert.equal(typeof guard, "function");
                guard?.({ role, op, url: new URL(url), dataSent });
                const settings = enabled ? "on" : "off";
                const row = { ...marker, action: op.name, operationId: op.operationId, role, settings, plan: "TRIAL",
                    request: { path, body: project.clean(dataSent), query: project.query(url.searchParams) } };
                rows.push(row);
                const reply = (value, status = 200) => {
                    row.status = status;
                    row.response = project.clean(value);
                    return status === 204 ? new Response(null, { status }) : Response.json(value, { status });
                };
                if (op.name === "workspaces.get") return reply({ ...workspace, workspaceSettings: run.settings[settings] });
                if (op.name === "webhooks.list") {
                    const hooks = mode === "listener" ? [{ id: id(), workspaceId, webhookEvent: "NEW_TAG" }] : [];
                    return reply({ webhooks: hooks, workspaceWebhookCount: hooks.length });
                }
                const [resource, method] = op.name.split(".");
                const isCategory = resource === "expenseCategories";
                const store = isCategory ? categories : expenses;
                const target = url.pathname.split("/").map((part) => store.get(part)).find(Boolean);
                if (enabled) {
                    assert.equal(role, "owner");
                    assert.notEqual(marker.case, "probe");
                } else {
                    assert.ok(["probe", "receipt-attempt"].includes(marker.case));
                    if (method !== "create") {
                        assert.ok(target && target.id !== priorExpense && target.id !== priorCategory);
                        if (isCategory) assert.equal(target.archived, marker.entity.archived);
                    }
                    if (!isCategory) {
                        const userId = method === "create" ? dataSent.userId : target.userId;
                        assert.equal(marker.entity.subject, ids[role] === userId ? "self" : "other");
                        if (method === "downloadReceipt") {
                            assert.ok(target.fileId && url.pathname.endsWith("/" + target.fileId));
                        } else if (method !== "create") assert.equal(target.locked, marker.entity.locked);
                    }
                    if (mode === "interruption" && op.name === "expenses.update") return reply({}, 503);
                    if (mode === "bad-receipt" && method === "downloadReceipt") {
                        row.status = 200;
                        return new Response(Buffer.of(1, 2, 3));
                    }
                    if (mode === "no-receipt" && method === "downloadReceipt") return reply(null, 204);
                    if (mode !== "allowed" || role !== "owner") return reply({ code: 501 }, 403);
                }
                if (method === "list") {
                    if (isCategory) {
                        const filtered = [...categories.values()].filter((c) =>
                            String(c.archived) === url.searchParams.get("archived") && c.name.startsWith(url.searchParams.get("name")));
                        return reply({ categories: filtered, count: filtered.length });
                    }
                    if (mode === "truncated") row.lastPage = false;
                    const entries = [...expenses.values()].filter((item) => item.userId === url.searchParams.get("user-id"))
                        .map(({ id, userId, categoryId, notes }) => ({ id, workspaceId, userId, category: { id: categoryId }, notes }));
                    return reply({ expenses: { expenses: entries, count: entries.length } });
                }
                if (method === "create") {
                    const item = { id: id(), workspaceId, ...dataSent };
                    if (isCategory) item.archived = false;
                    else {
                        assert.equal(categories.get(item.categoryId)?.archived, false);
                        assert.equal(item.amount, 1);
                        assert.equal(item.billable, false);
                        assert.ok(Object.values(ids).includes(item.userId));
                        Object.assign(item, { quantity: 1, locked: false, fileId: item.file ? fileId : null });
                    }
                    store.set(item.id, item);
                    return reply(item, 201);
                }
                assert.ok(target && target.id !== priorExpense && target.id !== priorCategory);
                if (method === "downloadReceipt") {
                    row.status = 200;
                    return new Response(receiptBytes);
                }
                if (method === "get") return reply(target);
                if (method === "delete") {
                    if (isCategory) {
                        assert.equal(target.archived, true);
                        assert.ok(![...expenses.values()].some((item) => item.categoryId === target.id));
                    }
                    store.delete(target.id);
                    return reply(null, isCategory ? 204 : 200);
                }
                if (isCategory) assert.equal(target.archived, false);
                else assert.equal(dataSent.changeFields, "NOTES");
                return reply(Object.assign(target, dataSent));
            }, { allowExpenseForms: forms })(input, init);
        };
    }

    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { ids, users, workspace, workspaceId, clients, prefix, project: project.clean,
        calls: () => rows.length, last: () => rows.at(-1), observations: () => structuredClone(run),
        mark(name, extra) { marker = { case: name, ...extra }; }, setGuard(check) { guard = check; } };
    ctx.probe = createProbe(ctx);
    async function change(key, value) {
        assert.equal(key, "expensesEnabled");
        assert.ok(!guard);
        changes.push(value);
        enabled = value;
        if (!value) {
            assert.equal(categories.size, 11);
            assert.equal(expenses.size, 10);
            assert.equal([...expenses.values()].filter((e) => e.fileId).length, 1);
            toggled = true;
            if (mode === "callback-error") throw new Error("failed_off_confirmation");
        } else if (mode === "changed-owner") {
            const first = [...expenses.values()].find((e) => e.id !== priorExpense);
            first.notes = "unconfirmed";
        }
        ctx.mark("setting-check");
        await clients.owner.workspace(workspaceId).workspaces.get();
    }
    async function execute() {
        ctx.mark("before");
        await clients.owner.workspace(workspaceId).workspaces.get();
        return probeDisabledExpenses(ctx, change);
    }
    function clean() {
        assert.ok(!guard && enabled);
        assert.deepEqual(changes, toggled ? [false, true] : []);
        assert.deepEqual([...categories.keys()], [priorCategory]);
        assert.deepEqual([...expenses.keys()], [priorExpense]);
        assert.doesNotMatch(JSON.stringify(run), /f{22}|never-touch|0{35}\.png/);
    }
    return { execute, clean, rows, changes };
}

test("all 48 disabled controls use verified inputs, including self and other and the original receipt scopes", async () => {
    const { execute, clean, rows } = sandbox();
    assert.deepEqual(await execute(), { probes: 48, supported: 0, restricted: 48 });
    const probes = rows.filter((r) => r.case === "probe");
    assert.equal(probes.length, 48);
    assert.ok(probes.every((r) => r.settings === "off" && r.status === 403));
    for (const role of roleNames) {
        const mine = probes.filter((r) => r.role === role);
        assert.equal(mine.length, 12);
        for (const method of ["create", "get", "update", "delete"]) {
            assert.deepEqual(mine.filter((r) => r.action === "expenses." + method).map((r) => r.entity.subject), ["self", "other"]);
        }
        const receipt = mine.find((r) => r.action === "expenses.downloadReceipt");
        assert.equal(receipt.observed, "receipt-refused");
        assert.equal(receipt.entity.subject, role === "owner" ? "self" : "other");
    }
    // One initial workspace read, two transitions and 141 panel requests.
    assert.equal(rows.length, 144);
    clean();
});

test("successful disabled writes do not lead to duplicate deletes or untracked expenses", async () => {
    const { execute, clean, rows } = sandbox("allowed");
    assert.deepEqual(await execute(), { probes: 48, supported: 12, restricted: 36 });
    assert.ok(rows.some((row) => row.case === "probe" && row.observed === "exact-test-png"));
    clean();
});

test("refuse unsafe preconditions before any writes", async () => {
    for (const mode of ["listener", "truncated"]) {
        const { execute, clean, changes } = sandbox(mode);
        await assert.rejects(execute(), /nonempty_hook_inventory|incomplete_expense_inventory/);
        assert.deepEqual(changes, []);
        clean();
    }
});

test("an interruption, altered target, invalid PNG or unexpected profile still restores and cleans", async () => {
    for (const mode of ["callback-error", "settings-drift", "substitution", "interruption", "bad-receipt", "no-receipt"]) {
        const { execute, clean, rows, changes } = sandbox(mode);
        await assert.rejects(execute());
        assert.deepEqual(changes, [false, true]);
        if (["callback-error", "settings-drift"].includes(mode)) assert.ok(!rows.some((row) => row.case === "probe"));
        if (mode === "substitution") assert.ok(!rows.some((row) => row.action === "expenses.delete" && row.settings === "off"));
        clean();
    }
});

test("a changed expense cannot be deleted using only its previous receipt", async () => {
    const { execute, rows, changes } = sandbox("changed-owner");
    await assert.rejects(execute(), /unconfirmed_expense/);
    assert.deepEqual(changes, [false, true]);
    assert.ok(!rows.some((row) => row.settings === "on" && row.action.endsWith(".delete")));
});
