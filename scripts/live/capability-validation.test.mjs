import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { operations } from "@apet97/clockify115-sdk/operations";
import { tsImport } from "tsx/esm/api";

import { validateAudit } from "./capability-audit.mjs";
import { confirmModuleChange, switchedBatch } from "./capability-disabled.mjs";
import { fieldRefusal } from "./capability-entry-fields.mjs";
import { measureProfile, settingsDistance, sweep } from "./capability-sweep.mjs";
import { actorSettings, retryContext, validateSweep } from "./capability-validation.mjs";
import { roleNames } from "./elevation.mjs";

const read = (name) => JSON.parse(readFileSync(new URL("../../spec/evidence/cassettes/elevation/" + name, import.meta.url)));
const base = read("capabilities-sweep-baseline-20261213213822215.json").rows[0].response.workspaceSettings;

test("a successful receipt download cannot hide an unmatched response to the same question", () => {
    const receipt = {
        case: "probe", operationId: "downloadExpenseReceipt", method: "GET",
        settings: "base", tokenType: "apiKey", region: "global", plan: "TRIAL", role: "owner",
        entity: { subject: "self", project: false, billable: false, receipt: true },
        status: 200, observed: "recompressed-test-png",
    };
    const score = (rows, status = "supported") => validateSweep(
        { feature: "capabilities-validation", settings: { base }, rows }, true, () => ({ status }));
    assert.equal(score([receipt, { ...receipt, observed: "exact-test-png" }]).supported, 2);
    assert.equal(score([{ ...receipt, status: 403, observed: "receipt-refused" }], "restricted").restricted, 1);
    for (const change of [
        { case: "receipt-attempt", observed: "unmatched-png-68" },
        { case: "receipt-attempt", observed: "receipt-unverified" },
        { case: "receipt-attempt", status: 404, observed: "receipt-unverified" },
        { case: "core-unconfirmed", observed: "fixture-not-visible" },
        { observed: "unmatched-png-68" },
    ]) {
        const result = score([receipt, { ...receipt, ...change }]);
        assert.equal(result.probes, 2);
        assert.equal(result.predicted, 2);
        assert.equal(result.supported, 1);
        assert.equal(result.restricted, 0);
        assert.deepEqual(result.mismatches, [{ index: 1, action: "expenses.downloadReceipt", role: "owner",
            expected: "supported", actual: "unknown" }]);
    }
});

test("a pre-run timer dispatch cannot confirm either permission outcome", () => {
    for (const [status, expected] of [[201, "supported"], [403, "restricted"]]) {
        const run = {
            feature: "capabilities-validation", settings: { base }, recordedAt: "2026-12-14T00:18:06.111Z",
            rows: [{
                case: "probe", operationId: "postWorkspacesWorkspaceIdTimeEntries", method: "POST",
                settings: "base", tokenType: "apiKey", region: "global", plan: "TRIAL", role: "member", status,
                entity: { subject: "self", mode: "timer", timerStart: "backdated" },
                request: { body: { start: "2026-12-14T00:17:01Z" } }, observed: { startOffsetMs: 65240 },
            }],
        };
        const score = () => validateSweep(run, true, () => ({ status: expected }));
        assert.equal(score()[expected], 1);
        run.recordedAt = "2026-12-14T00:19:56.817Z";
        const result = score();
        assert.equal(result.supported + result.restricted, 0);
        assert.deepEqual(result.mismatches, [{ index: 0, action: "timeEntries.create", role: "member",
            expected, actual: "unknown" }]);
    }
});

test("the manager's own workspace read predicts reports when the owner's rate flag disagrees", async () => {
    const { canPerform } = await tsImport("../../wrapper/capabilities.ts", import.meta.url);
    for (const [role, file] of [
        ["team_manager", "capabilities-validation-sweep-rates-team-proof-20261214050250467.json"],
        ["project_manager", "capabilities-validation-sweep-rates-project-proof-20261214050409536.json"],
    ]) {
        const run = read(file);
        const settings = run.settings[run.rows[0].settings];
        const actors = actorSettings(run);
        assert.deepEqual([...actors.keys()], [role]);
        assert.equal(settings.onlyAdminsSeeBillableRates, true);
        assert.deepEqual(actors.get(role), { ...settings, onlyAdminsSeeBillableRates: false });
        const result = validateSweep(run, true, (action, context) => canPerform(action, {
            ...context, settings: actors.get(context.role) ?? context.settings,
        }));
        assert.deepEqual(result.mismatches, []);
        assert.equal(result.predicted, 74);
        assert.equal(result.probes, result.predicted);
        const own = run.rows.filter((r) => r.role === role && r.case === "probe" && r.entity?.measure);
        assert.equal(own.length, 24);
        assert.ok(own.every((r) => r.response?.totals?.[0]?.totalTime === 60));
    }
});

