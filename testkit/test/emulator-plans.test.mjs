import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

const call = (e, url) => e.fetch("/workspaces/" + e.workspaceId + url);
const plans = ["FREE", "BASIC", "STANDARD", "PRO", "ENTERPRISE"];

// Representative feature per tier: a route, the lowest plan that has it, and the answer below it.
const representative = [
    ["/user-groups", "BASIC", { code: 403, message: "Wrong subscription plan" }, "documented-text"],
    ["/approval-requests", "STANDARD", { code: 501, message: "Access Denied" }, "inferred"],
    ["/time-off/policies", "STANDARD", { code: 501, message: "Access Denied" }, "inferred"],
    ["/expenses", "PRO", { code: 501, message: "Access Denied" }, "inferred"],
    ["/custom-fields", "PRO", { code: 403, message: "Wrong subscription plan" }, "documented-text"],
];

for (const [route, minimum, body, label] of representative) {
    for (const plan of plans) {
        const gated = plans.indexOf(plan) < plans.indexOf(minimum);
        test(`${plan} ${gated ? "refuses" : "does not plan-gate"} ${route}`, async () => {
            const e = createClockifyEmulator({ plan, rateLimit: false });
            const response = await call(e, route);
            if (!gated) {
                assert.notEqual(response.headers.get("X-Clockify-Emulator-Plan"), minimum);
                return;
            }
            assert.equal(response.status, 403);
            assert.equal(response.headers.get("X-Clockify-Emulator-Plan"), minimum);
            assert.equal(response.headers.get("X-Clockify-Emulator-Evidence"), label);
            assert.deepEqual(await response.json(), body);
        });
    }
}

test("the workspace carries the plan's Feature flags and a plan switch changes them", () => {
    const e = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    const free = e.workspace;
    assert.equal(free.featureSubscriptionType, "FREE");
    assert.ok(free.features.includes("TIME_TRACKING"));
    assert.ok(!free.features.includes("APPROVAL"));
    e.configure({ plan: "STANDARD" });
    const standard = e.workspace;
    assert.ok(standard.features.includes("APPROVAL"));
    assert.ok(!standard.features.includes("DISABLE_MANUAL_MODE"));
    assert.ok(!standard.features.includes("AUDIT_LOG"));
});

test("setting an unavailable setting is refused before anything changes", () => {
    const e = createClockifyEmulator({ plan: "STANDARD", rateLimit: false });
    const before = structuredClone(e.workspace.workspaceSettings);
    assert.throws(() => e.configure({ settings: { timeTrackingMode: "STOPWATCH_ONLY" } }), /force-timer.*PRO/);
    assert.throws(() => e.configure({ plan: "FREE", settings: { forceTasks: true } }), /required-fields.*BASIC/);
    assert.deepEqual(e.workspace.workspaceSettings, before);
    assert.equal(e.environment().plan, "STANDARD");
    e.configure({ plan: "PRO", settings: { timeTrackingMode: "STOPWATCH_ONLY" } });
    assert.equal(e.workspace.workspaceSettings.timeTrackingMode, "STOPWATCH_ONLY");
});

test("a downgrade switches off the settings the new plan does not have", () => {
    const e = createClockifyEmulator({ plan: "PRO", rateLimit: false });
    e.configure({ settings: { timeTrackingMode: "STOPWATCH_ONLY", forceTasks: true } });
    e.configure({ plan: "BASIC" });
    assert.equal(e.workspace.workspaceSettings.timeTrackingMode, "DEFAULT");
    assert.equal(e.workspace.workspaceSettings.forceTasks, true);
    e.configure({ plan: "FREE" });
    assert.equal(e.workspace.workspaceSettings.forceTasks, false);
});
