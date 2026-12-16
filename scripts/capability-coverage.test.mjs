import assert from "node:assert/strict";
import test from "node:test";

import {
    actorLookup, completedHoldoutParts, confirmRerun, countEvidence, coverageSummary, groups, isInapplicable, observedChanges, scoreActorRun, settingCoverage, splitGaps,
} from "./capability-coverage.mjs";
import { withCoverage } from "./lib/capability-coverage-docs.mjs";
import { questionKey, questions, uncovered } from "./lib/capability-panel.mjs";

const byRule = (module = 0, role = 0, field = 0, policy = 0) =>
    ({ "disabled-module": module, "refused-role": role, "required-field": field, "entry-policy": policy });

test("the published comparison separates baseline, profile and live request denominators", () => {
    const row = (before, counts) => ({ plan: "TRIAL", region: "global", before, observed: 0, derived: 0, derivedByRule: byRule(),
        documented: 0, inferred: 0, unknown: 0, inapplicableUnknown: 0, addressableUnknown: 0, ...counts });
    const original = { profiles: 2, total: 6, rows: [row(6, { observed: 6 })] };
    const report = {
        coverage: {
            original,
            recorded: { profiles: 3, total: 36, rows: [row(6, { observed: 9, derived: 6, derivedByRule: byRule(2, 3, 1),
                documented: 1, inferred: 2, unknown: 18, inapplicableUnknown: 5, addressableUnknown: 13 })] },
            heldOut: { profiles: 1, total: 12, rows: [row(0, { observed: 2, derived: 1, derivedByRule: byRule(0, 1), unknown: 9, addressableUnknown: 9 })] },
        },
        panel: { questions: 12 },
        settings: { observedActions: 3, withoutCurrentEvidence: ["files.uploadImage"],
            paths: {
                forceProjects: { relevant: 1, irrelevant: 2, untested: 0 },
                expensesEnabled: { relevant: 1, irrelevant: 0, untested: 2 },
                multiFactorEnabled: { relevant: 0, irrelevant: 0, untested: 3 },
            } },
        referenceProfile: "spec/evidence/base.json",
        validation: [{ label: "a", primary: "spec/evidence/check.json", minimumActorDistance: 4, requests: 25,
            changes: { forceProjects: false, weekStart: "MONDAY", taskBillableEnabled: true, taskRateEnabled: false },
            distinctPredictionsByRole: { owner: 1, team_manager: 0, project_manager: 2, member: 0 },
            callerOnly: 1, priorRequests: 19, predicted: 4, distinctPredictions: 3, supported: 1, restricted: 3, errors: 0, actorChecks: 2,
            distinctObserved: 2, distinctDerived: 1, distinctDerivedByRule: byRule(0, 1), distinctDocumented: 0, distinctInferred: 0,
            unmeasuredDerived: 5, impossiblePredictions: 7 }],
        actorValidation: [
            { actor: "admin", label: "heldout-a", source: "spec/evidence/admin.json", distance: 3, requests: 40, probes: 12, ownerPairs: 12,
                observed: 0, derived: 2, documented: 0, inferred: 9, unknown: 1, errors: 0 },
            { actor: "project_manager+team_manager", label: "heldout-a", source: "spec/evidence/both.json", distance: 3, requests: 41, probes: 12,
                observed: 11, derived: 0, documented: 0, inferred: 1, unknown: 0, errors: 0 },
        ],
    };
    const guide = "Intro\n<!-- capability-coverage:start -->\nold\n<!-- capability-coverage:end -->\nNext";
    const updated = withCoverage(guide, report);
    assert.ok(updated.startsWith("Intro\n") && updated.endsWith("\nNext"));
    assert.match(updated, /four base roles/);
    const lines = updated.split("\n");
    const header = lines.find((line) => line.startsWith("| Questions |")).split("|").map((cell) => cell.trim()).slice(1, -1);
    assert.deepEqual(header, ["Questions", "Plan", "Region", "Before", "Observed", "Derived: disabled feature", "Derived: refused role",
        "Derived: required field", "Derived: entry policy", "Documented", "Inferred", "Unknown", "Unknown: not applicable", "Unknown: addressable"]);
    assert.doesNotMatch(updated, /\| [^|\n]*\bafter\b[^|\n]*\|/i);
    assert.ok(updated.includes("| Recorded | TRIAL | global | 6 (16.67%) | 9 (25.00%) | 2 (5.56%) | 3 (8.33%) | 1 (2.78%) | 0 (0.00%) | 1 (2.78%) | 2 (5.56%) | 18 (50.00%) | 5 (13.89%) | 13 (36.11%) |"));
    assert.ok(updated.includes("| Held out | TRIAL | global | 0 (0.00%) | 2 (16.67%) | 0 (0.00%) | 1 (8.33%) |"));
    assert.ok(!updated.includes("15 (41.67%)") && !updated.includes("3 (25.00%)"), "observed and derived were added together");
    assert.ok(updated.includes("| A | 2 | 0 | 1 | 0 | 0 | 0 | 0 | 5 | 7 | 0 |"));
    assert.ok(updated.includes("| Admin | [heldout-a](../spec/evidence/admin.json) | 3 | 40 | 12 | 0 | 2 | 0 | 9 | 1 | 0 |"));
    assert.ok(updated.includes("| Team manager and project manager | [heldout-a](../spec/evidence/both.json) | 3 | 41 | 12 | 11 | 0 | 0 | 1 | 0 | 0 |"));
    const merged = structuredClone(report);
    merged.coverage.recorded.rows[0].observed += 6;
    assert.throws(() => withCoverage(guide, merged), /Incomplete evidence counts/);
    const hidden = structuredClone(report);
    hidden.coverage.recorded.rows[0].addressableUnknown--;
    assert.throws(() => withCoverage(guide, hidden), /Incomplete evidence counts/);
    const unruled = structuredClone(report);
    unruled.coverage.recorded.rows[0].derivedByRule["refused-role"]--;
    assert.throws(() => withCoverage(guide, unruled), /Incomplete counts by derived rule/);
    assert.ok(updated.includes("[A](../spec/evidence/check.json) | 4 | 25 | 4 | 1 | 3 | 0"));
    assert.match(updated, /3 distinct predictions using the owner’s settings/);
    assert.match(updated, /own settings. This added 1 question\./);
    assert.match(updated, /19 requests in earlier attempts/);
    assert.ok(updated.includes("[reference settings](../spec/evidence/base.json)"));
    assert.match(updated, /A \| `forceProjects=false`, `weekStart="MONDAY"`.*`taskRateEnabled=false` \| 1 \| 0 \| 2 \| 0/);
    assert.ok(updated.includes("| `expensesEnabled` | 1 | 0 | 2 |"));
    assert.ok(updated.includes("| `forceProjects` | 1 | 2 | 0 |"));
    assert.ok(updated.includes("`multiFactorEnabled`."));
    assert.ok(!updated.includes("| `multiFactorEnabled`"));
    assert.equal(withCoverage(updated, report), updated);
    assert.throws(() => withCoverage(guide + guide, report), /single coverage section/);
    assert.throws(() => withCoverage("No table", report), /single coverage section/);
});

