import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { tsImport } from "tsx/esm/api";

import { canonicalRole, registeredCapabilities, roles } from "./generate-capabilities.mjs";
import {
    applySpotChecks, compileDerivedRules, deriveRefusal, inferenceContext, isExcluded, MODULE_SWITCHES,
    NON_MONOTONIC_EXCLUSIONS, pendingSpotChecks, readSpotChecks, selectSpotCheckSample, SPOT_CHECK_TOGGLES, verifySpotCheckCoverage,
    verifySpotChecks,
} from "./lib/capability-inference.mjs";
import { isEqualOrStricter, isStricter, SETTING_MONOTONICITY } from "./lib/capability-monotonicity.mjs";
import { questions } from "./lib/capability-panel.mjs";

const scope = { plan: "TRIAL", region: "global", tokenType: "apiKey" };
const base = { expensesEnabled: true, forceProjects: false, onlyAdminsCreateTag: false, weekStart: "MONDAY" };
const entity = { subject: "self" };

function fixture(rows, { irrelevant = {}, scoped = {}, locks = {}, raw = [] } = {}) {
    const profiles = [], compiled = [], wires = [], settings = {};
    const add = ([action, role, values, status, options = {}]) => {
        const name = JSON.stringify(values);
        settings[name] = values;
        wires.push({ operationId: "op:" + action, role, status, code: options.code, settings: name, ...scope, entity: options.entity ?? entity,
            ...(status === 400 && { code: 501 }) });
        return name;
    };
    for (const row of rows) {
        const [action, role, values, status, options = {}] = row;
        const name = add(row);
        let profile = profiles.findIndex((item) => JSON.stringify(item.settings) === name);
        if (profile < 0) profile = profiles.push({ ...scope, settings: values }) - 1;
        compiled.push([action, role, profile, options.entity ?? entity, status < 300 ? "supported" : "restricted", 0,
            wires.length - 1, ...(options.reason ? [options.reason] : [])]);
    }
    for (const row of raw) add(row);
    const actions = [...new Set(compiled.map(([action]) => action))];
    const keys = [...new Set(profiles.flatMap((profile) => Object.keys(profile.settings)))].sort();
    const data = { actions, profiles, sources: ["run.json"], rows: compiled, settings: {
        settings: keys, additional: keys.filter((key) => profiles.some((profile) => !Object.hasOwn(profile.settings, key))),
        actions: Object.fromEntries(actions.map((action) => [action, {
            relevant: {}, irrelevant: Object.fromEntries((irrelevant[action] ?? []).map((key) => [key, {}])), untested: [],
            ...(scoped[action] && { scoped: scoped[action] }), ...locks,
        }])),
    } };
    return { data, captures: [{ cassette: "run.json", run: { settings, rows: wires } }], roles };
}
function infer(input, spotCheckResults) {
    const compiled = compileDerivedRules({ ...input, spotCheckResults });
    const context = inferenceContext(input.data, compiled);
    return { compiled, ask: (action, role, settings, extra = {}) => deriveRefusal({
        action, role, entity: extra.entity ?? entity, profile: { ...scope, settings, ...extra.profile },
    }, context, extra.options) };
}
const byRule = (compiled, rule) => compiled.rules.filter((item) => item.rule === rule);

test("the monotonicity table orders only the listed values", () => {
    assert.equal(isStricter("forceProjects", true, false), true);
    assert.equal(isStricter("forceProjects", false, true), false);
    assert.equal(isStricter("forceProjects", true, true), false);
    assert.equal(isEqualOrStricter("forceProjects", true, true), true);
    assert.equal(isStricter("expensesEnabled", false, true), true);
    assert.equal(isStricter("expensesEnabled", true, false), false);
    // Everybody has another name in each of the two settings.
    for (const [name, everybody, unknown] of [["entityCreationPermissions.whoCanCreateTags", "EVERYONE", "ANYONE"], ["schedulingSettings.whoCanCreateAssignments", "ANYONE", "EVERYONE"]]) {
        assert.equal(isStricter(name, "ADMINS", everybody), true);
        assert.equal(isStricter(name, "ADMINS", "ADMINS_AND_PROJECT_MANAGERS"), true);
        assert.equal(isStricter(name, everybody, "ADMINS"), false);
        assert.equal(isStricter(name, unknown, everybody), false);
        assert.equal(isStricter(name, "ADMINS", unknown), false);
    }
    assert.equal(isStricter("timeTrackingMode", "STOPWATCH_ONLY", "DEFAULT"), true);
    const rendered = infer(many()).compiled.monotonicity;
    assert.deepEqual(JSON.parse(JSON.stringify(rendered)), rendered);
    assert.deepEqual(Object.keys(rendered), Object.keys(SETTING_MONOTONICITY));
    assert.deepEqual(rendered.forceProjects, [false, true]);
    assert.deepEqual(rendered.automaticLock, { kind: "nullable-present" });
});

test("settings outside the table are equal or incomparable", () => {
    for (const name of ["weekStart", "durationFormat", "round.minutes", "round.round", "defaultBillableProjects",
        "isProjectPublicByDefault", "taskBillableEnabled", "lockTimeZone", "kioskEnabled", "multiFactorEnabled",
        "screenshotsEnabled", "toString"]) {
        assert.equal(Object.hasOwn(SETTING_MONOTONICITY, name), false, name);
        for (const [a, b] of [[true, false], [false, true], ["x", null]]) {
            assert.equal(isStricter(name, a, b), false);
            assert.equal(isEqualOrStricter(name, a, b), false);
        }
        assert.equal(isEqualOrStricter(name, "x", "x"), true);
    }
    assert.equal(isEqualOrStricter("forceProjects", undefined, undefined), false);
    assert.equal(isEqualOrStricter("forceProjects", true, undefined), false);
});

