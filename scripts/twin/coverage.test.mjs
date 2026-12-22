import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { boundaries, count, coverage, failures, operations, reasonProblems, render } from "./coverage.mjs";
import { compareFields, recordedBody, replayMeasured } from "./coverage-replay.mjs";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const list = operations();
const file = "spec/evidence/recordings/planted.json";
const ws = "/workspaces/000000000000000000000001";
const tag = { id: "000000000000000000000077", name: "Planted", workspaceId: "redacted", archived: false };
const create = (changes = {}) => ({ case: "create", method: "POST", path: "/workspaces/{workspaceId}/tags", status: 201,
    request: { path: ws + "/tags", body: { name: "Planted" } }, response: tag, ...changes });
// spec/evidence/recordings/write-errors-member.json, tag.create.empty.
const refused = { case: "tag.create.empty", method: "POST", path: "/workspaces/{workspaceId}/tags", status: 400,
    request: { path: ws + "/tags", body: {} }, response: { code: 501, message: "Tag name is required" }, role: "member" };

/** The table entry of one operation when these rows are the only recording. */
async function entry(rows, name = "tags.create") {
    const found = await replayMeasured(file, { context: { role: "owner", plan: "ENTERPRISE", tokenType: "apiKey" }, rows });
    return coverage(list, [found]).find(item => item.name === name);
}

