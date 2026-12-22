// The drift run on a workspace whose plan lacks paid features.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { createClockifyEmulator } from "../../testkit/index.mjs";
import { operationInputProblems, operations } from "../../wrapper/dist/esm/operations.js";
import { PLAN_REQUIREMENTS } from "../../wrapper/dist/esm/internal/capability-data.js";
import { NEVER_SENT, PARTS, PLAN_REQUEST_LIMIT } from "./plan-answers.mjs";
import { mergeReport } from "./plan-evidence.mjs";
import { HOURLY_BUDGET } from "./suite.mjs";
import { drift, partAt, TWIN_WORKSPACE_ID } from "./run.mjs";

const checks = (report) => report.steps.flatMap((s) => s.checks.map((c) => ({ ...c, action: s.action })));
// Recorded by the weekly run of 2026-12-22 on the production workspace after its trial ended.
const refusal = { code: 400, message: "This feature (BILLABLE_HOURS) is not available on your current plan. Please upgrade to continue." };

/** A twin on `plan` that refuses a billable project and a project rate as production did. `replies` lists each request with its status. */
function planTwin(plan, options = { rateLimit: false }) {
    const twin = createClockifyEmulator({ role: "owner", workspaceId: TWIN_WORKSPACE_ID, plan, ...options });
    const replies = [];
    const fetch = async (input, init) => {
        const request = new Request(input, init);
        const { host, pathname: path } = new URL(request.url);
        const billable = request.method === "POST" && path.endsWith("/projects") && (await request.clone().json()).billable === true;
        const reply = billable || /\/projects\/[^/]+\/users\/[^/]+\/hourly-rate$/.test(path) ? Response.json(refusal, { status: 400 }) : await twin.fetch(request);
        replies.push({ host, method: request.method, path, status: reply.status });
        return reply;
    };
    return { twin, replies, fetch };
}
const run = ({ fetch }, options) => drift({ mode: "twin", suiteOptions: { fetch, projectBody: { isPublic: true, billable: true }, ...options } });

