import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { timeOffPolicyUpdate } from "@apet97/clockify115-sdk/updates";

import { callerIds as people, twinOfCallers } from "../../scripts/twin/callers.mjs";
import { emulateAddon } from "../addon.mjs";
import { createClockifyEmulator } from "../emulator.mjs";
import { inSetOrder } from "../emulator-people-rules.mjs";
import { instant } from "../emulator-values.mjs";

// Time off, balances and holidays: the twin holds the workspace of a live recording and gets its requests. Whole replies are compared.

/**
 * The rows of a recording with the callers of the twin in place of the recorded ones, and a twin whose people have the recorded names.
 * `same` sends the request of each named row as its caller, and expects the recorded status, reply and Last-Page header. With `addon`
 * the requests of the owner have the installation token of an add-on. `others` gives the IDs of the twin for other people of the rows.
 */
function session(file, { addon = false, others = {} } = {}) {
    const run = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + file + ".json", import.meta.url), "utf8"));
    const { callers, timeZones, workspaceSettings: settings, plan } = run.context;
    const options = { workspaceId: "000000000000000000000001", plan, settings, now: run.recordedAt, rateLimit: false };
    const local = twinOfCallers(addon ? all => emulateAddon({ ...all, manifest: { key: "example.time-off", scopes: ["TIME_OFF_READ", "TIME_OFF_WRITE"] },
        developer: true, handler: () => new Response() }) : createClockifyEmulator, options);
    const senders = Object.fromEntries(Object.keys(callers).map(role => [role, role === "owner" ? local : local.asRole(role)]));
    let text = JSON.stringify(run.rows);
    for (const [recorded, id] of [...Object.entries(callers).map(([role, id]) => [id, people[role]]), ...Object.entries(others)]) text = text.replaceAll(recorded, id);
    const rows = JSON.parse(text);
    for (const [role, id] of Object.entries(people)) {
        const person = local.state.users.find(user => user.id === id), shown = rows.flatMap(({ response }) => response?.requests ?? response?.balances ?? response ?? [])
            .filter(item => item?.userId === id && item.userName);
        person.settings = { ...person.settings, timeZone: timeZones[role] };
        for (const { userName: name, userEmail: email = person.email } of shown) Object.assign(person, { name, email });
    }
    const lead = local.state.users.find(user => user.id === people.team_manager);
    // This team manager manages nobody of the recording (live-roles.json row 8 names the two people).
    lead.roles = [{ role: "TEAM_MANAGER", entities: [] }];
    senders.team_manager = local.asUser(lead.id, { settings: local.settings });
    async function send({ role, method, request: { path, query, body } }) {
        const headers = addon && role === "owner" ? { "X-Addon-Token": local.authToken } : undefined;
        const reply = await senders[role].fetch(path + (query ? "?" + new URLSearchParams(query) : ""),
            { method, ...(headers && { headers }), ...(body && { body: JSON.stringify(body) }) });
        const content = await reply.text();
        return { status: reply.status, body: content ? JSON.parse(content) : undefined, lastPage: reply.headers.get("Last-Page") };
    }
    const records = () => [local.state.holidays, local.state.policies, local.state.timeOffRequests].flat();
    /** The recorded times of a record, for the times that the twin gave it. */
    const timed = (item, recorded) => ({ ...(instant(item.createdAt) && { createdAt: recorded.createdAt }),
        ...(instant(item.status?.changedAt) && { status: { ...item.status, changedAt: recorded.status.changedAt } }) });
    // A balance has no record in the twin. Its ID stays the same for a policy and a person, as in the recording.
    const balanceIds = new Map();
    async function same(...indexes) {
        for (const index of indexes) {
            const row = rows[index], at = [file, index, row.role, row.case].join(" ");
            // The create of a balance assignment answers without the ID. The first read shows it.
            for (const { id, userId, policyId, dateRange } of row.operationId === "getBalanceAssignmentsForUserAndPolicy" && row.status < 300 ? row.response : []) {
                Object.assign(local.state.balanceAssignments.find(item => item.userId === userId && item.policyId === policyId &&
                    isDeepStrictEqual(item.dateRange, dateRange)) ?? {}, { id });
            }
            const reply = await send(row);
            if (reply.body?.balances) {
                // The recording leaves out the rows of the policies that the workspace had before.
                reply.body.balances = reply.body.balances.filter(({ policyName }) => policyName !== "Before");
                for (const [place, balance] of reply.body.balances.entries()) {
                    const recorded = row.response.balances?.[place]?.id;
                    if (!balanceIds.has(balance.id) && ![...balanceIds.values()].includes(recorded)) balanceIds.set(balance.id, recorded);
                    balance.id = balanceIds.get(balance.id);
                }
            }
            // The twin makes the ID of a new record and reads its own clock. Both get the recorded values here, which the later rows use.
            const record = row.method !== "GET" && row.status < 300 && records().find(item => item.id === reply.body?.id);
            if (record) for (const item of [record, reply.body]) Object.assign(item, timed(item, row.response), row.method === "POST" && { id: row.response.id });
            assert.deepEqual([reply.status, reply.lastPage], [row.status, row.headers?.["last-page"] ?? null], at + " " + JSON.stringify(reply.body));
            assert.deepEqual(reply.body ?? null, row.response, at);
        }
    }
    return { local, state: local.state, rows, users: people, senders, same, send };
}
const made = (rows, operationId) => rows.filter(row => row.operationId === operationId && row.status < 300).map(({ response }) => response);
const between = (first, last) => Array.from({ length: last - first + 1 }, (_, index) => first + index);

/** Three more policies of a person, which a list of balances counts. The recording leaves their rows out. */
const earlierPolicies = (policy, person) => [1, 2, 3].map(index => ({ ...policy, id: String(index).repeat(24), name: "Before", userIds: [person] }));

/**
 * The smaller cases of live-leave-answers.json from their first row, without the policies and the holidays that the workspace had before. The
 * counts of the balances of the member count three more policies.
 */
function withAnswers(options) {
    const run = session("live-leave-answers", options), { state, rows, users } = run;
    state.policies.length = state.holidays.length = state.timeOffRequests.length = 0;
    return { ...run, earlier: () => state.policies.push(...earlierPolicies(rows[25].response, users.member)) };
}

/** The recorded time-off policies, and the requests that the recording had made before the row. */
function withRequests(before, options) {
    const run = session("live-time-off", options), { state, rows } = run;
    state.policies.splice(0, Infinity, ...made(rows, "createTimeOffPolicy"));
    state.timeOffRequests.splice(0, Infinity, ...rows.slice(0, before).filter(row => row.response?.timeOffPeriod).map(({ response }) => structuredClone(response)));
    return run;
}

