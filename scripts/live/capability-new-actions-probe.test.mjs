import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";

import { canonical } from "../lib/capability-settings.mjs";
import { createWriter } from "./capability-probe.mjs";
import { newActionsArguments, probeNewActions, runNewActions, settingsBody, withProject } from "./capability-new-actions-probe.mjs";
import { referenceProfile } from "./capability-sweep.mjs";
import { createHookBaseline, elevationRoute, projectEvidence } from "./elevation.mjs";
import { workspaceOnlyFetch } from "./orchestrator.mjs";

const four = ["owner", "team_manager", "project_manager", "member"];
const five = ["owner", "admin", "team_manager", "project_manager", "member"];
const sectionNames = ["groups", "balances", "roles", "payments", "user-status", "invoice-settings-refusals"];
const workspaceId = "a".repeat(24);
const reference = JSON.parse(readFileSync(referenceProfile, "utf8")).rows[0].response.workspaceSettings;
const assigned = { owner: ["WORKSPACE_OWN"], admin: ["WORKSPACE_ADMIN"], team_manager: ["TEAM_MANAGER"], project_manager: ["PROJECT_MANAGER"], member: [] };
const onlyAdministrators = ({ role }) => !["owner", "admin"].includes(role);

function sandbox({ roles = four, settings = {}, refuse = onlyAdministrators, lose = () => false, after, tax = 0 } = {}) {
    let serial = 0x100;
    const nextId = () => (++serial).toString(16).padStart(24, "0");
    const person = (name, held) => {
        const id = nextId();
        return { id, name, status: "ACTIVE", roles: held.map((role) => ({ role })), memberships: [
            { userId: id, targetId: workspaceId, membershipType: "WORKSPACE", membershipStatus: "ACTIVE" }] };
    };
    const users = roles.map((role) => person("User " + role, assigned[role]));
    const target = person("TEST DEAC USER", []);
    users.push(target);
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", hourlyRate: { amount: 2000, currency: "EUR" },
        workspaceSettings: { ...structuredClone(reference), invoicingEnabled: true, ...settings } };
    const maps = ["projects", "tasks", "tags", "clients", "entries", "groups", "policies", "grants", "invoices", "payments"];
    const store = Object.fromEntries(maps.map((name) => [name, new Map()]));
    store.invoiceSettings = { labels: Object.fromEntries((operations().get("invoiceSettings.update").input.properties.body
        .properties.labels.required ?? []).map((key) => [key, "Label " + key])), defaults: {}, unknown: { kept: true } };
    store.adjust = 0;
    const rows = [];
    let marker = { case: "workspace" };
    const { path } = projectEvidence(workspaceId);
    const baseline = createHookBaseline(workspaceId);
    const writer = createWriter();

    function handle(role, op, url, body) {
        const ids = url.pathname.split("/").filter((part) => /^[a-zA-Z0-9]{24}$/.test(part)).slice(1);
        const add = (map, record, id = nextId()) => {
            map.set(id, { id, workspaceId, archived: false, ...record });
            return map.get(id);
        };
        const named = (map) => [...map.values()].filter((item) => item.name.includes(url.searchParams.get("name") ?? ""))
            .filter((item) => !url.searchParams.has("archived") || String(item.archived) === url.searchParams.get("archived"));
        const remove = (map, id = ids[0]) => {
            assert.ok(map.delete(id), op.name);
            return null;
        };
        const closed = (map) => {
            assert.equal(map.get(ids[0]).archived, true);
            return remove(map);
        };
        const user = () => users.find((item) => item.id === ids[0]);
        const settle = (invoice) => {
            invoice.paid = [...store.payments.values()].reduce((sum, item) => sum + item.amount, 0);
            return invoice;
        };
        switch (op.name) {
            case "workspaces.get": return workspace;
            case "users.list": return users.filter((item) => item.name.includes(url.searchParams.get("name") ?? ""));
            case "webhooks.list": return { webhooks: [], workspaceWebhookCount: 0 };
            case "customFields.listForWorkspace": return [];
            case "projects.create": return add(store.projects, { ...body, public: body.isPublic });
            case "projects.get": return store.projects.get(ids[0]);
            case "projects.update": return Object.assign(store.projects.get(ids[0]), body);
            case "projects.delete": return closed(store.projects);
            case "projects.list": return named(store.projects);
            case "tasks.create": return add(store.tasks, { ...body, projectId: ids[0], status: "ACTIVE" });
            case "tags.create": return add(store.tags, body);
            case "tags.delete": return remove(store.tags);
            case "tags.list": return named(store.tags);
            case "clients.create": return add(store.clients, body);
            case "clients.update": return Object.assign(store.clients.get(ids[0]), body);
            case "clients.delete": return closed(store.clients);
            case "clients.list": return named(store.clients);
            case "timeEntries.create": return add(store.entries, { ...body, userId: users[roles.indexOf(role)].id, tagIds: body.tagIds ?? [],
                isLocked: false, timeInterval: { start: body.start, end: body.end ?? null } });
            case "timeEntries.get": return store.entries.get(ids[0]);
            case "timeEntries.delete": return remove(store.entries);
            case "timeEntries.listForUser": return [...store.entries.values()].filter((item) => item.userId === ids[0]);
            case "userGroups.list": return named(store.groups);
            case "userGroups.create": return add(store.groups, { ...body, userIds: [] });
            case "userGroups.delete": assert.deepEqual(store.groups.get(ids[0]).userIds, []); return remove(store.groups);
            case "userGroups.addMembers": store.groups.get(ids[0]).userIds.push(body.userId); return store.groups.get(ids[0]);
            case "userGroups.removeMember": store.groups.get(ids[0]).userIds = []; return store.groups.get(ids[0]);
            case "users.giveRole": user().roles.push({ role: body.role }); return [];
            case "users.removeRole": user().roles = user().roles.filter((item) => item.role !== body.role); return null;
            case "workspaces.updateUserStatus": {
                const membership = user().memberships[0];
                assert.notEqual(membership.membershipStatus, body.status);
                membership.membershipStatus = user().status = body.status;
                return workspace;
            }
            case "timeOffPolicies.list": return named(store.policies);
            case "timeOffPolicies.create": return add(store.policies, { ...body, userIds: body.users.ids, userGroupIds: body.userGroups.ids });
            case "timeOffPolicies.updateStatus": return Object.assign(store.policies.get(ids[0]), { archived: body.status === "ARCHIVED" });
            case "timeOffPolicies.delete": store.grants.clear(); store.adjust = 0; return closed(store.policies);
            case "timeOff.list": return { count: 0, requests: [] };
            case "approvals.list": return [];
            case "balanceAssignment.createBalanceAssignment": add(store.grants, { userId: target.id, balance: body.balance }); return null;
            case "balanceAssignment.getBalanceAssignmentsForUserAndPolicy": return [...store.grants.values()];
            case "balanceAssignment.updateBalanceAssignment": [...store.grants.values()][0].balance += body.balanceChange; return null;
            case "balanceAssignment.deleteBalanceAssignment": store.grants.clear(); return null;
            case "balances.listForPolicy": return { balances: [{ userId: target.id, balance: store.adjust }], count: 1 };
            case "balances.update": store.adjust += body.value; return null;
            case "invoices.list": return { invoices: [...store.invoices.values()], total: store.invoices.size };
            case "invoices.create": return add(store.invoices, { ...body, status: "UNSENT", amount: 0, paid: 0, items: [] });
            case "invoices.get": return store.invoices.get(ids[0]);
            case "invoices.delete": assert.equal(store.payments.size, 0); return remove(store.invoices);
            case "invoiceItems.create": { const invoice = store.invoices.get(ids[0]); invoice.items.push({ order: 1 }); invoice.amount = 1000 + tax; return invoice; }
            case "invoicePayments.create":
                add(store.payments, { amount: body.amount }, "Zk" + String(++serial).padStart(22, "x"));
                return settle(store.invoices.get(ids[0]));
            case "invoicePayments.list": return [...store.payments.values()];
            case "invoicePayments.delete": remove(store.payments, ids[1]); return settle(store.invoices.get(ids[0]));
            case "invoiceSettings.get": return store.invoiceSettings;
            case "invoiceSettings.update": return null;
            default: return assert.fail("Unexpected operation " + op.name);
        }
    }
    const send = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path: recorded } = elevationRoute(request, path);
        const body = request.body ? await request.json() : undefined;
        baseline.guard({ op, url });
        const wire = { role, op, url: new URL(url), dataSent: structuredClone(body) };
        writer.beforeRequest(wire);
        const row = { ...marker, operationId: op.operationId, name: op.name, role, recorded, request: { body } };
        rows.push(row);
        const measured = marker.case === "part3-attempt", call = { role, name: op.name, body };
        const data = measured && refuse(call) ? { status: 403 } : structuredClone(handle(role, op, url, body) ?? null);
        after?.(call, { store, users, target });
        row.status = data?.status === 403 ? 403 : measured && lose(call) ? 500 : data === null ? 204 : op.name.endsWith("create") ? 201 : 200;
        if (row.status >= 400) return Response.json({ code: 501 }, { status: row.status });
        if (data === null) return new Response(null, { status: 204 });
        return Response.json(baseline.present({ op, role, data }) ?? data);
    });
    const ctx = {
        workspaceId, prefix: "zz-sdk-test-20261216000000000-", workspace: structuredClone(workspace), project: (value) => structuredClone(value),
        clients: Object.fromEntries(roles.map((role) => [role, createClockifyClient({ apiKey: "offline", fetch: send(role), retryPolicy: false, maxRetries: 0 })])),
        mark(name, extra = {}) { marker = { case: name, ...extra }; }, calls: () => rows.length, last: () => rows.at(-1),
        baselineEvents: baseline.events,
    };
    const initial = structuredClone(users);
    return {
        ctx, writer, rows, store, users, target,
        run: (section, options = {}) => probeNewActions(ctx, writer, { section, roles, target: target.name, pause: async () => {}, ...options }),
        probes: (name) => rows.filter((row) => row.case === "probe" && (!name || row.name === name)),
        restored() {
            for (const name of maps.filter((item) => item !== "tasks")) assert.equal(store[name].size, 0, name);
            assert.deepEqual(users, initial);
        },
    };
}

