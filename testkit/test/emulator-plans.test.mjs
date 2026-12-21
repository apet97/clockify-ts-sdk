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

const send = (e, url, method, body) => e.fetch("/workspaces/" + e.workspaceId + url, { method, body: JSON.stringify(body) });

test("the body is validated (400) before the plan gate, as Clockify does", async () => {
    const e = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    // The measured empty-body refusal (m-errors2, write-errors-people.json) answers before the plan gate.
    const invalid = await send(e, "/user-groups", "POST", {});
    assert.equal(invalid.status, 400);
    assert.equal(invalid.headers.get("X-Clockify-Emulator"), "observed");
    assert.deepEqual(await invalid.json(), { code: 501, message: "User group name is required" });
    const gated = await send(e, "/user-groups", "POST", { name: "zz-group" });
    assert.equal(gated.status, 403);
    assert.equal(gated.headers.get("X-Clockify-Emulator-Plan"), "BASIC");
});

test("a Free project PUT must send isPublic true (owner-stated)", async () => {
    const e = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    const [project] = await (await call(e, "/projects")).json();
    // The model's claim (updateProject.free-plan-public) leaves the refusal's status and text unknown, so the twin
    // answers its synthetic 400 that says so (emulator-twin.test.mjs) before the plan gate.
    const refused = await send(e, "/projects/" + project.id, "PUT", { name: project.name });
    assert.equal(refused.status, 400);
    assert.equal(refused.headers.get("X-Clockify-Emulator-Evidence"), "owner-stated");
    assert.match((await refused.json()).message, /^unknown: .*updateProject\.free-plan-public/);
    const allowed = await send(e, "/projects/" + project.id, "PUT", { name: project.name, isPublic: true });
    assert.notEqual(allowed.headers.get("X-Clockify-Emulator-Evidence"), "owner-stated");
    const basic = createClockifyEmulator({ plan: "BASIC", rateLimit: false });
    const [own] = await (await call(basic, "/projects")).json();
    const kept = await send(basic, "/projects/" + own.id, "PUT", { name: own.name });
    assert.notEqual(kept.headers.get("X-Clockify-Emulator-Evidence"), "owner-stated");
});
