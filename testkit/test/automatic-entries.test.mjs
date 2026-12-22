// The time entries that Clockify writes by itself for a day off. The recorded ones are in recorded-reports.test.mjs, whose sessions live-automatic-days and
// live-time-off-entries compare every list and every report. Here are the rejection of one of two requests, and what no recording shows.
import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator } from "../index.mjs";

const hex = (number) => number.toString(16).padStart(24, "0"), monday = { startDate: "2026-12-07", endDate: "2026-12-07" };
const entries = { enabled: true, defaultEntities: { projectId: hex(1), taskId: null } };

/** A twin on Monday 7 December 2026 at 12:00 with one policy that approves at once and one that asks. `send` sends a request as the owner. */
function workspace({ now = "2026-12-07T12:00:00Z", settings, automatic = entries, ...seed } = {}) {
    const local = createClockifyEmulator({ now, rateLimit: false }), { state, userId, workspaceId } = local;
    const policy = (id, requiresApproval) => ({ id, workspaceId, name: "Leave", timeUnit: "DAYS", userIds: [userId], userGroupIds: [], everyoneIncludingNew: true, archived: false, allowHalfDay: true,
        allowNegativeBalance: true, approve: { requiresApproval, specificMembers: false, teamManagers: false, userIds: [] }, automaticTimeEntryCreation: automatic });
    Object.assign(state, { entries: [], holidays: [], timeOffRequests: [], projects: [{ id: hex(1), name: "Leave", public: true, billable: false }], policies: [policy(hex(2), false), policy(hex(3), true)], ...seed });
    Object.assign(state.users.find(({ id }) => id === userId).settings, { timeZone: "UTC", ...settings });
    const send = async (method, path, body) => {
        const reply = await local.fetch("/workspaces/" + workspaceId + path, { method, body: JSON.stringify(body) }), text = await reply.text();
        return { status: reply.status, body: text ? JSON.parse(text) : undefined };
    };
    const request = (policyId, day, more) => send("POST", "/time-off/policies/" + policyId + "/requests", { timeOffPeriod: { period: { start: day, end: day, days: 1 }, ...more } });
    const decide = (id, status) => send("PATCH", "/time-off/policies/" + hex(3) + "/requests/" + id, { status });
    const holiday = (more) => send("POST", "/holidays", { name: "Closed", datePeriod: monday, occursAnnually: false, everyoneIncludingNew: true, automaticTimeEntryCreation: entries, ...more });
    return { local, state, userId, send, request, decide, holiday, starts: () => state.entries.map(({ timeInterval }) => timeInterval.start) };
}

test("an approval writes the entry of its day, and a rejection takes away only this one", async () => {
    const { state, request, decide, starts } = workspace();
    const ids = [];
    for (const day of ["2026-12-01", "2026-12-02"]) ids.push((await request(hex(3), day)).body.id);
    assert.deepEqual(starts(), []);
    for (const id of ids) assert.equal((await decide(id, "APPROVED")).status, 200);
    assert.deepEqual(starts(), ["2026-12-01T09:00:00Z", "2026-12-02T09:00:00Z"]);
    assert.equal((await decide(ids[0], "REJECTED")).status, 200);
    assert.deepEqual(starts(), ["2026-12-02T09:00:00Z"]);
    // Without the entry that Clockify wrote, a rejection has no recorded result.
    state.entries.length = 0;
    const { status, body } = await decide(ids[1], "REJECTED");
    assert.deepEqual([status, body.parameter, state.timeOffRequests.at(-1).status.statusType], [501, "seed.entries", "APPROVED"]);
});

test("a day off whose entry has not begun has none yet, and nobody knows whether it has one later", async () => {
    const day = "2026-12-08", report = { dateRangeStart: "2026-12-07T00:00:00.000Z", dateRangeEnd: "2026-12-13T23:59:59.999Z", amountShown: "HIDE_AMOUNT", detailedFilter: { page: 1, pageSize: 50 } };
    for (const [make, end] of [
        [({ request }) => request(hex(3), day), ({ decide }, id) => decide(id, "REJECTED")],
        [({ holiday }) => holiday({ datePeriod: { startDate: day, endDate: day } }), ({ send }, id) => send("DELETE", "/holidays/" + id)],
    ]) {
        const run = workspace(), { local, userId, send, decide, starts } = run, { body: { id } } = await make(run);
        await decide(id, "APPROVED");
        const answers = async () => [await send("GET", "/user/" + userId + "/time-entries"), await send("POST", "/reports/detailed", report)].map(({ status, body }) => [status, body.parameter]);
        assert.deepEqual([starts(), await answers()], [[], [[200, undefined], [200, undefined]]]);
        await local.advance(24 * 3_600_000);
        assert.deepEqual(await answers(), [[501, "seed.timeOffRequests"], [501, "seed.timeOffRequests"]]);
        assert.equal((await end(run, id)).status, 200);
        assert.deepEqual(await answers(), [[200, undefined], [200, undefined]]);
        await local.close();
    }
});

test("a decision about a seeded request without its days needs them only for a policy with automatic entries", async () => {
    const missing = [501, "seed.timeOffRequests", "PENDING"], withoutEnd = { timeOffPeriod: { period: { start: "2018-09-10T00:00:00Z" } } };
    for (const [automatic, expected, days] of [[undefined, [200, undefined, "APPROVED"]], [entries, missing], [entries, missing, withoutEnd]]) {
        const seeded = { id: hex(5), policyId: hex(3), status: { statusType: "PENDING" }, ...days };
        const { state, userId, decide, starts } = workspace({ automatic: automatic ?? null, timeOffRequests: [seeded] });
        state.timeOffRequests[0].userId = userId;
        const { status, body } = await decide(seeded.id, "APPROVED");
        assert.deepEqual([status, body.parameter, state.timeOffRequests[0].status.statusType], expected);
        assert.deepEqual(starts(), []);
    }
});

test("an automatic entry that no recording shows gets a 501 that names what decides, and nothing is written", async () => {
    const day = "2026-12-01", approved = { id: hex(9), period: "WEEKLY", dateRange: { start: "2026-11-30T00:00:00Z", end: "2026-12-06T23:59:59Z" } };
    for (const [parameter, options, ask] of [
        ["seed.policies", { automatic: { enabled: true, defaultEntities: { projectId: null, taskId: null } } }, ({ request }) => request(hex(2), day)],
        ["seed.users", { settings: { myStartOfDay: "08:00" } }, ({ request }) => request(hex(2), day)],
        ["seed.approvals", {}, ({ state, userId, request }) => {
            state.approvals = [{ ...approved, owner: { userId }, status: { state: "APPROVED" } }];
            return request(hex(2), day);
        }],
        ["body.automaticTimeEntryCreation", {}, async ({ send, holiday, state }) => {
            const { body: { id } } = await holiday();
            state.entries.length = 0;
            return send("PUT", "/holidays/" + id, { name: "Open", datePeriod: monday, occursAnnually: false, everyoneIncludingNew: true, automaticTimeEntryCreation: entries });
        }],
        ["body.datePeriod", {}, ({ holiday }) => holiday({ datePeriod: { ...monday, endDate: "2026-12-08" } })],
        ["body.datePeriod", { now: "2026-12-05T12:00:00Z" }, ({ holiday }) => holiday({ datePeriod: { startDate: "2026-12-05", endDate: "2026-12-05" } })],
    ]) {
        const run = workspace(options), { status, body } = await ask(run);
        assert.deepEqual([status, body.parameter, run.starts()], [501, parameter, []], JSON.stringify([options, body]));
        await run.local.close();
    }
});
