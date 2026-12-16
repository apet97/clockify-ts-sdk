import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compileCapabilities, roles } from "./generate-capabilities.mjs";

const read = (file) => JSON.parse(readFileSync(new URL("../" + file, import.meta.url)));
const { operations } = read("spec/surface/operation-parity.json");
const matrix = { plan: "TRIAL", profiles: {}, rows: [] };
const baseline = { expensesEnabled: true, forceDescription: false, weekStart: "SUNDAY" };
const off = { ...baseline, expensesEnabled: false };
const compile = (...captures) => compileCapabilities({ operations, matrix, captures });
const lookup = (...captures) => compile(...captures).settings.actions["projects.list"];

function run(label, settings, change = () => ({}), feature = "capabilities") {
    const rows = roles.map((role) => ({
        case: "probe", plan: "TRIAL", tokenType: "apiKey", region: "global", settings: "context", role,
        operationId: "getWorkspaceProjects", path: "/workspaces/{workspaceId}/projects", method: "GET",
        request: { query: { archived: "false" } }, entity: {}, status: role === "member" ? 403 : 200,
        ...change(role),
    }));
    return { cassette: "spec/evidence/cassettes/elevation/capabilities-sweep-" + label + ".json",
        run: { feature, settings: { context: settings }, rows } };
}

test("a switch needs a controlled comparison for all four roles, including unchanged refusals", () => {
    const left = run("control", baseline);
    const right = run("expenses", off);
    const proof = lookup(left, right);
    assert.deepEqual(proof.untested, ["forceDescription", "weekStart"]);
    assert.deepEqual(proof.relevant, {});
    assert.deepEqual(Object.keys(proof.irrelevant.expensesEnabled).sort(), [...roles].sort());
    assert.deepEqual(proof.irrelevant.expensesEnabled.member, [[0, 3], [1, 3]]);
    right.run.rows.pop();
    assert.ok(lookup(left, right).untested.includes("expensesEnabled"));
});

test("a page permission comparison cannot prove that hiding another page is harmless", () => {
    const visible = run("visible", { ...baseline, adminOnlyPages: [] });
    const reports = run("reports", { ...baseline, adminOnlyPages: ["REPORTS"] });
    const hideProjects = run("projects", { ...baseline, adminOnlyPages: ["PROJECT", "REPORTS"] },
        (role) => role === "project_manager" ? { status: 403 } : {});
    const proof = lookup(visible, reports, hideProjects);
    assert.ok(proof.irrelevant["adminOnlyPages.REPORTS"]);
    assert.equal(proof.relevant["adminOnlyPages.PROJECT"].role, "project_manager");
    assert.ok(proof.untested.includes("adminOnlyPages.TEAM"));
});

test("repeating a public query with another filter preserves both independent setting comparisons", () => {
    const archived = () => ({ request: { query: { archived: "true" } } });
    const initial = run("original", baseline);
    const repeat = run("repeat", baseline, archived);
    const expenses = run("expenses", off);
    const description = run("description", { ...baseline, forceDescription: true }, archived);
    const data = compile(initial, repeat, expenses, description);
    const proof = data.settings.actions["projects.list"];
    assert.deepEqual(Object.keys(proof.irrelevant).sort(), ["expensesEnabled", "forceDescription"]);
    assert.equal(data.rows.length, roles.length * 3);
    assert.equal(data.sources[data.rows[0][5]], initial.cassette);
    assert.equal(data.settings.sources[proof.irrelevant.expensesEnabled.member[0][0]], initial.cassette);
    assert.equal(data.settings.sources[proof.irrelevant.forceDescription.member[0][0]], repeat.cassette);
});

