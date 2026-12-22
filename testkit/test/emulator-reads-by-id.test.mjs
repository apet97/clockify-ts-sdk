import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

const { context, rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/probe-reads-by-id.json", import.meta.url), "utf8"));
const recorded = name => rows.find(row => row.case === name);
const open = seed => createClockifyEmulator({ rateLimit: false, decisions: "model", plan: context.plan, settings: context.workspaceSettings, seed });
const get = (local, caller, tail) => caller.fetch("/workspaces/" + local.workspaceId + tail);
const roles = ["admin", "team_manager", "project_manager", "member"];

test("an owner and an admin read an invoice by its ID, and no other role does", async () => {
    const local = open({ clients: [{ id: "client", name: "Client", archived: false }],
        invoices: [{ id: "invoice", number: "INV-1", status: "UNSENT", clientId: "client" }] });
    assert.equal((await get(local, local, "/invoices/invoice")).status, recorded("invoice-get-owner").status);
    // The recording has no project manager: reads-worker-r1-project-manager.json refuses the same read.
    for (const role of roles) assert.equal((await get(local, local.asRole(role), "/invoices/invoice")).status, role === "admin" ? 200 : 403, role);
    assert.equal((await get(local, local, "/invoices/" + "f".repeat(24))).status, 400);
});

test("a policy read succeeds for whom the policy holds or who approves it, and is refused for the others", async () => {
    const approve = { requiresApproval: true, teamManagers: false, specificMembers: false, userIds: [] };
    const cases = { owner: {}, member: { userIds: ["CALLER"] }, approver: { approve: { ...approve, specificMembers: true, userIds: ["CALLER"] } },
        managers: { approve: { ...approve, teamManagers: true } }, group: { userIds: [], userGroupIds: ["group"] }, everyone: { everyoneIncludingNew: true } };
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

test("a member lists the roster under the settings of the recorded workspace", async () => {
    const local = open({});
    const response = await get(local, local.asRole("member"), "/users?status=ACTIVE");
    assert.equal(response.status, recorded("users-active-member").status);
});