test("a team-manager creation check requires its own confirmed switch and an isolated validation section", async () => {
    const keys = ["weekStart", "onlyAdminsCreateProject", "entityCreationPermissions"];
    const check = (sections, teamOff) => sweep("holdout-a", keys, true, false, undefined, sections, false, false, teamOff);
    for (const [sections, off] of [
        [["team-projects"], false], [["team-tasks"], true], [["team-projects", "entities"], true], [["entries"], true],
    ]) await assert.rejects(check(sections, off), /confirm_team_creation_control/);
    await assert.rejects(sweep("team-projects-off", keys, false, false, undefined, [], false, true, true),
        /confirm_team_creation_control/);
    await assert.rejects(sweep("visibility-default", ["weekStart"], false, false, undefined, [], false, true),
        /unexpected_visibility_control/);
    await assert.rejects(sweep("rates-expenses", ["expensesEnabled"], false, false, undefined, [], false, true),
        /unexpected_expense_control/);
});

test("targeted training cannot replace a full held-out run or any of its controls", async () => {
    await assert.rejects(sweep("holdout-a", ["weekStart"], true, false, undefined, [], false, true),
        /targeted_training_only/);
    const run = { observations: () => ({ feature: "capabilities-validation" }) };
    await assert.rejects(measureProfile(run, { permissions: true }), /targeted_training_only/);
});
test("a switched batch shares the pinned transport but cannot claim the pre-existing setup project", () => {
    const batch = { prefix: "zz-sdk-test-20261213000000000-", workspace: { enabled: true }, clients: {} };
    const now = new Date("2026-12-13T00:00:05Z");
    const current = { enabled: false };
    for (const key of ["schedulingEnabled", "expensesEnabled", "forceDescription", "forceTasks", "invoicingEnabled"]) {
        const nested = switchedBatch(batch, current, key, now);
        assert.equal(nested.clients, batch.clients);
        assert.equal(nested.workspace, current);
        assert.equal((batch.prefix + "source").startsWith(nested.prefix), false);
        assert.equal(nested.preseededScheduling, key === "schedulingEnabled");
        assert.equal(batch.workspace.enabled, true);
    }
    assert.throws(() => switchedBatch(batch, current, "forceTasks", new Date("2026-12-13")), /ambiguous_sweep_prefix/);
});

test("independent training batches cannot replace a validation run or change its settings", async () => {
    const attempt = (label, keys, verify, part) =>
        sweep(label, keys, verify, false, undefined, [], false, false, false, false, part);
    await assert.rejects(attempt("holdout-a", ["durationFormat"], true, "core"), /invalid_training_part/);
    await assert.rejects(attempt("holdout-a-timers", ["kioskEnabled"], true, "timers"), /invalid_training_part/);
    await assert.rejects(attempt("compact", ["durationFormat"], false, "domains"), /invalid_training_part/);
    await assert.rejects(attempt("compact-extra", ["durationFormat"], false, "extra"), /invalid_training_part/);
    await assert.rejects(attempt("compact-core", ["forceTags"], false, "core"), /invalid_training_part/);
});

