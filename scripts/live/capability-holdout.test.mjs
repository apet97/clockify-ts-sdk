import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { confirmRerun } from "../capability-coverage.mjs";
import { questionKey, questions } from "../lib/capability-panel.mjs";
import { preflightAudit, resumeAudit } from "./capability-audit.mjs";
import { probeEntryFields } from "./capability-entry-fields.mjs";
import { assertNewPrimary, checkHoldoutPart, createHoldoutRunner, managerPrimary } from "./capability-holdout.mjs";
import { preflightCallers, sweep } from "./capability-sweep.mjs";
import { validateSweep } from "./capability-validation.mjs";
import { elevationRoute, interruptedFeature, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const sample = JSON.parse(readFileSync(new URL(
    "../../spec/evidence/cassettes/elevation/capabilities-sweep-reference-start-20261214001644316.json", import.meta.url,
)));
const baseline = sample.rows[0].response.workspaceSettings;
const training = [{ settings: baseline }];
const keys = ["decimalFormat", "isProjectPublicByDefault", "onlyAdminsSeeAllTimeEntries", "projectFavorites"];
const label = "holdout-a";
const filename = "capabilities-validation-sweep-holdout-a-20261214010000000.json";
const feature = "capabilities-validation";
const denial = () => ({ status: "restricted", evidence: "documented", requiredPlan: "ENTERPRISE",
    reason: "plan_feature_unavailable" });

function primary(changes = keys) {
    const run = structuredClone(sample);
    run.feature = feature;
    run.recordedAt = "2026-12-14T01:00:00.000Z";
    const first = run.rows[0];
    const settings = first.response.workspaceSettings;
    for (const key of changes) settings[key] = !settings[key];
    run.settings[first.settings] = structuredClone(settings);
    for (const role of roleNames) {
        const probe = { ...structuredClone(first), case: "probe", role, entity: {} };
        if (role.endsWith("_manager")) probe.response.workspaceSettings.onlyAdminsSeeAllTimeEntries = false;
        run.rows.push(probe);
    }
    run.rows.push({ ...structuredClone(first), case: "sweep-settings-check", observed: "settings-unchanged" });
    return run;
}

test("a caller who sees fewer than three changes cannot enter a held-out run", async () => {
    const workspaceId = "pinned";
    const profile = primary().rows[0].response.workspaceSettings;
    const tooClose = primary(keys.slice(2)).rows[0].response.workspaceSettings;
    let collision;
    const clients = Object.fromEntries(roleNames.slice(1).map(role => [role, {
        workspace(id) {
            assert.equal(id, workspaceId);
            return { workspaces: { async get() {
                return { id, featureSubscriptionType: "TRIAL", workspaceSettings: collision === role ? tooClose : profile };
            } } };
        },
    }]));
    const batch = { workspaceId, clients, project: structuredClone, mark() {} };
    await preflightCallers(batch, training);
    for (const role of ["member", "team_manager", "project_manager"]) {
        collision = role;
        await assert.rejects(preflightCallers(batch, training), /unconfirmed_actor_distance/);
    }
});

function runner(files, record = () => assert.fail("started a live section"), lookup) {
    return createHoldoutRunner({
        list: () => Object.keys(files),
        read(name) {
            assert.ok(files[name], "only read matching primary names");
            return structuredClone(files[name]);
        },
        record, lookup,
    });
}

// Each manager has one other account with the same role in the roster.
// The entry owner identifies which credential actually made the request.
const managerRoles = ["team_manager", "project_manager"];
const managerAction = "users.findUserTeamManagers";
async function visibilityFixture(optIn = true, alterRead = () => {}) {
    const changes = ["decimalFormat", "isProjectPublicByDefault", "projectFavorites", "taskBillableEnabled"];
    const main = primary(changes);
    const first = main.rows[0], workspaceId = first.response.id, root = first.request.path;
    const id = n => String(100 + n).padStart(24, "0");
    const reads = [], targets = [];
    let label;
    const clients = Object.fromEntries(roleNames.filter(role => role !== "owner").map(role => {
        const sample = main.rows.find(row => row.role === role);
        if (managerRoles.includes(role)) sample.response.workspaceSettings.taskBillableEnabled = baseline.taskBillableEnabled;
        return [role, { workspace(scope) {
            assert.equal(scope, workspaceId);
            return { workspaces: { async get() {
                const read = { ...structuredClone(sample), case: label };
                delete read.entity;
                delete read.observed;
                alterRead(read);
                reads.push(read);
                return read.response;
            } } };
        } }];
    }));
    await preflightCallers({ workspaceId, clients, project: structuredClone,
        last: () => reads.at(-1), mark(name) { label = name; } }, training, optIn);
    const users = [...roleNames, ...managerRoles].map((role, index) => ({
        id: id(index), status: "ACTIVE", roles: role === "member" ? [] :
            [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }],
    }));
    const { observed: _ui, ...common } = first;
    const roster = { ...common, case: "sweep-roster", operationId: "findWorkspaceUsers", lastPage: true,
        request: { path: root + "/users", query: { "include-roles": "true", "page-size": "200" } }, response: users };
    const entries = roleNames.map((role, i) => ({ ...common, case: "identity-entry", role,
        operationId: "postWorkspacesWorkspaceIdTimeEntries", method: "POST", status: 201,
        request: { path: root + "/time-entries", query: {} }, response: { workspaceId, userId: users[i].id, id: id(10 + i) } }));
    main.rows.splice(1, 0, ...reads, roster, ...entries);
    const rows = [];
    for (const role of managerRoles) {
        const entity = { subject: "other" };
        targets.push({ ...common, case: "probe", role, entity, operationId: "findUserTeamManagers",
            request: { path: root + "/users/" + users[0].id + "/managers", query: {} }, response: [] });
        rows.push([managerAction, role, 0, entity], [managerAction, role, 0, { ...entity, managerEntryVisibility: "all" }]);
    }
    main.rows.splice(-1, 0, ...targets);
    return { main, changes, targets, panel: questions({ actions: [], rows }, roleNames) };
}

