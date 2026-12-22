import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

const read = path => JSON.parse(readFileSync(new URL("../../spec/evidence/" + path, import.meta.url), "utf8"));
const { context, rows } = read("recordings/probe-reads-by-id.json");
const recorded = name => rows.find(row => row.case === name);
const open = (seed, change) => createClockifyEmulator({ rateLimit: false, decisions: "model", plan: context.plan,
    settings: { ...context.workspaceSettings, ...change }, seed });
const get = (local, caller, tail) => caller.fetch("/workspaces/" + local.workspaceId + tail);
const roles = ["admin", "team_manager", "project_manager", "member"];

test("an owner and an admin read an invoice by its ID, and no other role does", async () => {
    const local = open({ clients: [{ id: "client", name: "Client", archived: false }] });
    const made = await local.fetch("/workspaces/" + local.workspaceId + "/invoices", { method: "POST", body: JSON.stringify(
        { number: "INV-1", clientId: "client", currency: "USD", issuedDate: "2026-12-01T00:00:00Z", dueDate: "2026-12-31T00:00:00Z" }) });
    const invoice = "/invoices/" + (await made.json()).id;
    assert.equal((await get(local, local, invoice)).status, recorded("invoice-get-owner").status);
    // The recording has no project manager: reads-worker-r1-project-manager.json refuses the same read.
    for (const role of roles) assert.equal((await get(local, local.asRole(role), invoice)).status, role === "admin" ? 200 : 403, role);
    assert.equal((await get(local, local, "/invoices/" + "f".repeat(24))).status, 400);
});

test("a policy read succeeds for whom the policy holds or who approves it, and is refused for the others", async () => {
    const approve = { requiresApproval: true, teamManagers: false, specificMembers: false, userIds: [] };
    const cases = { owner: {}, member: { userIds: ["CALLER"] }, approver: { approve: { ...approve, specificMembers: true, userIds: ["CALLER"] } },
        managers: { approve: { ...approve, teamManagers: true } }, group: { userIds: [], userGroupIds: ["group"] } };
    for (const [name, fields] of Object.entries(cases)) {
        const local = open({ groups: [{ id: "group", name: "Group", userIds: [], teamManagers: [] }] });
        for (const role of roles) {
            const caller = local.asRole(role);
            local.state.groups.find(row => row.id === "group").userIds = [caller.userId];
            local.state.policies.splice(0, Infinity, JSON.parse(JSON.stringify({ id: "policy", workspaceId: local.workspaceId, name: "Leave",
                allowNegativeBalance: false, allowHalfDay: false, archived: false, timeUnit: "DAYS", color: "#8BC34A", userIds: [local.userId], userGroupIds: [],
                everyoneIncludingNew: false, approve, ...fields }).replaceAll("CALLER", caller.userId)));
            const reads = role === "admin" || !["owner", "managers"].includes(name) || (name === "managers" && role === "team_manager");
            const response = await get(local, caller, "/time-off/policies/policy"), body = await response.json();
            assert.equal(response.status, reads ? 200 : 403, name + " as " + role);
            if (!reads) assert.deepEqual(body, recorded("policy-get-member").response);
            else if (role !== "admin") {
                const live = recorded("policy-of-member-member").response;
                for (const key of Object.keys(live)) if (live[key] === null && key in body) assert.equal(body[key], null, key);
            }
        }
    }
});

test("a policy that holds everyone is read by every role, and only an administrator sees that it holds everyone", async () => {
    const policy = local => ({ id: "policy", workspaceId: local.workspaceId, name: "Leave", allowNegativeBalance: false, allowHalfDay: false, archived: false,
        timeUnit: "DAYS", color: "#8BC34A", userIds: [], userGroupIds: [], everyoneIncludingNew: true,
        approve: { requiresApproval: true, teamManagers: false, specificMembers: false, userIds: [] } });
    const local = open({});
    local.state.policies.splice(0, Infinity, policy(local));
    for (const role of roles) {
        const response = await get(local, local.asRole(role), "/time-off/policies/policy"), body = await response.json();
        // live-policy-readers.json rows 8, 13 and 18. The administrator reads the IDs of all people; emulator-time-off.test.mjs has their order.
        assert.deepEqual([response.status, body.everyoneIncludingNew, body.userIds?.toSorted() ?? null],
            role === "admin" ? [200, true, local.state.users.map(user => user.id).toSorted()] : [200, false, null], role);
    }
});