test("the list of time-off requests has Clockify's order, balances, filters, pages and refusals for each role", async () => {
    const { local, same } = withRequests(69);
    // Row 74: a team manager who asks for a person that it does not manage. Row 91: only an end, so an older request joins.
    await same(...between(69, 94));
    for (const decisions of ["model", "recorded"]) {
        local.configure({ decisions });
        await same(69, 75, 79);
        assert.match(local.requests.at(-1).source, /^spec\/evidence\/recordings\/live-time-off\.json#\/rows\/\d+$/);
    }
    // The installation token acts as the workspace owner.
    await withRequests(69, { addon: true }).same(69, 70, 78, 79, 82, 89);
});

test("null counts as a missing field in the list of requests, in a policy and in a change of a balance", async () => {
    for (const options of [{}, { addon: true }]) {
        const { state, same } = session("live-null-fields", options);
        state.timeOffRequests.length = 0;
        // The policy, the refusals and the updates of it, a request without a period, the list, and the balances. An add-on may not grant a balance (row 390).
        await same(348, ...between(362, options.addon ? 389 : 397));
    }
    // The recorded lists with null have no request. One that has some is the list without the fields, and says that its body is inferred.
    const run = withRequests(69), { local } = run, list = async body => {
        const reply = await local.fetch("/workspaces/" + local.workspaceId + "/time-off/requests", { method: "POST", body: JSON.stringify(body) });
        return [(await reply.json()).requests.map(({ id }) => id), reply.headers.get("X-Clockify-Emulator-Evidence")];
    };
    for (const body of [{}, { statuses: ["ALL"] }]) {
        const [ids, mark] = await list(body);
        assert.deepEqual([ids.length > 1, mark], [true, null]);
        assert.deepEqual(await list({ statuses: null, start: null, end: null, users: null, userGroups: null, page: null, pageSize: null, ...body }), [ids, "inferred"]);
    }
    // A field that the list does not have.
    await unanswered(run, [["body.name", "owner", "POST", "/time-off/requests", { name: null }]]);
});

test("a time-off request is sent, decided, listed and withdrawn with Clockify's replies for each role", async () => {
    for (const options of [{}, { addon: true }]) {
        const { state, rows, users, same } = session("live-time-off", options);
        state.policies.splice(0, Infinity, ...made(rows.slice(0, 6), "createTimeOffPolicy"));
        state.policies.at(-1).archived = true;
        state.timeOffRequests.length = 0;
        state.memberProfiles.push(worksSeven(users));
        await same(...between(7, 142));
    }
});

test("a time-off request leaves out weekends and holidays, and takes hours and halves of a day in the time zone of the person", async () => {
    for (const options of [{}, { addon: true }]) {
        const { state, rows, users, same } = session("live-time-off-details", options);
        state.policies.splice(0, Infinity, ...made(rows.slice(0, 7), "createTimeOffPolicy"));
        state.timeOffRequests.length = 0;
        state.memberProfiles.push(worksSeven(users));
        // The archived policy in each list, the holiday, and the requests around it.
        await same(...between(7, 81));
        // The filter by group, and the requests of another person.
        state.groups.push(rows[83].response);
        await same(...between(84, 107));
    }
    // The end of a request at the weekend, times with an offset, a half hour, a request that has passed.
    const { state, rows, users, same } = session("live-time-off-more");
    state.policies.splice(0, Infinity, ...made(rows.slice(0, 12), "createTimeOffPolicy"));
    state.timeOffRequests.length = 0;
    state.memberProfiles.push(worksSeven(users));
    await same(...between(12, 75));
    // Friday 21:30 to 22:30 in UTC is Saturday in Belgrade, where the owner is (row 18), and not for the member (row 28). Row 51 is a Saturday.
    const attendance = session("live-attendance-more");
    attendance.state.memberProfiles.push(worksSeven(attendance.users));
    await attendance.same(...between(12, 15), 17, 18, 24, 25, 27, 28, ...between(46, 52));
    // From 09:57 to 10:57: the length counts, not the minute (row 16). The policy names a project for its automatic entries.
    const now = session("live-automatic-now");
    now.state.projects.push(now.rows[10].response);
    await now.same(11, 12, 14, 16, 17);
    // The two times may have the same seconds or milliseconds (rows 62 and 64). No recording shows the automatic entry of such a request.
    for (const options of [{}, { addon: true }]) await withAnswers(options).same(...between(61, 65));
    const { path, body } = now.rows[16].request, { start, end } = body.timeOffPeriod.period, seconds = [start, end].map(time => time.replace(/:\d\dZ$/, ":30Z"));
    await unanswered(now, [["seed.timeOffRequests", "member", "POST", path.slice(path.indexOf("/time-off")), { timeOffPeriod: { period: { start: seconds[0], end: seconds[1] } } }]]);
});

/** The member of these recordings works 7 hours a day (live-member-profiles.json row 4), the others work the 8 hours of the workspace. */
const worksSeven = users => ({ id: users.member, workCapacity: "PT7H" });

/** Checks that the twin has no answer for each of these requests, and names the parameter that decides. */
async function unanswered({ local, send }, cases) {
    for (const [parameter, role, method, path, sent] of cases) {
        const { status, body } = await send({ role, method, request: { path: "/workspaces/" + local.workspaceId + path, body: sent } });
        assert.deepEqual([status, body?.parameter], [501, parameter], [role, path, JSON.stringify(sent), JSON.stringify(body)].join(" "));
    }
}

test("a time-off request, a decision or a withdrawal that no recording shows gets a 501 that names what decides", async () => {
    const run = session("live-time-off"), { state, rows, users } = run, period = "body.timeOffPeriod.period";
    const [days, hours, , , limited, archived] = made(rows.slice(0, 6), "createTimeOffPolicy").map(({ id }) => "/time-off/policies/" + id + "/requests");
    state.policies.splice(0, Infinity, ...made(rows.slice(0, 6), "createTimeOffPolicy"));
    state.policies.at(-1).archived = true;
    // 2027-06-18 is a Friday.
    const inDays = (start, more = {}, half = {}) => ({ timeOffPeriod: { period: { start, days: 1, ...more }, ...half } });
    const inHours = (start, end) => ({ timeOffPeriod: { period: { start: "2027-06-" + start, end: "2027-06-" + end } } });
    const first = { isHalfDay: true, halfDayPeriod: "FIRST_HALF" };
    await unanswered(run, [
        ...["2", -1, 1.5, 400].map(count => [period + ".days", "member", "POST", days, inDays("2027-06-16", { days: count })]),
        [period + ".end", "member", "POST", days, inDays("2027-06-16", { end: "2027-06-16T23:59:59Z" })],
        ["body.timeOffPeriod.halfDayPeriod", "member", "POST", days, inDays("2027-06-16", {}, { halfDayPeriod: "NOT_DEFINED" })],
        ["body.timeOffPeriod.isHalfDay", "member", "POST", days, inDays("2027-06-16", {}, { isHalfDay: "yes" })],
        ["body.timeOffPeriod.halfDayHours", "member", "POST", days, inDays("2027-06-16", {}, { halfDayHours: {} })],
        [period, "member", "POST", hours, inHours("16T08:00:00Z", "16T10:00:00")], [period, "member", "POST", hours, inHours("16T08:00:00Z", "16T10:00:30Z")],
        [period, "member", "POST", hours, inHours("16T08:00:00Z", "16T10:00:00.500Z")],
        [period, "member", "POST", hours, inHours("16T08:00:00Z", "16T10:00Z")],
        [period, "member", "POST", hours, inHours("16T08Z", "16T10:00:00Z")],
        [period, "member", "POST", hours, inHours("17T08:00:00Z", "16T10:00:00Z")],
        [period, "member", "POST", hours, inHours("18T08:00:00Z", "19T10:20:00Z")], [period, "member", "POST", hours, inHours("21T08:00:00Z", "19T10:00:00Z")],
        // Two reasons to refuse, and no recording that shows which one Clockify names.
        ["body", "member", "POST", archived, inDays("2027-06-19")], ["body", "member", "POST", limited, inDays("2027-06-14", { days: 5 }, first)],
        ["body", "member", "POST", days, inDays("2027-06-19", {}, { isHalfDay: true })],
        ["body.note", "member", "POST", days, { ...inDays("2027-06-16"), note: 5 }], ["body.timeOffPeriod", "member", "POST", days, { timeOffPeriod: { period: "2027-06-16" } }],
        ["path.policyId", "member", "POST", "/time-off/policies/zz/requests", inDays("2027-06-16")],
        ["path.userId", "team_manager", "POST", days.replace("/requests", "/users/" + users.team_manager + "/requests"), inDays("2027-06-16")],
        ["body.userGroups", "owner", "POST", "/time-off/requests", { userGroups: ["7".repeat(24)] }],
    ]);
    // The clock stands at 2026-12-22, a day of the first request. The second one has passed.
    const [now, passed] = [["2026-12-21T00:00:00Z", "2026-12-23T23:59:59Z"], ["2026-12-01T00:00:00Z", "2026-12-01T23:59:59Z"]].map(([start, end], index) => {
        const id = String(index + 1).repeat(24), status = { ...rows[7].response.status, statusType: "APPROVED" };
        const { timeOffPeriod, ...request } = index ? rows[9].response : rows[10].response;
        state.timeOffRequests.push({ ...request, id, status, timeOffPeriod: { ...timeOffPeriod, period: { start, end } } });
        return days + "/" + id;
    });
    state.timeOffRequests.push({ ...rows[10].response, id: "3".repeat(24), status: { ...rows[7].response.status, statusType: "REJECTED" } });
    // The request of the team manager is not in a group that does not hold the team manager.
    state.groups.push({ id: "7".repeat(24), name: "Others", userIds: [users.member] });
    await unanswered(run, [["seed.timeOffRequests", "member", "DELETE", now], ["seed.timeOffRequests", "team_manager", "DELETE", passed],
        ["body.userGroups", "team_manager", "POST", "/time-off/requests", { statuses: ["ALL"], userGroups: ["7".repeat(24)] }],
        ["seed.timeOffRequests", "owner", "PATCH", days + "/" + "3".repeat(24), { status: "REJECTED" }], ["body.note", "owner", "PATCH", now, { status: "REJECTED", note: 5 }],
        ["path.requestId", "member", "PATCH", days + "/zz", { status: "APPROVED" }]]);
});

test("a request for another person needs a note, and the own request takes none, an empty one or a blank one", async () => {
    const run = session("live-empty-texts"), { state, rows, users } = run;
    state.policies.length = state.timeOffRequests.length = 0;
    // The later rows give balances with such notes, and show that no refused request took time.
    await run.same(...between(250, 269));
    const { id } = rows[250].response, { body } = rows[258].request, to = (policy, person) => "/time-off/policies/" + policy + "/users/" + person + "/requests";
    await unanswered(run, [["body.note", "member", "POST", to(id, users.owner), body], ["body.note", "owner", "POST", to(id, users.owner), body],
        // Two reasons to refuse, and no recording that shows which one Clockify names.
        ["path", "owner", "POST", to("f".repeat(24), users.member), body]]);
    state.policies[0].archived = true;
    await unanswered(run, [["body", "owner", "POST", to(id, users.member), body]]);
});

test("a person whom the policy names decides about its requests, also a plain member", async () => {
    const run = session("live-other-roles"), { local, state, users, same } = run;
    state.policies.length = state.timeOffRequests.length = 0;
    await same(...between(46, 61));
    // The second policy names the member. Here the member asks for time off too.
    const [, policy] = state.policies, [, , approved] = state.timeOffRequests, own = { ...structuredClone(approved), id: "7".repeat(24), userId: users.member };
    state.timeOffRequests.push(own);
    const rejection = ({ id }) => ["PATCH", "/time-off/policies/" + policy.id + "/requests/" + id, { status: "REJECTED" }];
    await unanswered(run, [["seed.timeOffRequests", "member", ...rejection(own)]]);
    policy.approve.specificMembers = false;
    await unanswered(run, [["seed.policies", "member", ...rejection(approved)]]);
    const lead = local.asRole("project_manager"), [method, path, body] = rejection(approved);
    Object.assign(policy.approve, { specificMembers: true, userIds: [lead.userId] });
    const reply = await lead.fetch("/workspaces/" + local.workspaceId + path, { method, body: JSON.stringify(body) });
    assert.deepEqual([reply.status, (await reply.json()).parameter], [501, "seed.policies"]);
});

test("a policy and the list of policies show each role what Clockify shows it", async () => {
    for (const options of [{}, { addon: true }]) {
        // The workspace has ten people and three groups, and the policy for everyone lists them all. The recorder replaced their IDs. Java 21 chose an ID
        // with the place of the real one for each of the six others too. Here the ten stand in the order of the list of people (context.idBuckets), and
        // Java's own HashSet gives the six others the places that they have in `others`.
        const id = end => end.padStart(24, "6a0000000000000000000000"), list = [id("160"), people.admin, id("1a6"), id("1b0"), people.member, people.team_manager, id("207"), id("20e"), people.owner, id("270")];
        const others = Object.fromEntries([["005", "207"], ["006", "160"], ["007", "270"], ["009", "1a6"], ["010", "20e"], ["012", "1b0"]].map(([recorded, end]) => [recorded.padStart(24, "0"), id(end)]));
        const { state, rows, same } = session("live-policy-readers", { ...options, others }), { userGroupIds } = rows[0].response;
        state.users.splice(0, Infinity, ...list.map((userId, index) => ({ name: "Another person", status: "ACTIVE", ...state.users.find(user => user.id === userId), id: userId, email: "person-" + index + "@example.invalid" })));
        state.groups.splice(0, Infinity, ...userGroupIds.map(id => ({ id, name: "Group " + id, userIds: [] })));
        state.policies.length = 0;
        // The policies hold everyone, one member and the owner. The last read of each role names a policy that does not exist.
        await same(...between(0, 22));
    }
});

test("the people of a policy and of a holiday come back in the order of a Java HashSet, whatever the order of the request", async () => {
    for (const options of [{}, { addon: true }]) {
        const { rows, state, users, same } = session("live-rare-days", options);
        state.policies.length = state.holidays.length = state.timeOffRequests.length = 0;
        state.memberProfiles.push(worksSeven(users));
        // Rows 10 and 11, and 13 and 14, send the same four people in two orders. The team manager and the member have the same place.
        assert.deepEqual([10, 11, 13, 14].map(row => rows[row].request.body.users.ids.map(id => Object.keys(users).find(role => users[role] === id)).join()),
            ["owner,admin,team_manager,member", "member,team_manager,admin,owner", "owner,admin,team_manager,member", "member,team_manager,admin,owner"]);
        await same(...between(10, 16));
    }
    // Printed by Java 21 for a HashSet with these IDs. A set for more than twelve people has 32 places, one for more than 24 has 64.
    const id = number => "6a" + number.toString(16).padStart(22, "0"), order = count => inSetOrder(Array.from({ length: count }, (_, index) => id(index + 1))).map(item => parseInt(item.slice(2), 16));
    assert.deepEqual(order(12), [9, 5, 6, 7, 8, 1, 10, 2, 11, 3, 12, 4]);
    assert.deepEqual(order(13), [9, 5, 6, 7, 8, 10, 11, 12, 13, 1, 2, 3, 4]);
    assert.deepEqual(order(25), [22, 23, 24, 25, 10, 11, 12, 13, 18, 19, 20, 21, 16, 17, 9, 5, 6, 7, 8, 14, 15, 1, 2, 3, 4]);
    assert.deepEqual(inSetOrder([id(2), id(1), id(2)]), [id(1), id(2)], "a set has nobody twice");
});

test("the list of policies has Clockify's filters, pages and refusals", async () => {
    for (const options of [{}, { addon: true }]) {
        const run = session("live-policies", options), { state, rows, same } = run, path = "/time-off/policies";
        state.policies.splice(0, Infinity, ...made(rows.slice(0, 2), "createTimeOffPolicy"));
        // The pages of rows 26 and 27 held policies that the workspace had before.
        await same(...between(2, 25), ...between(28, 32));
        await unanswered(run, [["query.page", "?page=-1"], ["query.page", "?page=1&page=2"], ["query.name", "?name="], ["query.page-size", "?page-size=0"],
            ["query.sort-column", "?sort-column=NAME"], ["query", "?status=ZZ&page=zz"]].map(([parameter, query]) => [parameter, "owner", "GET", path + query]));
    }
});

test("a policy is created, updated, archived and deleted with Clockify's replies and refusals for each role", async () => {
    for (const options of [{}, { addon: true }]) {
        const { state, rows, same } = session("live-policies", options);
        state.policies.splice(0, Infinity, ...made(rows.slice(0, 2), "createTimeOffPolicy"));
        // Row 52: an update leaves out a person that the workspace does not have. Rows 59 and 60: a create needs a time unit.
        await same(...between(33, 90));
    }
    // The project of the automatic entries stands in the policy too.
    const entries = session("live-time-off-entries");
    await entries.same(21, 22);
    const run = session("live-policies"), path = "/time-off/policies", { users, everyoneIncludingNew, ...complete } = run.rows[1].request.body;
    const create = (ids, name = "Other") => ["owner", "POST", path, { ...complete, name, users: { ...users, ids } }], [one, two] = [7, 8].map(digit => String(digit).repeat(24));
    // Two unknown users have no recorded order in the text. With a name that is taken there are two reasons to refuse.
    await unanswered(run, [["body.users.ids", ...create([one, two])], ["body", ...create([one], run.state.policies[0].name)], ["body.users.ids", ...create(["zz"])],
        ["body.users.ids", ...create([one]).with(3, { ...create([one])[3], everyoneIncludingNew: true })]]);
    // Rows 66 and 67: an unknown user alone, and one beside the member. No policy is made.
    for (const options of [{}, { addon: true }]) {
        const { state, same } = withAnswers(options);
        await same(66, 67);
        assert.equal(state.policies.length, 0);
    }
});

test("an update clears each field of a policy that it leaves out, and keeps the automatic time entries", async () => {
    const { rows, context: { plan, workspaceSettings: settings }, recordedAt: now } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/omissions-timeoff-owner.json", import.meta.url), "utf8"));
    const workspaceId = "000000000000000000000001", id = last => String(last).padStart(24, "0"), local = createClockifyEmulator({ workspaceId, plan, settings, now, rateLimit: false }), { state } = local;
    state.projects.push({ ...state.projects[0], id: id(2) });
    state.tasks.push({ ...state.tasks[0], id: id(3), projectId: id(2) });
    state.groups.push({ id: id(4), workspaceId, name: "Group", userIds: [] });
    state.users.push(...[5, 6].map(last => ({ ...state.users[0], id: id(last), roles: [] })));
    const send = async (method, path, body) => {
        const reply = await local.fetch(path, { method, ...(body && { body: JSON.stringify(body) }) });
        return { status: reply.status, body: await reply.json() };
    };
    // Row 3 makes the policy. Then each field has a read, an update without it, a read and an update with it.
    for (const index of between(3, 80)) {
        const { method, request: { path, body }, status, response, case: name } = rows[index], reply = await send(method, path, body);
        if (index === 3) state.policies.at(-1).id = reply.body.id = response.id;
        // The recording keeps some fields of each reply. The order of the people comes from their real IDs, and row 18 has all people of its workspace.
        const kept = item => Object.fromEntries(Object.keys(response).filter(key => index !== 18 || !key.endsWith("Ids"))
            .map(key => [key, key.endsWith("Ids") ? item[key]?.toSorted() : item[key]]));
        assert.deepEqual([reply.status, kept(reply.body)], [status, kept(response)], index + " " + name);
    }
    // No recording sends null for a policy that has the field.
    const { path, body } = rows[66].request, { status, body: { parameter } } = await send("PUT", path, { ...body, automaticTimeEntryCreation: null });
    assert.deepEqual([status, parameter], [501, "body.automaticTimeEntryCreation"]);
});

test("a new policy takes its people from a filter without a status when all of them are active", async () => {
    const [{ request: { path, body }, status, response }] = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/reads-effect-e3-admin.json", import.meta.url), "utf8")).rows;
    const { workspaceId } = response, local = createClockifyEmulator({ workspaceId }), { state } = local, admin = local.asRole("admin"), byId = list => list.toSorted();
    state.users.push(...body.users.ids.map(id => ({ ...state.users[0], id, roles: [], memberships: [{ userId: id, targetId: workspaceId, membershipType: "WORKSPACE", membershipStatus: "ACTIVE" }] })));
    const create = async more => {
        const reply = await admin.fetch(path, { method: "POST", body: JSON.stringify({ ...body, ...more }) });
        return [reply.status, await reply.json()];
    };
    // The recorder replaced the name and the IDs, and the order comes from the real IDs.
    const [made, policy] = await create();
    assert.deepEqual([made, { ...policy, userIds: byId(policy.userIds) }], [status, { ...response, id: policy.id, userIds: byId(response.userIds) }]);
    // No recording leaves the status out for a policy for everyone, for a group, or for a person who is not active.
    const unknown = async more => { const [refused, { parameter }] = await create({ name: "Other", ...more }); return [refused, parameter]; };
    state.groups.push({ id: "9".repeat(24), workspaceId, name: "Group", userIds: [] });
    assert.deepEqual(await unknown({ everyoneIncludingNew: true }), [501, "body.users.status"]);
    assert.deepEqual(await unknown({ userGroups: { contains: "CONTAINS", ids: ["9".repeat(24)] } }), [501, "body.userGroups.status"]);
    state.users.at(-1).memberships[0].membershipStatus = "INACTIVE";
    assert.deepEqual(await unknown(), [501, "body.users.status"]);
});

test("the lists of policies, holidays and balances sort names without regard to capital letters, and equal names by their age", async () => {
    for (const options of [{}, { addon: true }]) {
        const { same, earlier } = withAnswers(options);
        // alpha, ALPHA, Alpha, ALPHb, beta, Beta. The holidays of one period stand by their age alone (row 24).
        await same(...between(10, 24));
        earlier();
        await same(...between(25, 31));
    }
    const run = withAnswers(), { state, rows, users, local } = run, [policy, holiday] = [10, 16].map(row => rows[row].response), id = index => String(index).repeat(24);
    // The code of the letter puts the second name first, the alphabet the first one.
    const names = ["\u010ca\u010dak", "Zagreb"], person = "/time-off/balance/user/" + users.member, named = item => names.map((name, index) => ({ ...item, id: id(index + 1), name }));
    Object.assign(state, { policies: named(policy), holidays: named(holiday) });
    await unanswered(run, [["seed.policies", "owner", "GET", "/time-off/policies"], ["seed.policies", "member", "GET", person], ["seed.holidays", "owner", "GET", "/holidays"]]);
    state.users.find(user => user.id === users.owner).name = names[0];
    state.users.find(user => user.id === users.member).name = names[1];
    await unanswered(run, [["seed.users", "owner", "GET", "/time-off/balance/policy/" + id(1)]]);
    // Both orders put a lower case letter where its capital letter stands.
    Object.assign(state.users.find(user => user.id === users.owner), { name: "bo" });
    Object.assign(state.users.find(user => user.id === users.member), { name: "Cy" });
    const { body } = await run.send({ role: "owner", method: "GET", request: { path: "/workspaces/" + local.workspaceId + "/time-off/balance/policy/" + id(1) } });
    assert.deepEqual(body.balances.map(({ userName }) => userName).filter(name => name.length === 2), ["bo", "Cy"]);
});

test("a policy keeps its unit, and a list has the active policies by name, then the archived ones", async () => {
    const run = session("live-policy-writes"), { state, rows, same, send, local } = run, path = "/time-off/policies";
    state.policies.length = 0;
    // Row 32 lists the second policy first. Rows 33 to 36 are creates with a wrong unit.
    await same(...between(10, 36));
    const { timeUnit: _, ...complete } = rows[35].request.body;
    await unanswered(run, [["body.timeUnit", "owner", "POST", path, { ...complete, timeUnit: 5 }], ["body", "owner", "POST", path, { ...complete, timeUnit: "days", name: state.policies[0].name }]]);
    const cassette = "capabilities-sweep-targets-time-off-20261214050522978.json";
    const { response: listed } = JSON.parse(readFileSync(new URL("../../spec/evidence/cassettes/elevation/" + cassette, import.meta.url), "utf8")).rows[67];
    assert.deepEqual(listed.map(({ archived }) => archived), [...Array(8).fill(false), ...Array(4).fill(true)]);
    state.policies.splice(0, Infinity, ...listed.toSorted((a, b) => a.id < b.id ? -1 : 1));
    const { body } = await send({ role: "owner", method: "GET", request: { path: "/workspaces/" + local.workspaceId + path, query: { status: "ALL", "page-size": 200 } } });
    assert.deepEqual(body.map(({ name }) => name), listed.map(({ name }) => name));
});

test("a holiday needs default entities in its part for automatic time entries, also when the part is off", async () => {
    for (const options of [{}, { addon: true }]) {
        const run = session("live-holiday-parts", options), { rows, same } = run;
        await same(...between(0, 10));
        // A new holiday of a caller who may not make one: Clockify checks the role or the part first. The reply says true or false, and
        // no recording sends that back.
        const { path, body } = rows[1].request, unknown = async (role, part) => {
            const { status, body: { parameter } } = await run.send({ role, method: "POST", request: { path, body: { ...body, automaticTimeEntryCreation: part } } });
            return [status, parameter];
        };
        assert.deepEqual(await unknown("member", { enabled: false }), [501, "body.automaticTimeEntryCreation.defaultEntities"]);
        assert.deepEqual(await unknown("owner", "yes"), [501, "body.automaticTimeEntryCreation"]);
        // A part that is true or false, and a part without a project.
        await session("live-time-off-more", options).same(...between(76, 79));
    }
});

test("a holiday is made, changed and deleted with Clockify's replies and refusals for each role", async () => {
    for (const options of [{}, { addon: true }]) {
        const { state, rows, users, same } = session("live-holidays", options);
        state.holidays.length = 0;
        state.groups.push({ ...rows[1].response, userIds: [users.team_manager] });
        // Row 11: February 29 of a yearly holiday. Row 30: the body {} lacks a name and a date, and Clockify names the one or the other.
        await same(...between(2, 29));
        await same(...between(72, 93), ...between(95, 111));
        // The same name in other letters is another name.
        await session("live-small-refusals", options).same(...between(23, 28));
    }
    const run = session("live-holidays"), { state, rows } = run, { path, body } = rows[2].request, holidays = path.slice(path.indexOf("/holidays"));
    state.holidays = [rows[2].response];
    const own = holidays + "/" + rows[2].response.id, dates = (startDate, endDate) => ({ ...body, name: "Other", datePeriod: { startDate, endDate } });
    await unanswered(run, [
        ["body.datePeriod", "owner", "POST", holidays, dates("2099-02-27", "2099-02-30")], ["body.datePeriod", "owner", "POST", holidays, { ...body, datePeriod: {} }],
        ["body.datePeriod", "owner", "PUT", own, dates("2099-02-30", "2099-02-30")], ["body.datePeriod", "owner", "PUT", own, { ...dates("2099-02-27", "2099-02-26"), occursAnnually: true }], ["body.datePeriod", "member", "POST", holidays, dates("zz", "zz")],
        ["path.holidayId", "member", "PUT", holidays + "/zz", body], ["path.holidayId", "member", "DELETE", holidays + "/zz"],
        ["body.automaticTimeEntryCreation", "owner", "PUT", own, { ...body, automaticTimeEntryCreation: false }],
        // Two reasons to refuse, and no recording that shows which one Clockify names.
        ["body", "owner", "POST", holidays, { ...body, users: undefined }], ["body", "owner", "PUT", holidays + "/" + "7".repeat(24), { ...body, users: undefined }],
    ]);
});

test("a request for another person takes a time with an offset, and an incomplete time or a time in the dates of a holiday is refused", async () => {
    for (const options of [{}, { addon: true }]) {
        const { state, rows, users, same } = session("live-more-time-forms", options);
        for (const table of [state.policies, state.timeOffRequests, state.holidays]) table.length = 0;
        state.users.find(({ id }) => id === users.owner).name = rows[295].response.requesterUserName;
        await same(...between(294, 313));
    }
});

test("the lists of holidays have Clockify's order, years, people and refusals for each role", async () => {
    // Clockify made these holidays within a few seconds. The list of one person shows the order of their real IDs, and the recorder numbered them otherwise.
    const { rows: numbered } = session("live-holidays"), inOrder = [...numbered[32].response, numbered[33].response.at(-1)];
    const others = Object.fromEntries(inOrder.map(({ id }, place) => [id, "5" + String(place).padStart(23, "0")]));
    for (const options of [{ others }, { others, addon: true }]) {
        const { state, rows, users, same } = session("live-holidays", options), [everything, ofMember, ofLead] = [31, 32, 33].map(row => rows[row].response);
        state.groups.push({ ...rows[1].response, userIds: [users.team_manager] });
        state.holidays = [...ofMember, ofLead.at(-1)];
        assert.deepEqual(new Set(state.holidays), new Set(everything));
        await same(...between(31, 71));
    }
    // One date: the names decide.
    const parts = session("live-holiday-parts");
    parts.state.holidays = parts.rows[11].response.toReversed();
    await parts.same(11);
});

test("a long list of holidays has Clockify's order, and the holidays of a person stand by their IDs", async () => {
    for (const options of [{}, { addon: true }]) {
        const { state, rows, send, same } = session("live-many-holidays", options);
        // The holiday that the workspace had before, with a stand-in for its name.
        state.holidays = [...rows[10].response];
        // The lists have 1, 14 to 19, 23, 29, 33 and 37 holidays, on three days.
        await same(...between(10, 57));
        // Clockify did not give the IDs in the order of creation. idRanks tells the place of each real ID, and it rises in both lists.
        for (const row of [rows[58], rows[59]]) {
            assert.deepEqual(row.idRanks, between(0, 35));
            const byId = row.response.map((holiday, place) => ({ ...holiday, id: String(place).padStart(24, "0") }));
            state.holidays = byId.toReversed();
            assert.deepEqual((await send(row)).body, byId);
        }
    }
    // Two holidays on each of 100 days, with names that go through the days forwards and then back. Clockify's sort changes its method there.
    const run = session("live-many-holidays"), [holiday] = run.rows[10].response;
    run.state.holidays = between(0, 199).map(place => {
        const day = new Date(Date.UTC(2098, 0, 1 + Math.min(place, 199 - place))).toISOString().slice(0, 10);
        return { ...holiday, id: String(place).padStart(24, "0"), name: String(place).padStart(3, "0"), datePeriod: { startDate: day, endDate: day } };
    });
    await unanswered(run, [["seed.holidays", "owner", "GET", "/holidays"]]);
});

test("the holidays in a period are found by the days in the time zone of the caller", async () => {
    const days = session("live-holiday-days");
    days.state.holidays = [days.rows[4].response];
    await days.same(...between(5, 84));
    // One holiday from 30 December to 2 January, each year.
    const details = session("live-time-off-details");
    details.state.holidays = [details.rows[108].response];
    await details.same(...between(109, 120));
    details.state.holidays = [details.rows[20].response, details.rows[108].response, details.rows[122].response.at(-1)];
    await details.same(...between(122, 128));
    // Bounds with an offset, with milliseconds and with nanoseconds.
    const forms = session("live-time-forms");
    forms.state.holidays = [forms.rows[71].response];
    await forms.same(...between(72, 81));
});

test("the offset of a bound counts before the day of a holiday is read, and a refusal has both times as they were sent", async () => {
    for (const options of [{}, { addon: true }]) {
        const run = session("live-offset-days", options);
        run.state.holidays = [run.rows[10].response];
        await run.same(...between(11, 34));
    }
    // The status is recorded, and not how the text has a part of a second that ends in 0.
    const { local, users } = session("live-offset-days");
    const turned = async start => {
        const reply = await local.fetch("/workspaces/" + local.workspaceId + "/holidays/in-period?" + new URLSearchParams({ "assigned-to": users.member, start, end: "2015-10-19T10:00:00Z" }));
        return [reply.status, (await reply.json()).code, reply.headers.get("X-Clockify-Emulator-Evidence")];
    };
    assert.deepEqual([await turned("2015-10-20T10:00:00.123Z"), await turned("2015-10-20T10:00:00.000Z")], [[400, 501, null], [400, 501, "inferred"]]);
});

test("a list of holidays that no recording shows gets a 501 that names what decides", async () => {
    const run = session("live-holidays"), person = "assigned-to=" + run.users.member, month = "start=2099-03-01T00:00:00Z&end=2099-03-31T23:59:59Z";
    await unanswered(run, [
        ["query.page", "?page=zz"], ["query.page-size", "?page-size=-1"], ["query.name", "?name=zz"], ["query.assigned-to", "?" + person + "&" + person],
        ["query.end", "/in-period?" + person + "&start=2099-03-01T00:00:00Z&end=2099-03-31T23:59:59"], ["query.page", "/in-period?page=1&" + person + "&" + month],
        // Two wrong values.
        ["query", "/in-period?assigned-to=zz&start=2099-03-01&end=2099-03-31"], ["query", "/in-period"],
    ].map(([parameter, query]) => [parameter, "owner", "GET", "/holidays" + query]));
});

/** The recorded policies with balances. The other three of the workspace hold everyone, and a fourth one holds the owner. */
function withBalances(options) {
    const run = session("live-balances", options), { state, rows, users } = run;
    const [yearly, ...others] = made(rows, "createTimeOffPolicy"), before = (index, userIds) => ({ ...yearly, id: String(index).repeat(24), name: "Before", userIds });
    state.policies.splice(0, Infinity, ...[1, 2, 3].map(index => before(index, Object.values(users))), before(4, [users.owner]), yearly, ...others);
    // No reply shows that the balances of a policy expire.
    state.policies.at(-1).hasExpiration = rows[3].request.body.hasExpiration;
    return run;
}

test("the balances of a policy and of a person have Clockify's order, pages and refusals for each role", async () => {
    // The updates of rows 8 to 29 add to a balance. Rows 36 to 50 are the other roles, rows 53 to 68 the pages, rows 69 to 88 the sorts.
    for (const options of [{}, { addon: true }]) await withBalances(options).same(...between(4, 88));
    const run = withBalances(), { local, rows, same } = run, [policy, person] = [31, 34].map(row => rows[row].request.path.split("/workspaces/" + local.workspaceId)[1]);
    for (const decisions of ["model", "recorded"]) {
        local.configure({ decisions });
        await same(32, 35, 42, 44, 47, 50);
        assert.match(local.requests.at(-1).source, /^spec\/evidence\/recordings\/[a-z-]+\.json#\/rows\/\d+$/);
    }
    await unanswered(run, [["query.sort-order", policy + "?sort=USED"], ["query.sort-order", person + "?sort-order=ASCENDING"], ["query.sort-order", policy + "?sort=USED&sort-order=ZZ"],
        ["query", policy + "?sort=ZZ&page-size=0"], ["query.name", policy + "?name=zz"], ["path.policyId", policy.slice(0, -24) + "zz"], ["path.userId", person.slice(0, -24) + "zz"],
    ].map(([parameter, path]) => [parameter, "owner", "GET", path]));
});

/**
 * A policy with a balance of 14 days for a team manager, for two people whom the manager manages, one of whom has left the workspace, and for
 * the owner. `manager` binds the caller again, which holds a copy of its roles.
 */
function withManagedPeople() {
    const run = session("live-balances"), { local, state, rows, users, senders } = run, member = state.users.find(({ id }) => id === users.member);
    const left = { ...structuredClone(member), id: "7".repeat(24), name: "Left" }, lead = state.users.find(({ id }) => id === users.team_manager);
    left.memberships.find(({ membershipType }) => membershipType === "WORKSPACE").membershipStatus = "INACTIVE";
    state.users.push(left);
    const policy = { ...made(rows, "createTimeOffPolicy")[0], userIds: [member.id, lead.id, users.owner, left.id] };
    state.policies.splice(0, Infinity, policy);
    state.balanceAssignments.splice(0, Infinity, ...policy.userIds.map((userId, index) => ({ id: String(index + 1).repeat(24), workspaceId: local.workspaceId,
        policyId: policy.id, userId, balance: 14, accrued: 14, dateRange: null })));
    lead.roles = [{ role: "TEAM_MANAGER", entities: [{ id: member.id }, { id: left.id }] }];
    senders.team_manager = local.asUser(lead.id, { settings: local.settings });
    return { ...run, policy, member, lead, left };
}

test("a team manager also reads the balances of the managed people in a policy that holds the manager", async () => {
    const recorded = (name, row) => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/reads-role-team-manager-" + name + ".json", import.meta.url), "utf8")).rows[row];
    const { local, state, policy, member, lead, send } = withManagedPeople(), { status, headers, response } = recorded("nulls", 38), [managed, own] = response.balances;
    // The recording masks the names, so one name stands for all of them here. The people stand in the order of the policy then.
    for (const row of [policy, member, lead]) row.name = "Masked";
    for (const [userId, { used }] of [[member.id, managed], [lead.id, own]]) state.timeOffRequests.push({ policyId: policy.id, userId, balanceDiff: used, status: { statusType: "APPROVED" } });
    const read = query => send({ role: "team_manager", method: "GET", request: { path: "/workspaces/" + local.workspaceId + "/time-off/balance/policy/" + policy.id, query } });
    const { body, ...reply } = await read();
    assert.deepEqual(reply, { status, lastPage: headers["last-page"] });
    assert.deepEqual(body, { count: response.count, balances: [[managed, member], [own, lead]].map(([row, { id: userId }], place) =>
        ({ ...row, id: body.balances[place].id, policyId: policy.id, userId, policyName: "Masked", userName: "Masked" })) });
    assert.equal(local.requests.at(-1).source, "spec/evidence/recordings/reads-role-team-manager-nulls.json#/rows/38");
    // The same list in pages of one row: the second page is the last one.
    for (const [index, person] of [[49, member], [50, lead]]) {
        const { request: { query }, headers: { "last-page": lastPage } } = recorded("paging", index), page = await read(query);
        assert.deepEqual([page.lastPage, page.body.count, page.body.balances.map(row => row.userId)], [lastPage, 2, [person.id]], String(index));
    }
});

test("what a team manager reads of one managed person has the mark of an inferred body", async () => {
    const { local, policy, member, lead, senders } = withManagedPeople(), sweeps = "spec/evidence/cassettes/elevation/capabilities-sweep-";
    const read = async (person, path) => {
        const reply = await senders.team_manager.fetch("/workspaces/" + local.workspaceId + "/time-off/balance" + path.replace("{userId}", person.id)), body = await reply.json();
        return [reply.status, reply.headers.get("X-Clockify-Emulator-Evidence"), (body.balances ?? body).map(row => [row.userId, row.balance])];
    };
    for (const [path, row] of [["/user/{userId}", 67], ["/assignment/user/{userId}/policy/" + policy.id, 409]]) {
        assert.deepEqual(await read(lead, path), [200, null, [[lead.id, 14]]]);
        assert.deepEqual(await read(member, path), [200, "inferred", [[member.id, 14]]]);
        const { source } = local.requests.at(-1), [file, index] = source.split("#/rows/");
        assert.equal(source, sweeps + "project-creation-domains-20261216050220303.json#/rows/" + row);
        const shown = JSON.parse(readFileSync(new URL("../../" + file, import.meta.url), "utf8")).rows[index];
        assert.deepEqual([shown.role, shown.status, shown.entity.subject], ["team_manager", 200, "other"]);
    }
    // A seeded role without the list of its people: the own balance alone, as live-balances.json row 41 has it for a manager of nobody.
    const plain = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false }), alone = plain.asRole("team_manager");
    const own = await alone.fetch("/workspaces/" + plain.workspaceId + "/time-off/balance/policy/" + plain.state.policies[0].id);
    assert.deepEqual([own.status, own.headers.get("X-Clockify-Emulator-Evidence"), (await own.json()).balances.map(row => row.userId)], [200, "inferred", [alone.userId]]);
    // capabilities-sweep-team-manager-project-manager-reference-20261216003331358.json row 610: a caller who is a project manager too.
    const twin = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false }), { userId } = twin.asRole("team_manager+project_manager"), other = twin.fixtures.otherUserId;
    twin.state.users.find(({ id }) => id === userId).roles.find(({ role }) => role === "TEAM_MANAGER").entities = [{ id: other }];
    const reply = await twin.asUser(userId, { settings: twin.settings }).fetch("/workspaces/" + twin.workspaceId + "/time-off/balance/user/" + other);
    assert.deepEqual([reply.status, reply.headers.get("X-Clockify-Emulator-Evidence"), (await reply.json()).balances.map(row => row.userId)], [200, "inferred", [other]]);
});