test("a workspace without BILLABLE_HOURS passes, runs the other steps and names what it could not check", async () => {
    const free = planTwin("FREE");
    const { report, markdown, exitCode } = await run(free);
    assert.deepEqual(checks(report).filter((c) => c.result === "drift" || c.result === "inconclusive"), []);
    assert.equal(exitCode, 0);
    const missing = checks(report).filter((c) => c.result === "unavailable" && c.check === "plan");
    assert.deepEqual(missing.map((c) => [c.action, c.field, c.observed]), [["projects.create", "billable", undefined], ["projects.updateUserHourlyRate", undefined, 400]]);
    assert.ok(missing.every((c) => c.features.includes("BILLABLE_HOURS")));
    assert.equal(report.steps.find((s) => s.action === "projects.create").status, 201, "the project is created without billable");
    for (const action of ["tasks.create", "projects.updateUserHourlyRate", "timeEntries.create", "projects.update", "projects.delete"]) {
        assert.ok(report.steps.some((s) => s.action === action), `probes ${action}`);
    }
    const clears = report.coverage.assumptions.find((a) => a.id === "clears.project-billable");
    assert.deepEqual([clears.status, clears.reason], ["unchecked", missing[0].reason]);
    assert.match(clears.reason, /billable was left out: the workspace has no .*BILLABLE_HOURS feature/);
    assert.ok(!report.coverage.checkedClaims.includes("updateProject.omit.billable"));
    assert.equal(report.workspace.plan, "FREE");
    assert.ok(!report.workspace.features.includes("BILLABLE_HOURS"));
    assert.match(markdown, /## Not checked: the workspace plan \(FREE\) has no such feature/);
    assert.equal(report.cleanup.cleanedUp, true);
    for (const rows of [free.twin.state.tags, free.twin.state.projects]) {
        assert.equal(rows.some((row) => row.name.startsWith("clockify-drift-probe-")), false);
    }
    assert.equal(free.twin.state.entries.some((row) => String(row.description).startsWith("clockify-drift-probe-")), false);
});

test("the same refusal from a workspace that has the feature is drift", async () => {
    const { report, exitCode } = await run(planTwin("ENTERPRISE"));
    assert.equal(exitCode, 1);
    const found = checks(report).filter((c) => c.result === "drift");
    assert.deepEqual(found.map((c) => [c.action, c.check, c.observed, c.observedMessage]), [
        ["projects.create", "status", 400, refusal.message]]);
    assert.equal(report.planAnswers.rows.length, 0, "a workspace with every feature is asked nothing");
    assert.equal(report.planAnswers.requests, 0);
});

test("a FREE workspace answers each plan case, inside the request limit", async () => {
    const free = planTwin("FREE");
    const { report, markdown } = await run(free);
    const { planAnswers } = report;
    const base = (await run(planTwin("FREE"), { maxPlanRequests: 0 })).report.totals.requests;
    assert.equal(planAnswers.limit, PLAN_REQUEST_LIMIT);
    assert.ok(planAnswers.requests <= 60, `${planAnswers.requests} requests`);
    assert.equal(report.totals.requests - base, planAnswers.requests, "the count holds every request, also the cleanup");
    const first = planAnswers.rows.find((row) => row.action === "projects.create");
    assert.deepEqual([first.action, first.condition, first.status, first.code, first.message], ["projects.create", "billable = true", 400, 400, refusal.message]);
    assert.deepEqual(first.request.body, { name: "{name}", isPublic: true, billable: true });
    assert.match(markdown, /\| projects\.create \| \{"name":"\{name\}","isPublic":true,"billable":true\} \|/);
    // Each gated operation has an answer or a reason.
    const covered = new Set([...planAnswers.rows, ...planAnswers.unmeasured].map((row) => row.action));
    for (const [action, rule] of Object.entries(PLAN_REQUIREMENTS)) if (rule.plan !== "FREE" || rule.when) assert.ok(covered.has(action), action);
    assert.ok(planAnswers.unmeasured.every((row) => row.reason));
    assert.doesNotMatch(JSON.stringify(report), /clockify-drift-probe-1|"[0-9a-f]{24}"/);
});

const apiRequests = ({ replies }) => replies.filter((reply) => reply.host === "api.clockify.me").length;
const marked = ({ twin }) => [...twin.state.tags, ...twin.state.projects, ...twin.state.entries]
    .filter((row) => String(row.name ?? row.description).startsWith("clockify-drift-probe-"));
const marker = (age) => `clockify-drift-probe-${Date.now() - age}-0a1b2c3d`;
const hour = 3_600_000;

test("on the FREE plan each part stays inside the hourly limit, and the parts together ask every case", async () => {
    const asked = new Set();
    for (const part of PARTS.keys()) {
        const free = planTwin("FREE", {});
        assert.equal(free.twin.rateLimit.limit, 30);
        const { report, exitCode, markdown } = await run(free, { part });
        assert.equal(exitCode, 0, `part ${part + 1}: ${report.reason}`);
        assert.ok(apiRequests(free) <= HOURLY_BUDGET && HOURLY_BUDGET <= 28, `part ${part + 1}: ${apiRequests(free)} requests`);
        assert.equal(report.rateLimit, null);
        assert.equal(report.cleanup.cleanedUp, true);
        assert.deepEqual(marked(free), []);
        assert.deepEqual([report.part.number, report.part.of, report.part.others.length], [part + 1, 5, 4]);
        assert.match(markdown, new RegExp(`- Part ${part + 1} of 5, because the plan has an hourly request limit: `));
        assert.equal(report.steps.some((s) => s.action === "tags.create"), part === 0);
        assert.equal(report.steps.some((s) => s.action === "projects.create"), part === 1);
        for (const row of [...report.planAnswers.rows, ...report.planAnswers.unmeasured.filter((u) => /status 501/.test(u.reason))]) {
            asked.add(row.action + (row.condition ?? ""));
        }
        assert.ok(report.planAnswers.unmeasured.every((row) => !/limit of|run has no record/.test(row.reason)));
    }
    assert.equal(asked.size, new Set(PARTS.flatMap((p) => p.cases).map(([action, , when]) =>
        action + (when ? Object.entries(when).map(([k, v]) => `${k} = ${v}`).join(", ") : ""))).size);
});

test("the clock chooses the part: each hour the next one, each week another one", async () => {
    const monday = Date.UTC(2026, 11, 28, 6);
    const hours = Array.from({ length: 5 }, (_, i) => partAt(monday + i * hour));
    const weeks = Array.from({ length: 5 }, (_, i) => partAt(monday + i * 168 * hour));
    for (const parts of [hours, weeks]) assert.deepEqual([...parts].sort(), [0, 1, 2, 3, 4]);
    // A plan without an hourly limit does everything in one run.
    const { report } = await run(planTwin("PRO"), { part: 2 });
    assert.equal(report.part, null);
    assert.ok(report.steps.some((s) => s.action === "tags.create") && report.steps.some((s) => s.action === "projects.create"));
});

test("a 429 of the hourly limit ends the run once, and the report keeps what it says", async () => {
    for (const part of [1, 3]) {
        const free = planTwin("FREE");
        let count = 0;
        const limited = (input, init) => {
            count += 1;
            return count <= 14 ? free.fetch(input, init)
                : Response.json({ code: 4290, message: "Too many requests" }, { status: 429, headers: { "Retry-After": "120", "X-Other": "no" } });
        };
        const { report, exitCode } = await run({ fetch: limited }, { part });
        assert.equal(count, 15, "nothing is sent after the 429");
        assert.equal(exitCode, 2);
        assert.match(report.reason, /hourly request limit/);
        assert.deepEqual(report.rateLimit, { status: 429, host: "api.clockify.me", afterRequests: 14,
            body: '{"code":4290,"message":"Too many requests"}', headers: { "retry-after": "120" } });
        assert.equal(report.cleanup.cleanedUp, false, "the report says that records stay");
        assert.ok(marked(free).length > 0);
    }
});

test("a run first removes what an earlier run left behind, inside the limit, and leaves a running run alone", async () => {
    const free = planTwin("FREE", {});
    const { state } = free.twin;
    const old = marker(hour);
    const young = marker(60_000);
    const [project] = state.projects.filter((row) => !row.archived);
    const [entry] = state.entries.filter((row) => row.userId === free.twin.userId && row.timeInterval?.end);
    for (const [index, name] of [old, young].entries()) {
        const id = String(index + 1).repeat(24);
        state.tags.push({ id, name, workspaceId: TWIN_WORKSPACE_ID, archived: false });
        state.projects.push({ ...structuredClone(project), id, name });
        state.entries.push({ ...structuredClone(entry), id, description: name });
    }
    const { report } = await run(free, { part: 2 });
    assert.deepEqual(marked(free).map((row) => row.name ?? row.description), [young, young, young]);
    assert.equal(report.cleanup.sweptLeftovers, 3);
    assert.ok(apiRequests(free) <= HOURLY_BUDGET);
});

test("a smaller limit stops the plan cases, names them and still cleans up", async () => {
    const free = planTwin("FREE");
    const { report } = await run(free, { maxPlanRequests: 12 });
    assert.ok(report.planAnswers.requests <= 12);
    assert.ok(report.planAnswers.unmeasured.some((row) => row.reason === "the limit of 12 requests was reached"));
    assert.equal(report.cleanup.cleanedUp, true);
    assert.equal(free.twin.state.projects.some((row) => row.name.startsWith("clockify-drift-probe-")), false);
});

test("a write that Clockify accepts after all is deleted and reported with its status", async () => {
    const free = planTwin("FREE");
    const accepting = async (input, init) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        if (path.endsWith("/custom-fields") && request.method === "POST") return Response.json({ id: "a".repeat(24), name: "x" }, { status: 201 });
        if (path.endsWith("/custom-fields/" + "a".repeat(24))) { deleted.push(request.method); return new Response(null, { status: 204 }); }
        return free.fetch(request);
    };
    const deleted = [];
    const { report } = await run({ fetch: accepting });
    assert.equal(report.planAnswers.rows.find((row) => row.action === "customFields.createForWorkspace").status, 201);
    assert.deepEqual(deleted, ["DELETE"]);
    assert.equal(report.cleanup.cleanedUp, true);
    assert.ok(report.planAnswers.requests <= PLAN_REQUEST_LIMIT);
});

