import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator, emulatorEvidence } from "../emulator.mjs";

const request = (e, method, path, body) => e.fetch("/workspaces/" + e.workspaceId + path, {
    method, ...(body && { body: JSON.stringify(body) }),
});
async function json(e, method, path, body, status = 200) {
    const result = await request(e, method, path, body);
    assert.equal(result.status, status, await result.clone().text());
    return result.json();
}

test("an empty group can be renamed and removed, while a group with team managers abstains", async () => {
    const e = createClockifyEmulator({ seed: { groups: [
        { id: "assigned", name: "Managed", userIds: [], teamManagers: [{ userId: "manager" }] },
    ] } });
    const base = "/user-groups";
    const before = structuredClone(e.state.groups);
    const group = await json(e, "POST", base, { name: "Staging" }, 201);
    assert.deepEqual(group.userIds, []);
    const selected = await json(e, "GET", base + "?name=Staging&includeTeamManagers=true&page-size=200");
    assert.deepEqual(selected, [group]);
    const path = base + "/" + group.id;
    const refusal = await json(e, "DELETE", base + "/assigned", undefined, 501);
    assert.equal(refusal.code, "emulator_unknown");
    const edited = await json(e, "PUT", path, { name: "Archived copy" });
    assert.deepEqual(edited, { ...group, name: "Archived copy" });
    assert.deepEqual(await json(e, "DELETE", path), edited);
    assert.deepEqual(e.state.groups, before);
});

test("a member can inspect the confirmed group but cannot create, rename or delete it", async () => {
    const e = createClockifyEmulator({ role: "member", seed: {
        groups: [{ id: "team", name: "Research", userIds: [] }],
    } });
    const before = structuredClone(e.state.groups);
    const [group] = await json(e, "GET", "/user-groups?name=Research");
    assert.equal(group.id, "team");
    assert.equal((await request(e, "POST", "/user-groups", { name: "New" })).status, 403);
    assert.equal((await request(e, "PUT", "/user-groups/team", { name: "Changed" })).status, 403);
    assert.equal((await request(e, "DELETE", "/user-groups/team")).status, 403);
    assert.deepEqual(e.state.groups, before);
});

const summary = {
    name: "Private review", type: "SUMMARY", isPublic: false,
    filter: { exportType: "JSON_V1", dateRangeStart: "2099-06-01T00:00:00Z", dateRangeEnd: "2099-06-08T00:00:00Z",
        summaryFilter: { groups: ["USER"] } },
};

test("private report control transcripts preserve the actor, recipient lists and role-specific refusals", async () => {
    const sources = emulatorEvidence().sources.filter(({ file }) =>
        /capabilities-(?:calendar-reports-20261213054612296|sweep-member-rates-on-\d+)\.json$/.test(file));
    const roles = new Set();
    for (const { file } of sources) {
        const run = JSON.parse(readFileSync(new URL("../../" + file, import.meta.url)));
        const replay = file.endsWith("capabilities-calendar-reports-20261213054612296.json") ? { recordedSettings: "0.11" } : {};
        for (const row of run.rows.filter((r) => r.case === "probe" && r.method === "POST" && r.path.endsWith("/shared-reports"))) {
            roles.add(row.role);
            const e = createClockifyEmulator({ ...replay, role: row.role, settings: run.settings[row.settings] });
            const base = "/shared-reports";
            const created = await request(e, "POST", base, row.request.body);
            assert.equal(created.status, row.status);
            if (!created.ok) {
                assert.deepEqual(e.state.sharedReports, []);
                continue;
            }
            const item = await created.json();
            assert.equal(item.userId, e.userId);
            assert.equal(item.isPublic, false);
            assert.equal(item.visibleToUsers, null);
            assert.equal(item.visibleToUserGroups, null);
            const list = await json(e, "GET", base + "?page=1&pageSize=50");
            assert.equal(list.count, 1);
            assert.equal(list.reports[0].id, item.id);
            assert.equal(list.reports[0].userId, undefined);
            assert.deepEqual(list.reports[0].visibleToUsers, []);
            assert.deepEqual(list.reports[0].visibleToUserGroups, []);
            const route = base + "/" + item.id;
            const renamed = await json(e, "PUT", route, { ...row.request.body, name: "Renamed" });
            // Clockify gives the filter of a created report as it was sent, and that of a changed report as it was stored.
            assert.deepEqual(renamed, { ...item, name: "Renamed", filter: { ...item.filter, dateRangeType: "ABSOLUTE" } });
            assert.equal((await request(e, "DELETE", route)).status, 204);
            assert.deepEqual(await json(e, "GET", base), { reports: [], count: 0 });
        }
    }
    assert.equal(roles.size, 4);
});

