import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { probeDisabledTimeOff } from "./capability-disabled-time-off.mjs";
import { createProbe } from "./capability-sweep.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

// Real SDK serialization with a memory-only transport. The pre-existing policy
// and group can be counted but are never eligible for a probe or cleanup.
function sandbox(mode = "deny") {
    let sequence = 0, active = true, guard, marker, group;
    const id = () => (++sequence).toString(16).padStart(24, "f");
    const workspaceId = id(), prefix = "zz-sdk-test-20261213000000000-";
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const on = { forceTags: false, timeOff: { active: true, regularUserCanSeeOtherUsersTimeOff: false } };
    const off = { forceTags: false, timeOff: { active: false, regularUserCanSeeOtherUsersTimeOff: mode === "drift" } };
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: on };
    const run = { rows: [], settings: { on, off } }, { rows } = run;
    const project = projectEvidence(workspaceId, { reports: true });
    const oldGroup = { id: id(), workspaceId, name: "never-touch", userIds: [ids.member] };
    const prior = { id: id(), workspaceId, name: "never-touch", archived: false, userIds: [ids.member] };
    const policies = new Map([[prior.id, prior]]);
    const writes = new Set(), changes = [];

    function send(role) {
        return workspaceOnlyFetch(workspaceId, async (request) => {
            const { op, url, path } = elevationRoute(request, project.path);
            const dataSent = await scopedRequestBody(request, workspaceId);
            if (!active) {
                if (mode === "substitute" && op.name === "timeOffPolicies.delete") {
                    url.pathname = url.pathname.replace(/[^/]+$/, prior.id);
                }
                if (op.name === "timeOffPolicies.update") {
                    if (mode === "users") dataSent.users.ids.push(ids.member);
                    if (mode === "other-group") dataSent.userGroups.ids = [oldGroup.id];
                    if (mode === "approve") dataSent.approve.requiresApproval = true;
                }
                if (mode === "query" && op.name === "balances.listForPolicy") url.searchParams.set("page-size", "6");
            }
            if (op.name !== "workspaces.get") assert.equal(typeof guard, "function");
            guard?.({ role, op, url: new URL(url), dataSent });
            const settings = active ? "on" : "off";
            const row = { ...marker, role, action: op.name, operationId: op.operationId, settings, plan: "TRIAL",
                request: { path, query: project.query(url.searchParams),
                    ...(dataSent !== undefined && { body: project.clean(dataSent) }) } };
            rows.push(row);
            const reply = (value, status = 200) => {
                row.status = status;
                row.response = project.clean(value);
                return Response.json(value, { status });
            };
            if (op.name === "workspaces.get") return reply({ ...workspace, workspaceSettings: run.settings[settings] });
            if (op.name === "webhooks.list") {
                const hooks = mode === "listener" ? [{ workspaceId, id: id(), webhookEvent: "NEW_TAG" }] : [];
                return reply({ webhooks: hooks, workspaceWebhookCount: hooks.length });
            }
            const [resource, method] = op.name.split(".");
            const parts = url.pathname.split("/");
            if (resource === "userGroups") {
                assert.equal(role, "owner");
                if (method === "list") {
                    assert.equal(url.searchParams.get("includeTeamManagers"), "true");
                    row.lastPage = mode !== "partial-group";
                    return reply([oldGroup, group].filter((v) => v?.name.includes(url.searchParams.get("name"))));
                }
                assert.ok(active);
                if (method === "create") {
                    assert.ok(!group && dataSent.name.startsWith(prefix));
                    assert.deepEqual(Object.keys(dataSent), ["name"]);
                    group = { id: id(), workspaceId, name: dataSent.name, userIds: [], teamManagers: [] };
                    return reply(group, 201);
                }
                assert.equal(method, "delete");
                assert.equal(group.id, parts.at(-1));
                assert.equal(group.userIds.length, 0);
                assert.equal(policies.size, 1);
                const removed = group;
                group = undefined;
                return reply(removed);
            }
            if (op.name === "timeOffPolicies.list") {
                assert.ok(active && role === "owner");
                assert.deepEqual(Object.fromEntries(url.searchParams), { page: "1", "page-size": "200", status: "ALL" });
                row.lastPage = mode !== "partial";
                const entries = [...policies.values()].map(({ id, workspaceId, name, archived, userIds }) =>
                    ({ id, workspaceId, name, archived, userIds }));
                if (mode === "foreign") entries[0].workspaceId = id();
                if (mode === "occupied") entries[0].name = prefix + "existing";
                return reply(entries);
            }
            assert.ok(group);
            const target = policies.get(parts.at(-1));
            if (op.name !== "timeOffPolicies.create") assert.ok(target && target.id !== prior.id);
            if (active) {
                assert.equal(role, "owner");
                assert.ok(!row.entity);
            } else {
                assert.equal(row.entity.policyScope, "emptyGroup");
                assert.equal(row.entity.archived, method === "delete");
                if (target) {
                    assert.equal(target.archived, row.entity.archived);
                    assert.ok(target.name.startsWith(prefix + role.replace("_", "-")));
                }
                if (op.method !== "GET" && target) {
                    assert.ok(!writes.has(target.id));
                    writes.add(target.id);
                }
                if (resource === "balanceAssignment") {
                    assert.equal(op.method, "GET");
                    assert.equal(parts.at(-3), row.entity.subject === "self" ? ids[role] :
                        role === "owner" ? ids.member : ids.owner);
                    if (mode === "grant") return reply([{ id: id() }]);
                }
                if (mode === "interruption" && method === "update") return reply({}, 503);
                if (mode === "malformed" && method === "get") return reply(null);
                if (mode === "partial-balance" && resource === "balances") {
                    row.lastPage = false;
                    return reply({ count: 0, balances: [] });
                }
                if (mode === "create-only" && method !== "create") return reply({ code: 501 }, 403);
                if (mode === "deny" || (mode === "mixed" && role !== "owner")) return reply({ code: 501 }, 403);
            }
            if (resource === "balanceAssignment") return reply([]);
            if (resource === "balances") {
                assert.equal(op.method, "GET");
                row.lastPage = true;
                return reply({ count: 0, balances: [] });
            }
            assert.equal(resource, "timeOffPolicies");
            if (method === "create" || method === "update") {
                assert.ok(dataSent.name.startsWith(prefix));
                assert.equal(dataSent.everyoneIncludingNew, false);
                assert.deepEqual(dataSent.users, { contains: "CONTAINS", ids: [], status: "ACTIVE" });
                assert.deepEqual(dataSent.userGroups, { contains: "CONTAINS", ids: [group.id], status: "ACTIVE" });
                assert.deepEqual(dataSent.approve, { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] });
                assert.equal(group.userIds.length + group.teamManagers.length, 0);
                assert.equal(dataSent.automaticAccrual, undefined);
                assert.equal(dataSent.automaticTimeEntryCreation, undefined);
                if (method === "update") {
                    assert.equal(dataSent.name, prefix + role.replace("_", "-") + "-edited");
                    assert.equal(dataSent.timeUnit, undefined);
                    assert.equal(dataSent.toilSyncMethod, "IGNORE_NEW_USERS");
                    assert.ok(!active && !target.archived);
                    target.name = dataSent.name;
                    return reply(target);
                }
                assert.equal(dataSent.timeUnit, "DAYS");
                if (!active) assert.equal(dataSent.name, prefix + role.replace("_", "-"));
                assert.ok(![...policies.values()].some((p) => p.name === dataSent.name));
                const policy = { id: id(), workspaceId, name: dataSent.name, archived: false, timeUnit: "DAYS",
                    everyoneIncludingNew: false, approve: dataSent.approve, userIds: [], userGroupIds: [group.id] };
                policies.set(policy.id, policy);
                return reply(policy, 201);
            }
            if (method === "get") return reply(target);
            if (method === "updateStatus") {
                assert.deepEqual(dataSent, { status: "ARCHIVED" });
                assert.ok(!target.archived && !target.userIds.length);
                target.archived = true;
                return reply(target);
            }
            assert.equal(method, "delete");
            assert.ok(target.archived && !target.userIds.length && policies.delete(target.id));
            return reply(null);
        });
    }

    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: send(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { clients, workspaceId, workspace, prefix, ids, users, project: project.clean,
        last: () => rows.at(-1), calls: () => rows.length, observations: () => structuredClone(run),
        mark(name, extra) { marker = { case: name, ...extra }; }, setGuard(fn) { guard = fn; } };
    ctx.probe = createProbe(ctx);
    async function change(key, value) {
        assert.equal(key, "timeOff.active");
        assert.ok(!guard);
        changes.push(value);
        active = value;
        if (!value) {
            assert.equal(policies.size, 13);
            assert.equal([...policies.values()].filter((p) => p.archived).length, 4);
            if (mode === "callback") throw new Error("interrupted_transition");
            if (mode === "no-readback") return;
            if (mode === "group-changed") group.userIds = [ids.owner];
        } else {
            if (mode === "group-changed") group.userIds = [];
            if (mode === "restore-failed") throw new Error("restore_unconfirmed");
            if (mode === "policy-changed") [...policies.values()][1].userIds = [ids.member];
        }
        ctx.mark("setting");
        await clients.owner.workspace(workspaceId).workspaces.get();
    }
    async function execute() {
        ctx.mark("initial");
        await clients.owner.workspace(workspaceId).workspaces.get();
        return probeDisabledTimeOff(ctx, change);
    }
    function clean() {
        assert.ok(active && !guard && !group);
        assert.deepEqual([...policies.values()], [prior]);
        assert.doesNotMatch(JSON.stringify(run), /never-touch|f{22}/);
    }
    return { rows, execute, changes, clean, ctx, policies };
}

