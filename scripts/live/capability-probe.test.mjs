import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";

import { adminCombinedArguments, compareActor, createRosterView, probeAdminExceptions, probeCombinedManaged, sweepActor, sweptActions } from "./capability-admin-combined-probe.mjs";
import {
    approvalPeriods, approvalsTimeOffArguments, counterpart, inventoryChanges, probeApprovals, probeTimeOff,
} from "./capability-approvals-timeoff-probe.mjs";
import { locksArguments, lockWindow, probeLocks } from "./capability-locks-probe.mjs";
import { createWriter, parseFlags, parseRoles } from "./capability-probe.mjs";
import { probeRates, ratesArguments } from "./capability-rates-probe.mjs";
import { applicableChecks, confirmedChecks, probeSpotChecks, scoreChecks, spotCheckArguments } from "./capability-spot-check.mjs";
import { createFixtures, fitsSettings } from "./capability-spot-fixtures.mjs";
import { referenceProfile } from "./capability-sweep.mjs";
import { checkDelta, controls, probeHeldOutLock, probeTargeted, targetedArguments } from "./capability-targeted-controls.mjs";
import { validateElevationCassette } from "./elevation-evidence.mjs";
import { createHookRotationProbe } from "./elevation-hook-access.mjs";
import { checkInventory } from "./elevation-restored.mjs";
import { allRoles, createHookBaseline, elevationRoute, projectEvidence, roleNames, seatActor, selectKeys, verifyActorRole, withProbeRoles } from "./elevation.mjs";
import { workspaceOnlyFetch } from "./orchestrator.mjs";

const combined = "team_manager+project_manager";
const four = ["owner", "team_manager", "project_manager", "member"];
const workspaceId = "a".repeat(24);
const read = (path) => JSON.parse(readFileSync(new URL("../../" + path, import.meta.url), "utf8"));
const reference = read(referenceProfile).rows[0].response.workspaceSettings;
const assigned = { owner: ["WORKSPACE_OWN"], admin: ["WORKSPACE_ADMIN"], team_manager: ["TEAM_MANAGER"],
    project_manager: ["PROJECT_MANAGER"], member: [], [combined]: ["TEAM_MANAGER", "PROJECT_MANAGER"] };
const approvalHook = { id: "f".repeat(24), workspaceId, name: "Existing", url: "https://example.invalid/hook", enabled: true,
    webhookEvent: "APPROVAL_REQUEST_STATUS_UPDATED", triggerSourceType: "WORKSPACE_ID", triggerSource: [workspaceId] };

function sandbox({ roles = four, settings = {}, refuse = () => false, hooks = [approvalHook], tamper, guard, present, slot } = {}) {
    let serial = 0x100;
    const nextId = () => (++serial).toString(16).padStart(24, "0");
    const people = new Map(roles.map((role) => [role, nextId()]));
    const userOf = (role) => people.get(role === "member" && slot ? slot : role);
    const person = (id, name, held, rates = {}) => ({ id, name, roles: held.map((role) => ({ role })), memberships: [{
        userId: id, targetId: workspaceId, membershipType: "WORKSPACE", membershipStatus: "ACTIVE", ...rates }] });
    const users = roles.map((role) => person(people.get(role), "User " + role, assigned[role]));
    const target = person("5".repeat(18) + "300e83", "TEST DEAC USER", [],
        { hourlyRate: { amount: 500, currency: "EUR" }, costRate: { amount: 300, currency: "EUR" } });
    const secondAdmin = person(nextId(), "Second admin", ["WORKSPACE_ADMIN"]);
    users.push(target, secondAdmin);
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", hourlyRate: { amount: 2000, currency: "EUR" },
        costRate: { amount: 900, currency: "EUR" }, workspaceSettings: { ...structuredClone(reference), ...settings } };
    const store = { projects: new Map(), tasks: new Map(), tags: new Map(), entries: new Map(), fields: new Map(), groups: new Map(), policies: new Map(),
        requests: new Map(), approvals: new Map(), hooks: new Map(hooks.map((hook) => [hook.id, hook])) };
    const rows = [];
    let marker = { case: "workspace" };
    const { path } = projectEvidence(workspaceId);
    const baseline = createHookBaseline(workspaceId);
    const writer = createWriter();
    const prefix = "zz-sdk-test-20261215000000000-";
    const within = (entry, url) => (!url.searchParams.get("description") || entry.description.includes(url.searchParams.get("description"))) &&
        (!url.searchParams.has("in-progress") || entry.timeInterval.end === null) &&
        (!url.searchParams.has("start") || Date.parse(entry.timeInterval.start) >= Date.parse(url.searchParams.get("start")) &&
            Date.parse(entry.timeInterval.start) <= Date.parse(url.searchParams.get("end")));

    function handle(role, op, url, body) {
        const ids = url.pathname.split("/").filter((part) => /^[a-f0-9]{24}$/.test(part)).slice(1);
        const named = (map) => [...map.values()].filter((item) => item.name.includes(url.searchParams.get("name") ?? ""))
            .filter((item) => !url.searchParams.has("archived") || String(item.archived) === url.searchParams.get("archived"));
        const add = (map, record) => {
            const item = { id: nextId(), workspaceId, archived: false, ...record };
            map.set(item.id, item);
            return item;
        };
        const entry = (userId, input, id = nextId()) => {
            const item = { id, workspaceId, userId, description: input.description, projectId: input.projectId ?? null, taskId: input.taskId ?? null,
                tagIds: input.tagIds ?? [], billable: input.billable, isLocked: false, timeInterval: { start: input.start, end: input.end ?? null },
                customFieldValues: [...store.fields.keys()].map(customFieldId => ({ customFieldId })) };
            store.entries.set(id, item);
            return item;
        };
        const approval = (userId, input) => {
            const id = nextId();
            store.approvals.set(id, { id, workspaceId, owner: { userId }, status: { state: "PENDING" }, dateRange: { start: input.periodStart } });
            return store.approvals.get(id);
        };
        const membership = (id) => users.find((user) => user.id === id).memberships[0];
        switch (op.name) {
            case "workspaces.get": return workspace;
            case "workspaces.updateBillableRate": workspace.hourlyRate = { currency: "USD", ...body }; return workspace;
            case "workspaces.updateCostRate": workspace.costRate = { ...workspace.costRate, ...body }; return workspace;
            case "workspaces.updateUserHourlyRate": Object.assign(membership(ids[0]).hourlyRate, body); return workspace;
            case "workspaces.updateUserCostRate": Object.assign(membership(ids[0]).costRate, body); return workspace;
            case "workspaces.updateUserStatus": membership(ids[0]).membershipStatus = body.status; return workspace;
            case "users.giveRole": users.find((user) => user.id === ids[0]).roles.push({ role: body.role }); return [];
            case "users.removeRole": {
                const user = users.find((item) => item.id === ids[0]);
                user.roles.splice(user.roles.findLastIndex((item) => item.role === body.role), 1);
                return null;
            }
            case "users.list": return users.filter((user) => user.name.includes(url.searchParams.get("name") ?? ""));
            case "webhooks.create": return add(store.hooks, { ...body, userId: people.get("owner"), authToken: "t0", enabled: true,
                deliveryEnabled: true, planEnabled: true });
            case "webhooks.get": return store.hooks.get(ids[0]);
            case "webhooks.update": return Object.assign(store.hooks.get(ids[0]), body);
            case "webhooks.updateToken": store.hooks.get(ids[0]).authToken += "1"; return store.hooks.get(ids[0]);
            case "webhooks.delete": store.hooks.delete(ids[0]); return null;
            case "webhooks.searchLogs": case "webhooks.getWebhookEventStatusesWithLatestLog": return [];
            case "webhooks.listForAddon": return { webhooks: [], workspaceWebhookCount: 0 };
            case "webhooks.list": return { webhooks: [...store.hooks.values()], workspaceWebhookCount: store.hooks.size };
            case "projects.create": return add(store.projects, { ...body, public: body.isPublic });
            case "projects.get": return store.projects.get(ids[0]);
            case "projects.update": return Object.assign(store.projects.get(ids[0]), body);
            case "projects.delete": assert.equal(store.projects.get(ids[0]).archived, true); store.projects.delete(ids[0]); return null;
            case "projects.list": return named(store.projects);
            case "tasks.create": return add(store.tasks, { ...body, projectId: ids[0], status: "ACTIVE" });
            case "tasks.list": return [...store.tasks.values()].filter((item) => item.projectId === ids[0]);
            case "tasks.get": return store.tasks.get(ids[1]);
            case "tasks.update": return Object.assign(store.tasks.get(ids[1]), body);
            case "tasks.delete": assert.equal(store.tasks.get(ids[1]).status, "DONE"); store.tasks.delete(ids[1]); return null;
            case "tasks.updateBillableRate": case "tasks.updateCostRate": return store.tasks.get(ids[1]);
            case "projects.updateUserHourlyRate": case "projects.updateUserCostRate": case "projects.updateEstimate": return store.projects.get(ids[0]);
            case "tags.create": return add(store.tags, body);
            case "tags.delete": store.tags.delete(ids[0]); return null;
            case "tags.list": return named(store.tags);
            case "clients.list": return [];
            case "customFields.listForWorkspace": return [...store.fields.values()];
            case "customFields.createForWorkspace": return add(store.fields, body);
            case "customFields.deleteForWorkspace": store.fields.delete(ids[0]); return null;
            case "userGroups.list": return named(store.groups);
            case "userGroups.create": return add(store.groups, { ...body, userIds: [] });
            case "userGroups.delete": store.groups.delete(ids[0]); return null;
            case "timeEntries.create": return entry(userOf(role), body);
            case "timeEntries.createForUser": return entry(ids[0], body);
            case "timeEntries.get": return store.entries.get(ids[0]) ?? { status: 404 };
            case "timeEntries.update": return entry(store.entries.get(ids[0]).userId, body, ids[0]);
            case "timeEntries.startTimer": return body.map((item) => entry(ids[0], item, item.id));
            case "timeEntries.markInvoiced": return null;
            case "timeEntries.duplicate": { const { timeInterval, ...item } = store.entries.get(ids[1]); return entry(ids[0], { ...item, ...timeInterval }); }
            case "timeEntries.updateForUser": {
                const item = [...store.entries.values()].find((value) => value.userId === ids[0] && value.timeInterval.end === null);
                item.timeInterval.end = body.end;
                return item;
            }
            case "timeEntries.delete":
                assert.ok(![...store.approvals.values()].some((item) => ["PENDING", "APPROVED"].includes(item.status.state) &&
                    !item.existing), "entry removed before its approval was withdrawn");
                return store.entries.delete(ids[0]) ? null : { status: 404 };
            case "timeEntries.deleteMany": return url.searchParams.getAll("time-entry-ids").map((id) => {
                const item = store.entries.get(id);
                store.entries.delete(id);
                return item;
            });
            case "timeEntries.listForUser": return [...store.entries.values()].filter((item) => item.userId === ids[0] && within(item, url));
            case "timeOffPolicies.list": return named(store.policies);
            case "timeOffPolicies.create": return add(store.policies, { ...body, userIds: body.users.ids, userGroupIds: body.userGroups.ids });
            case "timeOffPolicies.updateStatus": return Object.assign(store.policies.get(ids[0]), { archived: body.status === "ARCHIVED" });
            case "timeOffPolicies.delete": assert.equal(store.policies.get(ids[0]).archived, true); store.policies.delete(ids[0]);
                if (tamper !== "kept-request") for (const [id, item] of store.requests) if (item.policyId === ids[0]) store.requests.delete(id);
                return null;
            case "timeOff.submit": return add(store.requests, { policyId: ids[0], userId: userOf(role), status: { statusType: "PENDING" } });
            case "timeOff.submitForUser": return add(store.requests, { policyId: ids[0], userId: ids[1], status: { statusType: "PENDING" } });
            case "timeOff.changeTimeOffRequestStatus": store.requests.get(ids[1]).status = { statusType: body.status }; return store.requests.get(ids[1]);
            case "timeOff.withdraw": if (store.requests.get(ids[1]).status.statusType !== "PENDING") return { status: 400 };
                if (tamper !== "sticky-request") store.requests.delete(ids[1]); return null;
            case "timeOff.list": return { count: store.requests.size, requests: [...store.requests.values()]
                .filter((item) => !body.users || body.users.includes(item.userId)) };
            case "approvals.list": return [...store.approvals.values()].filter((item) => item.status.state === url.searchParams.get("status"))
                .map((approvalRequest) => ({ approvalRequest }));
            case "approvals.submit": return approval(userOf(role), body);
            case "approvals.submitForUser": return approval(ids[0], body);
            case "approvals.resubmit": return [...store.approvals.values()].at(-1);
            case "approvals.updateStatus": store.approvals.get(ids[0]).status = { state: body.state }; return store.approvals.get(ids[0]);
            default: return assert.fail("Unexpected operation " + op.name);
        }
    }
    const send = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url } = elevationRoute(request, path);
        const body = request.body ? await request.json() : undefined;
        baseline.guard({ op, url });
        const wire = { role, op, url: new URL(url), dataSent: structuredClone(body) };
        if (tamper === op.name) wire.dataSent = { ...wire.dataSent, extra: true };
        (guard ?? writer.beforeRequest)(wire);
        const row = { ...marker, operationId: op.operationId, name: op.name, role, plan: "TRIAL", settings: "a", method: op.method,
            region: "global", tokenType: "apiKey", request: { path: url.pathname.slice(url.pathname.indexOf("/workspaces/")), body } };
        rows.push(row);
        const refused = /^(?:part3|hook)-attempt$|^probe$/.test(marker.case) && refuse({ role, name: op.name, entity: marker.entity, body });
        const data = refused ? { status: 403, ...refused } : structuredClone(handle(role, op, url, body));
        row.response = data;
        row.status = [400, 403, 404].includes(data?.status) ? data.status : data === null ? 204 : op.name.endsWith("create") ? 201 : 200;
        if (row.status >= 400) return Response.json({ code: row.code = data.code ?? 501 }, { status: row.status });
        if (data === null) return new Response(null, { status: 204 });
        return Response.json(baseline.present({ op, role, data }) ?? present?.({ op, role, data }) ?? data);
    });
    const clients = Object.fromEntries((slot ? ["owner", "member"] : roles).map((role) => [role, createClockifyClient({
        apiKey: "offline", fetch: send(role), retryPolicy: false, maxRetries: 0 })]));
    const ctx = {
        workspaceId, prefix, clients, workspace: structuredClone(workspace), project: (value) => structuredClone(value),
        mark(name, extra = {}) { marker = { case: name, ...extra }; }, calls: () => rows.length, last: () => rows.at(-1),
        baselineEvents: baseline.events,
        observations: () => ({ feature: "capabilities", settings: { a: workspace.workspaceSettings }, rows: structuredClone(rows) }),
    };
    const clean = () => {
        for (const name of ["projects", "tags", "entries", "groups", "fields"]) assert.equal(store[name].size, 0, name);
        assert.deepEqual([...store.hooks.values()], hooks);
        assert.equal(rows.at(-1).observed, "settings-unchanged");
        assert.ok(!rows.some((row) => row.case === "part3-attempt"));
    };
    return { ctx, writer, rows, store, users, people, workspace, target, secondAdmin, clean,
        probes: (name, role) => rows.filter((row) => row.case === "probe" && (!name || row.name === name) && (!role || row.role === role)) };
}