test("a run names its sections and only a synthetic user", () => {
    assert.deepEqual(newActionsArguments(["--payments", "--groups"]), { sections: ["groups", "payments"], target: "TEST DEAC USER", keys: [], roles: four });
    const all = newActionsArguments(["--all", "--include-admin", "--keys", "forceTags,timeOff.active"]);
    assert.deepEqual([all.sections, all.roles, all.keys], [sectionNames, five, ["forceTags", "timeOff.active"]]);
    for (const args of [[], ["--include-admin"], ["--all", "--groups"], ["--groups", "--groups"], ["--other"], ["--groups", "--target", "Jane Doe"],
        ["--groups", "--target", "TESTER"], ["--groups", "--keys", "unknownSetting"], ["--groups", "--keys", "forceTags,forceTags"]]) {
        assert.throws(() => newActionsArguments(args), /invalid_probe_arguments/, args.join(" "));
    }
});

test("each section is its own recording, and a failure stops the rest", async () => {
    const runs = [];
    const options = newActionsArguments(["--all", "--include-admin"]);
    await runNewActions(options, async (feature, label, _execute, settings) => runs.push([feature + "-" + label, settings.roles, settings.allowNonTagWebhooks]));
    assert.deepEqual(runs.map(([name]) => name), sectionNames.map((name) => "capabilities-sweep-new-actions-" + name));
    assert.deepEqual(runs.map(([, roles]) => roles), [five, five, five, five, five, four]);
    assert.ok(runs.every(([,, allow]) => allow === true));
    const started = [];
    await assert.rejects(runNewActions(options, async (_feature, label) => {
        started.push(label);
        if (label.endsWith("balances")) throw new Error("stopped");
    }), /stopped/);
    assert.equal(started.length, 2);
});