test("a policy of the twin has each field that Clockify returns, so the helper for an update takes it", async () => {
    // The first row makes a policy with four fields, and its reply has all of them.
    const { rows: [{ request: { body }, response }] } = session("live-policy-readers"), id = "8".repeat(24), workspaceId = "000000000000000000000001";
    const seeded = { id, workspaceId, archived: false, ...body }, twin = policy => createClockifyEmulator({ workspaceId, plan: "ENTERPRISE", rateLimit: false, ...(policy && { seed: { policies: [policy] } }) });
    const local = twin(seeded), other = twin(), send = async (to, method, path = "", sent) => {
        const reply = await to.fetch("/workspaces/" + workspaceId + "/time-off/policies" + path, { method, ...(sent && { body: JSON.stringify(sent) }) });
        return [reply.status, await reply.json()];
    };
    const [, created] = await send(other, "POST", "", body), standard = other.state.policies[0];
    for (const [to, policy] of [[local, seeded], [other, created], [other, standard]]) {
        const [status, read] = await send(to, "GET", "/" + policy.id), [, listed] = await send(to, "GET");
        assert.deepEqual([status, Object.keys(read).toSorted()], [200, Object.keys(response).toSorted()]);
        assert.deepEqual(listed.find(item => item.id === policy.id), read);
        if (policy !== standard) assert.deepEqual(read, { ...response, id: policy.id, userIds: read.userIds, userGroupIds: read.userGroupIds });
        assert.equal((await send(to, "PUT", "/" + policy.id, timeOffPolicyUpdate.body(read, { hasExpiration: false })))[0], 200);
    }
    // A field without such a value: the read of one policy says what is missing. The list has the policy without it, and says that its body is inferred.
    const { approve: _, ...partial } = seeded, broken = twin(partial), [status, { reason }] = await send(broken, "GET", "/" + id);
    assert.deepEqual([status, reason], [501, "The seeded policy has no field approve, which Clockify always returns."]);
    // live-policy-readers.json row 18: who does not administer reads approve as null.
    const reader = await broken.asRole("member").fetch("/workspaces/" + workspaceId + "/time-off/policies/" + id);
    assert.deepEqual([reader.status, (await reader.json()).approve], [200, null]);
    for (const [to, mark, whole] of [[broken, "inferred", false], [local, null, true]]) {
        const list = await to.fetch("/workspaces/" + workspaceId + "/time-off/policies"), listed = (await list.json()).find(item => item.id === id);
        assert.deepEqual([list.status, list.headers.get("X-Clockify-Emulator-Evidence"), Object.hasOwn(listed, "approve")], [200, mark, whole]);
    }
});