test("a mislabeled sweep stops before opening any transport", async () => {
    await assert.rejects(sweep("holdout-a", [], false), /confirm_holdout_mode/);
    await assert.rejects(sweep("baseline", [], true), /confirm_holdout_mode/);
    await assert.rejects(sweep("holdout-a", [], true, false, "all"), /confirm_manager_supplement/);
    await assert.rejects(sweep("holdout-b-manager-own", [], true, false, "public"), /confirm_manager_supplement/);
    await assert.rejects(sweep("team-projects-off", ["onlyAdminsCreateProject"], false, false, undefined, [], false, true),
        /confirm_team_creation_control/);
    await assert.rejects(sweep("team-tasks-off", ["onlyAdminsCreateProject", "entityCreationPermissions"],
        false, false, undefined, [], false, true, true), /confirm_team_creation_control/);
    await assert.rejects(sweep("kiosk", ["kioskEnabled", "forceDescription"], false), /unexpected_kiosk_profile/);
});
test("a three-way entry visibility selector and the dashboard account for two independent controls", () => {
    const settings = name => read("capabilities-sweep-" + name + ".json").rows[0].response.workspaceSettings;
    const all = settings("reference-start-20261214001644316");
    const publicOnly = settings("wide-members-public-20261214063717645");
    const hidden = settings("wide-members-dashboard-20261214065611929");
    const own = settings("wide-members-own-20261214064710658");
    assert.equal(settingsDistance(all, publicOnly), 1);
    assert.equal(settingsDistance(publicOnly, hidden), 1);
    assert.equal(settingsDistance(hidden, own), 1);
    assert.equal(settingsDistance(all, own), 2);
    assert.equal(settingsDistance(own, all), 2);
});

test("a new recording schema or a mirrored setting cannot inflate held-out distance", () => {
    const expanded = { ...base, activeBillableHours: true, onlyAdminsSeeDashboard: false,
        defaultBillableProjects: false, workingDays: ["MONDAY"] };
    assert.equal(settingsDistance(expanded, base), 0);
    const full = { ...expanded, durationFormat: "FULL", decimalFormat: false, trackTimeDownToSecond: true };
    assert.equal(settingsDistance({ ...full, durationFormat: "COMPACT", trackTimeDownToSecond: false }, full), 1);
    assert.equal(settingsDistance({ ...full, durationFormat: "DECIMAL", decimalFormat: true }, full), 1);
    assert.equal(settingsDistance({ ...full, durationFormat: "DECIMAL", trackTimeDownToSecond: false, decimalFormat: true }, full), 1);
    const changed = { ...expanded, timeApprovalEnabled: false,
        approvalSettings: { ...expanded.approvalSettings, approvalEnabled: false } };
    assert.equal(settingsDistance(base, changed), 1);
    assert.equal(settingsDistance({ ...changed, forceTags: true, weekStart: "MONDAY" }, base), 3);
});
const row = (action, status, extra = {}) => ({
    case: "probe", role: "member", plan: "TRIAL", region: "global", tokenType: "apiKey", settings: "base",
    operationId: operations().get(action).operationId, status, entity: {}, ...extra,
});
const verify = (rows, lookup) => validateSweep({ feature: "capabilities-validation", rows, settings: { base } }, true, lookup);
const decision = (status) => () => ({ status });
const planDenial = () => ({ status: "restricted", evidence: "documented", requiredPlan: "ENTERPRISE",
    reason: "plan_feature_unavailable" });

test("every prediction in a validation run needs an actual match, including a 200 missing its fixture", () => {
    const rows = [
        row("projects.list", 200), row("projects.create", 403), row("projects.get", 200, { case: "core-unconfirmed" }),
        row("projects.update", 400, { code: 501 }), row("projects.delete", 403, { case: "setup" }),
    ];
    const result = verify(rows, decision("supported"));
    assert.equal(result.probes, 4);
    assert.equal(result.predicted, 4);
    assert.equal(result.supported, 1);
    assert.deepEqual(result.mismatches.map((item) => item.actual), ["restricted", "unknown", "unknown"]);
    assert.equal(verify(rows, decision("unknown")).predicted, 0);
    assert.throws(() => validateSweep({ feature: "capabilities", rows }), /held_out/);
});

test("a pending management check supplies a retry target only, never a completed measurement", () => {
    const action = row("expenses.create", 403, { role: "team_manager", case: "managed-attempt",
        entity: { subject: "other", managedUser: true } });
    const pending = { feature: "capabilities-validation-incomplete", settings: { base }, rows: [action] };
    const target = retryContext(pending, action, 0);
    assert.equal(target.action, "expenses.create");
    assert.deepEqual(target.context.entity, action.entity);
    assert.equal(verify([action], decision("restricted")).predicted, 0);
    assert.throws(() => verify([{ ...action, case: "probe" }], decision("restricted")), /unconfirmed_managed_target/);
    assert.throws(() => retryContext({ ...pending, feature: "capabilities-validation" }, action, 0),
        /expected_prior_validation_attempt/);
});

