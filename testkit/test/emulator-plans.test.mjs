import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

const call = (e, url) => e.fetch("/workspaces/" + e.workspaceId + url);
const plans = ["FREE", "BASIC", "STANDARD", "PRO", "ENTERPRISE"];

const recorded = JSON.parse(readFileSync(new URL("../../spec/evidence/plan-free-20261222.json", import.meta.url), "utf8"));

const unknown = "0".repeat(23) + "9";

/** Fill the recorded request with own records of the twin that are not billable, as the drift check had them, and send it. */
function replay(e, { method, path, request }) {
    const task = e.state.tasks[0];
    const project = e.state.projects.find((row) => row.id === task.projectId);
    const entry = e.state.entries.find((row) => row.userId === e.userId && row.timeInterval.end);
    project.billable = entry.billable = false;
    const ids = { workspaceId: e.workspaceId, projectId: project.id, taskId: task.id, timeEntryId: entry.id, userId: e.userId };
    const url = new URL("https://twin.test" + path.replace(/\{(\w+)\}/g, (all, name) => ids[name] ?? unknown));
    for (const [key, value] of Object.entries(request.query ?? {})) for (const item of [value].flat()) url.searchParams.append(key, String(item).replace("{id}", unknown));
    const body = request.body && JSON.stringify(request.body).replaceAll("{name}", "zz-plan").replaceAll("{id}", e.userId);
    // The two expense writes take a multipart form.
    const form = path.endsWith("/expenses") && body && Object.entries(JSON.parse(body)).reduce((data, [key, value]) => (data.append(key, value), data), new globalThis.FormData());
    return { response: e.fetch(url.pathname + url.search, { method, body: form || body }), projectId: project.id };
}

for (const row of recorded.rows) {
    const name = row.case + (row.when ? " " + JSON.stringify(row.when) : "");
    test(`${recorded.context.plan} ${row.outcome === "answered" ? "does not refuse" : "answers the recorded " + row.status + " to"} ${name}`, async () => {
        const e = createClockifyEmulator({ plan: recorded.context.plan, rateLimit: false });
        const sent = replay(e, row);
        const response = await sent.response;
        if (row.outcome === "answered") {
            assert.equal(response.headers.get("X-Clockify-Emulator-Plan"), null);
            assert.ok(response.status < 300 || response.status === 501, "status " + response.status);
            return;
        }
        assert.equal(response.status, row.status);
        // The report holds the code and the message of a refusal, so a refusal without them has no body to compare.
        const body = row.response.message && JSON.parse(JSON.stringify(row.response).replace("project with id {id}", "project with id " + sent.projectId));
        if (body) assert.deepEqual(await response.json(), body);
        assert.equal(response.headers.get("X-Clockify-Emulator"), "observed");
        assert.equal(response.headers.get("X-Clockify-Emulator-Evidence"), "recorded");
        const paid = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false });
        assert.equal((await replay(paid, row).response).headers.get("X-Clockify-Emulator-Plan"), null);
    });
}

const send = (e, url, method, body) => e.fetch("/workspaces/" + e.workspaceId + url, { method, body: JSON.stringify(body) });

test("BASIC creates the billable project that FREE refuses, and FREE creates one that is not billable", async () => {
    const basic = createClockifyEmulator({ plan: "BASIC", rateLimit: false });
    assert.equal((await send(basic, "/projects", "POST", { name: "zz-plan", isPublic: true, billable: true })).status, 201);
    const free = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    assert.equal((await send(free, "/projects", "POST", { name: "zz-plan", isPublic: true, billable: false })).status, 201);
});