test("an actor needs exactly the role it claims", () => {
    const id = "b".repeat(24);
    const roster = (...held) => [{ id, roles: held.map((role) => ({ role })) }];
    for (const role of allRoles) {
        assert.equal(verifyActorRole(roster(...assigned[role]), id, role).id, id);
        for (const extra of [...assigned[role], "TEAM_MANAGER", "UNKNOWN"]) {
            assert.throws(() => verifyActorRole(roster(...assigned[role], extra), id, role), /incorrect_role_assignment/, role + " plus " + extra);
        }
        for (const other of allRoles.filter((name) => name !== role)) {
            assert.throws(() => verifyActorRole(roster(...assigned[other]), id, role), /incorrect_role_assignment/, role + " as " + other);
        }
    }
    assert.equal(verifyActorRole(roster("PROJECT_MANAGER", "TEAM_MANAGER"), id, combined).id, id);
    const owner = ["WORKSPACE_ADMIN", "WORKSPACE_OWN"];
    assert.equal(verifyActorRole(roster(...owner), id, "owner").id, id);
    for (const extra of [...owner, "PROJECT_MANAGER", "UNKNOWN"]) {
        assert.throws(() => verifyActorRole(roster(...owner, extra), id, "owner"), /incorrect_role_assignment/);
    }
    assert.throws(() => verifyActorRole(roster("WORKSPACE_ADMIN", "WORKSPACE_OWN"), id, "admin"));
    assert.throws(() => verifyActorRole(roster(...assigned[combined], "WORKSPACE_ADMIN"), id, combined));
    assert.throws(() => verifyActorRole([...roster(), ...roster()], id, "member"));
    assert.throws(() => verifyActorRole(roster(), "c".repeat(24), "member"));
    assert.throws(() => verifyActorRole(roster(), id, "toString"));
});

test("only the selected roles need a key, and every configured key is redacted", () => {
    const env = { CLOCKIFY_API_KEY: "o", TEAM_MANAGER_CLOCKIFY_API_KEY: "t", PROJECT_MANAGER_CLOCKIFY_API_KEY: "p",
        REGULAR_MEMBER_CLOCKIFY_API_KEY: "m", ADMIN_CLOCKIFY_API_KEY: "old" };
    assert.deepEqual(selectKeys(env, { CLOCKIFY_API_KEY: "ignored" }, four).keys, { owner: "o", team_manager: "t", project_manager: "p", member: "m" });
    const { keys, secrets } = selectKeys(env, { ADMIN_CLOCKIFY_API_KEY: "a", COMBINED_CLOCKIFY_API_KEY: "c" }, ["owner", "admin"]);
    assert.deepEqual(keys, { owner: "o", admin: "a" });
    assert.deepEqual(new Set(secrets), new Set(["o", "t", "p", "m", "a", "old", "c"]));
    assert.equal(selectKeys({ CLOCKIFY_API_KEY: "o" }, { COMBINED_CLOCKIFY_API_KEY: "c" }, ["owner", combined]).keys[combined], "c");
    assert.throws(() => selectKeys(env, { ADMIN_CLOCKIFY_API_KEY: "o" }, ["owner", "admin"]), /missing_or_duplicate_role_key/);
    assert.throws(() => selectKeys(env, {}, ["owner", combined]), /missing_or_duplicate_role_key/);
    for (const roles of [["admin"], ["owner", "owner"], ["owner", "guest"]]) assert.throws(() => selectKeys(env, {}, roles), /invalid_active_roles/);
});

test("a narrower panel is temporary, also after a failure", async () => {
    await assert.rejects(withProbeRoles(["owner", "member"], async () => {
        assert.deepEqual(roleNames, ["owner", "member"]);
        throw new Error("stopped");
    }), /stopped/);
    assert.deepEqual(roleNames, four);
    for (const roles of [["member", "owner"], ["owner", "admin"], []]) await assert.rejects(withProbeRoles(roles, () => {}), /invalid_probe_roles/);
});