test("confirmed manager visibility checks each panel question against one wire under both settings views", async () => {
    const { main, targets, panel } = await visibilityFixture();
    const score = (run, mismatch, queries = panel) => validateSweep(run, true, (action, { settings, role, entity }) => {
        if (action !== managerAction) return { status: "unknown" };
        const view = settings.taskBillableEnabled ? "owner" : "caller";
        const choice = entity.managerEntryVisibility ?? "implicit";
        return { status: mismatch === [role, view, choice].join("/") ? "restricted" : "supported" };
    }, queries);
    const result = score(main);
    assert.equal(result.predicted, 2);
    assert.equal(result.supported, 2);
    assert.equal(result.actorChecks, 4);
    assert.deepEqual(result.mismatches, []);
    assert.throws(() => validateSweep(main, true, () => ({ status: "unknown" })), /missing_manager_panel/);
    for (const role of managerRoles) for (const view of ["owner", "caller"]) for (const choice of ["implicit", "all"]) {
        const checked = score(main, [role, view, choice].join("/"));
        assert.equal(checked.predicted, 2);
        assert.equal(checked.supported, 1);
        assert.equal(checked.mismatches.length, 1);
        const [failure] = checked.mismatches;
        assert.equal(failure.role, role);
        assert.equal(failure.actor === true, view === "caller");
        assert.equal(failure.managerEntryVisibility ?? "implicit", choice);
    }
    const conflict = "team_manager/owner/all";
    const reduced = new Map(panel);
    reduced.delete(questionKey(managerAction, "team_manager", { subject: "other", managerEntryVisibility: "all" }));
    assert.deepEqual(score(main, conflict, reduced).mismatches, []);
    assert.deepEqual(score((await visibilityFixture(false)).main, conflict).mismatches, []);
    assert.ok(targets.every(row => !Object.hasOwn(row.entity, "managerEntryVisibility")));
    targets[0].entity.managerEntryVisibility = "public";
    assert.throws(() => score(main), /conflicting_manager_visibility/);
});

test("manager confirmation needs both exact credential reads and active assignments, including on resume", async () => {
    for (const role of managerRoles) {
        for (const field of ["onlyAdminsSeeAllTimeEntries", "onlyAdminsSeePublicProjectsEntries"]) {
            for (const setting of [true, undefined]) {
                await assert.rejects(visibilityFixture(true, row => {
                    if (row.role === role) row.response.workspaceSettings[field] = setting;
                }), /unconfirmed_manager_visibility/);
            }
        }
        await assert.rejects(visibilityFixture(true, row => {
            if (row.role === role) row.role = "owner";
        }), /unconfirmed_manager_visibility/);
    }
    for (const edit of [
        ({ read }) => { delete read.observed; },
        ({ read }) => { read.response.id = "0".repeat(24); },
        ({ roster }) => { roster.lastPage = false; },
        ({ entry }) => { entry.response.userId = "0".repeat(24); },
        ({ actor }) => { actor.status = "INACTIVE"; },
        ({ actor }) => { actor.roles = [{ role: "PROJECT_MANAGER" }]; },
        ({ actor }) => { actor.roles.push({ role: "WORKSPACE_ADMIN" }); },
    ]) {
        const { main, changes, panel } = await visibilityFixture();
        const find = name => main.rows.find(r => r.case === name && r.role === "team_manager");
        const roster = main.rows.find(r => r.case === "sweep-roster");
        const entry = find("identity-entry");
        edit({ read: find("manager-settings-read"), roster, entry,
            actor: roster.response.find(user => user.id === entry.response.userId) });
        assert.throws(() => validateSweep(main, true, () => ({ status: "supported" }), panel),
            /unconfirmed_manager_visibility/);
        await assert.rejects(runner({ [filename]: main })(label, changes, ["reports"], training),
            /unconfirmed_manager_visibility/);
    }
});

test("an interrupted manager prediction requires a fresh confirmation and its own later wire", async () => {
    const { main, panel } = await visibilityFixture();
    const earlier = structuredClone(main);
    earlier.feature += "-incomplete";
    const target = earlier.rows.find(r => r.operationId === "findUserTeamManagers");
    earlier.rows.length = earlier.rows.indexOf(target) + 1;
    target.status = 429;
    const lookup = (action, { entity, settings }) => ({ status: action === managerAction &&
        entity.managerEntryVisibility === "all" && !settings.taskBillableEnabled ? "supported" : "unknown" });
    confirmRerun(earlier, main, lookup, panel);
    const ordinary = await visibilityFixture(false);
    assert.throws(() => confirmRerun(earlier, ordinary.main, lookup, panel), /missing manager visibility confirmation/);
    const dropped = { ...main, rows: main.rows.filter(row => row.operationId !== target.operationId || row.role !== target.role) };
    assert.throws(() => confirmRerun(earlier, dropped, lookup, panel), /dropped a predicted target/);
    target.status = 403;
    assert.throws(() => confirmRerun(earlier, main, lookup, panel), /still contradicts/);
});

test("the manager UI confirmation cannot opt in training or unrelated sections", async () => {
    for (const [name, verify, visibility, sections, audit] of [
        ["training", false], [label, true, undefined, ["reports"]], [label, true, undefined, undefined, true],
        [label + "-manager-all", true, "all"], [label, true, undefined, ["team-tasks"]],
    ]) {
        await assert.rejects(sweep(name, keys, verify, false, visibility, sections, audit, false, false, true),
            /confirm_manager_visibility_primary/);
    }
});

test("a primary or retry that registers hooks requires the explicit relay acknowledgement before setup", async () => {
    for (const parts of [[], ["hooks"], ["fields", "hooks"]]) {
        await assert.rejects(sweep(label, keys, true, false, undefined, parts, false, false, false, true),
            /explicit_quick_relay_required/);
    }
});

