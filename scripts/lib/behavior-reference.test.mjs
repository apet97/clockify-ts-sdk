import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { tsImport } from "tsx/esm/api";

import { buildBehaviorReference } from "./behavior-reference.mjs";

const read = (file) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");
const sdk = await tsImport("../../wrapper/internal/capability-data.ts", import.meta.url);
const revision = "v" + JSON.parse(read("wrapper/package.json")).version;
const base = "https://github.com/apet97/clockify-ts-sdk/blob/" + revision + "/";
const { version, operations, settings } = buildBehaviorReference({ revision });
const lookup = (action) => operations.find((op) => op.action === action);
const matrix = "spec/evidence/role-access-matrix.json";
const ledger = JSON.parse(read("spec/evidence/live-probe-ledger.json"));
const permitted = new Set(ledger.elevation.runs.filter((run) => !run.feature.includes("validation")).map((run) => run.cassette));
permitted.add(matrix);

// Follow the public line link independently of the row number. Decode just the
// object at the highlighted line and compare it with the indexed recording.
const files = new Map();
function follow(url, operation, source) {
    assert.ok(url.startsWith(base), url);
    const [file, line] = url.slice(base.length).split("#L");
    assert.ok(permitted.has(file), url);
    if (!files.has(file)) {
        const text = read(file);
        files.set(file, { lines: text.split(/\r?\n/), recording: JSON.parse(text) });
    }
    const { lines, recording } = files.get(file);
    const start = Number(line) - 1;
    const end = lines.indexOf("    },", start);
    const last = end < 0 ? lines.indexOf("    }", start) : end;
    assert.ok(last > start, url);
    const row = JSON.parse(lines.slice(start, last + 1).join("\n").replace(/,$/, ""));
    if (source) {
        assert.equal(file, source.file);
        assert.ok(Number.isInteger(source.row));
        assert.deepEqual(row, recording.rows[source.row], url);
    }
    assert.equal(row.method, operation.method, url);
    if (file === matrix) assert.equal(row.route.split("?")[0], operation.path, url);
    else assert.equal(row.operationId, operation.operationId, url);
    return row;
}

test("the reference includes every public operation, including unmeasured and historical-only operations", () => {
    assert.equal("v" + version, revision);
    const catalog = JSON.parse(read("spec/surface/operation-parity.json")).operations;
    assert.equal(operations.length, catalog.length);
    for (const { sdk: name, operationId, method, path } of catalog) {
        const op = lookup(name.slice("client.".length));
        assert.equal(op.operationId, operationId);
        assert.equal(op.method, method);
        assert.equal(op.path, path);
        assert.ok(op.summary.trim(), name);
    }
    assert.deepEqual(lookup("workspaces.addUser").cases, []);
    assert.deepEqual(lookup("workspaces.addUser").historical, []);
    assert.deepEqual(lookup("approvals.submit").cases, []);
    assert.ok(lookup("approvals.submit").historical.length > 0);
    const audit = lookup("auditLogReport.search");
    assert.ok(![...audit.cases, ...audit.historical].some((item) => item.http === 401));
    assert.equal(follow(audit.quirks.find((q) => q.text.includes("401")).url, audit).status, 401);
});