test("a policy that holds a managed person and not the team manager gets a 501, the list leaves it out, and one without a managed person is refused as recorded", async () => {
    const run = withManagedPeople(), { state, policy, member, left, users, senders, local } = run;
    const read = async path => {
        const reply = await senders.team_manager.fetch("/workspaces/" + local.workspaceId + "/time-off" + path);
        return [reply.status, await reply.json()];
    };
    const listed = async () => {
        const reply = await senders.team_manager.fetch("/workspaces/" + local.workspaceId + "/time-off/policies");
        return [reply.status, reply.headers.get("X-Clockify-Emulator-Evidence"), (await reply.json()).map(({ id }) => id).toSorted()];
    };
    const balances = "/balance/policy/" + policy.id, one = "/policies/" + policy.id, refused = [403, { code: 501, message: "Access Denied" }];
    for (const person of [member, left]) {
        policy.userIds = [users.owner, person.id];
        await unanswered(run, [balances, one].map(path => ["path.policyId", "team_manager", "GET", "/time-off" + path]));
        assert.deepEqual(await listed(), [200, "inferred", []]);
    }
    // A policy that the manager reads anyway does not need the answer, and neither does another policy in the request of one.
    state.policies.push({ ...policy, id: "8".repeat(24), name: "Own", userIds: [users.team_manager] });
    assert.equal((await read("/policies/" + "8".repeat(24)))[0], 200);
    policy.approve = { ...policy.approve, teamManagers: true };
    assert.deepEqual(await listed(), [200, null, [policy.id, "8".repeat(24)].toSorted()]);
    policy.approve = { ...policy.approve, teamManagers: false };
    // live-balances.json row 42 and live-policy-readers.json row 14.
    policy.userIds = [users.owner, users.admin];
    assert.deepEqual([await read(balances), await read(one)], [refused, refused]);
    assert.deepEqual(await listed(), [200, null, ["8".repeat(24)]]);
    // The same refusal for a seeded role that does not list the people of the manager. The policy may hold one of them, so the replies have the mark.
    const twin = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false }), caller = twin.asRole("team_manager"), [everyone] = twin.state.policies;
    const owners = { ...everyone, id: policy.id, everyoneIncludingNew: false, userIds: [twin.userId], approve: policy.approve };
    twin.state.policies.push(owners);
    const replies = async (as = caller) => {
        const [list, ...others] = await Promise.all(["/policies", "/policies/" + owners.id, "/balance/policy/" + owners.id].map(path => as.fetch("/workspaces/" + twin.workspaceId + "/time-off" + path)));
        assert.deepEqual([(await list.json()).map(({ id }) => id), ...await Promise.all(others.map(async reply => [reply.status, await reply.json()]))], [[everyone.id], refused, refused]);
        return [list, ...others].map(({ headers }) => headers.get("X-Clockify-Emulator-Evidence"));
    };
    assert.deepEqual(await replies(), ["inferred", "inferred", "inferred"]);
    // A policy without people holds none of them, and a role with an empty list says that the manager manages nobody.
    owners.userIds = [];
    assert.deepEqual(await replies(), [null, null, null]);
    owners.userIds = [twin.userId];
    twin.state.users.find(({ id }) => id === caller.userId).roles.find(({ role }) => role === "TEAM_MANAGER").entities = [];
    assert.deepEqual(await replies(twin.asUser(caller.userId, { settings: twin.settings })), [null, null, null]);
});