test("approval types are routed and recorded only where the path has one", () => {
    const { path } = projectEvidence(workspaceId);
    const base = "https://api.clockify.me/api/v1/workspaces/" + workspaceId + "/approval-requests/";
    const route = (tail, method = "POST") => elevationRoute(new Request(base + tail, { method }), path);
    assert.equal(route("EXPENSE").op.name, "approvals.submitWithType");
    assert.equal(route("TIMESHEET").path, "/workspaces/000000000000000000000001/approval-requests/TIMESHEET");
    const user = "users/" + "b".repeat(24) + "/";
    assert.equal(route(user + "TIMESHEET_AND_EXPENSE").op.name, "approvals.submitForUserWithType");
    assert.equal(route("b".repeat(24), "PATCH").op.name, "approvals.updateStatus");
    for (const [tail, method] of [["TIMESHEET_AND_EXPENSE"], ["b".repeat(24)], [user + "OTHER"], ["TIMESHEET", "PATCH"]]) {
        assert.throws(() => route(tail, method), /unrecognized_operation/);
    }
});

test("a temporary role is valid evidence only after the owner's workspace read", () => {
    const { workspaceIdSha256 } = read("spec/evidence/live-sandbox-fingerprint.json");
    const scope = "/workspaces/000000000000000000000001";
    const row = (operationId, role, tail = "", status = 200) => {
        const op = [...operations().values()].find((item) => item.operationId === operationId);
        return { case: "probe", operationId, method: op.method, path: op.path, role, plan: "TRIAL", settings: "a", region: "global",
            tokenType: "apiKey", request: { path: scope + tail, query: {} }, status, response: null };
    };
    const check = (...rows) => validateElevationCassette({ schemaVersion: 1, workspaceIdSha256, feature: "capabilities-spot-check",
        recordedAt: "2026-01-01T00:00:00Z", settings: { a: {} }, rows });
    const start = row("getWorkspaceInfo", "owner");
    for (const role of ["admin", combined]) {
        check(start, row("getWorkspaceInfo", role));
        assert.throws(() => check(row("getWorkspaceInfo", role)), /row 0/);
        assert.throws(() => check({ ...start, status: 403 }, row("getWorkspaceInfo", role)), /row 1/);
    }
    assert.throws(() => check(start, row("getWorkspaceInfo", "project_manager+team_manager+admin")), /row 1/);
    check(start, row("createApprrovalRequest_1", "admin", "/approval-requests/TIMESHEET", 403));
    const user = "/approval-requests/users/000000000000000000000002/";
    check(start, row("createApprovalForOtherWithType", "admin", user + "TIMESHEET_AND_EXPENSE", 403));
    for (const bad of [row("createApprrovalRequest_1", "admin", "/approval-requests/OTHER"),
        row("createApprovalForOtherWithType", "admin", user + "other"), row("updateApprovalRequest", "admin", "/approval-requests/TIMESHEET")]) {
        assert.throws(() => check(start, bad), /row 1/);
    }
});

test("existing listeners stay hidden, unchanged and out of reach", () => {
    const op = (name) => operations().get(name);
    const url = (tail) => new URL("https://api.clockify.me/api/v1/workspaces/" + workspaceId + "/webhooks" + tail);
    const list = (...webhooks) => ({ webhooks, workspaceWebhookCount: webhooks.length });
    const view = (hooks, data, role = "owner") => hooks.present({ op: op("webhooks.list"), role, data });
    const added = { ...approvalHook, id: "e".repeat(24), name: "zz-sdk-test-hook", webhookEvent: "NEW_TAG" };
    const hooks = createHookBaseline(workspaceId);
    assert.throws(() => hooks.guard({ op: op("webhooks.create"), url: url("") }), /unconfirmed_webhook_baseline/);
    assert.deepEqual(view(hooks, list(approvalHook)), list());
    assert.deepEqual(view(hooks, list(approvalHook, added)), list(added));
    assert.deepEqual(view(hooks, list(approvalHook), "member"), list());
    assert.deepEqual(hooks.events(), ["APPROVAL_REQUEST_STATUS_UPDATED"]);
    hooks.guard({ op: op("webhooks.delete"), url: url("/" + added.id) });
    for (const name of ["webhooks.get", "webhooks.update", "webhooks.delete"]) {
        assert.throws(() => hooks.guard({ op: op(name), url: url("/" + approvalHook.id) }), /baseline_webhook_request/);
    }
    assert.throws(() => hooks.guard({ op: op("webhooks.updateToken"), url: url("/" + approvalHook.id + "/token") }), /baseline_webhook_request/);
    assert.throws(() => view(hooks, list()), /webhook_baseline_changed/);
    assert.throws(() => view(hooks, list({ ...approvalHook, enabled: false })), /webhook_baseline_changed/);
    assert.throws(() => view(createHookBaseline(workspaceId), list(added)), /test_webhook_left_behind/);
    assert.throws(() => view(createHookBaseline(workspaceId), list({ ...approvalHook, webhookEvent: "TAG_DELETED" })), /other_tag_listener/);
});

test("the restoration inventory accepts an existing listener only with the flag", () => {
    const check = (hook, options) => {
        const row = { status: 200 };
        checkInventory("webhooks.list", { webhooks: [hook], workspaceWebhookCount: 1 }, row, workspaceId, options);
        return row.observed;
    };
    const allow = { allowNonTag: true };
    assert.throws(() => check(approvalHook), /inventory_needs_review/);
    assert.equal(check(approvalHook, allow), "only-existing-listeners");
    for (const change of [{ webhookEvent: "NEW_TAG" }, { name: "zz-sdk-test-left" }]) {
        assert.throws(() => check({ ...approvalHook, ...change }, allow), /inventory_needs_review/);
    }
});

function rotation(original, { roles = ["owner"], interfere } = {}) {
    const ownerId = "b".repeat(24), url = "https://synthetic.trycloudflare.com/" + "c".repeat(64);
    const hooks = new Map(original.map((hook) => [hook.id, hook]));
    const rows = [];
    const { beforeRequest, execute } = createHookRotationProbe(async () => ({ url, close: async () => {} }), false, { preserveBaseline: true });
    let serial = 0, marker;
    const send = (role) => async (request) => {
        const { op, url: target } = elevationRoute(request, (path) => path);
        const body = request.body ? await request.json() : undefined;
        beforeRequest({ role, op, url: target, dataSent: body });
        const row = { ...marker, role, name: op.name, operationId: op.operationId, target: target.pathname, status: 200 };
        rows.push(row);
        const id = target.pathname.split("/")[6], hook = hooks.get(id);
        const reply = (data) => Response.json(data);
        switch (op.name) {
            case "webhooks.list": return reply({ webhooks: [...hooks.values()], workspaceWebhookCount: hooks.size });
            case "users.list": return reply([{ id: ownerId, roles: [{ role: "WORKSPACE_OWN" }] }]);
            case "webhooks.create": {
                const made = { ...body, id: String(++serial).padStart(24, "d"), workspaceId, userId: ownerId, authToken: "t0",
                    enabled: true, deliveryEnabled: true, planEnabled: true };
                hooks.set(made.id, made);
                interfere?.(hooks);
                return reply(made);
            }
            case "webhooks.updateToken": hook.authToken += "1"; return reply(hook);
            case "webhooks.get": return reply(hook);
            case "webhooks.delete": hooks.delete(id); return reply(null);
            default: return reply([]);
        }
    };
    const ctx = {
        workspaceId, prefix: "zz-sdk-test-20261215000000000-", workspace: { id: workspaceId, workspaceSettings: {} },
        clients: Object.fromEntries(roles.map((role) => [role, createClockifyClient({ apiKey: "offline", fetch: send(role), retryPolicy: false, maxRetries: 0 })])),
        mark(name, extra) { marker = { case: name, ...extra }; }, calls: () => rows.length, last: () => rows.at(-1),
    };
    return { run: () => withProbeRoles(roles, () => execute(ctx)), hooks, rows };
}

test("token rotation preserves a listener that existed before the run", async () => {
    const { run, hooks, rows } = rotation([approvalHook], { roles: ["owner", "member"] });
    assert.equal((await run()).supported, 2);
    assert.deepEqual([...hooks.values()], [approvalHook]);
    assert.ok(rows.every((row) => !row.target.includes(approvalHook.id)));

    const tag = rotation([{ ...approvalHook, webhookEvent: "NEW_TAG" }]);
    await assert.rejects(tag.run(), /disposable_hook_unconfirmed/);
    assert.ok(!tag.rows.some((row) => row.name === "webhooks.create"));
    const vanished = rotation([approvalHook], { interfere: (hooks) => hooks.delete(approvalHook.id) });
    await assert.rejects(vanished.run(), /disposable_hook_unconfirmed/);
    assert.ok(!vanished.rows.some((row) => row.name === "webhooks.updateToken"));
});

