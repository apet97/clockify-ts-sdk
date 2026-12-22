import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { matchRoute } from "../emulator-admission.mjs";

// Time off, holidays and approval requests: every expected answer comes from a row of a committed recording.
const files = new Map();
function recorded(source) {
    const [file, index] = source.split("#");
    const path = file.startsWith("spec/") ? file : "spec/evidence/recordings/" + file + ".json";
    if (!files.has(path)) files.set(path, JSON.parse(readFileSync(new URL("../../" + path, import.meta.url), "utf8")));
    return files.get(path).rows[Number(index)];
}

const id = /^[0-9a-f]{24}(?:[0-9a-f]{24})?$/, moment = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;
const changing = new Set(["updatedAt", "createdAt", "changedAt"]);
/** The recorded reply, with the actual value wherever the recording holds a pseudonym: an ID, a clock time or a redacted text. */
function expected(row, actual, key) {
    if (row === "redacted") return typeof actual === "string" ? actual : row;
    if (typeof row === "string" && id.test(row)) return id.test(actual) ? actual : row;
    if (key === "message") return row.replace(/\b[0-9a-f]{24}\b/, /\b[0-9a-f]{24}\b/.exec(actual)?.[0]);
    if (changing.has(key) && moment.test(row)) return moment.test(actual) ? actual : row;
    if (Array.isArray(row)) return row.map((item, i) => expected(item, actual?.[i], key));
    if (row && typeof row === "object") return Object.fromEntries(Object.entries(row).map(([name, item]) => [name, expected(item, actual?.[name], name)]));
    return row;
}

