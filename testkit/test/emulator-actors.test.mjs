import assert from "node:assert/strict";
import test from "node:test";
import { createClockifyEmulator } from "../emulator.mjs";
import { createClock, replica } from "../emulator-time.mjs";

const url = e => "/workspaces/" + e.workspaceId;
const body = JSON.stringify({
    description: "Review", billable: false, start: "2026-12-01T08:00:00Z", end: "2026-12-01T08:00:30Z",
});

test("two local callers share records and time, with separate roles, settings and request budgets", async () => {
    const e = createClockifyEmulator({ rateLimit: { limit: 1, windowMs: 1000 } });
    const memberId = e.fixtures.otherUserId;
    const member = e.asUser(memberId, { settings: e.settings });
    assert.equal(member.role, "member");
    const path = url(e) + "/time-entries";
    const get = await member.fetch(path, { method: "POST", body });
    assert.equal(get.status, 201);
    const entry = await get.json();
    assert.equal(entry.userId, memberId);
    assert.equal((await e.fetch(path + "/" + entry.id)).status, 200);
    const fresh = e.asUser(memberId, { settings: structuredClone(e.settings) });
    assert.equal((await fresh.fetch(path, { method: "POST", body })).status, 429);
    assert.equal((await member.fetch(path, { method: "POST", body })).status, 429);
    assert.equal(e.state.entries.filter(r => r.description === "Review").length, 1);
    assert.deepEqual(e.requests.map(r => r.role), ["member", "owner", "member", "member"]);
    await e.advance(1000);
    const revised = { ...e.settings, forceDescription: true };
    const edited = e.asUser(memberId, { settings: revised });
    const route = url(e);
    const stale = await member.fetch(route);
    assert.equal(stale.headers.get("X-Clockify-Emulator"), "unknown");
    assert.equal((await (await edited.fetch(route)).json()).workspaceSettings.forceDescription, true);
    assert.equal((await (await e.fetch(route)).json()).workspaceSettings.forceDescription, e.settings.forceDescription);
});

test("only a known active assignment can drive a second caller, even when the roster changes", async () => {
    const e = createClockifyEmulator();
    const id = e.fixtures.otherUserId;
    const user = e.state.users.find(u => u.id === id);
    const opts = { settings: e.settings };
    assert.throws(() => e.asUser("absent", opts), /active/);
    assert.throws(() => e.asUser(id, {}), /settings/);
    const member = e.asUser(id, opts);
    user.roles = [{ role: "TEAM_MANAGER" }, { role: "PROJECT_MANAGER" }];
    assert.throws(() => e.asUser(id, opts), /active/);
    assert.equal((await member.fetch(url(e) + "/time-entries", { method: "POST", body })).status, 501);
    assert.equal(e.state.entries.some(r => r.description === "Review"), false);
    user.roles = [{ role: "TEAM_MANAGER", workspaceId: "another" }];
    assert.throws(() => e.asUser(id, opts), /active/);
    user.roles = [{ role: "TEAM_MANAGER" }];
    const manager = e.asUser(id, opts);
    assert.equal(manager.role, "team_manager");
    user.status = "INACTIVE";
    assert.equal((await manager.fetch(url(e))).status, 501);
    assert.throws(() => e.asUser(id, opts), /active/);
});

test("a slow read after a member write does not delay an owner write or advance the owner's trace", async () => {
    const clock = createClock("2026-12-14T09:00:00Z");
    const view = replica(clock, { entries: [] }, {}, [
        { resource: "timeEntries", writer: "owner", upperBoundMs: 50 },
        { resource: "timeEntries", writer: "member", upperBoundMs: 300 },
        { resource: "timeEntries", writer: "member", upperBoundMs: 100 },
    ]);
    for (const [id, role] of [["a", "member"], ["b", "owner"], ["c", "member"], ["d", "member"]]) {
        view.write("entries", id, { id }, role);
    }
    const ids = () => view.read("entries").map(x => x.id);
    assert.deepEqual(ids(), []);
    await clock.advance(50);
    assert.deepEqual(ids(), ["b"]);
    await clock.advance(50);
    assert.deepEqual(ids(), ["b", "c"]);
    await clock.advance(200);
    assert.deepEqual(ids(), ["a", "b", "c", "d"]);
});