test("a role-only inference needs a real denial on every supplied target", () => {
    const requests = [403, 200, 400].map((status) => row("tasks.delete", status, { entity: { archived: false } }));
    const check = verify(requests, (_, { entity }) => entity.archived === undefined
        ? { status: "restricted", evidence: "inferred" } : { status: "unknown" });
    assert.equal(check.probes, 3);
    assert.equal(check.predicted, 3);
    assert.equal(check.restricted, 1);
    assert.equal(check.supported, 0);
    assert.deepEqual(check.mismatches.map((m) => [m.index, m.roleOnly]), [[1, true], [2, true]]);
});

test("the other-user inference is checked on each confirmed target and cannot score a self edit", () => {
    const requests = ["self", undefined, "other", "other"].map((subject, i) =>
        row("timeEntries.update", i === 2 ? 403 : 200, { role: "member", entity: { subject, approved: false } }));
    const result = verify(requests, (_, { entity }) => entity.subject === "other" &&
        entity.approved === undefined ? { status: "restricted", evidence: "inferred" } : { status: "unknown" });
    assert.equal(result.predicted, 2);
    assert.equal(result.restricted, 1);
    assert.deepEqual(result.mismatches.map(m => [m.index, m.roleOnly]), [[3, true]]);
});

test("a request counts once when only the caller's settings answer, with and without a role annotation", () => {
    const role = "team_manager";
    const settings = { ...base, onlyAdminsCreateTask: !base.onlyAdminsCreateTask };
    const rows = [
        row("workspaces.get", 200, { role, case: "manager-settings-read", response: { workspaceSettings: settings } }),
        row("tasks.create", 201, { role, entity: { teamManagerCreation: true } }),
    ];
    const check = verify(rows, (_, context) => ({
        status: context.settings.onlyAdminsCreateTask === settings.onlyAdminsCreateTask ? "supported" : "unknown",
    }));
    assert.equal(check.probes, 1);
    assert.equal(check.predicted, 1);
    assert.equal(check.supported, 1);
    assert.equal(check.restricted, 0);
    assert.equal(check.actorChecks, 2);
    assert.deepEqual(check.mismatches, []);
});

test("a conflicting role-only limit invalidates an otherwise successful request without hiding other matches", () => {
    const request = row("tasks.delete", 200, { entity: { archived: false } });
    const refused = { ...request, status: 403 };
    const check = verify([request, refused, { ...refused, entity: { archived: true } }], (_, { entity }) =>
        entity.archived === false ? { status: "supported" } : { status: "restricted", evidence: "inferred" });
    assert.equal(check.predicted, 3);
    assert.equal(check.supported, 0);
    assert.equal(check.restricted, 1);
    assert.deepEqual(check.mismatches.map((m) => [m.index, m.expected]), [[0, "restricted"], [1, "supported"]]);
});

test("a duplicate that fails after a field becomes required needs the same successful source and a restore", () => {
    const data = read("capabilities-sweep-targets-forcedescription-20261213234252937.json");
    const run = { ...data, feature: "capabilities-validation" };
    const check = () => validateSweep(run, true, (action, context) => ({
        status: action === "timeEntries.duplicate" && context.settings.forceDescription && context.entity.description === false
            ? "restricted" : "unknown",
    }));
    assert.equal(check().restricted, 4);
    assert.deepEqual(check().mismatches, []);
    run.rows.pop();
    assert.equal(check().restricted, 0);
    assert.equal(check().mismatches.length, 4);
});

test("the cost request has to match both successful sibling reports within a validation run", () => {
    const data = read("capabilities-sweep-cost-rates-off-20261214011217437.json");
    const rows = data.rows.filter((r) => r.case === "probe" && r.operationId === "generateDetailedReport" &&
        r.role === "owner" && r.entity.subject === "self" && !r.entity.project);
    const run = { feature: "capabilities-validation", settings: data.settings, rows };
    const check = () => validateSweep(run, true, (_, { entity }) => ({
        status: ["COST", "PROFIT"].includes(entity.measure) ? "restricted" : "supported",
    }));
    assert.equal(check().restricted, 2);
    assert.equal(check().supported, 2);
    assert.deepEqual(check().mismatches, []);
    rows.find((r) => r.entity.measure === "EARNED").request.body.users.ids = ["different-user"];
    assert.deepEqual(check().mismatches.map((item) => item.actual), ["unknown", "unknown"]);
});

