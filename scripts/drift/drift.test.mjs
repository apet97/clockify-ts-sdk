import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createClockifyEmulator } from "../../testkit/index.mjs";
import { compareReply, indexModel, loadModel, plantExpectation } from "./expect.mjs";
import { buildReport, renderMarkdown } from "./report.mjs";
import { drift, TWIN_WORKSPACE_ID } from "./run.mjs";

const checks = (report) => report.steps.flatMap((s) => s.checks.map((c) => ({ ...c, action: s.action })));

test("the unaltered model passes against the twin and cleans up its own records", async () => {
    const twin = createClockifyEmulator({ role: "owner", workspaceId: TWIN_WORKSPACE_ID, rateLimit: false });
    const seeded = { tags: twin.state.tags.length, projects: twin.state.projects.length };
    const { report, exitCode } = await drift({ mode: "twin", suiteOptions: { fetch: twin.fetch } });
    assert.equal(report.verdict, "pass");
    assert.equal(exitCode, 0);
    assert.ok(report.totals.pass > 100);
    assert.equal(report.cleanup.cleanedUp, true);
    for (const kind of ["status", "presence", "nullable", "echo", "generated", "filter", "shape", "visibility", "clears", "assumption"]) {
        assert.ok(checks(report).some((c) => c.check === kind && c.result === "pass"), `a passing ${kind} check`);
    }
    for (const action of ["projects.create", "projects.update", "tasks.create", "timeEntries.create", "timeEntries.listForUser", "timeEntries.delete"]) {
        assert.ok(report.steps.some((s) => s.action === action), `probes ${action}`);
    }
    assert.deepEqual({ tags: twin.state.tags.length, projects: twin.state.projects.length }, seeded, "no marked record left behind");
    assert.equal(twin.state.entries.some((e) => String(e.description).startsWith("clockify-drift-probe-")), false);
});