test("observed and derived answers are counted apart and every answer has one kind", () => {
    const source = "spec/evidence/cassettes/elevation/example.json#rows/1";
    const refused = { status: "restricted", evidence: "derived", source, derivedFrom: [source] };
    assert.deepEqual(countEvidence([
        { status: "supported", evidence: "observed" }, { status: "restricted", evidence: "observed" },
        { ...refused, rule: "disabled-module" }, { ...refused, rule: "refused-role" }, { ...refused, rule: "refused-role" },
        { status: "restricted", evidence: "documented" }, { status: "supported", evidence: "inferred" }, { status: "unknown", evidence: "none" },
        { ...refused, rule: "required-field" }, { ...refused, rule: "entry-policy" },
    ]), { observed: 2, derived: 5, derivedRuleA: 1, derivedRuleB: 2, derivedByRule: byRule(1, 2, 1, 1), documented: 1, inferred: 1, unknown: 1 });
    assert.throws(() => countEvidence([{ ...refused, rule: "guessed" }]), /unrecognized rule/);
    assert.throws(() => countEvidence([{ status: "supported", evidence: "derived", rule: "refused-role" }]), /derived.*restricted/);
    assert.throws(() => countEvidence([refused]), /unrecognized rule/);
    for (const derivedFrom of [[], undefined, [source, "missing"], ["run.json#rows/0"]]) {
        assert.throws(() => countEvidence([{ ...refused, rule: "disabled-module", derivedFrom }]), /anchor/);
    }
    assert.throws(() => countEvidence([{ status: "supported", evidence: "guessed" }]), /unrecognized evidence/);
});

