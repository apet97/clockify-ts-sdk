// The time entries that Clockify writes by itself for a day off. The recorded ones are in recorded-reports.test.mjs, whose sessions live-automatic-days,
// live-automatic-now and live-time-off-entries compare every list and every report. Here are the rejection of one of two requests, the minutes around the
// time of a later entry, and what no recording shows.
import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator } from "../index.mjs";

const hex = (number) => number.toString(16).padStart(24, "0"), monday = { startDate: "2026-12-07", endDate: "2026-12-07" };
const entries = { enabled: true, defaultEntities: { projectId: hex(1), taskId: null } };

/** A twin on Monday 7 December 2026 at 12:00 with one policy that approves at once and one that asks. `send` sends a request as the owner. */
function workspace({ now = "2026-12-07T12:00:00Z", timeUnit = "DAYS", settings, automatic = entries, ...seed } = {}) {
    const local = createClockifyEmulator({ now, rateLimit: false }), { state, userId, workspaceId } = local;
    const policy = (id, requiresApproval) => ({ id, workspaceId, name: "Leave", timeUnit, userIds: [userId], userGroupIds: [], everyoneIncludingNew: true, archived: false, allowHalfDay: true,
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

test("an automatic entry holds a value for each custom field of the workspace, like any other entry", async () => {
    // live-automatic-days.json row 53 has two such entries, and the recorder left out the values of seven older fields in each (foreignFields).
    const field = (id, more) => ({ id: hex(id), name: "Field " + id, type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE", workspaceDefaultValue: null, ...more });
    const { state, request } = workspace({ customFields: [field(80), field(81, { status: "INVISIBLE", workspaceDefaultValue: "Default" }), field(82, { status: "INACTIVE" }), field(83, { entityType: "USER" })] });
    await request(hex(2), "2026-12-01");
    const [{ id, customFieldValues }] = state.entries;
    assert.deepEqual(customFieldValues.map(({ customFieldId, timeEntryId, value }) => [customFieldId, timeEntryId, value]), [[hex(80), id, null], [hex(81), id, "Default"]]);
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

/** A twin at 09:54:36 with one approved request for hours off of today. `read` moves the clock and gives the starts of the entries, or the 501. */
async function hoursOff(start, end, settings) {
    const at = (time) => "2026-12-07T" + time + "Z", asked = { id: hex(5), policyId: hex(3), timeUnit: "HOURS", status: { statusType: "PENDING" }, timeOffPeriod: { period: { start: at(start), end: at(end) } } };
    const run = workspace({ now: at("09:54:36"), timeUnit: "HOURS", settings, timeOffRequests: [asked] }), { local, state, userId, send, decide } = run;
    state.timeOffRequests[0].userId = userId;
    assert.equal((await decide(asked.id, "APPROVED")).status, 200);
    return { ...run, id: asked.id, async read(time) {
        await local.advance(Date.parse(at(time)) - local.now());
        const { status, body } = await send("GET", "/user/" + userId + "/time-entries");
        return status === 200 ? body.map(({ timeInterval }) => timeInterval.start.slice(11, 19)) : [status, body.parameter];
    } };
}

// Rows 14 to 22 of live-automatic-now.json. The reads at 09:59:54, 10:00:01 and 10:00:02 leave open whether Clockify looks each hour or every five minutes.
test("hours off of today get their entry at the full hour from their start on, and the minutes before it are open", async () => {
    const open = [501, "seed.timeOffRequests"];
    for (const [start, end, reads, settings] of [
        ["09:30:00", "10:30:00", { "09:54:36": ["09:30:00"], "10:00:01": ["09:30:00"] }],
        ["09:57:00", "10:57:00", { "09:54:36": [], "09:59:54": [], "10:00:00": ["09:57:00"], "11:00:00": ["09:57:00"] }],
        ["10:00:00", "11:00:00", { "09:59:59": [], "10:00:00": ["10:00:00"] }],
        ["10:22:00", "11:22:00", { "10:24:59": [], "10:25:00": open, "10:59:59": open, "11:00:00": ["10:22:00"] }],
        // The full hour of this person is the half hour of UTC.
        ["10:30:00", "11:30:00", { "10:29:59": [], "10:30:00": open, "11:00:00": open }, { timeZone: "Asia/Kolkata" }],
    ]) {
        const { local, read } = await hoursOff(start, end, settings);
        for (const [time, expected] of Object.entries(reads)) assert.deepEqual(await read(time), expected, start + " at " + time);
        await local.close();
    }
});

test("hours off that are rejected have no entry, and hours off that changed before the full hour get none that no recording shows", async () => {
    const rejected = await hoursOff("09:57:00", "10:57:00");
    assert.equal((await rejected.decide(rejected.id, "REJECTED")).status, 200);
    assert.deepEqual([await rejected.read("10:00:00"), await rejected.read("11:00:00")], [[], []]);
    const written = await hoursOff("09:57:00", "10:57:00");
    assert.deepEqual(await written.read("10:00:00"), ["09:57:00"]);
    assert.equal((await written.decide(written.id, "REJECTED")).status, 200);
    assert.deepEqual(await written.read("11:00:00"), []);
    const changed = await hoursOff("09:57:00", "10:57:00");
    changed.state.policies[1].name = "Other leave";
    assert.deepEqual([await changed.read("10:00:00"), changed.starts()], [[501, "seed.timeOffRequests"], []]);
    for (const { local } of [rejected, written, changed]) await local.close();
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

test("a coming holiday whose automatic entry is switched off leaves the reads open when its day has passed", async () => {
    for (const later of [{}, { datePeriod: { startDate: "2027-12-08", endDate: "2027-12-08" } }]) {
        const { local, userId, holiday, send } = workspace(), day = { startDate: "2026-12-08", endDate: "2026-12-08" };
        const { body: { id } } = await holiday({ datePeriod: day });
        const off = { name: "Closed", datePeriod: day, occursAnnually: false, everyoneIncludingNew: true, automaticTimeEntryCreation: { enabled: false, defaultEntities: {} }, ...later };
        assert.equal((await send("PUT", "/holidays/" + id, off)).status, 200);
        await local.advance(3 * 86_400_000);
        assert.deepEqual(await send("GET", `/user/${userId}/time-entries`), { status: 200, body: [] });
    }
});

test("a rejection has no recorded result once the policy no longer writes the entry that it wrote", async () => {
    const off = { enabled: false, defaultEntities: null };
    const { state, request, decide } = workspace(), { body: { id } } = await request(hex(3), "2026-12-01");
    await decide(id, "APPROVED");
    state.policies[1].automaticTimeEntryCreation = off;
    const { status, body } = await decide(id, "REJECTED");
    assert.deepEqual([status, body.parameter, state.entries.length, state.timeOffRequests[0].status.statusType], [501, "seed.policies", 1, "APPROVED"]);
    // live-time-off.json row 104: a policy that never had automatic entries.
    const without = workspace({ automatic: off }), { body: { id: plain } } = await without.request(hex(3), "2026-12-01");
    for (const decision of ["APPROVED", "REJECTED"]) assert.equal((await without.decide(plain, decision)).status, 200);
});

test("no recording works on a request or a balance after its policy was deleted", async () => {
    const { state, userId, send, request, decide } = workspace(), { body: { id } } = await request(hex(3), "2026-12-01");
    assert.equal((await send("PATCH", "/time-off/balance/policy/" + hex(3), { userIds: [userId], value: 10, note: "x" })).status, 204);
    const [{ id: assignment }] = state.balanceAssignments, path = "/time-off/balance/assignment/" + assignment + "/user/" + userId + "/policy/" + hex(3);
    assert.equal((await send("PATCH", "/time-off/policies/" + hex(3), { status: "ARCHIVED" })).status, 200);
    assert.equal((await send("DELETE", "/time-off/policies/" + hex(3))).status, 200);
    const before = structuredClone(state);
    for (const reply of [await decide(id, "APPROVED"), await decide(id, "REJECTED"), await send("PUT", path, { balanceChange: 3 }), await send("DELETE", path, { note: "x" })]) {
        assert.deepEqual([reply.status, reply.body?.parameter], [501, "seed.policies"]);
        assert.match(reply.body.message, /policy that is gone/);
    }
    assert.deepEqual(state, before);
});