test("a later controlled sweep supplies the citation without replacing the original observation", () => {
    const original = run("inventory", baseline);
    original.cassette = original.cassette.replace("sweep-", "");
    const control = run("control", baseline);
    const changed = run("expenses", off);
    const data = compile(original, changed, control);
    const proof = data.settings.actions["projects.list"].irrelevant.expensesEnabled;
    assert.equal(data.sources[data.rows[0][5]], original.cassette);
    for (const role of roles) {
        assert.deepEqual(proof[role].map(([id]) => data.settings.sources[id]), [control.cassette, changed.cassette]);
    }
});

test("a switch in one recording keeps its own before and after even with older controls", () => {
    const original = run("original", baseline);
    const repeated = run("repeat", baseline);
    repeated.run.settings.changed = off;
    repeated.run.rows.push(...repeated.run.rows.map((row) => ({ ...row, settings: "changed",
        status: row.role === "member" ? 200 : row.status })));
    const data = compile(original, repeated);
    const pair = data.settings.actions["projects.list"].relevant.expensesEnabled;
    assert.equal(pair.role, "member");
    assert.deepEqual(pair.rows.map(([id, i]) => [data.settings.sources[id], repeated.run.rows[i].status]),
        [[repeated.cassette, 403], [repeated.cassette, 200]]);
});

function entryReads(label, settings, id, fields = {}) {
    const root = "/workspaces/" + "1".padStart(24, "0") + "/time-entries";
    const check = run(label, settings, (role) => ({
        entity: { subject: role === "owner" ? "self" : "other", project: true, locked: false, approved: false },
        operationId: "getWorkspacesWorkspaceIdTimeEntriesTimeEntryId",
        path: "/workspaces/{workspaceId}/time-entries/{timeEntryId}", request: { path: root + "/" + id, query: {} },
    }));
    const body = { description: "seed", projectId: "2".padStart(24, "0"), billable: false, ...fields };
    check.run.rows.unshift({ ...check.run.rows[0], case: "setup", operationId: "postWorkspacesWorkspaceIdTimeEntries",
        method: "POST", path: "/workspaces/{workspaceId}/time-entries", request: { path: root, body },
        status: 201, response: { id, ...body, timeInterval: { end: "2026-12-01T12:00:00Z" } } });
    return check;
}

test("entry reads require comparable targets, even with the same URL shape and public entity", () => {
    const id = "3".padStart(24, "0");
    const left = entryReads("original", baseline, id);
    const matching = entryReads("matched", off, "4".padStart(24, "0"));
    for (const fields of [{ taskId: "5".padStart(24, "0") }, { tagIds: ["6".padStart(24, "0")] }, { billable: true }]) {
        const changed = entryReads("changed", off, id, fields);
        assert.ok(compile(left, changed).settings.actions["timeEntries.get"].untested.includes("expensesEnabled"));
        const data = compile(left, changed, matching);
        const pair = data.settings.actions["timeEntries.get"].irrelevant.expensesEnabled.member;
        assert.deepEqual(pair.map(([i]) => data.settings.sources[i]), [left.cassette, matching.cassette]);
        changed.run.rows.at(-1).status = 200;
        assert.ok(compile(left, changed).settings.actions["timeEntries.get"].untested.includes("expensesEnabled"));
    }
});

test("a later receipt cannot establish the target that an earlier read used", () => {
    const left = entryReads("before", baseline, "3".padStart(24, "0"));
    const right = entryReads("after", off, "4".padStart(24, "0"));
    right.run.rows.push(right.run.rows.shift());
    assert.ok(compile(left, right).settings.actions["timeEntries.get"].untested.includes("expensesEnabled"));
});