test("with time off switched off, each recorded time-off operation is refused for every role", async () => {
    const sweep = read("cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json").rows;
    let off = false;
    const recordedOff = sweep.filter(row => {
        if (row.response?.workspaceSettings) off = row.response.workspaceSettings.timeOff.active === false;
        return off && /\/time-off\//.test(row.path);
    });
    assert.deepEqual([...new Set(recordedOff.map(row => [row.status, row.code].join()))], ["403,501"]);
    const forms = new Map(recordedOff.map(row => [row.operationId, row]));
    assert.equal(forms.size, 10);
    const local = open({}, { timeOff: { ...context.workspaceSettings.timeOff, active: false } });
    local.state.policies.splice(0, Infinity, { id: "policy", workspaceId: local.workspaceId, name: "Leave", allowNegativeBalance: false, allowHalfDay: false,
        archived: false, timeUnit: "DAYS", color: "#8BC34A", userIds: local.state.users.map(user => user.id), userGroupIds: [], everyoneIncludingNew: false,
        approve: { requiresApproval: true, teamManagers: true, specificMembers: false, userIds: [] } });
    const bodies = { createTimeOffPolicy: { name: "zz-new", timeUnit: "DAYS", approve: { requiresApproval: false }, users: { contains: "CONTAINS", ids: [local.userId], status: "ALL" } },
        updateTimeOffPolicy: { name: "zz-new", allowNegativeBalance: true, allowHalfDay: false, approve: { requiresApproval: false },
            users: { contains: "CONTAINS", ids: [local.userId], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } },
        changeTimeOffPolicyStatus: { status: "ARCHIVED" }, getAllTimeOffRequestsOnWorkspace: { page: 1, pageSize: 50 } };
    for (const role of ["owner", ...roles]) {
        const caller = role === "owner" ? local : local.asRole(role);
        for (const [operation, { method, path }] of forms) {
            const tail = path.replace("/workspaces/{workspaceId}", "").replace("{policyId}", "policy").replace("{userId}", caller.userId);
            const response = await caller.fetch("/workspaces/" + local.workspaceId + tail,
                { method, ...(bodies[operation] && { body: JSON.stringify(bodies[operation]) }) });
            const { code } = await response.json();
            assert.deepEqual([response.status, code], [403, 501], role + " " + operation);
        }
    }
});

test("a member lists the roster, but not with the Team page hidden", async () => {
    const elevation = "cassettes/elevation/capabilities-sweep-member-";
    for (const [page, file] of [["TEAM", "team-off-20261214042306841"], ["REPORTS", "reports-off-20261214034751591"], ["PROJECT", "project-info-off-20261214041339747"]]) {
        const row = read(elevation + file + ".json").rows.find(item => item.operationId === "findWorkspaceUsers" && item.role === "member");
        const local = open({}, { adminOnlyPages: [page] });
        const response = await get(local, local.asRole("member"), "/users"), body = await response.json();
        assert.deepEqual([response.status, body.code ?? null], [row.status, row.code ?? null], page);
        assert.equal(row.status, page === "TEAM" ? 403 : 200);
        for (const role of ["admin", "team_manager", "project_manager"]) assert.equal((await get(local, local.asRole(role), "/users")).status, 200, role);
    }
});

test("a member lists the roster under the settings of the recorded workspace", async () => {
    const local = open({});
    const response = await get(local, local.asRole("member"), "/users?status=ACTIVE");
    assert.equal(response.status, recorded("users-active-member").status);
});