test("split resumption accepts only the matching primary, confirmation, panel and unfinished parts", async () => {
    const { main, changes, panel } = await visibilityFixture();
    const completed = { ...main, recordedAt: "2026-12-14T01:01:00.000Z" };
    const part = filename.replace("holdout-a-202612140100", "holdout-a-finance-202612140101");
    const files = { [filename]: main, [part]: completed };
    const order = [];
    const campaign = runner(files, async (kind, name) => {
        assert.equal(kind, feature);
        order.push(name);
    });
    const options = { managersSeeAll: true, panel };
    const run = (sections, opts) => campaign(label, changes, sections, training, opts);
    await assert.rejects(run(["core-entries"]), /confirm_manager_visibility_part/);
    await assert.rejects(run(["core-entries"], { managersSeeAll: true }), /confirm_manager_visibility_part/);
    await assert.rejects(run(["domains"], options), /invalid_holdout_sections/);
    await assert.rejects(run(["finance", "reports"], options), /invalid_holdout_sections/);
    await assert.rejects(run(["fields", "hooks"], options), /explicit_quick_relay_required/);
    await assert.rejects(run(["fields", "finance"], options), /holdout_part_already_complete/);
    const ordinary = await visibilityFixture(false);
    await assert.rejects(runner({ [filename]: ordinary.main })(label, changes, ["managed"], training, options),
        /confirm_manager_visibility_part/);
    assert.deepEqual(order, []);
    await run(["administration"], options);
    for (const suffix of ["-incomplete", "-mismatch"]) {
        completed.feature = feature + suffix;
        await run(["finance"], options);
    }
    await run(["fields", "hooks", "managed"], { ...options, quickRelay: true });
    assert.deepEqual(order, ["administration", "finance", "finance", "fields", "hooks", "managed"]
        .map(s => "sweep-holdout-a-" + s));
});

test("new training near a caller blocks both section and audit resumption before any requests", async () => {
    const main = primary();
    // The owner's four changes remain three away from this newer recording.
    // The managers see unrestricted entries and are now just two away.
    const newer = { settings: { ...baseline, decimalFormat: !baseline.decimalFormat } };
    const profiles = [...training, newer];
    const files = { list: () => [filename], read: () => structuredClone(main) };
    const record = () => assert.fail("opened a live transport");
    await assert.rejects(runner({ [filename]: main }, record)(label, keys, ["reports"], profiles),
        /unconfirmed_actor_distance/);
    await assert.rejects(resumeAudit(label, keys, profiles, { files, record, lookup: denial }),
        /unconfirmed_actor_distance/);
    assert.throws(() => managerPrimary(label + "-manager-all", keys, profiles, files), /unconfirmed_actor_distance/);
});

test("manager controls require a prior completed primary and its exact owner settings", () => {
    const main = primary();
    const files = { list: () => [filename], read: () => structuredClone(main) };
    const confirm = (suffix) => managerPrimary(label + "-manager-" + suffix, keys, training, files);
    assert.throws(() => confirm("private"), /confirm_manager_supplement/);
    main.feature = feature + "-incomplete";
    assert.throws(() => confirm("all"), /expected_one_holdout_primary/);
    main.feature = feature;
    for (const visibility of ["all", "public", "own"]) {
        const check = confirm(visibility);
        assert.throws(() => check(main), /stale_holdout_supplement/);
        const later = { ...structuredClone(main), recordedAt: "2026-12-14T01:00:01.000Z" };
        check(later);
        later.settings[later.rows[0].settings].decimalFormat = baseline.decimalFormat;
        assert.throws(() => check(later), /unexpected_holdout_settings/);
    }
});

// The owner and member see different restricted policies. The primary
// manager can still create the resource on the very same workspace.
function teamPrimary(resource) {
    const project = resource === "projects";
    const flag = project ? "onlyAdminsCreateProject" : "onlyAdminsCreateTask";
    const policy = project ? "whoCanCreateProjectsAndClients" : "whoCanCreateTasks";
    const changes = [...keys, flag].sort();
    const main = primary(changes);
    const first = main.rows[0];
    for (const row of main.rows) {
        const settings = row.response.workspaceSettings;
        if (row.role.endsWith("_manager")) settings[flag] = false;
        if (row.role === "member") settings.entityCreationPermissions[policy] = "ADMINS";
        if (row.role === "owner" || (row.role === "project_manager" && !project)) {
            settings.entityCreationPermissions[policy] = "ADMINS_AND_PROJECT_MANAGERS";
        }
    }
    main.settings[first.settings] = structuredClone(first.response.workspaceSettings);
    for (const role of ["member", "team_manager"]) {
        const projectId = "000000000000000000000102";
        const name = "zz-sdk-test-20261214010000000-" + role.replace("_", "-") + (project ? "-created" : "-project-task");
        const response = { id: "000000000000000000000103", name, archived: false,
            ...(project ? { workspaceId: first.response.id, public: true } : { projectId, status: "ACTIVE" }) };
        main.rows.splice(-1, 0, {
            ...first, role, case: "probe", method: "POST", operationId: project ? "createProject" : "addTaskOnProject",
            path: "/workspaces/{workspaceId}/projects" + (project ? "" : "/{projectId}/tasks"),
            request: { path: first.request.path + "/projects" + (project ? "" : "/" + projectId + "/tasks"),
                query: {}, body: project ? { name, isPublic: true } : { name } },
            entity: { teamManagerCreation: true, ...(!project && { archived: false, visibility: "public", managed: false }) },
            status: role === "member" ? 403 : 201, response: role === "member" ? { code: 501 } : response,
        });
    }
    return { main, changes: [...changes, "entityCreationPermissions"].sort(), flag, policy, section: "team-" + resource };
}

test("a manager-off control needs one explicit section and separate successful manager and refused member receipts", async () => {
    for (const resource of ["projects", "tasks"]) {
        const { main, changes, section } = teamPrimary(resource);
        const run = runner({ [filename]: main });
        for (const sections of [[section, "approved"], ["team-tasks", "team-projects"], [section, section]]) {
            await assert.rejects(run(label, changes, sections, training), /invalid_holdout_sections/);
        }
        await assert.rejects(run(label, changes, [resource === "projects" ? "team-tasks" : "team-projects"], training),
            /unconfirmed_holdout_creation_policy/);
        const edits = [
            r => { r.rows.at(-3).status = 400; }, r => { r.rows.at(-2).status = 403; },
            r => { r.rows.at(-2).response.name = "wrong target"; },
            r => { r.rows.at(-2).entity.teamManagerCreation = false; },
            r => { r.rows.at(-3).request.path = "/workspaces/000000000000000000000404/projects"; },
            r => { r.rows.splice(-1, 0, structuredClone(r.rows.at(-3))); },
        ];
        if (resource === "projects") edits.push(
            r => { delete r.rows.at(-2).request.body.isPublic; },
            r => { r.rows.at(-3).request.body.isPublic = false; },
        );
        for (const edit of edits) {
            const copy = structuredClone(main);
            edit(copy);
            await assert.rejects(runner({ [filename]: copy })(label, changes, [section], training),
                /unconfirmed_holdout_creation_control/);
        }
    }
});

