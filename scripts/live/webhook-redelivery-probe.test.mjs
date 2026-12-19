import assert from "node:assert/strict";
import test from "node:test";
import { receiver, schedule } from "./webhook-redelivery-probe.mjs";
import { firstAgreement, refusal } from "./unknowns-probe.mjs";

test("the receiver answers each trial path with its fixed status and logs no secret", async () => {
    const log = [];
    const server = receiver({ nonce: "n", log: (e) => log.push(e) });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}/zz-redelivery/n/`;
    const send = (trial) => fetch(base + trial, { method: "POST", body: JSON.stringify({ id: "a".repeat(24) }),
        headers: { "clockify-signature": "secret", "idempotency-key": "key-1" } });
    assert.equal((await send("s500")).status, 500);
    assert.equal((await send("s404")).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/events/x`, { method: "POST" })).status, 200);
    server.close();
    assert.doesNotMatch(JSON.stringify(log), /secret|key-1/);
    assert.deepEqual(log.filter((e) => e.kind === "attempt").map((e) => e.answered), [500, 404]);
});

test("the schedule groups attempts by trial and entry and gives the gaps", () => {
    const s = schedule([{ trial: "s500", entryId: "e", at: 0, idempotencyKey: "a" }, { trial: "s500", entryId: "e", at: 19_000, idempotencyKey: "b" }]);
    assert.deepEqual(s.map(({ attempts, gapsSeconds, distinctKeys }) => ({ attempts, gapsSeconds, distinctKeys })),
        [{ attempts: 2, gapsSeconds: [19], distinctKeys: 2 }]);
});

test("the unknowns probe keeps only the code and message of a refusal and finds the first agreeing poll", () => {
    assert.deepEqual(refusal({ code: 501, message: "m", extra: "x" }), { code: 501, message: "m" });
    assert.equal(refusal([1]), null);
    assert.equal(firstAgreement([{ afterMs: 1, present: false }, { afterMs: 9, present: true }], (p) => p.present), 9);
    assert.equal(firstAgreement([{ afterMs: 1, present: false }], (p) => p.present), null);
});
