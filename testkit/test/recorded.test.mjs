import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createReplay, seedWorkspace } from "../index.mjs";

const read = (file) => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url), "utf8"));
const ledger = read("spec/evidence/live-probe-ledger.json");

test("every registered elevation cassette reproduces status, page boundaries and response offline", async () => {
    let count = 0;
    for (const run of ledger.elevation.runs) {
        const tape = read(run.cassette);
        const playback = createReplay(tape);
        assert.equal(playback.remaining, run.calls);
        for (const { method, request, response, status, lastPage } of tape.rows) {
            const host = request.path.endsWith("/audit-log")
                ? "https://auditlog-api.api.clockify.me/v1"
                : /\/(?:shared-)?reports(?:\/|$)/.test(request.path)
                    ? "https://reports.api.clockify.me/v1"
                    : "https://api.clockify.me/api/v1";
            const url = new URL(host + request.path);
            for (const [key, values] of Object.entries(request.query)) {
                for (const value of [values].flat()) url.searchParams.append(key, value);
            }
            const result = playback.fetch(url, { method, body: JSON.stringify(request.body) });
            if (status === null) {
                await assert.rejects(result, /Recorded transport failure/);
            } else {
                const actual = await result;
                assert.equal(actual.status, status);
                assert.equal(actual.headers.get("Last-Page"), lastPage === undefined ? null : String(lastPage));
                assert.deepEqual(await actual.json().catch(() => null), response);
            }
            count++;
        }
        playback.assertDone();
    }
    assert.ok(count > 500);
});

test("listen failures reject and a server can listen again on a free port", async (t) => {
    const first = seedWorkspace();
    const second = seedWorkspace();
    t.after(() => Promise.all([first.close(), second.close()]));
    const address = new URL(await first.listen());
    await assert.rejects(second.listen(Number(address.port)), { code: "EADDRINUSE" });
    assert.notEqual(await second.listen(), address.href);
});
