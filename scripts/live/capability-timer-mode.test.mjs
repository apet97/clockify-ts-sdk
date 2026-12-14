import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { changeTimerMode, probeTimerMode, probeTimerStarts, timerOptions } from "./capability-timer-mode.mjs";

// The full serializer and compiler comparisons use the shared SDK transport
// in capability-core.test.mjs. Here no fixture request should be reached.
const file = "../../spec/evidence/cassettes/elevation/capabilities-sweep-reference-start-20261214001644316.json";
const initial = JSON.parse(readFileSync(new URL(file, import.meta.url))).rows[0].response.workspaceSettings;

function beforeFixtures({ hooks = [], timers = [], settings = {}, plan = "TRIAL", feature = "capabilities" } = {}) {
    const workspaceId = "a".repeat(24), calls = [];
    const workspace = { id: workspaceId, featureSubscriptionType: plan, workspaceSettings: { ...initial, ...settings } };
    const row = {};
    const owner = {
        webhooks: { list() {
            calls.push("listeners");
            return { workspaceWebhookCount: hooks.length, webhooks: hooks };
        } },
        timeEntries: { listInProgress() { calls.push("timers"); return timers; } },
        users: { list() {
            calls.push("roster");
            row.lastPage = false;
            return [];
        } },
    };
    const ctx = { workspaceId, workspace, project: structuredClone, observations: () => ({ feature }),
        clients: { owner: { workspace(id) { assert.equal(id, workspaceId); return owner; } } },
        mark() {}, last: () => row };
    const invoke = () => probeTimerMode(ctx, () => assert.fail("an unsafe setup must not request a switch"));
    return { ctx, calls, invoke };
}

test("Force timer requires an interactive confirmation of the pinned UI controls", () => {
    const args = ["--kiosk-off", "--managers-unchanged"];
    assert.deepEqual(timerOptions(args, true), { entriesOnly: false });
    assert.deepEqual(timerOptions([...args, "--entries-only"], true), { entriesOnly: true });
    for (const wrong of [[], args.slice(1), args.slice(0, 1), ["--kiosk-on", args[1]], [...args, "--verify"]]) {
        assert.throws(() => timerOptions(wrong, true), /confirm_timer_profile/);
    }
    assert.throws(() => timerOptions(args, false), /confirm_timer_profile/);
});

test("a changed or incomplete baseline cannot provision a timer fixture", async () => {
    for (const options of [{ plan: "PRO" }, { feature: "capabilities-validation" },
        { settings: { timeTrackingMode: "STOPWATCH_ONLY" } }, { settings: { kioskEnabled: true } },
        { settings: { forceProjects: true } }, { settings: { activeBillableHours: undefined } }]) {
        const { invoke, calls } = beforeFixtures(options);
        await assert.rejects(invoke, /unexpected_timer_baseline/);
        assert.deepEqual(calls, []);
    }
    const { ctx } = beforeFixtures();
    await assert.rejects(probeTimerStarts(ctx), /expected_held_out_capture/);
});

test("listeners, running timers and truncated role data stop the campaign before any switch", async () => {
    const hooks = [{ id: "b".repeat(24), workspaceId: "a".repeat(24), webhookEvent: "NEW_TIME_ENTRY" }];
    const listener = beforeFixtures({ hooks });
    await assert.rejects(listener.invoke, /nonempty_hook_inventory/);
    assert.deepEqual(listener.calls, ["listeners"]);
    const timer = beforeFixtures({ timers: [{ id: "c".repeat(24) }] });
    await assert.rejects(timer.invoke, /active_timers/);
    assert.deepEqual(timer.calls, ["listeners", "timers"]);
    const incomplete = beforeFixtures();
    await assert.rejects(incomplete.invoke, /incomplete_roster/);
    assert.deepEqual(incomplete.calls, ["listeners", "timers", "roster"]);
});

function switchReads(values) {
    const { ctx } = beforeFixtures();
    const readings = [];
    ctx.observations = () => ({ settings: values });
    ctx.clients.owner.workspace(ctx.workspaceId).workspaces = { get() {
        const settings = readings.length;
        const response = { ...ctx.workspace, workspaceSettings: values[settings] };
        readings.push({ case: "timer-restored", settings, status: 200, plan: "TRIAL", role: "owner",
            operationId: "getWorkspaceInfo", response });
        return response;
    } };
    ctx.last = () => readings.at(-1);
    return { ctx, readings };
}

test("an acknowledgement alone cannot enable the switch, nor hide an unrelated delta", async () => {
    const { ctx, readings } = switchReads([initial]);
    await assert.rejects(changeTimerMode(ctx, () => "ok", "STOPWATCH_ONLY"), /timer_confirmation_required/);
    assert.equal(readings.length, 0);
    await assert.rejects(changeTimerMode(ctx, (m) => m, "STOPWATCH_ONLY"), /settings_changed/);
    assert.equal(readings.length, 1);
    const drifted = switchReads([{ ...initial, timeTrackingMode: "STOPWATCH_ONLY", forceTags: true }]);
    await assert.rejects(changeTimerMode(drifted.ctx, (m) => m, "DEFAULT"), /settings_changed/);
    assert.equal(drifted.readings.length, 1);
});

test("a stale restore may be repeated once only on the exact switched profile", async () => {
    const forced = { ...initial, timeTrackingMode: "STOPWATCH_ONLY" };
    const { ctx, readings } = switchReads([forced, initial]);
    const messages = [];
    function acknowledge(message) { messages.push(message); return message; }
    const restored = await changeTimerMode(ctx, acknowledge, "DEFAULT");
    assert.deepEqual(restored, ctx.workspace);
    assert.equal(readings.length, 2);
    assert.deepEqual(messages, ["timeTrackingMode=DEFAULT", "timeTrackingMode=DEFAULT"]);
    const unchanged = switchReads([forced, forced, initial]);
    await assert.rejects(changeTimerMode(unchanged.ctx, acknowledge, "DEFAULT"), /settings_changed/);
    assert.equal(unchanged.readings.length, 2);
});