test("the table has each operation of the corrected spec one time", () => {
    const names = [...read("wrapper/operations-data.ts").split("export const OPERATION_NAMES = [")[1].split("]")[0].matchAll(/"([\w.]+)"/g)].map(match => match[1]);
    assert.equal(names.length, 175);
    assert.deepEqual(list.map(({ name }) => name).sort(), names.sort());
    const table = render(list.map(item => ({ ...item, answered: false, success: { recorded: 0, compared: 0, same: 0 }, refusals: [],
        roles: { answered: [], notAnswered: [] }, causes: [] })), {})[0][1];
    assert.equal(table.split("## All operations")[1].match(/^\| `/gm).length, 175);
});

test("an operation is answered only by a recorded success with the same status and fields", async () => {
    const answered = await entry([create()]);
    assert.equal(answered.answered, true, JSON.stringify(answered.causes));
    assert.equal(answered.proof, file + "#rows/0");
    assert.deepEqual([answered.success, answered.roles.answered], [{ recorded: 1, compared: 1, same: 1 }, ["owner"]]);

    // Clockify's reply had one more field, had another type, or had another status.
    for (const changed of [{ response: { ...tag, color: "#000000" } }, { response: { ...tag, archived: "no" } }, { status: 200 }]) {
        const { answered: state, proof, success } = await entry([create(changed)]);
        assert.deepEqual([state, proof, success.compared, success.same], [false, undefined, 1, 0], JSON.stringify(changed));
    }
});

test("a field of the twin that no recorded reply shows is a guess, not an answer", async () => {
    const { archived, ...short } = tag;
    const guessed = await entry([create({ response: short })]);
    assert.equal(guessed.answered, false);
    assert.match(guessed.causes[0].why, /the twin sends \.archived boolean, which no recorded reply has/);
    assert.equal(guessed.acceptedOtherwise, 1);
    // Another recorded success of the operation shows the field: the first recorder left it out.
    const both = await entry([create({ response: short }), create({ request: { path: ws + "/tags", body: { name: "Second" } },
        response: { ...tag, id: "000000000000000000000078", archived } })]);
    assert.deepEqual([both.answered, both.success.same], [true, 2]);
});

test("a reply without fields, a summary and an unknown record prove nothing", async () => {
    const path = "/workspaces/{workspaceId}/tags/{tagId}";
    const get = { case: "get", method: "GET", path, status: 200, request: { path: ws + "/tags/" + tag.id }, response: tag };
    const unknown = await entry([get], "tags.get");
    assert.deepEqual([unknown.answered, unknown.success], [false, { recorded: 1, compared: 0, same: 0 }]);
    const summary = await entry([create({ response: { hash: "f6f531499b310b19" } })]);
    assert.deepEqual([summary.answered, summary.success.compared], [false, 0]);
    // A list that every recording shows empty has no recorded field at all.
    const never = { case: "list", method: "GET", path: "/workspaces/{workspaceId}/entities/deleted", status: 200, response: [],
        request: { path: ws + "/entities/deleted", query: { type: "TAG", start: "2026-12-20T00:00:00Z", end: "2026-12-21T00:00:00Z" } } };
    assert.equal((await entry([never], "entityChangesExperimental.listDeleted")).answered, false);
    // The empty list matches, but a recorded list with a tag shows that the operation has fields.
    const read = { case: "list", method: "GET", path: "/workspaces/{workspaceId}/tags", status: 200, request: { path: ws + "/tags", query: { name: "none" } }, response: [] };
    const empty = await entry([read, { ...read, response: [tag] }], "tags.list");
    assert.deepEqual([empty.answered, empty.success.same, empty.withoutFields], [false, 1, 1]);
});

test("a refusal counts by status and body code", async () => {
    const wrong = { ...refused, response: { code: 4999, message: "Tag name is required" } };
    const { refusals } = await entry([create(), refused, refused, wrong]);
    assert.deepEqual(refusals, [{ kind: "400/501", compared: 2, same: 2 }, { kind: "400/4999", compared: 1, same: 0 }]);
});

test("only an exact recording proves that a field is absent", () => {
    assert.deepEqual(compareFields({ a: 1 }, { a: 1, b: null }), { missing: [], extra: [], unproven: [".b null"] });
    assert.deepEqual(compareFields({ a: 1 }, { a: 1, b: null }, true).extra, [".b"]);
    // An empty list and a null show nothing about the fields below them.
    assert.deepEqual(compareFields({ items: [], rate: null }, { items: [{ id: "x" }], rate: { amount: 1 } }, true).extra, []);
    assert.deepEqual(compareFields([{ id: "x" }], []).missing, ["[].id"]);
});

test("a recorder's own summary is not a body, and its list of keys is not a field", () => {
    for (const body of [{ hash: "a" }, { count: 2 }, { count: 2, firstId: "a" }, { id: "a", "items.count": 1 }]) assert.equal(recordedBody(body), undefined);
    assert.deepEqual(recordedBody({ count: 2, balances: [] }), { count: 2, balances: [] });
    assert.deepEqual(recordedBody({ keys: ["totals", "expenses"], totals: {} }), { totals: {} });
});

test("the gate fails on a missing reason, a stale reason and a changed answer", async () => {
    const answered = await entry([create()]), open = { ...await entry([create({ response: { ...tag, color: "#000000" } })]), name: "tags.update" };
    const entries = [answered, open];
    const reasons = { "tags.update": { kind: "open", reason: "The reply of the twin has no color." } };
    const files = new Map(render(entries, reasons)), contents = path => files.get(path);
    assert.deepEqual(failures(entries, reasons, contents), []);

    assert.match(failures(entries, {}, contents).join("\n"), /^tags\.update has neither an answer with a recording behind it nor a reason$/m);
    assert.match(failures(entries, { ...reasons, "tags.create": reasons["tags.update"] }, contents).join("\n"),
        /^tags\.create has a stale reason: the twin now answers it$/m);
    // The twin gives this member another refusal than before: one count of the table changes.
    const changed = [await entry([create(), refused]), open];
    assert.deepEqual(failures(changed, reasons, contents).map(text => text.split(" ")[0]), ["docs/twin-coverage.md", "spec/evidence/twin-coverage.json"]);
});

test("a reason names its kind, and one that cannot be measured names its boundary", () => {
    const problem = reason => reasonProblems([{ name: "tags.create", answered: false }], { "tags.create": reason });
    assert.deepEqual(problem({ kind: "open", reason: "No row." }), []);
    assert.deepEqual(problem({ kind: "cannot be measured", boundary: boundaries[0], reason: "It sends an email." }), []);
    for (const wrong of [{ kind: "later", reason: "No row." }, { kind: "open", reason: " " }, { kind: "cannot be measured", reason: "It is hard." },
        { kind: "open", reason: "No row.", owner: "me" }]) assert.equal(problem(wrong).length, 1, JSON.stringify(wrong));
    assert.equal(reasonProblems([], { "tags.fly": { kind: "open", reason: "No row." } }).length, 1);
});

test("the counts add up to the operations", () => {
    const entries = ["a", "b", "c"].map((name, index) => ({ name, answered: index === 0 }));
    assert.deepEqual(count(entries, { b: { kind: "cannot be measured" }, c: { kind: "open" } }), { operations: 3, answered: 1, cannotBeMeasured: 1, open: 1 });
});
