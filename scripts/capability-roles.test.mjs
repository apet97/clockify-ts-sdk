import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { tsImport } from "tsx/esm/api";

import { compileCapabilities } from "./generate-capabilities.mjs";
import { compileAdminModel, compileCreationControls, compileRoleLimits } from "./lib/capability-roles.mjs";

const read = (path) => JSON.parse(readFileSync(new URL("../" + path, import.meta.url)));
const { canPerform } = await tsImport("../wrapper/capabilities.ts", import.meta.url);
const { operations } = read("spec/surface/operation-parity.json");
const table = read("spec/evidence/capability-roles.json");
const member = { tokenType: "apiKey", role: "member", plan: "PRO" };

test("a manager grant on the task's project contradicts a single non-project role", () => {
    for (const role of ["member", "team_manager"]) {
        const entity = { visibility: "public", archived: false, taskStatus: "DONE", managed: false };
        assert.equal(canPerform("tasks.delete", { ...member, role, entity }).status, "restricted");
        assert.equal(canPerform("tasks.delete", { ...member, role, entity: { ...entity, managed: true } }).status, "unknown");
    }
});

test("permission to see task rates does not confer the right to change them", () => {
    for (const action of ["tasks.updateBillableRate", "tasks.updateCostRate"]) {
        const context = { ...member, settings: { onlyAdminsSeeBillableRates: false } };
        assert.equal(canPerform(action, context).status, "restricted");
        assert.equal(canPerform(action, { ...context, entity: { managed: true } }).status, "unknown");
        assert.equal(canPerform(action, { ...context, role: "team_manager" }).status, "restricted");
        assert.equal(canPerform(action, { ...context, role: "team_manager", entity: { managed: true } }).status, "unknown");
        assert.equal(canPerform(action, { ...context, role: "project_manager" }).status, "unknown");
    }
    assert.equal(canPerform("users.updateUserCustomFieldValue", { ...member, role: "team_manager" }).status, "restricted");
    assert.equal(canPerform("users.updateUserCustomFieldValue", { ...member, role: "owner" }).status, "unknown");
});

test("a published role limit can answer without settings and links to an actual refusal", () => {
    const cache = new Map();
    for (const [name, { actions, roles, subject }] of Object.entries(table.rules)) {
        for (const action of actions) for (const role of roles) {
            const answer = canPerform(action, { ...member, role, ...(subject && { entity: { subject } }) });
            assert.equal(answer.status, "restricted", action);
            assert.equal(answer.evidence, "inferred");
            assert.equal(answer.reason, "role_permission_unavailable");
            assert.equal(answer.source, "spec/evidence/capability-roles.json#/rules/" + name);
            assert.ok(answer.recovery && !answer.requiredPlan);
            assert.equal(answer.match.recordedCase, undefined);
            const [file, row] = answer.match.corroboratingCase.split("#rows/");
            if (!cache.has(file)) cache.set(file, read(file));
            const run = cache.get(file);
            assert.equal(run.feature, "capabilities");
            assert.equal(run.rows[row].status, 403);
            assert.equal(run.rows[row].role, role);
            if (subject) assert.equal(run.rows[row].entity.subject, subject);
            assert.equal(operations.find((op) => op.operationId === run.rows[row].operationId).sdk, "client." + action);
        }
    }
});