test("the report shows which model claims and SDK assumptions were checked and why the rest were not", async () => {
    const { report, markdown } = await drift({ mode: "twin" });
    const { coverage } = report;
    assert.ok(coverage.totals.checked > 500, `checked ${coverage.totals.checked}`);
    assert.equal(coverage.totals.claims, Object.entries(coverage.totals).filter(([k]) => k !== "claims").reduce((sum, [, n]) => sum + n, 0));
    assert.ok(coverage.checkedClaims.includes("updateProject.omit.billable"));
    const status = Object.fromEntries(coverage.assumptions.map((a) => [a.id, a]));
    for (const id of ["clears.project-billable", "paging.origin", "paging.last-page", "paging.cap", "money.minor-units", "entries.window", "reports.seconds", "errors.numeric-code"]) assert.equal(status[id].status, "pass", id);
    assert.match(status["entries.wall-clock"].reason, /no offset/);
    assert.match(status["rate.limit"].reason, /429/);
    assert.match(markdown, /## SDK assumptions/);
    assert.match(markdown, /## Model coverage\n\n\d+ of \d+ model claims were checked/);
    assert.match(markdown, /\| clears \| 1 \|/);
});

test("a planted change in an update-clears claim is drift", async () => {
    const claim = "updateProject.omit.billable";
    const { report, exitCode } = await drift({ mode: "twin", plant: [`${claim}={"field":"billable","onOmit":"reset","to":true}`] });
    assert.equal(exitCode, 1);
    const found = checks(report).filter((c) => c.result === "drift");
    assert.deepEqual(found.map((c) => [c.action, c.check, c.claim]), [["projects.update", "clears", claim], ["projects.get", "assumption", claim]]);
});

test("a planted page origin is drift", async () => {
    const { report, exitCode } = await drift({ mode: "twin", plant: ["paging.start=2"] });
    assert.equal(exitCode, 1);
    const found = checks(report).filter((c) => c.result === "drift");
    assert.deepEqual(found.map((c) => [c.assumption, c.observed]), [["paging.origin", "1, 0, 0 rows"]]);
});

/** The twin's user list answered as if the user lived in Tokyo and Clockify read bounds one way or the other. */
function zonedTwin(reading) {
    const twin = createClockifyEmulator({ role: "owner", workspaceId: TWIN_WORKSPACE_ID, rateLimit: false });
    const shift = 9 * 3_600_000;
    const fetch = async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        if (request.method === "GET" && /\/user\/[^/]+\/time-entries$/.test(url.pathname) && reading === "wall-clock") {
            for (const key of ["start", "end"]) {
                const bound = url.searchParams.get(key);
                if (bound) url.searchParams.set(key, new Date(Date.parse(bound) - shift).toISOString());
            }
            return twin.fetch(new Request(url, request));
        }
        const response = await twin.fetch(request);
        if (request.method === "GET" && url.pathname.endsWith("/v1/user")) {
            const body = await response.json();
            return Response.json({ ...body, settings: { ...body.settings, timeZone: "Asia/Tokyo" } }, { status: response.status, headers: response.headers });
        }
        return response;
    };
    return fetch;
}

for (const [reading, verdict] of [["wall-clock", "pass"], ["instant", "drift"]]) {
    test(`entry list bounds read as ${reading} are ${verdict} against the wall-clock assumption`, async () => {
        const { report } = await drift({ mode: "twin", suiteOptions: { fetch: zonedTwin(reading) } });
        const wall = report.coverage.assumptions.find((a) => a.id === "entries.wall-clock");
        assert.equal(wall.status, verdict);
        assert.equal(report.coverage.assumptions.find((a) => a.id === "entries.window").status, "pass");
    });
}

/** The twin with its report replies changed, as if Clockify had changed them. */
function changedReports(change) {
    const twin = createClockifyEmulator({ role: "owner", workspaceId: TWIN_WORKSPACE_ID, rateLimit: false });
    const fetch = async (input, init) => {
        const request = new Request(input, init);
        const response = await twin.fetch(request);
        if (!/\/reports\/(detailed|summary)$/.test(new URL(request.url).pathname)) return response;
        return Response.json(JSON.parse(change(await response.text())), { status: response.status });
    };
    return { twin, fetch };
}

test("a report that counts milliseconds or renames its total is drift, and the marked entry is gone afterwards", async () => {
    for (const change of [
        (text) => text.replaceAll(/"(duration|totalTime)":60\b/g, '"$1":60000'),
        (text) => text.replaceAll('"totalTime"', '"totalSeconds"'),
    ]) {
        const { twin, fetch } = changedReports(change);
        const { report, exitCode } = await drift({ mode: "twin", suiteOptions: { fetch } });
        assert.equal(exitCode, 1);
        assert.equal(report.coverage.assumptions.find((a) => a.id === "reports.seconds").status, "drift");
        assert.ok(checks(report).filter((c) => c.result === "drift").every((c) => /^reports\./.test(c.action)));
        assert.equal(twin.state.entries.some((e) => String(e.description).startsWith("clockify-drift-probe-")), false);
    }
});

test("a report that does not show the entry yet is read again, and is inconclusive when it never does", async () => {
    // Clockify's own empty replies: a detailed report has totals [null], a summary report has [] (reports recordings).
    const empty = { detailed: { timeentries: [], totals: [null] }, summary: { groupOne: [], totals: [] } };
    for (const [late, reads, status] of [["detailed", 1, "pass"], ["summary", 1, "pass"], ["detailed", 9, "inconclusive"], ["summary", 9, "inconclusive"]]) {
        let left = reads;
        const { fetch } = changedReports((text) => {
            const reply = JSON.parse(text);
            const kind = reply.timeentries ? "detailed" : "summary";
            return kind === late && left-- > 0 ? JSON.stringify({ ...reply, ...empty[kind] }) : text;
        });
        const { report, exitCode } = await drift({ mode: "twin", suiteOptions: { fetch } });
        assert.equal(report.coverage.assumptions.find((a) => a.id === "reports.seconds").status, status, `${late} is ${reads} reads late`);
        assert.equal(exitCode, status === "pass" ? 0 : 2);
    }
});

test("a refused report is inconclusive with its status, not an entry that is missing", async () => {
    const twin = createClockifyEmulator({ role: "owner", workspaceId: TWIN_WORKSPACE_ID, rateLimit: false });
    const fetch = async (input, init) => {
        const request = new Request(input, init);
        return /\/reports\/summary$/.test(new URL(request.url).pathname) ? Response.json({ message: "Forbidden", code: 403 }, { status: 403 }) : twin.fetch(request);
    };
    const { report } = await drift({ mode: "twin", suiteOptions: { fetch } });
    const check = checks(report).find((c) => c.assumption === "reports.seconds");
    assert.deepEqual([check.result, check.observed], ["inconclusive", "status 403"]);
});

test("a planted field expectation is drift although the status is unchanged", async () => {
    const claim = "postWorkspacesWorkspaceIdTags.presence.response.archived";
    const { report, markdown, exitCode } = await drift({
        mode: "twin",
        plant: [`${claim}={"field":"response.color","presence":"always"}`],
    });
    assert.equal(report.verdict, "drift");
    assert.equal(exitCode, 1);
    const found = checks(report).filter((c) => c.result === "drift");
    // Both marked tag creates carry the planted expectation.
    assert.deepEqual(found.map((c) => [c.action, c.check, c.claim]), [["tags.create", "presence", claim], ["tags.create", "presence", claim]]);
    assert.ok(checks(report).some((c) => c.action === "tags.create" && c.check === "status" && c.result === "pass"));
    assert.match(markdown, /response\.color \| present \| absent on 1\/1/);
});

test("a planted status expectation is drift", async () => {
    const claim = "getWorkspacesWorkspaceIdTagsTagId.outcome.ae78ef73b69df9a04cde";
    const { report } = await drift({ mode: "twin", plant: [`${claim}={"status":404}`] });
    assert.equal(report.verdict, "drift");
    const found = checks(report).find((c) => c.result === "drift");
    assert.deepEqual([found.check, found.expected, found.observed], ["status", [404], 200]);
});

test("a plant the suite cannot check is refused, not dropped", async () => {
    const claim = "postWorkspacesWorkspaceIdTags.presence.response.archived";
    for (const value of ['{"field":"response.archived","presence":"never"}', '{"field":"response.archived","presence":"sometimes"}', '"always"']) {
        await assert.rejects(drift({ mode: "twin", plant: [`${claim}=${value}`] }), /cannot plant .*(presence is checked only|must be a JSON object)/s, value);
    }
    await assert.rejects(drift({ mode: "twin", plant: [`${claim}={not json`] }), /--plant expects/);
    await assert.rejects(drift({ mode: "twin", plant: ["no.such.claim={}"] }), /no claim no\.such\.claim/);
    const model = loadModel();
    const outcome = "getWorkspacesWorkspaceIdTagsTagId.outcome.ae78ef73b69df9a04cde";
    assert.throws(() => plantExpectation(model, outcome, { status: "404" }), /integer "status"/);
    assert.equal(plantExpectation(model, outcome, { status: 404 }).value.status, 404);
    assert.throws(() => plantExpectation(model, "updateProject.omit.billable", { field: "billable", onOmit: "keep" }), /a clear is checked only/);
    assert.throws(() => plantExpectation(model, "paging.start", 0), /positive integer/);
});

test("the CLI exits non-zero with a clear message for an uncheckable plant", () => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./run.mjs", import.meta.url)), "--twin", "--plant",
        'postWorkspacesWorkspaceIdTags.presence.response.archived={"field":"response.archived","presence":"never"}'], { encoding: "utf8" });
    assert.equal(result.status, 3, result.stderr);
    assert.match(result.stderr, /^drift: cannot plant postWorkspacesWorkspaceIdTags\.presence\.response\.archived=.*presence is checked only/);
    assert.doesNotMatch(result.stderr, /at .*\.mjs:\d+/, "no stack trace");
    assert.equal(result.stdout, "");
});