test("only completed matching primaries can start supplements, even when the ledger is not yet registered", async () => {
    const other = filename.replace("holdout-a", "holdout-aa");
    const section = filename.replace("holdout-a", "holdout-a-entries");
    const second = filename.replace("0100", "0101");
    const incomplete = { ...primary(), feature: feature + "-incomplete" };
    const mismatch = { ...primary(), feature: feature + "-mismatch" };
    for (const files of [{}, { [other]: null, [section]: null }, { [filename]: incomplete }, { [filename]: mismatch },
        { [filename]: primary(), [second]: { ...primary(), recordedAt: "2026-12-14T01:01:00.000Z" } }]) {
        await assert.rejects(runner(files)(label, keys, ["approved"], training), /expected_one_holdout_primary/);
    }
    const order = [];
    let pending = false;
    const campaign = runner({ [filename]: primary(), [second]: incomplete, [filename.replace("0100", "0059")]: mismatch,
        [other]: null, [section]: null },
        async (kind, name, _execute, { beforeRequest }) => {
            assert.equal(kind, feature);
            assert.equal(pending, false);
            pending = true;
            for (const dataSent of [{ sendEmail: true }, { notifyUsers: true }]) {
                assert.throws(() => beforeRequest({ dataSent }), /notification_forbidden/);
            }
            await Promise.resolve();
            order.push(name);
            pending = false;
        });
    await campaign(label, keys, undefined, training);
    assert.deepEqual(order, ["approved", "reports", "entities", "entries", "duplicates", "field-txt",
        "field-number", "field-link", "field-single", "field-multiple", "field-checkbox"].map((s) => "sweep-holdout-a-" + s));
    order.length = 0;
    await campaign(label, keys, ["field-single", "reports"], training);
    assert.deepEqual(order, ["sweep-holdout-a-field-single", "sweep-holdout-a-reports"]);
});

test("wrong mode, untrusted identifiers, incomplete controls and settings collisions fail before setup", async () => {
    const start = runner({ [filename]: primary() });
    for (const args of [["reference", keys, ["approved"], training], ["holdout-a-entries", keys, ["approved"], training],
        [label, keys, ["reports"]], [label, keys, ["entries", "entries"], training], [label, keys, [], training],
        [label, keys, ["field-unknown"], training], [label, keys, ["variants"], training]]) {
        await assert.rejects(start(...args), /invalid_holdout_sections/);
    }
    const near = { ...baseline, decimalFormat: !baseline.decimalFormat, projectFavorites: !baseline.projectFavorites };
    for (const args of [[label, keys, undefined, []], [label, keys.slice(1), undefined, training],
        [label, keys, undefined, [...training, { settings: near }]]]) {
        await assert.rejects(start(...args), /unconfirmed_settings_delta/);
    }
    for (const edit of [
        (r) => { r.feature = "capabilities"; },
        (r) => { r.workspaceIdSha256 = "0".repeat(64); },
        (r) => { r.rows[2].plan = "PRO"; },
        (r) => { r.rows[2].response.workspaceSettings.workingDays = ["redacted"]; },
        (r) => { r.rows[1].response.workspaceSettings.activeBillableHours = !baseline.activeBillableHours; },
        (r) => { r.rows.splice(2, 1); },
        (r) => { r.rows.at(-1).observed = "not-confirmed"; },
        (r) => { delete r.settings[r.rows[0].settings].onlyAdminsSeeDashboard; },
        (r) => { r.settings.transient = { ...baseline, forceTasks: true }; },
    ]) {
        const run = primary();
        edit(run);
        await assert.rejects(runner({ [filename]: run })(label, keys, ["approved"], training),
            /holdout|settings/);
    }
});

