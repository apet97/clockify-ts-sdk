// What Clockify's page and an add-on's own requests change together: the events of a write, and what the API shows after act().
import assert from "node:assert/strict";
import test from "node:test";

import { emulateAddon } from "../addon.mjs";

/** A twin without a rate limit that notes each delivery of these events, and `rest`, which returns the body of a request. */
function twin(events = [], options = {}) {
    const seen = [];
    const local = emulateAddon({ rateLimit: false, manifest: { key: "example.changes", scopes: [], webhooks: events.map(event => ({ event, path: "/hook" })) },
        async handler(request) {
            seen.push([request.headers.get("clockify-webhook-event-type"), await request.json()]);
            return new Response(null, { status: 200 });
        }, ...options });
    const answer = async (method, path, body) => {
        const response = await local.fetch("/workspaces/" + local.workspaceId + path, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : null };
    };
    const rest = async (method, path, body) => {
        const { status, body: shown } = await answer(method, path, body);
        assert.ok(status < 300, `${method} ${path} answered ${status} ${JSON.stringify(shown)}`);
        return shown;
    };
    return { local, seen, answer, rest };
}
const entry = (from, to) => ({ start: `2026-12-15T${from}:00Z`, end: `2026-12-15T${to}:00Z`, description: "x" });

test("a publication raises an event for each draft that it publishes, and for no other assignment", async () => {
    const { local, seen, rest } = twin(["ASSIGNMENT_PUBLISHED"]);
    const ana = local.userId, ben = local.asRole("member").userId, projectId = local.state.projects.find(row => !row.archived).id;
    const period = { start: "2027-01-04T00:00:00Z", end: "2027-01-05T00:00:00Z" }, own = { userFilter: { ids: [ana], contains: "CONTAINS", status: "ALL" } };
    const plan = async userId => (await rest("POST", "/scheduling/assignments/recurring", { ...period, projectId, userId, hoursPerDay: 2 }))[0].id;
    const publish = async body => {
        seen.length = 0;
        await rest("PUT", "/scheduling/assignments/publish", { ...period, ...body });
        return seen.map(([, { id }]) => id);
    };
    const first = await plan(ana), other = await plan(ben);
    assert.deepEqual(await publish(own), [first]);
    const second = await plan(ana);
    assert.deepEqual(await publish({ search: "nobody has this name" }), []);
    // Measured 2026-12-23 in the delivery log of Clockify: a second publication sends nothing for an assignment that is published already.
    assert.deepEqual(await publish(own), [second]);
    assert.deepEqual(await publish(), [other]);
    assert.deepEqual(await publish(), []);
    assert.deepEqual(local.unrecorded(), []);
});

test("the lists of changed records show both parts of an entry that a person split on the page", async () => {
    const { local, answer, rest } = twin([], { visibilityDelayMs: { timeEntries: 500 } });
    const { id } = await rest("POST", "/time-entries", entry("08:00", "10:00"));
    await local.advance(3_600_000);
    const time = shift => new Date(local.now() + shift).toISOString().replace(/\.\d+Z/, "Z"), window = `&start=${time(-60_000)}&end=${time(60_000)}`;
    const { record: [first, second] } = await local.act("timeEntries.split", { timeEntryId: id });
    const listed = async kind => (await rest("GET", `/entities/${kind}?type=TIME_ENTRY${window}`)).map(row => [row.id, row.timeInterval.start, row.timeInterval.end]);
    assert.deepEqual(await listed("updated"), [[id, "2026-12-15T08:00:00Z", "2026-12-15T09:00:00Z"]]);
    assert.deepEqual(await listed("created"), [[second.id, "2026-12-15T09:00:00Z", "2026-12-15T10:00:00Z"]]);
    // The reads that lag behind follow the split as they follow a request.
    await local.advance(500);
    for (const part of [first, second]) assert.equal((await rest("GET", "/time-entries/" + part.id)).timeInterval.end, part.timeInterval.end);

    await rest("DELETE", "/time-entries/" + id);
    await local.act("timeEntries.restore", { timeEntryId: id });
    const unknown = await answer("GET", `/entities/updated?type=TIME_ENTRY${window}`);
    assert.equal(unknown.status, 501);
    assert.match(unknown.body.reason, /restored/);
    assert.equal((await answer("GET", `/entities/updated?type=TAGS${window}`)).status, 200);
    await local.advance(500);
    assert.equal((await rest("GET", "/time-entries/" + id)).id, id);
});