test("an inherited billable task and a nonbillable task do not control for the workspace switch", () => {
    const project = "2".padStart(24, "0"), id = "3".padStart(24, "0");
    const root = "/workspaces/" + "1".padStart(24, "0") + "/projects/" + project + "/tasks";
    function tasks(label, settings, billable) {
        const capture = run(label, settings, () => ({
            operationId: "getTaskById", path: "/workspaces/{workspaceId}/projects/{projectId}/tasks/{taskId}",
            request: { path: root + "/" + id, query: {} }, entity: { archived: false, taskStatus: "ACTIVE" },
        }));
        capture.run.rows.unshift({ ...capture.run.rows[0], case: "setup", operationId: "addTaskOnProject", method: "POST",
            path: "/workspaces/{workspaceId}/projects/{projectId}/tasks", request: { path: root, body: { name: "new" } },
            status: 201, response: { id, billable, projectId: project, status: "ACTIVE" } });
        return capture;
    }
    const initial = tasks("initial", baseline, true);
    const changed = tasks("other", off, false);
    assert.ok(compile(initial, changed).settings.actions["tasks.get"].untested.includes("expensesEnabled"));
    const matched = tasks("matched", off, true);
    assert.ok(compile(initial, matched).settings.actions["tasks.get"].irrelevant.expensesEnabled);
    matched.run.rows[0].role = "member";
    assert.ok(compile(initial, matched).settings.actions["tasks.get"].untested.includes("expensesEnabled"));
});

test("one controlled counterexample overrides four-role agreement on another target", () => {
    const left = run("control", baseline);
    const right = run("expenses", off);
    for (const capture of [left, right]) {
        capture.run.rows.push({ ...capture.run.rows[3], entity: { archived: true },
            request: { query: { archived: "true" } }, status: capture === right ? 200 : 403 });
    }
    const proof = lookup(left, right);
    assert.deepEqual(proof.relevant.expensesEnabled, { role: "member", rows: [[0, 4], [1, 4]] });
    assert.equal(proof.irrelevant.expensesEnabled, undefined);
    assert.ok(!proof.untested.includes("expensesEnabled"));
});

test("different quantities, roles, requests, credentials or targets cannot prove irrelevance", () => {
    const left = run("control", baseline);
    for (const [i, change] of [
        { status: 400, code: 501 }, { case: "core-unconfirmed" }, { role: "owner" },
        { request: { query: { archived: "true" } } }, { tokenType: "addonToken" }, { entity: { archived: false } },
        { plan: "ENTERPRISE" },
    ].entries()) {
        const right = run("other-" + i, off, (role) => role === "member" ? change : {});
        assert.ok(lookup(left, right).untested.includes("expensesEnabled"), JSON.stringify(change));
    }
    const changed = run("two", { ...off, weekStart: "MONDAY" });
    assert.deepEqual(lookup(left, changed).irrelevant, {});
});

test("two partial four-role controls cannot be pooled across different weeks", () => {
    const omit = (who) => (role) => role === who ? { case: "setup" } : {};
    const result = lookup(run("a", baseline), run("b", off, omit("owner")),
        run("c", { ...baseline, weekStart: "MONDAY" }), run("d", { ...off, weekStart: "MONDAY" }, omit("member")));
    assert.ok(result.untested.includes("expensesEnabled"));
});

test("contradictions and held-out captures never create setting permissions", () => {
    const left = run("control", baseline);
    const right = run("expenses", off);
    const validation = run("validation", off, () => ({ status: 403 }), "capabilities-validation");
    const incomplete = run("failed", off, () => ({}), "capabilities-incomplete");
    assert.deepEqual(compile(left, validation, incomplete), compile(left));
    const conflict = run("conflict", baseline, () => ({ status: 200 }));
    const result = compile(left, right, conflict);
    assert.ok(result.settings.actions["projects.list"].untested.includes("expensesEnabled"));
    assert.equal(result.rows.filter((row) => row[1] === "member").length, 1);
});

