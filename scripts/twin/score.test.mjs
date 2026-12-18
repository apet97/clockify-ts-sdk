import assert from "node:assert/strict";
import test from "node:test";
import { compare, projectedReply } from "./score.mjs";

const record = (response, status = 200) => ({ operationId: "getClients", status, response });
const actual = (body, status = 200, provenance = "observed") => ({
    status, provenance, body, empty: body === undefined,
});
const example = { id: "1", users: [{ role: "OWNER", rate: null }, 4] };

test("exact nested JSON shape includes nulls and each item, independent of values and key order", () => {
    const judge = (body) => compare(record(example), actual(body));
    assert.equal(judge({ users: [{ rate: null, role: "MEMBER" }, 7], id: "x" }).result, "matched");
    for (const [users, reason] of [
        [[{ role: "OWNER" }, 4], "missing-key"],
        [[{ role: "OWNER", rate: null, extra: true }, 4], "extra-key"],
        [[{ role: "OWNER", rate: 0 }, 4], "type"],
        [[{ role: "OWNER", rate: null }, "4"], "type"],
        [[4, { role: "OWNER", rate: null }], "type"],
        [[], "array-length"],
        [{}, "type"],
    ]) {
        assert.equal(judge({ ...example, users }).reason, reason);
        assert.equal(judge({ ...example, users }).result, "mismatched");
    }
});

test("an unknown, unsupported context or absent dispatch cannot score as a matching error", () => {
    const error = record({ code: 123 }, 501);
    for (const [reply, reason] of [[actual(error.response, 501, "unknown"), "unknown"],
        [undefined, "missing-dispatch"], [{ ...actual(error.response, 501), unsupported: true }, "context-not-representable"]]) {
        assert.equal(compare(error, reply).reason, reason);
        assert.equal(compare(error, reply).result, "mismatched");
    }
    assert.throws(() => compare(error, actual(error.response, 501, "invalid")), /provenance/);
    const wrong = compare(record(example), actual(example, 400));
    assert.equal(wrong.reason, "status");
    assert.equal(wrong.shape, "same");
});

test("missing evidence never earns a match, and a status difference still counts", () => {
    for (const body of [undefined, [], { a: true }]) {
        const partial = compare(record(null), actual(body));
        assert.equal(partial.result, "not-comparable");
        assert.equal(partial.shape, "status-only");
        assert.equal(compare(record(null), actual(body, 404)).reason, "status");
    }
    assert.equal(compare(record(null, 204), actual(undefined, 204, "synthetic")).result, "matched");
    assert.equal(compare(record(null, 204), actual([], 204)).reason, "nonempty");
    assert.equal(compare(record(null, 204), actual([], 200)).reason, "status");
    assert.equal(compare(record(null), actual(null, 200, "unknown")).reason, "unknown");
    assert.equal(compare(record(null, null), actual({})).reason, "no-http");
    assert.equal(compare({ ...record(null), operationId: "exportInvoice" }, actual(null)).reason, "binary");
});

test("projection drops only unrecorded fields and preserves nested keys and the error code", () => {
    const raw = { name: "Private", email: "omitted", timeInterval: { start: "x", discarded: 1 } };
    const projected = projectedReply(raw, 200);
    assert.deepEqual(projected.body, { name: "Example", timeInterval: { start: "redacted" } });
    assert.equal(projected.dropped, 2);
    assert.deepEqual(projectedReply({ code: 9, message: "not recorded" }, 400), {body: {code: 9}, dropped: 1});
    assert.equal(compare(record({name:"Example"}), { ...actual(projected.body), ...projected }).reason, "extra-key");
});