// Exercise real role clients against a closed, synthetic workspace. No default
// transport, credentials, ledger mutation or network path exists here.
function sandbox(main, mode) {
    const source = main.rows[0], run = { ...structuredClone(main), rows: [structuredClone(source)] };
    if (mode !== "stale") run.recordedAt = new Date(Date.parse(main.recordedAt) + 1000).toISOString();
    const { rows } = run;
    let serial = 0, marker, field;
    const id = () => (++serial).toString(16).padStart(24, "f");
    const workspaceId = id();
    const workspace = { ...structuredClone(source.response), id: workspaceId };
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], status: "ACTIVE", roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const entry = { id: id(), type: "REGULAR", userId: ids.member, workspaceId, projectId: id(), taskId: id(),
        approvalRequestId: id(), isLocked: false, billable: false, description: "mock", tagIds: [], customFieldValues: [],
        timeInterval: { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:01:00Z" } };
    const approval = { id: entry.approvalRequestId, owner: { userId: entry.userId }, workspaceId, status: { state: "APPROVED" } };
    const entries = new Map(), writes = [], fields = [], projects = new Map(), tags = new Set();
    const fixtures = new Map(), checked = [];
    const project = projectEvidence(workspaceId, { reports: true });
    const record = async (_feature, name, execute, { beforeRequest }) => {
        const send = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
            const { op, url, path } = elevationRoute(request, project.path);
            const dataSent = await scopedRequestBody(request, workspaceId);
            beforeRequest({ role, op, url: new URL(url), dataSent: structuredClone(dataSent) });
            if (op.method !== "GET") writes.push(op.name);
            const row = { ...marker, role, operationId: op.operationId, settings: source.settings, lastPage: true,
                method: op.method, path: op.path, request: { path, query: project.query(url.searchParams), body: project.clean(dataSent) },
                plan: "TRIAL", tokenType: "apiKey", region: "global" };
            rows.push(row);
            const reply = (data, status = 200) => {
                row.status = status;
                row.response = project.clean(data);
                if (op.name === "workspaces.get") row.response.workspaceSettings = structuredClone(data.workspaceSettings);
                return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
            };
            const target = url.pathname.split("/").at(-1);
            if (mode?.team && role === "team_manager" && !["workspaces.get", "timeEntries.create", "projects.get",
                "tasks.list", "tasks.get"].includes(op.name)) {
                if (op.name === "projects.setMembers" || op.name === "projects.updateMemberships") {
                    assert.deepEqual(fixtures.get(dataSent.userGroups.ids[0]).userIds, []);
                    assert.deepEqual(dataSent.userIds ?? dataSent.memberships, []);
                }
                return reply({ code: 501 }, mode.unconfirmed === op.name ? 400 : 403);
            }
            switch (op.name) {
                case "auditLogReport.search":
                    assert.deepEqual(dataSent.authors.authorIds, [ids[role]]);
                    return reply({ code: 501 }, mode.status);
                case "workspaces.get": {
                    const current = structuredClone(workspace);
                    current.workspaceSettings = structuredClone(main.rows.find((r) => r.role === role).response.workspaceSettings);
                    if (mode?.team && role === "team_manager") {
                        const { flag, policy } = mode.team;
                        current.workspaceSettings[flag] = true;
                        current.workspaceSettings.entityCreationPermissions[policy] = "ADMINS";
                        if (mode.drift === "opening") current.workspaceSettings[flag] = false;
                        if (mode.drift === "closing" && writes.length && row.case === "manager-settings-read") {
                            current.workspaceSettings.entityCreationPermissions[policy] = "EVERYONE";
                        }
                    }
                    if (role === mode?.drift) current.workspaceSettings.projectFavorites = !current.workspaceSettings.projectFavorites;
                    if ((mode === "actor" && role === "team_manager") || (mode === "drift" && role === "owner")) {
                        current.workspaceSettings.weekStart = "CHANGED";
                    }
                    return reply(current);
                }
                case "webhooks.list": {
                    const webhooks = mode === "listener" ? [{ id: id(), workspaceId, webhookEvent: "NEW_TIME_ENTRY" }] : [];
                    return reply({ workspaceWebhookCount: webhooks.length, webhooks });
                }
                case "users.list": return reply(field ? [] : users);
                case "users.findUserTeamManagers": return reply([], mode?.failure === role ? 500 : 200);
                case "approvals.list": return reply([{ approvalRequest: approval, entries: [entry] }]);
                case "clients.create":
                case "userGroups.create": {
                    assert.equal(role, "owner");
                    const item = { id: id(), workspaceId, name: dataSent.name, archived: false, userIds: [] };
                    fixtures.set(item.id, item);
                    return reply(item, 201);
                }
                case "userGroups.list": return reply([...fixtures.values()]);
                case "clients.update":
                case "tasks.update":
                    assert.equal(role, "owner");
                    return reply(Object.assign(fixtures.get(target), dataSent));
                case "userGroups.delete":
                case "clients.delete":
                    assert.equal(role, "owner");
                    assert.ok(fixtures.delete(target));
                    return reply(null, 204);
                case "projects.updateTemplate": {
                    assert.equal(role, "owner");
                    const item = projects.get(url.pathname.split("/").at(-2));
                    item.template = dataSent.isTemplate;
                    return reply(item);
                }
                case "projects.create": {
                    assert.equal(role, "owner");
                    const p = { id: id(), name: dataSent.name, workspaceId, public: dataSent.isPublic,
                        memberships: [{ userId: ids.owner, membershipStatus: "ACTIVE" }], archived: false };
                    projects.set(p.id, p);
                    return reply(p, 201);
                }
                case "projects.get":
                    assert.ok(projects.has(target));
                    return reply(projects.get(target));
                case "projects.update":
                    assert.equal(role, "owner");
                    assert.equal(dataSent.archived, true);
                    projects.get(target).archived = true;
                    return reply(projects.get(target));
                case "projects.delete":
                    assert.equal(role, "owner");
                    assert.equal(projects.get(target).archived, true);
                    projects.delete(target);
                    for (const item of fixtures.values()) if (item.projectId === target) fixtures.delete(item.id);
                    return reply(null, 204);
                case "tasks.create": {
                    assert.equal(role, "owner");
                    const task = { id: id(), projectId: url.pathname.split("/").at(-2), status: "ACTIVE", name: dataSent.name };
                    if (mode?.team) fixtures.set(task.id, task);
                    return reply(task, 201);
                }
                case "tasks.list": return reply([]);
                case "tasks.get": return reply(fixtures.get(target));
                case "tags.create": {
                    assert.equal(role, "owner");
                    const key = id();
                    tags.add(key);
                    return reply({ id: key, workspaceId, name: dataSent.name, archived: false }, 201);
                }
                case "tags.delete":
                    assert.equal(role, "owner");
                    assert.ok(tags.delete(target));
                    return reply(null, 204);
                case "timeEntries.get":
                    if (entries.has(target)) return reply(entries.get(target));
                    assert.equal(target, entry.id);
                    return reply(entry);
                case "timeEntries.create": {
                    const key = id();
                    entries.set(key, { ...dataSent, id: key, userId: ids[role], workspaceId });
                    return reply(entries.get(key), 201);
                }
                case "timeEntries.delete":
                    assert.equal(role, "owner");
                    assert.ok(entries.delete(url.pathname.split("/").at(-1)));
                    return reply(null, 204);
                case "timeEntries.listInProgress": return reply([]);
                case "customFields.listForWorkspace": return reply(field ? [field] : []);
                case "customFields.createForWorkspace":
                    fields.push(dataSent.type);
                    field = { ...dataSent, id: id(), workspaceId };
                    return reply(field, 201);
                case "customFields.deleteForWorkspace":
                    assert.equal(url.pathname.split("/").at(-1), field.id);
                    field = undefined;
                    return reply(null, 204);
                default: assert.fail("unexpected mock operation " + op.name);
            }
        });
        const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
            apiKey: "synthetic", fetch: send(role), retryPolicy: false, maxRetries: 0,
        })]));
        if (mode === "settings") workspace.workspaceSettings.onlyAdminsSeeDashboard = !workspace.workspaceSettings.onlyAdminsSeeDashboard;
        const ctx = { workspaceId, workspace, clients, project: structuredClone, prefix: "zz-sdk-test-20261214011000000-",
            mark(name, extra) { marker = { case: name, ...extra }; }, calls: () => rows.length,
            last: () => rows.at(-1), observations: () => structuredClone(run) };
        if (name.startsWith("audit-")) {
            rows.length = 0;
            ctx.mark("workspace");
            ctx.workspace = await clients.owner.workspace(workspaceId).workspaces.get();
            const role = roleNames.find((r) => name.endsWith("-" + r.replace("_", "-")));
            const { workspaces, auditLogReport } = clients[role].workspace(workspaceId);
            ctx.clients = { [role]: { workspace: () => ({ workspaces, auditLogReport, can: denial }) } };
            ctx.project = (v) => typeof v === "string" ? project.clean(v) : structuredClone(v);
        }
        await execute(ctx);
        if (rows.at(-1).status === 401) throw new Error("live_run_stopped");
    };
    // Disagree only with the team manager's own read, never the owner DTO.
    const lookup = (action, { settings, role, entity }) => {
        if (mode?.team) {
            assert.equal(role, "team_manager");
            if (entity.teamManagerCreation !== false) return { status: "unknown" };
            const policy = settings.entityCreationPermissions[mode.team.policy];
            checked.push([action, policy]);
            if (mode.unconfirmed) return { status: "unknown" };
            return { status: policy === "ADMINS" && mode.mismatch === action ? "supported" : "restricted" };
        }
        if (mode === "entities") {
            const eligible = role === "member" || (role === "project_manager" && !settings.onlyAdminsSeeAllTimeEntries);
            return { status: eligible && action === "projects.get" && !entity.archived && entity.visibility === "public"
                ? "supported" : "unknown" };
        }
        assert.equal(action, "timeEntries.get");
        const wrong = mode === "mismatch" && role === "team_manager" && !settings.onlyAdminsSeeAllTimeEntries;
        return { status: wrong ? "restricted" : "supported" };
    };
    return { campaign: runner({ [filename]: main }, record, lookup), entries, fields, writes, rows, projects, tags, record,
        fixtures, checked };
}