test("one transition exercises all 32 disabled controls even if the owner cannot read a policy", async () => {
    const { rows, execute, changes, clean } = sandbox();
    assert.deepEqual(await execute(), { probes: 32, supported: 0, restricted: 32 });
    assert.deepEqual(changes, [false, true]);
    const probes = rows.filter((r) => r.case === "probe");
    assert.equal(probes.length, 32);
    for (const role of roleNames) {
        const mine = probes.filter((r) => r.role === role);
        assert.ok(mine.every((r) => r.settings === "off" && r.status === 403));
        assert.deepEqual(mine.map((r) => r.action).sort(), [
            "balanceAssignment.getBalanceAssignmentsForUserAndPolicy", "balanceAssignment.getBalanceAssignmentsForUserAndPolicy",
            "balances.listForPolicy", "timeOffPolicies.create", "timeOffPolicies.delete", "timeOffPolicies.get",
            "timeOffPolicies.update", "timeOffPolicies.updateStatus",
        ]);
        assert.deepEqual(mine.map((r) => r.entity.subject).filter(Boolean).sort(), ["other", "self"]);
    }
    clean();
});

test("all successful writes and role-specific refusals reconcile after restoration", async () => {
    for (const mode of ["allow", "mixed"]) {
        const { execute, clean } = sandbox(mode);
        const result = await execute();
        assert.deepEqual(result, mode === "mixed" ? { probes: 32, supported: 8, restricted: 24 } :
            { probes: 32, supported: 32, restricted: 0 });
        clean();
    }
});

