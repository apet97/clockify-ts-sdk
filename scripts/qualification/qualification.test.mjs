import assert from "node:assert/strict";
import { test } from "node:test";

import { runCase } from "./run.mjs";

// Loopback only. Each case starts the fault server, runs the workload in a child
// process against wrapper/dist, and returns the merged child and server counters.
// Timing is never asserted here; only counts and classifications are.

// W7 records how the SDK classifies a 2xx whose body is cut mid-way, as it does today.
// This is an observation, not the desired behaviour: the transport-gap work (G1) will
// change it. When that lands, edit these rows to the new expectation.
const W7_TODAY = {
    "reset-get": { errorClass: "TypeError", code: undefined, writeOutcome: "unknown", serverHits: 1 },
    "reset-post": { errorClass: "TypeError", code: undefined, writeOutcome: "unknown", serverHits: 1 },
};

for (const [caseName, expected] of Object.entries(W7_TODAY)) {
    test(`W7 ${caseName}: today's classification of a mid-body reset after a 2xx`, async () => {
        const result = await runCase({ workload: "W7", caseName, size: "tiny" });
        assert.deepEqual(
            {
                errorClass: result.extra.errorClass,
                code: result.extra.code,
                writeOutcome: result.extra.writeOutcome,
                serverHits: result.server.requests,
            },
            expected,
        );
    });
}

test("W6: aborting a fail-fast mapBounded with a per-call signal dispatches nothing after the abort", async () => {
    const result = await runCase({ workload: "W6", caseName: "fail-fast", size: "tiny" });
    assert.ok(result.extra.inFlightAtAbort > 0, "the abort must land while calls are in flight");
    assert.ok(result.extra.unstarted > 0, "the abort must land before every item started");
    assert.equal(result.extra.dispatchesAfterAbort, 0);
});

test("W6 control: a caller that never wires the signal keeps dispatching after the abort", async () => {
    const result = await runCase({ workload: "W6", caseName: "no-signal", size: "tiny" });
    assert.ok(result.extra.dispatchesAfterAbort > 0);
});

test("W1: a streamed iterAll walk retains far less heap than a collected one", async () => {
    const streamed = await runCase({ workload: "W1", caseName: "streamed", size: "tiny" });
    const collected = await runCase({ workload: "W1", caseName: "collected", size: "tiny" });
    assert.equal(streamed.extra.rows, streamed.extra.expectedRows);
    assert.equal(collected.extra.rows, collected.extra.expectedRows);
    assert.ok(
        collected.extra.retainedHeapBytes > collected.extra.payloadBytes / 2,
        "the collected walk must hold the rows it read",
    );
    assert.ok(streamed.extra.retainedHeapBytes < collected.extra.retainedHeapBytes / 4);
});
