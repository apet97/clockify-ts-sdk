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

    const days = await policyFor(check, [users.member], { name: "Days" });
    const asked = await check("reads-effect-e2-admin#129", "admin", "POST", ...at("reads-effect-e2-admin#129", days, users.member));
    await check("reads-effect-e2-admin#130", "admin", "PATCH", "/time-off/policies/" + days + "/requests/" + asked.id, { status: "APPROVED", note: "Yes" });
    // An approved request is not in a list that names no status.
    await check("reads-effect-e2-admin#131", "admin", "POST", "/time-off/requests", recorded("reads-effect-e2-admin#131").request.body);
    await check("spec/evidence/cassettes/elevation/capabilities-sweep-time-off-20261215205531714.json#39", "owner", "DELETE",
        "/time-off/policies/" + days + "/requests/" + asked.id);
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
    // reads-role-team-manager-nulls.json row 7: two of the four requests.
    assert.deepEqual(await get("team_manager"), want.filter((_, i) => i % 2));
    assert.deepEqual((await get("admin", "?status=APPROVED")).map(item => item.approvalRequest.id), ["a".repeat(24)]);
});

test("the list of holidays has no pages, and an approved request is not withdrawn", async () => {
    const { local, users } = workspace();
    const pages = [0, 1, 2].map(row => recorded("reads-holidays-paging#" + row));
    local.state.holidays.splice(0, Infinity, ...pages[0].response.map(row => ({ ...row, workspaceId: local.workspaceId })));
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
