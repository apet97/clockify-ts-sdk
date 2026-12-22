import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { emulateAddon } from "../addon.mjs";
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

// The search of the audit log has its own test below: its recording does not show what Clockify refused.
for (const row of recorded.rows.filter((row) => row.case !== "auditLogReport.search")) {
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
        // A recording that holds the status alone does not show the whole answer.
        assert.equal(response.headers.get("X-Clockify-Emulator"), body ? "observed" : "synthetic");
        assert.equal(response.headers.get("X-Clockify-Emulator-Evidence"), body ? "recorded" : "inferred");
        if (!body) assert.match((await response.json()).message, /^unknown: /);
        const paid = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false });
        assert.equal((await replay(paid, row).response).headers.get("X-Clockify-Emulator-Plan"), null);
    });
}

const send = (e, url, method, body) => e.fetch("/workspaces/" + e.workspaceId + url, { method, body: JSON.stringify(body) });

const label = (response) => [response.headers.get("X-Clockify-Emulator"), response.headers.get("X-Clockify-Emulator-Evidence")];

test("a request that meets two plan gates gets an inferred answer: no recording shows which gate answers first", async () => {
    const e = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    const project = e.state.projects[0];
    project.billable = false;
    const at = "/projects/" + project.id;
    for (const [url, method, body, status] of [
        ["/projects", "POST", { name: "zz-plan", isPublic: false, billable: true }, 400],
        ["/projects", "POST", { name: "zz-plan", isPublic: true, billable: true, costRate: { amount: 1 } }, 400],
        [at, "PUT", { name: project.name, billable: true }, 403],
    ]) {
        const response = await send(e, url, method, body);
        assert.equal(response.status, status);
        assert.deepEqual(label(response), ["synthetic", "inferred"], JSON.stringify(body));
    }
});

test("the FREE answer for an unknown approval request is inferred on BASIC", async () => {
    const e = createClockifyEmulator({ plan: "BASIC", rateLimit: false });
    const response = await send(e, "/approval-requests/" + unknown, "PATCH", { state: "APPROVED" });
    assert.equal(response.status, 404);
    assert.deepEqual(label(response), ["synthetic", "inferred"]);
});

test("an add-on token gets the answers that were recorded with an API key as inferred", async () => {
    const local = emulateAddon({ manifest: { key: "zz-plan", scopes: ["PROJECT_WRITE", "INVOICE_READ"] }, plan: "FREE", rateLimit: false });
    const at = `${local.backendUrl}/workspaces/${local.workspaceId}`;
    const headers = { "X-Addon-Token": local.authToken, "Content-Type": "application/json" };
    const project = await local.fetch(at + "/projects", { method: "POST", headers, body: JSON.stringify({ name: "zz-plan", isPublic: true, billable: true }) });
    assert.equal(project.status, 400);
    const invoice = await local.fetch(at + "/invoices/" + unknown, { headers });
    assert.equal(invoice.status, 403);
    for (const response of [project, invoice]) assert.deepEqual(label(response), ["synthetic", "inferred"]);
});

test("BASIC creates the billable project that FREE refuses, and FREE creates one that is not billable", async () => {
    const basic = createClockifyEmulator({ plan: "BASIC", rateLimit: false });
    assert.equal((await send(basic, "/projects", "POST", { name: "zz-plan", isPublic: true, billable: true })).status, 201);
    const free = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    assert.equal((await send(free, "/projects", "POST", { name: "zz-plan", isPublic: true, billable: false })).status, 201);
});

test("the recorded refusal answers other requests of the same feature, labelled inferred", async () => {
    const e = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    const xlsx = { dateRangeStart: "2026-12-01T00:00:00Z", dateRangeEnd: "2026-12-02T00:00:00Z", exportType: "XLSX", summaryFilter: { groups: ["PROJECT"] } };
    for (const [response, status, body, plan] of [
        // The four recorded requests of the invoicing feature got this answer.
        [await call(e, "/invoices"), 403, { code: 501, message: "Access Denied" }, "STANDARD"],
        [await send(e, "/reports/summary", "POST", xlsx), 400,
            { code: 501, message: "Export type: XLSX is not supported on current plan. Please upgrade your subscription plan." }, "BASIC"],
    ]) {
        assert.equal(response.status, status);
        assert.deepEqual(await response.json(), body);
        assert.equal(response.headers.get("X-Clockify-Emulator"), "synthetic");
        assert.equal(response.headers.get("X-Clockify-Emulator-Evidence"), "inferred");
        assert.equal(response.headers.get("X-Clockify-Emulator-Plan"), plan);
    }
});