function countingFetch() {
    const calls = [];
    const fetch = async (input) => {
        calls.push(String(input instanceof Request ? input.url : input));
        throw new Error("no network in tests");
    };
    return { calls, fetch };
}

test("missing credentials are inconclusive and send nothing", async () => {
    const original = globalThis.fetch;
    const counter = countingFetch();
    globalThis.fetch = counter.fetch;
    try {
        const { report, exitCode } = await drift({ mode: "live", env: { CLOCKIFY_API_KEY: "stale-default", CLOCKIFY_WORKSPACE_ID: TWIN_WORKSPACE_ID } });
        assert.equal(report.verdict, "inconclusive");
        assert.equal(exitCode, 2);
        assert.match(report.reason, /CLOCKIFY_DRIFT_API_KEY/);
        assert.equal(counter.calls.length, 0);
    } finally {
        globalThis.fetch = original;
    }
});

test("a key that Clockify refuses is inconclusive, and the report gives Clockify's reason", async () => {
    const refused = async () => Response.json({ message: "Api key does not exist", code: 4003 }, { status: 401 });
    const { report, markdown, exitCode } = await drift({
        mode: "live",
        env: { CLOCKIFY_DRIFT_API_KEY: "refused-key", CLOCKIFY_DRIFT_WORKSPACE_ID: TWIN_WORKSPACE_ID },
        suiteOptions: { fetch: refused, minIntervalMs: 0, retryDelayMs: 1 },
    });
    assert.equal(report.verdict, "inconclusive");
    assert.equal(exitCode, 2);
    assert.match(markdown, /users\.getCurrentUser.*401.*Api key does not exist/);
    assert.doesNotMatch(markdown, /refused-key/);
});

