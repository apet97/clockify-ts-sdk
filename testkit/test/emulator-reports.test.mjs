// The behaviour of the report operations that report-surface.test.mjs cannot replay from a recording: page faults, delays, and
// what the twin says about a request or a seed that no recording covers. report-rules.test.mjs has one case for each rule.
import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { MOCK_ROLE_FIXTURES } from "../mock-clockify-server.mjs";

const project = "1".repeat(24), tag = "3".repeat(24);
const client = "6".repeat(24), internal = "7".repeat(24), other = MOCK_ROLE_FIXTURES.otherUserId;
const usd = (amount) => ({ amount, currency: "USD" });
const paid = {
    id: "8".repeat(24), description: "Paid", projectId: project, taskId: null, tagIds: [tag], billable: true,
    type: "REGULAR", isLocked: false, hourlyRate: usd(7200), costRate: usd(4800),
    timeInterval: { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:22:29Z", duration: "PT22M29S", timeZone: "America/Los_Angeles" },
};
const unpaid = {
    id: "9".repeat(24), userId: other, description: "Unpaid", projectId: internal, taskId: null, tagIds: null, billable: false,
    type: "REGULAR", isLocked: false, hourlyRate: usd(0), costRate: usd(4800),
    timeInterval: { start: "2026-12-02T10:00:00Z", end: "2026-12-02T10:30:01Z", duration: "PT30M1S", timeZone: "Europe/Belgrade" },
};

function seeded(options = {}, entries = [paid, unpaid]) {
    return createClockifyEmulator({ rateLimit: false, ...options, seed: {
        clients: [{ id: client, name: "Acme" }],
        projects: [{ id: project, name: "Billing", public: true, clientId: client },
            { id: internal, name: "Internal", public: true, clientId: null }],
        tags: [{ id: tag, name: "Follow-up" }], entries,
    } });
}

const everyone = { dateRangeStart: "2026-11-29T00:00:00.000Z", dateRangeEnd: "2026-12-05T23:59:59.999Z", timeZone: "UTC", amountShown: "HIDE_AMOUNT" };

async function report(local, changes = {}, status = 200, kind = status === 501 ? "unknown" : "observed") {
    const verb = ["summary", "weekly", "attendance"].find((name) => changes[name + "Filter"]) ?? "detailed";
    const response = await local.fetch("/workspaces/" + local.workspaceId + "/reports/" + verb, {
        method: "POST", body: JSON.stringify({ ...everyone, ...(verb === "detailed" && { detailedFilter: { page: 1, pageSize: 50 } }), ...changes }),
    });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    assert.equal(response.headers.get("X-Clockify-Emulator"), kind);
    return { page: response.headers.get("Last-Page"), body };
}

test("a report changes no entry, cites a recording of the caller's role, and honors page faults", async () => {
    const local = seeded(), before = structuredClone(local.state.entries), ids = ({ body }) => body.timeentries.map((row) => row._id);
    assert.deepEqual(ids(await report(local)), [unpaid.id, paid.id]);
    assert.deepEqual(local.state.entries, before);
    assert.match(local.requests.at(-1).source, /capabilities-sweep-member-rates-on-20261214044552030\.json#rows\/107$/);
    const second = { detailedFilter: { page: 2, pageSize: 1 } };
    assert.equal((await report(local, second)).page, "true");
    local.inject({ kind: "repeat-page", operation: "reports.detailed", page: 2, remaining: 1 });
    const repeated = await report(local, second, 200, "synthetic");
    assert.deepEqual([repeated.page, ids(repeated)], ["false", [unpaid.id]]);
    local.inject({ kind: "skip-page", operation: "reports.detailed", page: 1, remaining: 1 });
    const skipped = await report(local, {}, 200, "synthetic");
    assert.deepEqual([skipped.page, ids(skipped)], ["false", []]);
});

test("a report reads entries through the time entry visibility delay", async () => {
    const local = seeded({ visibilityDelayMs: { timeEntries: 2000 } }, []);
    const created = await local.fetch("/workspaces/" + local.workspaceId + "/time-entries", { method: "POST", body: JSON.stringify({
        start: "2026-12-01T12:34:00Z", end: "2026-12-01T12:35:00Z", description: "Late", billable: false,
    }) });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    assert.deepEqual((await report(local)).body, { totals: [null], timeentries: [] });
    await local.advance(2000);
    const { timeentries: [row] } = (await report(local)).body;
    assert.deepEqual([row._id, row.timeInterval.start, row.timeInterval.duration], [id, "2026-12-01T12:34:00Z", 60]);
});

test("a rate that only the person's record states counts in the reports, and a change of one rate keeps the other", async () => {
    const id = "a".repeat(24), workspaceId = "b".repeat(24), membership = { userId: id, targetId: workspaceId, membershipType: "WORKSPACE", membershipStatus: "ACTIVE" };
    const local = createClockifyEmulator({ rateLimit: false, userId: id, workspaceId, seed: { users: [{ id, name: "Paid", email: "paid@example.invalid", status: "ACTIVE",
        settings: { timeZone: "UTC" }, roles: [{ role: "WORKSPACE_OWN" }, { role: "WORKSPACE_ADMIN" }], memberships: [{ ...membership, hourlyRate: usd(1200), costRate: usd(300) }] }] } });
    const send = async (method, path, body) => {
        const response = await local.fetch("/workspaces/" + workspaceId + path, { method, ...(body && { body: JSON.stringify(body) }) });
        assert.ok(response.ok, path + " " + response.status);
        return response.json();
    };
    const amounts = async (date) => {
        await send("POST", "/time-entries", { start: date + "T08:00:00Z", end: date + "T10:00:00Z", billable: true });
        const { body: { timeentries } } = await report(local, { amountShown: "EARNED", dateRangeStart: date + "T00:00:00.000Z", dateRangeEnd: date + "T23:59:59.999Z" });
        return timeentries.map((row) => [row.earnedRate, row.earnedAmount, row.costRate, row.costAmount]);
    };
    assert.deepEqual(await amounts("2026-12-01"), [[1200, 2400, 300, 600]]);
    const changed = await send("PUT", "/users/" + id + "/cost-rate", { amount: 500 }), [person] = (await send("GET", "/users?memberships=WORKSPACE")).filter((row) => row.id === id);
    for (const { hourlyRate, costRate } of [changed.memberships.find((row) => row.userId === id), ...person.memberships]) assert.deepEqual([hourlyRate.amount, costRate.amount], [1200, 500]);
    assert.deepEqual(await amounts("2026-12-02"), [[1200, 2400, 500, 1000]]);
});

test("where no recording shows what a new rate does to an entry, the entry loses its rate and a report asks for it", async () => {
    const id = "a".repeat(24), workspaceId = "b".repeat(24), own = "c".repeat(24), member = (targetId, membershipType, hourlyRate) => ({ userId: id, targetId, membershipType, membershipStatus: "ACTIVE", hourlyRate });
    const entry = (number, day, projectId, rate, changes) => ({ ...paid, id: String(number).repeat(24), projectId, tagIds: [], hourlyRate: usd(rate), costRate: usd(0),
        timeInterval: { start: day + "T08:00:00Z", end: day + "T09:00:00Z" }, ...changes });
    const local = createClockifyEmulator({ rateLimit: false, now: "2026-12-03T12:00:00Z", userId: id, workspaceId, decisions: "model", seed: {
        users: [{ id, name: "Paid", email: "paid@example.invalid", status: "ACTIVE", settings: { timeZone: "UTC" }, roles: [{ role: "WORKSPACE_OWN" }, { role: "WORKSPACE_ADMIN" }],
            memberships: [member(workspaceId, "WORKSPACE", usd(1200))] }],
        projects: [{ id: project, name: "Billing", public: true, hourlyRate: usd(2000) }, { id: internal, name: "Internal", public: true },
            { id: own, name: "Own", public: true, memberships: [member(own, "PROJECT", usd(3000))] }],
        entries: [entry(1, "2026-12-03", internal, 1200), entry(2, "2026-12-02", internal, 1200), entry(4, "2026-12-03", project, 2000, { approved: true }), entry(5, "2026-12-02", own, 3000), entry(6, "2026-12-03", internal, 1200, { approved: true })] } });
    const send = async (method, path, body) => (await local.fetch("/workspaces/" + workspaceId + path, { method, ...(body && { body: JSON.stringify(body) }) })).json();
    await send("PUT", "/users/" + id + "/hourly-rate", { amount: 1500 });
    await send("PUT", "/users/" + id + "/cost-rate", { amount: 700 });
    await send("PUT", "/projects/" + project, { name: "Billing", hourlyRate: { amount: 2500 } });
    // The rate of the last entry came from the member of its project, so a new rate of the project does not touch it (live-rates-after-updates.json row 69).
    await send("PUT", "/projects/" + own + "/users/" + id + "/hourly-rate", { amount: 3500 });
    await send("PUT", "/projects/" + own, { name: "Own", hourlyRate: { amount: 100, since: "2026-12-01T00:00:00Z" } });
    const rates = [];
    for (const number of [1, 2, 4, 5, 6]) {
        const { hourlyRate, costRate } = await send("GET", "/time-entries/" + String(number).repeat(24));
        rates.push([hourlyRate?.amount, costRate?.amount]);
    }
    // An approved entry keeps the rate when that of its project changes (live-open-approved-week.json). Nobody recorded it for a rate of the person.
    assert.deepEqual(rates, [[1500, undefined], [1200, 0], [2000, undefined], [3000, 0], [undefined, undefined]]);
    const day = (date) => ({ amountShown: "EARNED", dateRangeStart: date + "T00:00:00.000Z", dateRangeEnd: date + "T23:59:59.999Z" });
    assert.match((await report(local, day("2026-12-03"), 501)).body.message, /needs an integer hourlyRate/);
    assert.equal((await report(local, day("2026-12-02"))).body.totals[0].totalAmount, 4200);
    // An update keeps the rate of an entry, whatever it is, until it changes the billable flag or the project (live-rates-after-updates.json rows 29 to 48).
    const after = [];
    for (const changes of [{ description: "Renamed" }, { billable: false }, { billable: true }]) {
        const path = "/time-entries/" + "1".repeat(24);
        await send("PUT", path, { start: "2026-12-03T08:00:00Z", end: "2026-12-03T09:00:00Z", projectId: internal, billable: true, ...changes });
        const { hourlyRate, costRate } = await send("GET", path);
        after.push([hourlyRate?.amount, costRate?.amount]);
    }
    assert.deepEqual(after, [[1500, undefined], [0, 700], [1500, 700]]);
});

test("a created entry takes zero or project USD rates, which write replies omit and members read as null", async () => {
    const path = local => "/workspaces/" + local.workspaceId + "/time-entries";
    async function rates(local, start, end, changes) {
        const created = await local.fetch(path(local), { method: "POST", body: JSON.stringify({ start, end, ...changes }) });
        assert.equal(created.status, 201);
        const reply = await created.json();
        assert.deepEqual([reply.hourlyRate, reply.costRate], [undefined, undefined]);
        const read = await (await local.fetch(path(local) + "/" + reply.id)).json();
        return [read.hourlyRate, read.costRate];
    }
    const local = seeded({}, []);
    Object.assign(local.state.projects.find(row => row.id === internal), { hourlyRate: usd(7200), costRate: usd(4800) });
    assert.deepEqual(await rates(local, "2026-12-01T09:00:00Z", "2026-12-01T10:00:00Z", { description: "Plain" }), [usd(0), usd(0)]);
    const internalWork = { description: "Internal", projectId: internal };
    assert.deepEqual(await rates(local, "2026-12-01T11:00:00Z", "2026-12-01T12:00:00Z", internalWork), [usd(0), usd(4800)]);
    const { totals: [total], timeentries } = (await report(local, { amountShown: "EARNED" })).body;
    assert.deepEqual(timeentries.map(row => [row.description, row.amount, row.costAmount]), [["Internal", 0, 4800], ["Plain", 0, 0]]);
    assert.equal(total.totalAmount, 0);
    local.workspace.hourlyRate = usd(5000);
    const unknown = { description: "Workspace rate" };
    assert.deepEqual(await rates(local, "2026-12-02T09:00:00Z", "2026-12-02T10:00:00Z", unknown), [undefined, undefined]);
    const member = seeded({ role: "member" }, []);
    assert.deepEqual(await rates(member, "2026-12-01T09:00:00Z", "2026-12-01T10:00:00Z", { description: "Own" }), [null, null]);
});

test("a report outside the recordings names the fact that is missing", async () => {
    const copy = (record, changes) => ({ ...record, id: "a".repeat(24), ...changes });
    const cases = [
        [{ userLocale: "en" }, [], /report field userLocale/],
        [{ exportType: "CSV" }, [], /exportType JSON/],
        [{ dateRangeType: "LAST_WEEK" }, [], /a preset replaces dateRangeStart and dateRangeEnd/],
        [{ projects: { ids: [project], contains: "CONTAINS", "": 1 } }, [], /"" key of the projects filter/],
        [{ customFields: [{ id: tag, type: "DROPDOWN", value: "A" }] }, [], /custom field filter/],
        [{ amountShown: "EARNED" }, [copy(unpaid, { hourlyRate: null })], /hourlyRate/],
        [{}, [copy(paid, { isLocked: true })], /locked/],
        [{}, [copy(paid, { projectId: "f".repeat(24) })], /project that the seed does not hold/],
        [{ attendanceFilter: { groups: ["DATE", "TASK"] } }, [], /one or two different ones of USER, DATE/],
        [{ attendanceFilter: { workFilters: [{ filtrationType: "LARGER_THAN", value: "1" }, { filtrationType: "SMALLER_THAN", value: "9" }] } }, [], /one comparison/],
    ];
    for (const [changes, extra, reason] of cases) {
        const { body } = await report(seeded({}, [paid, unpaid, ...extra]), changes, 501);
        assert.equal(body.code, "emulator_unknown");
        assert.match(body.message, reason);
    }
    const custom = seeded({ settings: { ...seeded().settings, round: { round: "Round to nearest", minutes: "7" } } });
    assert.match((await report(custom, { rounding: true }, 501)).body.message, /round/);
});

test("an attendance report counts its days in the time zone of the request, else in the one of the caller", async () => {
    const local = seeded({}, [{ ...paid, timeInterval: { ...paid.timeInterval, start: "2026-12-01T23:30:00Z", end: "2026-12-02T00:30:00Z", duration: "PT1H" } }]);
    local.state.users.find((user) => user.id === local.userId).settings.timeZone = "Europe/Belgrade";
    const worked = async (timeZone) => (await report(local, { attendanceFilter: {}, timeZone })).body.entities.filter((row) => row.totalDuration > 0)
        .map((row) => [row.date.slice(0, 10), row.totalDuration, row.zonedStart, row.zonedEnd]);
    const [utc, belgrade] = [["2026-12-01", 3600, "2026-12-01T23:30:00", "2026-12-02T00:30:00"], ["2026-12-02", 3600, "2026-12-02T00:30:00", "2026-12-02T01:30:00"]];
    // live-break-reports.json row 10: the same caller asks in UTC. report-surface-attendance-expenses-shared.json row 86: without timeZone.
    for (const [timeZone, expected] of [["UTC", utc], ["Europe/Belgrade", belgrade], [undefined, belgrade]]) assert.deepEqual(await worked(timeZone), [expected], timeZone);
});

test("a day off belongs to the days of its person, and a holiday to everyone, to its people or to its groups", async () => {
    // recorded-reports.test.mjs has every kind of day off that live-attendance-days.json records.
    const local = seeded(), { state, userId } = local, person = state.users.find((user) => user.id === other);
    person.settings = { ...person.settings, timeZone: "Europe/Belgrade" };
    state.timeOffRequests.push({ id: "b".repeat(24), userId: other, status: { statusType: "APPROVED" },
        timeOffPeriod: { period: { start: "2026-11-30T23:00:00Z", end: "2026-12-01T22:59:59Z" } } });
    const holiday = (id, date, whose) => ({ id: id.repeat(24), name: id, datePeriod: { startDate: date, endDate: date }, occursAnnually: false, ...whose });
    state.groups.push({ id: "c".repeat(24), name: "Holiday group", userIds: [other] });
    state.holidays.push(holiday("d", "2026-12-02", { userGroupIds: ["c".repeat(24)] }), holiday("e", "2026-12-03", { userIds: [userId] }), holiday("f", "2026-12-04", { everyoneIncludingNew: true }));
    const off = async (timeZone, id, dates) => (await report(local, { attendanceFilter: {}, timeZone, users: { ids: [id], contains: "CONTAINS" }, ...dates })).body.entities
        .filter((row) => row.timeOff).map((row) => [row.date.slice(8, 10), row.timeOff, row.capacity]).toReversed();
    assert.deepEqual(await off("Europe/Belgrade", other), [["01", 28800, 0], ["02", 28800, 0], ["04", 28800, 0]]);
    assert.deepEqual(await off("UTC", userId), [["03", 28800, 0], ["04", 28800, 0]]);
    // live-attendance-more.json rows 19 to 35: a whole day keeps the date of its person in every report, and hours stand on the day of the person who asks.
    const caller = state.users.find((user) => user.id === userId), next = { dateRangeStart: "2026-12-06T00:00:00.000Z", dateRangeEnd: "2026-12-12T23:59:59.999Z" };
    state.timeOffRequests.push({ id: "a".repeat(24), userId: other, status: { statusType: "APPROVED" }, timeUnit: "HOURS",
        timeOffPeriod: { period: { start: "2026-12-07T23:00:00Z", end: "2026-12-08T01:00:00Z" } } });
    for (const [asker, date] of [["UTC", "07"], ["Europe/Belgrade", "08"]]) for (const timeZone of ["UTC", "Europe/Belgrade", "America/New_York"]) {
        caller.settings = { ...caller.settings, timeZone: asker };
        assert.deepEqual(await off(timeZone, other), [["01", 28800, 0], ["02", 28800, 0], ["04", 28800, 0]], asker + " " + timeZone);
        assert.deepEqual(await off(timeZone, other, next), [[date, 7200, 21600]], asker + " " + timeZone);
    }
});