const now = "2026-12-21T12:00:00Z", utc = { timeZone: "UTC", weekStart: "MONDAY" };
function workspace(managed = () => []) {
    const local = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false, now });
    const callers = { owner: local, ...Object.fromEntries(["admin", "team_manager", "project_manager", "member"].map(role => [role, local.asRole(role)])) };
    for (const user of local.state.users) user.settings = { ...user.settings, ...utc };
    const users = Object.fromEntries(Object.entries(callers).map(([role, { userId }]) => [role, userId]));
    const lead = local.state.users.find(user => user.id === users.team_manager);
    lead.roles = [{ role: "TEAM_MANAGER", entities: managed(users).map(user => ({ id: user })) }];
    callers.team_manager = local.asUser(lead.id, { settings: local.settings });
    /** Sends a request and checks the answer against the recorded row: status and body, and the row that the twin cites. */
    async function check(source, role, method, path, body, compare) {
        const row = recorded(source), what = source + " " + role;
        const response = await callers[role].fetch("/workspaces/" + local.workspaceId + path,
            { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
        const text = await response.text(), reply = text ? JSON.parse(text) : null;
        assert.equal(response.status, row.status, what + " " + text);
        assert.equal(response.headers.get("X-Clockify-Emulator"), "observed", what);
        // Only a reply that the recording keeps whole is compared. `null` compares the status alone.
        if (compare !== null && (row.response?.message || row.response?.workspaceId || row.response?.count !== undefined)) {
            const { absent, ...want } = expected(row.response, reply);
            // Clockify gives the users of a policy in an order of its own.
            if (want.userIds) want.userIds = reply.userIds.toSorted();
            assert.deepEqual(reply.userIds ? { ...reply, userIds: reply.userIds.toSorted() } : reply, want, what);
            if (want.userIds) assert.equal(reply.userIds.length, row.response.userIds.length, what);
        }
        const { source: cited, action } = local.requests.at(-1), at = /^(.*)#\/?rows\/(\d+)$/.exec(cited);
        if (at) {
            const shown = recorded(at[1] + "#" + at[2]), route = (shown.request.path ?? shown.path).replace(/\{\w+\}/g, "0".repeat(24));
            assert.deepEqual([shown.status, matchRoute({ method: shown.method, path: route })?.action], [row.status, action], what + " cites " + cited);
        }
        return reply;
    }
    return { local, users, callers, check };
}
const ids = (...list) => ({ contains: "CONTAINS", ids: list, status: "ACTIVE" });
const approve = { requiresApproval: true, teamManagers: false, specificMembers: false };
const entry = (local, userId, start) => local.state.entries.push({ id: String(local.state.entries.length + 7000).padStart(24, "0"),
    workspaceId: local.workspaceId, userId, description: "Work", type: "REGULAR", billable: false, projectId: null, taskId: null, tagIds: [],
    isLocked: false, timeInterval: { start, end: start.replace("T09", "T10"), duration: "PT1H" } });

/** The owner makes a policy for the users, in hours or days, that needs approval unless told otherwise. */
const policyFor = async (check, list, more = {}) => (await check("reads-effect-e3-admin#0", "admin", "POST", "/time-off/policies",
    { name: "Leave", timeUnit: "DAYS", approve, users: ids(...list), ...more }, null)).id;

test("a policy goes from its creation to its deletion with Clockify's replies", async () => {
    const { local, users, check } = workspace();
    const four = [users.member, users.admin, users.project_manager, users.team_manager];
    const policy = await policyFor(check, four), path = "/time-off/policies/" + policy;
    const { request: { body } } = recorded("reads-effect-e2-admin#69");
    await check("reads-effect-e2-admin#69", "admin", "PUT", path, { ...body, users: ids(users.member, users.admin) });
    await check("effects-w-e2#592", "admin", "DELETE", path);
    assert.equal((await check("repeats-timeoff#35", "admin", "PATCH", path, { status: "ARCHIVED" })).archived, true);
    await check("effects-m-gap2#131", "admin", "DELETE", path);
    await check("repeats-timeoff#40", "owner", "GET", path);
    assert.equal(local.state.policies.some(row => row.id === policy), false);
});

test("a time-off request is submitted, listed, counted, approved and withdrawn with Clockify's replies", async () => {
    const { users, check } = workspace();
    const negative = { amount: 10, period: "MONTH", shouldReset: false };
    const hours = await policyFor(check, [users.admin, users.member], { name: "Hours", timeUnit: "HOURS", allowNegativeBalance: true, negativeBalance: negative });
    const at = (row, policy, user) => recorded(row).request.body.timeOffPeriod && ["/time-off/policies/" + policy + (user ? "/users/" + user : "") + "/requests", { ...recorded(row).request.body, note: "Trip" }];
    const own = await check("reads-r13-admin#27", "admin", "POST", ...at("reads-r13-admin#27", hours));
    await check("reads-r13-member#2", "member", "POST", ...at("reads-r13-member#2", hours));
    const list = recorded("reads-r13-admin#28").request.body;
    await check("reads-r13-admin#28", "admin", "POST", "/time-off/requests", list);
    await check("reads-r13-member#3", "member", "POST", "/time-off/requests", list);
    await check("reads-r13-project-manager#2", "project_manager", "POST", "/time-off/requests", list);
    const balances = await check("reads-r13-admin#30", "admin", "GET", "/time-off/balance/policy/" + hours + "?page-size=50");
    assert.equal(balances.count, 2);
    await check("reads-r13-admin#31", "admin", "DELETE", "/time-off/policies/" + hours + "/requests/" + own.id);
    await check("repeats-member-r13#38", "admin", "DELETE", "/time-off/policies/" + hours + "/requests/" + own.id);

    const days = await policyFor(check, [users.member], { name: "Days", allowNegativeBalance: true });
    const asked = await check("reads-effect-e2-admin#129", "admin", "POST", ...at("reads-effect-e2-admin#129", days, users.member));
    await check("reads-effect-e2-admin#130", "admin", "PATCH", "/time-off/policies/" + days + "/requests/" + asked.id, { status: "APPROVED", note: "Yes" });
    // An approved request is not in a list that names no status. The recorder left the request of row 10 out of the reply and kept its count.
    const { start, end } = asked.timeOffPeriod.period, within = row => ({ ...recorded("live-time-off-days-with-time#" + row).request.body, start, end });
    const approved = await check("live-time-off-days-with-time#10", "owner", "POST", "/time-off/requests", within(10), null);
    assert.deepEqual([approved.count, approved.requests.map(row => row.id)], [recorded("live-time-off-days-with-time#10").response.count, [asked.id]]);
    await check("live-time-off-days-with-time#11", "owner", "POST", "/time-off/requests", within(11));
    // In a policy that counts days, a start with a time is no date.
    await check("live-time-off-days-with-time#13", "member", "POST", "/time-off/policies/" + days + "/requests", recorded("live-time-off-days-with-time#13").request.body);
    await check("spec/evidence/cassettes/elevation/capabilities-sweep-time-off-20261215205531714.json#39", "owner", "DELETE",
        "/time-off/policies/" + days + "/requests/" + asked.id);
});

test("a time-off request for a person who left is refused, and no recording shows what comes first when the days or the date are wrong too", async () => {
    const { local, users, callers, check } = workspace(), policy = await policyFor(check, [users.member], { allowNegativeBalance: true });
    local.state.users.find(user => user.id === users.member).memberships[0].membershipStatus = "INACTIVE";
    const path = "/time-off/policies/" + policy + "/users/" + users.member + "/requests", body = { note: "Trip", timeOffPeriod: { period: { start: "2026-12-22", days: 1 } } };
    await check("effects-w-e2#682", "admin", "POST", path, body);
    // Rows 683 and 684 refuse the days and the date, and do not say for whom.
    for (const period of [{ start: "2026-12-22", days: 0 }, { start: "22.12.2026", days: 1 }]) {
        const reply = await callers.admin.fetch("/workspaces/" + local.workspaceId + path, { method: "POST", body: JSON.stringify({ ...body, timeOffPeriod: { period } }) });
        assert.deepEqual([reply.status, (await reply.json()).parameter], [501, "body"]);
    }
});

test("a team manager withdraws the request of a managed user, and an answer needs the roster to name the managed users", async () => {
    const days = recorded("reads-effect-e2-admin#129").request.body;
    const asked = async (check, users) => {
        const policy = await policyFor(check, [users.member], { allowNegativeBalance: true }), path = "/time-off/policies/" + policy;
        const { id } = await check("reads-effect-e2-admin#129", "admin", "POST", path + "/users/" + users.member + "/requests", days, null);
        return path + "/requests/" + id;
    };
    const { users, check, local } = workspace(users => [users.member]), request = await asked(check, users);
    await check("spec/evidence/cassettes/elevation/capabilities-sweep-targeted-task-billable-core8-hooks-20261216055344706.json#182", "project_manager", "DELETE", request);
    const reply = await check("spec/evidence/cassettes/elevation/capabilities-sweep-targeted-task-billable-core8-hooks-20261216055344706.json#168", "team_manager", "DELETE", request, undefined, null);
    assert.equal(reply.userId, users.member);
    assert.equal(local.state.timeOffRequests.some(row => request.endsWith(row.id)), false);
    for (const [change, status, reason] of [[lead => { lead.roles[0].entities = []; }, 403, /^Access Denied$/],
        [lead => { delete lead.roles[0].entities; }, 501, /does not list the users/]]) {
        const other = workspace(), path = await asked(other.check, other.users), lead = other.local.state.users.find(user => user.id === other.users.team_manager);
        change(lead);
        const manager = other.local.asUser(lead.id, { settings: other.local.settings });
        const response = await manager.fetch("/workspaces/" + other.local.workspaceId + path, { method: "DELETE" });
        assert.equal(response.status, status);
        assert.match((await response.json()).message, reason);
    }
});

test("a request for another user is refused as Clockify refuses it", async () => {
    const { users, check } = workspace();
    const policy = await policyFor(check, [users.member, users.admin]), path = "/time-off/policies/" + policy + "/users/" + users.member + "/requests";
    const inDays = recorded("reads-effect-e2-admin#129").request.body, noDays = recorded("omissions-balances-admin#6").request.body;
    await check("omissions-balances-admin#6", "admin", "POST", path, noDays);
    // plan unit 1.11: Clockify checks the role of a team manager and a project manager before the period.
    for (const role of ["team_manager", "project_manager"]) {
        await check("effects-w-e2#563", role, "POST", path, noDays);
        await check("effects-w-e2#563", role, "POST", path, inDays);
    }
    await check("effects-w-e2#747", "admin", "POST", path, { ...inDays, timeOffPeriod: { period: { start: "2027-06-12", end: "2027-06-12", days: 1 } } });
});

test("the team managers of a person and the change of a profile have no answer when that manager or person is deactivated", async () => {
    const { local, users: { member, team_manager: manager } } = workspace(users => [users.member]);
    const send = async (method, path, body) => {
        const response = await local.fetch("/workspaces/" + local.workspaceId + path, { method, ...(body && { body: JSON.stringify(body) }) }), data = await response.json();
        return [response.status, response.status === 501 ? data.parameter : data];
    };
    const managers = "/users/" + member + "/managers", profile = "/member-profile/" + manager;
    assert.deepEqual((await send("GET", managers))[1].map(({ id }) => id), [manager]);
    assert.equal((await send("PATCH", profile, { weekStart: "MONDAY" }))[0], 200);
    assert.equal((await send("PUT", "/users/" + manager, { status: "INACTIVE" }))[0], 200);
    assert.deepEqual(await send("GET", managers), [501, "seed.users"]);
    assert.deepEqual(await send("PATCH", profile, { weekStart: "TUESDAY" }), [501, "path.userId"]);
    // The read is recorded: report-surface-people.json rows 2 and 5 are the profiles of two people whom row 1 shows as INACTIVE.
    const [status, { weekStart }] = await send("GET", profile);
    assert.deepEqual([status, weekStart], [200, "MONDAY"]);
});

test("a member whom the workspace deactivates keeps the account, and takes no more time off", async () => {
    const { local, users, callers, check } = workspace(), policy = await policyFor(check, [users.member, users.admin], { allowNegativeBalance: true });
    const send = async (method, path, body) => {
        const response = await callers.owner.fetch("/workspaces/" + local.workspaceId + path, { method, ...(body && { body: JSON.stringify(body) }) });
        return { status: response.status, data: await response.json() };
    };
    const balances = async () => (await send("GET", "/time-off/balance/policy/" + policy)).data.balances.map(row => row.userId).toSorted();
    assert.deepEqual(await balances(), [users.member, users.admin].toSorted());
    assert.equal((await send("PUT", "/users/" + users.member, { status: "INACTIVE" })).status, 200);
    // live-inactive-members.json row 0.
    const { data: [person, ...others] } = await send("GET", "/users?status=INACTIVE&memberships=WORKSPACE");
    assert.deepEqual([person.id, person.status, person.memberships[0].membershipStatus, others], [users.member, "ACTIVE", "INACTIVE", []]);
    // effects-w-e2.json row 682.
    const { status, data } = await send("POST", `/time-off/policies/${policy}/users/${users.member}/requests`, inDays("2027-06-16"));
    assert.deepEqual([status, data.message], [400, recorded("effects-w-e2#682").response.message]);
    assert.deepEqual(await balances(), [users.admin]);
});

test("a person who was invited or who declined is neither active nor deactivated, and a rule that asks for it has no answer", async () => {
    for (const status of ["PENDING", "DECLINED"]) {
        const { local, users: { member, project_manager: manager }, callers, check } = workspace(), policy = await policyFor(check, [member, manager], { allowNegativeBalance: true });
        const send = async (role, method, path, body) => {
            const response = await callers[role].fetch("/workspaces/" + local.workspaceId + path, { method, ...(body && { body: JSON.stringify(body) }) });
            const text = await response.text(), reply = text ? JSON.parse(text) : {};
            return [response.status, ...(response.status === 501 ? [reply.parameter] : [])];
        };
        const balances = "/time-off/balance/policy/" + policy, closed = { name: "Closed", datePeriod: { startDate: "2027-03-11", endDate: "2027-03-11" }, users: ids(member) };
        const cases = [
            [["owner", "POST", `/time-off/policies/${policy}/users/${member}/requests`, inDays("2027-06-16")], "path.userId"],
            [["owner", "PATCH", balances, { userIds: [member], value: 5 }], "body.userIds"],
            [["owner", "GET", balances], "seed.users"],
            [["owner", "POST", "/holidays", closed], "body.users.ids"],
            [["owner", "PUT", "/users/" + member + "/hourly-rate", { amount: 100 }], "path.userId"],
        ];
        const person = local.state.users.find(user => user.id === member), [own] = person.memberships;
        own.membershipStatus = status;
        for (const [request, parameter] of cases) assert.deepEqual(await send(...request), [501, parameter], status + " " + request.slice(1, 3).join(" "));
        // The own balance of somebody else in the policy does not depend on that person.
        assert.deepEqual(await send("project_manager", "GET", balances), [200], status);
        own.membershipStatus = "ACTIVE";
        for (const [request] of cases) assert.ok((await send(...request))[0] < 300, "ACTIVE " + request.slice(1, 3).join(" "));
    }
});

test("a balance and its assignment change with Clockify's replies", async () => {
    const { local, users, check } = workspace();
    const policy = await policyFor(check, [users.member]), user = users.member;
    const read = "/time-off/balance/assignment/user/" + user + "/policy/" + policy;
    await check("omissions-balances-admin#4", "admin", "POST", "/time-off/balance/assignment", { policyId: policy, userIds: [user], balance: 4 });
    const [assignment] = await check("omissions-balances-admin#5", "admin", "GET", read);
    assert.equal(assignment.balance, 4);
    const path = "/time-off/balance/assignment/" + assignment.id + "/user/" + user + "/policy/" + policy;
    await check("omissions-balances-admin#16", "admin", "PUT", path, { balanceChange: 6 });
    await check("omissions-balances-admin#7", "admin", "PATCH", "/time-off/balance/policy/" + policy, { userIds: [user], value: 5 });
    await check("omissions-balances-admin#8", "admin", "PATCH", "/time-off/balance/policy/" + policy, { value: 5 });
    const { balances: [row] } = await check("reads-r13-admin#30", "admin", "GET", "/time-off/balance/policy/" + policy, undefined, null);
    assert.deepEqual([row.total, row.used, row.balance], [15, 0, 15]);
    await check("effects-w-e2#424", "member", "PATCH", "/time-off/balance/policy/" + policy, { userIds: [user], value: 5 });
    // A second deletion gets the answer of the first (repeats-timeoff.json rows 21 and 23).
    await check("repeats-timeoff#21", "owner", "DELETE", path, { note: "Undo" });
    await check("repeats-timeoff#23", "owner", "DELETE", path, { note: "Undo" });
    assert.equal(local.state.balanceAssignments.length, 0);
});

test("a holiday is created, changed and deleted with Clockify's replies", async () => {
    const { users, check } = workspace();
    const body = (row, ...list) => ({ ...recorded(row).request.body, name: "Closed", ...(list.length && { users: ids(...list) }) });
    const { id: holiday } = await check("reads-effect-e2-admin#66", "admin", "POST", "/holidays", body("reads-effect-e2-admin#66", users.member));
    await check("reads-effect-e1-admin#139", "admin", "PUT", "/holidays/" + holiday, body("reads-effect-e1-admin#139", users.member));
    await check("effects-m-gap2#131", "admin", "DELETE", "/holidays/" + holiday, undefined, null);
    const everyone = { name: "Closed", datePeriod: { startDate: "2027-03-11", endDate: "2027-03-11" }, everyoneIncludingNew: true };
    const { id: second } = await check("reads-effect-e2-admin#66", "admin", "POST", "/holidays", everyone, null);
    await check("reads-effect-e3-admin#133", "admin", "DELETE", "/holidays/" + second);
});

test("an approval request is submitted, approved, withdrawn and resubmitted with Clockify's replies", async () => {
    const { local, users, check } = workspace();
    const requests = "/approval-requests", week = row => recorded(row).request.body;
    entry(local, users.admin, "2021-01-12T09:00:00Z");
    const own = await check("reads-effect-e1-admin#76", "admin", "POST", requests, week("reads-effect-e1-admin#76"));
    await check("reads-effect-e1-admin#104", "admin", "PATCH", requests + "/" + own.id, { state: "WITHDRAWN_SUBMISSION", note: "Later" });
    entry(local, users.member, "2021-04-06T09:00:00Z");
    const typed = await check("reads-effect-e1-admin#120", "admin", "POST", requests + "/users/" + users.member + "/TIMESHEET", week("reads-effect-e1-admin#120"));
    assert.equal((await check("reads-effect-e2-admin#77", "admin", "POST", requests + "/users/" + users.member + "/resubmit-entries-for-approval",
        { ...week("reads-effect-e1-admin#120"), type: "TIMESHEET" }, null)).id, typed.id);
    await check("reads-effect-e1-admin#109", "admin", "PATCH", requests + "/" + typed.id, { state: "APPROVED", note: "Yes" }, null);
    await check("reads-effect-e1-admin#119", "admin", "PATCH", requests + "/" + typed.id, { state: "WITHDRAWN_APPROVAL" }, null);
    entry(local, users.member, "2019-01-15T09:00:00Z");
    await check("reads-effect-e2-admin#76", "admin", "POST", requests + "/users/" + users.member, week("reads-effect-e2-admin#76"));
});

test("with the time-off module off, Clockify refuses the owner too", async () => {
    const source = "spec/evidence/cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json#";
    const { local, users, check } = workspace();
    recorded(source + 0);
    const { rows } = files.get(source.slice(0, -1)), policy = await policyFor(check, [users.member]);
    local.workspace.workspaceSettings.timeOff = { ...local.workspace.workspaceSettings.timeOff, active: false };
    const refused = action => {
        const row = rows.find(item => item.role === "owner" && item.status === 403 && matchRoute({ method: item.method, path: item.request.path })?.action === action);
        assert.ok(row, action);
        return row.status;
    };
    for (const [action, method, path, body] of [
        ["balances.getForUser", "GET", "/time-off/balance/user/" + users.member],
        ["balances.listForPolicy", "GET", "/time-off/balance/policy/" + policy],
        ["timeOffPolicies.get", "GET", "/time-off/policies/" + policy],
        ["timeOffPolicies.updateStatus", "PATCH", "/time-off/policies/" + policy, { status: "ARCHIVED" }],
    ]) {
        const response = await local.fetch("/workspaces/" + local.workspaceId + path, { method, ...(body && { body: JSON.stringify(body) }) });
        assert.equal(response.status, refused(action), action);
        assert.deepEqual(await response.json(), { code: 501, message: "Access Denied" }, action);
    }
});

test("a member profile is seeded, read and changed field by field, and only by an administrator", async () => {
    const read = recorded("reads-role-owner-nulls#17").response, sent = recorded("clears-admin#41").request.body;
    const { local, users, callers } = workspace();
    local.state.memberProfiles.push({ id: users.member, weekStart: read.weekStart, workCapacity: read.workCapacity, workingDays: read.workingDays });
    const call = async (role, method, user, body) => {
        const response = await callers[role].fetch("/workspaces/" + local.workspaceId + "/member-profile/" + user, { method, ...(body && { body: JSON.stringify(body) }) });
        return [response.status, await response.json()];
    };
    const { userCustomFieldValues, hasPendingApprovalRequest, ...fields } = read;
    for (const role of ["owner", "admin"]) {
        const [status, profile] = await call(role, "GET", users.member);
        assert.equal(status, 200);
        assert.deepEqual(Object.keys(profile).sort(), Object.keys(read).sort());
        assert.deepEqual({ ...profile, ...expected(fields, profile) }, profile, role);
    }
    // clears-admin.json rows 41 to 48: the profile is set, then each change leaves out one field, and the next read has the old value.
    for (const key of ["weekStart", "workCapacity", "workingDays"]) {
        const { [key]: kept, ...rest } = sent;
        await call("admin", "PATCH", users.member, sent);
        assert.deepEqual((await call("admin", "PATCH", users.member, rest))[1][key], kept);
    }
    // reads-r13-admin.json row 1: a change without a field answers the profile as it is.
    assert.deepEqual(await call("admin", "PATCH", users.member, {}), await call("admin", "GET", users.member));
    for (const [role, row] of [["project_manager", 57], ["team_manager", 58], ["member", 59]]) {
        const { status, response } = recorded("write-errors-people#" + row);
        assert.deepEqual(await call(role, "PATCH", users.member, {}), [status, response], role);
    }
    const unknown = recorded("write-errors-people#56");
    assert.deepEqual(await call("admin", "PATCH", "f".repeat(24), {}), [unknown.status, unknown.response]);
});

test("the working week of a changed profile counts in the next attendance report", async () => {
    const { local, users } = workspace(), { request: { path, body } } = recorded("report-surface-people#12");
    const call = async (method, path, body) => {
        const response = await local.fetch(path.replace(/^\/workspaces\/\w+/, "/workspaces/" + local.workspaceId), { method, body: JSON.stringify(body) });
        assert.equal(response.status, 200);
        return response.json();
    };
    // The recorded range is a Monday and a Tuesday; the report lists the last day first.
    const capacity = async () => (await call("POST", path, body)).entities.filter(row => row.userId === users.member).map(row => row.capacity);
    assert.deepEqual(await capacity(), [28_800, 28_800]);
    await call("PATCH", "/workspaces/0/member-profile/" + users.member, { workCapacity: "PT6H", workingDays: ["MONDAY"] });
    assert.deepEqual(await capacity(), [0, 21_600]);
});

test("the scheduling totals have the working time of the profile, and 7 hours a day where the profile has none", async () => {
    const { local, users } = workspace(), base = "/workspaces/" + local.workspaceId, period = { start: "2026-11-23T00:00:00Z", end: "2026-11-27T23:59:59Z" };
    local.state.assignments.push({ id: "7".repeat(24), workspaceId: local.workspaceId, userId: users.member, projectId: local.state.projects[0].id, period, hoursPerDay: 2, published: true });
    const send = (method, path, body) => local.fetch(base + path, { method, ...(body && { body: JSON.stringify(body) }) });
    const both = async () => {
        const one = await send("GET", "/scheduling/assignments/users/" + users.member + "/totals?" + new URLSearchParams(period));
        const all = await send("POST", "/scheduling/assignments/user-filter/totals", period);
        if (one.status !== 200) return [one.status, all.status, (await one.json()).parameter];
        const row = await one.json();
        assert.deepEqual(await all.json(), [row]);
        return [row.capacityPerDay, row.workingDays];
    };
    // The workspace of the first two pairs has 8 hours a day (rows 0 and 35), and the profiles have no capacity.
    for (const [read, totals] of [["reads-role-admin-nulls#17", "reads-role-admin-nulls#38"], ["reads-r13-admin#0", "reads-r13-admin#26"], ["reads-role-owner-nulls#17", "reads-role-owner-nulls#39"]]) {
        const { workCapacity, workingDays } = recorded(read).response, { response } = recorded(totals);
        local.state.memberProfiles = [{ id: users.member, workCapacity, workingDays }];
        assert.deepEqual(await both(), [response.capacityPerDay, response.workingDays], totals);
    }
    // Page 0 is the first page of the days (reads-worker-r1-admin.json row 386).
    const days = page => send("GET", "/scheduling/assignments/users/" + users.member + "/totals?" + new URLSearchParams({ ...period, page })).then(response => response.json());
    assert.deepEqual(await days(0), await days(1));
    const changed = { workCapacity: "PT6H", workingDays: ["MONDAY", "TUESDAY"] };
    assert.equal((await send("PATCH", "/member-profile/" + users.member, changed)).status, 200);
    assert.deepEqual(await both(), [21_600, changed.workingDays]);
    // Every recorded workspace works 8 hours from Monday to Friday. An own working time does not need it.
    local.configure({ settings: { workCapacity: "PT6H" } });
    assert.deepEqual(await both(), [21_600, changed.workingDays]);
    local.state.memberProfiles = [];
    assert.deepEqual(await both(), [501, 501, "settings.workCapacity"]);
    local.configure({ settings: { workCapacity: "PT8H" } });
    assert.deepEqual(await both(), [25_200, ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"]]);
    // reads-effect-e2-admin.json row 31: a person who left keeps the hours a day, and has no working days.
    local.state.users.find(user => user.id === users.member).memberships[0].membershipStatus = "INACTIVE";
    const { capacityPerDay, workingDays } = recorded("reads-effect-e2-admin#31").response[0];
    assert.deepEqual(await both(), [capacityPerDay, workingDays]);
});

test("the list of approval requests has the entries and the sums of each request, the latest week first", async () => {
    const zone = "Europe/Berlin", list = recorded("reads-role-admin-nulls#7").response;
    const { local, users, callers } = workspace(all => [all.member]);
    const other = structuredClone(list[0].approvalRequest);
    local.state.approvals.splice(0, Infinity, { ...other, id: "a".repeat(24), status: { ...other.status, state: "APPROVED" } },
        ...list.map(({ approvalRequest: row }, i) => ({ ...structuredClone(row),
            owner: { ...row.owner, timeZone: zone, userId: i % 2 ? users.member : users.admin } })).reverse());
    const worked = list.at(-1);
    local.state.entries.splice(0, Infinity, ...worked.entries.map(({ id, description, billable, project, timeInterval: { start, end } }) => {
        local.state.projects.push({ ...local.state.projects[0], ...project });
        return { id, description, billable, projectId: project.id, taskId: null, tagIds: [], userId: users.member, timeInterval: { start, end }, isLocked: false };
    }));
    const get = async (role, query = "") => {
        const response = await callers[role].fetch("/workspaces/" + local.workspaceId + "/approval-requests" + query), reply = await response.json();
        assert.equal(response.status, 200, JSON.stringify(reply));
        return reply;
    };
    const want = structuredClone(list);
    for (const [i, item] of want.entries()) {
        Object.assign(item.approvalRequest.owner, { timeZone: zone, userId: i % 2 ? users.member : users.admin });
        // The recorded workspace has custom fields, this one has none.
        for (const entry of item.entries) Object.assign(entry, { customFieldValues: [] }).timeInterval.timeZone = zone;
    }
    assert.deepEqual(await get("admin"), want);
    assert.deepEqual(await get("owner"), want);
    assert.deepEqual((await get("admin", "?status=APPROVED")).map(item => item.approvalRequest.id), ["a".repeat(24)]);
    // reads-role-team-manager-nulls.json row 7: two of the four requests. It shows no entry, and in its workspace only administrators see rates.
    const refused = await callers.team_manager.fetch("/workspaces/" + local.workspaceId + "/approval-requests");
    assert.deepEqual([refused.status, (await refused.json()).parameter], [501, "settings.onlyAdminsSeeBillableRates"]);
    callers.team_manager = local.asUser(users.team_manager, { settings: { ...local.settings, onlyAdminsSeeBillableRates: false } });
    assert.deepEqual(await get("team_manager"), want.filter((_, i) => i % 2));
});

test("the list of holidays has no pages, and an approved request is not withdrawn", async () => {
    const { local, users } = workspace();
    const pages = [0, 1, 2].map(row => recorded("reads-holidays-paging#" + row));
    // The recorder left the dates out.
    const datePeriod = { startDate: "2027-05-01", endDate: "2027-05-01" };
    local.state.holidays.splice(0, Infinity, ...pages[0].response.map(row => ({ ...row, workspaceId: local.workspaceId, datePeriod })));
    for (const { request, response } of pages) {
        const reply = await local.fetch("/workspaces/" + local.workspaceId + "/holidays?" + new URLSearchParams(request.query));
        assert.equal((await reply.json()).length, response.length);
        assert.equal(reply.headers.get("Last-Page"), null);
    }
    const policyId = "b".repeat(24), requestId = "c".repeat(24), seeded = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false, now, seed: {
        policies: [{ ...local.state.policies[0], id: policyId, name: "Leave", archived: false }],
        timeOffRequests: [{ id: requestId, policyId, userId: users.owner, status: { statusType: "APPROVED" } }],
    } });
    const refused = recorded("spec/evidence/cassettes/elevation/capabilities-sweep-time-off-20261215205531714.json#39");
    const reply = await seeded.fetch("/workspaces/" + seeded.workspaceId + "/time-off/policies/" + policyId + "/requests/" + requestId, { method: "DELETE" });
    assert.deepEqual([reply.status, (await reply.json()).code], [refused.status, refused.code]);
});

test("a member reads a policy that names the member, without the fields for administrators, and no other policy", async () => {
    const { users, check } = workspace(), path = "/time-off/policies";
    const own = await check("probe-reads-by-id#17", "owner", "POST", path, { ...recorded("probe-reads-by-id#17").request.body, users: ids(users.member) });
    await check("probe-reads-by-id#18", "member", "GET", path + "/" + own.id);
    await check("probe-reads-by-id#16", "member", "GET", path + "/" + await policyFor(check, [users.admin]));
});

/** A twin with a policy for the member, and requests that check the status and the parameter of a 501. */
async function people(more = {}) {
    const space = workspace(), { local, users, callers, check } = space;
    const send = async (role, method, path, body) => {
        const response = await callers[role].fetch("/workspaces/" + local.workspaceId + path, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
        const text = await response.text(), reply = text ? JSON.parse(text) : null;
        return { status: response.status, reply };
    };
    const unrecorded = async (parameter, ...request) => {
        const { status, reply } = await send(...request);
        assert.deepEqual([status, reply.parameter], [501, parameter], JSON.stringify([request, reply]));
    };
    const policy = await policyFor(check, [users.member], more);
    return { ...space, send, unrecorded, policy, requests: "/time-off/policies/" + policy + "/requests" };
}
const inDays = (start, end = start) => ({ timeOffPeriod: { period: { start, end, days: 1 } }, note: "Trip" });

test("a week that is submitted with its type is accepted once", async () => {
    const { local, users, check } = workspace(), [first, second] = [14, 16].map(row => "repeats-approvals#" + row);
    const { path, body } = recorded(first).request;
    entry(local, users.owner, "2017-06-20T09:00:00Z");
    const submit = source => check(source, "owner", "POST", path.slice(path.indexOf("/approval-requests")), body);
    assert.equal((await submit(first)).type, "TIMESHEET");
    await submit(second);
});

test("a second submission is answered only as a repeat of the first one", async () => {
    const { local, users, send, check, unrecorded } = await people(), path = "/approval-requests/users/" + users.owner;
    entry(local, users.owner, "2017-06-13T09:00:00Z");
    const { body } = recorded("repeats-approvals#10").request;
    const first = await check("repeats-approvals#10", "owner", "POST", path, body);
    assert.equal((await check("repeats-approvals#12", "owner", "POST", path, body)).id, first.id);
    // With the own ID in the path only this call is recorded twice. The own submission without the ID finds the same request.
    await unrecorded("seed.approvals", "owner", "POST", path, { ...body, type: "TIMESHEET" });
    await unrecorded("seed.approvals", "owner", "POST", path + "/TIMESHEET_AND_EXPENSE", body);
    const { status, reply } = await send("owner", "POST", "/approval-requests", body);
    assert.deepEqual([status, reply.id], [201, first.id]);
});

test("a resubmission of a decided week is refused, and has no recording after an approval", async () => {
    const { local, users, send, unrecorded } = await people(), path = "/approval-requests/resubmit-entries-for-approval";
    const { body } = recorded("effects-r13-effect#19").request;
    entry(local, users.admin, body.periodStart.replace("T00", "T09"));
    const { reply } = await send("admin", "POST", "/approval-requests", body), row = local.state.approvals.find(({ id }) => id === reply.id);
    for (const state of ["REJECTED", "WITHDRAWN_APPROVAL"]) {
        row.status = { ...row.status, state };
        assert.match((await send("admin", "POST", path, body)).reply.message, /^Cannot resubmit entries for user /);
    }
    row.status = { ...row.status, state: "APPROVED" };
    await unrecorded("seed.approvals", "admin", "POST", path, body);
});

test("a request past the balance is accepted only from a policy that allows a negative balance", async () => {
    for (const timeUnit of ["DAYS", "HOURS"]) {
        const { users, check, policy, requests } = await people({ timeUnit });
        const { body } = recorded("reads-r13-member#2").request;
        const request = timeUnit === "DAYS" ? inDays("2027-06-16") : { timeOffPeriod: body.timeOffPeriod, note: "Trip" };
        await check("live-time-off#32", "member", "POST", requests, request);
        const path = "/time-off/policies/" + policy;
        await check("reads-effect-e2-admin#69", "admin", "PUT", path, { name: "Leave", approve, allowNegativeBalance: true, users: ids(users.member) }, null);
        await check("reads-r13-member#2", "member", "POST", requests, request, null);
    }
});

test("the same request in hours is accepted twice", async () => {
    const { check, requests } = await people({ timeUnit: "HOURS", allowNegativeBalance: true });
    const { timeOffPeriod } = recorded("repeats-member-r13#32").request.body, request = { timeOffPeriod, note: "Trip" };
    const { id: first } = await check("repeats-member-r13#32", "member", "POST", requests, request, null);
    assert.notEqual((await check("repeats-member-r13#34", "member", "POST", requests, request, null)).id, first);
});

test("time off is answered only for a user who works from Monday to Friday", async () => {
    const { users, send, check, unrecorded, requests } = await people({ allowNegativeBalance: true });
    const workingDays = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY"];
    assert.equal((await send("admin", "PATCH", "/member-profile/" + users.member, { workingDays })).status, 200);
    for (const day of ["2027-06-20", "2027-06-18"]) await unrecorded("seed.memberProfiles", "member", "POST", requests, inDays(day));
    await send("admin", "PATCH", "/member-profile/" + users.member, { workingDays: ["FRIDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY"] });
    await check("effects-w-e2#747", "admin", "POST", requests.replace("/requests", "/users/" + users.member + "/requests"), inDays("2027-06-20"));
    await check("reads-r13-member#2", "member", "POST", requests, inDays("2027-06-18"), null);
});

test("an ID that is no ID gets one refusal in every request: for its length, else for its first letter that is no digit", async () => {
    const { users, send, requests } = await people(), text = { zz: "state should be: hexString has 24 characters", ["y".repeat(24)]: "invalid hexadecimal character: [y]" };
    const group = (await send("owner", "POST", "/user-groups", { name: "Crew" })).reply.id;
    // The row of each request has the ID zz; live-small-refusals.json rows 29 and 37 have both IDs in one request.
    for (const [row, method, path, body] of [
        ["live-time-off#141", "DELETE", id => requests + "/" + id],
        ["live-time-off#114", "PATCH", id => requests + "/" + id, () => ({ status: "APPROVED" })],
        ["live-member-profiles#21", "GET", id => "/member-profile/" + id],
        ["directory-user-groups#17", "POST", () => "/user-groups/" + group + "/users", userId => ({ userId })],
    ]) {
        assert.equal(recorded(row).response.message, text.zz, row);
        for (const [id, message] of Object.entries(text)) {
            const { status, reply } = await send("owner", method, path(id), body?.(id));
            assert.deepEqual([status, reply.code, reply.message], [400, 501, message], [method, path(id)].join(" "));
        }
        // No recorded ID has two letters that are no digits.
        const unclear = "not-an-id-of-24-letters!", unknown = await send("owner", method, path(unclear), body?.(unclear));
        assert.deepEqual([unknown.status, unknown.reply.parameter], [501, body?.(unclear).userId ? "body.userId" : path("").includes("member-profile") ? "path.userId" : "path.requestId"], row);
        // The same letters in capitals are an ID, which names nobody here.
        const { reply } = await send("owner", method, path(users.member.replace(/^0/, "A")), body?.(users.member.replace(/^0/, "A")));
        assert.ok(!/hexString|hexadecimal/.test(reply.message), reply.message);
    }
    assert.deepEqual([29, 37].map(index => recorded("live-small-refusals#" + index).response.message), Object.values(text).toReversed());
});

test("where the workspace works on other days, what counts the days without work is a 501 until the person has an own week", async () => {
    // Every recorded workspace works from Monday to Friday, and so does every person of a recorded day off or assignment.
    const local = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false, now: "2026-12-07T12:00:00Z" });
    local.workspace.workspaceSettings.workingDays = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY"];
    const { state, userId, workspaceId } = local, hex = number => number.toString(16).padStart(24, "0"), policy = hex(3), off = "/time-off/policies/" + policy + "/requests";
    const automatic = { enabled: true, defaultEntities: { projectId: hex(1), taskId: null } }, period = (day, start, end) => ({ period: { start: day + "T" + start + "Z", end: day + "T" + end + "Z" } });
    const request = (id, timeUnit, statusType, timeOffPeriod) => ({ id: hex(id), policyId: policy, userId, timeUnit, status: { statusType }, timeOffPeriod });
    Object.assign(state.users.find(({ id }) => id === userId).settings, utc);
    Object.assign(state, { projects: [{ id: hex(1), workspaceId, name: "Leave", public: true, billable: false, archived: false }], assignments: [], timeOffRequests: [
        request(5, "DAYS", "PENDING", period("2026-12-01", "00:00:00", "23:59:59")), request(6, "HOURS", "APPROVED", period("2026-12-02", "09:00:00", "11:00:00"))],
        policies: [{ id: policy, workspaceId, name: "Leave", timeUnit: "DAYS", userIds: [userId], userGroupIds: [], everyoneIncludingNew: true, archived: false, allowHalfDay: true,
            allowNegativeBalance: true, approve: { ...approve, userIds: [] }, automaticTimeEntryCreation: automatic }] });
    const send = async (method, path, body) => {
        const reply = await local.fetch("/workspaces/" + workspaceId + path, { method, ...(body && { body: JSON.stringify(body) }) }), text = await reply.text();
        return [reply.status, text ? JSON.parse(text).parameter : undefined, text];
    };
    const requests = {
        "a day off": ["POST", off, inDays("2026-12-08")],
        "an approval with automatic entries": ["PATCH", off + "/" + hex(5), { status: "APPROVED" }],
        "a holiday of today with automatic entries": ["POST", "/holidays", { name: "Closed", datePeriod: { startDate: "2026-12-07", endDate: "2026-12-07" }, occursAnnually: false, users: ids(userId), automaticTimeEntryCreation: automatic }],
        "an assignment": ["POST", "/scheduling/assignments/recurring", { start: "2026-12-10T00:00:00Z", end: "2026-12-14T00:00:00Z", userId, projectId: hex(1), hoursPerDay: 2 }],
        "the attendance with hours off": ["POST", "/reports/attendance", { dateRangeStart: "2026-12-01T00:00:00.000Z", dateRangeEnd: "2026-12-03T23:59:59.999Z", attendanceFilter: { page: 1, pageSize: 50 } }],
        "a profile": ["GET", "/member-profile/" + userId],
    };
    const answers = async () => Object.fromEntries(await Array.fromAsync(Object.entries(requests), async ([what, request]) => [what, (await send(...request)).slice(0, 2)]));
    assert.deepEqual(await answers(), Object.fromEntries(Object.keys(requests).map(what => [what, [501, "settings.workingDays"]])));
    assert.equal((await send("PATCH", "/member-profile/" + userId, { workingDays: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"] }))[0], 200);
    assert.deepEqual(Object.values(await answers()).map(([status]) => status), [200, 200, 200, 201, 200, 200]);
    // An assignment that includes the days without work does not count them.
    state.memberProfiles.length = 0;
    const [method, path, body] = requests["an assignment"];
    assert.equal((await send(method, path, { ...body, includeNonWorkingDays: true }))[0], 201);
});

test("an assignment does not lose the last of its balance without a recording", async () => {
    const { local, users, check, unrecorded, policy } = await people(), balances = "/time-off/balance/policy/" + policy;
    await check("omissions-balances-admin#7", "admin", "PATCH", balances, { userIds: [users.member], value: 5 });
    const [{ id: assignment }] = local.state.balanceAssignments;
    await unrecorded("body.balanceChange", "admin", "PUT", "/time-off/balance/assignment/" + assignment + "/user/" + users.member + "/policy/" + policy, { balanceChange: -5 });
    assert.equal(local.state.balanceAssignments[0].balance, 5);
});

test("a balance assignment is changed and deleted only through its own user and policy", async () => {
    const { local, users, check, unrecorded, policy } = await people(), other = await policyFor(check, [users.admin], { name: "Other" });
    await check("omissions-balances-admin#4", "admin", "POST", "/time-off/balance/assignment", { policyId: policy, userIds: [users.member], balance: 5 });
    const [{ id: assignment }] = local.state.balanceAssignments;
    const path = (user, of) => "/time-off/balance/assignment/" + assignment + "/user/" + user + "/policy/" + of;
    const wrong = async () => {
        for (const [where, target] of [["path.userId", path(users.admin, policy)], ["path.policyId", path(users.member, other)]]) {
            await unrecorded(where, "admin", "DELETE", target, { note: "Undo" });
            if (local.state.balanceAssignments.length) await check("live-balances#148", "admin", "PUT", target, { balanceChange: 1 });
        }
    };
    await wrong();
    assert.equal(local.state.balanceAssignments[0].balance, 5);
    await check("repeats-timeoff#21", "admin", "DELETE", path(users.member, policy), { note: "Undo" });
    await wrong();
});

test("a team manager reads the balance of a user whom the roster says that the manager manages", async () => {
    const { local, users, callers, check, unrecorded } = await people(), path = "/time-off/balance/user/" + users.member;
    // repeats-team-manager-r13.json row 41: the manager does not manage this user.
    await check("repeats-team-manager-r13#41", "team_manager", "GET", path);
    local.state.users.find(user => user.id === users.team_manager).roles = [{ role: "TEAM_MANAGER" }];
    callers.team_manager = local.asRole("team_manager");
    await unrecorded("seed.users", "team_manager", "GET", path);
    await check("reads-role-team-manager-nulls#37", "team_manager", "GET", "/time-off/balance/user/" + users.team_manager, undefined, null);
});

test("a date that the calendar does not have is refused in a request in days and in a submission, and has no recorded answer elsewhere", async () => {
    const { local, users, send, check, unrecorded, policy, requests } = await people({ allowNegativeBalance: true }), none = "2027-02-30";
    await check("live-time-off#24", "member", "POST", requests, inDays(none));
    await unrecorded("body.timeOffPeriod.period.end", "member", "POST", requests, inDays("2027-02-26", none));
    const holiday = { name: "Closed", everyoneIncludingNew: true, datePeriod: { startDate: "2027-02-26", endDate: none } };
    await unrecorded("body.datePeriod", "admin", "POST", "/holidays", holiday);
    entry(local, users.owner, "2027-03-02T09:00:00Z");
    const week = { period: "WEEKLY", periodStart: none + "T00:00:00Z" };
    await check("live-submission-forms#16", "owner", "POST", "/approval-requests", week);
    await check("live-person-submission-forms#16", "owner", "POST", "/approval-requests/users/" + users.member, week);
    const hours = await policyFor(async (...sent) => (await send(sent[1], ...sent.slice(2))).reply, [users.member], { name: "Hours", timeUnit: "HOURS", allowNegativeBalance: true });
    await unrecorded("body.timeOffPeriod.period", "member", "POST", requests.replace(policy, hours),
        { note: "Trip", timeOffPeriod: { period: { start: none + "T09:00:00Z", end: none + "T13:00:00Z" } } });
});

test("automatic time entries without default entities fail an update", async () => {
    const { users, check } = await people(), { body } = recorded("omissions-holiday-admin#39").request;
    const holiday = { ...body, name: "Closed", occursAnnually: false, users: ids(users.member), userGroups: undefined };
    const { id: made } = await check("reads-effect-e2-admin#66", "admin", "POST", "/holidays", { ...holiday, automaticTimeEntryCreation: undefined }, null);
    await check("omissions-holiday-admin#39", "admin", "PUT", "/holidays/" + made, holiday);
});

test("a list of people shows the rates of a membership to an owner and an admin only", async () => {
    // live-people-rates.json: a member (rows 2 to 5) and a team manager (rows 6 to 9) get null for both rates in every membership, also in
    // the own one. An admin (rows 10 to 13) and the owner (rows 14 to 17) get the amounts. Only administrators saw billable rates there.
    const local = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false }), { state, workspaceId, fixtures } = local;
    const roles = ["owner", "admin", "team_manager", "project_manager", "member"], callers = new Map(roles.map(role => [role, local.asRole(role)]));
    const rate = amount => ({ amount, currency: "USD" });
    const ask = async (role, memberships) => Promise.all([
        ["/users?" + new URLSearchParams({ memberships })], ["/users/info", { method: "POST", body: JSON.stringify({ memberships }) }],
    ].map(async ([path, init]) => {
        const response = await callers.get(role).fetch("/workspaces/" + workspaceId + path, init);
        return { status: response.status, data: await response.json() };
    }));
    const project = state.projects.find(({ id }) => id === fixtures.projects.public.id), people = roles.map(role => callers.get(role).userId);
    state.projects = [project];
    project.memberships = people.map((userId, i) => ({ userId, hourlyRate: rate(4000 + i), costRate: i ? rate(1000 + i) : null, targetId: project.id,
        membershipType: "PROJECT", membershipStatus: "ACTIVE" }));
    for (const [i, userId] of people.entries()) {
        Object.assign(state.users.find(({ id }) => id === userId).memberships.find(row => row.membershipType === "WORKSPACE"), { hourlyRate: rate(50 + i), costRate: rate(0) });
    }
    for (const role of roles) for (const [type, targetId, hourly, cost] of [
        ["WORKSPACE", workspaceId, i => rate(50 + i), () => rate(0)], ["PROJECT", project.id, i => rate(4000 + i), i => i ? rate(1000 + i) : null],
    ]) for (const { status, data } of await ask(role, type)) {
        assert.equal(status, 200, role + " " + type);
        const sees = ["owner", "admin"].includes(role);
        for (const [i, userId] of people.entries()) {
            assert.deepEqual(data.find(({ id }) => id === userId).memberships, [{ userId, hourlyRate: sees ? hourly(i) : null, costRate: sees ? cost(i) : null,
                targetId, membershipType: type, membershipStatus: "ACTIVE" }], [role, type, userId].join(" "));
        }
        assert.deepEqual(data.filter(({ id }) => !people.includes(id)).flatMap(user => user.memberships).filter(row => row.membershipType !== type), []);
    }
    for (const role of roles) for (const { data } of await ask(role, "NONE")) assert.ok(data.every(user => user.memberships.length === 0), role);
    // live-people-filters.json rows 10 to 19: ALL joins the workspace and the projects of a person, and an unknown type is refused.
    const types = replies => replies.map(({ data }) => data.find(({ id }) => id === people[1]).memberships.map(row => row.membershipType).sort());
    assert.deepEqual(types(await ask("owner", "ALL")), [["PROJECT", "WORKSPACE"], ["PROJECT", "WORKSPACE"]]);
    assert.deepEqual((await ask("owner", "BOGUS")).map(({ status, data }) => [status, data.code]), [[400, 501], [400, 501]]);
    // Not recorded: what other roles see while everyone sees billable rates, and whether a project manager sees who is in a private project of
    // others. A member does (rows 24 and 25).
    const parameters = replies => replies.map(({ status, data }) => [status, data.parameter]), refused = [[501, "query.memberships"], [501, "body.memberships"]];
    const { memberships } = project;
    Object.assign(project, { public: false, memberships: memberships.filter(({ userId }) => !["member", "project_manager"].some(role => callers.get(role).userId === userId)) });
    assert.deepEqual(types(await ask("member", "PROJECT")), [["PROJECT"], ["PROJECT"]]);
    assert.deepEqual(parameters(await ask("project_manager", "PROJECT")), refused);
    Object.assign(project, { public: true, memberships });
    state.projects.push({ ...structuredClone(project), id: "5eed00000000000000000001" });
    assert.deepEqual(types(await ask("owner", "PROJECT")), [["PROJECT", "PROJECT"], ["PROJECT", "PROJECT"]]); // rows 14 and 15
    state.projects.pop();
    local.workspace.workspaceSettings.onlyAdminsSeeBillableRates = false;
    for (const role of roles) callers.set(role, local.asRole(role)); // Each caller holds a copy of the settings.
    // live-settings-rates.json rows 79, 80, 112 and 113: then a member and a team manager see both rates of everybody, also the cost rate. What a
    // project manager sees, and the rates in the membership of a project, are not recorded.
    const rates = replies => replies.map(({ data }) => people.map(userId => data.find(({ id }) => id === userId).memberships.map(row => [row.hourlyRate, row.costRate])));
    const shown = people.map((_, i) => [[rate(50 + i), rate(0)]]);
    for (const role of ["owner", "admin", "team_manager", "member"]) assert.deepEqual(rates(await ask(role, "WORKSPACE")), [shown, shown], role);
    for (const role of ["owner", "admin"]) assert.deepEqual((await ask(role, "PROJECT")).map(({ status }) => status), [200, 200], role);
    for (const [role, type] of [["team_manager", "PROJECT"], ["member", "PROJECT"], ["project_manager", "PROJECT"], ["project_manager", "WORKSPACE"]]) {
        assert.deepEqual(parameters(await ask(role, type)), refused, role + " " + type);
    }
});

test("the list of time-off requests answers only the recorded filters", async () => {
    const { users, send, check, unrecorded, requests } = await people({ allowNegativeBalance: true }), path = "/time-off/requests";
    assert.equal((await send("member", "POST", requests, inDays("2027-06-16"))).status, 200);
    for (const [parameter, body] of [["body.userGroups", { userGroups: [users.member] }], ["body.statuses", { statuses: 5 }],
        ["body.users", { users: 5 }], ["body.start", { start: "garbage", end: "2027-06-30T00:00:00Z" }], ["body.page", { page: true }],
        ["body.start", { start: "2027-06-01", end: "2027-06-30T00:00:00Z" }], ["body.pageSize", { pageSize: 1.5 }],
        ["body.end", { start: "2027-02-01T00:00:00Z", end: "2027-02-30T00:00:00Z" }], ["body", { statuses: ["FOO"], pageSize: 0 }]]) {
        await unrecorded(parameter, "admin", "POST", path, body);
    }
    await unrecorded("body.users", "project_manager", "POST", path, { users: [users.admin] });
    const [{ start, end }, elsewhere] = [{ start: "2027-06-01T00:00:00Z", end: "2027-06-30T00:00:00Z" }, { start: "2027-07-01T00:00:00Z", end: "2027-07-30T00:00:00Z" }];
    for (const [count, body] of [[1, { start, end, users: [users.member], statuses: ["PENDING"] }], [1, { start, end, statuses: ["ALL"] }],
        [0, { start, end, statuses: ["APPROVED"] }], [0, { start, end, users: [users.admin] }], [0, elsewhere]]) {
        assert.equal((await check("reads-r13-admin#28", "admin", "POST", path, body, null)).count, count, JSON.stringify(body));
    }
});

test("a write with an ID that names no policy or holiday gets the recorded refusal", async () => {
    const { users, check } = await people(), none = "f".repeat(24);
    for (const [role, row] of [["owner", 24], ["admin", 25], ["team_manager", 26], ["member", 27]]) {
        await check("live-balances#" + row, role, "PATCH", "/time-off/balance/policy/" + none, { userIds: [users.member], value: 1 });
    }
    const change = ["PUT", "/holidays/" + none, { name: "Closed", everyoneIncludingNew: true, datePeriod: { startDate: "2027-03-11", endDate: "2027-03-11" } }];
    await check("spec/evidence/cassettes/elevation/developer-holidays-a-20261219171716553.json#10", "owner", ...change);
    for (const [role, row] of [["owner", 95], ["admin", 96], ["team_manager", 97], ["member", 98]]) await check("live-holidays#" + row, role, ...change);
});

test("a new policy for nobody is refused with the text that is recorded for one of the two forms", async () => {
    // live-null-fields.json row 362 has the text, for users: null. The recorder of the other row kept only the code, so its text is inferred.
    const { local, callers } = await people(), { role, request: { body }, status, response: { code } } = recorded("spec/evidence/cassettes/elevation/capabilities-sweep-baseline-20261213213822215.json#989");
    for (const [users, mark] of [[body.users, "inferred"], [null, null]]) {
        const reply = await callers[role].fetch("/workspaces/" + local.workspaceId + "/time-off/policies", { method: "POST", body: JSON.stringify({ ...body, users }) });
        assert.deepEqual([reply.status, await reply.json(), reply.headers.get("X-Clockify-Emulator-Evidence")], [status, { code, message: "At least one user or user group must be assigned" }, mark]);
    }
});

test("with the time-off module off, every recorded operation is refused for every role, before any other check", async () => {
    const source = "spec/evidence/cassettes/elevation/capabilities-sweep-targets-time-off-20261214050522978.json#";
    const { local, users, callers, send, policy } = await people();
    recorded(source + 0);
    const refused = Map.groupBy(files.get(source.slice(0, -1)).rows.filter(row => row.settings === "profile-dac6b47bb429" && row.status === 403),
        row => matchRoute({ method: row.method, path: row.request.path })?.action + " " + row.role);
    const settings = { ...local.settings, timeOff: { ...local.settings.timeOff, active: false } };
    const complete = { name: "Leave", timeUnit: "DAYS", approve, users: ids(users.member) }, none = "f".repeat(24);
    const requests = [["timeOffPolicies.list", "GET", "/time-off/policies"], ["timeOffPolicies.get", "GET", "/time-off/policies/" + policy],
        ["timeOffPolicies.get", "GET", "/time-off/policies/" + none], ["timeOffPolicies.create", "POST", "/time-off/policies", complete],
        ["timeOffPolicies.update", "PUT", "/time-off/policies/" + policy, complete], ["timeOffPolicies.updateStatus", "PATCH", "/time-off/policies/" + policy, { status: "ARCHIVED" }],
        ["timeOffPolicies.delete", "DELETE", "/time-off/policies/" + none], ["balances.listForPolicy", "GET", "/time-off/balance/policy/" + policy],
        ["balances.getForUser", "GET", "/time-off/balance/user/" + users.member],
        ["balanceAssignment.getBalanceAssignmentsForUserAndPolicy", "GET", "/time-off/balance/assignment/user/" + users.member + "/policy/" + policy],
        ["timeOff.list", "POST", "/time-off/requests", { page: 1, pageSize: 5, statuses: ["ALL"] }]];
    assert.equal((await send("owner", "GET", "/time-off/policies/" + policy)).status, 200);
    for (const role of Object.keys(callers)) if (role !== "owner") callers[role] = local.asUser(users[role], { settings });
    local.configure({ settings });
    for (const decisions of ["recorded", "model"]) {
        local.configure({ decisions });
        for (const [action, ...request] of requests) for (const role of Object.keys(callers)) {
            if (role !== "admin") assert.ok(refused.has(action + " " + role), action + " " + role);
            const { status, reply } = await send(role, ...request);
            assert.deepEqual([status, reply.code], [403, 501], [decisions, role, action, JSON.stringify(reply)].join(" "));
        }
    }
});

/**
 * Every recorded refusal and role rule of this module: the row, the role, the request. The rows of a policy, a holiday, a request or an
 * approval that a case needs are made first. `check` compares the status, the code and the message with the recorded row.
 */
test("each recorded refusal of time off, holidays and approvals has its status, code and message", async () => {
    const { local, users, send, check, policy, requests } = await people({ allowNegativeBalance: true }), none = "f".repeat(24);
    const { member, admin } = users, long = "x".repeat(101), notManaged = ["team_manager", "project_manager", "member"];
    const made = async (...request) => (await send("admin", ...request)).reply;
    const taken = source => recorded(source).request.body.name;
    const own = await made("POST", "/time-off/policies", { name: taken("input-limits#139"), timeUnit: "DAYS", approve, allowNegativeBalance: true, users: ids(admin) });
    const holiday = { name: taken("repeats-admin-holidays#2"), datePeriod: { startDate: "2027-03-11", endDate: "2027-03-12" }, users: ids(member) };
    const { id: closed } = await made("POST", "/holidays", holiday), day = "/holidays/" + closed;
    await made("PATCH", "/time-off/balance/policy/" + policy, { userIds: [member], value: 5 });
    const { id: asked } = await made("POST", requests.replace("/requests", "/users/" + member + "/requests"), inDays("2027-06-16"));
    const { id: adminAsked } = await made("POST", "/time-off/policies/" + own.id + "/requests", inDays("2027-06-16"));
    const inactive = "1".repeat(24);
    local.state.users.push({ ...local.state.users.find(({ id }) => id === member), id: inactive, email: "gone@example.com", name: "Gone",
        memberships: [{ userId: inactive, targetId: local.workspaceId, membershipType: "WORKSPACE", membershipStatus: "INACTIVE" }] });
    local.state.policies.find(({ id }) => id === policy).userIds.push(inactive);
    entry(local, admin, "2021-01-12T09:00:00Z");
    const week = { period: "WEEKLY", periodStart: "2021-01-11T00:00:00Z" }, empty = { ...week, periodStart: "2021-01-18T00:00:00Z", type: "TIMESHEET" };
    const { id: submitted } = await made("POST", "/approval-requests", week);
    const [balance] = local.state.balanceAssignments, off = "/time-off/policies", grant = "/time-off/balance/assignment", approval = "/approval-requests";
    const target = grant + "/" + balance.id + "/user/" + member + "/policy/" + policy, forMember = requests.replace("/requests", "/users/" + member + "/requests");
    const complete = { name: "Leave 2", timeUnit: "DAYS", approve, users: ids(member) }, repeats = "spec/evidence/samples/write-refusals-repeat-timeoff-10.json#";
    const without = (body, key) => Object.fromEntries(Object.entries(body).filter(([name]) => name !== key));
    const cassette = "spec/evidence/cassettes/elevation/capabilities-sweep-time-off-20261215205856671.json#";
    const period = more => ({ note: "Trip", timeOffPeriod: { period: { start: "2027-06-16", end: "2027-06-16", days: 1, ...more } } });
    const cases = [
        // Policies: the body first, then the role, then the record.
        [repeats + 1, "owner", "POST", off, without(complete, "name")],
        [repeats + 0, "owner", "POST", off, without(complete, "timeUnit")],
        ["write-errors-timeoff#4", "member", "POST", off, without(complete, "approve")],
        ["input-limits-admin-more#8", "admin", "POST", off, { ...complete, name: long }],
        ["input-limits#139", "owner", "POST", off, { ...complete, name: taken("input-limits#139") }],
        ["effects-m-gap2#3", "project_manager", "POST", off, complete], ["effects-m-gap2#4", "member", "POST", off, complete],
        ["effects-m-gap2#5", "team_manager", "POST", off, complete],
        ["omissions-timeoff-admin#6", "admin", "PUT", off + "/" + policy, without(complete, "name")],
        ["omissions-timeoff-member#32", "member", "PUT", off + "/" + policy, without(complete, "approve")],
        ["omissions-timeoff-admin#22", "admin", "PUT", off + "/" + policy, { ...complete, archived: true }],
        ["effects-w-e2#491", "admin", "PUT", off + "/" + policy, without(complete, "users")],
        ["input-limits-admin#49", "admin", "PUT", off + "/" + policy, { ...complete, name: long }],
        ["effects-w-e2#424", "team_manager", "PUT", off + "/" + policy, complete], ["effects-w-e2#446", "project_manager", "PUT", off + "/" + policy, complete],
        ["effects-w-e2#471", "member", "PUT", off + "/" + policy, complete],
        ["effects-w-e1#53", "admin", "PATCH", off + "/" + policy, { status: "ALL" }],
        ["input-limits-admin#50", "admin", "PATCH", off + "/" + policy, { status: "PAUSED" }],
        ["effects-m-gap2#62", "project_manager", "PATCH", off + "/" + policy, { status: "ARCHIVED" }],
        ["effects-m-gap2#69", "member", "PATCH", off + "/" + policy, { status: "ARCHIVED" }],
        ["effects-m-gap2#70", "team_manager", "PATCH", off + "/" + policy, { status: "ARCHIVED" }],
        ["repeats-admin-timeoff#26", "admin", "PATCH", off + "/" + none, { status: "ARCHIVED" }],
        ["repeats-admin-timeoff#23", "admin", "GET", off + "/" + none],
        ["omissions-timeoff-member#5", "member", "GET", off + "/" + own.id], ["omissions-timeoff-project_manager#5", "project_manager", "GET", off + "/" + policy],
        ["spec/evidence/cassettes/elevation/capabilities-group-policy-20261213053929127.json#18", "team_manager", "GET", off + "/" + policy],
        ["effects-w-e2#592", "admin", "DELETE", off + "/" + policy], ["write-errors-timeoff#56", "admin", "DELETE", off + "/" + none],
        ["effects-m-gap2#112", "project_manager", "DELETE", off + "/" + policy], ["effects-m-gap2#113", "member", "DELETE", off + "/" + policy],
        ["effects-m-gap2#115", "team_manager", "DELETE", off + "/" + policy],
        // Requests.
        ["effects-w-e1#92", "member", "POST", requests, period({ days: undefined })],
        ["effects-w-e2#629", "admin", "POST", forMember, period({ start: "2027-06-16T00:00:00Z" })],
        ["effects-w-e2#682", "admin", "POST", requests.replace("/requests", "/users/" + inactive + "/requests"), inDays("2027-06-16")],
        ["effects-w-e2#747", "member", "POST", forMember, inDays("2027-06-19")],
        ["effects-w-e2#563", "team_manager", "POST", forMember, inDays("2027-06-16")], ["effects-w-e2#572", "project_manager", "POST", forMember, inDays("2027-06-16")],
        ["effects-w-e2#578", "member", "POST", requests.replace("/requests", "/users/" + admin + "/requests"), inDays("2027-06-16")],
        [cassette + 101, "project_manager", "DELETE", requests + "/" + asked], [cassette + 121, "member", "DELETE", off + "/" + own.id + "/requests/" + adminAsked],
        ...[["project_manager", 76], ["member", 81], ["admin", 117], ["team_manager", 122]].map(([role, row]) =>
            ["effects-r13-effect#" + row, role, "PATCH", requests + "/" + asked, { note: "Yes" }]),
        ...[["project_manager", 75], ["member", 80], ["team_manager", 123]].map(([role, row]) =>
            ["effects-r13-effect#" + row, role, "PATCH", requests + "/" + asked, { status: "APPROVED" }]),
        // Balances and balance assignments.
        ["omissions-balances-member#8", "member", "PATCH", "/time-off/balance/policy/" + policy, { value: 5 }],
        ["input-limits-admin#51", "admin", "PATCH", "/time-off/balance/policy/" + policy, { userIds: [member], value: 10001 }],
        ...notManaged.map((role, i) => ["clears-r13-effect#" + (40 + 3 * i), role, "PATCH", "/time-off/balance/policy/" + policy, { userIds: [member], value: 1 }]),
        ["reads-worker-r1-member#3", "member", "GET", "/time-off/balance/user/" + admin],
        ["reads-worker-r1-project-manager#3", "project_manager", "GET", "/time-off/balance/user/" + member],
        ["reads-r13-project-manager#4", "project_manager", "GET", "/time-off/balance/policy/" + policy],
        ["reads-role-admin-paging#59", "admin", "GET", "/time-off/balance/user/" + member + "?page-size=201"],
        ["reads-role-admin-paging#51", "admin", "GET", "/time-off/balance/policy/" + policy + "?page-size=201"],
        ["omissions-gap2-member#19", "member", "GET", grant + "/user/" + admin + "/policy/" + policy],
        [repeats + 350, "owner", "POST", grant, { userIds: [member], balance: 1 }], [repeats + 371, "project_manager", "POST", grant, { policyId: policy, balance: 1 }],
        [repeats + 390, "member", "POST", grant, { policyId: policy, userIds: [member] }],
        ["input-limits-admin#52", "admin", "POST", grant, { policyId: policy, userIds: [member], balance: 10001 }],
        ...[["member", 12], ["project_manager", 16], ["team_manager", 27]].map(([role, row]) =>
            ["effects-m-gap2#" + row, role, "POST", grant, { policyId: policy, userIds: [member], balance: 1 }]),
        ["effects-r13-effect#65", "admin", "PUT", target, recorded("effects-r13-effect#65").request.body],
        ["effects-r13-effect#114", "admin", "PUT", target, recorded("effects-r13-effect#114").request.body],
        ["input-limits-admin-more#7", "admin", "PUT", target, { balanceChange: 10001 }],
        ["write-errors-timeoff#41", "admin", "PUT", target.replace(balance.id, none), { balanceChange: 1 }],
        ...[["team_manager", 69], ["project_manager", 73], ["member", 78]].map(([role, row]) => ["effects-r13-effect#" + row, role, "PUT", target, { balanceChange: 1 }]),
        ["omissions-balances-admin#25", "admin", "DELETE", target], ["write-errors-timeoff#46", "admin", "DELETE", target.replace(balance.id, none), { note: "Undo" }],
        ...[["team_manager", 527], ["project_manager", 537], ["member", 544]].map(([role, row]) => ["effects-w-e2#" + row, role, "DELETE", target, { note: "Undo" }]),
        // Holidays.
        ["write-errors-calendar#0", "owner", "POST", "/holidays", without(holiday, "name")], ["write-errors-calendar#4", "member", "POST", "/holidays", without(holiday, "datePeriod")],
        ["effects-w-e2#0", "admin", "POST", "/holidays", { ...without(holiday, "users"), name: "New" }], ["repeats-admin-holidays#2", "admin", "POST", "/holidays", holiday],
        ["input-limits-admin#47", "admin", "POST", "/holidays", { ...holiday, name: long }],
        ...[["team_manager", 53], ["project_manager", 124], ["member", 174]].map(([role, row]) => ["effects-w-e2#" + row, role, "POST", "/holidays", { ...holiday, name: "New" }]),
        ["omissions-holiday-member#6", "member", "PUT", day, without(holiday, "name")], ["omissions-holiday-admin#10", "admin", "PUT", day, without(holiday, "datePeriod")],
        ["omissions-holiday-admin#14", "admin", "PUT", day, { ...holiday, datePeriod: { startDate: "2027-03-11" } }],
        ["effects-w-e1#346", "admin", "PUT", day, { ...without(holiday, "users"), name: "New" }],
        ["omissions-holiday-owner#39", "owner", "PUT", day, { ...holiday, automaticTimeEntryCreation: { enabled: true } }],
        ["omissions-holiday-member#39", "member", "PUT", day, { ...holiday, automaticTimeEntryCreation: { enabled: true } }],
        ...notManaged.map((role, i) => ["effects-w-e1#" + (343 + i), role, "PUT", day, holiday]),
        ["write-errors-calendar#11", "admin", "DELETE", "/holidays/" + none],
        ...[["member", 29], ["team_manager", 33], ["project_manager", 40]].map(([role, row]) => ["effects-m-gap2#" + row, role, "DELETE", day]),
        // Approval requests.
        ...[["admin", 4], ["team_manager", 22], ["project_manager", 45], ["member", 61]].map(([role, row]) => ["effects-w-e1#" + row, role, "POST", approval, empty]),
        ["write-errors-approvals#4", "member", "POST", approval, { period: "WEEKLY" }],
        ["effects-w-e2#240", "member", "POST", approval + "/TIMESHEET", empty], ["effects-w-e2#277", "admin", "POST", approval + "/users/" + member, empty],
        ["effects-w-e1#323", "admin", "POST", approval + "/users/" + member + "/TIMESHEET", empty],
        ["effects-w-e1#2", "admin", "POST", approval + "/users/" + member + "/TIME", empty],
        ...[["team_manager", 298, 359, 22], ["project_manager", 321, 368, 26]].flatMap(([role, submit, again, typed]) => [
            ["effects-w-e2#" + submit, role, "POST", approval + "/users/" + member, empty],
            ["effects-w-e2#" + again, role, "POST", approval + "/users/" + member + "/resubmit-entries-for-approval", empty],
            ["effects-r13-effect#" + typed, role, "POST", approval + "/users/" + member + "/TIMESHEET", empty]]),
        ["effects-w-e2#341", "member", "POST", approval + "/users/" + admin, empty],
        ["effects-w-e2#377", "member", "POST", approval + "/users/" + admin + "/resubmit-entries-for-approval", empty],
        ["effects-w-e1#181", "member", "POST", approval + "/resubmit-entries-for-approval", without(empty, "type")],
        ["effects-r13-effect#31", "member", "POST", approval + "/resubmit-entries-for-approval", recorded("effects-r13-effect#31").request.body],
        ["effects-w-e2#350", "admin", "POST", approval + "/users/" + member + "/resubmit-entries-for-approval", recorded("effects-w-e2#350").request.body],
        ...[["project_manager", 299], ["member", 300], ["team_manager", 306]].map(([role, row]) =>
            ["effects-w-e1#" + row, role, "PATCH", approval + "/" + submitted, { state: "APPROVED" }]),
        ["effects-w-e1#88", "admin", "PATCH", approval + "/malformed", { state: "APPROVED" }],
        ["settings-variation#17", "project_manager", "GET", approval], ["settings-variation#18", "member", "GET", approval],
        ["repeats-approvals#23", "admin", "PATCH", approval + "/" + submitted, { state: "WITHDRAWN_SUBMISSION" }],
        ["repeats-approvals#25", "admin", "PATCH", approval + "/" + submitted, { state: "WITHDRAWN_SUBMISSION" }],
    ];
    for (const [source, role, method, path, body] of cases) {
        const { status, response } = recorded(source), reply = await check(source, role, method, path, body,
            response?.message === "redacted" ? null : undefined);
        if (status >= 400) assert.equal(reply?.code, response?.code, source);
    }
});

test("the twin gives a 501 with its reason for each request that no recording decides", async () => {
    const { local, users, send, unrecorded, policy } = await people();
    const { member, admin } = users, none = "f".repeat(24), off = "/time-off/policies", grant = "/time-off/balance/assignment", approval = "/approval-requests";
    const made = async (...request) => (await send("admin", ...request)).reply;
    const complete = { name: "Leave 2", timeUnit: "DAYS", approve, users: ids(member) };
    const { id: old } = await made("POST", off, { ...complete, name: "Old" });
    await made("PATCH", off + "/" + old, { status: "ARCHIVED" });
    entry(local, admin, "2021-01-12T09:00:00Z");
    entry(local, member, "2021-01-12T09:00:00Z");
    const week = { period: "WEEKLY", periodStart: "2021-01-11T00:00:00Z" }, { id: submitted } = await made("POST", approval, week);
    for (const [parameter, role, ...request] of [
        ["body.timeUnit", "admin", "POST", off, { ...complete, timeUnit: true }], ["body.archived", "admin", "POST", off, { ...complete, archived: true }],
        ["seed.policies", "admin", "PUT", off + "/" + old, complete],
        ["body.users.ids", "admin", "POST", off, { ...complete, users: ids(none) }], ["body.users", "admin", "POST", off, { ...complete, users: "all" }],
        ["body.users.contains", "admin", "POST", off, { ...complete, users: { ...ids(member), contains: "NOT" } }],
        ["body.users.status", "admin", "POST", off, { ...complete, users: { ...ids(member), status: "ANY" } }],
        ["body.userIds", "admin", "PATCH", "/time-off/balance/policy/" + policy, { userIds: [admin], value: 1 }],
        ["body.value", "admin", "PATCH", "/time-off/balance/policy/" + policy, { userIds: [member], value: true }],
        ["body.userIds", "admin", "POST", grant, { policyId: policy, userIds: [admin], balance: 1 }],
        ["body.state", "admin", "PATCH", approval + "/" + submitted, { state: null }],
    ]) await unrecorded(parameter, role, ...request);
    // The entries do not say their rates. That is no gap while no level has a rate (live-settings-no-project.json row 17).
    assert.equal((await send("admin", "GET", approval)).status, 200);
    local.workspace.hourlyRate = { amount: 75, currency: "USD" };
    await unrecorded("seed.entries", "admin", "GET", approval);
});

test("a team manager reads a policy that team managers approve, without its people and its approval rule", async () => {
    const { users, check } = workspace(), source = "omissions-timeoff-team_manager#5", { response } = recorded(source);
    const policy = await policyFor(check, [users.member], { approve: { ...approve, teamManagers: true }, color: "#8BC34A" });
    const reply = await check(source, "team_manager", "GET", "/time-off/policies/" + policy, undefined, null);
    const hidden = body => Object.keys(body).filter(key => body[key] === null && key !== "projectId" && key !== "negativeBalance").sort();
    assert.deepEqual(hidden(reply), hidden(response));
});