for (const [section, actions, facts] of [
    ["groups", ["userGroups.addMembers", "userGroups.removeMember"], () => ({})],
    ["balances", ["balanceAssignment.createBalanceAssignment", "balanceAssignment.updateBalanceAssignment",
        "balanceAssignment.deleteBalanceAssignment", "balances.update"], () => ({})],
    ["roles", ["users.giveRole", "users.removeRole"], (name, role) => ({ assignedRole: "PROJECT_MANAGER",
        ...(name === "users.removeRole" && role === "admin" && { targetRole: "other" }) })],
    ["payments", ["invoicePayments.create", "invoicePayments.delete"], (name) => name.endsWith("create") ? { invoiceStatus: "UNSENT" } : {}],
    ["user-status", ["workspaces.updateUserStatus"], (_name, role) => role === "admin" ? { targetRole: "other" } : {}],
]) {
    test(section + " are measured for all five roles and fully undone", async () => {
        const { run, probes, rows, restored } = sandbox({ roles: five });
        const result = await run(section);
        assert.deepEqual([result.unknown, result.surprises], [0, []]);
        for (const name of actions) {
            assert.deepEqual([...new Set(probes(name).map((row) => row.role))], five, name);
            for (const row of probes(name)) {
                assert.deepEqual(row.entity, facts(name, row.role));
                assert.equal(row.status === 403, onlyAdministrators(row));
            }
        }
        assert.deepEqual([...new Set(probes().map((row) => row.name))].sort(), [...actions].sort());
        assert.equal(rows.at(-1).observed, "settings-unchanged");
        restored();
    });

    test(section + " are undone when every role is accepted", async () => {
        const { run, restored } = sandbox({ refuse: () => false });
        const { surprises, restricted } = await run(section);
        assert.equal(restricted, 0);
        assert.ok(surprises.length >= 3 * actions.length && surprises.every((text) => !text.includes("/owner/")));
        restored();
    });

    for (const name of actions) {
        test(name + " is undone after a lost response, without any evidence", async () => {
            const { run, probes, restored } = sandbox({ refuse: () => false, lose: (call) => call.name === name && call.role === "owner" });
            await assert.rejects(run(section), { statusCode: 500 });
            assert.equal(probes().length, 0);
            restored();
        });
    }
}