test("each script rejects unknown, incomplete or contradictory arguments", () => {
    assert.deepEqual(parseFlags(["--a", "1", "--b"], { values: ["a"], flags: ["b"] }), { a: "1", b: true });
    for (const args of [["a"], ["--a"], ["--a", "--b"], ["--b", "--b"], ["--c"]]) {
        assert.throws(() => parseFlags(args, { values: ["a"], flags: ["b"] }), /invalid_probe_arguments/);
    }
    assert.deepEqual(parseRoles("owner," + combined), ["owner", combined]);
    for (const text of ["admin", "owner,owner", "owner,guest", ""]) assert.throws(() => parseRoles(text), /invalid_probe_roles/);

    assert.deepEqual(ratesArguments([], {}).roles, four);
    assert.deepEqual(ratesArguments([], { ADMIN_CLOCKIFY_API_KEY: "a" }).roles, ["owner", "admin", "team_manager", "project_manager", "member"]);
    assert.deepEqual(ratesArguments(["--roles", "owner,admin", "--target", "Someone"], {}), { roles: ["owner", "admin"], amount: 1234, target: "Someone" });
    assert.throws(() => ratesArguments(["--amount", "1.5"], {}));

    assert.equal(locksArguments(["fixed"]).mode, "fixed");
    assert.equal(locksArguments(["timezone", "--timezone", "Asia/Tokyo"]).timezone, "Asia/Tokyo");
    for (const args of [[], ["other"], ["timezone"], ["fixed", "--timezone", "UTC"]]) assert.throws(() => locksArguments(args), /invalid_probe_arguments/);

    assert.deepEqual(approvalsTimeOffArguments(["--time-off", "--decision", "both"]).decisions, ["APPROVED", "REJECTED"]);
    assert.equal(approvalsTimeOffArguments(["--approvals"]).withdrawnHistory, false);
    for (const args of [[], ["--time-off", "--approvals"], ["--time-off", "--allow-withdrawn-history"], ["--approvals", "--probe-restorability"]]) {
        assert.throws(() => approvalsTimeOffArguments(args), /invalid_probe_arguments/);
    }

    assert.deepEqual(targetedArguments(["--setting", "dashboard", "--quick-relay"]), { setting: "dashboard", roles: ["owner"] });
    for (const args of [["--setting", "dashboard"], ["--setting", "other", "--quick-relay"],
        ["--setting", "dashboard", "--quick-relay", "--roles", "owner,admin"]]) assert.throws(() => targetedArguments(args));

    const sweep = ["--mode", "single-actor-sweep", "--actor", combined, "--label", "reference"];
    assert.deepEqual(adminCombinedArguments([...sweep, "--quick-relay", "--keys", "b,a"]).keys, ["a", "b"]);
    assert.throws(() => adminCombinedArguments(sweep), /explicit_quick_relay_required/);
    assert.deepEqual(adminCombinedArguments(["--mode", "admin-exceptions"]), { mode: "admin-exceptions", targetAdmin: undefined, deactivate: false });
    for (const args of [["--mode", "other"], ["--mode", "admin-exceptions", "--actor", "admin"],
        ["--mode", "single-actor-sweep", "--actor", "member", "--label", "x", "--quick-relay"],
        ["--mode", "single-actor-sweep", "--actor", "admin", "--label", "holdout-a", "--quick-relay"]]) {
        assert.throws(() => adminCombinedArguments(args), /invalid_probe_arguments/);
    }

    assert.deepEqual(spotCheckArguments(["--filter-setting", "timeOff.active=false"]).filter, { key: "timeOff.active", value: false });
    assert.equal(spotCheckArguments(["--filter-setting", "timeTrackingMode=STOPWATCH_ONLY"]).filter.value, "STOPWATCH_ONLY");
    assert.equal(spotCheckArguments(["--current-settings"]).filter, undefined);
    assert.deepEqual(spotCheckArguments(["--current-settings", "--ids", "a,b"]).ids, new Set(["a", "b"]));
    for (const args of [[], ["--current-settings", "--filter-setting", "a=1"], ["--filter-setting", "a"]]) assert.throws(() => spotCheckArguments(args));
});

test("rates are measured for each role and put back after every accepted write", async () => {
    const { ctx, writer, workspace, target, probes, clean } = sandbox({ refuse: ({ role }) => role !== "owner" });
    const result = await probeRates(ctx, writer, { roles: four, amount: 1234, target: target.name });
    assert.deepEqual(result, { probes: 16, supported: 4, restricted: 12, unknown: 0, skipped: [] });
    assert.deepEqual([workspace.hourlyRate, workspace.costRate], [{ amount: 2000, currency: "EUR" }, { amount: 900, currency: "EUR" }]);
    assert.deepEqual([target.memberships[0].hourlyRate.amount, target.memberships[0].costRate.amount], [500, 300]);
    assert.deepEqual(probes("workspaces.updateUserCostRate").map((row) => [row.role, row.entity.subject]), four.map((role) => [role, "other"]));
    clean();
});

test("a rate that no route could unset again is never written", async () => {
    const { ctx, writer, target, rows } = sandbox();
    target.memberships[0].costRate = null;
    const { skipped } = await probeRates(ctx, writer, { roles: ["owner"], amount: 1234, target: target.name });
    assert.deepEqual(skipped, ["workspaces.updateUserCostRate"]);
    assert.ok(!rows.some((row) => row.name === "workspaces.updateUserCostRate"));
    const inactive = sandbox({ settings: { isCostRateActive: false } });
    await assert.rejects(probeRates(inactive.ctx, inactive.writer, { roles: ["owner"], amount: 1, target: "x" }), /cost_rates_not_active/);
    assert.equal(inactive.rows.length, 0);
});

test("a write that differs from its grant never leaves the process", async () => {
    const { ctx, writer, rows, target } = sandbox({ tamper: "workspaces.updateCostRate" });
    await assert.rejects(probeRates(ctx, writer, { roles: ["owner"], amount: 1234, target: target.name }));
    assert.ok(!rows.some((row) => row.name === "workspaces.updateCostRate" || row.case === "probe"));
    assert.throws(() => writer.beforeRequest({ role: "owner", op: operations().get("tags.delete"), url: new URL("https://x.invalid") }), /unplanned_write/);
});

const lockDate = "2026-12-10T00:00:00Z";
test("the lock mode must match the workspace and leaves room on both sides", () => {
    const now = Date.parse("2026-12-15T12:00:00Z"), automatic = { changeDay: "FRIDAY" };
    const check = (settings, options, at = now) => lockWindow({ ...reference, ...settings }, options, at);
    const window = check({ lockTimeEntries: lockDate }, { mode: "fixed" });
    assert.deepEqual([window.cutoff - window.before, window.after - window.cutoff], [7200000, 7200000]);
    check({ lockTimeEntries: lockDate, automaticLock: automatic }, { mode: "automatic" });
    check({ lockTimeEntries: lockDate, lockTimeZone: "Asia/Tokyo" }, { mode: "timezone", timezone: "Asia/Tokyo" });
    assert.equal(check({ lockTimeEntries: lockDate }, { mode: "fixed" }, Date.parse(lockDate) + 600000).after, Date.parse(lockDate) + 480000);
    for (const [settings, options] of [[{}, { mode: "fixed" }], [{ lockTimeEntries: lockDate, automaticLock: automatic }, { mode: "fixed" }],
        [{ lockTimeEntries: lockDate }, { mode: "automatic" }], [{ automaticLock: automatic }, { mode: "automatic" }],
        [{ lockTimeEntries: lockDate }, { mode: "timezone", timezone: reference.lockTimeZone }],
        [{ lockTimeEntries: lockDate, lockTimeZone: "Asia/Tokyo" }, { mode: "timezone", timezone: "UTC" }],
        [{ lockTimeEntries: lockDate, forceTags: true }, { mode: "fixed" }]]) assert.throws(() => check(settings, options), /unexpected_lock_profile/);
    assert.throws(() => check({ lockTimeEntries: lockDate }, { mode: "fixed" }, Date.parse(lockDate) + 60000), /lock_date_too_recent/);
});

test("every entry write is crossed with both sides of the lock, for refused and accepted callers", async () => {
    const names = ["create", "createForUser", "update", "delete", "deleteMany", "startTimer", "updateForUser", "duplicate", "markInvoiced"];
    const past = new Date(Date.now() - 5 * 86400000).toISOString();
    for (const roles of [["owner", "member"], ["owner", "admin"]]) {
        const { ctx, writer, probes, clean } = sandbox({ roles, settings: { lockTimeEntries: past },
            refuse: ({ role, entity }) => role === "member" && entity.locked });
        const result = await probeLocks(ctx, writer, { roles, mode: "fixed" });
        assert.deepEqual(result, { probes: 40, supported: roles[1] === "member" ? 30 : 40, restricted: roles[1] === "member" ? 10 : 0, unknown: 0, skipped: [] });
        for (const role of roles) {
            for (const name of names) {
                const sides = probes("timeEntries." + name, role).map((row) => row.entity.locked);
                assert.deepEqual(sides, name === "create" ? [true, true, false, false] : [true, false], role + " " + name);
            }
        }
        clean();
    }
});

test("time off uses one new policy, removes every request and leaves existing ones alone", async () => {
    const { ctx, writer, store, probes, clean } = sandbox({ refuse: ({ role, entity }) => role === "member" && entity.subject === "other" });
    const policyId = "9".repeat(24);
    store.policies.set(policyId, { id: policyId, name: "Vacation", archived: false });
    store.requests.set("8".repeat(24), { id: "8".repeat(24), policyId, userId: "7".repeat(24), status: { statusType: "PENDING" } });
    const before = structuredClone([store.policies, store.requests]);
    const result = await probeTimeOff(ctx, writer, { roles: four, decisions: ["APPROVED"], restorabilityOnly: false });
    assert.deepEqual(result, { probes: 20, supported: 17, restricted: 3, unknown: 0 });
    assert.deepEqual([store.policies, store.requests], before);
    assert.equal(probes("timeOff.changeTimeOffRequestStatus").length, 4);
    clean();

    const only = sandbox();
    assert.equal((await probeTimeOff(only.ctx, only.writer, { roles: four, decisions: ["APPROVED"], restorabilityOnly: true })).probes, 0);
    only.clean();
});

test("a request that stays listed stops the time off probe before any measurement", { timeout: 60000 }, async () => {
    const { ctx, writer, probes, rows } = sandbox({ tamper: "sticky-request" });
    await assert.rejects(probeTimeOff(ctx, writer, { roles: four, decisions: ["APPROVED"], restorabilityOnly: false }));
    assert.equal(probes().length, 0);
    assert.ok(!rows.some((row) => row.case === "part3-attempt"));
    assert.equal(rows.filter((row) => row.name === "timeOff.submitForUser").length, 1);
    assert.equal(rows.filter((row) => row.name === "timeOffPolicies.delete").length, 1);
});

test("a decided request is removed with its policy, and one that outlives it is no evidence", { timeout: 60000 }, async () => {
    const options = { roles: four, decisions: ["APPROVED", "REJECTED"], restorabilityOnly: false };
    const both = sandbox();
    assert.equal((await probeTimeOff(both.ctx, both.writer, options)).probes, 24);
    assert.equal(both.store.requests.size, 0);
    assert.ok(!both.rows.some((row) => row.name === "timeOff.withdraw" && row.status === 400));
    both.clean();

    const kept = sandbox({ tamper: "kept-request" });
    await assert.rejects(probeTimeOff(kept.ctx, kept.writer, options), /time_off_request_not_removed/);
    assert.equal(kept.probes().length, 0);
});

