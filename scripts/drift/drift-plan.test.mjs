// The drift run on a workspace whose plan lacks paid features.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { createClockifyEmulator } from "../../testkit/index.mjs";
import { operationInputProblems, operations } from "../../wrapper/dist/esm/operations.js";
import { PLAN_REQUIREMENTS } from "../../wrapper/dist/esm/internal/capability-data.js";
import { NEVER_SENT, PARTS, PLAN_REQUEST_LIMIT, UNDO } from "./plan-answers.mjs";
import { EVIDENCE, mergeReport } from "./plan-evidence.mjs";
import { HOURLY_BUDGET } from "./suite.mjs";
import { drift, partAt, TWIN_WORKSPACE_ID } from "./run.mjs";

const checks = (report) => report.steps.flatMap((s) => s.checks.map((c) => ({ ...c, action: s.action })));
const recorded = JSON.parse(readFileSync(EVIDENCE, "utf8")).rows;
const row = (action, when) => recorded.find((each) => each.case === action && JSON.stringify(each.when) === JSON.stringify(when));
// Recorded on the production workspace after its trial ended: the first names the feature, the second does not.
const refusal = row("projects.create", { billable: true }).response;
const rateRefusal = row("projects.updateUserHourlyRate");

const isRate = ({ url }) => /\/projects\/[^/]+\/users\/[^/]+\/hourly-rate$/.test(new URL(url).pathname);