test("a payment ID that isn't hexadecimal is deleted but never recorded", async () => {
    const { run, rows, restored } = sandbox({ tax: 190 });
    await run("payments");
    const deleted = rows.filter((row) => row.name === "invoicePayments.delete");
    assert.equal(deleted.length, 7);
    for (const row of deleted) {
        assert.doesNotMatch(row.recorded, /Zk/);
        assert.match(row.recorded, /\/payments\/[a-f0-9]{24}$/);
    }
    restored();
});

test("only the exact planned payment deletion is sent, and only once", () => {
    const { beforeRequest, send } = createWriter();
    const op = operations().get("invoicePayments.delete");
    assert.throws(() => beforeRequest({ role: "owner", op, url: new URL("https://api.clockify.me/x") }), /unexpected_write/);
    const invoiceId = "b".repeat(24), payment = "Zk" + "x".repeat(22);
    const attempt = (change) => send({ workspaceId, clients: { owner: { workspace: () => ({ invoicePayments: { async delete(input) {
        const url = new URL("https://api.clockify.me/api/v1/workspaces/" + workspaceId + "/invoices/" + input.invoiceId + "/payments/" + input.paymentId);
        const wire = { role: "owner", op, url, dataSent: undefined, ...change };
        beforeRequest(wire);
        beforeRequest(wire);
    } } }) } } }, "owner", "invoicePayments.delete", { invoiceId, paymentId: payment });
    return Promise.all([{}, { role: "member" }, { dataSent: {} }, { url: new URL("https://api.clockify.me/api/v1/other") }]
        .map((change) => assert.rejects(attempt(change), /unexpected_write/)).concat(
            assert.rejects(send({ workspaceId }, "owner", "invoicePayments.delete", { invoiceId, paymentId: "../" + "x".repeat(21) }), /invalid_write_target/)));
});

test("the invoice settings are only ever refused to the three other roles", async () => {
    const { run, probes, rows, store } = sandbox({ roles: five });
    const original = structuredClone(store.invoiceSettings);
    const result = await run("invoice-settings-refusals");
    assert.deepEqual([result.probes, result.restricted, result.surprises], [3, 3, []]);
    assert.deepEqual(probes().map((row) => row.role), ["team_manager", "project_manager", "member"]);
    assert.ok(rows.filter((row) => row.name === "invoiceSettings.update").every((row) => onlyAdministrators(row) && row.status === 403));
    assert.deepEqual(probes()[0].request.body, { labels: original.labels });
    assert.deepEqual(store.invoiceSettings, original);

    const { writer, ctx } = sandbox({ roles: five });
    for (const role of ["owner", "admin"]) {
        await assert.rejects(writer.send(ctx, role, "invoiceSettings.update", settingsBody(original)), /irreversible_settings_write/);
    }
});

test("one accepted invoice settings write stops the run at once", async () => {
    const { run, rows, probes } = sandbox({ refuse: () => false });
    await assert.rejects(run("invoice-settings-refusals"), /unexpected_invoice_settings_write/);
    assert.deepEqual(rows.filter((row) => row.name === "invoiceSettings.update").map((row) => row.role), ["team_manager"]);
    assert.equal(probes().length, 0);
    const changed = sandbox({ after: ({ name }, { store }) => { if (name === "invoiceSettings.update") store.invoiceSettings.unknown.kept = false; } });
    await assert.rejects(changed.run("invoice-settings-refusals"), /invoice_settings_changed/);
});