test("a required description is measured from the submitted entry and cannot contradict its label", () => {
    const data = read("capabilities-sweep-force-description-20261213214911121.json");
    const entry = data.rows[81];
    const run = { feature: "capabilities-validation", settings: data.settings, rows: [entry] };
    const result = validateSweep(run, true, (action, context) => {
        assert.equal(action, "timeEntries.create");
        assert.equal(context.entity.description, true);
        return { status: "supported" };
    });
    assert.equal(result.supported, 1);
    entry.entity.description = false;
    assert.throws(() => validateSweep(run, true, decision("supported")), /unconfirmed_required_fields/);
});

test("an audit 401 requires a successful same-actor control and only validates the documented plan denial", () => {
    const audit = row("auditLogReport.search", 401, { observed: "plan-feature-unavailable" });
    const control = row("workspaces.get", 200, { case: "audit-credential-control" });
    for (const rows of [[audit], [{ ...control, role: "owner" }, audit], [control, { ...audit, plan: "ENTERPRISE" }],
        [audit, control], [{ ...control, operationId: operations().get("projects.list").operationId }, audit],
        [control, { ...audit, status: 403 }], [control, row("projects.create", 401)], [control, { ...audit, observed: undefined }]]) {
        assert.equal(verify(rows, planDenial).mismatches.length, 1);
    }
    assert.equal(verify([control, audit], decision("restricted")).mismatches.length, 1);
    assert.equal(verify([control, audit], planDenial).restricted, 1);
    const settings = { ...base, onlyAdminsCreateTask: !base.onlyAdminsCreateTask };
    const alternate = verify([{ ...control, response: { workspaceSettings: settings } }, audit], (_, context) =>
        context.settings.onlyAdminsCreateTask === settings.onlyAdminsCreateTask ? { status: "restricted" } : planDenial());
    assert.equal(alternate.predicted, 1);
    assert.equal(alternate.restricted, 0);
    assert.deepEqual(alternate.mismatches.map((m) => [m.index, m.actor]), [[1, true]]);
});

test("terminal audit checks stop each transport on the 401 and never dismiss unrelated failures", async () => {
    const workspace = { id: "a".repeat(24), workspaceSettings: base, featureSubscriptionType: "TRIAL" };
    const ids = Object.fromEntries(roleNames.map((role, i) => [role, String(i).repeat(24)]));
    const sent = [];
    let mutate = (wire) => wire;
    async function runner(feature, name, execute, { beforeRequest }) {
        assert.equal(feature, "capabilities-validation");
        const role = roleNames.find((r) => name.endsWith("-" + r.replace("_", "-")));
        const rows = [];
        const get = (actor) => beforeRequest({ role: actor, op: operations().get("workspaces.get"),
            url: new URL("https://api.clockify.me/api/v1/workspaces/" + workspace.id) });
        get("owner");
        const ws = {
            workspaces: { get() { get(role); rows.push(row("workspaces.get", 200, { role })); return workspace; } },
            can: planDenial,
            auditLogReport: { search(input) {
                assert.deepEqual(input.authors.authorIds, [ids[role]]);
                assert.deepEqual(input.actions, ["CREATE_TAG"]);
                beforeRequest(mutate({ role, op: operations().get("auditLogReport.search"),
                    url: new URL("https://auditlog-api.api.clockify.me/v1/workspaces/" + workspace.id + "/audit-log"),
                    dataSent: structuredClone(input) }));
                sent.push(role);
                rows.push(row("auditLogReport.search", 401, { role, request: { body: input } }));
                throw Object.assign(new Error("audit"), { statusCode: 401 });
            } },
        };
        await execute({ workspace, workspaceId: workspace.id, project: structuredClone, mark() {},
            calls: () => rows.length, last: () => rows.at(-1), clients: { [role]: { workspace: () => ws } } });
        assert.equal(rows.length, 2);
        assert.equal(rows[1].observed, "plan-feature-unavailable");
        throw new Error("live_run_stopped");
    }
    await validateAudit("test", { workspace, ids }, runner);
    assert.deepEqual(sent, roleNames);
    for (mutate of [
        (wire) => ({ ...wire, dataSent: { ...wire.dataSent, authors: undefined } }),
        (wire) => ({ ...wire, url: new URL(wire.url.href + "?extra=1") }),
        (wire) => ({ ...wire, role: "member" }),
    ]) await assert.rejects(validateAudit("test", { workspace, ids }, runner), /unexpected_audit_wire/);
    assert.deepEqual(sent, roleNames);
    await assert.rejects(validateAudit("test", { workspace, ids }, async () => { throw new Error("live_run_stopped"); }),
        /live_run_stopped/);
});

