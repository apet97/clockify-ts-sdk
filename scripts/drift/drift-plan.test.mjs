// The drift run on a workspace whose plan lacks paid features.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { createClockifyEmulator } from "../../testkit/index.mjs";
import { operationInputProblems, operations } from "../../wrapper/dist/esm/operations.js";
import { PLAN_REQUIREMENTS } from "../../wrapper/dist/esm/internal/capability-data.js";
import { NEVER_SENT, PLAN_PARTS, PLAN_REQUEST_LIMIT } from "./plan-answers.mjs";
import { drift, livePart, TWIN_WORKSPACE_ID } from "./run.mjs";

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

for (const part of PLAN_PARTS.keys()) {
    test(`part ${part + 1} fits in the 30 requests that the FREE plan allows in an hour`, async () => {
        const free = planTwin("FREE", {});
        assert.equal(free.twin.rateLimit.limit, 30);
        const { report, exitCode, markdown } = await run(free, { part });
        assert.equal(exitCode, 0);
        assert.deepEqual(free.replies.filter((reply) => reply.status === 429), []);
        // Live, two more reads check the wall-clock bounds of a user whose zone has an offset; the twin's user is in UTC.
        const counted = free.replies.filter((reply) => reply.host === "api.clockify.me" && !reply.path.endsWith("/user")).length;
        assert.ok(counted + (part === 0 ? 2 : 0) <= 30, `${counted} requests to the API host`);
        assert.equal(report.cleanup.cleanedUp, true);
        assert.equal(report.part, part + 1);
        assert.match(markdown, new RegExp(`- Part ${part + 1} of the suite`));
        assert.equal(report.steps.some((s) => s.action === "tags.create"), part === 0, "part 1 checks the model");
        assert.ok(report.planAnswers.unmeasured.some((row) => row.reason === `part ${(part + 1) % 3 + 1} of 3 asks it`));
        // The reports have a quota of their own, so the part that checks the model asks nothing else of the API host.
        const asked = new Set(report.planAnswers.rows.map((row) => row.action));
        if (part === 0) assert.ok([...asked].every((action) => /[rR]eport/.test(action)), [...asked].join());
    });
}

test("runs that a person starts take turns, the weekly run checks the model, and a plan with a large quota does everything", async () => {
    const parts = [7, 8, 9].map((run) => livePart({ GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_NUMBER: String(run) }));
    assert.deepEqual([...parts].sort(), [0, 1, 2]);
    assert.equal(livePart({ GITHUB_EVENT_NAME: "schedule", GITHUB_RUN_NUMBER: "8" }), 0);
    assert.equal(livePart({}), 0);
    const { report } = await run(planTwin("PRO"), { part: 2 });
    assert.equal(report.part, null);
    assert.ok(report.steps.some((s) => s.action === "tags.create"));
});

test("a spent quota stops the plan cases", async () => {
    const free = planTwin("FREE");
    let asked = 0;
    const limited = async (input, init) => {
        if (!new URL(new Request(input, init).url).pathname.endsWith("/user-groups")) return free.fetch(input, init);
        asked += 1;
        return Response.json({ code: 429, message: "Too Many Requests" }, { status: 429 });
    };
    const { report } = await run({ fetch: limited }, { part: 2 });
    assert.equal(asked, 1);
    assert.match(report.planAnswers.unmeasured.find((row) => row.action === "userGroups.list").reason, /^no answer: status 429, code 429, Too Many Requests$/);
    assert.match(report.planAnswers.unmeasured.find((row) => row.action === "invoices.list").reason, /quota of the workspace is spent/);
});

test("a marked tag of a crashed run is removed under the FREE quota too", async () => {
    const free = planTwin("FREE", {});
    const name = `clockify-drift-probe-${Date.now() - 2 * 3_600_000}-0a1b2c3d`;
    free.twin.state.tags.push({ id: "b".repeat(24), name, workspaceId: TWIN_WORKSPACE_ID, archived: false });
    const { report } = await run(free, { part: 0 });
    assert.equal(report.cleanup.sweptLeftovers, 1);
    assert.equal(free.twin.state.tags.some((tag) => tag.name === name), false);
    assert.deepEqual(free.replies.filter((reply) => reply.status === 429), []);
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
    const context = { projectId: "p", projectName: "zz-project", taskId: "t", taskName: "zz-task", entryId: "e", userId: "u", name: "zz-name", now: 0,
        entry: { start: "2026-12-20T10:00:00Z", end: "2026-12-20T10:01:00Z" } };
    for (const [action, input] of PLAN_PARTS.flat()) {
        assert.equal(NEVER_SENT[action], undefined, action);
        assert.deepEqual(operationInputProblems(operations().get(action), { workspaceId: "w", ...input(context) }), [], action);
    }
    for (const action of ["workspaces.addUser", "workspaces.addLimitedUsersWithInfo", "users.giveRole", "scheduling.publish",
        "invoiceSettings.update", "workspaces.updateCostRate", "workspaces.updateUserHourlyRate", "memberProfiles.update"]) {
        assert.ok(NEVER_SENT[action], action);
    }
});