test("the settings body keeps only accepted fields and needs every label", () => {
    const { labels } = sandbox().store.invoiceSettings;
    assert.deepEqual(settingsBody({ labels: { ...labels, other: "x" }, extra: {} }), { labels });
    const [first] = Object.keys(labels);
    for (const bad of [undefined, {}, { labels: {} }, ...(first ? [{ labels: { ...labels, [first]: null } }] : [])]) {
        assert.throws(() => settingsBody(bad), /incomplete_invoice_settings/);
    }
});

test("nothing is written unless settings, target and leftovers are as expected", async () => {
    const noWrites = (rows, allowed = []) => assert.ok(!rows.some((row) => row.case === "part3-attempt" || allowed.includes(row.name)));
    const changed = sandbox({ settings: { forceTags: !reference.forceTags } });
    await assert.rejects(changed.run("groups"), /unconfirmed_settings_delta/);
    assert.equal(changed.rows.length, 0);
    await changed.run("groups", { keys: ["forceTags"] });
    changed.restored();
    await assert.rejects(sandbox().run("toString"), /unconfirmed_settings_delta/);

    for (const alter of [
        ({ target }) => target.roles.push({ role: "PROJECT_MANAGER" }),
        ({ target }) => { target.memberships[0].membershipStatus = "INACTIVE"; },
        ({ target }) => { target.name = "Somebody"; },
        ({ users, target }) => users.push({ ...structuredClone(target), id: "c".repeat(24) }),
    ]) {
        const box = sandbox();
        alter(box);
        await assert.rejects(box.run("user-status", { target: "TEST DEAC USER" }), /unconfirmed_synthetic_target/);
        noWrites(box.rows, ["workspaces.updateUserStatus"]);
    }
    const left = sandbox();
    left.store.groups.set("d".repeat(24), { id: "d".repeat(24), name: "zz-sdk-test-old", archived: false, userIds: [] });
    await assert.rejects(left.run("groups"), /test_group_left_behind/);
    noWrites(left.rows, ["userGroups.create"]);
});

test("a section that its workspace switched off stops before any fixture", async () => {
    const off = sandbox({ settings: { timeOff: { ...reference.timeOff, active: false } } });
    await assert.rejects(off.run("balances", { keys: ["timeOff.active"] }), /time_off_not_active/);
    for (const section of ["payments", "invoice-settings-refusals"]) {
        const { ctx, writer, rows } = sandbox();
        ctx.project = () => structuredClone(reference);
        ctx.workspace.workspaceSettings.invoicingEnabled = false;
        await assert.rejects(probeNewActions(ctx, writer, { section, roles: four, target: "TEST DEAC USER" }), /invoicing_not_active/);
        assert.ok(!rows.some((row) => row.case === "part3-attempt"));
    }
});

test("a synthetic user that comes back different yields no evidence", async () => {
    const { run, probes, target } = sandbox({ after: ({ name, body }, box) => {
        if (name === "workspaces.updateUserStatus" && body.status === "ACTIVE") box.target.memberships[0].hourlyRate = { amount: 1 };
    } });
    await assert.rejects(run("user-status"), /target_user_changed/);
    assert.equal(probes().length, 0);
    assert.equal(target.memberships[0].membershipStatus, "ACTIVE");
});

test("values compare the same in any order, and a project is removed after a failure", async () => {
    assert.deepEqual(canonical({ b: [2, 1], a: null }), canonical({ a: null, b: [1, 2] }));
    assert.notDeepEqual(canonical({ a: [1] }), canonical({ a: [2] }));
    const { ctx, writer, restored } = sandbox();
    await assert.rejects(withProject({ ctx, writer, claim: (record) => record.id }, ctx.prefix + "x", () => { throw new Error("stopped"); }), /stopped/);
    restored();
});

test("every status change waits out the rate limit", async () => {
    const box = sandbox();
    const order = [];
    const send = box.writer.send;
    box.writer.send = (ctx, role, name, ...rest) => {
        if (name === "workspaces.updateUserStatus") order.push("change");
        return send(ctx, role, name, ...rest);
    };
    await box.run("user-status", { pause: async (ms) => order.push(ms) });
    assert.ok(order.includes("change"));
    assert.ok(order.every((step, index) => step !== "change" || order[index - 1] === 65_000));
});

test("the label that only the live API requires is sent", () => {
    const labels = Object.fromEntries(operations().get("invoiceSettings.update").input.properties.body.properties.labels.required.map((key) => [key, key]));
    const body = settingsBody({ labels: { ...labels, totalAmount: "t" }, defaults: { notes: "", subject: "" } });
    assert.equal(body.labels.totalAmount, "t");
    assert.deepEqual(body.defaults, { notes: "", subject: "" });
});
