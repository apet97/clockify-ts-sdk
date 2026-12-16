import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { tsImport } from "tsx/esm/api";

import { capabilityEvidence } from "./capability-evidence.mjs";
import { addCallerViews, compileCapabilities, registeredCapabilities, roles } from "./generate-capabilities.mjs";
import { managedTarget } from "./lib/capability-management.mjs";
import { explainedLocks, renderSettings, SCOPED_PENDING, settingValues } from "./lib/capability-settings.mjs";

const read = (name) => JSON.parse(readFileSync(new URL("../spec/" + name, import.meta.url)));
const { operations } = read("surface/operation-parity.json");
const matrix = { plan: "TRIAL", profiles: { a: "Initial" }, rows: [] };
const entry = {
    case: "probe", operationId: "postWorkspacesWorkspaceIdTimeEntries",
    method: "POST", path: "/workspaces/{workspaceId}/time-entries",
    role: "member", plan: "TRIAL", region: "global", tokenType: "apiKey",
    entity: { project: false, locked: false }, settings: "base", status: 201,
};
const base = { forceProjects: false, approvalSettings: { approvalRoles: ["ADMIN", "TEAM_MANAGER"] } };
const capture = (cassette, rows, settings = { base }) => ({
    cassette, run: { feature: "capabilities", rows, settings },
});
const compile = (...captures) => compileCapabilities({ operations, matrix, captures });

test("the compiler rejects a timer dispatch measured before the run opened", () => {
    const fixture = capture("timer-control", [{
        ...entry, entity: { ...entry.entity, mode: "timer", timerStart: "current" },
        request: { body: { start: "2026-12-14T00:18:06Z" } }, observed: { startOffsetMs: 240 },
    }]);
    fixture.run.recordedAt = "2026-12-14T00:18:06.111Z";
    assert.equal(compile(fixture).rows.length, 1);
    fixture.run.recordedAt = "2026-12-14T00:19:56.817Z";
    assert.throws(() => compile(fixture), /unconfirmed timer start control/);
});

test("a public result does not turn a name-only POST into an explicit public request", () => {
    const project = { ...entry, operationId: "createProject", path: "/workspaces/{workspaceId}/projects",
        settings: "base", response: { public: true } };
    const omitted = { ...project, entity: { usesProjectDefault: true }, request: { body: { name: "Ordinary" } } };
    const hidden = { ...project, entity: { visibility: "private" }, request: { body: { name: "Private", isPublic: false } },
        response: { public: false } };
    const rows = (row) => compile(capture("creation-control", [row])).rows;
    assert.deepEqual(rows(omitted)[0][3], { usesProjectDefault: true });
    assert.deepEqual(rows(hidden)[0][3], { visibility: "private" });
    assert.equal(rows({ ...hidden, status: 403, response: null })[0][4], "restricted");
    for (const invalid of [
        { ...omitted, entity: {} }, { ...hidden, entity: {} }, { ...hidden, request: omitted.request },
        { ...omitted, request: hidden.request }, { ...hidden, response: { public: true } },
        { ...omitted, response: {} }, { ...omitted, request: { body: { name: "Ordinary", isPublic: true } } },
        { ...omitted, entity: { visibility: "public", usesProjectDefault: true } },
    ]) assert.deepEqual(rows(invalid), []);
});

test("held-out labels and validation features independently prevent training", () => {
    const mislabeled = capture("cassettes/elevation/capabilities-sweep-holdout-a-20261214100000000.json", [entry]);
    const validation = capture("ordinary-name", [entry]);
    validation.run.feature = "capabilities-validation";
    const result = compile(mislabeled, validation, capture("capabilities-validation-sweep-holdout-a.json", [entry]));
    assert.deepEqual(result.rows, []);
    assert.deepEqual(result.profiles, []);
    assert.deepEqual(result.settings.sources, []);
});

test("caller-specific permissions need the same role and unchanged owner settings on both sides", () => {
    const cassette = "evidence/cassettes/elevation/capabilities-sweep-member-projects-off-20261214031244350.json";
    const sample = { cassette, run: read(cassette) };
    const data = compile(sample);
    const member = (d) => d.rows.filter(([action, role]) => role === "member" && action === "clients.get");
    const replay = (change) => {
        const current = structuredClone(data), copy = structuredClone(sample);
        change?.(copy);
        addCallerViews(current, [copy]);
        assert.deepEqual(current.settings, data.settings);
        return member(current);
    };
    assert.equal(member(data).length, 1);
    assert.equal(replay().length, 2);
    const own = (r) => r.rows.find((row) => row.operationId === "getWorkspaceInfo" && row.role === "member");
    for (const change of [
        ({ run }) => { run.feature = "capabilities-validation"; },
        ({ run }) => { run.rows.at(-1).response.workspaceSettings.forceTags = true; },
        ({ run }) => { own(run).role = "team_manager"; },
        ({ run }) => { own(run).response.id = "different"; },
        ({ run }) => { own(run).status = 403; },
        ({ run }) => { own(run).response.workspaceSettings.forceTags = true; },
    ]) assert.deepEqual(replay(change), member(data));
});

test("a named billable POST refusal needs the paired save, empty check and two independent successes", () => {
    const sample = (name) => {
        const cassette = "evidence/cassettes/elevation/capabilities-sweep-" + name + ".json";
        return { cassette, run: read(cassette) };
    };
    const enabled = sample("reference-billable-20261214003704051");
    const disabled = sample("member-billable-off-20261214032900249");
    function restricted(...examples) {
        return compile(...examples).rows.some(([action, role, , entity, result]) =>
            action === "timeEntries.create" && role === "member" && entity.billable === true && result === "restricted");
    }
    assert.equal(restricted(enabled, disabled), true);
    assert.equal(restricted(disabled), false);
    for (const change of [
        (rows, i) => { rows[i].observed = "billable-create-unconfirmed"; },
        (rows, i) => { rows[i + 1].response = [{ id: "created" }]; },
        (rows, i) => { rows[i - 5].request.body.billable = true; },
        (rows, i) => { rows[i - 4].response.billable = true; },
        (rows) => { rows.find((r) => r.role === "owner" && r.observed === "billable-create-confirmed").status = 400; },
    ]) {
        const copy = structuredClone(disabled);
        change(copy.run.rows, copy.run.rows.findIndex((r) => r.observed === "billable-create-refused"));
        assert.equal(restricted(enabled, copy), false);
    }
});

