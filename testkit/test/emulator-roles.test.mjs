import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { administers, holdsRole, managesProject, managesWork, rosterAssignment } from "../emulator-controls.mjs";
import { createClockifyEmulator, emulatorSettings, predictClockifyRequest, predictClockifyResponse } from "../emulator.mjs";

const combined = "team_manager+project_manager";
const reviewed = JSON.parse(readFileSync(new URL("../../spec/evidence/capability-roles.json", import.meta.url))).admin;
const context = { plan: "TRIAL", region: "global", tokenType: "apiKey", settings: emulatorSettings() };
const url = e => "/workspaces/" + e.workspaceId;
const user = (id, ...roles) => ({ id, name: id, status: "ACTIVE", roles: roles.map(role => ({ role })) });

const read = (file) => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url)));
/** The workspace of live-settings-lock.json, whose lock date is 2026-12-21T23:00:00Z. */
const lockedWorkspace = read("spec/evidence/recordings/live-settings-lock.json").context.workspaceSettings;
const operations = read("spec/surface/operation-parity.json").operations.map(({ sdk, method, path }) => ({ action: sdk.replace(/^client\./, ""), method, path }));

test("a predicted refusal carries a text only when the row that it cites holds it, and a lock refuses only an entry before its date", () => {
    const files = new Map(), rowsOf = (file) => files.get(file) ?? files.set(file, read(file).rows).get(file), texts = new Set();
    const states = [lockedWorkspace, context.settings, { ...context.settings, timeTrackingMode: "STOPWATCH_ONLY" }, ...["b", "c", "d", "e"].map((roleProfile) => ({ ...context.settings, roleProfile }))];
    for (const { action } of operations) for (const role of ["owner", "admin", "project_manager", "team_manager", "member"]) for (const settings of states) for (const locked of [undefined, false, true]) {
        const { http, code, text, source } = predictClockifyResponse(action, { ...context, plan: "ENTERPRISE", role, settings, entity: { locked } });
        if (!(http >= 400)) continue;
        const label = [action, role, locked, source].join(" ");
        assert.ok(code !== 1003 || locked === true, label);
        if (text === undefined) continue;
        const [file, row] = source.split(/#\/?rows\//);
        assert.equal(rowsOf(file)[Number(row)].response.message, text, label);
        texts.add(text);
    }
    assert.ok(texts.has("Can't edit locked time entry.") && texts.has("Access Denied"), [...texts].join(" | "));
});

test("no operation is predicted as refused to a project manager where Clockify accepted a request of one, or of a key without the role", () => {
    const { rows } = read("spec/model/roles.json"), start = { ...context.settings, onlyAdminsCreateProject: true, onlyAdminsCreateTag: false, onlyAdminsCreateTask: false,
        onlyAdminsSeeBillableRates: true, timeTrackingMode: "DEFAULT", lockTimeEntries: null };
    // Many requests for these three were refused, for a record out of reach.
    const accepted = rows.filter(({ action, role, when, answers, without }) => role === "project_manager" && !when?.roleProfile && (without ||
        (["clients.get", "balances.listForPolicy", "timeOffPolicies.get"].includes(action) && answers?.some(({ status, source }) => status === 200 && source.includes("/live-project-manager.json#")))));
    assert.deepEqual(accepted.map(({ action }) => action), ["clients.get", "balances.listForPolicy", "timeOffPolicies.get"]);
    const refused = operations.filter(({ action }) => predictClockifyResponse(action, { ...context, plan: "ENTERPRISE", role: "project_manager", settings: start }).http >= 400).map(({ action }) => action);
    assert.ok(refused.length > 40, String(refused.length));
    assert.deepEqual(accepted.filter(({ action }) => refused.includes(action)), []);
});

// The texts by which the role table and the capability model explain a decision to the reader of a prediction.
test("no request to any operation gets an explanation of the twin as Clockify's text", async () => {
    const own = /Measured role answer|refused this request for this role|role_permission_unavailable|No observation covers/;
    for (const role of ["owner", "admin", "project_manager", "team_manager", "member"]) for (const settings of [lockedWorkspace, context.settings]) {
        const e = createClockifyEmulator({ role, settings, rateLimit: false }), project = e.fixtures.projects.public.id, entry = e.state.entries.find(({ userId }) => userId === e.userId).id;
        const ids = { workspaceId: e.workspaceId, userId: e.userId, projectId: project, timeEntryId: entry }, body = JSON.stringify({ name: "zz-scan", projectId: project, start: "2026-12-25T08:00:00Z", end: "2026-12-25T09:00:00Z" });
        for (const { method, path } of operations) {
            const reply = await e.fetch(path.replace(/\{(\w+)\}/g, (_, name) => ids[name] ?? "1".repeat(24)), { method, ...(!["GET", "DELETE"].includes(method) && { body, headers: { "Content-Type": "application/json" } }) });
            const text = await reply.text();
            if (reply.status < 500) assert.doesNotMatch(text, own, [role, method, path, reply.status].join(" "));
        }
    }
});

test("a combined caller holds each of its roles and no other", () => {
    assert.equal(holdsRole(combined, "team_manager"), true);
    assert.equal(holdsRole(combined, "project_manager"), true);
    assert.equal(holdsRole(combined, "manager"), false);
    assert.equal(holdsRole(undefined, "owner"), false);
    assert.deepEqual(["owner", "admin", "member", combined].map(managesWork), [false, false, false, true]);
    assert.deepEqual(["owner", "admin", "member", combined].map(administers), [true, true, false, false]);
});

test("a project manager manages the projects that its role lists, and an administrator every project", () => {
    const lead = (...entities) => [{ id: "u", roles: [{ role: "TEAM_MANAGER", entities: [{ id: "p" }] }, { role: "PROJECT_MANAGER", entities }] }];
    const manages = (role, users, project) => managesProject({ role, users, userId: "u" }, project);
    for (const role of ["project_manager", combined]) {
        assert.deepEqual(["p", "q", undefined].map(project => manages(role, lead({ id: "p", type: "PROJECT" }), project)), [true, false, true]);
        assert.deepEqual(["p", undefined].map(project => manages(role, lead(), project)), [false, false]);
        // A role without a list, or with something else on it, does not say.
        for (const users of [[user("u", "PROJECT_MANAGER")], [], undefined, lead({ id: "p", type: "USER" })]) assert.equal(manages(role, users, "p"), undefined);
    }
    assert.deepEqual(["owner", "admin", "team_manager", "member"].map(role => manages(role, lead({ id: "p" }), "p")), [true, true, false, false]);
});

test("the roster separates an owner, an admin and a combined manager", () => {
    const users = [user("o", "WORKSPACE_ADMIN", "WORKSPACE_OWN"), user("a", "WORKSPACE_ADMIN"),
        user("c", "PROJECT_MANAGER", "TEAM_MANAGER"), user("x", "WORKSPACE_ADMIN", "TEAM_MANAGER")];
    assert.deepEqual(users.map(({ id }) => rosterAssignment(users, id, "w")?.role), ["owner", "admin", combined, undefined]);
});

test("an admin gets the recorded refusal for each reviewed exception", () => {
    assert.equal(reviewed.exceptions.length, 3);
    for (const { action, entity, http, recording } of reviewed.exceptions) {
        const refused = predictClockifyResponse(action, { ...context, role: "admin", entity });
        assert.equal(refused.status, "restricted");
        assert.deepEqual([refused.http, refused.code], [http.status, http.code]);
        assert.equal(refused.httpSource ?? refused.source, recording);
    }
});

test("a derived permission cites the refusal without borrowing its HTTP reply", () => {
    const settings = { ...context.settings, taskRateEnabled: false };
    const result = predictClockifyResponse("tasks.updateCostRate", { ...context, role: "admin", settings });
    assert.equal(result.evidence, "derived");
    assert.equal(result.rule, "disabled-module");
    assert.equal(result.source, result.derivedFrom[0]);
    assert.deepEqual([result.status, result.http, result.code], ["restricted", null, null]);
});

test("each role creates a project, a client, a tag and a task as recorded while the workspace keeps that from everyone", async () => {
    const rights = { projects: ["onlyAdminsCreateProject", "whoCanCreateProjectsAndClients"], clients: ["onlyAdminsCreateProject", "whoCanCreateProjectsAndClients"],
        tasks: ["onlyAdminsCreateTask", "whoCanCreateTasks"], tags: ["onlyAdminsCreateTag", "whoCanCreateTags"] };
    const project = { id: "c".repeat(24), name: "zz public", public: true, archived: false, billable: false, memberships: [] }, wrong = [], seen = new Set();
    // Project managers may create in the first recording and not in the others. A team manager may in the last one only, by the right of its own role.
    for (const stamp of ["063057786", "063218389", "063328538"]) {
        const file = `spec/evidence/cassettes/elevation/capabilities-creation-20261213${stamp}.json`, { rows, settings } = read(file);
        for (const { case: name, role, method, path, request, status, code, entity, settings: profile } of rows) {
            const kind = path.split("/").at(-1), [flag, policy] = rights[kind] ?? [];
            if (name !== "probe" || method !== "POST" || !flag) continue;
            const recorded = settings[profile], own = emulatorSettings(), only = { [flag]: true, entityCreationPermissions: { ...own.entityCreationPermissions, [policy]: recorded.entityCreationPermissions[policy] } };
            for (const decisions of ["recorded", "model"]) for (const state of [{ settings: recorded, recordedSettings: "0.11" }, { settings: { ...own, ...only } }]) {
                // Only a team manager has the right, so another role gets its answer without it.
                const scope = { kiosk: false, ...(role === "team_manager" && { teamManagerCreation: entity.teamManagerCreation }) };
                const e = createClockifyEmulator({ role, decisions, rateLimit: false, ...state, scope, seed: { projects: [project] } });
                const reply = await e.fetch(url(e) + (kind === "tasks" ? "/projects/" + project.id : "") + "/" + kind, { method, body: JSON.stringify(request.body) }), body = await reply.json();
                seen.add([kind, role, recorded.entityCreationPermissions[policy], scope.teamManagerCreation, reply.status].join(" "));
                if (reply.status !== status || (status >= 400 && body.code !== code)) wrong.push([stamp, kind, role, decisions, Object.keys(state).length, status, reply.status, body.reason].join(" "));
                // The refusal of a client or a tag cites one row for every role, which holds its text.
                const { source } = e.requests.at(-1), [cited, row] = source?.split(/#\/?rows\//) ?? [], shown = row && read(cited).rows[row];
                if (!shown || shown.status !== status || !shown.path.endsWith("/" + kind) || (shown.role !== role && !/^(?:clients|tags)$/.test(kind))) wrong.push([stamp, kind, role, decisions, Object.keys(state).length, "cites", source].join(" "));
            }
        }
    }
    assert.deepEqual(wrong, []);
    assert.equal(seen.size, 4 * (3 * 2 + 3));
});

test("while a workspace reserves the creation of clients, the twin refuses a name that is taken, and a bare prediction does not know the answer", async () => {
    // The owner makes the client in row 940, and an administrator repeats its name in row 942.
    const { rows, settings } = read("spec/evidence/cassettes/elevation/developer-walk-001-20261221210901542.json"), [made, repeated] = [rows[940], rows[942]];
    const facts = { plan: made.plan, region: made.region, tokenType: made.tokenType, settings: settings[made.settings] };
    assert.deepEqual([made.role, made.status, repeated.role, repeated.status, facts.settings.onlyAdminsCreateProject], ["owner", 201, "admin", 400, true]);
    assert.deepEqual(made.request.body, repeated.request.body);
    for (const decisions of ["recorded", "model"]) {
        const owner = createClockifyEmulator({ role: "owner", decisions, rateLimit: false, ...facts }), admin = owner.asRole("admin");
        const send = (twin, { method, request: { body } }) => twin.fetch(url(owner) + "/clients", { method, body: JSON.stringify(body) });
        assert.equal((await send(owner, made)).status, made.status, decisions);
        const reply = await send(admin, repeated);
        assert.deepEqual([reply.status, (await reply.json()).code], [repeated.status, repeated.code], decisions);
        const bare = predictClockifyRequest({ method: "POST", path: url(owner) + "/clients", query: {}, body: repeated.request.body },
            { ...facts, role: "admin", workspaceId: owner.workspaceId, userId: admin.userId, seed: owner.state, scope: { kiosk: false } });
        assert.deepEqual([bare.status === "restricted", bare.http], [false, null], decisions);
    }
});

test("a malformed role leaves the local prediction unknown", () => {
    const request = { method: "PUT", path: "/workspaces/w/tags/t", body: { name: "Edited", archived: false } };
    const predict = (actor) => [
        predictClockifyResponse("tags.update", { ...context, ...actor, entity: { archived: false } }),
        predictClockifyRequest(request, { ...context, ...actor, workspaceId: "w", seed: { tags: [{ id: "t", archived: false }] } }),
    ];
    for (const result of predict({ role: "owner" })) assert.equal(result.http, 200);
    for (const role of [null, 2, {}, ["owner"], "", "+owner", "owner+", "owner+owner", "owner+unknown", combined + "+team_manager"]) {
        for (const result of predict({ role })) assert.deepEqual([result.status, result.http], ["unknown", null]);
    }
    for (const role of ["owner", combined]) {
        for (const result of predict({ role, roles: ["member"] })) assert.deepEqual([result.status, result.http], ["unknown", null]);
    }
});

test("an admin reply names the owner's recording and never claims to be observed", () => {
    const owner = predictClockifyResponse("tags.list", { ...context, role: "owner", entity: {} });
    const admin = predictClockifyResponse("tags.list", { ...context, role: "admin", entity: {} });
    assert.equal(owner.evidence, "observed");
    assert.deepEqual([admin.status, admin.http, admin.evidence, admin.httpSource], ["supported", owner.http, "inferred", owner.source]);
});

test("an answer that also counts under the settings of the second workspace keeps its source, and names a second one only beside a rule", () => {
    const settings = { ...context.settings, currencyFormat: "VALUE_SPACE_CURRENCY" };
    for (const role of ["owner", "admin"]) {
        const [first, second, bare] = [{}, { settings, twinAsks: true }, { settings }].map(own => predictClockifyResponse("tags.list", { ...context, ...own, role, entity: {} }));
        // Without the twin, which asks its measured rules first, the prediction stays unknown there.
        assert.deepEqual([first.http, bare.http], [200, null]);
        // The agreement gate stops at a second source beside a recorded row.
        assert.deepEqual(second, { ...first, evidence: "inferred" });
    }
});

test("an admin cannot borrow HTTP from an owner whose creation permission was inferred", () => {
    const file = "../../spec/evidence/cassettes/elevation/capabilities-creation-20261213063057786.json";
    const { rows, settings } = JSON.parse(readFileSync(new URL(file, import.meta.url)));
    const entity = { archived: false, managed: true, visibility: "public" };
    for (const role of ["owner", "admin"]) {
        const result = predictClockifyResponse("tasks.create", {
            ...context, entity, role, recordedSettings: "0.11", settings: settings[rows[12].settings],
        });
        assert.deepEqual([result.evidence, result.http, result.httpSource], ["inferred", null, undefined]);
    }
});

test("the local transport applies admin exceptions and leaves other targets unknown", async () => {
    const e = createClockifyEmulator({ role: "admin" });
    e.state.users.push({ ...user("boss", "WORKSPACE_ADMIN", "WORKSPACE_OWN") }, { ...user("peer", "WORKSPACE_ADMIN") });
    const before = structuredClone(e.state.users);
    const send = (path, method, body) => e.fetch(url(e) + path, { method, body: JSON.stringify(body) });
    assert.equal((await send("/users/peer/roles", "DELETE", { role: "WORKSPACE_ADMIN" })).status, 400);
    assert.equal((await send("/users/peer", "PUT", { status: "INACTIVE" })).status, 403);
    assert.equal((await send("/users/boss", "PUT", { status: "INACTIVE" })).status, 403);
    assert.equal((await send("/users/peer", "PUT", { status: "ACTIVE" })).status, 400);
    for (const [path, method, body] of [["/users/boss/roles", "DELETE", { role: "WORKSPACE_ADMIN" }],
        ["/users/" + e.fixtures.otherUserId, "PUT", { status: "INACTIVE" }]]) {
        assert.equal((await send(path, method, body)).headers.get("X-Clockify-Emulator"), "unknown");
    }
    assert.deepEqual(e.state.users, before);
});

test("an admin and a combined manager can use the in-memory transport", async () => {
    for (const role of ["admin", combined]) {
        const e = createClockifyEmulator({ role });
        assert.equal(e.role, role);
        const tags = await e.fetch(url(e) + "/tags");
        assert.equal(tags.status, 200);
        assert.equal(tags.headers.get("X-Clockify-Emulator"), "observed");
        assert.equal(e.requests.at(-1).role, role);
    }
    const bound = createClockifyEmulator();
    bound.state.users.find(row => row.id === bound.fixtures.otherUserId).roles = [{ role: "TEAM_MANAGER" }, { role: "PROJECT_MANAGER" }];
    assert.equal(bound.asUser(bound.fixtures.otherUserId, { settings: bound.settings }).role, combined);
});

const week = { period: "WEEKLY", periodStart: "2026-12-07T00:00:00.000Z" }, grant = { role: "TEAM_MANAGER", entityId: "1".repeat(24) };
/** Requests that name a person. The recordings show the refusal of a role for another person, and for the own record only that of the roles in `recorded`. */
const refusedForOthers = {
    "the own role, the own status and the own rates": [[], { "users.giveRole": grant, "users.removeRole": grant, "workspaces.updateUserStatus": { status: "INACTIVE" },
        "workspaces.updateUserHourlyRate": { amount: 1000 }, "workspaces.updateUserCostRate": { amount: 1000 } }],
    "the own time-off balance": [["member"], { "balanceAssignment.updateBalanceAssignment": { balanceChange: 1, note: "x" }, "balanceAssignment.deleteBalanceAssignment": { note: "x" } }],
    "an own submission": [["member"], { "approvals.submitForUser": { ...week, type: "TIMESHEET" }, "approvals.submitForUserWithType": week }],
    "leaving a group": [["member", "team_manager"], { "userGroups.removeMember": undefined }],
};
/** The caller with this role. The seed says whom the role covers: nobody, or the given project. */
function callerOf(e, role, projects = []) {
    const { userId } = e.asRole(role);
    if (role !== "member") e.state.users.find(({ id }) => id === userId).roles = [{ role: role.toUpperCase(), entities: projects }];
    // A caller keeps the roles that it was bound with.
    return e.asRole(role);
}

/** Sends the request of an operation and gives the status and the two marks of the answer. */
async function marksOf(caller, action, ids, body) {
    const { method, path } = operations.find(operation => operation.action === action);
    const reply = await caller.fetch(path.replace(/\{(\w+)\}/g, (_, name) => ids[name] ?? "1".repeat(24)), { method, ...(body && { body: JSON.stringify(body) }) });
    return [reply.status, reply.headers.get("X-Clockify-Emulator"), reply.headers.get("X-Clockify-Emulator-Evidence")];
}
const shown = [403, "observed", null], concluded = [403, "synthetic", "inferred"];

for (const [name, [recorded, requests]] of Object.entries(refusedForOthers)) test("a refusal that no recording shows for " + name + " is marked as inferred", async () => {
    for (const role of ["member", "team_manager", "project_manager"]) for (const [action, body] of Object.entries(requests)) {
        const e = createClockifyEmulator({ rateLimit: false }), caller = callerOf(e, role), other = e.asRole(role === "member" ? "team_manager" : "member");
        const marks = userId => marksOf(caller, action, { workspaceId: e.workspaceId, type: "TIMESHEET", userId }, body), label = role + " " + action;
        assert.deepEqual(await marks(other.userId), shown, label);
        assert.deepEqual(await marks(caller.userId), recorded.includes(role) ? shown : concluded, label);
    }
});

test("a refusal about the members of a group is marked as inferred for a person in the team of the team manager", async () => {
    for (const action of ["userGroups.removeMember", "userGroups.addMembers"]) {
        const e = createClockifyEmulator({ rateLimit: false }), [member, outsider] = ["member", "project_manager"].map(role => e.asRole(role).userId);
        const marks = (caller, userId) => marksOf(caller, action, { workspaceId: e.workspaceId, userId }, action.endsWith("addMembers") ? { userId } : undefined);
        const manager = callerOf(e, "team_manager", [{ id: member }]);
        // live-own-group.json row 14 has the team manager who leaves a group, and no row has one who joins it.
        const own = action.endsWith("addMembers") ? concluded : shown;
        assert.deepEqual([await marks(manager, member), await marks(manager, outsider), await marks(manager, manager.userId)], [concluded, shown, own], action);
        // The recordings do not say either whom the role covers, so a seed that does not say it has the recorded answer.
        delete e.state.users.find(({ id }) => id === manager.userId).roles[0].entities;
        assert.deepEqual(await marks(e.asRole("team_manager"), member), shown, action);
    }
});

test("a refusal to change a custom field of a project is marked as inferred for a project that the caller manages", async () => {
    for (const role of ["project_manager", "team_manager", "member"]) for (const [action, body] of [["customFields.updateForProject", { defaultValue: "x", status: "VISIBLE" }], ["customFields.removeFromProject"]]) {
        const e = createClockifyEmulator({ rateLimit: false }), { public: managed, hidden: other } = e.fixtures.projects;
        e.state.customFields.push({ id: "2".repeat(24), name: "Reference", type: "TXT", status: "INVISIBLE", workspaceId: e.workspaceId, entityType: "TIMEENTRY", projectDefaultValues: [] });
        e.state.projects.find(({ id }) => id === other.id).public = true;
        const caller = callerOf(e, role, role === "project_manager" ? [{ id: managed.id }] : []);
        const marks = ({ id }) => marksOf(caller, action, { workspaceId: e.workspaceId, projectId: id, customFieldId: "2".repeat(24) }, body), label = role + " " + action;
        assert.deepEqual(await marks(other), shown, label);
        assert.deepEqual(await marks(managed), role === "project_manager" ? concluded : shown, label);
    }
});

test("every recorded timer before the cutoff is unlocked until it stops", () => {
    for (const name of ["automatic-20261215210538862", "fixed-20261215210326909"]) {
        const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/cassettes/elevation/capabilities-sweep-locks-" +
            name + ".json", import.meta.url)));
        const timers = new Set(rows.filter(row => row.method === "POST" && row.entity?.locked && row.entity.mode === "timer" &&
            row.status === 201).map(row => row.response.id));
        assert.equal(timers.size, 4);
        const views = rows.flatMap(row => [row.response].flat()).filter(item => timers.has(item?.id) && item.timeInterval);
        assert.ok(views.some(item => item.timeInterval.end));
        for (const item of views) assert.equal(item.isLocked, item.timeInterval.end !== null);
    }
});

