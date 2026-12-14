import assert from "node:assert/strict";
import test from "node:test";

import { completedHoldoutParts, confirmRerun, groups, settingCoverage } from "./capability-coverage.mjs";
import { withCoverage } from "./lib/capability-coverage-docs.mjs";
import { questionKey, questions, uncovered } from "./lib/capability-panel.mjs";

test("the published comparison separates baseline, profile and live request denominators", () => {
    const original = { profiles: 2, total: 6, rows: [{ plan: "TRIAL", region: "global", before: 6, after: 6 }] };
    const report = {
        coverage: {
            original,
            recorded: { profiles: 3, total: 36, rows: [{ plan: "TRIAL", region: "global", before: 6, after: 18 }] },
            heldOut: { profiles: 1, total: 12, rows: [{ plan: "TRIAL", region: "global", before: 0, after: 3 }] },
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
            callerOnly: 1, priorRequests: 19, predicted: 4, distinctPredictions: 3, supported: 1, restricted: 3, errors: 0, actorChecks: 2 }],
    };
    const guide = "Intro\n<!-- capability-coverage:start -->\nold\n<!-- capability-coverage:end -->\nNext";
    const updated = withCoverage(guide, report);
    assert.ok(updated.startsWith("Intro\n") && updated.endsWith("\nNext"));
    assert.ok(updated.includes("6 (100.00%) | 6 (100.00%) | 6 (16.67%) | 18 (50.00%) | 0 (0.00%) | 3 (25.00%)"));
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
    // Neither a later read nor its agreement with the owner can replace an
    // earlier successful read for a different view.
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
        ],
    };
    const panel = questions(data, ["member", "owner"]);
    // Six catalog questions plus three distinct entry questions.
    assert.equal(panel.size, 9);
    const measured = new Set([
        questionKey(action, "member", { approved: false, subject: "other" }),
        questionKey("auditLogReport.search", "owner", { subject: "self" }),
    ]);
    const gaps = uncovered(panel, { plan: "PRO" }, measured, (name, { role, plan, entity }) => {
        assert.equal(plan, "PRO");
        if (name === "auditLogReport.search") return { status: "restricted", source: "documented" };
        if (!entity.subject) return { status: "unknown" };
        return { status: role === "owner" ? "supported" : "restricted", source: "observed" };
    });
    assert.deepEqual(gaps, [
        { action: "auditLogReport.search", role: "member", entity: { subject: "self" }, source: "documented" },
        { action, role: "member", entity: { approved: true, subject: "other" }, source: "observed" },
        { action, role: "owner", entity: { approved: false, subject: "other" }, source: "observed" },
    ]);
});

test("a catalog-only action has no setting comparisons and remains visible in the report", () => {
    const data = {
        actions: ["projects.create", "files.uploadImage"],
        rows: [["projects.create", "owner"], ["projects.create", "member"]],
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