test("billable validation refusals require unchanged readbacks and independent successful controls", () => {
    const sample = (label) => {
        const cassette = "evidence/cassettes/elevation/capabilities-billable-" + label + ".json";
        return { cassette, run: read(cassette) };
    };
    const baseline = sample("everyone-20261213080916569");
    const managers = sample("managers-20261213081736751");
    const admins = sample("admins-only-20261213081922076");
    const refusals = (...cases) => compile(...cases).rows.filter((row) => row[7] === "billable-change")
        .map((row) => row[1]).sort();
    assert.deepEqual(refusals(admins), []);
    assert.deepEqual(refusals(admins, baseline), ["member"]);
    assert.deepEqual(refusals(admins, managers), ["project_manager", "team_manager"]);
    assert.deepEqual(refusals(admins, managers, baseline), ["member", "project_manager", "team_manager"]);
    for (const alter of [
        (rows, i) => { rows[i + 1].response.billable = true; },
        (rows, i) => { rows[i - 1].response.userId = "different"; },
        (rows, i) => { rows[i - 2].request.body.start = rows[i].request.body.end; },
        (rows, i) => { rows[i + 3].status = 400; },
    ]) {
        const { run } = structuredClone(admins);
        alter(run.rows, run.rows.findIndex((r) => r.role === "team_manager" && r.status === 400));
        assert.deepEqual(refusals({ ...admins, run }, managers), ["project_manager"]);
    }
});

test("billable creates and reversals require the same verified entry and independent controls", () => {
    const cassette = "evidence/cassettes/elevation/capabilities-billable-from-true-20261213091252300.json";
    const run = read(cassette);
    const member = (value) => compile({ cassette, run: value }).rows.filter((row) => row[1] === "member")
        .map(([action, , , entity]) => [action, entity.billable, entity.changesBillable]);
    const created = ["timeEntries.create", true, undefined];
    assert.deepEqual(member(run), [created, ["timeEntries.update", true, false], ["timeEntries.update", true, true]]);
    const start = run.rows.findIndex((row) => row.role === "member" && row.method === "POST");
    for (const alter of [
        (rows) => { rows[start].request.body.billable = false; },
        (rows) => { rows[start].request.body.type = "BREAK"; },
        (rows) => { rows[start].request.body.projectId = "unexpected"; },
        (rows) => { delete rows[start].request.body.end; },
        (rows) => { delete rows[start].request.body; },
        (rows) => { rows[start + 1].response.billable = false; },
        (rows) => { rows[start + 1].response.userId = "another-author"; },
        (rows) => { rows[start + 1].role = "member"; },
    ]) {
        const copy = structuredClone(run);
        alter(copy.rows);
        assert.deepEqual(member(copy), []);
    }
    for (const alter of [
        (rows) => { rows[start + 2].request.body.billable = false; },
        (rows) => { rows[start + 3].response.billable = false; },
        (rows) => { rows[start + 4].request.body.billable = true; },
        (rows) => { rows[start + 5].response.billable = true; },
        (rows) => { rows[start + 7].status = 403; },
    ]) {
        const copy = structuredClone(run);
        alter(copy.rows);
        assert.deepEqual(member(copy), [created]);
    }
});