test("an unmeasured report type or filter cannot create a report or modify somebody else's", async () => {
    const owner = createClockifyEmulator();
    for (const change of [
        { type: "PROJECT" }, { name: "a" }, { color: "red" }, { visibleToUsers: owner.userId },
        { filter: { ...summary.filter, projects: { ids: ["one"], contains: "CONTAINS" } } },
        { filter: { ...summary.filter, summaryFilter: { groups: ["USER"], sortColumn: "DURATION" } } },
    ]) {
        const response = await request(owner, "POST", "/shared-reports", { ...summary, ...change });
        assert.equal(response.headers.get("X-Clockify-Emulator"), "unknown");
    }
    assert.deepEqual(owner.state.sharedReports, []);
    const record = await json(owner, "POST", "/shared-reports", summary);
    const member = createClockifyEmulator({ role: "member", userId: "member", seed: { sharedReports: [record] } });
    assert.deepEqual(await json(member, "GET", "/shared-reports"), { reports: [], count: 0 });
    const target = "/shared-reports/" + record.id;
    assert.equal((await request(member, "PUT", target, { ...summary, name: "Other" })).status, 403);
    assert.equal((await request(member, "DELETE", target)).status, 403);
    assert.deepEqual(member.state.sharedReports, [record]);
    assert.equal((await member.fetch(target)).status, 403);
});

test("what no recording says about a shared report is a 501, also when the model decides", async () => {
    const saved = { name: "Weekly work", type: "SUMMARY", isPublic: false, filter: { dateRangeStart: "2026-12-14T00:00:00Z", dateRangeEnd: "2026-12-20T23:59:59Z",
        exportType: "JSON", summaryFilter: { groups: ["PROJECT"] } } };
    for (const decisions of ["recorded", "model"]) {
        const e = createClockifyEmulator({ decisions }), path = "/shared-reports", group = await json(e, "POST", "/user-groups", { name: "Readers" }, 201);
        // Clockify refuses an empty name with "Name must contain more than 2 characters" and saves one of two, and no recording sends a name of one.
        for (const body of [{ ...saved, name: "a" }, { ...saved, colour: "red" }]) assert.equal((await json(e, "POST", path, body, 501)).code, "emulator_unknown", decisions);
        const { id } = await json(e, "POST", path, { ...saved, visibleToUsers: [e.userId], visibleToUserGroups: [group.id] });
        await json(e, "DELETE", path + "/" + id + "?force=true", undefined, 501);
        await json(e, "GET", path + "?colour=red", undefined, 501);
        // Only a private report that names one group and nobody else is recorded with a deleted group (live-group-shared-report.json row 31).
        assert.equal((await json(e, "DELETE", "/user-groups/" + group.id, undefined, 501)).parameter, "seed.sharedReports", decisions);
    }
});

test("an update keeps the type and the filter of a shared report, whatever it sends", async () => {
    // live-link-parts.json rows 17 to 86: another type, and each of 26 parts of the filter. The refusals of the CLI and the MCP server rest on it.
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-link-parts.json", import.meta.url)));
    const e = createClockifyEmulator({ rateLimit: false }), { id } = await json(e, "POST", "/shared-reports", rows.find((row) => row.case === "parts.create").request.body);
    const updates = rows.filter((row) => row.method === "PUT");
    assert.equal(updates.length, 35);
    for (const { case: name, request: { body }, response } of updates) {
        const { type, filter } = await json(e, "PUT", "/shared-reports/" + id, body);
        assert.deepEqual({ type, filter }, { type: response.type, filter: response.filter }, name);
    }
});

