import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { tsImport } from "tsx/esm/api";

import { roles } from "../generate-capabilities.mjs";
import { buildBehaviorReference } from "./behavior-reference.mjs";

const read = (file) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");
const sdk = await tsImport("../../wrapper/internal/capability-data.ts", import.meta.url);
const revision = "v" + JSON.parse(read("wrapper/package.json")).version;
const base = "https://github.com/apet97/clockify-ts-sdk/blob/" + revision + "/";
const { version, operations, settings } = buildBehaviorReference({ revision });
const lookup = (action) => operations.find((op) => op.action === action);
const matrix = "spec/evidence/role-access-matrix.json";
const ledger = JSON.parse(read("spec/evidence/live-probe-ledger.json"));
const permitted = new Set(ledger.elevation.runs.filter((run) =>
    ["capabilities", "testkit", "reports"].includes(run.feature) && !/validation|holdout/.test(run.cassette))
    .map((run) => run.cassette));
permitted.add(matrix);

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
    const compact = lines[start].startsWith("{");
    const end = compact ? start : lines.indexOf("    },", start);
    const last = end < 0 ? lines.indexOf("    }", start) : end;
    assert.ok(last >= start, url);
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
    const observations = sdk.CAPABILITY_ROWS.flatMap(([action, role, entity, cases]) =>
        cases.map(([profile, status, file, row, , caller, policy]) =>
            [sdk.CAPABILITY_SOURCES[file] + "#" + row + "/" + (caller ?? "owner"),
                { action, role, entity, profile: sdk.CAPABILITY_PROFILES[profile], status: sdk.OBSERVED_STATUSES[status], policy }]));
    const outstanding = new Map(observations);
    const used = new Set();
    let cases = 0;
    for (const op of operations) {
        for (const item of op.cases) {
            const { source, role, plan, region, settingsId, entity, status, reason } = item;
            const wire = follow(source.url, op, source);
            assert.notEqual(source.file, matrix);
            const key = source.file + "#" + source.row + "/" + (item.caller?.row ?? "owner");
            const shipped = outstanding.get(key);
            assert.ok(shipped, key);
            outstanding.delete(key);
            const { profile } = shipped;
            assert.equal(op.action, shipped.action);
            assert.deepEqual(entity, shipped.entity);
            assert.deepEqual(settings[settingsId], profile.settings);
            assert.deepEqual([role, plan, region, status], [shipped.role, profile.plan, profile.region, shipped.status]);
            assert.equal(item.ownerPolicy, shipped.policy);
            if (item.caller) {
                const read = follow(item.caller.url, lookup("workspaces.get"), item.caller);
                assert.equal(item.caller.file, source.file);
                assert.equal(read.status, 200);
                assert.equal(read.role, role);
                assert.ok(read.response.workspaceSettings);
            }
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
    assert.equal(cases, observations.length);
    assert.deepEqual(used, new Set(Object.keys(settings)));
    assert.equal(used.size, new Set(sdk.CAPABILITY_PROFILES.map((p) => JSON.stringify(p.settings))).size);
});

test("documented limits and setting comparisons lead to the action and the actual denial", () => {
    const settings = JSON.parse(read("spec/evidence/capability-settings.json"));
    const check = (url, key) => {
        assert.ok(url.startsWith(base));
        const [path, line] = url.slice(base.length).split("#L");
        assert.ok(read(path).split("\n")[line - 1].trimStart().startsWith(JSON.stringify(key) + ":"), url);
    };
    for (const op of operations) {
        check(op.requirement.url, op.action);
        check(op.comparison.url, op.action);
        const { relevant, irrelevant, untested } = op.comparison;
        assert.deepEqual([...relevant, ...irrelevant, ...untested].sort(), [...settings.settings].sort());
        if (!op.limits) continue;
        check(op.limits.url, sdk.ROLE_LIMITS[op.action].source.split("/").at(-1));
        for (const { actor, source } of op.limits.roles) {
            const row = follow(source.url, op, source);
            assert.equal(row.role, actor);
            assert.equal(row.status, 403);
        }
    }
    assert.equal(lookup("auditLogReport.search").requirement.plan, "ENTERPRISE");
    assert.equal(lookup("auditLogReport.search").limits, undefined);
    assert.equal(lookup("invoices.create").requirement.plan, "STANDARD");
    assert.ok(lookup("invoices.create").limits.roles.some(({ actor }) => actor === "member"));
    assert.ok(lookup("tasks.list").comparison.relevant.includes("adminOnlyPages.PROJECT"));
    assert.ok(lookup("projects.create").comparison.irrelevant.includes("forceDescription"));
});

