import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { emulateAddon } from "../addon.mjs";
import { createClockifyEmulator } from "../emulator.mjs";
import { instant } from "../emulator-values.mjs";

// Time off, balances and holidays: the twin holds the workspace of a live recording and gets its requests. Whole replies are compared.

/**
 * The rows of a recording with the callers of the twin in place of the recorded ones, and a twin whose people have the recorded names.
 * `same` sends the request of each named row as its caller, and expects the recorded status, reply and Last-Page header. With `addon`
 * the requests of the owner have the installation token of an add-on.
 */
function session(file, { addon = false } = {}) {
    const run = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + file + ".json", import.meta.url), "utf8"));
    const { callers, timeZones, workspaceSettings: settings, plan } = run.context;
    const options = { workspaceId: "000000000000000000000001", plan, settings, now: run.recordedAt, rateLimit: false };
    const local = addon ? emulateAddon({ ...options, manifest: { key: "example.time-off", scopes: ["TIME_OFF_READ", "TIME_OFF_WRITE"] },
        developer: true, handler: () => new Response() }) : createClockifyEmulator(options);
    const senders = Object.fromEntries(Object.keys(callers).map(role => [role, role === "owner" ? local : local.asRole(role)]));
    let text = JSON.stringify(run.rows);
    for (const [role, id] of Object.entries(callers)) text = text.replaceAll(id, senders[role].userId);
    const rows = JSON.parse(text), users = Object.fromEntries(Object.entries(senders).map(([role, { userId }]) => [role, userId]));
    for (const [role, id] of Object.entries(users)) {
        const person = local.state.users.find(user => user.id === id), shown = rows.flatMap(({ response }) => response?.requests ?? response?.balances ?? response ?? [])
            .find(item => item?.userId === id && item.userName);
        person.settings = { ...person.settings, timeZone: timeZones[role] };
        if (shown) Object.assign(person, { name: shown.userName, email: shown.userEmail ?? person.email });
    }
    const lead = local.state.users.find(user => user.id === users.team_manager);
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
    async function same(...indexes) {
        for (const index of indexes) {
            const row = rows[index], reply = await send(row), at = [file, index, row.role, row.case].join(" ");
            // The twin makes the ID of a new record and reads its own clock. Both get the recorded values here, which the later rows use.
            const record = row.method !== "GET" && row.status < 300 && records().find(item => item.id === reply.body?.id);
            if (record) for (const item of [record, reply.body]) Object.assign(item, timed(item, row.response), row.method === "POST" && { id: row.response.id });
            assert.deepEqual([reply.status, reply.lastPage], [row.status, row.headers?.["last-page"] ?? null], at + " " + JSON.stringify(reply.body));
            // The recorder kept no text of one refusal.
            if (row.response?.message === "text") reply.body.message = "text";
            assert.deepEqual(reply.body, row.response, at);
        }
    }
    return { local, state: local.state, rows, users, same, send };
}
const made = (rows, operationId) => rows.filter(row => row.operationId === operationId && row.status < 300).map(({ response }) => response);
const between = (first, last) => Array.from({ length: last - first + 1 }, (_, index) => first + index);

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

test("a time-off request is sent, decided, listed and withdrawn with Clockify's replies for each role", async () => {
    for (const options of [{}, { addon: true }]) {
        const { state, rows, users, same } = session("live-time-off", options);
        state.policies.splice(0, Infinity, ...made(rows.slice(0, 6), "createTimeOffPolicy"));
        state.policies.at(-1).archived = true;
        state.timeOffRequests.length = 0;
        // live-member-profiles.json row 4: this member works 7 hours a day, and the half day of row 14 has 3.5.
        state.memberProfiles.push({ id: users.member, workCapacity: "PT7H" });
        await same(...between(7, 15));
        // Row 16 lasts from one day to the next. One row does not show how Clockify counts such hours.
        state.timeOffRequests.push(rows[16].response);
        await same(...between(17, 142));
    }
});

/** Checks that the twin has no answer for each of these requests, and names the parameter that decides. */
async function unanswered({ local, send }, cases) {
    for (const [parameter, role, method, path, sent] of cases) {
        const { status, body } = await send({ role, method, request: { path: "/workspaces/" + local.workspaceId + path, body: sent } });
        assert.deepEqual([status, body.parameter], [501, parameter], [role, path, JSON.stringify(sent), JSON.stringify(body)].join(" "));
    }
}