test("the offline viewer's contexts reproduce the recorded role, status and source in the public API", async () => {
    const data = registeredCapabilities();
    const { canPerform, capabilitySnapshot } = await tsImport("../wrapper/capabilities.ts", import.meta.url);
    const summary = capabilityEvidence(data);
    assert.deepEqual(summary.actionsWithSomeRoles, ["invoiceSettings.update"]);
    const combined = "team_manager+project_manager";
    const cases = data.actions.flatMap((action) => capabilityEvidence(data, [action, combined]).cases.map((item) => ({ action, ...item })));
    assert.equal(cases.length, summary.combinedObservations);
    assert.equal(cases.length, 283);
    for (const { action, context, source, status } of cases) {
        assert.deepEqual(context.roles, ["project_manager", "team_manager"]);
        const prediction = canPerform(action, context);
        assert.deepEqual([prediction.evidence, prediction.status, prediction.source], ["observed", status, source]);
    }
    const statusRoles = new Set(capabilityEvidence(data, ["workspaces.updateUserStatus"]).cases.map(({ context }) => context.role));
    assert.deepEqual(statusRoles, new Set([...roles, "admin"]));
    assert.deepEqual(capabilityEvidence(data, ["workspaces.updateUserStatus", "admin"]).cases
        .map(({ context, status }) => [context.role, context.entity.targetRole, status]),
    [["admin", "admin", "restricted"], ["admin", "owner", "restricted"]]);
    const records = new Map();
    let count = 0;
    for (const action of data.actions) {
        const { cases, historical } = capabilityEvidence(data, [action]);
        assert.equal(!cases.length && !historical.length, summary.actionsWithoutObservations.includes(action));
        assert.equal(!cases.length && Boolean(historical.length), summary.actionsWithHistoricalCasesOnly.includes(action));
        for (const item of historical) {
            assert.equal(item.context.settings, undefined);
            const prediction = canPerform(action, item.context);
            assert.equal(prediction.status, item.status, item.source);
            assert.equal(prediction.source, item.source);
            assert.deepEqual(capabilitySnapshot(item.context)[action], prediction);
        }
        for (const result of cases) {
            const { context, source, status } = result;
            const prediction = canPerform(action, context);
            assert.equal(prediction.status, status, source);
            assert.equal(prediction.source, source);
            assert.equal(prediction.evidence, "observed");
            assert.deepEqual(capabilitySnapshot(context)[action], prediction);
            assert.doesNotMatch(source, /capabilities-validation-|measures-subjects-verify-/);
            const [file, index] = source.split("#rows/");
            if (!records.has(file)) records.set(file, read(file.slice("spec/".length)).rows);
            const wire = records.get(file)[Number(index)];
            assert.equal(wire.role, context.role);
            assert.equal(prediction.match.callerSettingsSource, result.callerSettingsSource);
            if (result.callerSettingsSource) {
                const [actorFile, readIndex] = result.callerSettingsSource.split("#rows/");
                assert.equal(actorFile, file);
                const ownRead = records.get(file)[Number(readIndex)];
                assert.equal(ownRead.role, context.role);
                assert.equal(ownRead.operationId, "getWorkspaceInfo");
                assert.equal(ownRead.status, 200);
                assert.equal(ownRead.settings, wire.settings);
                assert.deepEqual(ownRead.response.workspaceSettings, context.settings);
            }
            assert.equal(wire.plan, context.plan);
            assert.equal(wire.status >= 200 && wire.status < 300 ? "supported" : "restricted", status);
            assert.equal(operations.find((op) => op.operationId === wire.operationId)?.sdk, "client." + action);
            const paths = Object.keys(settingValues(context.settings));
            const exception = context.role === "admin" ? data.admin.exceptions.find((rule) =>
                rule.action === action && rule.entity.targetRole === context.entity.targetRole) : undefined;
            const checkException = (answer) => {
                assert.equal(answer.status, "restricted", source);
                assert.equal(answer.evidence, "inferred", source);
                assert.equal(answer.source, exception.source, source);
                assert.equal(answer.match.corroboratingCase, source);
                assert.equal(answer.match.recordedCase, undefined, source);
                assert.deepEqual(answer.match.blockedSettings, [], source);
            };
            for (const key of new Set([...Object.keys(context.settings), ...paths])) {
                const settings = { ...context.settings };
                const [parent, child] = key.split(".");
                if (parent === "adminOnlyPages" && child) {
                    const pages = settings.adminOnlyPages;
                    settings.adminOnlyPages = pages.includes(child) ? pages.filter((p) => p !== child) : [...pages, child];
                    const changed = canPerform(action, { ...context, settings });
                    if (prediction.match.ignoredSettings[key]) {
                        assert.equal(changed.status, status, source + " proved " + key + " irrelevant");
                        assert.equal(changed.match.ignoredSettings[key], prediction.match.ignoredSettings[key]);
                    } else if (changed.evidence === "observed") {
                        assert.notEqual(changed.source, source);
                        assert.ok(changed.match.matchedSettings.includes(key));
                    } else if (exception) {
                        checkException(changed);
                    } else if (!changed.match.blockedSettings.includes(key)) {
                        assert.equal(changed.status, "unknown", source);
                        assert.equal(changed.match.blockedSettings.length, 1, source);
                        const [name, page] = changed.match.blockedSettings[0].split(".");
                        const other = { ...settings };
                        if (page) {
                            assert.equal(name, "adminOnlyPages", source);
                            other[name] = other[name].includes(page) ? other[name].filter((p) => p !== page) : [...other[name], page];
                        } else {
                            assert.equal(typeof other[name], "boolean", source);
                            other[name] = !other[name];
                        }
                        const neighbor = canPerform(action, { ...context, settings: other });
                        assert.equal(neighbor.evidence, "observed", source);
                        assert.notEqual(neighbor.source, source);
                    }
                    continue;
                }
                if (child) {
                    settings[parent] = { ...settings[parent] };
                    delete settings[parent][child];
                } else delete settings[parent];
                const absent = canPerform(action, { ...context, settings });
                const compared = paths.includes(key) ? [key] : paths.filter((path) => path.startsWith(key + "."));
                assert.ok(compared.length);
                const required = compared.filter((path) => !prediction.match.ignoredSettings[path]);
                if (!required.length) {
                    assert.equal(absent.status, status, source + " proved " + key + " irrelevant");
                    for (const path of compared) {
                        assert.equal(absent.match.ignoredSettings[path], prediction.match.ignoredSettings[path]);
                        assert.ok(!absent.match.matchedSettings.includes(path));
                    }
                } else if (exception) {
                    checkException(absent);
                } else {
                    const limit = data.roleLimits[action];
                    const denial = (!limit?.subject || limit.subject === context.entity.subject) && limit?.cases[context.role];
                    if (absent.evidence === "derived") {
                        assert.equal(absent.status, "restricted", source);
                        assert.equal(absent.rule, "disabled-module", source);
                        assert.equal(status, "restricted", source);
                    } else if (denial) {
                        assert.equal(absent.status, "restricted", source);
                        assert.equal(absent.evidence, "inferred", source);
                        assert.equal(absent.source, limit.source, source);
                        assert.equal(absent.match.corroboratingCase, denial, source);
                    } else {
                        assert.equal(absent.status, "unknown", source + " missing " + key);
                    }
                    assert.equal(absent.match.recordedCase, undefined, source);
                    assert.deepEqual(absent.match.blockedSettings, required.sort(), source);
                }
            }
            count++;
        }
    }
    assert.equal(count, summary.observations);
    const member = capabilityEvidence(data, ["projects.create", "member"]);
    assert.ok(member.cases.length && member.cases.every((item) => item.context.role === "member"));
    assert.deepEqual(capabilityEvidence(data, ["files.uploadImage"]).cases, []);
    for (const args of [["projects"], ["projects.create", "any"], ["projects.create", "member+owner"], ["projects.create", "member", "extra"]]) {
        assert.throws(() => capabilityEvidence(data, args), TypeError);
    }
});

test("a successful response without the other user's seeded entry cannot establish access", async () => {
    const { canPerform } = await tsImport("../wrapper/capabilities.ts", import.meta.url);
    const { runs } = read("evidence/live-probe-ledger.json").elevation;
    const reports = new Set();
    for (const { feature, cassette } of runs) {
        if (feature !== "capabilities" || !cassette.includes("/capabilities-sweep-")) continue;
        const run = read(cassette.slice("spec/".length));
        for (const row of run.rows) {
            if (row.observed !== "fixture-not-visible" || row.entity?.subject !== "other") continue;
            const { role, tokenType, plan, region, entity } = row;
            const action = operations.find((op) => op.operationId === row.operationId).sdk.slice("client.".length);
            const result = canPerform(action, { role, tokenType, plan, region, entity, settings: run.settings[row.settings] });
            assert.equal(row.status, 200);
            assert.equal(result.status, "unknown", cassette + " " + action + " " + role);
            assert.equal(result.source, undefined);
            if (action.startsWith("reports.")) reports.add(action);
        }
    }
    for (const name of ["reports.detailed", "reports.summary", "reports.weekly"]) assert.ok(reports.has(name));
});