test("a timer before the cutoff stays unlocked while it runs, then locks when stopped", async () => {
    const run = JSON.parse(readFileSync(new URL("../../spec/evidence/cassettes/elevation/" +
        "capabilities-sweep-locks-fixed-20261215210326909.json", import.meta.url)));
    const settings = run.settings[run.rows[0].settings];
    const e = createClockifyEmulator({ settings, now: "2026-12-15T21:00:00Z", rateLimit: false, seed: {
        projects: [{ id: "work", name: "Work", public: true, memberships: [] }],
        tasks: [{ id: "step", name: "Step", projectId: "work", status: "ACTIVE" }], tags: [{ id: "label", name: "Label" }],
    } });
    const send = async (path, method, body) => {
        const response = await e.fetch(url(e) + path, { method, body: JSON.stringify(body) });
        assert.equal(response.headers.get("X-Clockify-Emulator"), "observed");
        return response.json();
    };
    const timer = await send("/time-entries", "POST", { billable: false, description: "Before", projectId: "work",
        start: "2026-12-13T06:00:00.000Z", tagIds: ["label"], taskId: "step" });
    assert.equal(timer.isLocked, false);
    assert.equal(e.state.entries.find(row => row.id === timer.id).isLocked, false);
    const stopped = await send("/user/" + e.userId + "/time-entries", "PATCH", { end: "2026-12-13T06:01:00.000Z" });
    assert.equal(stopped.isLocked, true);
});