test("only a derived refusal or an impossible locked entry may remain unmeasured", () => {
    const gap = (evidence, entity = {}) => ({ action: "timeEntries.updateForUser", role: "member", entity, evidence });
    const locked = gap("observed", { locked: true });
    const gaps = [gap("observed"), gap("inferred"), gap("documented"), gap("derived"), locked];
    const open = { lockTimeEntries: null, automaticLock: null };
    assert.deepEqual(splitGaps(gaps, open), { missing: gaps.slice(0, 3), derived: [gaps[3]], impossible: [locked] });
    for (const lock of [{ lockTimeEntries: "2026-12-01T00:00:00Z" }, { automaticLock: {} }]) {
        assert.deepEqual(splitGaps([locked], { ...open, ...lock }).missing, [locked]);
    }
    assert.deepEqual(splitGaps([locked], {}).missing, [locked]);
});

test("only a premise the settings rule out makes a question inapplicable", () => {
    const open = { kioskEnabled: false, lockTimeEntries: null, automaticLock: null };
    assert.equal(isInapplicable({ kiosk: true }, open), true);
    assert.equal(isInapplicable({ kiosk: false }, { ...open, kioskEnabled: true }), true);
    assert.equal(isInapplicable({ locked: true }, open), true);
    for (const entity of [{}, { kiosk: false }, { locked: false }]) assert.equal(isInapplicable(entity, open), false);
    assert.equal(isInapplicable({ locked: true }, { ...open, lockTimeEntries: "2026-12-01T00:00:00Z" }), false);
    assert.equal(isInapplicable({ locked: true }, { ...open, automaticLock: {} }), false);
    assert.equal(isInapplicable({ locked: true, kiosk: true }, {}), false);
});

test("a loss of observed answers stays visible when other evidence replaces it", () => {
    const cohort = (observed, refused, unknown) => ({ heldOut: { total: 10, rows: ["global", "euc1"].map((region) => ({
        region, plan: "TRIAL", observed, derivedByRule: byRule(0, refused), documented: 0, inferred: 0, unknown,
        inapplicableUnknown: 1, addressableUnknown: unknown - 1,
    })) } });
    const before = cohort(6, 1, 3), after = cohort(5, 3, 2);
    const { changes, losses } = observedChanges(before, after);
    assert.deepEqual(losses, changes);
    assert.deepEqual(losses[0], { cohort: "heldOut", region: "global", plan: "TRIAL", before: 6, after: 5 });
    assert.equal(losses.length, 2);
    assert.deepEqual(observedChanges(after, before).losses, []);
    assert.equal(observedChanges(after, before).changes.length, 2);
    assert.deepEqual(observedChanges(before, before), { changes: [], losses: [] });
    assert.deepEqual(coverageSummary(before, after), ["heldOut TRIAL of 10: observed 5 (-1), derived/disabled-module 0, " +
        "derived/refused-role 3, derived/required-field 0, derived/entry-policy 0, documented 0, inferred 0, unknown 2 (1 not applicable, 1 addressable)"]);
    assert.match(coverageSummary(before, before)[0], /observed 6 \(no change\)/);
});

test("an actor run is scored for its own role and an admin is paired with the owner", () => {
    const row = { case: "probe", plan: "TRIAL", region: "global", tokenType: "apiKey", settings: "base", entity: {},
        operationId: "getProjectById" };
    const run = (...rows) => ({ feature: "capabilities-validation", settings: { base: {} }, rows: [...rows, { case: "sweep-settings-check", observed: "settings-unchanged" }] });
    const supported = (action, { role }) => role === "owner" ? { status: "unknown" } : { status: "supported", evidence: "inferred" };
    const admin = run({ ...row, role: "owner", status: 200 }, { ...row, role: "admin", status: 200 });
    const result = scoreActorRun(admin, "admin", supported);
    assert.deepEqual([result.probes, result.predicted, result.inferred, result.errors, result.ownerPairs, result.ownerDifferences], [1, 1, 1, 0, 1, 0]);
    const refused = run({ ...row, role: "owner", status: 200 }, { ...row, role: "admin", status: 403 });
    const wrong = scoreActorRun(refused, "admin", supported);
    assert.deepEqual([wrong.errors, wrong.ownerDifferences], [1, 1]);
    assert.throws(() => scoreActorRun(run({ ...row, role: "admin", status: 200 }), "admin", supported), /unpaired/);
    assert.throws(() => scoreActorRun({ ...admin, rows: admin.rows.slice(0, 2) }, "admin", supported), /unfinished/);
    assert.throws(() => scoreActorRun(run({ ...row, role: "owner", status: 200 }), "admin", supported), /no measurements/);
    const lookup = actorLookup((_, context) => context);
    assert.deepEqual(lookup("projects.get", { role: "project_manager+team_manager", plan: "PRO" }), { roles: ["project_manager", "team_manager"], plan: "PRO" });
    assert.deepEqual(lookup("projects.get", { role: "admin" }), { role: "admin" });
});