test("the action list agrees with all 175 names, and historical cases require a separate lookup", async () => {
    const { OPERATION_NAMES } = await tsImport("../wrapper/operations-data.ts", import.meta.url);
    const historical = read("evidence/role-access-matrix.json");
    const data = compileCapabilities({ operations, matrix: historical, captures: [] });
    assert.equal(data.actions.length, 175);
    assert.deepEqual(data.actions, OPERATION_NAMES);
    assert.deepEqual(data.rows, []);
    assert.deepEqual(data.profiles, []);
    assert.deepEqual(data.historical.find(([, profile, name]) => profile === "a" && name === "entry.update_in_approved_week"),
        ["timeEntries.update", "a", "entry.update_in_approved_week", [403, null, null, 403], [4005, null, null, 4005]]);
    assert.deepEqual(data.historical.filter(([, , name]) => name === "task.create_duplicate_name"),
        [["tasks.create", "c", "task.create_duplicate_name", [null, 403, 403, 403]]]);
});

test("only deliberate probes contribute, with an exact pointer to the first equivalent observation", () => {
    const ignored = capture("other-feature", [entry]);
    ignored.run.feature = "intent";
    const first = capture("original", [{ ...entry, case: "setup" }, { ...entry, case: "settings-probe" }]);
    const equivalent = capture("verification", [{ ...entry, entity: { locked: false, project: false } }], {
        base: { approvalSettings: { approvalRoles: ["TEAM_MANAGER", "ADMIN"] }, forceProjects: false },
    });
    const result = compile(ignored, first, equivalent);
    assert.equal(result.profiles.length, 1);
    assert.deepEqual(result.sources, ["original"]);
    assert.deepEqual(result.rows, [["timeEntries.create", "member", 0, entry.entity, "supported", 0, 1]]);
});

test("timer stops require a named field refusal, a running timer and the verified required-field context", () => {
    const { operationId, method, path } = operations.find(({ sdk }) => sdk === "client.timeEntries.updateForUser");
    const row = { ...entry, operationId, method, path, entity: { running: true, requiredCustomField: true, kiosk: false },
        status: 400, code: 501, observed: "omission-refused" };
    const result = compile(capture("stop", [row])).rows[0];
    assert.equal(result[4], "restricted");
    assert.equal(result[7], "required-custom-field");
    for (const change of [{ observed: "field-reference-only" }, { status: 409 }, { entity: { running: true } },
        { code: 500 }, { entity: { ...row.entity, running: false } }, { entity: { ...row.entity, customFieldSupplied: true } }]) {
        assert.deepEqual(compile(capture("other", [{ ...row, ...change }])).rows, []);
    }
});

test("an ambiguous field reference on a running timer needs both matching stop and cleanup controls", () => {
    const load = (name) => ({ cassette: name, run: read("evidence/cassettes/elevation/capabilities-entry-field-measure-" + name + ".json") });
    const required = load("stop-20261213073428615"), optional = load("optional-stop-20261213073818206");
    const outcomes = (...data) => compile(...data).rows.filter(([a, role]) =>
        a === "timeEntries.updateForUser" && role === "member").map((r) => r[4]).sort();
    assert.deepEqual(outcomes(required), []);
    assert.deepEqual(outcomes(required, optional), ["restricted", "supported"]);
    for (const change of [
        (r) => { r.observed = "unclassified-validation"; },
        (r) => { r.entity.checkboxDefault = false; },
        (r) => { r.request.body.description = "extra"; },
    ]) {
        const altered = structuredClone(required);
        change(altered.run.rows.find((r) => r.role === "member" && r.method === "PATCH"));
        assert.deepEqual(outcomes(altered, optional), ["supported"]);
    }
    const incomplete = structuredClone(required);
    incomplete.run.rows = incomplete.run.rows.filter((r) => r.method !== "DELETE");
    assert.deepEqual(outcomes(incomplete, optional), ["supported"]);
    const missingCheck = structuredClone(optional);
    missingCheck.run.rows = missingCheck.run.rows.filter((r) => r.case !== "entry-field-stop-after");
    assert.ok(!outcomes(required, missingCheck).includes("restricted"));
});

test("a change-history observation covers only its single requested document type", () => {
    const { operationId, method, path } = operations.find(({ sdk }) => sdk === "client.entityChangesExperimental.listCreated");
    const row = { ...entry, operationId, method, path, status: 200, entity: { changes: "TAGS" } };
    for (const type of [undefined, "PROJECTS", ["TAGS", "PROJECTS"]]) {
        assert.deepEqual(compile(capture("different", [{ ...row, request: { query: { type } } }])).rows, []);
    }
    const compiled = compile(capture("tags", [{ ...row, request: { query: { type: "TAGS" } } }]));
    assert.equal(compiled.rows.length, 1);
    assert.deepEqual(compiled.rows[0][3], { changes: "TAGS" });
});

test("legacy task edits require the prior state of that exact task on that exact project", () => {
    const cassette = "evidence/cassettes/elevation/capabilities-measure-20261213022107426.json";
    const run = read(cassette);
    const created = run.rows.find((r) => r.case === "setup" && r.operationId === "addTaskOnProject");
    const edit = run.rows.find((r) => r.case === "probe" && r.operationId === "updateTaskOnProject");
    const build = (...rows) => compile(capture(cassette, rows, run.settings)).rows;
    assert.equal(build(created, edit)[0][3].taskStatus, "ACTIVE");
    assert.deepEqual(build(edit, created), []);
    for (const patch of [{ id: created.response.projectId }, { projectId: created.response.id }, { status: null }]) {
        assert.deepEqual(build({ ...created, response: { ...created.response, ...patch } }, edit), []);
    }
});

test("history query order and exact repeated values are independent evidence", () => {
    const { operationId, method, path } = operations.find(({ sdk }) => sdk === "client.entityChangesExperimental.listDeleted");
    const pair = ["TAGS", "PROJECTS"], reversed = [...pair].reverse();
    const row = { ...entry, operationId, method, path, status: 200, entity: { changes: pair } };
    const { rows } = compile(capture("ordered", [
        { ...row, request: { query: { type: [...pair] } } },
        { ...row, status: 403, request: { query: { type: reversed } } },
        { ...row, status: 403, entity: { changes: reversed }, request: { query: { type: [...reversed] } } },
    ]));
    assert.deepEqual(rows.map((r) => [r[3].changes, r[4]]), [[pair, "supported"], [reversed, "restricted"]]);
});