test("only a confirmed other user establishes the time entry restriction", () => {
    const userId = "a".repeat(24), target = "b".repeat(24);
    for (const action of ["timeEntries.createForUser", "timeEntries.update", "timeEntries.startTimer"]) {
        for (const role of ["member", "project_manager"]) {
            const context = { ...member, role, userId };
            const other = { ...context, entity: { userId: target } };
            const answer = canPerform(action, other);
            assert.equal(answer.status, "restricted", action);
            assert.equal(answer.evidence, "inferred");
            for (const entity of [undefined, { subject: "self" }, { userId }, { userId, subject: "other" },
                { userId: target, subject: "self" }]) {
                assert.equal(canPerform(action, { ...context, entity }).status, "unknown");
            }
            assert.equal(canPerform(action, { ...other, userId: undefined }).status, "unknown");
            assert.equal(canPerform(action, { ...other, entity: { userId: target, managedUser: true } }).status, "unknown");
            assert.equal(canPerform(action, { ...other, settings: { onlyAdminsCanChangeBillableStatus: true } }).status, "restricted");
            assert.equal(canPerform(action, { ...other, plan: "FREE" }).evidence, "documented");
            // A lower plan with the role and the feature answers as measured (capability-plans.json#/roles).
            assert.equal(canPerform(action, { ...other, plan: "STANDARD" }).status, "restricted");
        }
        for (const role of ["owner", "team_manager"]) {
            assert.equal(canPerform(action, { ...member, role, entity: { subject: "other" } }).status, "unknown");
        }
    }
    const historical = { profile: "g", case: "entry.update_other_switch_on" };
    assert.equal(canPerform("timeEntries.update", { ...member, historical }).status, "unknown");
    assert.equal(canPerform("timeEntries.update", { ...member, historical, role: "team_manager" }).status, "supported");
});

test("an observed invoice outcome and a documented upgrade both take priority over a role inference", () => {
    const file = "spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json";
    const settings = Object.values(read(file).settings)[0];
    const result = canPerform("invoices.list", { ...member, settings });
    assert.equal(result.evidence, "observed");
    assert.ok(result.match.recordedCase);
    const { multiFactorEnabled, ...missing } = settings;
    assert.equal(multiFactorEnabled, false);
    const fallback = canPerform("invoices.list", { ...member, settings: missing });
    assert.equal(fallback.evidence, "inferred");
    assert.deepEqual(fallback.match.blockedSettings, ["multiFactorEnabled"]);
    assert.equal(fallback.match.ignoredSettings.multiFactorEnabled, undefined);
    const basic = canPerform("invoices.list", { ...member, plan: "BASIC" });
    assert.equal(basic.evidence, "documented");
    assert.equal(basic.requiredPlan, "STANDARD");
});

test("neither editable grants nor a role outside the rule establish access", () => {
    for (const action of ["projects.updateTemplate", "projects.create", "tasks.create", "tags.create",
        "clients.create", "expenses.create", "webhooks.listForAddon", "approvals.updateStatus"]) {
        assert.equal(canPerform(action, member).status, "unknown", action);
    }
    for (const options of [{ role: "project_manager" }, { role: "owner" }, { role: undefined },
        { tokenType: "addonToken" }, { historical: { profile: "missing", case: "create" } }]) {
        assert.equal(canPerform("tasks.delete", { ...member, ...options }).status, "unknown");
    }
});

test("a missing denial, contradictory success or missing citation invalidates a proposed restriction", () => {
    const action = "webhooks.list";
    const sample = canPerform(action, member).match.corroboratingCase;
    const [cassette, row] = sample.split("#rows/");
    const refusal = read(cassette).rows[row];
    const rule = { ...table.rules.webhooks, actions: [action], roles: ["member"] };
    const data = { actions: [action], sources: [cassette], rows: [[action, "member", 0, {}, "restricted", 0, 0]] };
    const check = (rows, change = {}, history = []) => compileRoleLimits({
        operations, matrix: { rows: history }, captures: [{ cassette, run: { rows } }],
    }, data, { ...table, rules: { webhooks: { ...rule, ...change } } });
    assert.ok(check([refusal])[action]);
    assert.throws(() => check([{ ...refusal, status: 401 }]), /no role denial/);
    assert.throws(() => check([refusal, { ...refusal, case: "setup", status: 200 }]), /contradicted/);
    assert.throws(() => check([refusal], { sources: ["api", "permissions", "missing"] }));
    const op = operations.find((o) => o.operationId === refusal.operationId);
    assert.throws(() => check([refusal], {}, [{ role: "member", method: op.method, route: op.path, status: 200 }]),
        /contradicted/);
});

