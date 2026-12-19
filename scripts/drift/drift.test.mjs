import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createClockifyEmulator } from "../../testkit/index.mjs";
import { compareReply, indexModel, loadModel, plantExpectation } from "./expect.mjs";
import { drift, TWIN_WORKSPACE_ID } from "./run.mjs";

const checks = (report) => report.steps.flatMap((s) => s.checks.map((c) => ({ ...c, action: s.action })));

test("the unaltered model passes against the twin and cleans up its own tag", async () => {
    const { report, exitCode } = await drift({ mode: "twin" });
    assert.equal(report.verdict, "pass");
    assert.equal(exitCode, 0);
    assert.ok(report.totals.pass > 100);
    assert.equal(report.cleanup.cleanedUp, true);
    for (const kind of ["status", "presence", "nullable", "echo", "generated", "filter", "shape", "visibility"]) {
        assert.ok(checks(report).some((c) => c.check === kind && c.result === "pass"), `a passing ${kind} check`);
    }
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
    assert.deepEqual(found.map((c) => [c.action, c.check, c.claim]), [["tags.create", "presence", claim]]);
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
    const twin = createClockifyEmulator({ role: "owner", workspaceId: TWIN_WORKSPACE_ID });
    const original = globalThis.fetch;
    globalThis.fetch = twin.fetch;
    const key = "secret-drift-key-0042";
    try {
        const { report, markdown } = await drift({
            mode: "live",
            env: { CLOCKIFY_DRIFT_API_KEY: key, CLOCKIFY_DRIFT_WORKSPACE_ID: TWIN_WORKSPACE_ID },
            suiteOptions: { minIntervalMs: 0, retryDelayMs: 5 },
        });
        // Live runs do not use the twin exclusion list, so the twin's own gap shows as drift here.
        assert.equal(report.verdict, "drift");
        const text = JSON.stringify(report) + markdown;
        for (const secret of [key, TWIN_WORKSPACE_ID, "clockify-drift-probe-1"]) assert.ok(!text.includes(secret), `report leaks ${secret}`);
        assert.equal(twin.state.tags.some((t) => String(t.name).startsWith("clockify-drift-probe-")), false);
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
    const twin = createClockifyEmulator({ role: "owner", workspaceId: TWIN_WORKSPACE_ID, faults: [{ kind: "before-write", operation: "tags.create", status: 503, remaining: 5 }] });
    const original = globalThis.fetch;
    globalThis.fetch = (input, init) => {
        if ((init?.method ?? (input instanceof Request ? input.method : "GET")) === "POST") posts += 1;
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