test("actor coverage detects a missing target even when another request keeps the same total", () => {
    const row = { case: "probe", plan: "TRIAL", region: "global", tokenType: "apiKey", settings: "base",
        operationId: "getProjectById", status: 200, role: "admin" };
    const run = (archived) => ({ feature: "capabilities-validation", settings: { base: {} }, rows: [
        { ...row, case: "manager-settings-read", operationId: "getWorkspaceInfo", response: { workspaceSettings: { forceTags: true } } },
        ...[false, archived].flatMap(value => ["owner", "admin"].map(role => ({ ...row, role, entity: { archived: value } }))),
        { observed: "settings-unchanged" },
    ] });
    const lookup = () => ({ status: "supported", evidence: "inferred" });
    for (const archived of [true, false]) {
        const result = scoreActorRun(run(archived), "admin", lookup, undefined, run(true));
        assert.equal(result.unverified, archived ? 0 : 1);
        assert.equal(result.unverifiedActorPredictions, archived ? 0 : 1);
    }
});

test("validation retries preserve contrary outcomes and cover the same role and target", () => {
    const attempt = { case: "probe", role: "member", plan: "TRIAL", region: "global", tokenType: "apiKey",
        settings: "base", operationId: "getProjectById", entity: { archived: false }, status: 403 };
    const failed = { feature: "capabilities-validation-mismatch", rows: [attempt], settings: { base: {} } };
    const retry = { ...failed, feature: "capabilities-validation", rows: [{ ...attempt, status: 200 }] };
    const lookup = () => ({ status: "supported" });
    assert.throws(() => confirmRerun(failed, retry, lookup), /still contradicts/);
    const unconfirmed = { ...failed, rows: [{ ...attempt, case: "core-unconfirmed", status: 200 }] };
    confirmRerun(unconfirmed, retry, lookup);
    for (const change of [{ role: "owner" }, { entity: { archived: true } }]) {
        assert.throws(() => confirmRerun(unconfirmed, { ...retry, rows: [{ ...retry.rows[0], ...change }] }, lookup),
            /dropped a predicted target/);
    }
});

test("an interrupted first workspace read may gain a caller view and must still be replayed", () => {
    const feature = "capabilities-validation";
    const settings = { base: { onlyAdminsCreateTask: true } };
    const read = { case: "probe", role: "team_manager", plan: "TRIAL", region: "global", tokenType: "apiKey",
        settings: "base", operationId: "getWorkspaceInfo", entity: {} };
    const prior = { feature: feature + "-incomplete", settings, rows: [{ ...read, status: 429 }] };
    const success = { ...read, status: 200, response: { workspaceSettings: { onlyAdminsCreateTask: false } } };
    const retry = { feature, settings, rows: [success] };
    const lookup = () => ({ status: "supported" });
    confirmRerun(prior, retry, lookup);
    assert.throws(() => confirmRerun(prior, { ...retry, rows: [{ ...success, role: "owner" }] }, lookup),
        /dropped a predicted target/);
    const same = { ...success, response: { workspaceSettings: settings.base } };
    for (const [first, next] of [[same, success], [success, same], [same, undefined]]) {
        const failed = { ...prior, rows: [first, ...prior.rows] };
        assert.throws(() => confirmRerun(failed, { ...retry, rows: next ? [next] : [] }, lookup),
            /retry changed role settings/);
    }
});