test("a plan below Pro answers each role as measured where the role and the feature exist", async () => {
    const actions = ["projects.list", "projects.create", "tags.create", "clients.list"];
    for (const role of ["owner", "member", "project_manager", "team_manager"]) {
        const measured = actions.map(action => predictClockifyResponse(action, { ...context, role, entity: {} }));
        for (const plan of ["FREE", "BASIC", "STANDARD"]) {
            const lacking = (role === "project_manager" && plan === "FREE") || (role === "team_manager" && plan !== "STANDARD");
            for (const [index, action] of actions.entries()) {
                const lower = predictClockifyResponse(action, { ...context, plan, role, entity: {} });
                if (lacking) {
                    assert.equal(lower.status, "unknown", plan + " " + role + " " + action);
                    assert.match(lower.reason, /role does not exist on/);
                    assert.equal(lower.match.plan.inheritanceSource, "spec/model/plans.json#/roles");
                    continue;
                }
                assert.equal(lower.status, measured[index].status, plan + " " + role + " " + action);
                assert.equal(lower.http, measured[index].http, plan + " " + role + " " + action);
                if (lower.evidence === "observed") {
                    assert.equal(lower.match.plan.inheritanceSource, "spec/model/plans.json#/roles");
                }
            }
        }
    }
});

test("a plan below Pro refuses a feature it lacks with the documented gate, and over HTTP with the recorded refusal", async () => {
    const gate = predictClockifyResponse("approvals.list", { ...context, plan: "BASIC", role: "member", entity: {} });
    assert.equal(gate.status, "restricted");
    assert.equal(gate.evidence, "documented");
    assert.equal(gate.requiredPlan, "STANDARD");
    const e = createClockifyEmulator({ plan: "FREE", role: "member", rateLimit: false });
    const projects = await e.fetch(url(e) + "/projects");
    assert.equal(projects.status, 200);
    // The refusals are recorded with the owner's key, so another role gets the same answer as inferred.
    const shared = await e.fetch(url(e) + "/shared-reports");
    assert.equal(shared.status, 400);
    assert.equal(shared.headers.get("X-Clockify-Emulator-Evidence"), "inferred");
});
