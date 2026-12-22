import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

const policies = "/time-off/policies";
const holidays = "/holidays";
const groups = "/user-groups";
const balance = "/time-off/balance";
const archive = { status: "ARCHIVED" };

async function setup() {
    const local = createClockifyEmulator({ rateLimit: false });
    const member = local.asUser(local.fixtures.otherUserId, { settings: local.settings });
    async function send(status, method, path, body, caller = local) {
        const res = await caller.fetch("/workspaces/" + local.workspaceId + path, { method,
            ...(body !== undefined && { body: JSON.stringify(body) }) });
        const text = await res.text();
        const value = text && JSON.parse(text);
        assert.equal(res.status, status, method + " " + path + " " + text);
        assert.equal(res.headers.get("X-Clockify-Emulator"), status === 501 ? "unknown" : "observed");
        return value;
    }
    const group = await send(201, "POST", groups, { name: "Unassigned" });
    const users = { contains: "CONTAINS", ids: [], status: "ACTIVE" };
    const audience = { everyoneIncludingNew: false, users, userGroups: { ...users, ids: [group.id] } };
    const policy = { ...audience, name: "Paid leave", timeUnit: "DAYS", color: "#8BC34A",
        allowHalfDay: false, hasExpiration: false, allowNegativeBalance: false, archived: false,
        approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] } };
    const holiday = { ...audience, name: "Local holiday", datePeriod: { startDate: "2099-06-01", endDate: "2099-06-01" },
        occursAnnually: false, automaticTimeEntryCreation: { enabled: false, defaultEntities: {} } };
    return { local, member, send, group, policy, holiday };
}

test("a scoped days policy can be read, renamed, archived and then removed", async () => {
    const { local, member, send, group, policy } = await setup();
    const before = structuredClone(local.state.policies);
    await send(403, "POST", policies, policy, member);
    assert.deepEqual(local.state.policies, before);
    const saved = await send(201, "POST", policies, policy);
    const path = policies + "/" + saved.id;
    assert.deepEqual(saved.userGroupIds, [group.id]);
    assert.equal(saved.automaticTimeEntryCreation, null);
    assert.deepEqual(await send(200, "GET", path), saved);
    assert.deepEqual(await send(200, "GET", balance + "/policy/" + saved.id + "?page-size=5"), { count: 0, balances: [] });
    const grants = user => balance + "/assignment/user/" + user + "/policy/" + saved.id;
    assert.deepEqual(await send(200, "GET", grants(local.userId)), []);
    await send(501, "GET", grants("unknown"));
    await send(403, "GET", path, undefined, member);
    await send(501, "DELETE", path);
    await send(501, "DELETE", groups + "/" + group.id);
    const update = { ...policy, name: "Annual leave", toilSyncMethod: "IGNORE_NEW_USERS" };
    delete update.timeUnit;
    const edited = await send(200, "PUT", path, update);
    assert.deepEqual(edited, { ...saved, name: update.name });
    await send(403, "PATCH", path, archive, member);
    assert.deepEqual(await send(200, "GET", path), edited);
    const archived = await send(200, "PATCH", path, archive);
    assert.deepEqual(archived, { ...edited, archived: true });
    await send(501, "GET", path);
    await send(403, "DELETE", path, undefined, member);
    assert.equal(await send(200, "DELETE", path), "");
    assert.deepEqual(local.state.policies, before);
    await send(200, "DELETE", groups + "/" + group.id);
});

test("a single holiday keeps its empty audience and never creates a time entry", async () => {
    const { local, member, send, group, holiday } = await setup();
    const before = structuredClone(local.state.entries);
    await send(403, "POST", holidays, holiday, member);
    const saved = await send(200, "POST", holidays, holiday);
    const path = holidays + "/" + saved.id;
    const changed = { ...holiday, name: "Office closed" };
    await send(403, "PUT", path, changed, member);
    assert.deepEqual(await send(200, "GET", holidays), [saved]);
    await send(501, "DELETE", groups + "/" + group.id);
    await send(501, "PUT", path, { ...changed, users: { ...holiday.users, ids: [local.userId] } });
    assert.deepEqual(await send(200, "PUT", path, changed), { ...saved, name: changed.name });
    await send(403, "DELETE", path, undefined, member);
    // A renamed holiday's delete reply carries only its ID and name, as recorded.
    assert.deepEqual(await send(200, "DELETE", path), { id: saved.id, name: changed.name });
    assert.deepEqual(await send(200, "GET", holidays), []);
    const kept = await send(200, "POST", holidays, { ...holiday, name: "Kept name" });
    const removed = await send(200, "DELETE", holidays + "/" + kept.id);
    assert.equal(removed.automaticTimeEntryCreation.enabled, false);
    assert.deepEqual(removed.userGroupIds, [group.id]);
    assert.deepEqual(local.state.entries, before);
    await send(200, "DELETE", groups + "/" + group.id);
});

test("a holiday rename longer than 50 characters is refused as measured and changes nothing", async () => {
    const { send, holiday } = await setup();
    const saved = await send(200, "POST", holidays, holiday);
    const path = holidays + "/" + saved.id;
    // spec/evidence/recordings/input-limits-more.json (owner) and input-limits-<role>.json: 400, code 501.
    assert.deepEqual(await send(400, "PUT", path, { ...holiday, name: "h".repeat(51) }),
        { code: 501, message: "length must be between 2 and 50" });
    const name = "h".repeat(50);
    assert.deepEqual(await send(200, "PUT", path, { ...holiday, name }), { ...saved, name });
});

test("missing, changed and populated audiences never become observed writes", async () => {
    const { local, group, send, policy, holiday } = await setup();
    const initial = structuredClone(local.state.policies);
    for (const [path, body] of [[policies, policy], [holidays, holiday]]) {
        for (const delta of [{ everyoneIncludingNew: true }, { users: { ...policy.users, ids: [local.userId] } },
            { userGroups: { ...policy.userGroups, ids: [local.state.groups[0].id] } },
            { userGroups: { ...policy.userGroups, ids: ["none"] } },
            { automaticTimeEntryCreation: { enabled: true } }]) {
            await send(501, "POST", path, { ...body, ...delta });
        }
    }
    await send(501, "POST", policies, { ...policy, color: undefined });
    await send(501, "POST", holidays, { ...holiday, occursAnnually: true });
    local.state.groups.find(row => row.id === group.id).teamManagers = [{ id: local.userId }];
    await send(501, "POST", holidays, holiday);
    assert.deepEqual(local.state.holidays, []);
    assert.deepEqual(local.state.policies, initial);
});

test("a seeded time-off request is known to the behaviour model, which can withdraw it once", async () => {
    const { workspaceId, userId } = createClockifyEmulator();
    const policy = "a".repeat(24), request = "b".repeat(24);
    const local = createClockifyEmulator({ decisions: "model", workspaceId, userId, seed: {
        policies: [{ id: policy, name: "Paid leave", archived: false, timeUnit: "DAYS" }],
        timeOffRequests: [{ id: request, workspaceId, policyId: policy, userId, status: { statusType: "PENDING" } }],
    } });
    const withdraw = () => local.fetch("/workspaces/" + workspaceId + policies + "/" + policy + "/requests/" + request, { method: "DELETE" });
    const first = await withdraw();
    assert.equal(first.status, 200, await first.clone().text());
    assert.equal((await first.json()).status.statusType, "WITHDRAWN");
    assert.equal((await withdraw()).ok, false);
    assert.throws(() => createClockifyEmulator({ seed: { timeOff: [] } }), /Unknown or invalid emulator seed timeOff/);
});