test("conflicting observations stay unknown for that setting, entity and role even after another success", () => {
    const result = compile(capture("observations", [
        entry, { ...entry, status: 403 }, entry,
        { ...entry, settings: "required", status: 400, observed: "required-field" },
        { ...entry, entity: { project: true, archived: true }, status: 400, observed: "archived" },
        { ...entry, role: "owner" },
    ], { base, required: { ...base, forceProjects: true } }));
    assert.equal(result.profiles.length, 2);
    assert.deepEqual(result.rows.map(([, role, , , status, , , reason]) => [role, status, reason]), [
        ["member", "restricted", "required-field"],
        ["member", "restricted", "archived"],
        ["owner", "supported", undefined],
    ]);
});

test("a lock refusal and an allowed write can coexist on opposite sides of the cutoff", () => {
    const locked = { ...entry, entity: { ...entry.entity, locked: true }, status: 403, code: 1003 };
    const result = compile(capture("lock", [locked, entry], { base: { lockTimeEntries: "2026-01-01T00:00:00Z" } }));
    assert.deepEqual(result.rows.map(([, , , entity, status, , , reason]) => [entity.locked, status, reason]), [
        [true, "restricted", "locked"], [false, "supported", undefined],
    ]);
});

test("a failed request or missing context does not become permission evidence", () => {
    const ignored = [
        ...[null, 400, 401, 402, 404, 409, 429, 503].map((status) => ({ ...entry, status })),
        { ...entry, plan: "unknown" }, { ...entry, case: "cleanup" }, { ...entry, settings: "empty" },
        { ...entry, role: "other" }, { ...entry, entity: undefined }, { ...entry, tokenType: "other" },
    ];
    assert.deepEqual(compile(capture("inconclusive", ignored, { base, empty: {} })).rows, []);
    assert.throws(() => compile(capture("drift", [{ ...entry, method: "GET" }])), /unknown probe operation/);
});

test("classifies an active-task refusal only with a matching successful completed-task control", () => {
    const { operationId, method, path } = operations.find((op) => op.sdk === "client.tasks.delete");
    const row = { ...entry, operationId, method, path, role: "owner", status: 400, code: 501,
        entity: { visibility: "public", archived: false, managed: true, taskStatus: "ACTIVE" } };
    const done = { ...row, status: 200, entity: { ...row.entity, taskStatus: "DONE" } };
    const first = capture("active", [row]);
    assert.equal(compile(first).rows.length, 0);
    for (const alternative of [
        { ...done, role: "member" }, { ...done, entity: { ...done.entity, archived: true } }, { ...done, plan: "BASIC" },
    ]) assert.ok(!compile(first, capture("other", [alternative])).rows.some((r) => r[4] === "restricted"));
    const outcomes = compile(first, capture("completed", [done])).rows;
    assert.deepEqual(Object.fromEntries(outcomes.map((r) => [r[3].taskStatus, [r[4], r[7]]])), {
        ACTIVE: ["restricted", "active-task"], DONE: ["supported", undefined],
    });
});

test("the generic entry field errors need optional and independent supplied-value controls for the same fixture", () => {
    const load = (name) => ({ cassette: name, run: read("evidence/cassettes/elevation/capabilities-entry-field-measure-" + name + ".json") });
    const required = load("20261213070151779"), optional = load("optional-20261213070511368");
    const match = (...data) => compile(...data).rows.filter(([a, role, , e]) =>
        a === "timeEntries.createForUser" && role === "member" && e.requiredCustomField === true);
    assert.deepEqual(match(required, optional).map((r) => [r[3].customFieldSupplied, r[4]]),
        [[true, "supported"], [false, "restricted"]]);
    assert.deepEqual(match(required).map((r) => r[4]), ["supported"]);
    const changed = structuredClone(optional);
    changed.run.rows.find((r) => r.observed === "ui-kiosk-off-optional-checked").response[0].name += "-changed";
    assert.deepEqual(match(required, changed).map((r) => r[4]), ["supported"]);
    const incomplete = structuredClone(required);
    for (const row of incomplete.run.rows.filter((r) => r.case === "entry-field-value-check")) {
        row.response.customFieldValues = [];
    }
    assert.deepEqual(match(incomplete, optional), []);
});

test("an entry refusal needs both successful controls and the confirmed task on its actual project", () => {
    const load = (name) => ({ cassette: name, run: read("evidence/cassettes/elevation/capabilities-entities-" + name + ".json") });
    const a = load("public-entries-20261213055206598"), b = load("private-entries-20261213055548751");
    const target = (result) => result.rows.find(([action, role, , e]) => action === "timeEntries.create" &&
        role === "member" && e.taskStatus === "DONE" && e.visibility === "private" && e.archived === false);
    const match = target(compile(a, b));
    assert.equal(match[4], "restricted");
    assert.equal(match[7], "entry-combination");
    assert.equal(b.run.rows[match[6]].status, 400);
    assert.equal(target(compile(b)), undefined);
    const missingOwner = structuredClone(b);
    missingOwner.run.rows = missingOwner.run.rows.filter((r) => r.case !== "probe" || r.role !== "owner");
    assert.equal(target(compile(a, missingOwner)), undefined);
    const wrongTask = structuredClone(b);
    wrongTask.run.rows[match[6]].request.body.taskId = "ffffffffffffffffffffffff";
    assert.equal(target(compile(a, wrongTask)), undefined);
    const differentProfile = structuredClone(a);
    Object.values(differentProfile.run.settings)[0].forceTags = true;
    assert.equal(target(compile(differentProfile, b)), undefined);
});