test("the people who see a report stand by ID in the list, and in the order of a set in every other reply", async () => {
    // The three administrators of live-group-shared-report.json rows 32 to 36. Their IDs have the recorded places 8, 6 and 4 (context.idBuckets) and
    // the recorded order (live-people-filters.json row 65). An update gave two people in another order than it got (reads-effect-e2-admin.json row 67).
    const [first, second, third] = ["01", "07", "0e"].map((end) => end.padStart(24, "6a0000000000000000000000")), group = "b".repeat(24);
    const users = [second, third, first].map((id) => ({ id, name: "Administrator " + id.slice(-2), email: id + "@example.invalid", status: "ACTIVE", settings: { timeZone: "UTC", weekStart: "MONDAY" },
        roles: [...(id === first ? [{ role: "WORKSPACE_OWN" }] : []), { role: "WORKSPACE_ADMIN" }] }));
    const e = createClockifyEmulator({ userId: first, seed: { users, groups: [{ id: group, name: "Readers", userIds: [] }] } }), path = "/shared-reports", inSet = [third, second, first];
    const body = { ...summary, isPublic: false, visibleToUsers: [first, second, third] }, made = await json(e, "POST", path, body);
    assert.deepEqual(made.visibleToUsers, inSet);
    assert.deepEqual((await json(e, "PUT", path + "/" + made.id, { ...body, visibleToUsers: [second, first, third] })).visibleToUsers, inSet);
    const { id } = await json(e, "POST", path, { ...body, name: "For a group", visibleToUsers: [], visibleToUserGroups: [group] });
    await json(e, "DELETE", "/user-groups/" + group);
    for (const { visibleToUsers } of (await json(e, "GET", path)).reports) assert.deepEqual(visibleToUsers.map((user) => user.id), [first, second, third]);
    for (const report of [made.id, id]) assert.deepEqual((await (await e.fetch(path + "/" + report + "?exportType=JSON")).json()).filters.visibleToUsers, inSet);
});

// reports.json rows 135 to 143 and reads-uncalled-member.json row 5: a member opens a public report, and sees what its author sees.
test("the link of a shared report opens the report of its author, amounts included, until the report is removed", async () => {
    const settings = { timeZone: "UTC", weekStart: "MONDAY", dateFormat: "DD/MM/YYYY" }, rate = { amount: 6000, currency: "USD" };
    const project = "1".repeat(24), author = createClockifyEmulator().userId;
    const owner = createClockifyEmulator({ role: "owner", seed: {
        users: [{ id: author, name: "Author", email: "author@example.invalid", status: "ACTIVE", settings, roles: [{ role: "WORKSPACE_OWN" }, { role: "WORKSPACE_ADMIN" }] },
            { id: "9".repeat(24), name: "Reader", email: "reader@example.invalid", status: "ACTIVE", settings, roles: [] }],
        projects: [{ id: project, name: "Billing", public: true }],
        entries: [{ id: "4".repeat(24), userId: author, description: "Work", projectId: project, taskId: null, tagIds: [], billable: true, type: "REGULAR", isLocked: false,
            hourlyRate: rate, costRate: rate, timeInterval: { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:30:00Z", duration: "PT30M", timeZone: "UTC" } }],
    } });
    const reader = owner.asUser("9".repeat(24), { settings: owner.settings });
    assert.equal(owner.settings.onlyAdminsSeeBillableRates, true);
    const saved = await json(owner, "POST", "/shared-reports", { ...summary, isPublic: true, filter: { ...summary.filter,
        dateRangeStart: "2026-12-01T00:00:00.000Z", dateRangeEnd: "2026-12-01T23:59:59.999Z", summaryFilter: { groups: ["PROJECT"] } } });
    const open = (local) => local.fetch("/shared-reports/" + saved.id + "?exportType=JSON");
    const seen = await (await open(reader)).json();
    assert.equal(seen.code, undefined, seen.message);
    assert.equal(seen.totals[0].totalAmount, 3000);
    assert.deepEqual([seen.groupOne[0].name, seen.filters.id, seen.filters.filter.dateRangeType], ["Billing", saved.id, "ABSOLUTE"]);
    assert.deepEqual(await (await open(owner)).json(), seen);
    assert.equal((await request(owner, "DELETE", "/shared-reports/" + saved.id)).status, 204);
    const gone = await open(owner);
    assert.deepEqual([gone.status, await gone.json()], [404, { code: 404, message: "NOT FOUND" }]);
});