test("approvals stop before the first submission unless withdrawn history is accepted", async () => {
    const { ctx, writer, rows, clean } = sandbox();
    const result = await probeApprovals(ctx, writer, { roles: four, withdrawnHistory: false });
    assert.equal(result.stopped, "approval_history_not_restorable");
    assert.equal(result.probes, 12);
    assert.ok(rows.every((row) => operations().get(row.name).effect === "read"));
    clean();
    const listener = sandbox();
    await assert.rejects(probeApprovals(listener.ctx, listener.writer, { roles: four, withdrawnHistory: true }), /existing_listener_would_fire/);
    assert.ok(listener.rows.every((row) => operations().get(row.name).effect === "read"));
});

test("a foreign approval listener stops approval writes before the first write, whatever the flags", async () => {
    for (const flags of [{}, { approvalWebhook: true }]) {
        const { ctx, writer, rows } = sandbox();
        await assert.rejects(probeApprovals(ctx, writer, { roles: four, withdrawnHistory: true, ...flags }), /existing_listener_would_fire/);
        assert.ok(rows.every((row) => operations().get(row.name).effect === "read"));
    }
    assert.throws(() => approvalsTimeOffArguments(["--approvals", "--allow-withdrawn-history", "--allow-approval-webhook"]),
        /invalid_probe_arguments/);
});

test("accepted approvals are withdrawn first, only for test users, and existing requests stay as they were", async () => {
    const { ctx, writer, store, people, probes, rows, clean } = sandbox({
        hooks: [], refuse: ({ role, name }) => role === "member" && name !== "approvals.submit",
    });
    const old = { id: "8".repeat(24), existing: true, owner: { userId: people.get("member") }, status: { state: "PENDING", updatedAt: "x" }, dateRange: { start: "2026-12-01T00:00:00Z" } };
    store.approvals.set(old.id, structuredClone(old));
    const result = await probeApprovals(ctx, writer, { roles: four, withdrawnHistory: true });
    assert.deepEqual(result.skipped, []);
    assert.equal(result.withdrawnHistory, 10);
    assert.deepEqual(store.approvals.get(old.id), old);
    const made = [...store.approvals.values()].filter((item) => !item.existing);
    assert.ok(made.every((item) => item.status.state.startsWith("WITHDRAWN_") && item.owner.userId !== people.get("owner")));
    assert.equal(probes("approvals.submit", "owner").length, 0);
    assert.equal(probes("approvals.submitForUser").length, 4);
    assert.ok(!rows.some((row) => row.name === "approvals.updateStatus" && row.request.body.state === "REJECTED"));
    clean();
});

test("inventories report any changed, missing or new record", () => {
    const before = new Map([["a", { state: "PENDING" }], ["b", { state: "APPROVED" }]]);
    assert.deepEqual(inventoryChanges(before, new Map([...before].reverse())), []);
    assert.deepEqual(inventoryChanges(before, new Map([["a", { state: "APPROVED" }], ["c", {}]])), ["a", "b", "c"]);
    assert.equal(counterpart(four, "team_manager"), "project_manager");
    assert.equal(counterpart(["owner", "admin"], "admin"), "owner");
    assert.equal(counterpart(["owner", "admin"], "admin", false), undefined);
});

test("approval periods follow the workspace and never overlap", () => {
    const take = (settings, n) => { const found = approvalPeriods(settings); return Array.from({ length: n }, () => found.next().value); };
    for (const weekStart of ["SUNDAY", "MONDAY", "SATURDAY"]) {
        const [first, second] = take({ approvalSettings: { approvalPeriod: "WEEKLY" }, weekStart }, 2);
        const names = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
        assert.equal(names[new Date(first.periodStart).getUTCDay()], weekStart);
        assert.ok(second.end <= first.start - 7 * 86400000);
    }
    const months = take({ approvalSettings: { approvalPeriod: "MONTHLY" } }, 8).map((item) => item.periodStart);
    assert.deepEqual([months[0], months[6]], ["2019-12-01T00:00:00Z", "2018-12-01T00:00:00Z"]);
    assert.throws(() => take({ approvalSettings: {} }, 1), /unknown_approval_period/);
});

test("the administrator limits are measured on users that stay as they were", async () => {
    const limited = ({ role, name, entity }) => role === "admin" && (name === "users.removeRole" || entity.targetRole !== "other");
    const { ctx, writer, users, probes, secondAdmin, target, clean } = sandbox({ roles: ["owner", "admin"], refuse: limited });
    const result = await probeAdminExceptions(ctx, writer, { deactivate: true });
    assert.deepEqual(result, { probes: 4, supported: 1, restricted: 3, unknown: 0, surprises: [] });
    assert.deepEqual(probes().map((row) => row.entity.targetRole), ["admin", "admin", "owner", "other"]);
    assert.ok(users.every((user) => user.memberships[0].membershipStatus === "ACTIVE"));
    assert.deepEqual(secondAdmin.roles, [{ role: "WORKSPACE_ADMIN" }]);
    assert.ok(probes().every((row) => row.request.body.status !== "INACTIVE" || row.role === "admin"));
    assert.ok(target.roles.length === 0);
    clean();
});

test("an accepted administrator request is undone at once and reported", async () => {
    const { ctx, writer, users, secondAdmin, rows, clean } = sandbox({ roles: ["owner", "admin"] });
    const { surprises } = await probeAdminExceptions(ctx, writer, { deactivate: false });
    assert.equal(surprises.length, 3);
    assert.deepEqual(secondAdmin.roles, [{ role: "WORKSPACE_ADMIN" }]);
    assert.ok(users.every((user) => user.memberships[0].membershipStatus === "ACTIVE"));
    assert.deepEqual(rows.filter((row) => row.case === "admin-restore").map((row) => [row.role, row.name]), [["owner", "users.giveRole"],
        ["owner", "workspaces.updateUserStatus"], ["admin", "workspaces.updateUserStatus"]]);
    clean();

    const alone = sandbox({ roles: ["owner", "admin"] });
    alone.secondAdmin.roles = [];
    await assert.rejects(probeAdminExceptions(alone.ctx, alone.writer, {}), /second_admin_required/);
    assert.ok(!alone.rows.some((row) => row.case === "part3-attempt"));
});

test("a single actor takes the member's place with its real role confirmed first", async () => {
    for (const actor of ["admin", combined]) {
        let guard;
        const roster = createRosterView();
        const { ctx, people, rows } = sandbox({ roles: ["owner", actor], slot: actor, present: roster.present, guard: (wire) => guard?.(wire) });
        const options = { actor, keys: [], verify: false, roster, setGuard(fn) { guard = fn; } };
        const result = await sweepActor(ctx, { ...options, async measure(batch) {
            assert.deepEqual(roleNames, ["owner", "member"]);
            assert.deepEqual(batch.ids, { owner: people.get("owner"), member: people.get(actor) });
            const listed = await batch.clients.owner.workspace(workspaceId).users.list({ "include-roles": true });
            for (const users of [batch.users, listed]) assert.deepEqual(users.find((user) => user.id === batch.ids.member).roles, []);
            for (const role of roleNames) await batch.probe(role, "projects.list", {}, () => batch.clients[role].workspace(workspaceId).projects.list({}));
        } });
        assert.deepEqual([...result.actions], ["projects.list"]);
        assert.equal(result.missing.length, 138);
        assert.equal(result.mismatches.length, 0);
        assert.deepEqual(roleNames, four);
        assert.equal(rows.at(-1).observed, "settings-unchanged");
        const wrong = sandbox({ roles: ["owner", actor], slot: actor, guard: () => {} });
        wrong.users[1].roles = [];
        await assert.rejects(sweepActor(wrong.ctx, { ...options, roster: createRosterView(), measure: assert.fail }), /incorrect_role_assignment/);
        await assert.rejects(sweepActor(wrong.ctx, { ...options, keys: ["forceTags"] }), /unconfirmed_settings_delta/);
    }
    assert.equal(sweptActions().size, 139);
});

test("an administrator is compared with the owner's answer outside the known limits", () => {
    const id = (name) => operations().get(name).operationId;
    const row = (role, name, status, entity = {}) => ({ case: "probe", role, operationId: id(name), status, entity, settings: "a", plan: "TRIAL" });
    const run = { settings: { a: {} }, rows: [
        row("owner", "tags.create", 201), row("member", "tags.create", 403),
        row("owner", "projects.update", 200, { archived: false, managed: true }), row("member", "projects.update", 200, { archived: false, managed: false }),
        row("owner", "clients.delete", 200, { archived: true }), row("member", "clients.delete", 400, { archived: true }),
        row("owner", "users.removeRole", 200, { targetRole: "admin" }), row("member", "users.removeRole", 403, { targetRole: "admin" }),
        { ...row("member", "tags.delete", 403), case: "crud-attempt" },
    ] };
    const admin = compareActor(run, "admin");
    assert.equal(admin.compared, 2);
    assert.deepEqual(admin.mismatches, [{ action: "tags.create", entity: {}, expected: "supported", actual: "restricted", status: 403 }]);
    assert.deepEqual(admin.uncompared.map((item) => item.action), ["clients.delete"]);
    const both = compareActor(run, combined, (action, { roles }) => {
        assert.deepEqual(roles, combined.split("+"));
        return { status: action === "tags.create" ? "restricted" : "unknown" };
    });
    assert.deepEqual([both.compared, both.mismatches.length], [1, 0]);
});