test("an archived policy keeps its balances, and a new value and a grant still count", async () => {
    for (const options of [{}, { addon: true }]) {
        const { same, earlier } = withAnswers(options);
        await same(...between(10, 15));
        earlier();
        // Rows 33 to 37 archive the policy and read it, rows 38 to 43 add 2 and 2 to its 3. An add-on may not grant a balance (row 39).
        await same(...between(25, options.addon ? 38 : 43));
    }
});

test("a policy whose balances expire gives a person one assignment for each period, and both balances show the sum", async () => {
    const run = withAnswers(), { local, state, rows, users, same, earlier } = run;
    await same(...between(10, 15));
    earlier();
    await same(...between(25, 43));
    // Rows 46 and 47: the same period again. Rows 48 and 50: another period and a single day. Rows 56 to 60: a new value counts from today for a year.
    await same(...between(44, 60));
    const grants = "/time-off/balance/assignment", { body } = rows[48].request, { policyId } = body, [last, , , day] = rows[60].response.map(({ id }) => id);
    const policy = "/time-off/balance/policy/" + policyId, own = "/user/" + users.member + "/policy/" + policyId, add = (value, userIds = [users.member]) => ({ userIds, value });
    await unanswered(run, [
        ["body.value", "owner", "PATCH", policy, add(-1)], ["body.value", "owner", "PATCH", policy, add(0)],
        // The owner is in Belgrade, where the days begin at another time.
        ["body.userIds", "owner", "PATCH", policy, add(1, [users.owner])],
    ]);
    // One period for two assignments, and more than one assignment holds. The dates of an update are those of the owner, who is in UTC here.
    const { settings } = state.users.find(user => user.id === users.owner), { timeZone } = settings;
    settings.timeZone = "Etc/UTC";
    await unanswered(run, [["body.dateRange", "owner", "PUT", [grants, day].join("/") + own, { dateRange: body.dateRange }],
        ["body.balanceChange", "owner", "PUT", [grants, last].join("/") + own, { balanceChange: -9, dateRange: { start: "2028-01-01", end: "2028-06-29" } }]]);
    settings.timeZone = timeZone;
    // Two periods that end on one day have no recorded order.
    const { path } = rows[45].request, granted = await run.send({ role: "owner", method: "POST", request: { path, body: { ...body, dateRange: { start: "2028-02-01", end: "2028-06-30" } } } });
    assert.equal(granted.status, 201);
    await unanswered(run, [["seed.balanceAssignments", "owner", "GET", grants + own]]);
    // At 23:16 UTC it is the next day in Belgrade, where the caller is. On 29 February the next year has no such day.
    await local.advance(11 * 3_600_000);
    await unanswered(run, [["body.userIds", "owner", "PATCH", policy, add(1)]]);
    await local.advance(Date.parse("2028-02-29T12:00:00Z") - Date.parse("2026-12-22T23:16:00Z"));
    await unanswered(run, [["body.userIds", "owner", "PATCH", policy, add(1)]]);
    // No recording gives a person balances with and without dates.
    state.policies.find(({ id }) => id === policyId).hasExpiration = false;
    await unanswered(run, [["seed.policies", "owner", "PATCH", policy, add(1)], ["seed.policies", "owner", "POST", grants, { ...body, dateRange: undefined }]]);
});