test("a retry can replay an unannotated check through the caller view it actually captured", () => {
    const feature = "capabilities-validation";
    const settings = { base: { onlyAdminsCreateTask: true } };
    const caller = { role: "team_manager", plan: "TRIAL", region: "global", tokenType: "apiKey", settings: "base" };
    const post = { ...caller, case: "probe", operationId: "addTaskOnProject", entity: {}, status: 201 };
    const read = { ...caller, case: "probe", operationId: "getWorkspaceInfo", entity: {} };
    const prior = { feature: feature + "-incomplete", settings, rows: [post, { ...read, status: 503 }] };
    const retry = { feature, settings, rows: [
        { ...read, status: 200, response: { workspaceSettings: { onlyAdminsCreateTask: false } } },
        { ...post, entity: { teamManagerCreation: true } },
    ] };
    const lookup = (_, { entity }) => ({ status: entity.teamManagerCreation ? "unknown" : "supported" });
    confirmRerun(prior, retry, lookup);
    assert.throws(() => confirmRerun(prior, { ...retry, rows: retry.rows.slice(0, 1) }, lookup),
        /dropped a predicted target/);
});

test("a linked manager response before the creation control remains binding on retry", () => {
    const feature = "capabilities-validation";
    const profile = policy => ({ onlyAdminsCreateProject: true,
        entityCreationPermissions: { whoCanCreateProjectsAndClients: policy } });
    const caller = { role: "team_manager", plan: "TRIAL", region: "global", tokenType: "apiKey", settings: "base" };
    const read = { ...caller, case: "manager-settings-read", operationId: "getWorkspaceInfo", status: 200,
        response: { workspaceSettings: profile("ADMINS") } };
    const post = { ...caller, case: "probe", operationId: "createProject", method: "POST", status: 403,
        entity: { teamManagerCreation: false } };
    for (const [operationId, entity] of [
        ["getWorkspacesWorkspaceIdClientsClientId", { archived: false }],
        ["updateProjectTemplate", { archived: false, visibility: "public", managed: false, template: false }],
    ]) {
        const first = { ...caller, case: "probe", operationId, status: 200, entity: { ...entity, teamManagerCreation: false } };
        const prior = { feature: feature + "-incomplete", settings: { base: profile("ADMINS_AND_PROJECT_MANAGERS") },
            rows: [read, first] };
        const retry = { ...prior, feature, rows: [read, { ...first, status: 403, entity }, post] };
        const lookup = (_, { entity }) => ({ status: entity.teamManagerCreation === false ? "restricted" : "unknown" });
        assert.throws(() => confirmRerun(prior, retry, lookup), /still contradicts/);
        const interrupted = { ...prior, rows: [read, { ...first, status: 500 }] };
        confirmRerun(interrupted, retry, lookup);
        assert.throws(() => confirmRerun(interrupted, { ...retry, rows: [read, post] }, lookup), /dropped a predicted target/);
        const changed = { ...first, status: 403, entity: { ...entity, teamManagerCreation: true } };
        assert.throws(() => confirmRerun(interrupted, { ...retry, rows: [read, changed, post] }, lookup),
            /unconfirmed_required_fields/);
    }
});

test("an unexpected audit response cannot disappear behind a later confirmed 401", () => {
    const feature = "capabilities-validation";
    const actor = { role: "member", settings: "base", tokenType: "apiKey", region: "global", plan: "TRIAL" };
    const control = { ...actor, case: "audit-credential-control", operationId: "getWorkspaceInfo", status: 200 };
    const audit = { ...actor, case: "audit-attempt", operationId: "searchAuditLogs", entity: { subject: "self" } };
    const retry = { feature, settings: { base: {} }, rows: [control, {
        ...audit, case: "probe", status: 401, observed: "plan-feature-unavailable",
    }] };
    const lookup = () => ({ status: "restricted", reason: "plan_feature_unavailable",
        requiredPlan: "ENTERPRISE", evidence: "documented" });
    const prior = (status, suffix) => ({ ...retry, feature: feature + suffix, rows: [control, { ...audit, status }] });
    for (const status of [200, 204, 403]) {
        assert.throws(() => confirmRerun(prior(status, "-mismatch"), retry, lookup), /still contradicts/);
    }
    assert.throws(() => confirmRerun(prior(200, "-incomplete"), retry, lookup), /still contradicts/);
    confirmRerun(prior(503, "-incomplete"), retry, lookup);
});

