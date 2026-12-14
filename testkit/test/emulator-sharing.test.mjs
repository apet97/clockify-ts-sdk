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

test("an empty group can be renamed and removed, while participant and manager operations abstain", async () => {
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
    for (const [method, route, body] of [
        ["POST", base, { name: "Unmeasured", userIds: [e.userId] }],
        ["POST", path + "/users", { userIds: [e.userId] }],
        ["DELETE", base + "/assigned"],
        ["DELETE", base + "/" + before.find((item) => item.userIds.length).id],
    ]) {
        const refusal = await json(e, method, route, body, 501);
        assert.equal(refusal.code, "emulator_unknown");
    }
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
            assert.deepEqual(renamed, { ...item, name: "Renamed" });
            assert.equal((await request(e, "DELETE", route)).status, 204);
            assert.deepEqual(await json(e, "GET", base), { reports: [], count: 0 });
        }
    }
    assert.equal(roles.size, 4);
});

test("an unmeasured report audience or filter cannot create a report or modify somebody else's", async () => {
    const owner = createClockifyEmulator();
    for (const change of [
        { isPublic: true }, { visibleToUsers: [owner.userId] }, { visibleToUserGroups: ["one"] },
        { filter: { ...summary.filter, summaryFilter: { groups: ["PROJECT"] } } },
        { filter: { ...summary.filter, dateRangeEnd: summary.filter.dateRangeStart } },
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
    assert.equal((await member.fetch(target)).status, 501);
});