test("a request takes its days from the balance whose dates hold it, and without negative balances no other balance helps", async () => {
    const run = session("live-balances-that-expire"), { local, state, rows, users, senders } = run;
    state.policies.splice(0, Infinity, ...earlierPolicies(rows[10].response, users.member));
    state.timeOffRequests.length = 0;
    // Grants of 1 day for 2028 and of 3 days for 2027, and requests of 2 days in 2027, 2028 and 2029: first with negative balances, then without.
    await run.same(...between(10, 57));
    const [negative, strict] = [10, 32].map(row => state.policies.find(({ id }) => id === rows[row].response.id)), requests = ({ id }) => "/time-off/policies/" + id + "/requests";
    const days = (start, count) => ({ timeOffPeriod: { period: { start, days: count } } }), [, first] = rows[29].response;
    const grant = "/time-off/balance/assignment/" + first.id + "/user/" + users.member + "/policy/" + negative.id;
    await unanswered(run, [
        // From a Friday in 2027 to a Monday in 2028, and 2 days where 1 is left and the policy allows a negative balance.
        ["body.timeOffPeriod", "member", "POST", requests(negative), days("2027-12-31", 4)], ["seed.policies", "member", "POST", requests(negative), days("2027-06-14", 2)],
        ["body.dateRange", "owner", "PUT", grant, { dateRange: { start: "2027-01-01", end: "2027-11-30" } }], ["seed.timeOffRequests", "owner", "DELETE", grant, { note: "zz" }],
    ]);
    negative.negativeBalance = { amount: 5, timeUnit: "DAYS", period: "YEAR", shouldReset: false };
    await unanswered(run, [["seed.policies", "member", "POST", requests(negative), days("2029-06-11", 1)]]);
    // Every recorded request was approved at once. What a waiting one leaves is inferred from the policies whose balances do not expire.
    strict.approve.requiresApproval = true;
    const fetched = async (role, path, body) => {
        const reply = await senders[role].fetch("/workspaces/" + local.workspaceId + path, body && { method: "POST", body: JSON.stringify(body) });
        assert.deepEqual([reply.status, reply.headers.get("X-Clockify-Emulator-Evidence")], [200, "inferred"], path);
        return reply.json();
    };
    const { status, balance } = await fetched("member", requests(strict), days("2027-06-14", 1));
    assert.deepEqual([status.statusType, balance], ["PENDING", 1]);
    const { balances: [shown] } = await fetched("owner", "/time-off/balance/policy/" + strict.id);
    assert.deepEqual([shown.balance, shown.negativeBalanceUsed, shown.used, shown.total], [1, 0, 3, 4]);
    assert.deepEqual((await fetched("owner", "/time-off/balance/assignment/user/" + users.member + "/policy/" + strict.id)).map(row => [row.balance, row.accrued]), [[1, 1], [0, 3]]);
    assert.deepEqual((await fetched("owner", "/time-off/requests", { users: [users.member] })).requests.map(row => row.balance), [1]);
    await local.advance(Date.parse("2028-06-01T12:00:00Z") - Date.parse("2026-12-22T14:00:00Z"));
    await unanswered(run, [["seed.balanceAssignments", "member", "POST", requests(strict), days("2028-06-05", 1)]]);
});