test("a person who was invited on the page is a pending member in the lists of users", async () => {
    const { local, rest } = twin(["USERS_INVITED_TO_WORKSPACE"]);
    const people = async query => (await rest("GET", "/users?" + query)).map(({ id }) => id), before = await people("status=ACTIVE");
    const { record: [{ id }] } = await local.act("workspaces.addUser", { emails: ["new@example.com"] });
    assert.deepEqual(await people("status=PENDING"), [id]);
    assert.deepEqual(await people("status=ACTIVE"), before);
    assert.ok((await people("memberships=WORKSPACE")).includes(id));
    await local.act("workspaces.joinUser", { userId: id });
    assert.deepEqual((await people("status=ACTIVE")).toSorted(), [...before, id].toSorted());
});

test("an entry of a bulk deletion comes back like one that was deleted by itself", async () => {
    const { local, seen, rest } = twin(["TIME_ENTRY_RESTORED"]);
    const { id: one } = await rest("POST", "/time-entries", entry("08:00", "08:30")), { id: two } = await rest("POST", "/time-entries", entry("09:00", "09:30"));
    const listed = () => rest("GET", `/user/${local.userId}/time-entries`), before = await listed();
    await rest("DELETE", `/user/${local.userId}/time-entries?time-entry-ids=${one}&time-entry-ids=${two}`);
    for (const timeEntryId of [two, one]) await local.act("timeEntries.restore", { timeEntryId });
    assert.deepEqual(seen.map(([, { id }]) => id), [two, one]);
    assert.deepEqual(await listed(), before);
});

test("another period of a time-off request changes its days and the balance as a new request of that length does", async () => {
    const { local, seen, rest } = twin(["TIME_OFF_REQUEST_UPDATED"]), policy = local.state.policies[0];
    await rest("PATCH", "/time-off/balance/policy/" + policy.id, { userIds: [local.userId], value: 10, note: "" });
    const ask = (start, days) => rest("POST", `/time-off/policies/${policy.id}/requests`, { timeOffPeriod: { period: { start, days } }, note: "x" });
    const balance = async () => (await rest("GET", "/time-off/balance/policy/" + policy.id)).balances.find(({ userId }) => userId === local.userId);
    const { id } = await ask("2027-01-04", 2);
    const { record } = await local.act("timeOff.update", { requestId: id, period: { start: "2027-01-04T00:00:00Z", end: "2027-01-12T23:59:59Z" } });
    // Monday to the Tuesday of the next week: seven working days.
    assert.deepEqual([record.balanceDiff, record.balance, record.timeOffPeriod.period], [7, 3, { start: "2027-01-04T00:00:00Z", end: "2027-01-12T23:59:59Z" }]);
    assert.equal(seen[0][1].balanceDiff, 7);
    const { used, balance: left } = await balance();
    assert.deepEqual([used, left], [7, 3]);
    assert.ok(local.unrecorded().some(({ change, reason }) => change === "timeOff.update" && /number of days/.test(reason)));
    const move = async (period, requestId = id) => {
        const { record: { balanceDiff, timeOffPeriod } } = await local.act("timeOff.update", { requestId, period });
        return [balanceDiff, timeOffPeriod.period.start, timeOffPeriod.period.end];
    };
    // The form of a new request, and a whole week. The days of the weekend are in the period and do not count.
    assert.deepEqual(await move({ start: "2027-01-04", days: 3 }), [3, "2027-01-04T00:00:00Z", "2027-01-06T23:59:59Z"]);
    assert.deepEqual(await move({ start: "2027-01-04T00:00:00Z", end: "2027-01-10T23:59:59Z" }), [5, "2027-01-04T00:00:00Z", "2027-01-10T23:59:59Z"]);
    await assert.rejects(move({ start: "2027-01-05", end: "2027-01-04" }), /start and an end/);
    assert.equal((await balance()).used, 5);
    // A request in hours takes its hours on each working day.
    local.state.timeOffRequests.push({ ...structuredClone(record), id: "d".repeat(24), timeUnit: "HOURS" });
    assert.deepEqual(await move({ start: "2027-02-05T13:00:00Z", end: "2027-02-08T17:00:00Z" }, "d".repeat(24)), [8, "2027-02-05T13:00:00Z", "2027-02-08T17:00:00Z"]);
});