test("an unpinned workspace is refused before anything is sent", async () => {
    const original = globalThis.fetch;
    const counter = countingFetch();
    globalThis.fetch = counter.fetch;
    try {
        const { report, exitCode } = await drift({
            mode: "live",
            env: { CLOCKIFY_DRIFT_API_KEY: "k", CLOCKIFY_DRIFT_WORKSPACE_ID: "0123456789abcdef01234567" },
        });
        assert.equal(report.verdict, "refused");
        assert.equal(exitCode, 3);
        assert.equal(counter.calls.length, 0);
    } finally {
        globalThis.fetch = original;
    }
});

test("a live run redacts the key, the workspace ID and the run marker", async () => {
    const twin = createClockifyEmulator({ role: "owner", workspaceId: TWIN_WORKSPACE_ID, rateLimit: false });
    const original = globalThis.fetch;
    globalThis.fetch = twin.fetch;
    const key = "secret-drift-key-0042";
    try {
        const { report, markdown } = await drift({
            mode: "live",
            env: { CLOCKIFY_DRIFT_API_KEY: key, CLOCKIFY_DRIFT_WORKSPACE_ID: TWIN_WORKSPACE_ID },
            suiteOptions: { minIntervalMs: 0, retryDelayMs: 5 },
        });
        // Live runs do not use the twin exclusion list: any remaining twin gap shows as drift. The redaction holds either way.
        assert.ok(["pass", "drift"].includes(report.verdict), report.verdict);
        const text = JSON.stringify(report) + markdown;
        for (const secret of [key, TWIN_WORKSPACE_ID, "clockify-drift-probe-1"]) assert.ok(!text.includes(secret), `report leaks ${secret}`);
        for (const rows of [twin.state.tags, twin.state.projects]) {
            assert.equal(rows.some((t) => String(t.name).startsWith("clockify-drift-probe-")), false);
        }
    } finally {
        globalThis.fetch = original;
    }
});

test("rate limiting past the retry budget is inconclusive, not a pass", async () => {
    const { report, exitCode } = await drift({
        mode: "twin",
        twinOptions: { faults: [{ kind: "clockify-429", operation: "workspaces.get", remaining: 10, retryAfter: 0 }] },
    });
    assert.equal(report.verdict, "inconclusive");
    assert.equal(exitCode, 2);
    const step = report.steps.find((s) => s.action === "workspaces.get");
    assert.deepEqual([step.status, step.checks[0].result], [429, "inconclusive"]);
});

test("a server error on create is inconclusive and the create is sent once", async () => {
    let posts = 0;
    const twin = createClockifyEmulator({ role: "owner", workspaceId: TWIN_WORKSPACE_ID, rateLimit: false, faults: [{ kind: "before-write", operation: "tags.create", status: 503, remaining: 5 }] });
    const original = globalThis.fetch;
    globalThis.fetch = (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if ((init?.method ?? (input instanceof Request ? input.method : "GET")) === "POST" && url.endsWith("/tags")) posts += 1;
        return twin.fetch(input, init);
    };
    try {
        const { report } = await drift({
            mode: "live",
            env: { CLOCKIFY_DRIFT_API_KEY: "test-drift-key-0001", CLOCKIFY_DRIFT_WORKSPACE_ID: TWIN_WORKSPACE_ID },
            suiteOptions: { minIntervalMs: 0, retryDelayMs: 5, excluded: { "getWorkspaceInfo.nullable.response.costRate": "twin gap" } },
        });
        assert.equal(report.verdict, "inconclusive");
        assert.equal(posts, 1);
        assert.equal(report.steps.find((s) => s.action === "tags.create").checks[0].result, "inconclusive");
    } finally {
        globalThis.fetch = original;
    }
});

test("a request budget stop is inconclusive and still deletes the run's tag", async () => {
    const { report } = await drift({ mode: "twin", suiteOptions: { maxRequests: 4 } });
    assert.equal(report.verdict, "inconclusive");
    assert.match(report.reason, /request budget/);
    assert.equal(report.cleanup.cleanedUp, true);
});

test("empty lists and empty bodies are inconclusive, never a silent pass", () => {
    const ops = indexModel(loadModel());
    const context = { role: "owner", tokenType: "apiKey", environment: "production", region: "global" };
    const list = compareReply(ops.get("getWorkspacesWorkspaceIdClients"), context, { status: 200, body: [] });
    assert.ok(list.some((c) => c.result === "inconclusive" && /empty list/.test(c.reason)));
    assert.ok(!list.some((c) => c.result === "drift"));
    const empty = compareReply(ops.get("getWorkspaceInfo"), context, { status: 200, body: null });
    assert.deepEqual(empty.map((c) => c.result), ["pass", "inconclusive"]);
    const failed = compareReply(ops.get("getWorkspaceInfo"), context, { failure: "timeout" });
    assert.deepEqual(failed.map((c) => c.result), ["inconclusive"]);
});

