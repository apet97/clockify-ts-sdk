import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { matchRoute } from "../../testkit/emulator-admission.mjs";
import { emulatorSettings } from "../../testkit/emulator.mjs";
import { askWithoutRecording, boundaries, count, coverage, failures, operations, reasonProblems, render } from "./coverage.mjs";
import { compareFields, fields, judge, recordedBody, replayCassette, replayMeasured, weigh } from "./coverage-replay.mjs";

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

const measured = (rows, recording = file) => replayMeasured(recording, { context: { role: "owner", plan: "ENTERPRISE", tokenType: "apiKey" }, rows });
const only = (found, name = "tags.create") => coverage(list, found).find(item => item.name === name);

/** The table entry of one operation when these rows are the only recording. */
const entry = async (rows, name) => only([await measured(rows)], name);

/** The facts of a planted cassette. Its label selects the rules of the probe that wrote it (probe-writes.mjs). */
const actionFor = ({ method, request }) => matchRoute({ method, path: request.path }).action;
function cassette(rows, { feature = "testkit", label = "roles", pool = "training" } = {}) {
    const record = { feature, cassette: feature + "-" + label + "-20261218010203000.json", pool };
    return replayCassette(record, { recordedAt: "2026-12-16T12:00:00Z", settings: { planted: emulatorSettings() }, rows: rows.map(row => ({
        role: "owner", settings: "planted", tokenType: "apiKey", plan: "TRIAL", region: "global", status: 200, ...row, request: { query: {}, ...row.request } })) }, actionFor);
}
const createTag = { ...create(), operationId: "createTag" };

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

test("another row does not excuse a type that the row itself contradicts", async () => {
    const second = create({ request: { path: ws + "/tags", body: { name: "Second" } }, response: { ...tag, id: "000000000000000000000078" } });
    for (const archived of ["no", null]) {
        const { success, causes } = await entry([create({ response: { ...tag, archived } }), second]);
        assert.deepEqual(success, { recorded: 2, compared: 2, same: 1 });
        assert.match(causes[0].why, /^the twin sends \.archived boolean, and the recorded reply has another type$/);
    }
});

test("a held-out session counts, and the table shows neither its differences nor its rows", async () => {
    const heldOut = "spec/evidence/recordings/write-errors-config.json";
    const different = only([await measured([create({ status: 200 })], heldOut)]);
    assert.deepEqual([different.success, different.causes], [{ recorded: 1, compared: 1, same: 0 }, []]);
    assert.doesNotMatch(JSON.stringify(different), /write-errors-config/);
    const same = only([await measured([create()], heldOut)]);
    assert.deepEqual([same.answered, same.proof, same.success.same], [false, undefined, 1]);
    // A field that only a held-out reply shows is not a guess of the twin.
    const { archived, ...short } = tag;
    assert.equal(only([await measured([create({ response: short })]), await measured([create()], heldOut)]).answered, true);
});

test("a cassette proves a success by its fields, and its projection leaves no other field open", async () => {
    const { archived, ...short } = tag;
    const answered = only([await cassette([createTag])]);
    assert.deepEqual([answered.answered, answered.proofFields, answered.roles.answered], [true, 3, ["owner"]]);
    // A measured recording may lack a field that another one shows. In a cassette the lack is a difference.
    const { success, causes } = only([await cassette([{ ...createTag, response: short }]), await measured([create()])]);
    assert.deepEqual([success, causes[0].why], [{ recorded: 2, compared: 2, same: 1 }, "the twin sends .archived, which the recorded reply does not have"]);
});