test("the single-actor verifier checks every recorded combined-role request before serialization", () => {
    const { source, probes } = read("spec/evidence/capability-coverage.json").actorValidation.find(({ actor }) => actor.includes("+"));
    const run = read(source);
    for (const row of run.rows) if (row.role === combined) row.role = "member";
    const result = compareActor(run, combined);
    assert.equal(result.compared, probes);
    assert.deepEqual(result.uncompared, []);
    assert.deepEqual(result.mismatches, []);
});

test("a targeted run needs exactly its own setting and stops before opening the relay", async () => {
    const changed = {
        "admin-pages-project": { adminOnlyPages: ["PROJECT"] }, "admin-pages-reports": { adminOnlyPages: ["REPORTS"] },
        "admin-pages-team": { adminOnlyPages: ["TEAM"] }, timesheet: { canSeeTimeSheet: true, forceProjects: true }, dashboard: { onlyAdminsSeeDashboard: true },
        "project-status": { onlyAdminsSeeProjectStatus: true }, "round-minutes": { round: { round: "Round to nearest", minutes: "6" } },
        "round-up": { round: { round: "Round up to", minutes: "15" } }, "default-billable": { defaultBillableProjects: false },
    };
    for (const [setting, change] of Object.entries(changed)) {
        checkDelta({ ...reference, ...change }, setting);
        for (const other of Object.keys(changed).filter((name) => name !== setting)) {
            assert.throws(() => checkDelta({ ...reference, ...change }, other), /unconfirmed_settings_delta/);
        }
        assert.throws(() => checkDelta({ ...reference, ...change, forceTags: true }, setting), /unconfirmed_settings_delta/);
    }
    for (const half of [{ canSeeTimeSheet: true }, { forceProjects: true }]) {
        assert.throws(() => checkDelta({ ...reference, ...half }, "timesheet"), /unconfirmed_settings_delta/);
    }
    const { ctx, rows } = sandbox();
    await assert.rejects(probeTargeted(ctx, { setting: "dashboard", roles: ["owner"], setGuard() {}, receive: assert.fail }), /unconfirmed_settings_delta/);
    assert.equal(rows.length, 0);
});

test("spot checks run only where the live settings satisfy their rule", () => {
    const check = (id, extra) => ({ id, action: "timeOff.list", role: "member", entity: {}, derivedFrom: ["anchor"], ...extra });
    const table = {
        settings: ["forceTags", "onlyAdminsCreateTag", "weekStart"], actions: { "timeOff.list": { irrelevant: { weekStart: [] } } },
        derived: { spotChecks: [
            check("module", { rule: "disabled-module", setting: "timeOff.active", value: false }),
            check("role", { rule: "refused-role", change: { onlyAdminsCreateTag: true } }),
        ] },
    };
    const anchor = { forceTags: false, onlyAdminsCreateTag: false, weekStart: "SUNDAY" };
    const ids = (settings, filter) => applicableChecks(table, { ...anchor, ...settings }, filter, () => ({ settings: anchor })).map((item) => item.id);
    assert.deepEqual(ids({ timeOff: { active: true } }), []);
    assert.deepEqual(ids({ timeOff: { active: false }, weekStart: "MONDAY", onlyAdminsCreateTag: true }), ["module", "role"]);
    assert.deepEqual(ids({ timeOff: { active: false } }, { key: "timeOff.active", value: false }), ["module"]);
    assert.deepEqual(ids({ onlyAdminsCreateTag: true }, { key: "onlyAdminsCreateTag", value: true }), ["role"]);
    table.derived.spotChecks[1].fixedSettings = ["onlyAdminsCreateTag"];
    assert.deepEqual(ids({ onlyAdminsCreateTag: true }), []);
    assert.throws(() => applicableChecks({ actions: {} }, anchor), /missing_spot_checks/);
});

test("the generated sample loads, has a fixture for each action and reads its anchors", () => {
    const table = read("spec/evidence/capability-settings.json");
    const checks = table.derived.spotChecks;
    assert.ok(checks.length);
    const ctx = { clients: { owner: { workspace: () => ({}) } }, workspaceId: "a".repeat(24), prefix: "zz-sdk-test-" };
    const { supports } = createFixtures(ctx, {}, { ids: {}, users: [] });
    for (const item of checks) assert.ok(supports(item.action), item.action);
    const { runs } = read("spec/evidence/live-probe-ledger.json").elevation;
    const completed = runs.filter(({ feature }) => feature === "capabilities-spot-check").map(({ cassette }) => read(cassette));
    const confirmed = confirmedChecks(table, completed);
    assert.deepEqual(checks.filter(({ id }) => !confirmed.has(id)).map(({ id }) => id), table.derived.pendingSpotChecks);
    for (const item of applicableChecks(table, reference)) {
        assert.equal(item.rule === "disabled-module" && item.value === false && reference[item.setting] === true, false, item.id);
    }
});

const timerSettings = { forceProjects: true, forceTags: true, breakSettings: { breaksEnabled: false } };

test("the five timer checks run with no task, the required tags and their own successful controls", async () => {
    const table = read("spec/evidence/capability-settings.json");
    const checks = table.derived.spotChecks.filter(item => item.action === "timeEntries.updateForUser" &&
        item.rule === "required-field" && (item.entity.project || item.entity.tag));
    const ids = new Set(checks.map(item => item.id));
    assert.equal(ids.size, 5);
    const { ctx, writer, rows, clean } = sandbox({ settings: timerSettings,
        refuse: ({ name }) => name === "timeEntries.updateForUser" && { status: 400 } });
    const result = await probeSpotChecks(ctx, writer, { table, ids, confirmed: new Set() });
    assert.deepEqual(new Set(result.passed), ids);
    for (const check of checks) {
        const index = rows.findIndex(row => row.case === "probe" && row.observed === "spot-check:" + check.id);
        const seed = rows[index - 1], control = rows[index + 2];
        assert.equal(seed.role, check.role);
        assert.equal(seed.name, "timeEntries.create");
        assert.equal("taskId" in seed.request.body, false);
        assert.equal(Boolean(seed.request.body.projectId), check.entity.project);
        assert.equal(seed.request.body.tagIds?.length, 1);
        assert.equal(control.case, "spot-control");
        assert.equal(control.observed, rows[index].observed);
        assert.equal(control.response.id, seed.response.id);
    }
    assert.deepEqual(confirmedChecks(table, [{ ...ctx.observations(), feature: "capabilities-spot-check" }]), ids);
    clean();
});

test("a linked duplicate uses the project manager's own entry across the Force timer switch", async () => {
    const table = read("spec/evidence/capability-settings.json");
    const check = table.derived.spotChecks.find(item => item.action === "timeEntries.duplicate" && item.entity.project);
    assert.equal(check.role, "project_manager");
    const enabled = { ...reference, timeTrackingMode: "STOPWATCH_ONLY" };
    assert.equal(applicableChecks(table, enabled).includes(check), false);
    const switched = { ...enabled, ...timerSettings };
    assert.ok(applicableChecks(table, switched).includes(check));
    let reads = 0;
    const { ctx, people, writer, rows, clean } = sandbox({ settings: timerSettings,
        refuse: ({ name }) => name === "timeEntries.duplicate" && { code: 4030 },
        present: ({ op, data }) => op.name === "workspaces.get" && reads++ < 2 ? { ...data, workspaceSettings: switched } : undefined });
    const ids = new Set([check.id]);
    const result = await probeSpotChecks(ctx, writer, { table, ids, switched: true, confirmed: new Set() });
    assert.deepEqual(result.passed, [check.id]);
    const seed = rows.find(row => row.case === "spot-setup" && row.name === "timeEntries.create");
    assert.equal(seed.role, check.role);
    assert.equal(seed.response.userId, people.get(check.role));
    assert.ok(seed.request.body.projectId && seed.request.body.taskId && seed.request.body.tagIds.length === 1);
    const run = { ...ctx.observations(), feature: "capabilities-spot-check" };
    const probe = run.rows.find(row => row.case === "probe");
    probe.settings = "switched";
    run.settings.switched = switched;
    assert.equal(probe.request.path, "/workspaces/" + workspaceId + "/user/" + seed.response.userId + "/time-entries/" + seed.response.id + "/duplicate");
    assert.deepEqual(confirmedChecks(table, [run]), ids);
    probe.code = 501;
    assert.equal(confirmedChecks(table, [run]).size, 0);
    clean();
});

test("an unlinked saved entry cannot become a linked duplicate fixture", async () => {
    const { ctx, people, users, writer, store } = sandbox({ present: ({ op, data }) =>
        op.name === "timeEntries.create" ? { ...data, taskId: null } : undefined });
    const fixtures = createFixtures(ctx, writer, { ids: Object.fromEntries(people), users });
    await assert.rejects(fixtures.prepare({ action: "timeEntries.duplicate", role: "project_manager",
        entity: { subject: "self", project: true, task: true, tag: true } }), /spot_entry_mismatch/);
    await fixtures.remove();
    assert.equal(store.entries.size, 0);
});

test("a failed fixture setup before the settings switch removes fixtures already created", async () => {
    const { ctx, writer, store } = sandbox({ tamper: "userGroups.create" });
    const spotChecks = ["tags.update", "userGroups.delete"].map((action) => ({ id: action, action, role: "member", entity: {} }));
    await assert.rejects(probeSpotChecks(ctx, writer, {
        table: { derived: { spotChecks } }, switched: true, confirmed: new Set(),
    }), /unexpected_write/);
    assert.equal(store.tags.size, 0);
});

test("a spot check passes only when every matching answer is a 403", () => {
    const operationId = operations().get("tags.create").operationId;
    const row = (status, extra) => ({ case: "probe", operationId, role: "member", status, entity: { b: 1, a: 2 }, observed: "spot-check:x", ...extra });
    const check = (id, entity) => ({ id, action: "tags.create", role: "member", entity });
    const checks = [check("x", { a: 2, b: 1 }), check("y", { a: 3 }), check("z", { a: 2, b: 1 })];
    const rows = [row(403), row(403, { role: "owner", status: 201 }), row(201, { case: "crud-attempt" })];
    assert.deepEqual(scoreChecks(checks, rows), { passed: ["x"], mismatches: [], unmeasured: ["y", "z"] });
    assert.deepEqual(scoreChecks(checks, [...rows, row(201, { observed: "spot-check:z" })]),
        { passed: ["x"], mismatches: [{ id: "z", statuses: [201] }], unmeasured: ["y"] });
    assert.deepEqual(scoreChecks(checks, [row(403), row(400)]).mismatches, [{ id: "x", statuses: [403, 400] }]);
});

