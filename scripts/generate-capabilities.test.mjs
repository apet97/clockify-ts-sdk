import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { tsImport } from "tsx/esm/api";

import { capabilityEvidence } from "./capability-evidence.mjs";
import { compileCapabilities, registeredCapabilities } from "./generate-capabilities.mjs";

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
            assert.equal(wire.plan, context.plan);
            assert.equal(wire.status >= 200 && wire.status < 300 ? "supported" : "restricted", status);
            assert.equal(operations.find((op) => op.operationId === wire.operationId)?.sdk, "client." + action);
            for (const key of Object.keys(context.settings)) {
                const settings = { ...context.settings };
                delete settings[key];
                assert.equal(canPerform(action, { ...context, settings }).status, "unknown", source + " missing " + key);
            }
            count++;
        }
    }
    assert.equal(count, summary.observations);
    const member = capabilityEvidence(data, ["projects.create", "member"]);
    assert.ok(member.cases.length && member.cases.every((item) => item.context.role === "member"));
    assert.deepEqual(capabilityEvidence(data, ["files.uploadImage"]).cases, []);
    for (const args of [["projects"], ["projects.create", "any"], ["projects.create", "member", "extra"]]) {
        assert.throws(() => capabilityEvidence(data, args), TypeError);
    }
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
    // Other profiles returned 400 to a duplicate name, while the creation switch in c produced 403.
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

// Each variant changes one property of an actual probe and leaves its
// recorded status intact. The modified row must cease to supply evidence.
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