test("the scheduled workflow feeds the drift env names, fails on any non-zero exit and uploads the report", async () => {
    const fs = await import("node:fs");
    const { default: YAML } = await import("yaml");
    const { DRIFT_ENV } = await import("./targets.mjs");
    const workflow = YAML.parse(fs.readFileSync(new URL("../../.github/workflows/drift-live.yml", import.meta.url), "utf8"));
    assert.ok(workflow.on.schedule?.length && "workflow_dispatch" in workflow.on);
    const steps = workflow.jobs["drift-live"].steps;
    const probe = steps.find((s) => /npm run drift:live -- --out drift-report/.test(s.run ?? ""));
    assert.ok(probe, "a step runs drift:live with --out");
    assert.equal(probe["continue-on-error"], undefined, "drift must fail the job");
    assert.deepEqual(Object.keys(probe.env).sort(), Object.values(DRIFT_ENV).sort());
    assert.ok(steps.every((s) => !/\$\{\{\s*secrets\./.test(s.run ?? "")), "no secret is interpolated into a shell line");
    const upload = steps.find((s) => (s.uses ?? "").startsWith("actions/upload-artifact@"));
    assert.ok(upload && steps.indexOf(upload) > steps.indexOf(probe) && /!cancelled\(\)/.test(upload.if));
    assert.equal(upload.with.path, "drift-report/");
});

test("a one-of outcome passes any listed answer and calls a new answer drift", () => {
    const context = { role: "owner", tokenType: "apiKey", environment: "developer", state: { emptyBody: true } };
    const claim = {
        id: "createProjectFromTemplate.empty-body.outcome", family: "errors", label: "observed", subject: "outcome",
        context: { role: "owner", tokenType: "apiKey", environment: "developer", state: { emptyBody: true } },
        value: { oneOf: [
            { status: 400, code: 501, message: "Template project id is required." },
            { status: 400, code: 501, message: "Project name is required" },
            { status: 404, code: 404, message: "PROJECT with ID '{id}' not found" },
        ], samples: 5 },
    };
    const op = { operationId: "createProjectFromTemplate", claims: [claim] };
    const results = (body, status = 400) => compareReply(op, context, { status, body }).map((c) => c.result);
    assert.deepEqual(results({ code: 501, message: "Project name is required" }), ["pass"]);
    assert.deepEqual(results({ code: 501, message: "Template project id is required." }), ["pass"]);
    assert.deepEqual(results({ code: 404, message: "PROJECT with ID '65a1b2c3d4e5f6a7b8c9d0e1' not found" }, 404), ["pass"]);
    assert.deepEqual(results({ code: 501, message: "Workspace is locked" }), ["drift"]);
    assert.deepEqual(results({ code: 502, message: "Project name is required" }), ["drift"]);
    assert.deepEqual(results({ code: 403, message: "Access Denied" }, 403), ["drift"]);
    const report = compareReply(op, context, { status: 400, body: { code: 501, message: "Workspace is locked" } })[0];
    assert.equal(report.observedMessage, "Workspace is locked", "an unlisted answer is reported with Clockify's sentence");
});

test("an unexpected refusal shows Clockify's numeric code and its sentence, without IDs or addresses", () => {
    const context = { role: "owner", tokenType: "apiKey", environment: "production" };
    const op = indexModel(loadModel()).get("createProject");
    const message = "Project limit reached for 64f0c0ffee64f0c0ffee64f0 | ask owner@example.com";
    const [check] = compareReply(op, context, { status: 400, body: { code: 400, message } });
    assert.deepEqual([check.check, check.result, check.observed, check.observedCode], ["status", "drift", 400, 400]);
    assert.equal(check.observedMessage, "Project limit reached for {id} | ask {address}");
    const run = { requests: 1, steps: [{ operationId: "createProject", action: "projects.create", status: 400, checks: [check] }] };
    const markdown = renderMarkdown(buildReport({ mode: "live", run, startedAt: "", finishedAt: "" }));
    assert.match(markdown, /\| projects\.create \| status \|  \| 201 \| 400 \(code 400\) \| [^|]+ \| Clockify said: Project limit reached for \{id\}   ask \{address\} \|/);
    // An expected reply carries no sentence.
    const [pass] = compareReply(op, context, { status: 201, body: { id: "p", message: "never shown" } });
    assert.deepEqual([pass.result, pass.observedMessage], ["pass", undefined]);
});