test("scoped role limits require a matching refusal and reject successes outside known self controls", () => {
    const action = "timeEntries.update";
    const { operationId, method, path: route } = operations.find(op => op.sdk === "client." + action);
    const self = { subject: "self" }, other = { subject: "other" };
    const refusal = { case: "probe", operationId, role: "member", entity: other, status: 403 };
    const success = { ...refusal, case: "setup", status: 200 };
    const prior = { role: "member", method, route, status: 200 };
    const check = ({ row = refusal, facts = other, extra = [], history = [], rule = {} } = {}) =>
        compileRoleLimits({
            operations, matrix: { rows: history }, captures: [{ cassette: "sample", run: { rows: [row, ...extra] } }],
        }, {
            actions: [action], sources: ["sample"], rows: [[action, "member", 0, facts, "restricted", 0, 0]],
        }, {
            ...table, rules: { otherTime: { ...table.rules.otherTime, actions: [action], roles: ["member"], ...rule } },
        });
    const limits = check({ extra: [{ ...success, entity: self }], history: [{ ...prior, case: "entry.update_own" }] });
    assert.equal(limits[action].subject, "other");
    assert.equal(limits[action].cases.member, "sample#rows/0");
    for (const entity of [self, {}]) {
        assert.throws(() => check({ row: { ...refusal, entity } }), /no role denial/);
        assert.throws(() => check({ facts: entity }), /no role denial/);
    }
    for (const entity of [other, undefined]) {
        assert.throws(() => check({ extra: [{ ...success, entity }] }), /contradicted/);
    }
    for (const name of ["entry.update_other", "entry.update_other_switch_on", "entry.create_own_plain", "unknown"]) {
        assert.throws(() => check({ history: [{ ...prior, case: name }] }), /contradicted/);
    }
    assert.throws(() => check({ rule: { subject: undefined } }), /requires another user/);
    assert.throws(() => check({ rule: { roles: ["team_manager"] } }), /team managers/);
});

test("a grant to the manager of a project does not follow from the team manager's checkbox", () => {
    const capture = (stamp) => {
        const cassette = "spec/evidence/cassettes/elevation/capabilities-creation-" + stamp + ".json";
        return { cassette, run: read(cassette) };
    };
    const first = capture("20261213062936918");
    const second = capture("20261213063057786");
    const controls = (...captures) => {
        const matrix = { plan: "TRIAL", profiles: {}, rows: [] };
        const data = compileCapabilities({ operations, matrix, captures });
        return compileCreationControls({ captures }, data)["projects.create"]?.pairs;
    };
    assert.equal(controls(first), undefined);
    const pairs = controls(first, second);
    assert.equal(pairs.find((p) => p.role === "project_manager").status, "supported");
    assert.equal(pairs.find((p) => p.role === "member").status, "restricted");
    assert.equal(pairs.find((p) => p.role === "team_manager"), undefined);
    for (const change of [
        (r) => { r.request.body.isPublic = false; },
        (r) => { r.status = 403; },
        (r) => { r.entity.teamManagerCreation = true; },
    ]) {
        const other = structuredClone(second);
        change(other.run.rows.find((r) => r.role === "project_manager" && r.case === "probe" && r.operationId === "createProject"));
        const remaining = controls(first, other);
        assert.equal(remaining.find((p) => p.role === "project_manager"), undefined);
        assert.ok(remaining.some((p) => p.role === "member"));
    }
});

test("the admin model inherits from the owner and keeps documented exceptions explicit", () => {
    const model = compileAdminModel({ actions: operations.map((o) => o.sdk.slice(7)) });
    assert.equal(model.equivalentTo, "owner");
    assert.deepEqual(model.exceptions.map((e) => [e.action, e.entity.targetRole, e.request, e.status]), [
        ["users.removeRole", "admin", { role: "WORKSPACE_ADMIN" }, "restricted"],
        ["workspaces.updateUserStatus", "admin", { status: "INACTIVE" }, "restricted"],
        ["workspaces.updateUserStatus", "owner", { status: "INACTIVE" }, "restricted"],
    ]);
    assert.deepEqual(model.recordedExceptions, []);
    for (const { source } of [model, ...model.exceptions, ...Object.values(model.documentedExclusions)]) {
        const [file, pointer] = source.split("#/");
        assert.ok(pointer.split("/").reduce((value, key) => value[key], read(file)), source);
    }
    assert.deepEqual(JSON.parse(JSON.stringify(model)), model);
});