// Real serialized actor reads and identity entries. Replace only the large
// domain fixture with a single read for each role using the same dispatcher.
async function splitSandbox(mode = {}) {
    const { main, changes, panel } = await visibilityFixture();
    const mock = sandbox(main, mode);
    let reached = false;
    const run = createHoldoutRunner({
        list: () => [filename], read: () => structuredClone(main), record: mock.record,
        lookup: (action, { entity, role, settings }) => {
            assert.equal(action, managerAction);
            const wrong = mode.mismatch === role && entity.managerEntryVisibility === "all" && !settings.taskBillableEnabled;
            return { status: wrong ? "restricted" : "supported" };
        },
        async measurePart(ctx, name) {
            reached = true;
            assert.equal(name, "administration");
            assert.equal(ctx.managersSeeAll, true);
            for (const role of roleNames) {
                const userId = ctx.ids[role === "owner" ? "member" : "owner"];
                await ctx.probe(role, managerAction, { subject: "other" }, () =>
                    ctx.clients[role].workspace(ctx.workspaceId).users.findUserTeamManagers({ userId }));
            }
        },
    });
    return {
        ...mock, reached: () => reached, panel, main,
        execute: () => run(label, changes, ["administration"], training, { managersSeeAll: true, panel }),
        receipt: () => ({ ...main, rows: mock.rows, recordedAt: "2026-12-14T01:00:01.000Z" }),
    };
}

test("a split section repeats actor and settings controls and a failed wire cannot confirm a later decision", async () => {
    const retry = await splitSandbox();
    await retry.execute();
    assert.ok(retry.reached());
    assert.deepEqual(retry.rows.filter(r => r.case === "identity-entry").map(r => r.role), roleNames);
    assert.deepEqual(retry.rows.filter(r => r.case === "probe").map(r => r.role), roleNames);
    assert.equal(retry.rows.at(-1).observed, "settings-unchanged");
    assert.equal(retry.entries.size + retry.projects.size + retry.tags.size, 0);
    const owner = retry.main.rows[0].response.workspaceSettings;
    const actors = new Map(managerRoles.map(role => [role, retry.main.rows.find(r => r.role === role).response.workspaceSettings]));
    checkHoldoutPart(retry.receipt(), owner, actors, true);
    for (const edit of [
        rows => rows.pop(),
        rows => { rows.find(r => r.case === "manager-settings-read").response.workspaceSettings.weekStart = "CHANGED"; },
        rows => { rows.find(r => r.case === "identity-entry").status = 500; },
        rows => { rows.find(r => r.case === "probe").case = "unfinished"; },
        rows => { rows.filter(r => r.case === "manager-settings-read").forEach(r => { delete r.observed; }); },
    ]) {
        const run = structuredClone(retry.receipt());
        edit(run.rows);
        assert.throws(() => checkHoldoutPart(run, owner, actors, true), /holdout|visibility/);
    }
    const failed = await splitSandbox({ failure: "project_manager" });
    await assert.rejects(failed.execute(), error => error.statusCode === 500);
    const prior = failed.receipt();
    prior.feature += "-incomplete";
    const lookup = () => ({ status: "supported" });
    confirmRerun(prior, retry.receipt(), lookup, retry.panel);
    const missed = structuredClone(retry.receipt());
    missed.rows = missed.rows.filter(row => row.case !== "probe" || row.role !== "project_manager");
    assert.throws(() => confirmRerun(prior, missed, lookup, retry.panel), /dropped a predicted target/);
    prior.rows.at(-1).status = 403;
    assert.throws(() => confirmRerun(prior, retry.receipt(), lookup, retry.panel), /still contradicts/);
});

test("split sections stop for actor drift before writes and reject caller-only explicit visibility mismatches", async () => {
    const drift = await splitSandbox("actor");
    await assert.rejects(drift.execute(), /unexpected_holdout_settings/);
    assert.equal(drift.reached(), false);
    assert.deepEqual(drift.writes, []);
    for (const role of managerRoles) {
        const wrong = await splitSandbox({ mismatch: role });
        await assert.rejects(wrong.execute(), /prediction_mismatch/);
        assert.equal(wrong.rows.at(-1).observed, "settings-unchanged");
    }
});