test("every public case preserves the shipped SDK context and links to its precise redacted recording", () => {
    const outstanding = new Map(sdk.CAPABILITY_ROWS.map((row) => [sdk.CAPABILITY_SOURCES[row[5]] + "#" + row[6], row]));
    const used = new Set();
    let cases = 0;
    for (const op of operations) {
        for (const item of op.cases) {
            const { source, role, plan, region, settingsId, entity, status, reason } = item;
            const wire = follow(source.url, op, source);
            assert.notEqual(source.file, matrix);
            const key = source.file + "#" + source.row;
            const shipped = outstanding.get(key);
            assert.ok(shipped, key);
            outstanding.delete(key);
            const profile = sdk.CAPABILITY_PROFILES[shipped[2]];
            assert.equal(op.action, shipped[0]);
            assert.deepEqual(entity, shipped[3]);
            assert.deepEqual(settings[settingsId], profile.settings);
            assert.deepEqual([role, plan, region, status], [shipped[1], profile.plan, profile.region, shipped[4]]);
            assert.deepEqual([role, plan, region], [wire.role, wire.plan, wire.region]);
            assert.equal(item.http, wire.status);
            assert.equal(status === "supported", wire.status >= 200 && wire.status < 300);
            if (status === "restricted") assert.ok(reason?.trim());
            else assert.equal(reason, null);
            used.add(settingsId);
            cases++;
        }
    }
    assert.equal(outstanding.size, 0);
    assert.equal(cases, sdk.CAPABILITY_ROWS.length);
    assert.deepEqual(used, new Set(Object.keys(settings)));
    assert.equal(used.size, new Set(sdk.CAPABILITY_PROFILES.map((p) => JSON.stringify(p.settings))).size);
});

test("historical role outcomes stay separate, with the exact scenario and no invented settings", () => {
    const scenarios = new Set();
    const receipts = new Set();
    for (const op of operations) {
        for (const item of op.historical) {
            assert.equal(item.source.file, matrix);
            const row = follow(item.source.url, op, item.source);
            assert.deepEqual([item.profile, item.scenario, item.plan, item.role], [row.profile, row.case, row.plan, row.role]);
            assert.equal(item.description, files.get(matrix).recording.profiles[row.profile]);
            assert.equal(item.settingsId, undefined);
            assert.equal(item.entity, undefined);
            assert.equal(item.http, row.status);
            if (item.status === "restricted") assert.equal(row.status, 403);
            else assert.ok(row.status >= 200 && row.status < 300);
            scenarios.add([op.action, item.profile, item.scenario].join("/"));
            assert.ok(!receipts.has(item.source.url));
            receipts.add(item.source.url);
        }
    }
    assert.equal(scenarios.size, sdk.HISTORICAL_ROWS.length);
    assert.equal(receipts.size, sdk.HISTORICAL_ROWS.flatMap((row) => row[3]).filter((http) => http != null).length);
    assert.ok(!lookup("approvals.resubmit").historical.some((item) => item.scenario.endsWith("without_type")));
});

test("every quirk links to its operation, including validation failures that cannot establish permissions", () => {
    for (const op of operations) {
        assert.equal(new Set(op.quirks.map((q) => q.text)).size, op.quirks.length);
        for (const { text, url } of op.quirks) {
            assert.ok(text.trim());
            assert.ok(follow(url, op).status);
        }
    }
    const resubmit = lookup("approvals.resubmit");
    const note = resubmit.quirks.find((q) => q.text.includes("without type"));
    const error = follow(note.url, resubmit);
    assert.equal(error.status, 400);
    assert.equal(error.case, "approval.resubmit_own_without_type");
    const deletion = lookup("projects.delete");
    const active = deletion.quirks.find((q) => q.text.includes("active project"));
    assert.equal(follow(active.url, deletion).status, 400);
    const detailed = lookup("reports.detailed");
    const partial = detailed.quirks.find((q) => q.text.includes("own rows"));
    assert.equal(follow(partial.url, detailed).observed, "own_rows_only");
});

test("public data omits wire payloads, identifiers and private notes", () => {
    const text = JSON.stringify({ operations, settings });
    assert.ok(!text.includes("@"), "Public data must not include email addresses");
    assert.doesNotMatch(text, /zz-sdk-test-|\b[\da-f]{24,}\b|file:\/\//i);
    assert.doesNotMatch(text, /\/Users\//);
    assert.doesNotMatch(text, /"(?:request|response|headers|workspaceIdSha256|x-clockify-notes|apiKey)":/i);
    assert.throws(() => buildBehaviorReference({ revision: "../wrong#L1" }), TypeError);
});