test("a time-off request, a decision or a withdrawal that no recording shows gets a 501 that names what decides", async () => {
    const run = session("live-time-off"), { state, rows, users } = run, period = "body.timeOffPeriod.period";
    const [days, hours, , , limited, archived] = made(rows.slice(0, 6), "createTimeOffPolicy").map(({ id }) => "/time-off/policies/" + id + "/requests");
    state.policies.splice(0, Infinity, ...made(rows.slice(0, 6), "createTimeOffPolicy"));
    state.policies.at(-1).archived = true;
    // 2027-06-18 is a Friday.
    const inDays = (start, more = {}, half = {}) => ({ timeOffPeriod: { period: { start, days: 1, ...more }, ...half } });
    const inHours = (start, end, more) => ({ timeOffPeriod: { period: { start: "2027-06-" + start, end: "2027-06-" + end, ...more } } });
    const first = { isHalfDay: true, halfDayPeriod: "FIRST_HALF" };
    state.holidays.push({ id: "1".repeat(24), name: "Closed", userIds: [], userGroupIds: [], everyoneIncludingNew: true, occursAnnually: true,
        datePeriod: { startDate: "2020-06-23", endDate: "2020-06-23" } });
    await unanswered(run, [
        ...["2", -1, 1.5, 400].map(count => [period + ".days", "member", "POST", days, inDays("2027-06-16", { days: count })]),
        [period + ".end", "member", "POST", days, inDays("2027-06-16", { end: "2027-06-16T23:59:59Z" })],
        [period, "member", "POST", days, inDays("2027-06-18", { days: 2 })], [period, "member", "POST", days, inDays("2027-06-19", { days: 3 })],
        ["seed.holidays", "member", "POST", days, inDays("2027-06-21", { days: 4 })], ["seed.holidays", "member", "POST", hours, inHours("23T08:00:00Z", "23T10:00:00Z")],
        ["body.timeOffPeriod.halfDayPeriod", "member", "POST", days, inDays("2027-06-16", {}, { ...first, halfDayPeriod: "SECOND_HALF" })],
        ["body.timeOffPeriod.halfDayPeriod", "member", "POST", days, inDays("2027-06-16", {}, { halfDayPeriod: "FIRST_HALF" })],
        ["body.timeOffPeriod.isHalfDay", "member", "POST", days, inDays("2027-06-16", {}, { isHalfDay: "yes" })],
        ["body.timeOffPeriod.halfDayHours", "member", "POST", days, inDays("2027-06-16", {}, { halfDayHours: {} })],
        [period + ".days", "member", "POST", days, inDays("2027-06-16", { days: 2 }, first)],
        ["seed.users", "owner", "POST", days, inDays("2027-06-16", {}, first)], ["seed.memberProfiles", "admin", "POST", days, inDays("2027-06-16", {}, first)],
        [period, "member", "POST", hours, inHours("16T08:00:00Z", "16T10:00:00Z", { days: 1 })], [period, "member", "POST", hours, inHours("16T08:00:00.000Z", "16T10:00:00.000Z")],
        [period, "member", "POST", hours, inHours("16T08:00:00Z", "17T10:00:00Z")], [period, "member", "POST", hours, inHours("16T10:00:00Z", "16T08:00:00Z")],
        [period, "member", "POST", hours, inHours("19T08:00:00Z", "19T10:00:00Z")], [period, "member", "POST", hours, inHours("16T08:00:00Z", "16T08:20:00Z")],
        // 22:00 to 01:00 in Belgrade, on one day in UTC.
        [period, "owner", "POST", hours, inHours("16T20:00:00Z", "16T23:00:00Z")],
        // Two reasons to refuse, and no recording that shows which one Clockify names.
        ["body", "member", "POST", archived, inDays("2027-06-19")], ["body", "member", "POST", limited, inDays("2027-06-14", { days: 5 }, first)],
        ["body.note", "member", "POST", days, { ...inDays("2027-06-16"), note: 5 }], ["body.timeOffPeriod", "member", "POST", days, { timeOffPeriod: { period: "2027-06-16" } }],
        ["path.policyId", "member", "POST", "/time-off/policies/zz/requests", inDays("2027-06-16")],
        ["path.userId", "team_manager", "POST", days.replace("/requests", "/users/" + users.team_manager + "/requests"), inDays("2027-06-16")],
    ]);
    // The clock stands at 2026-12-22. The time off of the first request has begun, and the second one has passed.
    const [now, passed] = [["2026-12-21T00:00:00Z", "2026-12-23T23:59:59Z"], ["2026-12-01T00:00:00Z", "2026-12-01T23:59:59Z"]].map(([start, end], index) => {
        const id = String(index + 1).repeat(24), status = { ...rows[7].response.status, statusType: "APPROVED" };
        state.timeOffRequests.push({ ...rows[10].response, id, status, timeOffPeriod: { ...rows[10].response.timeOffPeriod, period: { start, end } } });
        return days + "/" + id;
    });
    state.timeOffRequests.push({ ...rows[10].response, id: "3".repeat(24), status: { ...rows[7].response.status, statusType: "REJECTED" } });
    await unanswered(run, [["seed.timeOffRequests", "member", "DELETE", now], ["seed.timeOffRequests", "member", "DELETE", passed],
        ["seed.timeOffRequests", "owner", "PATCH", days + "/" + "3".repeat(24), { status: "REJECTED" }], ["body.note", "owner", "PATCH", now, { status: "REJECTED", note: 5 }],
        ["path.requestId", "member", "PATCH", days + "/zz", { status: "APPROVED" }]]);
    // live-time-off-entries.json row 71: the member is refused like a stranger when the past days made time entries.
    state.policies[0].automaticTimeEntryCreation = { enabled: true, defaultEntities: { projectId: null, taskId: null } };
    for (const [role, status] of [["member", 403], ["owner", 400]]) {
        assert.equal((await run.send({ role, method: "DELETE", request: { path: "/workspaces/" + run.local.workspaceId + passed } })).status, status);
    }
});

