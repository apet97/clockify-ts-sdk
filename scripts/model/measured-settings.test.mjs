import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { contextOf } from "./context.mjs";
import { measuredUnits, recordings } from "./recordings.mjs";

const file = "spec/evidence/recordings/settings-variation.json";
const data = () => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url)));

test("a settings-variation row carries its role and changed settings into the claim context", () => {
    const { record, row } = recordings().cite(file + "#rows/0", "outcomes");
    assert.deepEqual(contextOf({ row, record }), { role: row.role, plan: "ENTERPRISE", tokenType: "apiKey",
        environment: "developer", settings: { forceDescription: true } });
});

test("a changed setting must hold in the snapshot the row names", () => {
    const run = data();
    assert.equal(measuredUnits(run).length, run.rows.length);
    run.rows[0] = { ...run.rows[0], setting: { forceDescription: false } };
    assert.throws(() => measuredUnits(run), /disagrees with its snapshot/);
    run.rows[0] = { ...run.rows[0], setting: { forceDescription: true }, snapshot: "missing" };
    assert.throws(() => measuredUnits(run), /disagrees with its snapshot/);
});

test("a refused row may hold a malformed ID, and carries the mark of one", () => {
    const row = (operation, method, path, sent, status) => ({ case: operation, method, path, status, role: "owner", request: { path: sent }, response: null });
    const at = "/workspaces/{workspaceId}", ws = "/workspaces/000000000000000000000001";
    const read = (...rows) => measuredUnits({ environment: "developer", context: { plan: "PRO", tokenType: "apiKey" }, rows }).map(({ entity }) => entity ?? null);
    const tag = (id, status) => row("tag", "GET", at + "/tags/{tagId}", ws + "/tags/" + id, status);
    // live-small-refusals.json rows 40 and 48: Clockify takes an ID with an upper-case letter as a well-formed one.
    assert.deepEqual(read(tag("not-an-id", 400), tag("01234567890123456789012A", 400), tag("000000000000000000000002", 404)), [{ malformedId: true }, null, null]);
    // live-approval-requests.json rows 91 and 104: a type that does not exist is no ID.
    assert.deepEqual(read(row("type", "POST", at + "/approval-requests/{approvalRequestId}", ws + "/approval-requests/ZZ", 403),
        row("type", "POST", at + "/approval-requests/users/{userId}/{type}", ws + "/approval-requests/users/000000000000000000000013/ZZ", 403)), [null, null]);
    assert.deepEqual(read(row("profile", "GET", "/user", "/user", 200), row("workspaces", "GET", "/workspaces", "/workspaces", 200)), [null, null]);
    for (const wrong of [tag("not-an-id", 200), tag("6a0000000000000000000003", 400), row("profile", "GET", "/user", "/users", 200)]) {
        assert.throws(() => read(wrong), /Invalid recorded request path/);
    }
});

test("a measured row needs a known role", () => {
    const run = data();
    run.rows[0] = { ...run.rows[0], role: "auditor" };
    assert.throws(() => measuredUnits(run), /Invalid measured row/);
});