test("no plan case sends mail, invites a person or changes a setting, a role or a member, and each is a valid request", () => {
    const context = { projectId: "p", projectName: "zz-project", taskId: "t", taskName: "zz-task", entryId: "e", userId: "u", name: "zz-name", now: 0,
        entry: { start: "2026-12-20T10:00:00Z", end: "2026-12-20T10:01:00Z" } };
    for (const [action, input] of PARTS.flatMap((part) => part.cases)) {
        assert.equal(NEVER_SENT[action], undefined, action);
        assert.deepEqual(operationInputProblems(operations().get(action), { workspaceId: "w", ...input(context) }), [], action);
    }
    for (const action of ["workspaces.addUser", "workspaces.addLimitedUsersWithInfo", "users.giveRole", "scheduling.publish",
        "invoiceSettings.update", "workspaces.updateCostRate", "workspaces.updateUserHourlyRate", "memberProfiles.update"]) {
        assert.ok(NEVER_SENT[action], action);
    }
});

test("the evidence takes the answers of a report, the newer one of each request", () => {
    const evidence = { context: { featureSubscriptionType: "FREE_2026" }, rows: [] };
    const answer = { action: "projects.create", condition: "billable = true", method: "POST", path: "/p", request: { body: { billable: true } } };
    const report = (startedAt, rows) => ({ startedAt, workspace: { plan: "FREE_2026" }, planAnswers: { rows } });
    const first = mergeReport(evidence, report("2026-12-22T01:00:00Z", [
        { ...answer, status: 400, code: 400, message: "This feature (BILLABLE_HOURS) is not available on your current plan." },
        { action: "invoices.get", method: "GET", path: "/i", request: {}, status: 400, code: 501, message: "Invoice doesn't belong to Workspace" },
    ]));
    assert.deepEqual(first.rows.map((row) => [row.case, row.when, row.outcome]),
        [["projects.create", { billable: true }, "refused"], ["invoices.get", undefined, "other"]]);
    const next = mergeReport(first, report("2026-12-23T01:00:00Z", [{ ...answer, status: 201 }]));
    assert.deepEqual(next.rows.map((row) => [row.case, row.status, row.outcome, row.response]).at(0), ["projects.create", 201, "answered", undefined]);
    assert.equal(mergeReport(next, report("2026-12-22T01:00:00Z", [{ ...answer, status: 400, message: "plan" }])).rows[0].status, 201);
    assert.throws(() => mergeReport(evidence, { workspace: { plan: "PRO" } }), /plan PRO/);
});