test("a policy and the list of policies show each role what Clockify shows it", async () => {
    for (const options of [{}, { addon: true }]) {
        const { state, rows, same } = session("live-policy-readers", options);
        state.policies.splice(0, Infinity, ...made(rows, "createTimeOffPolicy"));
        // The policies hold everyone, one member and the owner. The last read of each role names a policy that does not exist.
        await same(...between(3, 22));
    }
});

test("the list of policies has Clockify's filters, pages and refusals", async () => {
    for (const options of [{}, { addon: true }]) {
        const run = session("live-policies", options), { state, rows, same } = run, path = "/time-off/policies";
        state.policies.splice(0, Infinity, ...made(rows.slice(0, 2), "createTimeOffPolicy"));
        // The pages of rows 26 and 27 held policies that the workspace had before.
        await same(...between(2, 25), ...between(28, 32));
        await unanswered(run, [["query.page", "?page=-1"], ["query.page", "?page=1&page=2"], ["query.name", "?name="], ["query.page-size", "?page-size=0"],
            ["query.sort-column", "?sort-column=NAME"], ["query", "?status=ZZ&page=zz"]].map(([parameter, query]) => [parameter, "owner", "GET", path + query]));
        // No recorded workspace with an archived policy was asked for a list without a status.
        state.policies[0].archived = true;
        await unanswered(run, [["query.status", "owner", "GET", path]]);
        const names = async status => (await run.send({ role: "member", method: "GET", request: { path: "/workspaces/" + run.local.workspaceId + path, query: { status } } })).body.length;
        assert.deepEqual([await names("ALL"), await names("ARCHIVED"), await names("ACTIVE")], [2, 1, 1]);
    }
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
        assert.deepEqual(await unknown("owner", false), [501, "body.automaticTimeEntryCreation"]);
    }
});

test("the lists of holidays have Clockify's order, years, people and refusals for each role", async () => {
    for (const options of [{}, { addon: true }]) {
        const { state, rows, users, same } = session("live-holidays", options), [everything, ofMember, ofLead] = [31, 32, 33].map(row => rows[row].response);
        state.groups.push({ ...rows[1].response, userIds: [users.team_manager] });
        // Clockify made these holidays within a few seconds. The list of one person shows the order that its own IDs give them.
        state.holidays = [...ofMember, ofLead.at(-1)];
        assert.deepEqual(new Set(state.holidays), new Set(everything));
        await same(...between(31, 71));
    }
    // One date: the names decide.
    const parts = session("live-holiday-parts");
    parts.state.holidays = parts.rows[11].response.toReversed();
    await parts.same(11);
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
});

test("a list of holidays that no recording shows gets a 501 that names what decides", async () => {
    const run = session("live-holidays"), person = "assigned-to=" + run.users.member, month = "start=2099-03-01T00:00:00Z&end=2099-03-31T23:59:59Z";
    await unanswered(run, [
        ["query.page", "?page=zz"], ["query.page-size", "?page-size=-1"], ["query.name", "?name=zz"], ["query.assigned-to", "?" + person + "&" + person],
        ["query.start", "/in-period?" + person + "&start=2099-03-01T00:00:00%2B02:00&end=2099-03-31T23:59:59Z"],
        ["query.end", "/in-period?" + person + "&start=2099-03-01T00:00:00Z&end=2099-03-31T23:59:59"], ["query.page", "/in-period?page=1&" + person + "&" + month],
        // Two wrong values.
        ["query", "/in-period?assigned-to=zz&start=2099-03-01&end=2099-03-31"], ["query", "/in-period"],
    ].map(([parameter, query]) => [parameter, "owner", "GET", "/holidays" + query]));
});