test("a balance is granted, changed and removed with Clockify's replies and refusals for each role", async () => {
    const run = withBalances(), { state, rows, users, same } = run, grants = "/time-off/balance/assignment";
    await same(...between(8, 178));
    const [limited, expiring] = [90, 124].map(row => rows[row].request.body), { id } = state.balanceAssignments.find(row => row.policyId === expiring.policyId);
    const other = { ...expiring, userIds: [users.admin] }, dates = (start, end) => ({ dateRange: { start, end } });
    const own = (item, assignment = item.id) => [grants, assignment, "user", item.userId, "policy", item.policyId].join("/"), held = { id, userId: users.member, policyId: expiring.policyId };
    await unanswered(run, [
        ["body.dateRange.end", "owner", "POST", grants, { ...other, ...dates("2027-01-01", "zz") }], ["body.balance", "owner", "POST", grants, { ...limited, balance: "2" }],
        // The owner is in another time zone than the others.
        ["body.dateRange", "owner", "POST", grants, { ...other, userIds: [users.owner] }], ["body.dateRange", "admin", "PUT", own(held), dates("2027-02-01", "2027-11-30")],
        ["body.dateRange", "owner", "PUT", own(held), { balanceChange: 1 }], ["body.balanceChange", "owner", "PUT", own(held), { balanceChange: -4, ...dates("2027-02-01", "2027-11-30") }],
        ["body.note", "member", "DELETE", own(held), {}], ["path.balanceAssignmentId", "member", "DELETE", own(held, "zz"), { note: "zz" }], ["body.note", "owner", "DELETE", own(held), { note: 5 }],
    ]);
    // The last day of the balance has passed.
    state.balanceAssignments.find(row => row.id === id).dateRange.end = "2026-12-01T22:59:59.999Z";
    await unanswered(run, [["seed.balanceAssignments", "owner", "GET", "/time-off/balance/policy/" + expiring.policyId]]);
});