test("a cassette row that holds only a count, a list summary or a body of the probe proves nothing", async () => {
    const tags = { operationId: "getWorkspacesWorkspaceIdTags", method: "GET", request: { path: ws + "/tags" } };
    const balances = { operationId: "getBalanceForUser", method: "GET", request: { path: ws + "/time-off/balance/user/000000000000000000000002" }, response: { count: 0 } };
    const holidays = { operationId: "getWorkspaceHolidays", method: "GET", response: null, request: { path: ws + "/holidays", query: { page: "1", "page-size": "200" } } };
    const summary = "the recorder kept only a summary of the reply";
    for (const [row, probe, name, why] of [
        [balances, {}, "balances.getForUser", summary],
        [{ ...tags, response: { length: 0 } }, { feature: "lists", label: "readonly" }, "tags.list", summary],
        [holidays, { feature: "capabilities", label: "calendar-planted" }, "holidays.list", "the probe wrote the body of the recorded reply"],
    ]) {
        const { answered, success, causes } = only([await cassette([row], probe)], name);
        assert.deepEqual([answered, success, causes[0]?.why], [false, { recorded: 1, compared: 0, same: 0 }, why], name);
    }
    assert.deepEqual([{ count: 5 }, { count: 0, balances: [] }, { id: "a" }, [{ id: "a" }], { count: 1, balances: [{ id: "a", used: 0 }] }].map(weigh), [0, 0, 0, 0, 3]);
});

test("the owner's workspace reply does not prove the settings that the twin took from it", async () => {
    const info = role => ({ operationId: "getWorkspaceInfo", method: "GET", role, request: { path: ws }, response: { id: "000000000000000000000001" } });
    const { causes, success } = only([await cassette([info("owner"), info("member")])], "workspaces.get");
    assert.deepEqual([success.recorded, success.compared], [2, 1]);
    assert.ok(causes.some(({ why }) => why === "the twin got its settings from this reply"), JSON.stringify(causes));
});

test("a sealed cassette gives counts and no row", async () => {
    for (const pool of ["heldOut", "other"]) {
        const found = only([await cassette([createTag, { ...createTag, status: 200 }], { pool })]);
        assert.deepEqual([found.answered, found.success, found.causes], [false, { recorded: 2, compared: 2, same: 1 }, []]);
    }
});

test("an operation whose full replies all differ is marked, with the difference", async () => {
    const reduced = await cassette([createTag]), color = await measured([create({ response: { ...tag, color: "#000000" } })]);
    const marked = only([reduced, color]);
    assert.deepEqual([marked.answered, marked.onlyReduced], [true, { rows: 1, rowsOfCause: 1, why: "the twin does not send .color", example: file + "#rows/0" }]);
    assert.equal(count([marked], {}).onlyReduced, 1);
    const table = render([marked], {})[0][1];
    assert.match(table, /^\| `tags\.create` \| 1 \| 1 \| the twin does not send \.color/m);
    assert.match(table, /^\| `create` \| yes, reduced reply \|/m);
    // One full reply that matches, or no full reply at all, leaves no mark.
    for (const found of [[reduced], [reduced, color, await measured([create()])]]) assert.equal(only(found).onlyReduced, undefined);
});

test("a probe that kept one record of a list keeps no reply", async () => {
    const get = { case: "list", method: "GET", path: "/workspaces/{workspaceId}/holidays", status: 200, request: { path: ws + "/holidays" } };
    const wrapped = { ...get, path: "/workspaces/{workspaceId}/expenses", request: { path: ws + "/expenses" }, response: [{ id: "a", total: 1 }] };
    const found = async row => (await entry([row], "expenses.list")).success.compared;
    assert.deepEqual([await found({ ...wrapped, probe: "find" }), await found(wrapped)], [0, 1]);
});

test("a refusal under settings that the recording does not state is not compared", async () => {
    assert.deepEqual((await entry([create(), refused])).refusals, [{ kind: "400/501", compared: 1, same: 1 }]);
    assert.deepEqual((await entry([create(), { ...refused, settingsSha: "f6f531499b310b19" }])).refusals, []);
});

test("a row whose key did not have the role of its label is not compared", async () => {
    const rows = role => replayMeasured("spec/evidence/recordings/reads-role-project-manager-nulls.json", { context: { role, plan: "ENTERPRISE", tokenType: "apiKey" }, rows: [create()] });
    assert.deepEqual((await rows("project_manager")).facts.map(({ result, why }) => [result, why]), [["not compared", "the key did not have the role that the recording names"]]);
    assert.notEqual((await rows("owner")).facts[0].result, "not compared");
});

