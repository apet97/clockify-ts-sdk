import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { addonScopes } from "./addon-scopes.mjs";

const cassette = "recording.json";
const operations = [{ name: "tags.list", method: "GET", path: "/tags", service: "regular" }];
const refusal = '"Addon with id <id> does not have permission TAG_READ."';
const answer = (status, message, finding, other = {}) => ({
    operation: "tags.list", method: "GET", path: "/tags", service: "regular", withoutScopes: { status, message }, finding, ...other,
});
const scoped = answer(401, refusal, { kind: "scope", scope: "TAG_READ" });
const closed = answer(401, "API is not accessible.", { kind: "not-accessible" });
const undecided = answer(404, "NOT FOUND", { kind: "inconclusive" });
const derive = (answers, options = {}) => addonScopes({ operations, recording: { answers }, cassette, ...options });

for (const [name, row, expected] of [
    ["a refusal that names a scope", scoped, { status: "recorded", scope: "TAG_READ", cassette }],
    ["a 403 that names a scope", answer(403, refusal, scoped.finding), { status: "recorded", scope: "TAG_READ", cassette }],
    ["a refusal without quotes", answer(401, refusal.slice(1, -1), scoped.finding), { status: "recorded", scope: "TAG_READ", cassette }],
    ["a closed endpoint", closed, { status: "unreachable", reason: "API is not accessible." }],
    ["an answer that says nothing about scopes", undecided, { status: "unverified" }],
])
    test(`reads ${name}`, () => assert.deepEqual(derive([row]).get("tags.list"), expected));

for (const [name, answers, message] of [
    ["an operation without an answer", [], "tags.list: the recording has no answer"],
    ["an operation that does not exist", [scoped, { ...scoped, operation: "tags.fetch" }], "tags.fetch: the recording names an operation that does not exist"],
    ["two answers", [scoped, scoped], "tags.list: the recording has two answers"],
    ["another method", [{ ...scoped, method: "POST" }], "tags.list: recorded as POST /tags, not GET /tags"],
    ["another path", [{ ...scoped, path: "/tag" }], "tags.list: recorded as GET /tag, not GET /tags"],
    ["a 401 in other words", [answer(401, "Not today", { kind: "inconclusive" })], 'tags.list: cannot read the answer 401 "Not today"'],
    ["a scope name in other letters", [answer(401, refusal.replace("TAG_READ", "tag read"), scoped.finding)], /^tags\.list: cannot read the answer 401/],
    ["an ambiguous 403", [answer(403, "Forbidden", scoped.finding)], /^tags\.list: cannot read the answer 403/],
    ["an incomplete quoted refusal", [answer(403, refusal.slice(0, -1), scoped.finding)], /^tags\.list: cannot read the answer 403/],
    ["a success without a scope", [answer(200, "", { kind: "inconclusive" })], 'tags.list: cannot read the answer 200 ""'],
    ["a finding for another scope", [{ ...scoped, finding: { kind: "scope", scope: "TAG_WRITE" } }], /^tags\.list: the recorded finding .* does not agree/],
    ["a finding of another kind", [{ ...undecided, finding: closed.finding }], /^tags\.list: the recorded finding .* does not agree/],
])
    test(`refuses ${name}`, () => assert.throws(() => derive(answers), { message }));

test("requires a recorded service and rejects a routing change for the same operation, method and path", () => {
    assert.throws(() => derive([{ ...scoped, service: undefined }]), /recorded service undefined differs from regular/);
    const moved = [{ ...operations[0], service: "reports" }];
    assert.throws(() => derive([scoped], { operations: moved }), /recorded service regular differs from reports/);
});

const granted = { token: "reads", status: 200, code: "" };
for (const status of ["401", null, 99, 600, 200.5, true, NaN]) {
    test("requires integer HTTP statuses in both answers for " + String(status), () => {
        assert.throws(() => derive([answer(status, refusal, scoped.finding)]), /withoutScopes.status/);
        assert.throws(() => derive([{ ...scoped, granted: { ...granted, status } }]), /granted.status/);
    });
}

for (const [kind, row] of [
    ["a null answer", { ...scoped, granted: null }],
    ["a missing token", { ...scoped, granted: { status: 200, code: "" } }],
    ["an unknown token", { ...scoped, granted: { ...granted, token: "other" } }],
    ["a malformed code", { ...scoped, granted: { ...granted, code: 200 } }],
    ["the wrong scope group", { ...scoped, granted: { ...granted, token: "writes" } }],
    ["a second 401", { ...scoped, granted: { ...granted, status: 401 } }],
    ["a second scope refusal", { ...scoped, granted: { ...granted, status: 403, message: refusal } }],
    ["a contradictory finding", { ...scoped, granted: { ...granted, finding: closed.finding } }],
    ["a closed endpoint with a grant", { ...closed, granted }],
    ["an inconclusive endpoint with a grant", { ...undecided, granted }],
]) test("refuses " + kind, () => assert.throws(() => derive([row]), /granted/));

test("a granted 403 without a second scope refusal preserves the required scope", () => {
    const row = { ...scoped, granted: { ...granted, status: 403, code: "403" } };
    assert.deepEqual(derive([row]).get("tags.list"), { status: "recorded", scope: "TAG_READ", cassette });
});

test("recorded and documented rows can come from the same operation set", () => {
    const second = { name: "tags.get", method: "GET", path: "/tags/{tagId}", service: "regular" };
    const rows = derive([scoped, { ...undecided, operation: second.name, path: second.path }], {
        operations: [...operations, second],
        documented: { "tags.list": "TAG_READ", "tags.get": "TAG_READ" },
    });
    assert.deepEqual([...rows], [
        ["tags.list", { status: "recorded", scope: "TAG_READ", cassette }],
        ["tags.get", { status: "documented", scope: "TAG_READ" }],
    ]);
});

test("a documented scope fills an undecided row and never replaces a recorded one", () => {
    const documented = { "tags.list": "TAG_READ" };
    assert.deepEqual(derive([undecided], { documented }).get("tags.list"), { status: "documented", scope: "TAG_READ" });
    assert.equal(derive([scoped], { documented }).get("tags.list").status, "recorded");
});

test("refuses documentation that disagrees with the recording or names no operation", () => {
    const disagreement = { message: "tags.list: the documented scope TAG_WRITE does not agree with the recording" };
    for (const row of [scoped, closed])
        assert.throws(() => derive([row], { documented: { "tags.list": "TAG_WRITE" } }), disagreement);
    assert.throws(() => derive([scoped], { documented: { "tags.fetch": "TAG_READ" } }), /^Error: tags\.fetch: the documentation/);
});

test("the committed rows are the committed recording", () => {
    const read = (path) => JSON.parse(readFileSync(new URL("../../" + path, import.meta.url), "utf8"));
    const surface = read("spec/surface/addon-scopes.json");
    const recording = read(surface.source);
    for (const row of surface.operations) assert.ok(["regular", "reports", "audit"].includes(row.service), row.operation);
    const kinds = { recorded: "scope", unreachable: "not-accessible", unverified: "inconclusive" };
    assert.deepEqual(
        surface.operations.map(({ operation, service, method, path, addonScope: { status, scope } }) => [operation, service, method, path, kinds[status], scope]).sort(),
        recording.answers.map(({ operation, service, method, path, finding: { kind, scope } }) => [operation, service, method, path, kind, scope]).sort(),
    );
});