test("a mirrored workspace switch is controlled only while sibling fields stay fixed", () => {
    const a = { ...baseline, timeApprovalEnabled: true,
        approvalSettings: { approvalEnabled: true, approvalPeriod: "WEEKLY", approvalRoles: ["ADMIN", "TEAM_MANAGER"] } };
    const b = { ...baseline, timeApprovalEnabled: false,
        approvalSettings: { approvalEnabled: false, approvalPeriod: "WEEKLY", approvalRoles: ["TEAM_MANAGER", "ADMIN"] } };
    const proof = lookup(run("a", a), run("b", b));
    assert.deepEqual(Object.keys(proof.irrelevant).sort(), ["approvalSettings.approvalEnabled", "timeApprovalEnabled"]);
    assert.ok(proof.untested.includes("approvalSettings.approvalPeriod"));
    assert.ok(proof.untested.includes("approvalSettings.approvalRoles"));
    b.approvalSettings.approvalPeriod = "MONTHLY";
    assert.deepEqual(lookup(run("a", a), run("b", b)).irrelevant, {});
});

test("when a 200 stop saves a different interval, the setting matters without granting an exact write", () => {
    function stop(name, index) {
        const cassette = "spec/evidence/cassettes/elevation/capabilities-sweep-" + name + ".json";
        const run = read(cassette);
        run.rows = run.rows.slice(index - 2, index + 1);
        assert.equal(run.rows[2].status, 200);
        return { cassette, run };
    }
    const full = stop("full-baseline-20261214001756817", 426);
    const compact = stop("compact-duration-core-20261214073807902", 427);
    const action = "timeEntries.updateForUser";
    const result = compile(full, compact);
    const proof = result.settings.actions[action];
    assert.deepEqual(Object.keys(proof.relevant).sort(), ["durationFormat", "trackTimeDownToSecond"]);
    assert.deepEqual(result.rows.filter(([name]) => name === action).map(row =>
        result.profiles[row[2]].settings.durationFormat), ["FULL"]);
    const changed = structuredClone(compact);
    const request = changed.run.rows[2].request;
    request.body.end = new Date(Date.parse(request.body.end) + 5000).toISOString();
    assert.ok(compile(full, changed).settings.actions[action].untested.includes("durationFormat"));
    compact.run.rows[1].response[0].id = "000000000000000000999999";
    assert.ok(compile(full, compact).settings.actions[action].untested.includes("durationFormat"));
});

test("only complete empty checks of this same running timer can precede a confirmed stop", () => {
    const cassette = "spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json";
    const record = read(cassette);
    const [start, check, stop] = record.rows.slice(424, 427);
    const pending = { ...check, case: "core-timer-pending", response: [] };
    const confirmed = (...intermediate) => compile({ cassette,
        run: { ...record, rows: [start, ...intermediate, check, stop] },
    }).rows.some(([action]) => action === "timeEntries.updateForUser");
    assert.equal(confirmed(pending, pending), true);
    for (const change of [{ response: check.response }, { lastPage: false }, { role: "other" },
        { request: { ...check.request, path: check.request.path + "/other" } }]) {
        assert.equal(confirmed({ ...pending, ...change }), false);
    }
    assert.equal(confirmed(pending, pending, pending), false);
});

test("a compact duration control isolates the seconds flag but supplies no decimal comparison", () => {
    const full = { ...baseline, durationFormat: "FULL", trackTimeDownToSecond: true, decimalFormat: false };
    const compact = { ...full, durationFormat: "COMPACT", trackTimeDownToSecond: false };
    const proof = lookup(run("full", full), run("compact", compact));
    assert.deepEqual(Object.keys(proof.irrelevant).sort(), ["durationFormat", "trackTimeDownToSecond"]);
    assert.ok(proof.untested.includes("decimalFormat"));
    assert.deepEqual(lookup(run("full", full), run("ambiguous", { ...compact, weekStart: "MONDAY" })).irrelevant, {});
    assert.deepEqual(lookup(run("full", full), run("partial", { ...compact, durationFormat: "DECIMAL" })).irrelevant, {});
    const decimal = { ...full, durationFormat: "DECIMAL", decimalFormat: true };
    const decimalProof = lookup(run("full", full), run("decimal", decimal));
    assert.deepEqual(Object.keys(decimalProof.irrelevant).sort(), ["decimalFormat", "durationFormat"]);
    assert.ok(decimalProof.untested.includes("trackTimeDownToSecond"));
    assert.deepEqual(lookup(run("compact", compact), run("decimal", decimal)).irrelevant, {});
});