test("a feature that refused each recorded request in its own way has no answer for another request", async () => {
    const e = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    const project = e.state.projects[0];
    Object.assign(project, { billable: false, hourlyRate: { amount: 5000, currency: "USD" } });
    const entry = { start: "2026-12-14T09:00:00Z", end: "2026-12-14T10:00:00Z", description: "zz-plan" };
    for (const [url, method, body] of [
        ["/projects", "POST", { name: "zz-plan", isPublic: true, hourlyRate: { amount: 100 } }],
        ["/projects/" + project.id, "PUT", { name: project.name, isPublic: true, billable: false, hourlyRate: { amount: 5001 } }],
        ["/time-entries", "POST", { ...entry, billable: true }],
    ]) {
        const response = await send(e, url, method, body);
        assert.equal(response.status, 501, url);
        const { parameter, message } = await response.json();
        assert.equal(parameter, "plan");
        assert.match(message, /no billable-rates feature \(it needs BASIC\)/);
    }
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

test("an update on FREE that keeps a paid rate, break or field value gets a local 501, not a refusal", async () => {
    const e = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    const project = e.state.projects[0];
    Object.assign(project, { billable: false, hourlyRate: { amount: 5000, currency: "USD" } });
    const entry = e.state.entries.find((row) => row.userId === e.userId && row.timeInterval.end);
    Object.assign(entry, { type: "BREAK", billable: false });
    const { start, end } = entry.timeInterval;
    const kept = [
        ["/projects/" + project.id, { name: project.name, isPublic: true, billable: false, hourlyRate: { amount: 5000 } }],
        ["/time-entries/" + entry.id, { start, end, type: "BREAK", description: "zz-plan" }],
    ];
    for (const [url, body] of kept) {
        const response = await send(e, url, "PUT", body);
        assert.equal(response.status, 501);
        const { parameter, reason } = await response.json();
        assert.equal(parameter, "plan");
        assert.match(reason, /already has this value.*no recording shows whether.*accepts/i);
    }
    const created = await send(e, "/projects", "POST", { name: "zz-plan", isPublic: true, hourlyRate: null });
    assert.equal(created.headers.get("X-Clockify-Emulator-Plan"), null, "a null rate is no rate");
});

test("a two-month detailed report meets the plan gate on FREE and not on a paid plan", async () => {
    const report = { dateRangeStart: "2026-10-01T00:00:00Z", dateRangeEnd: "2026-12-02T00:00:00Z", timeZone: "UTC",
        amountShown: "HIDE_AMOUNT", detailedFilter: { page: 1, pageSize: 50 } };
    const free = createClockifyEmulator({ plan: "FREE", rateLimit: false });
    const response = await send(free, "/reports/detailed", "POST", report);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), recorded.rows.find((row) => row.case === "reports.detailed" && row.when?.over31Days).response);
    const month = { ...report, dateRangeStart: "2026-11-01T00:00:00Z" };
    assert.equal((await send(free, "/reports/detailed", "POST", { ...month, dateRangeEnd: "2026-11-30T23:59:59.999Z" })).status, 200);
    assert.equal((await send(createClockifyEmulator({ plan: "BASIC", rateLimit: false }), "/reports/detailed", "POST", report)).status, 200);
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

test("a search of the audit log on TRIAL is refused for each role as recorded, and on another plan it gets a local 501", async () => {
    const elevation = new URL("../../spec/evidence/cassettes/elevation/", import.meta.url);
    for (const [role, name, at] of [["owner", "capabilities-access-20261213044148188", 3], ["member", "capabilities-audit-member-20261213085618556", 11],
        ["project_manager", "capabilities-audit-project-manager-20261213085650581", 11], ["team_manager", "capabilities-audit-team-manager-20261213085634869", 11]]) {
        const row = JSON.parse(readFileSync(new URL(name + ".json", elevation), "utf8")).rows[at];
        assert.deepEqual([row.role, row.plan, row.status, row.response], [role, "TRIAL", 401, null]);
        const { page, "page-size": size, ...body } = row.request.body;
        const search = async (plan, decisions = "recorded") => {
            const e = createClockifyEmulator({ plan, decisions, rateLimit: false }), caller = e.asRole(role);
            const response = await caller.fetch("/workspaces/" + e.workspaceId + "/audit-log", { method: "POST",
                body: JSON.stringify({ page: page ?? 1, "page-size": size ?? 50, ...body, authors: { contains: "CONTAINS", authorIds: [caller.userId] } }) });
            return [response.status, await response.text(), ...label(response)];
        };
        assert.deepEqual(await search("TRIAL"), [401, "", "observed", "recorded"], role);
        const [status, text] = await search("PRO");
        assert.equal(status, 501);
        assert.match(text, /no recording shows how Clockify refuses this operation/);
        // ENTERPRISE has the audit log. Its only recorded searches went to addresses without this operation (scripts/live/repeat-batches.mjs, 405), so the
        // model may not hand on the refusal of a plan that lacks the feature.
        for (const [decisions, reason] of [["recorded", /No recording shows the HTTP status of Clockify's answer/], ["model", /holds no recorded case of this operation/]]) {
            const [status, text] = await search("ENTERPRISE", decisions);
            assert.equal(status, 501, role + " " + decisions);
            assert.match(text, reason);
        }
    }
    // On FREE, a search with an empty `authors` got 400, and the report holds no text. That may be about the body.
    const row = recorded.rows.find((each) => each.case === "auditLogReport.search");
    assert.deepEqual([row.status, row.response, row.outcome, row.request.body.authors], [400, {}, "other", {}]);
    const response = await replay(createClockifyEmulator({ plan: "FREE", rateLimit: false }), row).response;
    assert.equal(response.status, 501);
    assert.match(await response.text(), /no recording shows how Clockify refuses this operation/);
});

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

test("a plan name with a suffix, as a real workspace shows it, decides like its plan", async () => {
    // live-roles.json row 4. Clockify sends the flags in no constant order (reads-role-owner-nulls.json and reads-role-admin-nulls.json row 0,
    // 24 seconds apart).
    const [{ features, featureSubscriptionType: name }] = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-roles.json", import.meta.url), "utf8")).rows[4].response;
    const plain = createClockifyEmulator({ plan: "ENTERPRISE" }), created = createClockifyEmulator({ plan: name }), changed = createClockifyEmulator({ plan: "FREE" });
    changed.configure({ plan: name });
    assert.deepEqual([plain, created, changed].map(e => e.workspace.featureSubscriptionType), ["ENTERPRISE", "ENTERPRISE_YEAR_2021", name]);
    for (const e of [plain, created, changed]) {
        assert.deepEqual([...e.workspace.features].sort(), [...features].sort());
        assert.deepEqual([e.environment().plan, e.rateLimit], ["ENTERPRISE", plain.rateLimit]);
    }
    assert.equal(plain.rateLimit.limit, 50);
    // A lower plan keeps its gates.
    const standard = await call(createClockifyEmulator({ plan: "STANDARD_2021" }), "/expenses");
    assert.deepEqual([standard.status, standard.headers.get("X-Clockify-Emulator-Plan")], [403, "PRO"]);
    assert.throws(() => changed.configure({ plan: "GOLD_2021" }), /ENTERPRISE_YEAR_2021/);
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

test("a value past a limit is refused as inferred on a plan without the feature: no recording has both", async () => {
    const long = "x".repeat(251), writes = [["/expenses/categories", { name: long }], ["/custom-fields", { name: long, type: "TXT", entityType: "TIMEENTRY" }]];
    for (const [plan, expected] of [["FREE", ["synthetic", "inferred"]], ["BASIC", ["synthetic", "inferred"]], ["ENTERPRISE", ["observed", null]]]) {
        const e = createClockifyEmulator({ plan, rateLimit: false });
        for (const [url, body] of writes) {
            const response = await send(e, url, "POST", body);
            assert.equal(response.status, 400, plan + " " + url);
            assert.equal((await response.json()).code, 501);
            assert.deepEqual(label(response), expected, plan + " " + url);
        }
    }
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