function holdoutFile(label, second, feature = "capabilities-validation") {
    const recordedAt = new Date(Date.UTC(2026, 11, 14, 1, 0, second)).toISOString();
    const stamp = recordedAt.replace(/\D/g, "");
    return { cassette: `cassettes/capabilities-validation-${label}-${stamp}.json`, feature, recordedAt };
}

test("only known, correctly timed receipts from this primary can confirm a section or role", () => {
    const primary = holdoutFile("sweep-holdout-a", 3);
    const supplementary = ["sweep-holdout-a-manager-public", "sweep-holdout-a-reports",
        "sweep-holdout-a-field-number", "sweep-holdout-a-team-projects", "sweep-holdout-a-audit-identities"];
    const audit = "audit-holdout-a-project-manager";
    for (const label of [...supplementary, audit]) {
        for (const second of [1, 3]) {
            assert.throws(() => groups([holdoutFile(label, second), primary]), /stale held-out supplement/);
        }
    }
    for (const label of ["sweep-holdout-a-bogus", "sweep-holdout-a-manager-private", "audit-holdout-a",
        "audit-holdout-a-project-owner", "audit-holdout-a-owner-backup"]) {
        assert.throws(() => groups([primary, holdoutFile(label, 5)]), /unknown held-out section/);
    }
    assert.throws(() => groups([primary, { ...holdoutFile(audit, 1), recordedAt: holdoutFile(audit, 5).recordedAt }]),
        /wrong held-out timestamp/);
    const interrupted = holdoutFile("sweep-holdout-a", 1, primary.feature + "-incomplete");
    const mismatch = holdoutFile(supplementary[0], 2, primary.feature + "-mismatch");
    const successes = supplementary.map((section, i) => holdoutFile(section, i + 4));
    const confirmed = holdoutFile(audit, 10);
    const [[, group]] = groups([confirmed, ...successes, primary, mismatch, interrupted],
        () => ({ rows: [{ case: "probe" }] }));
    assert.deepEqual(group, {
        primary: [primary.cassette], audits: [confirmed.cassette], supplements: successes.map(row => row.cassette),
        disagreements: [mismatch.cassette], interrupted: [interrupted.cassette],
    });
});

test("an interruption after a refusal still requires a replay, unlike a setup-only interruption", () => {
    const feature = "capabilities-validation";
    const labelName = "sweep-holdout-b";
    const action = { case: "probe", role: "owner", plan: "TRIAL", region: "global", tokenType: "apiKey",
        settings: "base", operationId: "getProjectById", entity: { archived: false } };
    const attempt = { feature: feature + "-incomplete", settings: { base: {} }, rows: [{ ...action, status: 403 }] };
    const retry = { ...attempt, feature, rows: [{ ...action, status: 200 }] };
    const captures = [{ ...attempt, rows: [{ case: "workspace" }] }, attempt, retry];
    const runs = captures.map((run, index) => holdoutFile(labelName, index + 1, run.feature));
    const files = new Map(runs.map(({ cassette }, index) => [cassette, captures[index]]));
    const [[label, group]] = groups(runs, (filename) => files.get(filename));
    assert.equal(label, "b");
    assert.deepEqual(group.primary, [runs[2].cassette]);
    assert.deepEqual(group.interrupted, [runs[1].cassette]);
    assert.throws(() => confirmRerun(attempt, retry, () => ({ status: "supported" })), /still contradicts/);
});