test("the recorded admin refusals match their rules, including the HTTP 400", () => {
    const data = { actions: operations.map((o) => o.sdk.slice(7)) };
    const [cassette] = table.admin.exceptions[0].recording.split("#rows/");
    const run = read(cassette);
    const compile = (change = () => {}) => {
        const copy = structuredClone(run), rules = structuredClone(table);
        change(copy.rows, rules.admin.exceptions);
        return compileAdminModel(data, rules, { operations, captures: [{ cassette, run: copy }] });
    };
    assert.deepEqual(compile().exceptions.map(({ recording }) => {
        const { operationId, role, status, code, entity } = run.rows[Number(recording.split("#rows/")[1])];
        return [operationId, role, status, code, entity.targetRole];
    }), [
        ["removeUserManagerRole", "admin", 400, 501, "admin"],
        ["updateUserStatus", "admin", 403, 501, "admin"],
        ["updateUserStatus", "admin", 403, 501, "owner"],
    ]);
    for (const [change, message] of [
        [(rows) => { rows[17].status = 200; }, /another response/],
        [(rows, rules) => { rows[17].status = 404; rules[0].http.status = 404; }, /doesn't refuse/],
        [(rows) => { rows[17].role = "owner"; }, /doesn't match/],
        [(rows) => { rows[20].entity.targetRole = "other"; }, /doesn't match/],
        [(rows) => { rows[20].request.body.status = "ACTIVE"; }, /another request/],
        [(rows) => { rows[19].observed = undefined; }, /unconfirmed refusal/],
        [(rows, rules) => { rules[0].recording = "spec/evidence/cassettes/missing.json#rows/17"; }, /doesn't match/],
    ]) assert.throws(() => compile(change), message);
});

test("the admin model rejects unsupported claims and malformed rules", () => {
    const data = { actions: ["users.removeRole", "workspaces.updateUserStatus"] };
    const recorded = { action: "users.removeRole", entity: { targetRole: "other" }, status: "restricted",
        recovery: "Ask the owner.", recording: "spec/evidence/cassettes/elevation/example.json#rows/3" };
    const compile = (change) => {
        const altered = structuredClone(table);
        change(altered.admin, altered.sources);
        return compileAdminModel(data, altered);
    };
    for (const [change, message] of [
        [(a) => { a.equivalentTo = "member"; }, /owner/],
        [(a) => { a.sources.push("missing"); }, /unknown source/],
        [(a, s) => { s.admins.evidence = "observed"; }, /documented/],
        [(a, s) => { s.admins.url = "https://example.com/help/"; }, /match/],
        [(a, s) => { s.admins.fact = " "; }, /missing fact/],
        [(a) => { a.exceptions[0].action = "users.missing"; }, /unknown action/],
        [(a) => { a.exceptions[0].entity.targetRole = "member"; }, /invalid target role/],
        [(a) => { a.exceptions[0].entity = {}; }, /target role/],
        [(a) => { a.exceptions[0].status = "supported"; }, /invalid status/],
        [(a) => { a.exceptions[0].recovery = ""; }, /missing recovery/],
        [(a) => { a.exceptions[0].sources = []; }, /missing sources/],
        [(a) => { a.exceptions[0].request = {}; }, /invalid request/],
        [(a) => { a.exceptions.push(a.exceptions[0]); }, /duplicate/],
        [(a) => { delete a.documentedExclusions.sso; }, /missing exclusion sso/],
        [(a) => { delete a.documentedExclusions.ownershipTransfer; }, /missing exclusion ownershipTransfer/],
        [(a) => { delete a.recordedExceptions; }, /must be an array/],
        [(a) => { a.recordedExceptions.push({ ...recorded, recording: undefined }); }, /requires a recording/],
    ]) assert.throws(() => compile(change), message);
    const row = (targetRole) => [["users.removeRole", "admin", 0, { targetRole }, "supported", 0, 0]];
    assert.throws(() => compileAdminModel({ ...data, rows: row("admin") }, table), /contradicted by a recorded success/);
    assert.doesNotThrow(() => compileAdminModel({ ...data, rows: row("other") }, table));
    const { recordedExceptions } = compile((a) => { a.recordedExceptions.push(recorded); });
    assert.equal(recordedExceptions[0].recording, recorded.recording);
});