test("a missing field passes only next to a successful control of the same actor", () => {
    const operationId = operations().get("tags.create").operationId;
    const row = (status, extra) => ({ case: "probe", operationId, role: "member", settings: 0, status, code: 501, entity: {},
        observed: "spot-check:required-field:x", ...extra });
    const check = { id: "required-field:x", rule: "required-field", expected: { status: 400, code: 501 },
        action: "tags.create", role: "member", entity: {} };
    const control = row(201, { case: "spot-control", code: undefined, entity: undefined });
    const passes = (answer, controls) => scoreChecks([check], [answer], controls).passed.length === 1;
    assert.equal(passes(row(400), [control]), true);
    assert.equal(passes(row(400), []), false);
    assert.equal(passes(row(400), [{ ...control, role: "owner" }]), false);
    assert.equal(passes(row(400), [{ ...control, observed: "spot-check:required-field:y" }]), false);
    assert.equal(passes(row(403), [control]), false);
    const other = { ...check, id: "required-field:y" };
    const second = row(400, { observed: "spot-check:" + other.id });
    const pair = scoreChecks([check, other], [row(400), second], [control, { ...control, observed: second.observed }]);
    assert.deepEqual(pair.passed, [check.id, other.id]);
    assert.equal(passes(row(400, { code: 1 }), [control]), false);
    assert.equal(passes(row(201), [control]), false);
    const table = { settings: [], actions: {}, derived: { spotChecks: [check] } };
    const confirmed = (rows, feature = "capabilities-spot-check") =>
        confirmedChecks(table, [{ feature, settings: [{}], rows }], () => ({ settings: {} })).size;
    assert.equal(confirmed([row(400), control]), 1);
    assert.equal(confirmed([row(400), { ...control, case: "spot-setup" }]), 0);
    assert.equal(confirmed([row(400)]), 0);
    assert.equal(confirmed([row(403)], "capabilities-spot-check-incomplete"), 0);
    assert.equal(confirmed([row(403, { case: "part3-attempt" })]), 0);
    check.change = { forceProjects: true };
    assert.equal(confirmed([row(403)]), 0);
});

test("spot checks skip incompatible lock, timer and manager settings", () => {
    const open = { timeTrackingMode: "DEFAULT", lockTimeEntries: null, onlyAdminsSeeAllTimeEntries: false };
    const check = (action, entity = {}, role = "team_manager") => ({ action, role, entity });
    assert.equal(fitsSettings(check("timeEntries.delete", { locked: true }), open), false);
    assert.equal(fitsSettings(check("timeEntries.delete"), { ...open, timeTrackingMode: "STOPWATCH_ONLY" }), false);
    assert.equal(fitsSettings(check("timeEntries.delete"), { ...open, timeTrackingMode: "STOPWATCH_ONLY" }, { prepared: true }), true);
    assert.equal(fitsSettings(check("reports.weekly", { subject: "other" }), { ...open, onlyAdminsSeeAllTimeEntries: true }), false);
    assert.equal(fitsSettings(check("reports.weekly", { subject: "other" }, "member"), { ...open, onlyAdminsSeeAllTimeEntries: true }), true);
});

test("a payment ID may have other letters, but no raw one reaches a recording", () => {
    const { path } = projectEvidence(workspaceId);
    const base = "https://api.clockify.me/api/v1/workspaces/" + workspaceId + "/invoices/";
    const route = (tail, method = "DELETE") => elevationRoute(new Request(base + tail, { method }), path);
    const invoice = "b".repeat(24), payment = "Zk9" + "x".repeat(21);
    const { op, path: recorded } = route(invoice + "/payments/" + payment);
    assert.equal(op.name, "invoicePayments.delete");
    assert.match(recorded, /^\/workspaces\/0{23}1\/invoices\/[a-f0-9]{24}\/payments\/[a-f0-9]{24}$/);
    assert.equal(route(invoice + "/payments/" + payment).path, recorded);
    assert.notEqual(route(invoice + "/payments/" + payment.replace("9", "8")).path, recorded);
    assert.equal(route(invoice + "/payments/" + "c".repeat(24)).op.name, "invoicePayments.delete");
    for (const tail of [payment + "/payments/" + payment, invoice + "/payments/" + payment + "x", invoice + "/payments/" + payment.slice(1) + "-",
        invoice + "/items/" + payment]) assert.throws(() => route(tail), /unrecognized_operation/, tail);
    assert.throws(() => route(payment, "GET"), /unrecognized_operation/);
});

test("a temporary actor fits only its own seat", () => {
    const seated = ["owner", combined, "project_manager", "member"];
    const { actual, clientNames } = seatActor({ roles: seated, actor: combined, seat: "team_manager" });
    assert.deepEqual([clientNames, clientNames.map(actual)], [four, seated]);
    const single = seatActor({ roles: ["owner", "admin"], actor: "admin" });
    assert.deepEqual(single.clientNames.map(single.actual), ["owner", "admin"]);
    assert.deepEqual(seatActor({ roles: four }).clientNames.map(seatActor({ roles: four }).actual), four);
    for (const options of [{ roles: ["owner", "admin", "project_manager", "member"], actor: "admin", seat: "team_manager" }, { roles: four, seat: "team_manager" },
        { roles: ["owner", combined], actor: combined, seat: "team_manager" }, { roles: seated, actor: combined }, { roles: four, actor: "member" },
        { roles: seated, actor: combined, seat: "toString" }]) assert.throws(() => seatActor(options), /invalid_single_actor/);
});

test("the combined managed run accepts the reference or manager edits, nothing else", () => {
    assert.deepEqual(adminCombinedArguments(["--combined-managed"]), { mode: "combined-managed", keys: [], label: "reference" });
    assert.deepEqual(adminCombinedArguments(["--combined-managed", "--keys", "canManagerEditUsersTime"]),
        { mode: "combined-managed", keys: ["canManagerEditUsersTime"], label: "manager-edit" });
    for (const extra of [["--keys", "forceTags"], ["--keys", "canManagerEditUsersTime,forceTags"], ["--actor", combined], ["--mode", "admin-exceptions"],
        ["--quick-relay"]]) assert.throws(() => adminCombinedArguments(["--combined-managed", ...extra]), /invalid_probe_arguments/);
});

test("the combined caller manages a new project only during the run", async () => {
    for (const keys of [[], ["canManagerEditUsersTime"]]) {
        for (const held of [["TEAM_MANAGER"], ["TEAM_MANAGER", "PROJECT_MANAGER"]]) {
            const { ctx, writer, users, rows, probes, clean } = sandbox({ settings: Object.fromEntries(keys.map((key) => [key, true])),
                refuse: ({ name }) => name === "tasks.updateCostRate" });
            const actor = users[1];
            actor.roles = held.map((role) => ({ role }));
            const before = structuredClone(users);
            const run = probeCombinedManaged(ctx, writer, { keys, setGuard() {}, async managedWrites(batch, options) {
                assert.deepEqual(roleNames, ["owner", "team_manager"]);
                assert.ok(actor.roles.some(({ role }) => role === "PROJECT_MANAGER") && options.includeUnmanaged);
                assert.deepEqual(Object.keys(batch.ids), four);
                return { probes: 9 };
            } });
            if (held.includes("PROJECT_MANAGER")) {
                await assert.rejects(run, /combined_role_unconfirmed/);
                assert.equal(probes().length, 0);
                assert.equal(rows.some(row => row.case === "part3-attempt"), false);
                assert.equal(rows.at(-1).name, "projects.delete");
                assert.equal(rows.at(-1).status, 204);
            } else {
                const result = await run;
                assert.equal(result.managed.probes, 9);
                assert.equal(result.restricted, 1);
                assert.ok(probes().length >= 12 && probes().every((row) => row.role === "team_manager" && row.entity.managed === true));
                clean();
            }
            assert.equal(rows.filter((row) => row.name === "users.giveRole").length, 1);
            assert.equal(rows.filter((row) => row.name === "users.removeRole").length, 1);
            assert.deepEqual(users, before);
        }
    }
});

test("the combined role is revoked after a failure, and yields no evidence", async () => {
    const options = { keys: [], setGuard() {} };
    const failing = sandbox();
    const before = structuredClone(failing.users);
    await assert.rejects(probeCombinedManaged(failing.ctx, failing.writer, { ...options, async managedWrites() { throw new Error("stopped"); } }), /stopped/);
    assert.deepEqual(failing.users, before);
    assert.equal(failing.store.projects.size, 0);
    assert.equal(failing.probes().length, 0);

    const nobody = sandbox();
    await assert.rejects(probeCombinedManaged(nobody.ctx, nobody.writer, { ...options, managedWrites: async () => ({ probes: 0 }) }), /combined_manages_no_test_user/);
    assert.deepEqual(nobody.users, before);
    assert.equal(nobody.probes().length, 0);

    const other = sandbox({ settings: { canManagerEditUsersTime: true } });
    await assert.rejects(probeCombinedManaged(other.ctx, other.writer, { ...options, managedWrites: assert.fail }), /unconfirmed_settings_delta/);
    assert.equal(other.rows.length, 0);
    const wrong = sandbox();
    wrong.users[1].roles = [{ role: "WORKSPACE_ADMIN" }];
    await assert.rejects(probeCombinedManaged(wrong.ctx, wrong.writer, { ...options, managedWrites: assert.fail }), /incorrect_role_assignment/);
    assert.ok(!wrong.rows.some((row) => row.name === "users.giveRole"));
});