test("a late 500 needs a fresh receipt for just that part, without losing other required sections", () => {
    const settings = { expensesEnabled: true, timeTrackingMode: "DEFAULT", lockTimeEntries: null, automaticLock: null };
    const receipt = (name, second, suffix = "") => holdoutFile("sweep-holdout-a" + (name && "-" + name), second,
        "capabilities-validation" + suffix);
    const completed = [receipt("", 1), receipt("core-entries", 2), receipt("finance", 3), receipt("administration", 4),
        receipt("fields", 5), receipt("hooks", 6), receipt("reports", 7)];
    const failed = receipt("managed", 8, "-incomplete");
    const load = () => ({ rows: [{ case: "managed-attempt", entity: { managedUser: true }, status: 500 }] });
    const get = (...extra) => groups([...completed, failed, ...extra], load)[0][1];
    const partial = get();
    assert.deepEqual(partial.interrupted, [failed.cassette]);
    assert.throws(() => completedHoldoutParts("a", partial.supplements, settings), /missing held-out parts/);
    const retry = receipt("managed", 9);
    const full = get(retry);
    assert.deepEqual(full.interrupted, [failed.cassette]);
    assert.deepEqual([...completedHoldoutParts("a", full.supplements, settings)],
        [...completed.slice(1, 6), retry].map(row => row.cassette));
    for (const name of ["finance", "administration"]) {
        const missing = full.supplements.filter(file => !file.includes("-" + name + "-"));
        assert.throws(() => completedHoldoutParts("a", missing, settings), /missing held-out parts/);
        assert.throws(() => completedHoldoutParts("a", get(retry, receipt(name, 10)).supplements, settings),
            /duplicate held-out part/);
    }
    assert.throws(() => get(retry, receipt("domains", 10)), /unknown held-out section/);
    assert.throws(() => completedHoldoutParts("b", full.supplements, settings), /wrong held-out profile/);
    for (const disabled of [{ lockTimeEntries: "2026-12-01" }, { automaticLock: true }, { expensesEnabled: false },
        { timeTrackingMode: "STOPWATCH_ONLY" }]) {
        assert.equal(completedHoldoutParts("a", partial.supplements, { ...settings, ...disabled }).size, 5);
        assert.throws(() => completedHoldoutParts("a", full.supplements, { ...settings, ...disabled }),
            /unexpected or duplicate held-out part/);
    }
});

test("a report interruption before cleanup preserves earlier refusals and requires a confirmed replay", () => {
    const feature = "capabilities-validation";
    const label = "sweep-holdout-a-reports";
    const action = { case: "measure-attempt", role: "owner", plan: "TRIAL", region: "global", tokenType: "apiKey",
        operationId: "generateSummaryReport", settings: "base", status: 403,
        entity: { subject: "self", measure: "HIDE_AMOUNT", visibility: "public" } };
    const prior = { feature: feature + "-incomplete", settings: { base: {} }, rows: [action] };
    const retry = { ...prior, feature, rows: [{ ...action, case: "probe", status: 200 }] };
    const captures = [{ ...prior, rows: [{ case: "entry-rates", entity: { subject: "self" } },
        { case: "changes-control", entity: {} }, { case: "billable-fixture" }] }, prior, retry];
    const runs = captures.map((run, index) => holdoutFile(label, index + 1, run.feature));
    const files = new Map(runs.map(({ cassette }, index) => [cassette, captures[index]]));
    const [[, group]] = groups(runs, (path) => files.get(path));
    assert.deepEqual(group.interrupted, [runs[1].cassette]);
    const lookup = () => ({ status: "supported" });
    assert.throws(() => confirmRerun(prior, retry, lookup), /still contradicts/);
    const interrupted = { ...prior, rows: [{ ...action, status: 429 }] };
    confirmRerun(interrupted, retry, lookup);
    for (const change of [{ case: "measure-attempt" }, { entity: { ...action.entity, measure: "COST" } }]) {
        assert.throws(() => confirmRerun(interrupted, { ...retry, rows: [{ ...retry.rows[0], ...change }] }, lookup),
            /dropped a predicted target/);
    }
});

test("pending manager writes cannot hide a role-only or caller-only contradiction", () => {
    const feature = "capabilities-validation";
    const actor = { role: "team_manager", plan: "TRIAL", region: "global", tokenType: "apiKey", settings: "base" };
    const read = { ...actor, case: "manager-settings-read", operationId: "getWorkspaceInfo", status: 200,
        response: { workspaceSettings: { onlyAdminsSeeAllTimeEntries: false } } };
    const action = { ...actor, case: "profile-field-attempt", operationId: "updateUserCustomFieldValue", status: 201,
        entity: { subject: "other", onlyAdminCanEdit: false, managerEntryVisibility: "all" } };
    const prior = { feature: feature + "-incomplete", settings: { base: { onlyAdminsSeeAllTimeEntries: true } },
        rows: [read, action] };
    const retry = { ...prior, feature, rows: [read, { ...action, case: "probe", status: 403 }] };
    const unknown = { status: "unknown" };
    const roleOnly = (_, { entity }) => entity.subject ? unknown : { status: "restricted", evidence: "inferred" };
    const callerOnly = (_, { entity, settings }) => settings.onlyAdminsSeeAllTimeEntries || entity.managerEntryVisibility
        ? unknown : { status: "restricted" };
    for (const lookup of [roleOnly, callerOnly]) {
        assert.throws(() => confirmRerun(prior, retry, lookup), /still contradicts/);
        const failed = { ...prior, rows: [read, { ...action, status: null }] };
        confirmRerun(failed, retry, lookup);
        assert.throws(() => confirmRerun(failed, { ...retry, rows: [read] }, lookup), /dropped a predicted target/);
    }
});