test("a lock is stricter than no lock but two locks are incomparable", () => {
    const schedule = { type: "WEEKLY", olderThanValue: 1 };
    assert.equal(isStricter("lockTimeEntries", "2026-12-01T00:00:00Z", null), true);
    assert.equal(isStricter("lockTimeEntries", null, "2026-12-01T00:00:00Z"), false);
    assert.equal(isEqualOrStricter("lockTimeEntries", "2026-12-02T00:00:00Z", "2026-12-01T00:00:00Z"), false);
    assert.equal(isEqualOrStricter("lockTimeEntries", null, null), true);
    assert.equal(isStricter("lockTimeEntries", undefined, null), false);
    for (const invalid of ["", "not-a-date", "0", "2026-12-01", "2026-12-01T00:00:00", "2026-02-30T00:00:00Z", 1]) {
        assert.equal(isStricter("lockTimeEntries", invalid, null), false);
        assert.equal(isEqualOrStricter("lockTimeEntries", invalid, invalid), false);
    }
    assert.equal(isStricter("automaticLock", schedule, null), true);
    assert.equal(isEqualOrStricter("automaticLock", schedule, { ...schedule }), true);
    assert.equal(isEqualOrStricter("automaticLock", schedule, { ...schedule, olderThanValue: 2 }), false);
});

const off = { ...base, expensesEnabled: false };
test("an owner's refusal under a disabled module covers every role, including the owner", () => {
    const { compiled, ask } = infer(fixture([
        ["expenses.list", "owner", base, 200], ["expenses.list", "owner", off, 403],
    ]));
    const rules = byRule(compiled, "disabled-module");
    assert.deepEqual(rules.map((rule) => rule.role), ["admin", "owner", "team_manager", "project_manager", "member"]);
    assert.deepEqual(rules[0], {
        rule: "disabled-module", action: "expenses.list", role: "admin", setting: "expensesEnabled", value: false,
        entity, anchorProfileId: 1, derivedFrom: ["run.json#rows/1"],
    });
    assert.equal(ask("expenses.list", "owner", off), undefined);
    for (const role of ["admin", "owner", "team_manager", "project_manager", "member"]) {
        const answer = ask("expenses.list", role, { ...off, weekStart: "SUNDAY" });
        assert.equal(answer.status, "restricted");
        assert.deepEqual(answer.derivedFrom, ["run.json#rows/1"]);
        assert.equal(ask("expenses.list", role, base), undefined);
    }
    for (const other of [{}, { subject: "other" }, { managed: false }]) {
        assert.deepEqual(ask("expenses.list", "member", off, { entity: other })?.derivedFrom, ["run.json#rows/1"]);
    }
    assert.equal(ask("expenses.list", "member", off, { profile: { plan: "FREE" } }), undefined);
});

test("only a concrete 403 with no other cause disables a module", () => {
    for (const [status, options] of [[400, {}], [403, { reason: "approved" }], [403, { reason: "force-timer" }],
        [403, { code: 1003 }], [403, { code: 4030 }]]) {
        const { compiled } = infer(fixture([["expenses.list", "owner", off, status, options], ["expenses.list", "owner", base, 200]]));
        assert.deepEqual(byRule(compiled, "disabled-module"), []);
    }
    const both = { ...off, invoicingEnabled: false };
    assert.deepEqual(byRule(infer(fixture([["expenses.list", "owner", both, 403]])).compiled, "disabled-module"), []);
    const controlled = infer(fixture([["expenses.list", "owner", both, 403],
        ["expenses.list", "owner", { ...both, expensesEnabled: true }, 200]])).compiled;
    assert.deepEqual([...new Set(byRule(controlled, "disabled-module").map((rule) => rule.setting))], ["expensesEnabled"]);
});

test("a disabled module needs a matching positive owner control and consistent scheduling switches", () => {
    const modules = (...rows) => byRule(infer(fixture(rows)).compiled, "disabled-module");
    const refusal = ["projects.get", "owner", off, 403];
    assert.deepEqual(modules(refusal), []);
    for (const control of [["projects.get", "member", base, 200], ["projects.list", "owner", base, 200],
        ["projects.get", "owner", base, 200, { entity: { subject: "other" } }], ["projects.get", "owner", { ...base, forceProjects: true }, 200]]) {
        assert.deepEqual(modules(refusal, control), []);
    }
    const schedule = (outer, inner, status) => ["scheduling.list", "owner",
        { ...base, schedulingEnabled: outer, schedulingSettings: { enabled: inner } }, status];
    const on = schedule(true, true, 200), disabled = schedule(false, false, 403);
    for (const [a, b] of [[false, true], [true, false]]) {
        assert.deepEqual(modules(on, schedule(a, b, 403)), []);
        assert.deepEqual(modules(schedule(a, b, 200), disabled), []);
    }
    const { compiled, ask } = infer(fixture([on, disabled]));
    assert.equal(byRule(compiled, "disabled-module").length, 10);
    assert.equal(ask("scheduling.list", "member", schedule(false, true)[2]), undefined);
});

test("a controlled comparison can identify another switch, only on its strict side", () => {
    const on = { ...base, "canSeeTracker": true };
    const { compiled } = infer(fixture([["timeEntries.list", "owner", on, 200],
        ["timeEntries.list", "owner", { ...on, canSeeTracker: false }, 403]]));
    assert.deepEqual([...new Set(compiled.rules.filter((rule) => rule.setting).map((rule) => rule.setting))], ["canSeeTracker"]);
    const reversed = infer(fixture([["timeEntries.list", "owner", on, 403],
        ["timeEntries.list", "owner", { ...on, canSeeTracker: false }, 200]])).compiled;
    assert.deepEqual(byRule(reversed, "disabled-module"), []);
});

test("a module refusal cites the owner's refusal for each entity", () => {
    const { compiled } = infer(fixture([["expenses.list", "owner", off, 403],
        ["expenses.list", "owner", off, 403, { entity: { managed: true } }],
        ["expenses.list", "owner", { ...off, weekStart: "SUNDAY" }, 403],
        ["expenses.list", "owner", base, 200]]));
    assert.deepEqual(byRule(compiled, "disabled-module").map((rule) => rule.derivedFrom), Array(5).fill(["run.json#rows/0", "run.json#rows/1"]));
});