test("a manager's target requires the same confirmed assignment before and after each write", () => {
    const cassette = "evidence/cassettes/elevation/capabilities-sweep-reference-managed-20261214020604807.json";
    const run = read(cassette);
    const decisions = (capture) => compile({ cassette, run: capture }).rows.filter((r) =>
        r[1] === "team_manager" && r[3].managedUser !== undefined);
    const rows = decisions(run);
    assert.equal(rows.length, 8);
    assert.ok(rows.every((r) => r[3].subject === "other" && r[3].managedUser && r[4] === "restricted"));
    const index = rows.find((r) => r[0] === "timeEntries.createForUser")[6];
    const user = run.rows[index].request.path.split("/")[4];
    const controls = run.rows.flatMap((r, i) => r.case === "managed-relationship" &&
        r.request.path.endsWith("/users/" + user + "/managers") ? [i] : []);
    assert.equal(controls.length, 2);
    for (const control of controls) {
        const incomplete = structuredClone(run);
        incomplete.rows[control].lastPage = false;
        assert.deepEqual(decisions(incomplete), []);
        const changed = structuredClone(run);
        changed.rows[control].response = [];
        assert.deepEqual(decisions(changed), []);
    }
    const mislabeled = structuredClone(run);
    mislabeled.rows[index].entity.managedUser = false;
    assert.equal(decisions(mislabeled).length, 7);
    const wrongUser = structuredClone(run);
    wrongUser.rows[index].request.path = wrongUser.rows[index].request.path.replace(user, "000000000000000000009999");
    assert.equal(decisions(wrongUser).length, 7);
});

test("a combined caller in the team manager's seat keeps the same managed target proof", () => {
    const run = read("evidence/cassettes/elevation/capabilities-sweep-reference-managed-20261214020604807.json");
    const index = run.rows.findIndex((r) => r.entity?.managedUser === true && r.role === "team_manager" &&
        r.request.path.endsWith("/time-entries") && r.method === "POST");
    assert.equal(managedTarget(run, index, "timeEntries.createForUser"), true);
    const combined = structuredClone(run);
    for (const row of combined.rows) if (row.role === "team_manager") row.role = "team_manager+project_manager";
    assert.equal(managedTarget(combined, index, "timeEntries.createForUser"), true);
    combined.rows[index].role = "team_manager";
    assert.equal(managedTarget(combined, index, "timeEntries.createForUser"), false);
});

test("an unassigned member needs complete roster, relationship and fixture receipts", () => {
    const cassette = "evidence/cassettes/elevation/capabilities-sweep-reference-unmanaged-20261214021942758.json";
    const run = read(cassette);
    const decisions = (capture) => compile({ cassette, run: capture }).rows.filter((r) =>
        r[1] === "team_manager" && r[3].managedUser === false);
    const rows = decisions(run);
    assert.equal(rows.length, 8);
    assert.ok(rows.every((r) => r[3].subject === "other" && r[4] === "restricted"));
    const index = rows.find((r) => r[0] === "timeEntries.createForUser")[6];
    const user = run.rows[index].request.path.split("/")[4];
    const without = (edit) => {
        const copy = structuredClone(run);
        edit(copy.rows);
        return decisions(copy);
    };
    for (const [i, row] of run.rows.entries()) {
        if (row.case === "managed-roster") {
            assert.deepEqual(without((r) => r.splice(i, 1)), []);
            assert.deepEqual(without((r) => { r[i].lastPage = false; }), []);
            assert.deepEqual(without((r) => { r[i].response.find((u) => u.id === user).status = "INACTIVE"; }), []);
        }
        if (row.case === "managed-relationship" && row.request.path.endsWith("/users/" + user + "/managers")) {
            assert.deepEqual(without((r) => { r[i].response = [{ id: "000000000000000000009999" }]; }), []);
        }
    }
    const remaining = without((r) => {
        const seed = r.find((s) => s.case === "managed-seed" && s.request.path.endsWith("/expenses"));
        seed.response.userId = "000000000000000000009999";
    });
    assert.ok(remaining.some((r) => r[0] === "expenses.create"));
    assert.ok(!remaining.some((r) => ["expenses.update", "expenses.delete"].includes(r[0])));
});

test("a generic cost error requires the same successful query and both local seeded controls", () => {
    function report(label) {
        const cassette = "evidence/cassettes/elevation/capabilities-sweep-" + label + ".json";
        const run = read(cassette);
        run.rows = run.rows.filter((row) => row.case !== "probe" || row.response?.timeInterval ||
            (row.operationId === "generateSummaryReport" && row.role === "owner" &&
                row.entity.subject === "self" && !row.entity.project && row.entity.measure !== "PROFIT"));
        return { cassette, run };
    }
    const on = report("full-baseline-20261214001756817");
    const off = report("cost-rates-off-20261214011217437");
    const cost = (...runs) => compile(...runs).rows.filter(([name, , , entity]) =>
        name === "reports.summary" && entity.measure === "COST").map((row) => row[4]).sort();
    assert.deepEqual(cost(off), []);
    assert.deepEqual(cost(off, on), ["restricted", "supported"]);
    const byMeasure = ({ run }, measure) => run.rows.find((row) => row.entity?.measure === measure);
    const differentRequest = structuredClone(on);
    byMeasure(differentRequest, "COST").request.body.rounding = true;
    assert.deepEqual(cost(differentRequest, off), ["supported"]);
    for (const corrupt of [
        (run) => { byMeasure(run, "HIDE_AMOUNT").response.totals[0].entriesCount = 0; },
        (run) => { byMeasure(run, "EARNED").response.totals[0].totalTime++; },
        (run) => { byMeasure(run, "EARNED").request.body.dateRangeEnd = "2026-12-02T00:00:00.000Z"; },
        (run) => { byMeasure(run, "EARNED").role = "member"; },
        (run) => { byMeasure(run, "COST").code = 404; },
        (run) => { Object.values(run.run.settings)[0].forceProjects = true; },
    ]) {
        const copy = structuredClone(off);
        corrupt(copy);
        assert.deepEqual(cost(on, copy), ["supported"]);
    }
});

test("report authorization is specific to the requested monetary measure and target", () => {
    const cassette = "evidence/cassettes/elevation/reports-measures-20261213050121455.json";
    const run = read(cassette);
    run.rows = run.rows.filter((r) => r.case !== "probe" ||
        (r.operationId === "generateSummaryReport" && r.role === "member" && r.entity.measure !== "EARNED"));
    const probe = (measure) => run.rows.find((r) => r.entity?.measure === measure);
    probe("PROFIT").status = 401;
    const data = compile({ cassette, run });
    assert.deepEqual(data.rows.map((r) => [r[3].measure, r[4]]), [["HIDE_AMOUNT", "supported"], ["COST", "restricted"]]);
    probe("COST").entity.measure = "PROFIT";
    assert.equal(compile({ cassette, run }).rows.length, 1);
    probe("HIDE_AMOUNT").entity.subject = "self";
    assert.deepEqual(compile({ cassette, run }).rows, []);
});