test("an unfinished required-field control must be repeated with its public manual-entry facts", () => {
    const feature = "capabilities-validation";
    const action = { case: "field-attempt", role: "member", plan: "TRIAL", region: "global", tokenType: "apiKey",
        settings: "base", status: 400, observed: "required-description", operationId: "postWorkspacesWorkspaceIdTimeEntries",
        entity: { subject: "self", project: true, description: false },
        request: { body: { start: "2026-12-01T00:00:00Z", projectId: "1".repeat(24) } } };
    const prior = { feature: feature + "-incomplete", settings: { base: { forceDescription: true } }, rows: [action] };
    const completed = { ...action, case: "probe", entity: { ...action.entity, mode: "manual", visibility: "public" } };
    const retry = { ...prior, feature, rows: [completed] };
    const lookup = (status) => (_, { entity }) => ({
        status: entity.mode === "manual" && entity.visibility === "public" ? status : "unknown",
    });
    assert.throws(() => confirmRerun(prior, retry, lookup("supported")), /still contradicts/);
    confirmRerun(prior, retry, lookup("restricted"));
    assert.throws(() => confirmRerun(prior, { ...retry, rows: [{ ...completed, entity: action.entity }] }, lookup("restricted")),
        /dropped a predicted target/);
});

test("repeated fixtures do not inflate coverage or substitute for an untested role or target", () => {
    const action = "timeEntries.get";
    const data = {
        actions: [action, "auditLogReport.search", "files.uploadImage"],
        rows: [
            [action, "member", 0, { subject: "other", approved: false }],
            [action, "member", 1, { approved: false, subject: "other" }],
            [action, "member", 1, { approved: true, subject: "other" }],
            [action, "owner", 0, { approved: false, subject: "other" }],
            [action, "admin", 0, { approved: false, subject: "other" }],
        ],
    };
    const panel = questions(data, ["member", "owner"]);
    assert.equal(panel.size, 9);
    const measured = new Set([
        questionKey(action, "member", { approved: false, subject: "other" }),
        questionKey("auditLogReport.search", "owner", { subject: "self" }),
    ]);
    const gaps = uncovered(panel, { plan: "PRO" }, measured, (name, { role, plan, entity }) => {
        assert.equal(plan, "PRO");
        if (name === "auditLogReport.search") return { status: "restricted", source: "documented", evidence: "documented" };
        if (!entity.subject) return { status: "unknown" };
        return { status: role === "owner" ? "supported" : "restricted", source: "observed", evidence: "observed" };
    });
    assert.deepEqual(gaps, [
        { action: "auditLogReport.search", role: "member", entity: { subject: "self" }, source: "documented", evidence: "documented" },
        { action, role: "member", entity: { approved: true, subject: "other" }, source: "observed", evidence: "observed" },
        { action, role: "owner", entity: { approved: false, subject: "other" }, source: "observed", evidence: "observed" },
    ]);
});

test("a catalog-only action has no setting comparisons and remains visible in the report", () => {
    const data = {
        actions: ["projects.create", "files.uploadImage"],
        rows: [["projects.create", "owner"], ["projects.create", "member"], ["files.uploadImage", "admin"]],
        settings: {
            settings: ["forceTasks", "onlyAdminsCreateProject", "multiFactorEnabled"],
            actions: {
                "projects.create": { relevant: { onlyAdminsCreateProject: {} }, irrelevant: { forceTasks: {} },
                    untested: ["multiFactorEnabled"] },
            },
        },
    };
    const result = settingCoverage(data);
    assert.deepEqual(result.withoutCurrentEvidence, ["files.uploadImage"]);
    assert.equal(result.comparisons, 3);
    assert.deepEqual(result.counts, { relevant: 1, irrelevant: 1, untested: 1 });
    data.settings.actions["projects.create"].untested = [];
    assert.throws(() => settingCoverage(data), /incomplete setting multiFactorEnabled/);
});