test("a single disabled manager grant is measured against fresh targets for both owner and caller settings", async () => {
    for (const [resource, expected] of [
        ["projects", ["clients.create", "clients.get", "projects.create", "projects.updateTemplate", "projects.createFromTemplate"]],
        ["tasks", ["tasks.create", "tasks.update"]],
    ]) {
        const team = teamPrimary(resource);
        const mock = sandbox(team.main, { team });
        await mock.campaign(label, team.changes, [team.section], training);
        assert.deepEqual(mock.rows.filter(r => r.case === "identity-entry").map(r => r.role), roleNames);
        for (const policy of ["ADMINS", "ADMINS_AND_PROJECT_MANAGERS"]) {
            assert.deepEqual(new Set(mock.checked.filter(([, p]) => p === policy).map(([action]) => action)), new Set(expected));
        }
        assert.ok(mock.rows.filter(r => r.case === "probe").every(r => r.role === "team_manager"));
        assert.equal(mock.rows.at(-1).observed, "settings-unchanged");
        assert.equal(mock.entries.size + mock.projects.size + mock.tags.size + mock.fixtures.size, 0);
    }
});

test("manager supplements fail on another changed setting, unconfirmed trigger or contradictory prediction", async () => {
    for (const [resource, mode, error] of [
        ["projects", { drift: "opening" }, /changed_actor_settings/],
        ["tasks", { drift: "project_manager" }, /changed_actor_settings/],
        ["tasks", { drift: "closing" }, /changed_actor_settings/],
        ["projects", { mismatch: "clients.get" }, /prediction_mismatch/],
        ["tasks", { unconfirmed: "tasks.create" }, /unconfirmed_holdout_creation_control/],
        ["tasks", { unconfirmed: "tasks.update" }, /unconfirmed_holdout_creation_control/],
        ["projects", { unconfirmed: "projects.updateTemplate" }, /unconfirmed_holdout_creation_control/],
    ]) {
        const team = teamPrimary(resource);
        const mock = sandbox(team.main, { team, ...mode });
        await assert.rejects(mock.campaign(label, team.changes, [team.section], training), error);
        if (mode.drift && mode.drift !== "closing") assert.deepEqual(mock.writes, []);
        assert.equal(mock.entries.size + mock.projects.size + mock.tags.size + mock.fixtures.size, 0);
    }
});

test("entity selection skips the exact question already measured but includes an eligible manager-only question", async () => {
    const main = primary();
    const entity = { managed: false, archived: false, visibility: "public" };
    main.rows.splice(-1, 0, { ...main.rows[0], case: "probe", operationId: "getProjectById", role: "member", entity });
    const mock = sandbox(main, "entities");
    await mock.campaign(label, keys, ["entities"], training);
    assert.deepEqual(mock.rows.filter((r) => r.case === "probe").map((r) => [r.role, r.operationId, r.entity]),
        [["project_manager", "getProjectById", entity]]);
    assert.equal(mock.entries.size + mock.projects.size + mock.tags.size, 0);
});

test("a resumed approved section freshly checks the actors, does not submit a private description and scores every attempt", async () => {
    const changes = [...keys, "forceDescription"].sort();
    const start = (mode) => sandbox(primary(changes), mode);
    const ok = start();
    await ok.campaign(label, changes, ["approved"], training);
    assert.deepEqual(ok.rows.filter((r) => r.case === "probe").map((r) => r.role), roleNames);
    assert.ok(ok.writes.every((op) => ["timeEntries.create", "timeEntries.delete"].includes(op)));
    assert.equal(ok.entries.size, 0);
    assert.equal(ok.rows.at(-1).observed, "settings-unchanged");
    for (const [mode, reason] of [["stale", /stale_holdout_supplement/],
        ["settings", /unexpected_holdout_settings/], ["actor", /changed_actor_settings/],
        ["listener", /nonempty_hook_inventory/], ["drift", /settings_changed/], ["mismatch", /prediction_mismatch/]]) {
        const rejected = start(mode);
        await assert.rejects(rejected.campaign(label, changes, ["approved"], training), reason);
        assert.equal(rejected.entries.size, 0);
        if (["stale", "settings", "actor", "listener"].includes(mode)) assert.deepEqual(rejected.writes, []);
    }
});

test("a field resume runs only the selected type and disposes its receipt when a role changes", async () => {
    const mock = sandbox(primary());
    await assert.rejects(mock.campaign(label, keys, ["field-single", "field-number"], training), /entry_field_actor_changed/);
    assert.deepEqual(mock.fields, ["DROPDOWN_SINGLE"]);
    assert.equal(mock.entries.size, 0);
    assert.equal(mock.writes.at(-1), "customFields.deleteForWorkspace");
    for (const [kind, only] of [["capabilities", "single"], [feature, "not-a-type"]]) {
        await assert.rejects(probeEntryFields({ observations: () => ({ feature: kind }), kiosk: false }, only),
            /expected_held_out_capture/);
    }
});

function auditFixture() {
    const main = primary();
    const captures = { [filename]: main };
    const files = { list: () => Object.keys(captures), read: (name) => structuredClone(captures[name]) };
    const names = [], states = [], statuses = {};
    const adapter = { files, lookup: denial, async record(kind, name, execute, options) {
        assert.equal(kind, feature);
        names.push(name);
        const terminal = name.startsWith("audit-");
        const mode = terminal ? { status: statuses[name] ?? 401 } : statuses.identity;
        const mock = sandbox(main, mode);
        if (!terminal) {
            assert.equal(name, "sweep-holdout-a-audit-identities");
            try {
                await mock.record(kind, name, execute, options);
            } finally {
                assert.equal(mock.entries.size + mock.projects.size + mock.tags.size, 0);
            }
            return;
        }
        try {
            await mock.record(kind, name, execute, options);
            assert.fail("an audit response must stop its transport");
        } catch (error) {
            const recordedAt = new Date(Date.parse(main.recordedAt) + names.length * 1000).toISOString();
            const run = { ...main, recordedAt, rows: mock.rows };
            run.feature = interruptedFeature(run, name, error);
            states.push(run.feature);
            const file = feature + "-" + name + "-" + recordedAt.replace(/\D/g, "") + ".json";
            captures[file] = JSON.parse(JSON.stringify(run));
            throw error;
        }
    } };
    return { captures, names, states, statuses, files, run: () => resumeAudit(label, keys, training, adapter) };
}