test("an ambiguous required-field refusal needs same-role readbacks and a successful optional control", () => {
    const rows = [
        ...read("capabilities-entry-field-measure-20261213070846568.json").rows,
        ...read("capabilities-entry-field-measure-optional-20261213071102494.json").rows,
    ];
    const refusal = rows.find((r) => r.role === "member" && r.case === "entry-field-attempt" && r.status === 400);
    assert.ok(refusal);
    for (const r of rows) r.settings = "base";
    assert.equal(fieldRefusal(refusal, rows), true);
    assert.equal(fieldRefusal(refusal, rows.filter((r) => r.case !== "entry-field-value-check")), false);
    assert.equal(fieldRefusal(refusal, rows.filter((r) => r.entity?.requiredCustomField !== false || r.role !== "member")), false);
    assert.equal(fieldRefusal({ ...refusal, observed: "unclassified-validation" }, rows), false);
});

test("module controls require the confirmed workspace read on both transitions", async () => {
    const key = "expensesEnabled";
    const workspace = { id: "mock", workspaceSettings: base, featureSubscriptionType: "TRIAL" };
    const current = structuredClone(workspace);
    const ctx = { workspace, workspaceId: workspace.id, mark() {}, project: structuredClone, last: () => ({ settings: "base" }),
        observations: () => ({ settings: { base: current.workspaceSettings } }),
        clients: { owner: { workspace: () => ({ workspaces: { get: () => current } }) } } };
    const change = confirmModuleChange(ctx, key, (value) => value);
    await assert.rejects(change("invoicingEnabled", false), /unexpected_module_transition/);
    current.workspaceSettings[key] = false;
    await change(key, false);
    await assert.rejects(change(key, false), /unexpected_module_transition/);
    current.workspaceSettings[key] = true;
    await change(key, true);
    current.workspaceSettings[key] = false;
    current.workspaceSettings.forceTasks = true;
    await assert.rejects(change(key, false), /settings_changed/);
});

test("a stale restore can be confirmed again without losing the pinned targets", async () => {
    const key = "expensesEnabled";
    const workspace = { id: "mock", workspaceSettings: base, featureSubscriptionType: "TRIAL" };
    const active = { ...workspace, workspaceSettings: { ...base, [key]: false } };
    const replies = [active, active, workspace];
    const prompts = [];
    let current;
    const ctx = { workspace, workspaceId: workspace.id, mark() {}, project: structuredClone, last: () => ({ settings: "now" }),
        observations: () => ({ settings: { now: current.workspaceSettings } }),
        clients: { owner: { workspace: () => ({ workspaces: { get: () => current = replies.shift() } }) } } };
    const change = confirmModuleChange(ctx, key, (value) => { prompts.push(value); return value; });
    await change(key, false);
    assert.equal(await change(key, true), workspace);
    assert.deepEqual(prompts, ["expensesEnabled=false", "expensesEnabled=true", "expensesEnabled=true"]);
    assert.equal(replies.length, 0);
});

test("duplicate controls keep the project requirement fixed while switching tasks on and off", async () => {
    const workspace = { id: "mock", featureSubscriptionType: "TRIAL",
        workspaceSettings: { ...base, forceProjects: true, forceTasks: false } };
    const current = structuredClone(workspace);
    const ctx = { workspace, workspaceId: workspace.id, project: structuredClone, mark() {},
        last: () => ({ settings: "active" }), observations: () => ({ settings: { active: current.workspaceSettings } }),
        clients: { owner: { workspace: () => ({ workspaces: { get: () => current } }) } } };
    const change = confirmModuleChange(ctx, "forceTasks", (value) => value);
    await assert.rejects(change("forceProjects", true), /unexpected_module_transition/);
    current.workspaceSettings.forceTasks = true;
    await change("forceTasks", true);
    current.workspaceSettings.forceTasks = false;
    await change("forceTasks", false);
    current.workspaceSettings.forceProjects = false;
    current.workspaceSettings.forceTasks = true;
    await assert.rejects(change("forceTasks", true), /settings_changed/);
});