function omitVariant(label, select, changes) {
    const cassette = "evidence/cassettes/elevation/capabilities-" + label + ".json";
    const run = read(cassette);
    const index = run.rows.findIndex((r) => r.case === "probe" && select(r));
    const provided = (value) => compile({ cassette, run: value }).rows.some((r) => r[6] === index);
    assert.ok(index >= 0 && provided(run), "missing source " + label);
    for (const change of changes) {
        const copy = structuredClone(run);
        change(copy.rows[index]);
        assert.equal(provided(copy), false, label + " " + String(change));
    }
}

test("only the approval state on the wire can establish a permission for that filter", () => {
    omitVariant("approved-20261213051250912", (r) => r.entity.approvalState === "APPROVED", [
        (r) => { delete r.request.query.status; },
        (r) => { r.request.query.status = "PENDING"; },
        (r) => { r.entity.approvalState = null; },
    ]);
});

test("the approved entry PUT establishes only a refusal of the identical edit", () => {
    omitVariant("approved-entry-20261213052620101", (r) => r.method === "PUT" && r.role === "owner", [
        (r) => { delete r.entity.unchanged; },
        (r) => { r.entity.unchanged = false; },
    ]);
});

test("missing UI switches or a lost checkbox value do not create a broader permission", () => {
    omitVariant("access-20261213082800631", (r) => r.role === "team_manager" &&
        r.operationId === "getWorkspacesWorkspaceIdTimeEntriesTimeEntryId", [
        (r) => { delete r.entity.managerEntryVisibility; },
        (r) => { r.entity.managerEntryVisibility = "unknown"; },
    ]);
    omitVariant("creation-20261213063218389", (r) => r.role === "team_manager" && r.operationId === "createProject", [
        (r) => { delete r.entity.teamManagerCreation; },
    ]);
    omitVariant("billable-managers-20261213081736751", (r) => r.role === "project_manager" && !r.entity.changesBillable, [
        (r) => { delete r.entity.managerBillableEdit; },
    ]);
    omitVariant("entry-field-measure-unchecked-20261213073214829", (r) => r.entity.customFieldChecked === false, [
        (r) => { delete r.entity.customFieldChecked; },
        (r) => { delete r.entity.checkboxDefault; },
        (r) => { r.entity.checkboxDefault = false; },
        (r) => { delete r.entity.customFieldSupplied; },
    ]);
});

test("a successful response cannot establish access to an empty report or a different entry", () => {
    const label = "access-public-entry-20261213083236370";
    omitVariant(label, (row) => row.role === "member" && row.operationId === "generateWeeklyReport", [
        (row) => {
            row.request.body.dateRangeEnd = new Date(Date.parse(row.request.body.dateRangeStart) + 86399999).toISOString();
            row.status = 403;
        },
    ]);
    for (const name of ["Summary", "Detailed", "Weekly"]) {
        const select = (r) => r.role === "member" && r.operationId === "generate" + name + "Report";
        omitVariant(label, select, [
            (r) => { r.response = { totals: [{ totalTime: 0, entriesCount: 0 }], groupOne: [], timeentries: [] }; },
            (r) => { r.request.body.users.ids = [...r.request.body.projects.ids]; },
            (r) => { delete r.request.body.projects; },
            (r) => { r.request.body.projects.ids.push("other"); },
            (r) => { delete r.request.body.amountShown; },
            (r) => { delete r.request.body.description; },
            (r) => { delete r.entity.project; },
            (r) => { delete r.entity.archived; },
            (r) => { r.request.body.dateRangeStart = r.request.body.dateRangeEnd; },
            (r) => { r.request.body.description += "-other"; },
            (r) => { r.response.totals[0].entriesCount += 1; },
            (r) => {
                if (name === "Detailed") r.response.timeentries[0].userId = "other";
                else r.response.groupOne[0].children[0]._id = "other";
            },
        ]);
    }
});

const sweep = (label, settings, rows) => capture("spec/evidence/cassettes/elevation/capabilities-sweep-" + label + ".json", rows, { base: settings });
const wire = (name) => operations.find(({ sdk }) => sdk === "client." + name);
const probe = (name, role, extra) => {
    const { operationId, method, path } = wire(name);
    return { case: "probe", operationId, method, path, role, plan: "TRIAL", region: "global", tokenType: "apiKey", settings: "base", status: 200, ...extra };
};

test("a project takes the workspace billable default only when its request left the value out", () => {
    const id = "2".padStart(24, "0"), path = "/workspaces/" + "1".padStart(24, "0") + "/projects";
    const reads = (label, settings, body, billable) => sweep(label, settings, [
        { ...probe("projects.create", "owner"), case: "setup", status: 201, request: { path, body: { name: "new", ...body } },
            response: { id, billable, public: true, archived: false, template: false, memberships: [] } },
        ...roles.map((role) => probe("projects.get", role, { entity: { archived: false }, request: { path: path + "/" + id, query: {} } })),
    ]);
    const on = { defaultBillableProjects: true, forceTags: false }, off = { ...on, defaultBillableProjects: false };
    const actions = (...captures) => compile(...captures).settings.actions["projects.get"];
    assert.ok(actions(reads("on", on, {}, true), reads("off", off, {}, false)).irrelevant.defaultBillableProjects);
    for (const [first, second] of [[{ billable: true }, { billable: false }], [{}, { billable: false }]]) {
        assert.deepEqual(actions(reads("on", on, first, true), reads("off", off, second, false)).untested,
            ["defaultBillableProjects", "forceTags"]);
    }
    assert.ok(actions(reads("on", on, { billable: true }, true), reads("off", off, { billable: true }, true)).irrelevant.defaultBillableProjects);
});