test("the generated index resolves every role pair to a registered observation outside validation", () => {
    const table = read("spec/evidence/capability-settings.json");
    const ledger = new Set(read("spec/evidence/live-probe-ledger.json").elevation.runs.map((entry) => entry.cassette));
    const sources = table.sources.map((source) => {
        assert.ok(ledger.has(source), source);
        assert.doesNotMatch(source, /capabilities-validation-|measures-subjects-verify-/);
        const run = read(source);
        assert.ok(["capabilities", "reports", "testkit"].includes(run.feature));
        return run;
    });
    assert.equal(Object.keys(table.actions).length, operations.length);
    for (const { operationId, sdk } of operations) {
        const action = sdk.slice("client.".length);
        const { relevant, irrelevant, untested } = table.actions[action];
        assert.deepEqual([...Object.keys(relevant), ...Object.keys(irrelevant), ...untested].sort(), table.settings, action);
        function check(setting, role, pair, control) {
            assert.equal(pair.length, 2);
            const values = pair.map(([source, index]) => {
                const run = sources[source];
                const row = run.rows[index];
                assert.equal(row.role, role, action);
                assert.equal(row.operationId, operationId, action);
                const settings = run.settings[row.settings];
                if (setting.startsWith("adminOnlyPages.")) {
                    assert.ok(Array.isArray(settings.adminOnlyPages));
                    return settings.adminOnlyPages.includes(setting.split(".")[1]);
                }
                const value = setting.split(".").reduce((value, key) => value[key], settings);
                assert.notEqual(value, undefined, action + " " + setting);
                return value;
            });
            if (control !== "cutoff") return assert.notDeepEqual(values[0], values[1], action + " " + setting);
            assert.deepEqual(values[0], values[1], action + " " + setting);
            assert.deepEqual(pair.map(([source, index]) => sources[source].rows[index].entity.locked), [true, false], action);
        }
        for (const [setting, proof] of Object.entries(irrelevant)) {
            assert.deepEqual(Object.keys(proof).sort(), [...roles].sort());
            for (const role of roles) check(setting, role, proof[role]);
        }
        for (const [setting, proof] of Object.entries(relevant)) check(setting, proof.role, proof.rows, proof.control);
    }
    assert.deepEqual(table.excluded.responses.map((row) => row.role).sort(), [...roles].sort());
    for (const { source, role } of table.excluded.responses) {
        const [file, index] = source.split("#rows/");
        assert.ok(ledger.has(file));
        const row = read(file).rows[Number(index)];
        assert.equal(row.role, role);
        assert.equal(row.operationId, "searchAuditLogs");
        assert.equal(row.status, 401);
    }
});

test("individually matching controls never erase a recorded multi-switch interaction", () => {
    const a = { forceProjects: false, forceDescription: false, forceTags: false };
    const individual = Object.keys(a).map((key) => run(key, { ...a, [key]: true }));
    const control = run("base", a);
    const alone = lookup(control, ...individual);
    assert.equal(Object.keys(alone.irrelevant).length, 3);
    const together = run("combined", { forceProjects: true, forceDescription: true, forceTags: true },
        (role) => role === "member" ? { status: 200 } : {});
    const interaction = lookup(control, ...individual, together);
    assert.deepEqual(interaction.irrelevant, {});
    assert.deepEqual(interaction.relevant, {});
    assert.deepEqual(interaction.untested, Object.keys(a).sort());
});

