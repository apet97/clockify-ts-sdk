import assert from "node:assert/strict";
import test from "node:test";

import { findings } from "./differential.mjs";

const WS = "/workspaces/000000000000000000000001", ROOT = "/workspaces/{workspaceId}";
const NAME = "zz-sdk-test-marker-tag", TAG = "000000000000000000000042", DAY = "2033-05-06T07:00:00Z";
const row = (role, method, path, request) => ({ role, method, path: ROOT + path, case: "walk", request: { query: {}, ...request } });
const step = (intent, extra) => ({ intent, params: {}, query: {}, ...extra });
const result = (at, operation, live, twin, metrics, extra) => ({ row: at, operation, role: "owner", abstained: false, differences: [],
    live: { code: null, ...live }, twin: { code: null, ...twin }, metrics, ...extra });

// A walk of five rows. The twin does not model the create, so every later answer about that tag can differ.
const run = { recordedAt: "2026-12-21T00:00:00.000Z", rows: [
    row("owner", "POST", "/tags", { path: WS + "/tags", body: { name: NAME, archived: false } }),
    row("member", "GET", "/tags/{tagId}", { path: WS + "/tags/" + TAG }),
    row("member", "GET", "/tags", { path: WS + "/tags", query: { name: NAME, "page-size": "5" } }),
    row("member", "GET", "/tags", { path: WS + "/tags", query: { name: NAME, "page-size": "7" } }),
    row("owner", "GET", "/user/{userId}/time-entries", { path: WS + "/user/" + TAG + "/time-entries", query: { start: DAY } }),
] };
const steps = [
    step("create", { bind: "tags-1", body: { name: NAME } }),
    step("read", { params: { tagId: { ref: "tags-1" } } }),
    step("list", { query: { name: NAME } }),
    step("list", { query: { name: NAME } }),
    step("list", { params: { userId: { user: "owner" } } }),
];
const results = [
    result(0, "tags.create", { status: 201 }, { status: 501 }, { status: false }, { abstained: true }),
    result(1, "tags.get", { status: 200 }, { status: 400, code: 501 }, { status: false }),
    result(2, "tags.list", { status: 200 }, { status: 200 }, { status: true, fields: false, lastPage: true }, { differences: [["array-length", ""]] }),
    result(3, "tags.list", { status: 200 }, { status: 200 }, { status: true, fields: false, lastPage: true }, { differences: [["array-length", ""]] }),
    result(4, "timeEntries.listForUser", { status: 200 }, { status: 200 }, { status: true, fields: false },
        { differences: [["missing-key", "/0/customFieldValues/3/name"], ["missing-key", "/1/customFieldValues/0/name"]] }),
];

test("a finding names the operation, the request shape and both answers, and holds no value", () => {
    const found = findings({ seed: "s1", run, steps, results });
    assert.deepEqual(found[0], {
        seed: "s1", recordedAt: run.recordedAt, operation: "tags.create", method: "POST", path: ROOT + "/tags", role: "owner", intent: "create",
        queryKeys: [], bodyShape: { archived: "boolean", name: "string" }, differs: ["status"], twin: { status: 501, code: null },
        observed: { status: 201, code: null }, twinDoesNotModel: true, afterEarlierDifference: false, count: 1,
    });
    assert.deepEqual(found[2].queryKeys, ["name", "page-size"]);
    assert.deepEqual(found[3].fields, ["missing-key /*/customFieldValues/*/name"]);
    const text = JSON.stringify(found);
    for (const value of [NAME, TAG, DAY, WS]) assert.ok(!text.includes(value), value);
});

test("the same difference is one finding with a count", () => {
    const found = findings({ seed: "s1", run, steps, results });
    assert.deepEqual(found.map((finding) => [finding.operation, finding.count]),
        [["tags.create", 1], ["tags.get", 1], ["tags.list", 2], ["timeEntries.listForUser", 1]]);
    assert.deepEqual(findings({ seed: "s1", run, steps, results: results.map((item) => ({ ...item, metrics: { status: true } })) }), []);
});

test("a finding that an earlier difference can explain is marked", () => {
    const found = findings({ seed: "s1", run, steps, results });
    // The read names the tag that only Clockify made, and each list follows that create.
    assert.deepEqual(found.map((finding) => finding.afterEarlierDifference), [false, true, true, true]);
    // When both sides made the tag, no later finding is marked.
    const agreed = [result(0, "tags.create", { status: 201 }, { status: 201 }, { status: true, fields: false }), ...results.slice(1)];
    assert.deepEqual(findings({ seed: "s1", run, steps, results: agreed }).map((finding) => finding.afterEarlierDifference), [false, false, false, false]);
});

test("a list after a create that only one side accepted is marked, also when the create names no record", () => {
    const refusal = step("refuse:duplicate-name", { body: { name: NAME } });
    const marks = (rows, rowSteps, answers) => findings({ seed: "s1", run: { ...run, rows }, steps: rowSteps, results: answers })
        .map((finding) => [finding.operation, finding.afterEarlierDifference]);
    for (const [live, twin] of [[201, 400], [400, 201]]) {
        const refused = result(0, "tags.create", { status: live }, { status: twin }, { status: false });
        const filter = row("owner", "POST", "/invoices/info", { path: WS + "/invoices/info", body: {} });
        assert.deepEqual(marks([run.rows[0], run.rows[2], filter], [refusal, steps[2], step("filter")],
            [refused, { ...results[2], row: 1 }, result(2, "invoices.filter", { status: 200 }, { status: 501 }, { status: false })]),
        [["tags.create", false], ["tags.list", true], ["invoices.filter", true]]);
    }
    // A report writes nothing, so the project that it names stays the same on both sides.
    const report = row("owner", "POST", "/reports/summary", { path: WS + "/reports/summary", body: {} });
    assert.deepEqual(marks([report, run.rows[1], run.rows[2]], [step("report", { body: { projects: { ids: [{ ref: "tags-1" }] } } }), steps[1], steps[2]],
        [result(0, "reports.summary", { status: 200 }, { status: 501 }, { status: false }), results[1], results[2]]),
    [["reports.summary", false], ["tags.get", false], ["tags.list", false]]);
});

test("a list or a report of any family after an earlier difference is marked, and a read of another record is not", () => {
    const wide = [run.rows[0],
        row("owner", "GET", "/invoices", { path: WS + "/invoices", query: {} }),
        row("owner", "POST", "/reports/summary", { path: WS + "/reports/summary", query: {}, body: {} }),
        row("owner", "GET", "/webhooks/{webhookId}", { path: WS + "/webhooks/" + TAG, query: {} })];
    const wideSteps = [steps[0], ...wide.slice(1).map((item) => ({ role: "owner", method: item.method, path: item.path, intent: "read", params: {} }))];
    const differ = wide.map((item, index) => ({ ...results[0], row: index }));
    assert.deepEqual(findings({ seed: "s1", run: { ...run, rows: wide }, steps: wideSteps, results: differ })
        .map((finding) => finding.afterEarlierDifference), [false, true, true, false]);
});
