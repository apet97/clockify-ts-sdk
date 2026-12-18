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
        assert.equal(partial.shape, "body-not-retained");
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

test("an owner's own workspace response supplies context and cannot earn a match", () => {
    const owner = { ...record({ id: "w" }), role:"owner", operationId:"getWorkspaceInfo" };
    assert.equal(compare(owner, actual(owner.response)).reason, "context-from-own-reply");
    assert.equal(compare(owner, actual(owner.response)).result, "not-comparable");
    assert.equal(compare(owner, actual(owner.response, 403)).reason, "status");
    assert.equal(compare(owner, actual({})).reason, "missing-key");
    assert.equal(compare({...owner,role:"admin"},actual(owner.response)).result, "matched");
    assert.equal(compare(record(null, 205), actual(undefined, 205)).reason, "body-not-retained");
});

test("code and Last-Page differences are reported without changing a status and shape match", () => {
    const error = { ...record({code:501}, 400), code:501 };
    const result = compare(error, actual({code:4005},400));
    assert.equal(result.result,"matched");
    assert.equal(result.codeDiffers,1);
    assert.equal(compare(error, actual({},400)).reason, "missing-key");
    assert.equal(compare({...error,response:null},actual({code:501},400)).result, "not-comparable");
    const list = { ...record([]), lastPage:true };
    assert.equal(compare(list, {...actual([]),lastPage:false}).lastPageDiffers,1);
    assert.equal(compare(list, actual([])).lastPageDiffers,1);
    assert.equal(compare(list, {...actual([]),lastPage:true}).lastPageDiffers,0);
    assert.equal(compare(list, {...actual([]),lastPage:false}).result,"matched");
});

test("the score reports each changed path, with array lengths and escaped member names", () => {
    const row = record({ users:[{role:"OWNER", old:1}], "a/b~":false });
    const reply = actual({ users:[{role:null, extra:1},{}], ignored:0 });
    const score = compare(row,reply);
    assert.equal(score.reason,"array-length");
    assert.deepEqual(score.differences,[
        ["array-length","/users"], ["type","/users/0/role"], ["missing-key","/users/0/old"],
        ["extra-key","/users/0/extra"], ["missing-key","/a~1b~0"], ["extra-key","/ignored"],
    ]);
    const noCode = projectedReply({message:"no numeric code"},400);
    assert.equal(compare(record({code:501},400),{...actual(undefined,400),...noCode}).reason,"missing-key");
});