test("the recorded refusal answers other requests of the same feature, labelled inferred", async () => {
    const e = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    const billable = { code: 400, message: "This feature (BILLABLE_HOURS) is not available on your current plan. Please upgrade to continue." };
    const xlsx = { dateRangeStart: "2026-12-01T00:00:00Z", dateRangeEnd: "2026-12-02T00:00:00Z", exportType: "XLSX", summaryFilter: { groups: ["PROJECT"] } };
    for (const [response, status, body] of [
        [await send(e, "/projects", "POST", { name: "zz-plan", isPublic: true, hourlyRate: { amount: 100 } }), 400, billable],
        [await send(e, "/reports/summary", "POST", xlsx), 400,
            { code: 501, message: "Export type: XLSX is not supported on current plan. Please upgrade your subscription plan." }],
    ]) {
        assert.equal(response.status, status);
        assert.deepEqual(await response.json(), body);
        assert.equal(response.headers.get("X-Clockify-Emulator"), "synthetic");
        assert.equal(response.headers.get("X-Clockify-Emulator-Evidence"), "inferred");
        assert.equal(response.headers.get("X-Clockify-Emulator-Plan"), "BASIC");
    }
    const entry = { start: "2026-12-14T09:00:00Z", end: "2026-12-14T10:00:00Z", description: "zz-plan" };
    assert.equal((await send(e, "/time-entries", "POST", { ...entry, billable: true })).headers.get("X-Clockify-Emulator-Plan"), "BASIC");
    assert.equal((await send(e, "/time-entries", "POST", { ...entry, billable: false })).status, 201);
});

test("an update on FREE is refused for a billable status that it changes, not for one that the record already has", async () => {
    const e = createClockifyEmulator({ plan: "PRO", rateLimit: false });
    const project = e.state.projects[0];
    const at = "/projects/" + project.id;
    for (const [stored, sent, refused] of [[true, true, false], [false, true, true], [false, false, false]]) {
        e.configure({ plan: "PRO" });
        assert.equal((await send(e, at, "PUT", { name: project.name, isPublic: true, billable: stored })).status, 200);
        e.configure({ plan: "FREE" });
        const response = await send(e, at, "PUT", { name: project.name, isPublic: true, billable: sent });
        assert.equal(response.headers.get("X-Clockify-Emulator-Plan"), refused ? "BASIC" : null, `${stored} -> ${sent}`);
        assert.equal(response.status, refused ? 403 : 200);
    }
});

// One feature of each plan without a recorded refusal: the route and the lowest plan that has it.
const unrecorded = [["/approval-requests", "STANDARD"], ["/time-off/policies", "STANDARD"], ["/expenses", "PRO"], ["/custom-fields", "PRO"]]
    .filter(([route]) => !recorded.rows.some((row) => row.outcome === "refused" && row.path.endsWith(route)));

for (const [route, minimum] of unrecorded) {
    for (const plan of plans) {
        const gated = plans.indexOf(plan) < plans.indexOf(minimum);
        test(`${plan} ${gated ? "gives no invented refusal for" : "does not plan-gate"} ${route}`, async () => {
            const e = createClockifyEmulator({ plan, rateLimit: false });
            const response = await call(e, route);
            const { parameter, message } = await response.json();
            if (!gated) return assert.notEqual(parameter, "plan");
            assert.equal(response.status, 501);
            assert.equal(parameter, "plan");
            assert.match(message, new RegExp(`the ${plan} plan has no .*\\(it needs ${minimum}\\).*no recording`, "i"));
        });
    }
}

test("the workspace carries the plan's Feature flags and a plan switch changes them", () => {
    const e = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    const free = e.workspace;
    assert.equal(free.featureSubscriptionType, "FREE");
    assert.deepEqual([...free.features].sort(), recorded.features);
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

test("the body is validated (400) before the plan gate, as Clockify does", async () => {
    const e = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    // The measured empty-body refusal (m-errors2, write-errors-people.json) answers before the plan gate.
    const invalid = await send(e, "/user-groups", "POST", {});
    assert.equal(invalid.status, 400);
    assert.equal(invalid.headers.get("X-Clockify-Emulator"), "observed");
    assert.deepEqual(await invalid.json(), { code: 501, message: "User group name is required" });
});

test("a Free project PUT must send isPublic true, and another plan does not ask for it", async () => {
    const free = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    const at = (e) => "/projects/" + e.state.projects[0].id;
    const { name, billable } = free.state.projects[0];
    assert.equal((await send(free, at(free), "PUT", { name })).status, 403);
    assert.equal((await send(free, at(free), "PUT", { name, billable, isPublic: true })).status, 200);
    const basic = createClockifyEmulator({ plan: "BASIC", rateLimit: false });
    assert.equal((await send(basic, at(basic), "PUT", { name })).headers.get("X-Clockify-Emulator-Plan"), null);
});