const unlocked = { subject: "self", locked: false }, locked = { subject: "self", locked: true };
const removal = (role, entity, refused) => probe("timeEntries.delete", role, { entity, ...(refused ? { status: 403, ...refused } : { status: 204 }) });
const cutoff = { lockTimeEntries: "2026-12-07T08:00:00Z", automaticLock: null };
test("a refusal before the cutoff makes both lock settings matter, and the entry's state explains them", () => {
    const code = { code: 1003 };
    const rows = [removal("member", unlocked), removal("member", locked, code), removal("owner", unlocked), removal("owner", locked)];
    const fixed = compile(sweep("fixed", cutoff, rows)).settings.actions["timeEntries.delete"];
    assert.deepEqual(fixed.relevant, { lockTimeEntries: { role: "member", rows: [[0, 1], [0, 0]], control: "cutoff" } });
    assert.deepEqual(fixed.mediated, { lockTimeEntries: "locked", automaticLock: "locked" });
    const automatic = compile(sweep("automatic", { ...cutoff, automaticLock: { type: "WEEKLY" } }, rows)).settings.actions["timeEntries.delete"];
    assert.deepEqual(Object.keys(automatic.relevant).sort(), ["automaticLock", "lockTimeEntries"]);
    for (const other of [[removal("member", unlocked), removal("member", locked, { code: 501 })],
        [removal("member", locked, code)], [removal("member", unlocked, { code: 501 }), removal("member", locked, code)]]) {
        const table = compile(sweep("other", cutoff, other)).settings.actions["timeEntries.delete"];
        assert.equal(table.mediated, undefined);
        assert.deepEqual(table.relevant, {});
    }
});

test("the entry's state never makes a missing lock look like a cutoff", () => {
    const row = { mediated: { lockTimeEntries: "locked", automaticLock: "locked" } };
    const none = { lockTimeEntries: null, automaticLock: null }, schedule = { type: "WEEKLY" };
    const later = { lockTimeEntries: "2031-05-01T00:00:00Z", automaticLock: schedule };
    for (const entity of [locked, unlocked]) {
        assert.deepEqual(explainedLocks(row, entity, cutoff, later), ["lockTimeEntries", "automaticLock"]);
        for (const other of [none, { lockTimeEntries: null, automaticLock: schedule }, { lockTimeEntries: later.lockTimeEntries }, {}]) {
            assert.deepEqual(explainedLocks(row, entity, cutoff, other), []);
        }
    }
    assert.deepEqual(explainedLocks(row, { subject: "self" }, cutoff, later), []);
    assert.deepEqual(explainedLocks({}, locked, cutoff, later), []);
    const proven = { ...row, unlocked: { lockTimeEntries: {} } };
    for (const lockTimeEntries of ["", "not-a-date", "2026-02-30T00:00:00Z"]) {
        for (const entry of [locked, unlocked]) assert.deepEqual(explainedLocks(proven, entry, cutoff, { ...later, lockTimeEntries }), []);
    }
    assert.deepEqual(explainedLocks(proven, unlocked, cutoff, none), ["lockTimeEntries"]);
    assert.deepEqual(explainedLocks(proven, locked, cutoff, none), []);
    assert.deepEqual(explainedLocks(proven, unlocked, cutoff, { lockTimeEntries: null, automaticLock: schedule }), []);
});

test("a setting that changed one role stays irrelevant to a role with its own agreeing controls", () => {
    const off = { forceProjects: false, forceTags: false }, on = { ...off, forceProjects: true };
    const reads = (label, settings, refused = [], actors = roles) => sweep(label, settings, actors.map((role) =>
        probe("projects.list", role, { entity: {}, request: { query: {} }, status: refused.includes(role) ? 403 : 200 })));
    const table = (...captures) => compile(...captures).settings.actions["projects.list"];
    const scoped = table(reads("off", off), reads("on", on, ["member"]));
    assert.deepEqual(scoped.relevant.forceProjects.role, "member");
    assert.deepEqual(Object.keys(scoped.scoped).sort(), ["owner", "project_manager", "team_manager"]);
    assert.deepEqual(scoped.scoped.owner, { forceProjects: [[0, 0], [1, 0]] });
    assert.deepEqual(Object.keys(table(reads("off", off), reads("on", on, ["member"], ["owner", "member"])).scoped), ["owner"]);
    const both = (status) => probe("projects.list", "team_manager+project_manager", { entity: {}, request: { query: {} }, status });
    const left = reads("off", off), right = reads("on", on, ["member"]);
    left.run.rows.push(both(200));
    right.run.rows.push(both(403));
    assert.deepEqual(Object.keys(table(left, right).scoped), ["owner"]);
    const tags = reads("tags", { ...off, forceTags: true }, ["member"]);
    const together = reads("together", { forceProjects: true, forceTags: true }, ["member", "owner"]);
    assert.equal(table(reads("off", off), reads("on", on, ["member"]), tags, together).scoped.owner, undefined);
});

test("the registered table scopes, mediates and withholds exactly the reviewed cases", () => {
    const table = registeredCapabilities().settings;
    const { actions } = table;
    const writes = ["create", "createForUser", "delete", "deleteMany", "duplicate", "startTimer", "update", "updateForUser"]
        .map((name) => "timeEntries." + name);
    assert.deepEqual(Object.keys(actions).filter((name) => actions[name].mediated).sort(), writes);
    for (const name of writes) for (const key of ["lockTimeEntries", "automaticLock"]) assert.ok(actions[name].relevant[key], name + " " + key);
    for (const key of ["lockTimeEntries", "automaticLock"]) assert.ok(actions["timeEntries.markInvoiced"].untested.includes(key));
    for (const name of ["customFields.listForProject", "customFields.updateForProject", "customFields.removeFromProject",
        "scheduling.listOnProject", "scheduling.createRecurring"]) assert.ok(actions[name].irrelevant.defaultBillableProjects, name);
    for (const [action, { relevant, scoped = {} }] of Object.entries(actions)) {
        for (const [role, proofs] of Object.entries(scoped)) {
            for (const setting of Object.keys(proofs)) assert.ok(relevant[setting].role !== role, action + " " + setting);
        }
    }
    for (const { action, settings, roles: names } of SCOPED_PENDING) {
        for (const role of names) for (const setting of settings) assert.equal(actions[action].scoped?.[role]?.[setting], undefined);
    }
    const rendered = JSON.parse(renderSettings(table));
    assert.deepEqual(rendered.actions["timeEntries.updateForUser"].unlocked, actions["timeEntries.updateForUser"].unlocked);
    assert.deepEqual(rendered.actions["timeEntries.delete"].mediated, actions["timeEntries.delete"].mediated);
});