test("an otherwise empty recording can establish a limit without supplying an answer", () => {
    const settings = { forceProjects: false, forceDescription: false, forceTags: false };
    const control = run("base", settings);
    const flips = Object.keys(settings).map((key) => run(key, { ...settings, [key]: true }));
    const hidden = run("hidden", { forceProjects: true, forceDescription: true, forceTags: true });
    hidden.run.rows = [{ ...hidden.run.rows[0], case: "core-unconfirmed", observed: "fixture-not-visible" }];
    const data = compile(control, ...flips, hidden);
    assert.equal(data.profiles.length, 4);
    assert.deepEqual(data.settings.actions["projects.list"].untested, Object.keys(settings).sort());
    assert.equal(data.sources.includes(hidden.cassette), false);
    hidden.run.settings = flips[0].run.settings;
    const repeated = compile(control, ...flips, hidden);
    assert.equal(repeated.rows.filter((row) => row[1] === "owner").length, 3);
    assert.ok(repeated.settings.actions["projects.list"].untested.includes("forceProjects"));
});

test("newly recorded settings do not erase earlier pairs or fill gaps between projections", () => {
    const current = { ...baseline, activeBillableHours: true };
    const prior = lookup(run("old", baseline), run("old-off", off), run("new", current));
    assert.ok(prior.irrelevant.expensesEnabled);
    assert.ok(prior.untested.includes("activeBillableHours"));
    const mixed = lookup(run("old", baseline), run("new-off", { ...off, activeBillableHours: true }));
    assert.deepEqual(mixed.irrelevant, {});
    assert.deepEqual(mixed.relevant, {});
    const compared = lookup(run("old", baseline), run("new", current),
        run("new-unbilled", { ...current, activeBillableHours: false }));
    assert.ok(compared.irrelevant.activeBillableHours);
    const full = run("complete", current);
    const disabled = run("complete-off", { ...current, expensesEnabled: false });
    const repeated = compile(run("old", baseline), run("old-off", off), full, disabled);
    const proof = repeated.settings.actions["projects.list"].irrelevant.expensesEnabled;
    for (const pair of Object.values(proof)) {
        assert.deepEqual(pair.map(([i]) => repeated.settings.sources[i]), [full.cassette, disabled.cassette]);
    }
});

test("simultaneous nested policy edits do not establish the effect of either control", () => {
    const previous = { entityCreationPermissions: { whoCanCreateTasks: "ADMINS", whoCanCreateTags: "ADMINS" } };
    const next = { entityCreationPermissions: { whoCanCreateTasks: "ADMINS_AND_PROJECT_MANAGERS",
        whoCanCreateTags: "ADMINS_AND_PROJECT_MANAGERS" } };
    const result = lookup(run("admins", previous), run("managers", next));
    assert.deepEqual(result.irrelevant, {});
    assert.deepEqual(result.untested, ["entityCreationPermissions.whoCanCreateTags", "entityCreationPermissions.whoCanCreateTasks"]);
});

test("changing the assignment viewer permission is distinct from disabling scheduling", () => {
    const a = { ...baseline, schedulingEnabled: true,
        schedulingSettings: { enabled: true, everyoneCanSeeAllAssignments: false } };
    const b = { ...baseline, schedulingEnabled: false,
        schedulingSettings: { enabled: false, everyoneCanSeeAllAssignments: false } };
    const c = { ...baseline, schedulingEnabled: true,
        schedulingSettings: { enabled: true, everyoneCanSeeAllAssignments: true } };
    const comparison = lookup(run("start", a), run("off", b), run("viewer", c, () => ({ status: 200 })));
    assert.deepEqual(Object.keys(comparison.irrelevant).sort(), ["schedulingEnabled", "schedulingSettings.enabled"]);
    assert.equal(comparison.relevant["schedulingSettings.everyoneCanSeeAllAssignments"].role, "member");
    assert.deepEqual(lookup(run("off", b), run("viewer", c)).irrelevant, {});
    b.schedulingSettings.enabled = true;
    assert.deepEqual(Object.keys(lookup(run("start", a), run("off", b)).irrelevant), ["schedulingEnabled"]);
});