/** A twin on `plan` that refuses a billable project and a project rate as production did. `replies` lists each request with its status. */
function planTwin(plan, options = { rateLimit: false }) {
    const twin = createClockifyEmulator({ role: "owner", workspaceId: TWIN_WORKSPACE_ID, plan, ...options });
    const replies = [];
    const fetch = async (input, init) => {
        const request = new Request(input, init);
        const { host, pathname: path } = new URL(request.url);
        const billable = request.method === "POST" && path.endsWith("/projects") && (await request.clone().json()).billable === true;
        const reply = billable ? Response.json(refusal, { status: 400 }) : isRate(request) ? Response.json(rateRefusal.response, { status: rateRefusal.status }) : await twin.fetch(request);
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
    assert.deepEqual(missing.map((c) => [c.action, c.field, c.observed]), [["projects.create", "billable", undefined], ["projects.updateUserHourlyRate", undefined, 403]]);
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

/** The twin with one reply replaced: `answer(request)` gives the reply, or undefined to ask the twin. */
const replacing = (twin, answer) => ({ ...twin, fetch: async (input, init) => {
    const request = new Request(input, init);
    return await answer(request) ?? twin.fetch(request);
} });
const drifted = (report) => checks(report).filter((c) => c.result === "drift").map((c) => [c.action, c.observed]);

test("a refusal of a gated operation that is not the recorded one stays drift", async () => {
    for (const [status, body] of [[404, { code: 404, message: "No static resource." }], [400, { code: 501, message: "amount must be a string" }],
        [405, { code: 405, message: "Method not allowed" }], [403, { code: 501, message: "Access Denied" }]]) {
        const { report, exitCode } = await run(replacing(planTwin("FREE"), (request) => isRate(request) ? Response.json(body, { status }) : undefined), { maxPlanRequests: 0 });
        assert.deepEqual(drifted(report), [["projects.updateUserHourlyRate", status]]);
        assert.equal(exitCode, 1);
    }
});

test("a refusal for an absent feature is drift where the plan table does not gate the request", async () => {
    for (const [path, flag, action] of [["/projects", "PROJECT_BUDGET", "projects.create"], ["/tags", "CUSTOM_FIELDS", "tags.create"]]) {
        const { report, exitCode } = await run(replacing(planTwin("FREE"), (request) => request.method === "POST" && new URL(request.url).pathname.endsWith(path) ?
            Response.json({ code: 400, message: refusal.message.replace("BILLABLE_HOURS", flag) }, { status: 400 }) : undefined), { maxPlanRequests: 0 });
        assert.ok(drifted(report).some(([name, status]) => name === action && status === 400), action);
        assert.equal(exitCode, 1);
    }
});

test("a features list that lacks what the plan has is reported, excuses no refusal and starts no plan write", async () => {
    const paid = planTwin("ENTERPRISE");
    const { report, exitCode } = await run(replacing(paid, async (request) => {
        if (request.method !== "GET" || !new URL(request.url).pathname.endsWith("/workspaces/" + TWIN_WORKSPACE_ID)) return undefined;
        return Response.json({ ...await (await paid.twin.fetch(request)).json(), features: [] });
    }), { projectBody: { isPublic: true } });
    const [found] = checks(report).filter((c) => c.check === "features");
    assert.deepEqual([found.action, found.result], ["workspaces.get", "inconclusive"]);
    assert.match(found.observed, /BILLABLE_HOURS/);
    assert.deepEqual(report.workspace.features, [], "the report shows the list as Clockify sent it");
    assert.deepEqual(drifted(report), [["projects.updateUserHourlyRate", 403]]);
    assert.equal(exitCode, 1);
    assert.deepEqual([report.planAnswers.rows, report.planAnswers.requests], [[], 0]);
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

test("a workspace without the longer report range is asked for a report over 40 past days, and another one is not", async () => {
    const day = 86_400_000;
    const range = ({ dateRangeStart, dateRangeEnd }) => [dateRangeStart, dateRangeEnd].map((bound) => Date.parse(bound));
    const answer = { code: 400, message: "This feature (ONE_YEAR_RANGE_REPORTS) is not available on your current plan. Please upgrade to continue." };
    const ask = async (plan) => {
        const twin = replacing(planTwin(plan), async (request) => {
            if (!/\/reports\/(?:detailed|summary)$/.test(new URL(request.url).pathname)) return undefined;
            const [start, end] = range(await request.clone().json());
            return end - start > 31 * day ? Response.json(answer, { status: 400 }) : undefined;
        });
        return (await run(twin, { part: 0 })).report.planAnswers.rows.filter((each) => each.condition === "over31Days = true");
    };
    const rows = await ask("FREE");
    assert.deepEqual(rows.map((each) => [each.action, each.status, each.message]), ["reports.detailed", "reports.summary"].map((action) => [action, 400, answer.message]));
    for (const { features, request: { body } } of rows) {
        // The range is the only paid part of the request, so the answer is about the range.
        assert.deepEqual([...features].sort(), ["ONE_YEAR_RANGE_REPORTS", "UNLIMITED_REPORTS"]);
        const [start, end] = range(body);
        assert.equal(end - start, 40 * day);
        assert.ok(end < Date.now());
        assert.equal(body.exportType, "JSON");
    }
    assert.deepEqual(rows[0].request.body.detailedFilter, { page: 1, pageSize: 1 });
    assert.deepEqual(await ask("BASIC"), []);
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
    // The report host has a limit of its own, which can be spent too.
    for (const [part, reportsRefuse] of [[1, false], [1, true], [3, false]]) {
        const free = planTwin("FREE");
        let count = 0;
        let late = 0;
        const limited = (input, init) => {
            if (count === 15) late += 1;
            if (new URL(input.url ?? input).host !== "api.clockify.me") {
                return reportsRefuse ? Response.json({ code: 429, message: "Too many requests" }, { status: 429 }) : free.fetch(input, init);
            }
            count += 1;
            return count <= 14 ? free.fetch(input, init)
                : Response.json({ code: 4290, message: "Too many requests" }, { status: 429, headers: { "Retry-After": "120", "X-Other": "no" } });
        };
        const { report, exitCode } = await run({ fetch: limited }, { part });
        assert.deepEqual([count, late], [15, 0], "nothing is sent after the 429");
        assert.equal(exitCode, 2);
        assert.match(report.reason, /hourly request limit/);
        assert.deepEqual(report.rateLimit, { status: 429, host: "api.clockify.me", afterRequests: 14,
            body: '{"code":4290,"message":"Too many requests"}', headers: { "retry-after": "120" } });
        assert.equal(report.cleanup.cleanedUp, false, "the report says that records stay");
        assert.ok(marked(free).length > 0);
    }
});

test("a 429 before the plan is known ends the run after that one request", async () => {
    for (const [allowed, sent] of [[0, 1], [1, 2]]) {
        const free = planTwin("FREE");
        let count = 0;
        const spent = (input, init) => (count += 1) > allowed ? Response.json({ code: 429, message: "Too many requests" }, { status: 429 }) : free.fetch(input, init);
        const { report, exitCode } = await run({ fetch: spent }, { part: 1 });
        assert.equal(count, sent);
        assert.equal(exitCode, 2);
        assert.equal(report.totals.requests, sent, "the report counts what was sent");
        assert.match(report.reason, /429.*before its plan was known/);
        assert.deepEqual([report.rateLimit.status, report.steps[sent - 1].status], [429, 429]);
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

test("the deletions come first: with ten leftovers the run still deletes its own records inside the limit", async () => {
    const free = planTwin("FREE", {});
    for (let index = 0; index < 10; index += 1) {
        free.twin.state.tags.push({ id: String(index).repeat(24), name: marker(hour + index), workspaceId: TWIN_WORKSPACE_ID, archived: false });
    }
    const { report } = await run(free, { part: 1 });
    assert.equal(report.cleanup.sweptLeftovers, 10);
    assert.ok(apiRequests(free) <= HOURLY_BUDGET, `${apiRequests(free)} requests`);
    assert.deepEqual(marked(free), []);
    assert.equal(report.cleanup.cleanedUp, true);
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

const pathOf = (request) => new URL(request.url).pathname.replace(/^.*\/workspaces\/[^/]+/, "");
// What a list of each kind looks like, with the field that holds the marker.
const lists = {
    "/invoices": ["number", (rows) => ({ total: rows.length, invoices: rows })],
    "/expenses": ["notes", (rows) => ({ expenses: { count: rows.length, expenses: rows } })],
    "/expenses/categories": ["name", (rows) => ({ count: rows.length, categories: rows })],
    "/holidays": ["name", (rows) => rows],
    "/time-off/policies": ["name", (rows) => rows],
    "/shared-reports": ["name", (rows) => ({ count: rows.length, reports: rows })],
    "/custom-fields": ["name", (rows) => rows],
    "/scheduling/assignments/all": ["note", (rows) => rows],
};

test("each plan case that creates a record can delete it", () => {
    for (const [action] of PARTS.flatMap((part) => part.cases)) {
        if (/\.create/.test(action)) assert.ok(UNDO[action], action);
    }
});

test("an invoice, an expense or a project from a template that Clockify accepts after all is deleted", async () => {
    for (const [path, removal] of [["/invoices", "/invoices/"], ["/expenses", "/expenses/"], ["/projects/from-template", "/projects/"]]) {
        const id = "a".repeat(24);
        const deleted = [];
        const { report } = await run(replacing(planTwin("FREE"), (request) => {
            if (request.method === "POST" && pathOf(request) === path) return Response.json({ id }, { status: 201 });
            if (pathOf(request) !== removal + id) return undefined;
            if (request.method === "DELETE") deleted.push(path);
            return Response.json({ id });
        }));
        assert.deepEqual(deleted, [path]);
        assert.equal(report.cleanup.cleanedUp, true);
    }
});

test("a create without a clear reply counts as a possible leftover", async () => {
    for (const path of ["/holidays", "/custom-fields", "/shared-reports", "/tags"]) {
        const lost = replacing(planTwin("FREE"), (request) => request.method === "POST" && pathOf(request) === path ? Response.json({ message: "Bad gateway" }, { status: 502 }) : undefined);
        assert.equal((await run(lost)).report.cleanup.cleanedUp, false, path);
    }
    const dropped = replacing(planTwin("FREE"), (request) => { if (request.method === "POST" && pathOf(request) === "/holidays") throw new TypeError("socket closed"); });
    assert.equal((await run(dropped)).report.cleanup.cleanedUp, false);
});

test("a run removes the marked records of each kind that an earlier run left behind, inside the limit", async () => {
    const old = marker(hour);
    const young = marker(60_000);
    const removedBy = async (options, twinOptions) => {
        const free = planTwin("FREE", twinOptions);
        const deleted = [];
        const { report } = await run(replacing(free, (request) => {
            const path = pathOf(request);
            const [list, id] = [path.replace(/\/recurring\/[0-9a-f]+$/, "/all").replace(/\/[0-9a-f]{24}$/, ""), /\/([0-9a-f]{24})$/.exec(path)?.[1]];
            const [field, wrap] = lists[list] ?? [];
            if (!field) return undefined;
            if (request.method === "GET" && !id) return Response.json(wrap([[old, "1"], [young, "2"], ["Mine", "3"]].map(([text, digit]) => ({ id: digit.repeat(24), [field]: text }))));
            if (request.method === "DELETE") deleted.push(list + " " + id[0]);
            return id ? Response.json({ id }) : undefined;
        }), options);
        return { report, free, deleted: deleted.sort() };
    };
    const all = await removedBy({});
    assert.deepEqual(all.deleted, Object.keys(lists).map((list) => list + " 1").sort());
    assert.equal(all.report.cleanup.sweptLeftovers, 8);
    // With an hourly limit a part looks for the kinds that its own cases create.
    const last = await removedBy({ part: 4 }, {});
    assert.deepEqual(last.deleted, Object.keys(lists).filter((list) => list !== "/shared-reports").map((list) => list + " 1").sort());
    assert.ok(last.report.totals.requests <= HOURLY_BUDGET);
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
