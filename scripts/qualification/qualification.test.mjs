import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { loopbackFetch } from "./loopback-fetch.mjs";
import { runCase, summarize } from "./run.mjs";

// Loopback only. Each case starts the fault server, runs the workload in a child
// process against wrapper/dist, and returns the merged child and server counters.
// Timing is never asserted here; only counts and classifications are.
// QUALIFICATION_SDK=<dist dir> runs the checks against another build, for example one without a
// fix, to see the check that guards the fix fail.
const sdk = process.env.QUALIFICATION_SDK ? { sdk: path.resolve(process.env.QUALIFICATION_SDK) } : {};
const run = (workload, caseName, options = {}) => runCase({ workload, caseName, size: "tiny", ...sdk, ...options });

// W7: a 2xx whose body is cut mid-way is a ClockifyApiError that keeps the status, promotes to
// ClockifyConnectionError (connection_error), and may have been applied. A GET is sent again like
// any connection failure (default maxRetries 2: three requests); a POST is sent once. A refused
// connection never reaches the server, so the write definitely failed.
const W7_EXPECTED = {
    "reset-get": {
        errorClass: "ClockifyApiError", statusCode: 200, promotedClass: "ClockifyConnectionError",
        code: "connection_error", writeOutcome: "possibly-committed", dispatches: 3, serverHits: 3,
    },
    "reset-post": {
        errorClass: "ClockifyApiError", statusCode: 201, promotedClass: "ClockifyConnectionError",
        code: "connection_error", writeOutcome: "possibly-committed", dispatches: 1, serverHits: 1,
    },
    "refused-post": {
        errorClass: "ClockifyApiError", statusCode: null, promotedClass: "ClockifyConnectionError",
        code: "connection_error", writeOutcome: "definitely-failed", dispatches: 1, serverHits: 0,
    },
};

for (const [caseName, expected] of Object.entries(W7_EXPECTED)) {
    test(`W7 ${caseName}: ${expected.code}, ${expected.writeOutcome}, ${expected.serverHits} server hits`, async () => {
        const result = await run("W7", caseName);
        const { errorClass, statusCode, promotedClass, code, writeOutcome } = result.extra;
        assert.deepEqual(
            { errorClass, statusCode, promotedClass, code, writeOutcome, dispatches: result.dispatches, serverHits: result.server.requests },
            expected,
        );
    });
}

test("W6: aborting a fail-fast mapBounded with a per-call signal dispatches nothing after the abort", async () => {
    const result = await run("W6", "fail-fast");
    assert.ok(result.extra.inFlightAtAbort > 0, "the abort must land while calls are in flight");
    assert.ok(result.extra.unstarted > 0, "the abort must land before every item started");
    assert.equal(result.extra.dispatchesAfterAbort, 0);
});

test("W6 control: a caller that never wires the signal keeps dispatching after the abort", async () => {
    const result = await run("W6", "no-signal");
    assert.ok(result.extra.dispatchesAfterAbort > 0);
});

test("W6 retry-and-cancel: a retry and a call that never reached fetch are counted apart", async () => {
    const result = await run("W6", "retry-and-cancel");
    assert.deepEqual(
        {
            sdkCalls: result.sdkCalls,
            dispatches: result.dispatches,
            retries: result.retries,
            notDispatched: result.notDispatched,
            unattributedDispatches: result.unattributedDispatches,
            serverHits: result.server.requests,
        },
        { sdkCalls: 2, dispatches: 2, retries: 1, notDispatched: 1, unattributedDispatches: 0, serverHits: 2 },
    );
});

test("W1: a streamed iterAll walk retains far less heap than a collected one", async () => {
    const streamed = await run("W1", "streamed");
    const collected = await run("W1", "collected");
    assert.equal(streamed.extra.rows, streamed.extra.expectedRows);
    assert.equal(collected.extra.rows, collected.extra.expectedRows);
    assert.ok(
        collected.extra.retainedHeapBytes > collected.extra.payloadBytes / 2,
        "the collected walk must hold the rows it read",
    );
    assert.ok(streamed.extra.retainedHeapBytes < collected.extra.retainedHeapBytes / 4);
});

test("the child's fetch refuses a destination off 127.0.0.1 before the network delegate runs", async () => {
    const sent = [];
    const guarded = loopbackFetch(async (input) => {
        sent.push(String(input instanceof Request ? input.url : input));
        return new Response("{}");
    });
    for (const input of ["https://example.invalid/user", new URL("http://10.0.0.1/user"), new Request("http://localhost:1/user")]) {
        await assert.rejects(guarded(input), /refusing a request to/);
    }
    assert.deepEqual(sent, []);
    await guarded("http://127.0.0.1:1/user");
    assert.deepEqual(sent, ["http://127.0.0.1:1/user"]);
});

test("the child's fetch never lets the network delegate follow a redirect", async () => {
    const modes = [];
    const guarded = loopbackFetch(async (_input, init) => {
        modes.push(init?.redirect);
        return new Response(null, { status: 302, headers: { location: "https://example.invalid/" } });
    });
    await assert.rejects(guarded("http://127.0.0.1:1/user"), /refusing to follow a redirect/);
    await assert.rejects(guarded("http://127.0.0.1:1/user", { redirect: "follow" }), /refusing to follow a redirect/);
    const manual = await guarded("http://127.0.0.1:1/user", { redirect: "manual" });
    assert.equal(manual.status, 302);
    assert.deepEqual(modes, ["manual", "manual", "manual"]);
});

test("a child that never reports is killed at the deadline and recorded as a failed case", { timeout: 30_000 }, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "qualification-silent-child-"));
    const silent = path.join(dir, "silent-child.mjs");
    writeFileSync(silent, "setInterval(() => {}, 60_000);\n");
    try {
        const result = await run("W9", "cold-start", { childModule: silent, deadlineMs: 500 });
        assert.match(result.error ?? "", /no result within 500 ms/);
        assert.deepEqual(result.exit, { code: null, signal: "SIGKILL" });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("a child that reports and then does not exit cleanly is recorded as a failed case, its metrics kept", { timeout: 30_000 }, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "qualification-reported-child-"));
    const report = 'process.send({ type: "result", result: { wallMs: 12, logicalCalls: 1, completionRate: 1 } });\n';
    const children = {
        "stays alive until the deadline kills it": [report + "setInterval(() => {}, 60_000);\n", { code: null, signal: "SIGKILL" }],
        "exits with code 3": [report + "setTimeout(() => process.exit(3), 50);\n", { code: 3, signal: null }],
    };
    try {
        for (const [label, [source, exit]] of Object.entries(children)) {
            const childModule = path.join(dir, `${label.replaceAll(" ", "-")}.mjs`);
            writeFileSync(childModule, source);
            const result = await run("W9", "cold-start", { childModule, deadlineMs: 1_000 });
            assert.deepEqual(result.exit, exit, label);
            assert.ok(result.error, `${label}: the abnormal exit is recorded`);
            assert.equal(result.wallMs, 12, `${label}: the reported metrics are kept`);
            assert.equal(summarize([result])[0].failedRuns, 1, `${label}: the run counts as failed`);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