test("a success with any entity or the owner's own success disproves a module refusal", () => {
    const rows = [["expenses.list", "owner", off, 403], ["expenses.list", "owner", base, 200]];
    const other = { entity: { subject: "other" } };
    const member = infer(fixture([...rows, ["expenses.list", "member", off, 200, other]]));
    assert.deepEqual(byRule(member.compiled, "disabled-module").map((rule) => rule.role), ["admin", "owner", "team_manager", "project_manager"]);
    assert.equal(member.ask("expenses.list", "member", off), undefined);
    const owner = infer(fixture([...rows, ["expenses.list", "owner", off, 200, other]])).compiled;
    assert.deepEqual(byRule(owner, "disabled-module"), []);
    assert.equal(owner.conflicts.filter((item) => item.rule === "disabled-module").length, 5);
    const setup = fixture(rows, { raw: [["expenses.list", "owner", off, 200]] });
    delete setup.captures[0].run.rows.at(-1).entity;
    assert.deepEqual(byRule(infer(setup).compiled, "disabled-module"), []);
});

test("a recorded success drops a module refusal and is reported", () => {
    const rows = [["expenses.list", "owner", base, 200], ["expenses.list", "owner", off, 403]];
    const success = ["expenses.list", "member", { ...off, weekStart: "SUNDAY" }, 200];
    for (const input of [fixture([...rows, success]), fixture(rows, { raw: [success] })]) {
        const { compiled, ask } = infer(input);
        assert.deepEqual(byRule(compiled, "disabled-module").map((rule) => rule.role), ["admin", "owner", "team_manager", "project_manager"]);
        assert.deepEqual(compiled.conflicts, [{
            rule: "disabled-module", action: "expenses.list", role: "member", setting: "expensesEnabled", value: false,
            entity, derivedFrom: ["run.json#rows/1"], contradictedBy: ["run.json#rows/2"],
        }]);
        assert.equal(ask("expenses.list", "member", off), undefined);
    }
});

const strictTag = { ...base, onlyAdminsCreateTag: true };
test("a refused role stays refused only under equal or stricter settings", () => {
    const { compiled, ask } = infer(fixture([
        ["tags.create", "member", base, 201], ["tags.create", "member", strictTag, 403],
        ["tags.create", "member", { ...strictTag, forceProjects: true }, 403],
    ]));
    assert.deepEqual(compiled.rules, [{
        rule: "refused-role", action: "tags.create", role: "member", entity, anchorProfileId: 1, derivedFrom: ["run.json#rows/1"],
    }]);
    const answer = ask("tags.create", "member", { ...strictTag, expensesEnabled: false });
    assert.deepEqual(answer, { status: "restricted", evidence: "derived", rule: "refused-role",
        anchorProfileId: 1, derivedFrom: ["run.json#rows/1"] });
    assert.equal(ask("tags.create", "member", { ...base, expensesEnabled: false }), undefined);
    assert.equal(ask("tags.create", "member", { ...base, forceProjects: true }), undefined);
    assert.equal(ask("tags.create", "member", { ...strictTag, weekStart: "SUNDAY" }), undefined);
    assert.equal(ask("tags.create", "member", { ...strictTag, expensesEnabled: false, newSwitch: true }), undefined);
    const { weekStart: _weekStart, ...partial } = { ...strictTag, expensesEnabled: false };
    assert.equal(ask("tags.create", "member", partial), undefined);
    assert.equal(ask("tags.create", "team_manager", { ...strictTag, expensesEnabled: false }), undefined);
});

test("irrelevant settings and known metadata don't block a refusal", () => {
    const { ask } = infer(fixture([["tags.create", "member", strictTag, 403]], { irrelevant: { "tags.create": ["weekStart"] } }));
    const stricter = { ...strictTag, forceProjects: true, weekStart: "SUNDAY" };
    assert.equal(ask("tags.create", "member", stricter)?.status, "restricted");
    assert.equal(ask("tags.create", "member", { ...stricter, taskLabel: "Job" }), undefined);
    assert.equal(ask("tags.create", "member", { ...stricter, taskLabel: "Job" }, { options: { metadata: ["taskLabel"] } })?.status, "restricted");
});

test("a setting that only newer recordings contain is never assumed", () => {
    const { ask } = infer(fixture([["tags.create", "member", strictTag, 403], ["clients.list", "member", { ...base, canSeeTracker: true }, 200]]));
    const query = { ...strictTag, forceProjects: true };
    assert.equal(ask("tags.create", "member", query), undefined);
    assert.equal(ask("tags.create", "member", query, { profile: { recordedSettings: "0.11" } })?.status, "restricted");
    assert.equal(ask("tags.create", "member", { ...query, canSeeTracker: true }), undefined);
});

test("a success under stricter settings drops the refusal and holds that setting fixed", () => {
    const other = { subject: "other" };
    const stricter = { ...strictTag, forceProjects: true };
    const rows = [["tags.create", "member", strictTag, 403], ["tags.create", "member", strictTag, 403, { entity: other }]];
    const success = ["tags.create", "member", stricter, 201];
    for (const input of [fixture([...rows, success]), fixture(rows, { raw: [success] })]) {
        const { compiled, ask } = infer(input);
        assert.deepEqual(compiled.conflicts, [{
            rule: "refused-role", action: "tags.create", role: "member", entity, anchorProfileId: 0, settings: ["forceProjects"],
            derivedFrom: ["run.json#rows/0"], contradictedBy: ["run.json#rows/2"],
        }]);
        assert.equal(ask("tags.create", "member", { ...stricter, expensesEnabled: false }), undefined);
        assert.equal(ask("tags.create", "member", stricter, { entity: other }), undefined);
        assert.equal(ask("tags.create", "member", { ...strictTag, expensesEnabled: false }, { entity: other })?.status, "restricted");
    }
});

test("a recorded answer for the same case always wins", () => {
    const { data, captures } = fixture([["tags.create", "member", strictTag, 403], ["tags.create", "member", base, 201]]);
    const { ask } = infer({ data, captures, roles });
    assert.equal(ask("tags.create", "member", strictTag), undefined);
    assert.equal(ask("tags.create", "member", base), undefined);
    const forged = { rules: [{ rule: "refused-role", action: "tags.create", role: "member", entity, anchorProfileId: 1, derivedFrom: [] }] };
    assert.equal(deriveRefusal({ action: "tags.create", role: "member", entity, profile: { ...scope, settings: base } },
        inferenceContext(data, forged)), undefined);
});

