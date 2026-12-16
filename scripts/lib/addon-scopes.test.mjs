import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { addonScopes } from "./addon-scopes.mjs";

const cassette = "recording.json";
const operations = [{ name: "tags.list", method: "GET", path: "/tags" }];
const refusal = '"Addon with id <id> does not have permission TAG_READ."';
const answer = (status, message, finding, other = {}) => ({
    operation: "tags.list", method: "GET", path: "/tags", withoutScopes: { status, message }, finding, ...other,
});
const scoped = answer(401, refusal, { kind: "scope", scope: "TAG_READ" });
const closed = answer(401, "API is not accessible.", { kind: "not-accessible" });
const undecided = answer(404, "NOT FOUND", { kind: "inconclusive" });
const derive = (answers, options = {}) => addonScopes({ operations, recording: { answers }, cassette, ...options });

for (const [name, row, expected] of [
    ["a refusal that names a scope", scoped, { status: "recorded", scope: "TAG_READ", cassette }],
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
    ["a 403", [answer(403, refusal, scoped.finding)], /^tags\.list: cannot read the answer 403/],
    ["a success without a scope", [answer(200, "", { kind: "inconclusive" })], 'tags.list: cannot read the answer 200 ""'],
    ["a finding for another scope", [{ ...scoped, finding: { kind: "scope", scope: "TAG_WRITE" } }], /^tags\.list: the recorded finding .* does not agree/],
    ["a finding of another kind", [{ ...undecided, finding: closed.finding }], /^tags\.list: the recorded finding .* does not agree/],
])
    test(`refuses ${name}`, () => assert.throws(() => derive(answers), { message }));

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
    const kinds = { recorded: "scope", unreachable: "not-accessible", unverified: "inconclusive" };
    assert.deepEqual(
        surface.operations.map(({ operation, method, path, addonScope: { status, scope } }) => [operation, method, path, kinds[status], scope]).sort(),
        recording.answers.map(({ operation, method, path, finding: { kind, scope } }) => [operation, method, path, kind, scope]).sort(),
    );
});