test("audit denials link each trial credential to its own response without claiming Enterprise role evidence", () => {
    const audit = lookup("auditLogReport.search");
    const { url, responses } = audit.planDenial;
    const [file, line] = url.slice(base.length).split("#L");
    assert.equal(file, "spec/model/plans.json");
    assert.match(read(file).split("\n")[line - 1], /clockify\.me\/help\/administration\/audit-log/);
    assert.deepEqual(new Set(responses.map(item => item.role)), new Set(roles));
    for (const { role, plan, http, source } of responses) {
        const row = follow(source.url, audit, source);
        assert.deepEqual([role, plan, http], [row.role, "TRIAL", 401]);
        assert.equal(row.plan, plan);
        assert.equal(row.status, http);
        assert.ok(!audit.cases.some(item => item.source.url === source.url));
    }
    assert.equal(lookup("invoices.list").planDenial, undefined);
});

test("bulk tag refusals point to the single-entry update that accepts tags", () => {
    const bulk = lookup("timeEntries.startTimer");
    const note = bulk.quirks.find(item => item.text.includes("timeEntries.update"));
    assert.match(note.text, /this bulk PUT had none\. Send tagIds for each entry/);
    const row = follow(note.url, bulk);
    assert.equal(row.observed, "required-tag");
    assert.equal(row.status, 400);
    assert.ok(Array.isArray(row.request.body) && row.request.body.every(entry => !("tagIds" in entry)));
    assert.deepEqual(new Set(bulk.cases.filter(item => item.reason === note.text).map(item => item.role)),
        new Set(roles));
    const single = lookup("timeEntries.update");
    const tagged = single.cases.find(item => item.status === "supported" && item.entity.tag && settings[item.settingsId].forceTags);
    assert.ok(follow(tagged.source.url, single).request.body.tagIds.length);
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

test("grant comparisons link the same role to each position of the team manager switch", () => {
    for (const action of ["projects.create", "clients.create", "tasks.create", "tags.create"]) {
        const op = lookup(action);
        const { controls } = op.creation;
        assert.deepEqual(new Set(controls.map(c => c.role)), new Set(["owner", "member", "project_manager"]));
        for (const { role, status, disabled, enabled } of controls) {
            assert.notEqual(disabled.file, enabled.file);
            for (const [link, expected] of [[disabled, false], [enabled, true]]) {
                const row = follow(link.url, op, link);
                assert.equal(row.entity.teamManagerCreation, expected);
                assert.equal(row.role, role);
                assert.equal(row.status, status === "supported" ? 201 : 403);
            }
        }
    }
});

test("every quirk links to its operation, including validation failures that cannot establish permissions", () => {
    for (const op of operations) {
        assert.equal(new Set(op.quirks.map((q) => q.text)).size, op.quirks.length);
        for (const { text, url } of op.quirks) {
            assert.ok(text.trim());
            assert.ok(follow(url, op).status);
        }
    }
    const createField = lookup("customFields.createForWorkspace");
    const updateField = lookup("customFields.updateForWorkspace");
    const post = follow(createField.quirks.find(q => q.text.includes("optional field")).url, createField);
    const put = follow(updateField.quirks.find(q => q.text.includes("PUT enabled")).url, updateField);
    assert.equal(post.request.body.required, true);
    assert.equal(post.response.required, false);
    assert.equal(put.response.id, post.response.id);
    assert.equal(put.response.required, true);
    const stop = lookup("timeEntries.updateForUser");
    const rounded = stop.quirks.find(q => q.text.includes("COMPACT duration"));
    const response = follow(rounded.url, stop);
    assert.equal(response.status, 200);
    assert.equal(response.response.timeInterval.duration, "PT2M");
    assert.notEqual(Date.parse(response.request.body.end), Date.parse(response.response.timeInterval.end));
    assert.ok(stop.cases.every(item => item.source.url !== rounded.url));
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

test("settings links open both sides of real role comparisons and distinguish saved duration from HTTP", () => {
    for (const op of operations) {
        const { relevant, irrelevant, untested, pairs } = op.comparison;
        for (const name of untested) assert.ok(!Object.hasOwn(pairs, name));
        for (const name of [...relevant, ...irrelevant]) {
            const cases = pairs[name];
            if (irrelevant.includes(name)) {
                assert.deepEqual(new Set(cases.map(item => item.role)), new Set(roles));
            }
            for (const { role, control, observations } of cases) {
                assert.equal(observations.length, 2);
                if (control === "cutoff") {
                    assert.deepEqual(observations[0].value, observations[1].value);
                    assert.deepEqual(observations.map(item => item.locked), [true, false]);
                } else assert.notDeepEqual(observations[0].value, observations[1].value);
                for (const { source, http, value } of observations) {
                    const row = follow(source.url, op, source);
                    assert.equal(row.role, role);
                    assert.equal(row.status, http);
                    const profile = files.get(source.file).recording.settings[row.settings];
                    if (name === "forceDescription") assert.equal(profile.forceDescription, value);
                }
            }
        }
    }
    const project = lookup("projects.create").comparison.pairs;
    const member = project.forceDescription.find(item => item.role === "member");
    assert.deepEqual(member.observations.map(item => item.http), [201, 201]);
    const stops = lookup("timeEntries.updateForUser").comparison.pairs.durationFormat[0].observations;
    assert.deepEqual(stops.map(item => item.http), [200, 200]);
    assert.equal(new Set(stops.map(item => item.savedSeconds)).size, 2);
});