test("only generic 403s carry role refusals", () => {
    for (const [reason, code] of [["locked", 1003], ["force-timer", 4030], ["approved", 4005], ["archived", 501], ["other", 501]]) {
        const input = (options) => infer(fixture([["timeEntries.update", "member", base, 403, options]])).compiled;
        const result = input({ reason, code });
        assert.deepEqual(byRule(result, "refused-role"), []);
        assert.equal(byRule(result, "entry-policy").length, Number([1003, 4030].includes(code)));
        if (code !== 501) assert.deepEqual(input({ code }).rules, []);
    }
    assert.deepEqual(infer(fixture([["tags.create", "member", base, 400]])).compiled.rules, []);
});

test("excluded actions derive nothing for the listed roles", () => {
    assert.ok(Object.isFrozen(NON_MONOTONIC_EXCLUSIONS));
    for (const [id, action, excluded] of [
        ["member-delete-own-expense", "expenses.delete", ["member", "team_manager"]],
        ["member-project-template", "projects.updateTemplate", ["member"]],
    ]) {
        const item = NON_MONOTONIC_EXCLUSIONS.find((entry) => entry.id === id);
        assert.deepEqual([item.action, item.roles], [action, excluded]);
        const { compiled, ask } = infer(fixture([[action, "owner", base, 200], [action, "owner", off, 403],
            ...roles.slice(1).map((role) => [action, role, strictTag, 403])]));
        for (const role of excluded) {
            assert.equal(isExcluded(action, role), true);
            assert.equal(compiled.rules.some((rule) => rule.role === role), false);
            assert.equal(ask(action, role, { ...off, forceProjects: true }), undefined);
            assert.equal(ask(action, role, { ...strictTag, forceProjects: true }), undefined);
        }
        assert.equal(ask(action, "admin", off)?.status, "restricted");
    }
});

test("successes are never derived", () => {
    const { compiled, ask } = infer(fixture([["tags.create", "member", strictTag, 201], ["tags.create", "owner", strictTag, 201]]));
    assert.deepEqual(compiled.rules, []);
    assert.equal(ask("tags.create", "member", base), undefined);
});

const many = () => fixture([
    ...Array.from({ length: 40 }, (_, i) => [i % 2 ? "tags.op" + i : "clients.op" + i, "member", strictTag, 403]),
    ["expenses.list", "owner", base, 200], ["expenses.list", "owner", off, 403],
]);

function checkSample({ spotChecks, rules }) {
    const family = (rule) => rule.rule + "/" + rule.action.split(".")[0];
    const families = new Set(rules.map(family));
    assert.deepEqual(new Set(spotChecks.map(family)), families);
    assert.ok(spotChecks.length >= Math.max(families.size, Math.ceil(rules.length * 0.05)));
    assert.equal(new Set(spotChecks.map(({ id }) => id)).size, spotChecks.length);
    return families;
}
function changed(profile, change = {}) {
    const result = structuredClone(profile);
    for (const [path, value] of Object.entries(change)) {
        const [key, field] = path.split(".");
        if (key === "adminOnlyPages") result.settings[key].push(field);
        else if (field) result.settings[key][field] = value;
        else result.settings[key] = value;
    }
    return result;
}

test("the spot-check sample covers every rule, family, role and switch and is reproducible", () => {
    const input = many();
    const { compiled } = infer(input);
    checkSample(compiled);
    const roleOf = ({ rule, role }) => rule + "/" + role;
    assert.deepEqual(new Set(compiled.spotChecks.map(roleOf)), new Set(compiled.rules.filter(({ role }) => role !== "admin").map(roleOf)));
    assert.deepEqual(new Set(compiled.spotChecks.flatMap(({ change }) => Object.keys(change))), new Set(["forceProjects", "onlyAdminsCreateTag"]));
    assert.deepEqual(infer(many()).compiled.spotChecks, compiled.spotChecks);
    const larger = selectSpotCheckSample({ data: input.data, rules: compiled.rules, rate: 0.5 });
    assert.equal(larger.length, Math.ceil(compiled.rules.length / 2));
    for (const check of compiled.spotChecks) {
        assert.notEqual(check.role, "admin");
        assert.ok(check.change && check.entity && check.derivedFrom.length);
        assert.equal(Object.keys(check.change).some((key) => MODULE_SWITCHES.includes(key)), false);
    }
});