test("the scheduling change must include both enabled flags and no assignment policy change", async () => {
    const workspace = { id: "mock", featureSubscriptionType: "TRIAL", workspaceSettings: {
        ...base, schedulingEnabled: true, schedulingSettings: { enabled: true, everyoneCanSeeAllAssignments: false },
    } };
    const current = structuredClone(workspace);
    const ctx = { workspace, workspaceId: workspace.id, project: structuredClone, mark() {},
        last: () => ({ settings: "active" }), observations: () => ({ settings: { active: current.workspaceSettings } }),
        clients: { owner: { workspace: () => ({ workspaces: { get: () => current } }) } } };
    const off = () => confirmModuleChange(ctx, "schedulingEnabled", (value) => value)("schedulingEnabled", false);
    current.workspaceSettings.schedulingEnabled = false;
    await assert.rejects(off(), /settings_changed/);
    current.workspaceSettings.schedulingSettings.enabled = false;
    assert.deepEqual(await off(), current);
    current.workspaceSettings.schedulingSettings.everyoneCanSeeAllAssignments = true;
    await assert.rejects(off(), /settings_changed/);
});

test("a correct owner-profile answer does not hide a wrong prediction on the manager's own workspace read", () => {
    const settings = { ...base, onlyAdminsSeeAllTimeEntries: true };
    const role = "team_manager";
    const rows = [
        row("workspaces.get", 200, { role, case: "manager-settings-read", response: { workspaceSettings: settings } }),
        row("projects.list", 200, { role }),
    ];
    const result = verify(rows, (_action, context) =>
        ({ status: context.settings.onlyAdminsSeeAllTimeEntries ? "restricted" : "supported" }));
    assert.equal(result.probes, 1);
    assert.equal(result.predicted, 1);
    assert.equal(result.supported, 0);
    assert.equal(result.restricted, 0);
    assert.equal(result.actorChecks, 1);
    assert.deepEqual(result.mismatches, [
        { index: 1, action: "projects.list", role, expected: "restricted", actual: "supported", actor: true },
    ]);
    assert.equal(verify(rows, decision("unknown")).actorChecks, 0);
});

test("a manager using their own workspace response can omit an annotation from the owner control", () => {
    const role = "project_manager";
    const settings = { ...base, onlyAdminsSeeAllTimeEntries: true };
    const rows = [
        row("workspaces.get", 200, { role, case: "manager-settings-read", response: { workspaceSettings: settings } }),
        row("timeEntries.get", 403, { role, entity: { subject: "other", managerEntryVisibility: "all" } }),
    ];
    const result = verify(rows, (_, context) => ({
        status: context.entity.managerEntryVisibility ? "restricted" : "supported",
    }));
    assert.equal(result.probes, 1);
    assert.equal(result.predicted, 1);
    assert.equal(result.actorChecks, 2);
    assert.equal(result.restricted, 0);
    assert.deepEqual(result.mismatches, [
        { index: 1, action: "timeEntries.get", role, expected: "supported", actual: "restricted", actor: true },
    ]);
});

test("turning time off back on must preserve the original visibility policy", async () => {
    const workspace = { id: "mock", featureSubscriptionType: "TRIAL", workspaceSettings: {
        ...base, timeOff: { active: true, regularUserCanSeeOtherUsersTimeOff: false },
    } };
    const current = structuredClone(workspace);
    const ctx = { workspace, workspaceId: workspace.id, project: structuredClone, mark() {},
        last: () => ({ settings: "now" }), observations: () => ({ settings: { now: current.workspaceSettings } }),
        clients: { owner: { workspace: () => ({ workspaces: { get: () => current } }) } } };
    const change = confirmModuleChange(ctx, "timeOff.active", (value) => value);
    current.workspaceSettings.timeOff.active = false;
    assert.deepEqual(await change("timeOff.active", false), current);
    current.workspaceSettings.timeOff.active = true;
    current.workspaceSettings.timeOff.regularUserCanSeeOtherUsersTimeOff = true;
    await assert.rejects(change("timeOff.active", true), /settings_changed/);
});