test("a value below 0 lowers a balance to 0 at the least, and no list shows an assignment of 0", async () => {
    const run = session("live-balance-changes"), { state, rows, same } = run;
    // Three policies: one lets a balance go below 0, one does not, and one has a limit.
    await same(...between(10, 129));
    const { path, body: { userIds } } = rows[124].request, policyId = path.split("/").at(-1);
    const own = "/time-off/balance/assignment/" + state.balanceAssignments.find(row => row.policyId === policyId).id + "/user/" + userIds[0] + "/policy/" + policyId;
    await unanswered(run, [["path.balanceAssignmentId", "owner", "PUT", own, { balanceChange: 1 }], ["path.balanceAssignmentId", "owner", "DELETE", own, { note: "zz" }]]);
});

test("a value may take time that a request uses: the balance is 0 then, and the request stays", async () => {
    const { state, same } = session("live-used-balances");
    state.policies.length = 0;
    // Six policies in days: with and without a negative balance, and a pending or an approved request for one day.
    await same(...between(10, 108));
});

test("a balance assignment shows what the requests of its user leave of it", async () => {
    const run = withBalances(), { local, state, users, send } = run, [{ id: policyId }] = state.policies, userId = users.member;
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/reads-role-team-manager-nulls.json", import.meta.url), "utf8"));
    // The same person and policy: 2 of 14 days are used.
    const [recorded] = rows[27].response, { used } = rows[37].response.balances.find(row => row.policyId === recorded.policyId);
    state.balanceAssignments.splice(0, Infinity, { ...recorded, balance: recorded.accrued, userId, policyId });
    state.timeOffRequests.push({ id: "9".repeat(24), policyId, userId, balanceDiff: used, status: { statusType: "APPROVED" } });
    const path = "/time-off/balance/assignment/user/" + userId + "/policy/" + policyId;
    const { body } = await send({ role: "owner", method: "GET", request: { path: "/workspaces/" + local.workspaceId + path } });
    assert.deepEqual(body, [{ ...recorded, userId, policyId }]);
    state.balanceAssignments[0].dateRange = { start: "2027-01-01T00:00:00Z", end: "2027-12-31T23:59:59.999Z" };
    await unanswered(run, [["seed.timeOffRequests", "owner", "GET", path]]);
});

test("with time off switched off, each role gets Clockify's refusals, and the lists of holidays stay", async () => {
    const run = session("live-settings-time-off"), { local, state, rows, users, senders, same, send } = run;
    const switched = active => {
        local.configure({ settings: { ...local.settings, timeOff: { ...local.settings.timeOff, active } } });
        for (const role of ["admin", "team_manager", "member"]) senders[role] = local.asUser(users[role], { settings: local.settings });
    };
    state.policies.length = state.holidays.length = state.timeOffRequests.length = 0;
    switched(true);
    // Row 26: the balance is 0 after a grant of 2 to a person who asked for 5 days.
    await same(...between(10, 26));
    switched(false);
    // Clockify names any one of the missing fields of an empty create.
    const empty = [119, 121, 122, 128, 130, 131];
    for (const decisions of ["recorded", "model"]) {
        local.configure({ decisions });
        await same(...between(27, 133).filter(row => !empty.includes(row)));
        for (const row of empty) {
            const { status, body } = await send(rows[row]);
            assert.deepEqual([status, body.code], [rows[row].status, rows[row].response.code], row + " " + JSON.stringify(body));
        }
        await unanswered(run, [["body", "owner", "PUT", "/time-off/policies/" + state.policies[0].id, { ...rows[96].request.body, approve: null }],
            ["body", "owner", "POST", "/holidays", { ...rows[112].request.body, automaticTimeEntryCreation: true }]]);
    }
});