test("one mismatch disables its rule for the family and fails the build", () => {
    const { compiled } = infer(many());
    assert.doesNotThrow(() => verifySpotChecks(compiled));
    const check = compiled.spotChecks.find((item) => item.family === "tags");
    const result = { id: check.id, family: check.family, rule: check.rule, action: check.action, role: check.role, source: "check.json#rows/0" };
    const passed = infer(many(), [{ ...result, actualStatus: "restricted" }]).compiled;
    assert.deepEqual(passed, compiled);
    const failure = { ...result, actualStatus: "supported" };
    const { compiled: failed, ask } = infer(many(), [failure]);
    assert.deepEqual(failed.spotCheckFailures, [failure]);
    assert.equal(failed.rules.some((rule) => rule.action.startsWith("tags.")), false);
    assert.equal(ask("tags.op1", "member", { ...strictTag, forceProjects: true }), undefined);
    assert.equal(ask("clients.op0", "member", { ...strictTag, forceProjects: true })?.status, "restricted");
    assert.equal(ask("expenses.list", "member", off)?.status, "restricted");
    assert.deepEqual(failed.spotChecks, compiled.spotChecks);
    assert.throws(() => verifySpotChecks(failed), /spot checks contradict derived refusals: .* was supported in check\.json#rows\/0/);
    assert.throws(() => applySpotChecks(compiled, [{ ...failure, family: "clients" }]), /invalid spot-check result/);
    assert.throws(() => applySpotChecks(compiled, [{ ...failure, rule: "typo" }]), /invalid spot-check result/);
});

test("a recorded spot check is compared with the rule its request tests", () => {
    const input = many();
    const { compiled } = infer(input);
    const check = compiled.spotChecks.find((item) => item.family === "tags");
    const settings = { ...input.data.profiles[check.profileId].settings, ...check.change };
    const run = (status, extra = {}) => [{ cassette: "spot.json", run: { settings: { a: settings }, rows: [
        { case: "setup", operationId: "op:" + check.action, role: "owner", status: 201, settings: "a", ...scope },
        { case: "probe", operationId: "op:" + check.action, role: check.role, entity: check.entity, status, settings: "a", ...scope, ...extra },
    ] } }];
    const recorded = { actionOf: (id) => id.slice(3) };
    const { id, family, rule, action, role } = check;
    const result = { id, family, rule, action, role, source: "spot.json#rows/1" };
    assert.deepEqual(readSpotChecks({ ...recorded, data: input.data, compiled, captures: run(403) }), [{ ...result, actualStatus: "restricted" }]);
    const build = (captures) => compileDerivedRules({ ...input, ...recorded, spotCheckCaptures: captures });
    assert.deepEqual(build(run(403)), compiled);
    for (const [status, actualStatus] of [[200, "supported"], [400, "HTTP 400"]]) {
        const failed = build(run(status));
        assert.deepEqual(failed.spotCheckFailures, [{ ...result, actualStatus }]);
        assert.throws(() => verifySpotChecks(failed), /contradict/);
        assert.equal(failed.rules.some((item) => item.rule === rule && item.action.startsWith("tags.")), false);
    }
    const settingsAtAnchor = run(200, { observed: "spot-check:" + id });
    settingsAtAnchor[0].run.settings.a = input.data.profiles[check.profileId].settings;
    assert.equal(build(settingsAtAnchor).spotCheckFailures[0].id, id);
    assert.throws(() => build(run(403, { entity: { subject: "other" } })), /no probe in spot\.json/);
});

test("combined roles have one canonical name", () => {
    assert.equal(canonicalRole("team_manager+project_manager"), "project_manager+team_manager");
    assert.equal(canonicalRole("admin"), "admin");
    for (const label of ["", "manager", "member+member", "member+", undefined]) assert.equal(canonicalRole(label), undefined);
});

const registered = registeredCapabilities();

test("the registered recordings compile to traceable refusals", (t) => {
    const read = (file) => JSON.parse(readFileSync(new URL("../" + file, import.meta.url)));
    const data = registered;
    const captures = read("spec/evidence/live-probe-ledger.json").elevation.runs.filter((run) =>
        ["capabilities", "testkit", "reports"].includes(run.feature) &&
        !/(?:^|\/)(?:capabilities-(?:validation-|sweep-holdout-|spot-check-)|reports-measures-subjects-verify-)/.test(run.cassette))
        .map(({ cassette }) => ({ cassette, run: read(cassette) }));
    const compiled = compileDerivedRules({ data, captures, roles });
    const fields = byRule(compiled, "required-field");
    const modules = byRule(compiled, "disabled-module"), refusals = byRule(compiled, "refused-role");
    const wires = new Map(captures.map(({ cassette, run }) => [cassette, run.rows]));
    for (const rule of compiled.rules) {
        assert.equal(isExcluded(rule.action, rule.role), false);
        for (const source of rule.derivedFrom) {
            const [file, row] = source.split("#rows/");
            const wire = wires.get(file)[row];
            assert.equal(wire.status, rule.rule === "required-field" ? 400 : 403, source);
            if (rule.rule === "refused-role") assert.ok([403, 501].includes(wire.code), source);
            if (rule.rule === "entry-policy") assert.ok([1003, 4030].includes(wire.code), source);
            if (rule.rule === "required-field") {
                assert.deepEqual([rule.expected.status, rule.expected.code], [400, wire.code]);
                assert.ok(["projectId", "taskId", "tagIds", "description", "customFields"].includes(rule.expected.field));
            }
            assert.equal(wire.role, rule.rule === "disabled-module" ? "owner" : rule.role);
        }
    }
    assert.deepEqual(new Set(modules.map((rule) => rule.setting)), new Set(MODULE_SWITCHES));
    const switchedOff = (setting) => [...new Set(modules.filter((rule) => rule.setting === setting).map((rule) => rule.action))].sort();
    assert.deepEqual(switchedOff("isCostRateActive"), ["projects.updateUserCostRate", "tasks.updateCostRate"]);
    assert.deepEqual(switchedOff("taskRateEnabled"), ["tasks.updateBillableRate", "tasks.updateCostRate"]);
    const families = checkSample(compiled);
    const context = inferenceContext(data, compiled);
    for (const { id, rule, action, role, entity: target, profileId, change, notToggleable } of [...compiled.spotChecks, ...data.derived.spotChecks]) {
        if (notToggleable) {
            assert.equal(data.profiles[profileId].recordedSettings, "0.11", id);
            continue;
        }
        assert.equal(deriveRefusal({ action, role, entity: target, profile: changed(data.profiles[profileId], change) }, context)?.rule, rule, id);
    }
    for (const [action, role, profileId, target] of data.rows) {
        assert.equal(deriveRefusal({ action, role, entity: target, profile: data.profiles[profileId] }, context), undefined);
    }
    assert.deepEqual(data.derived.rules, compiled.rules);
    assert.doesNotThrow(() => verifySpotChecks(data.derived));
    t.diagnostic(`${modules.length} disabled-module rules, ${refusals.length} refused-role, ${byRule(compiled, "entry-policy").length} entry-policy and ${fields.length} required-field anchors, ` +
        `${compiled.conflicts.length} conflicts, ${compiled.spotChecks.length} spot checks across ${families.size} rule families`);
    for (const conflict of compiled.conflicts) t.diagnostic("conflict: " + JSON.stringify(conflict));
});

const noTag = { subject: "self", tag: false };
const forceTags = { ...base, forceTags: true };
const needsTag = (settings, extra = {}) => ["timeEntries.create", "member", settings, 400, { reason: "required-tag", entity: noTag, ...extra }];
test("a missing required field stays refused only under equal or stricter settings", () => {
    const { compiled, ask } = infer(fixture([needsTag(forceTags), ["timeEntries.create", "member", forceTags, 201, { entity: { subject: "self", tag: true } }]]));
    assert.deepEqual(compiled.rules, [{
        rule: "required-field", action: "timeEntries.create", role: "member", entity: noTag, anchorProfileId: 0,
        derivedFrom: ["run.json#rows/0"], expected: { status: 400, code: 501, field: "tagIds" },
    }]);
    const stricter = { ...forceTags, forceProjects: true };
    assert.deepEqual(ask("timeEntries.create", "member", stricter, { entity: noTag }), { status: "restricted", evidence: "derived",
        rule: "required-field", anchorProfileId: 0, derivedFrom: ["run.json#rows/0"] });
    assert.equal(ask("timeEntries.create", "member", stricter, { entity: { subject: "self", tag: true } }), undefined);
    assert.equal(ask("timeEntries.create", "owner", stricter, { entity: noTag }), undefined);
    assert.equal(ask("timeEntries.create", "member", { ...stricter, forceTags: false }, { entity: noTag }), undefined);
    assert.equal(ask("timeEntries.create", "member", { ...forceTags, weekStart: "SUNDAY" }, { entity: noTag }), undefined);
});

test("only a confirmed missing field supports the required-field rule", () => {
    for (const reason of [undefined, "archived", "entry-combination", "billable-create", "duplicate-requirement"]) {
        assert.deepEqual(infer(fixture([needsTag(forceTags, { reason })])).compiled.rules, [], reason);
    }
    assert.equal(infer(fixture([needsTag(forceTags, { reason: "task-without-project" })])).compiled.rules[0].rule, "required-field");
});

test("a success under stricter settings drops a required-field refusal and is reported", () => {
    const stricter = { ...forceTags, forceProjects: true };
    const success = ["timeEntries.create", "member", stricter, 201, { entity: noTag }];
    for (const input of [fixture([needsTag(forceTags), success]), fixture([needsTag(forceTags)], { raw: [success] })]) {
        const { compiled, ask } = infer(input);
        assert.deepEqual(compiled.rules, []);
        assert.deepEqual(compiled.conflicts.map(({ rule, settings, contradictedBy }) => ({ rule, settings, contradictedBy })),
            [{ rule: "required-field", settings: ["forceProjects"], contradictedBy: ["run.json#rows/1"] }]);
        assert.equal(ask("timeEntries.create", "member", { ...stricter, expensesEnabled: false }, { entity: noTag }), undefined);
    }
    const field = { ...entity, requiredCustomField: true };
    const custom = (other) => infer(fixture([needsTag(base, { reason: "required-custom-field", entity: field })],
        { raw: [["timeEntries.create", "member", stricter, 201, { entity: other }]] })).compiled;
    assert.equal(custom(entity).rules.length, 1);
    assert.equal(custom(field).rules.length, 0);
});

test("a setting that is irrelevant to one role stays relevant to the others", () => {
    const rows = ["member", "team_manager"].map((role) => ["tags.create", role, strictTag, 403]);
    const { ask } = infer(fixture(rows, { scoped: { "tags.create": { member: { weekStart: {} } } } }));
    const query = { ...strictTag, forceProjects: true, weekStart: "SUNDAY" };
    assert.equal(ask("tags.create", "member", query)?.rule, "refused-role");
    assert.equal(ask("tags.create", "team_manager", query), undefined);
});

test("two cutoffs compare equal only once the entry's locked state is known", () => {
    const locks = { mediated: { lockTimeEntries: "locked", automaticLock: "locked" } };
    const recorded = { ...base, lockTimeEntries: "2026-12-07T08:00:00Z", automaticLock: null };
    const before = { subject: "self", locked: true }, unstated = { subject: "self" };
    const { ask } = infer(fixture([before, unstated].map((item) => ["timeEntries.delete", "member", recorded, 403, { entity: item }]), { locks }));
    const other = (extra, asked = before) => ask("timeEntries.delete", "member", { ...recorded, forceProjects: true, ...extra }, { entity: asked });
    assert.equal(other({ lockTimeEntries: "2031-05-01T00:00:00Z" })?.rule, "refused-role");
    assert.equal(other({ lockTimeEntries: "2031-05-01T00:00:00Z", automaticLock: { type: "WEEKLY" } })?.rule, "refused-role");
    assert.equal(other({ lockTimeEntries: "2031-05-01T00:00:00Z" }, unstated), undefined);
    assert.equal(other({ lockTimeEntries: null }), undefined);
    assert.equal(other({ lockTimeEntries: "not-a-date" }), undefined);
    assert.equal(other({ lockTimeEntries: null, automaticLock: { type: "WEEKLY" } }), undefined);
});

test("measured checks keep their change, and another change needs its own check", () => {
    const input = many();
    const { rules, spotChecks } = infer(input).compiled;
    const values = (check, change) => ({ ...input.data.profiles[check.profileId].settings, ...change });
    const sample = (measured) => selectSpotCheckSample({ data: input.data, rules, measured });
    assert.deepEqual(sample(spotChecks.map((check) => ({ id: check.id, values: values(check, check.change) }))), spotChecks);
    const [unplanned] = selectSpotCheckSample({ data: input.data, rules, rate: 1 }).filter(({ id, rule }) =>
        rule === "refused-role" && !spotChecks.some((check) => check.id === id));
    assert.ok(sample([{ id: unplanned.id, values: values(unplanned, unplanned.change) }]).some(({ id }) => id === unplanned.id));
    for (const { id, change } of spotChecks) if (/:only|:force/.test(id)) assert.ok(id.endsWith(":" + Object.keys(change)[0]));
});

test("a public-project visibility check needs the parent switch and any affected manager choice", () => {
    const visibility = { onlyAdminsSeeAllTimeEntries: false, onlyAdminsSeePublicProjectsEntries: false };
    const action = "timeEntries.list";
    const plan = (settings, target) => infer(fixture([[action, "team_manager", settings, 403, { entity: target }]])).compiled.spotChecks[0];
    const other = { subject: "other" };
    assert.equal(plan(visibility, other).notToggleable, true);
    assert.equal(plan({ onlyAdminsSeePublicProjectsEntries: false }, entity).notToggleable, true);
    const allowed = plan({ ...visibility, onlyAdminsSeeAllTimeEntries: true }, { ...other, managerEntryVisibility: "public" });
    assert.deepEqual(allowed.change, { onlyAdminsSeeAllTimeEntries: true, onlyAdminsSeePublicProjectsEntries: true });
});

test("the full visibility change outranks a prior match of its parent in either recording order", () => {
    const settings = { onlyAdminsSeeAllTimeEntries: false, onlyAdminsSeePublicProjectsEntries: false };
    const input = fixture([["projects.list", "member", settings, 403]]);
    const { data } = input;
    const { rules, spotChecks: [{ id }] } = infer(input).compiled;
    const parent = { ...settings, onlyAdminsSeeAllTimeEntries: true };
    const both = { ...parent, onlyAdminsSeePublicProjectsEntries: true };
    for (const values of [[parent, both], [both, parent]]) {
        const measured = values.map((values) => ({ id, values }));
        const [check] = selectSpotCheckSample({ data, rules, measured });
        assert.deepEqual(check.change, both);
        assert.equal(check.id, id);
    }
});

test("a rule without a switchable setting is planned without a change and reported", () => {
    const { compiled } = infer(fixture([["tags.create", "member", { canSeeTracker: true }, 403]]));
    const [check] = compiled.spotChecks;
    assert.equal(check.notToggleable, true);
    assert.equal(Object.hasOwn(check, "change"), false);
    const pending = pendingSpotChecks(compiled, [], { actionOf: (id) => id });
    assert.throws(() => verifySpotCheckCoverage(pending), /1 planned spot checks have no confirming recording: .*no setting to switch/);
});

test("every planned check needs its own confirming answer", () => {
    const input = many();
    const { compiled } = infer(input);
    const names = { actionOf: (id) => id.slice(3), table: input.data.settings, profileOf: (check) => input.data.profiles[check.profileId] };
    const answer = (check, extra = {}, change = check.change) => ({ cassette: "spot.json", run: {
        settings: { a: { ...input.data.profiles[check.profileId].settings, ...change } },
        rows: [{ case: "probe", operationId: "op:" + check.action, role: check.role, entity: check.entity, status: 403, settings: "a",
            observed: "spot-check:" + check.id, ...scope, ...extra }],
    } });
    const all = compiled.spotChecks.map((check) => answer(check));
    assert.deepEqual(pendingSpotChecks(compiled, all, names), []);
    assert.doesNotThrow(() => verifySpotCheckCoverage([]));
    const [first, ...rest] = all, [check] = compiled.spotChecks;
    assert.deepEqual(pendingSpotChecks(compiled, rest, names), [check]);
    for (const wrong of [answer(check, { status: 200 }), answer(check, { status: 400, code: 501 }), answer(check, { role: "owner2" }),
        answer(check, { code: 1003 }), answer(check, { code: 4030 }),
        answer(check, { entity: { subject: "other" } }), answer(check, { observed: undefined }), answer(check, { case: "other-attempt" }),
        answer(check, { plan: "FREE" }), answer(check, { region: "euc1" }), answer(check, { tokenType: "addonToken" }),
        answer(check, {}, {})]) {
        assert.deepEqual(pendingSpotChecks(compiled, [wrong, ...rest], names), [check]);
    }
    assert.deepEqual(pendingSpotChecks(compiled, [first, ...rest], names), []);
});

test("a generic 400 needs a success bound to its own check and actor", () => {
    const input = fixture([needsTag(forceTags)]);
    const { compiled } = infer(input);
    const [check] = compiled.spotChecks;
    const names = { actionOf: (id) => id.slice(3), table: input.data.settings, profileOf: (check) => input.data.profiles[check.profileId] };
    const probe = { case: "probe", operationId: "op:timeEntries.create", role: "member", entity: noTag, status: 400, code: 501, settings: "a",
        observed: "spot-check:" + check.id, ...scope };
    const control = { ...probe, case: "spot-control", entity: undefined, status: 201, code: undefined };
    const run = (...rows) => [{ cassette: "spot.json", run: { settings: { a: { ...forceTags, ...check.change } }, rows } }];
    const read = (captures) => readSpotChecks({ data: input.data, compiled, captures, ...names }).map(({ actualStatus }) => actualStatus);
    assert.deepEqual(read(run(probe, control)), ["restricted"]);
    assert.deepEqual(pendingSpotChecks(compiled, run(probe, control), names), []);
    const easier = run(probe, control);
    easier[0].run.settings.a.forceTags = false;
    assert.deepEqual(pendingSpotChecks(compiled, easier, names), [check]);
    assert.deepEqual(read(run(probe)), []);
    assert.deepEqual(read(run(probe, { ...control, case: "spot-setup" })), []);
    assert.deepEqual(read(run(probe, { ...control, role: "owner" })), []);
    for (const observed of [undefined, probe.observed + ":other"]) {
        const wrong = run(probe, { ...control, observed });
        assert.deepEqual(read(wrong), []);
        assert.deepEqual(pendingSpotChecks(compiled, wrong, names), [check]);
    }
    assert.equal(pendingSpotChecks(compiled, run(probe), names).length, 1);
    assert.deepEqual(read(run({ ...probe, status: 400, code: 1 }, control)), ["HTTP 400"]);
    assert.deepEqual(read(run({ ...probe, status: 201 })), ["supported"]);
});

test("the original sample rejects exactly the six mislabeled entries and binds each field control", () => {
    const read = (file) => JSON.parse(readFileSync(new URL("../" + file, import.meta.url)));
    const actions = new Map(read("spec/surface/operation-parity.json").operations.map(({ operationId, sdk }) => [operationId, sdk.slice(7)]));
    const captures = read("spec/evidence/live-probe-ledger.json").elevation.runs
        .filter(({ feature, recordedAt }) => feature === "capabilities-spot-check" && recordedAt <= "2026-12-16T08:52:03.014Z")
        .map(({ cassette }) => ({ cassette, run: read(cassette) }));
    const options = { actionOf: (id) => actions.get(id), table: registered.settings, profileOf: ({ profileId }) => registered.profiles[profileId] };
    const pending = () => pendingSpotChecks(registered.derived, captures, options).map(({ id }) => id).sort();
    const run = (stamp) => captures.find(({ cassette }) => cassette.endsWith(stamp + ".json")).run;
    const id = (row) => row.observed.slice("spot-check:".length);
    const { rows } = run("081730910");
    const bad = [rows[38], ...[52, 60, 68].map(i => run("082018285").rows[i]), run("082529585").rows[33],
        run("080727443").rows[118]].map(id).sort();
    assert.deepEqual(pending(), bad);
    assert.ok(registered.pendingSpotChecks.every(item => bad.includes(item.id)));
    const results = () => readSpotChecks({ data: registered, compiled: registered.derived, captures, ...options });
    assert.deepEqual(results().filter(item => bad.includes(item.id)), []);
    const edits = run("082018285").rows;
    for (const [i, field] of [[33, "tagIds"], [38, "taskId"], [43, "projectId"], [46, "projectId"]]) {
        const control = edits[i + 1], original = control.request.body;
        control.request.body = structuredClone(original);
        delete (control.request.body[0] ?? control.request.body)[field];
        assert.deepEqual(pending(), [...bad, id(edits[i])].sort());
        control.request.body = original;
    }
    const target = id(rows[46]), unrelated = id(rows[54]);
    const missing = [...bad, target].sort();
    const [control] = rows.splice(48, 1);
    assert.deepEqual(pending(), missing);
    assert.equal(results().some(item => item.id === target), false);
    assert.equal(results().some(item => item.id === unrelated), true);
    rows.splice(48, 0, control);
    control.observed = rows[54].observed;
    assert.deepEqual(pending(), missing);
    control.observed = rows[46].observed;
    assert.deepEqual(pending(), bad);
    const field = rows[47].request.body.customFields[0];
    field.customFieldId = rows[55].request.body.customFields[0].customFieldId;
    assert.deepEqual(pending(), missing);
});

test("the SDK derives exactly the refusals that the compiler derives", async (t) => {
    const { canPerform } = await tsImport("../wrapper/capabilities.ts", import.meta.url);
    const read = (file) => JSON.parse(readFileSync(new URL("../" + file, import.meta.url)));
    const data = registered;
    const context = inferenceContext(data, data.derived);
    const panel = [...questions(data, roles).values()];
    const { referenceProfile, validation } = read("spec/evidence/capability-coverage.json");
    const settingsOf = (file) => {
        const run = read(file);
        return run.settings[run.rows[0].settings];
    };
    const reference = settingsOf(referenceProfile);
    const profiles = [["reference", reference], ...validation.map(({ label, primary }) => ["held-out " + label, settingsOf(primary)]),
        ["Force timer with a required project", { ...reference, timeTrackingMode: "STOPWATCH_ONLY", forceProjects: true }]];
    assert.equal(validation.length, 5);
    const schedule = data.profiles.find(({ settings }) => settings.automaticLock).settings.automaticLock;
    for (const path of data.settings.settings) {
        const settings = structuredClone(reference);
        const [group, field] = path.split(".");
        if (group === "adminOnlyPages") {
            settings[group] = settings[group].includes(field) ? settings[group].filter((page) => page !== field) : [...settings[group], field];
        } else {
            const [target, key] = field ? [settings[group], field] : [settings, group];
            const before = target[key];
            target[key] = path === "lockTimeEntries" ? "2031-05-01T00:00:00Z" : path === "automaticLock" ? schedule :
                typeof before === "boolean" ? !before : typeof before === "number" ? before + 1 : Array.isArray(before) ? before.slice(1) :
                    SETTING_MONOTONICITY[path]?.findLast((value) => value !== before) ?? "SOMETHING_ELSE";
        }
        assert.notDeepEqual(settings, reference, path);
        profiles.push([path, settings]);
    }
    const counts = {};
    for (const [name, settings] of profiles) {
        for (const question of panel) {
            const query = { plan: "TRIAL", region: "global", tokenType: "apiKey", settings };
            const compiled = deriveRefusal({ ...question, profile: query }, context);
            const answer = canPerform(question.action, { ...query, role: question.role, entity: question.entity });
            if (!compiled && answer.evidence !== "derived") continue;
            const label = name + " " + JSON.stringify(question);
            assert.equal(answer.evidence, "derived", label);
            assert.deepEqual({ status: answer.status, rule: answer.rule, derivedFrom: answer.derivedFrom },
                { status: "restricted", rule: compiled?.rule, derivedFrom: compiled?.derivedFrom }, label);
            counts[compiled.rule] = (counts[compiled.rule] ?? 0) + 1;
        }
    }
    assert.deepEqual(Object.keys(counts).sort(), ["disabled-module", "entry-policy", "refused-role", "required-field"]);
    t.diagnostic(profiles.length * panel.length + " questions, derived " + JSON.stringify(counts));
});

test("the registered sample exercises every switch that a check can change", () => {
    const { derived } = registered;
    const exercised = new Set(derived.spotChecks.flatMap(({ change = {} }) => Object.keys(change)));
    assert.deepEqual(SPOT_CHECK_TOGGLES.filter((key) => !exercised.has(key)), []);
    assert.equal(derived.spotChecks.length, 154);
    assert.deepEqual(derived.spotCheckFailures, []);
    for (const { id, change = {} } of derived.spotChecks) {
        if (change.onlyAdminsSeePublicProjectsEntries) assert.equal(change.onlyAdminsSeeAllTimeEntries, true, id);
    }
});

test("a measured two-setting change stays planned as that change", () => {
    const data = registered;
    const { rules, spotChecks } = data.derived;
    const coupled = spotChecks.filter(({ change = {} }) => change.onlyAdminsSeePublicProjectsEntries);
    assert.ok(coupled.length);
    for (const check of coupled) {
        const measured = [{ id: check.id, values: { ...check.change, onlyAdminsSeeDashboard: true } }];
        const again = selectSpotCheckSample({ data, rules, measured }).find(({ id }) => id === check.id);
        assert.deepEqual(again?.change, check.change, check.id);
    }
});