test("a bundle always takes the four roles, and the held-out lock takes no options", () => {
    const relay = ["--quick-relay"];
    for (const bundle of ["core8-hooks", "webhooks-4roles"]) {
        assert.deepEqual(targetedArguments(["--control", "task-rate", "--bundle", bundle, ...relay]), { setting: "task-rate", roles: four, bundle });
    }
    assert.deepEqual(targetedArguments(["--control", "held-out-lock"]), { setting: "held-out-lock", roles: four });
    for (const args of [["--control", "task-rate", "--bundle", "core8-hooks"], ["--control", "task-rate", "--bundle", "other", ...relay],
        ["--control", "task-rate", "--setting", "task-rate", ...relay], ["--control", "toString", ...relay], relay,
        ["--control", "task-rate", "--bundle", "core8-hooks", "--roles", "owner,member", ...relay],
        ["--control", "held-out-lock", ...relay], ["--control", "held-out-lock", "--bundle", "core8-hooks"]]) {
        assert.throws(() => targetedArguments(args), /invalid_probe_arguments/, args.join(" "));
    }
});

const creationOff = (field) => ({ entityCreationPermissions: { ...reference.entityCreationPermissions, [field]: "ADMINS_AND_PROJECT_MANAGERS" } });
const bundled = {
    "task-rate": { taskRateEnabled: false }, "private-projects": { isProjectPublicByDefault: false }, "task-billable": { taskBillableEnabled: true },
    "week-start": { weekStart: "MONDAY" }, "force-projects": { forceProjects: true }, "manager-edit": { canManagerEditUsersTime: true },
    "project-creation": { onlyAdminsCreateProject: true, ...creationOff("whoCanCreateProjectsAndClients") },
    "task-creation": { onlyAdminsCreateTask: true, ...creationOff("whoCanCreateTasks") },
    "tag-creation": { onlyAdminsCreateTag: true, ...creationOff("whoCanCreateTags") },
};

test("each new control accepts only its own setting with its forced companion", () => {
    for (const [setting, change] of Object.entries(bundled)) {
        checkDelta({ ...reference, ...change }, setting);
        for (const other of Object.keys(controls).filter((name) => name !== setting)) {
            assert.throws(() => checkDelta({ ...reference, ...change }, other), /unconfirmed_settings_delta/, setting + " as " + other);
        }
        for (const extra of [{ forceTags: true }, { canSeeTimeSheet: true }]) {
            assert.throws(() => checkDelta({ ...reference, ...change, ...extra }, setting), /unconfirmed_settings_delta/);
        }
    }
    const { onlyAdminsCreateTag } = bundled["tag-creation"];
    for (const half of [{ onlyAdminsCreateTag }, { onlyAdminsCreateTag, ...creationOff("whoCanCreateTasks") }]) {
        assert.throws(() => checkDelta({ ...reference, ...half }, "tag-creation"), /unconfirmed_settings_delta/);
    }
    assert.throws(() => checkDelta({ ...reference, weekStart: "OTHER" }, "week-start"), /unconfirmed_settings_delta/);
});

const hookActions = ["create", "get", "update", "searchLogs", "getWebhookEventStatusesWithLatestLog", "delete", "updateToken", "listForAddon"]
    .map((name) => "webhooks." + name);
const core8 = ["workspaces.updateBillableRate", "workspaces.updateCostRate", "workspaces.updateUserHourlyRate", "workspaces.updateUserCostRate",
    "timeOff.submit", "timeOff.submitForUser", "timeOff.withdraw", "timeOff.changeTimeOffRequestStatus"];

test("one bundled run measures every action for all four roles beside an existing listener", async () => {
    for (const [bundle, expected] of [["core8-hooks", [...core8, ...hookActions]], ["webhooks-4roles", hookActions]]) {
        let guard, closed = 0;
        const { ctx, writer, probes, clean } = sandbox({ settings: bundled["task-rate"],
            refuse: ({ role, name }) => role !== "owner" && !["timeOff.submit", "timeOff.withdraw"].includes(name), guard: (wire) => guard?.(wire) });
        const result = await probeTargeted(ctx, { setting: "task-rate", roles: four, bundle, writer, setGuard(fn) { guard = fn; },
            receive: async () => ({ url: "https://synthetic.ngrok-free.app/" + "c".repeat(64), close: async () => { closed++; } }) });
        for (const name of expected) assert.deepEqual([...new Set(probes(name).map((row) => row.role))], four, bundle + " " + name);
        assert.deepEqual([...new Set(probes().map((row) => row.name))].sort(), [...expected].sort());
        assert.equal(result.addonFilter.unconfirmed, 0);
        assert.deepEqual([closed, guard, Boolean(result.rates)], [1, undefined, bundle === "core8-hooks"]);
        clean();
    }
});

test("a relay that doesn't open stops a bundle before its first write", async () => {
    const { ctx, writer, rows } = sandbox({ settings: bundled["task-rate"] });
    await assert.rejects(probeTargeted(ctx, { setting: "task-rate", roles: four, bundle: "core8-hooks", writer, setGuard() {},
        receive: async () => { throw new Error("relay_failed"); } }), /relay_failed/);
    assert.deepEqual([...new Set(rows.map((row) => row.name))], ["webhooks.list"]);
});

test("a held-out lock needs an unseen date and fails on any wrong prediction", async () => {
    const lockTimeEntries = "2026-12-10T08:00:00Z";
    const profiles = [{ settings: { lockTimeEntries: null } }, { settings: { lockTimeEntries: "2026-12-12T08:00:00Z" } }];
    const settings = { lockTimeEntries };
    const passing = sandbox({ settings });
    let checked;
    const result = await probeHeldOutLock(passing.ctx, passing.writer, { roles: four, profiles, validate(run, verify) {
        checked = run.rows.filter((row) => row.case === "probe").length;
        assert.equal(verify, true);
        return { mismatches: [] };
    } });
    assert.ok(checked > 0 && result.probes === checked);
    passing.clean();

    const failing = sandbox({ settings });
    await assert.rejects(probeHeldOutLock(failing.ctx, failing.writer, { roles: four, profiles, validate: () => ({ mismatches: [{}] }) }), /prediction_mismatch/);
    for (const [change, seen] of [[settings, [...profiles, { settings: { lockTimeEntries: "2026-12-10T00:00:00-08:00" } }]], [settings, []], [{}, profiles]]) {
        const { ctx, writer, rows } = sandbox({ settings: change });
        await assert.rejects(probeHeldOutLock(ctx, writer, { roles: four, profiles: seen, validate: assert.fail }), /lock_date_not_held_out/);
        assert.equal(rows.length, 0);
    }
});

test("a field that is created as optional is made required, and is removed either way", async () => {
    for (const refused of [false, true]) {
        const calls = [], workspaceId = "a".repeat(24), fieldId = "b".repeat(24);
        const ctx = { workspaceId, prefix: "zz-sdk-test-", mark() {}, last: () => ({}),
            clients: { member: { workspace: () => ({ timeEntries: { listForUser: async () => [] } }) }, owner: { workspace: () => ({}) } } };
        const writer = { async send(_, role, name, input) {
            calls.push(name);
            if (name === "timeEntries.create") return { id: "c".repeat(24), workspaceId, userId: "d".repeat(24),
                description: input.description, timeInterval: { start: input.start, end: null } };
            const field = { id: fieldId, workspaceId, name: input.name, type: "LINK", status: "VISIBLE" };
            if (name === "customFields.createForWorkspace") return { ...field, required: false };
            if (name === "customFields.updateForWorkspace") return { ...field, required: !refused };
        } };
        const fixtures = createFixtures(ctx, writer, { ids: { member: "d".repeat(24) }, users: [] });
        const prepared = fixtures.prepare({ action: "timeEntries.updateForUser", role: "member", rule: "required-field",
            entity: { subject: "self", running: true, requiredCustomField: true, fieldType: "LINK" } });
        if (refused) await assert.rejects(prepared, /field_not_required/);
        else await prepared;
        assert.ok(calls.includes("customFields.updateForWorkspace"));
        await fixtures.remove();
        assert.ok(calls.includes("customFields.deleteForWorkspace"));
    }
});

test("an edit of the actor's own entry gets an entry of the actor", async () => {
    for (const [subject, expected] of [["self", "timeEntries.createForUser"], ["other", "timeEntries.create"]]) {
        const calls = [], workspaceId = "a".repeat(24);
        const ids = { owner: "b".repeat(24), member: "c".repeat(24), team_manager: "d".repeat(24) };
        const ctx = { workspaceId, prefix: "zz-sdk-test-", mark() {}, last: () => ({}), clients: { owner: { workspace: () => ({
            projects: { get: async () => ({ memberships: [] }) },
            tasks: { get: async ({ taskId }) => ({ status: taskId.endsWith("2") ? "DONE" : "ACTIVE" }) },
        }) } } };
        let next = 0;
        const writer = { async send(_, role, name, input) {
            calls.push({ name, userId: input.userId });
            const id = "e".repeat(23) + next++;
            if (name === "projects.create") return { id, workspaceId, name: input.name, public: true, archived: false };
            if (name === "tags.create") return { id, workspaceId, name: input.name, archived: false };
            if (name === "tasks.create") return { id: "f".repeat(23) + (input.name.endsWith("done") ? "2" : "1"), projectId: input.projectId, status: "ACTIVE" };
            return { id, workspaceId, userId: input.userId ?? ids.owner, description: input.description };
        } };
        const role = subject === "self" ? "team_manager" : "member";
        await createFixtures(ctx, writer, { ids, users: [] }).prepare({ action: "timeEntries.update", role,
            rule: "refused-role", entity: { subject } });
        const made = calls.filter((call) => call.name.startsWith("timeEntries."));
        assert.deepEqual(made, [{ name: expected, userId: subject === "self" ? ids.team_manager : undefined }]);
    }
});