test("created policies survive a disabled archive refusal and are removed on restoration", async () => {
    const { execute, clean, rows } = sandbox("create-only");
    assert.deepEqual(await execute(), { probes: 32, supported: 4, restricted: 28 });
    assert.equal(rows.filter((row) => row.case === "cleanup-policy").length, 16);
    clean();
});

test("an empty policy read cannot count as a confirmed 200 or suppress the remaining probes", async () => {
    const { execute, clean, rows } = sandbox("malformed");
    assert.deepEqual(await execute(), { probes: 32, supported: 28, restricted: 0 });
    assert.equal(rows.filter((row) => row.case === "core-unconfirmed" && row.action === "timeOffPolicies.get").length, 4);
    clean();
});

test("refuse unsafe inventory, a listener or an unverified actor before any mutation", async () => {
    for (const mode of ["partial", "partial-group", "listener", "occupied", "foreign", "identity", "inactive"]) {
        const { execute, clean, changes, rows, ctx } = sandbox(mode);
        if (mode === "identity") ctx.ids.member = ctx.ids.owner;
        if (mode === "inactive") ctx.workspace.workspaceSettings.timeOff.active = false;
        await assert.rejects(execute());
        assert.deepEqual(changes, []);
        assert.ok(!rows.some((r) => r.action.endsWith(".create")));
        clean();
    }
});

test("failures restore the setting and leave no probes or reusable mutation targets", async () => {
    for (const mode of ["drift", "callback", "no-readback", "substitute", "query", "approve", "users",
        "other-group", "interruption", "partial-balance", "grant", "group-changed"]) {
        const { execute, clean, changes, rows } = sandbox(mode);
        await assert.rejects(execute(), undefined, mode);
        assert.deepEqual(changes, [false, true]);
        assert.ok(!rows.some((r) => r.case === "probe"));
        clean();
    }
});

test("no disposal if restoration or the owner inventory is unconfirmed", async () => {
    for (const mode of ["policy-changed", "restore-failed"]) {
        const { execute, changes, rows, policies } = sandbox(mode);
        await assert.rejects(execute());
        assert.deepEqual(changes, [false, true]);
        assert.ok(!rows.some((r) => r.case === "probe" || r.case === "cleanup-policy" || r.action === "userGroups.delete"));
        assert.ok(policies.size > 1);
    }
});