test("the SDK must know the documented denial before a fresh validation or an audit retry", async () => {
    assert.throws(() => preflightAudit((_a, ctx) => ctx.role === "project_manager" ? { status: "unknown" } : denial()),
        /incorrect_audit_prediction/);
    assert.throws(() => preflightAudit(() => ({ ...denial(), evidence: "observed" })), /incorrect_audit_prediction/);
    const auditOnly = (name, verify, visibility, sections) => sweep(name, keys, verify, false, visibility, sections, true);
    await assert.rejects(auditOnly("baseline", false), /invalid_audit_resume/);
    await assert.rejects(auditOnly(label, true, "all"), /invalid_audit_resume/);
    await assert.rejects(auditOnly(label, true, undefined, ["approved"]), /invalid_audit_resume/);
    const mock = auditFixture();
    assert.throws(() => assertNewPrimary(label, mock.files), /holdout_primary_exists_use_resume/);
    delete mock.captures[filename];
    await assert.rejects(mock.run(), /expected_one_holdout_primary/);
    assert.deepEqual(mock.names, []);
});

test("audit-only retries missing roles after a rate limit without duplicating completed primary or credential checks", async () => {
    const mock = auditFixture();
    const identity = "sweep-holdout-a-audit-identities";
    const names = roleNames.map((r) => "audit-holdout-a-" + r.replace("_", "-"));
    mock.statuses[names[1]] = 429;
    await assert.rejects(mock.run(), (error) => error.statusCode === 429);
    assert.deepEqual(mock.states, [feature, feature + "-incomplete"]);
    assert.deepEqual(mock.names, [identity, names[0], names[1]]);
    delete mock.statuses[names[1]];
    mock.names.length = 0;
    await mock.run();
    assert.deepEqual(mock.names, [identity, ...names.slice(1)]);
    assert.deepEqual(mock.states.slice(2), [feature, feature, feature]);
    mock.names.length = 0;
    await mock.run();
    assert.deepEqual(mock.names, []);
    const saved = Object.values(mock.captures).find((r) => r.rows.at(-1).observed === "plan-feature-unavailable");
    saved.rows.at(-1).request.body.actions = ["OTHER"];
    await assert.rejects(mock.run(), /invalid_audit_receipt/);
    assert.deepEqual(mock.names, []);
});

test("a completed audit from before this primary cannot clear a pending role", async () => {
    const mock = auditFixture();
    await mock.run();
    const file = Object.keys(mock.captures).find(name => name.includes("audit-holdout-a-owner-"));
    const receipt = mock.captures[file];
    const older = "2026-12-14T00:59:59.000Z";
    delete mock.captures[file];
    mock.captures[file.replace(receipt.recordedAt.replace(/\D/g, ""), older.replace(/\D/g, ""))] =
        { ...receipt, recordedAt: older };
    const attempts = [...mock.names];
    await assert.rejects(mock.run(), /stale_holdout_supplement/);
    assert.deepEqual(mock.names, attempts);
});

test("a different audit denial remains a disagreement and fresh actor drift stops resumption", async () => {
    const mock = auditFixture();
    mock.statuses["audit-holdout-a-owner"] = 403;
    await assert.rejects(mock.run(), /audit_prediction_mismatch/);
    assert.deepEqual(mock.states, [feature + "-mismatch"]);
    mock.statuses.identity = "actor";
    await assert.rejects(mock.run(), /unconfirmed_audit_credential/);
    delete mock.statuses.identity;
    delete mock.statuses["audit-holdout-a-owner"];
    await mock.run();
    assert.deepEqual(mock.states.slice(1), roleNames.map(() => feature));
});

test("a successful audit response disagrees with the plan prediction, while a server failure interrupts the run", async () => {
    const mock = auditFixture();
    mock.statuses["audit-holdout-a-owner"] = 200;
    await assert.rejects(mock.run(), /audit_prediction_mismatch/);
    mock.statuses["audit-holdout-a-owner"] = 503;
    await assert.rejects(mock.run(), (error) => error.statusCode === 503);
    assert.deepEqual(mock.states, [feature + "-mismatch", feature + "-incomplete"]);
});

test("a terminal stop with the wrong actor, failed control or unfinished request cannot authorize a resume", async () => {
    const mock = auditFixture();
    await mock.run();
    const name = "audit-holdout-a-team-manager";
    const saved = Object.keys(mock.captures).find((file) => file.includes(name));
    const run = mock.captures[saved];
    const stopped = new Error("live_run_stopped");
    assert.equal(interruptedFeature(run, "audit-holdout-a-member", stopped), feature + "-incomplete");
    for (const edit of [
        (rows) => { rows[1].role = "owner"; },
        (rows) => { rows[1].status = 401; },
        (rows) => { rows[2].case = "audit-attempt"; },
        (rows) => { rows[2].status = null; },
    ]) {
        const copy = structuredClone(run);
        edit(copy.rows);
        assert.equal(interruptedFeature(copy, name, stopped), feature + "-incomplete");
    }
    mock.captures[saved.replace(/-\d+\.json$/, "-20261214010030000.json")] = {
        ...run, recordedAt: "2026-12-14T01:00:30.000Z",
    };
    mock.names.length = 0;
    await assert.rejects(mock.run(), /invalid_audit_receipt/);
    assert.deepEqual(mock.names, []);
});

test("an entity supplement requires the manager's creation choice from the matching primary", async () => {
    for (const flag of ["onlyAdminsCreateProject", "onlyAdminsCreateTask"]) {
        const changes = [...keys, flag].sort();
        const main = primary(changes);
        const run = runner({ [filename]: main });
        await assert.rejects(run(label, changes, ["entities"], training), /unconfirmed_holdout_creation_control/);
        main.rows.splice(-1, 0, {
            ...main.rows[1], role: "team_manager", method: "POST", status: 201,
            operationId: flag === "onlyAdminsCreateTask" ? "addTaskOnProject" : "createProject",
            entity: { teamManagerCreation: false },
        });
        await assert.rejects(run(label, changes, ["entities"], training), /unconfirmed_holdout_creation_control/);
        main.rows.at(-2).entity.teamManagerCreation = true;
        let started = false;
        await runner({ [filename]: main }, () => { started = true; })(label, changes, ["entities"], training);
        assert.ok(started);
    }
});
