// The drift run on a workspace whose plan lacks paid features.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { createClockifyEmulator } from "../../testkit/index.mjs";
import { operationInputProblems, operations } from "../../wrapper/dist/esm/operations.js";
import { PLAN_REQUIREMENTS } from "../../wrapper/dist/esm/internal/capability-data.js";
import { NEVER_SENT, PLAN_CASES, PLAN_REQUEST_LIMIT } from "./plan-answers.mjs";
import { drift, TWIN_WORKSPACE_ID } from "./run.mjs";

const checks = (report) => report.steps.flatMap((s) => s.checks.map((c) => ({ ...c, action: s.action })));
// Recorded by the weekly run of 2026-12-22 on the production workspace after its trial ended.
const refusal = { code: 400, message: "This feature (BILLABLE_HOURS) is not available on your current plan. Please upgrade to continue." };

/** A twin on `plan` whose project create answers `billable: true` as production did. `sent` lists the requests. */
function planTwin(plan) {
    const twin = createClockifyEmulator({ role: "owner", workspaceId: TWIN_WORKSPACE_ID, rateLimit: false, plan });
    const sent = [];
    const fetch = async (input, init) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        const body = request.method === "GET" ? "" : await request.clone().text();
        sent.push({ method: request.method, path, body });
        if (request.method === "POST" && path.endsWith("/projects") && JSON.parse(body).billable === true) {
            return Response.json(refusal, { status: 400 });
        }
        return twin.fetch(request);
    };
    return { twin, sent, fetch };
}
const run = ({ fetch }, options) => drift({ mode: "twin", suiteOptions: { fetch, projectBody: { isPublic: true, billable: true }, ...options } });

test("a workspace without BILLABLE_HOURS passes, runs the other steps and names what it could not check", async () => {
    const free = planTwin("FREE");
    const { report, markdown, exitCode } = await run(free);
    assert.deepEqual(checks(report).filter((c) => c.result === "drift" || c.result === "inconclusive"), []);
    assert.equal(exitCode, 0);
    const [billable] = checks(report).filter((c) => c.result === "unavailable" && c.action === "projects.create");
    assert.deepEqual([billable.features, billable.observed, billable.observedCode], [["BILLABLE_HOURS"], 400, 400]);
    for (const action of ["tasks.create", "projects.updateUserHourlyRate", "timeEntries.create", "projects.update", "projects.delete"]) {
        assert.ok(report.steps.some((s) => s.action === action), `probes ${action}`);
    }
    const clears = report.coverage.assumptions.find((a) => a.id === "clears.project-billable");
    assert.deepEqual([clears.status, clears.reason], ["unchecked", "the workspace has no BILLABLE_HOURS feature"]);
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
    assert.deepEqual(found.map((c) => [c.action, c.check, c.observed, c.observedMessage]), [["projects.create", "status", 400, refusal.message]]);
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
    const first = planAnswers.rows[0];
    assert.deepEqual([first.action, first.condition, first.status, first.code, first.message], ["projects.create", "billable = true", 400, 400, refusal.message]);
    assert.deepEqual(first.request.body, { name: "{name}", isPublic: true, billable: true });
    assert.match(markdown, /\| projects\.create \| \{"name":"\{name\}","isPublic":true,"billable":true\} \|/);
    // Each gated operation has an answer or a reason.
    const covered = new Set([...planAnswers.rows, ...planAnswers.unmeasured].map((row) => row.action));
    for (const [action, rule] of Object.entries(PLAN_REQUIREMENTS)) if (rule.plan !== "FREE" || rule.when) assert.ok(covered.has(action), action);
    assert.ok(planAnswers.unmeasured.every((row) => row.reason));
    assert.doesNotMatch(JSON.stringify(report), /clockify-drift-probe-1|"[0-9a-f]{24}"/);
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
        if (path.endsWith("/user-groups") && request.method === "POST") return Response.json({ id: "a".repeat(24), name: "x" }, { status: 201 });
        if (path.endsWith("/user-groups/" + "a".repeat(24))) { deleted.push(request.method); return new Response(null, { status: 204 }); }
        return free.fetch(request);
    };
    const deleted = [];
    const { report } = await run({ fetch: accepting });
    assert.equal(report.planAnswers.rows.find((row) => row.action === "userGroups.create").status, 201);
    assert.deepEqual(deleted, ["DELETE"]);
    assert.equal(report.cleanup.cleanedUp, true);
    assert.ok(report.planAnswers.requests <= PLAN_REQUEST_LIMIT);
});

test("no plan case sends mail, invites a person or changes a setting, a role or a member, and each is a valid request", () => {
    const context = { projectId: "p", projectName: "zz-project", taskId: "t", entryId: "e", userId: "u", name: "zz-name", now: 0,
        entry: { start: "2026-12-20T10:00:00Z", end: "2026-12-20T10:01:00Z" } };
    for (const [action, input] of PLAN_CASES) {
        assert.equal(NEVER_SENT[action], undefined, action);
        assert.deepEqual(operationInputProblems(operations().get(action), { workspaceId: "w", ...input(context) }), [], action);
    }
    for (const action of ["workspaces.addUser", "workspaces.addLimitedUsersWithInfo", "users.giveRole", "scheduling.publish",
        "invoiceSettings.update", "workspaces.updateCostRate", "workspaces.updateUserHourlyRate", "memberProfiles.update"]) {
        assert.ok(NEVER_SENT[action], action);
    }
});