test("a success whose body names an unknown record is not compared", async () => {
    const row = { case: "entry", method: "POST", path: "/workspaces/{workspaceId}/time-entries", status: 201, response: { id: "a", description: "Planted" },
        request: { path: ws + "/time-entries", body: { start: "2026-12-19T08:00:00Z", end: "2026-12-19T09:00:00Z", description: "Planted", tagIds: ["000000000000000000000079"] } } };
    const { success, causes } = await entry([row], "timeEntries.create");
    assert.deepEqual([success.compared, causes[0].why], [0, "the request names a record that the recording does not show"]);
});

test("a shortened path and a hashed ID name the same record", async () => {
    const made = create({ path: "/tags", request: { path: "/tags", body: { name: "Planted" } }, response: { ...tag, id: "id0a1b2c3d" } });
    const get = { case: "get", method: "GET", path: "/tags/{tagId}", status: 200, request: { path: "/tags/id0a1b2c3d" }, response: { ...tag, id: "id0a1b2c3d" } };
    const { answered, success } = await entry([made, get], "tags.get");
    assert.deepEqual([answered, success], [true, { recorded: 1, compared: 1, same: 1 }]);
    // Without the creation, the hashed ID names a record that the recording does not show.
    assert.deepEqual((await entry([get], "tags.get")).success, { recorded: 1, compared: 0, same: 0 });
});

test("a success without a recorded body is not compared when the twin sends fields", async () => {
    const shown = create({ status: 200, request: { path: ws + "/tags", body: { name: "Second" } } });
    const { answered, success, causes } = await entry([create({ response: null }), shown]);
    assert.deepEqual([answered, success], [false, { recorded: 2, compared: 1, same: 0 }]);
    assert.ok(causes.some(({ why }) => why === "the recording does not keep the reply"), JSON.stringify(causes));
});

test("the roles are those with a proof, and those whose successes all differ", async () => {
    const admin = create({ role: "admin", status: 200, request: { path: ws + "/tags", body: { name: "Second" } } });
    assert.deepEqual((await entry([create(), admin])).roles, { answered: ["owner"], notAnswered: ["admin"] });
});

test("an operation that the twin answers without a recording is marked", async () => {
    const entries = await askWithoutRecording(coverage(list, []));
    const user = entries.find(({ name }) => name === "users.getCurrentUser");
    assert.deepEqual([user.answered, user.withoutRecording], [false, true]);
    assert.match(render([user], {})[0][1], /The twin answers a plain request with a success, and no recording shows Clockify's reply/);
    const compared = await askWithoutRecording([{ ...user, withoutRecording: undefined, success: { ...user.success, compared: 1 } }]);
    assert.equal(compared[0].withoutRecording, undefined);
});

test("a recording of an operation that the spec does not have stops the script", () => {
    assert.throws(() => coverage(list, [{ facts: [{ action: "tags.fly" }], shown: [] }]), /does not have: tags\.fly/);
});

test("a file download needs a file, and a map by ID or date has one path", () => {
    const download = empty => judge({ action: "invoices.export", status: 200, recorded: null, reply: { status: 200, body: "", empty } }).result;
    assert.deepEqual([download(false), download(true)], ["same", "different"]);
    assert.deepEqual([...fields({ days: { "2026-12-19": 1, "000000000000000000000077": 2 } }).keys()], [".days", ".days.*"]);
});

test("a refusal counts by status and body code", async () => {
    const wrong = { ...refused, response: { code: 4999, message: "Tag name is required" } };
    const { refusals } = await entry([create(), refused, refused, wrong]);
    assert.deepEqual(refusals, [{ kind: "400/501", compared: 2, same: 2 }, { kind: "400/4999", compared: 1, same: 0 }]);
});

test("only an exact recording proves that a field is absent", () => {
    assert.deepEqual(compareFields({ a: 1 }, { a: 1, b: null }), { missing: [], retyped: [], extra: [], unproven: [".b null"] });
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
    assert.deepEqual(count(entries, { b: { kind: "cannot be measured" }, c: { kind: "open" } }), { operations: 3, answered: 1, cannotBeMeasured: 1, open: 1, onlyReduced: 0 });
});
