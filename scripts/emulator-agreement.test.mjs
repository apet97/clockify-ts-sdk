import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { checkFiles, checkProvenance, compareTagDelivery, compareTimeEntryDelivery, partition, recordingReplay, renderJson, scorecard, updateDocumentation } from "./emulator-agreement.mjs";
import { outcomeClaims } from "./emulator-agreement-claims.mjs";
import { compareRecording, entryReceipts, fieldReceipts, observedSupport, operationIndex, transientReply } from "./emulator-agreement-recordings.mjs";
import { recordTotalVisibility, recordVisibility, visibilityTrial } from "./emulator-agreement-timing.mjs";
import { createClockifyEmulator } from "../testkit/emulator.mjs";
import { actorTiming } from "../testkit/test/actor-timing-fixture.mjs";

const folder = "spec/evidence/cassettes/elevation/";
const compactRun = JSON.parse(readFileSync(new URL("../" + folder + "capabilities-baseline-20261213022839566.json", import.meta.url)));
const training = folder + "capabilities-baseline-1.json";
const source = training + "#rows/1";
const workspaceId = "1".padStart(24, "0"), actor = "2".padStart(24, "0"), project = "3".padStart(24, "0");
const root = "/workspaces/{workspaceId}";
const routes = [
    ["workspaces.get", "GET", ""],
    ["users.list", "GET", "/users"],
    ["timeOff.submit", "POST", "/time-off/policies/{policyId}/requests"],
    ["timeOff.withdraw", "DELETE", "/time-off/policies/{policyId}/requests/{requestId}"],
    ["timeOff.changeTimeOffRequestStatus", "PATCH", "/time-off/policies/{policyId}/requests/{requestId}"],
    ["timeOff.list", "POST", "/time-off/requests"],
    ["timeOffPolicies.create", "POST", "/time-off/policies"],
    ["timeOffPolicies.list", "GET", "/time-off/policies"],
    ["approvals.list", "GET", "/approval-requests"],
    ["users.giveRole", "POST", "/users/{userId}/roles"],
    ["workspaces.updateUserStatus", "PUT", "/users/{userId}"],
    ["users.removeRole", "DELETE", "/users/{userId}/roles"],
    ["users.filterWorkspaceUsers", "POST", "/users/info"],
    ["users.findUserTeamManagers", "GET", "/users/{userId}/managers"],
    ["webhooks.list", "GET", "/webhooks"],
    ["expenseCategories.list", "GET", "/expenses/categories"],
    ["scheduling.list", "GET", "/scheduling/assignments/all"],
    ["scheduling.createRecurring", "POST", "/scheduling/assignments/recurring"],
    ["clients.create", "POST", "/clients"],
    ["clients.update", "PUT", "/clients/{clientId}"],
    ["invoices.filter", "POST", "/invoices/info"],
    ["invoices.get", "GET", "/invoices/{invoiceId}"],
    ["invoicePayments.list", "GET", "/invoices/{invoiceId}/payments"],
    ["invoicePayments.create", "POST", "/invoices/{invoiceId}/payments"],
    ["invoicePayments.delete", "DELETE", "/invoices/{invoiceId}/payments/{paymentId}"],
    ["tags.create", "POST", "/tags"],
    ["holidays.delete", "DELETE", "/holidays/{holidayId}"],
    ["memberProfiles.get", "GET", "/member-profile/{userId}"],
    ["invoices.create", "POST", "/invoices"],
    ["invoices.duplicate", "POST", "/invoices/{invoiceId}/duplicate"],
    ["invoiceItems.create", "POST", "/invoices/{invoiceId}/items"],
    ["invoiceItems.delete", "DELETE", "/invoices/{invoiceId}/items/{order}"],
    ["expenseCategories.create", "POST", "/expenses/categories"],
    ["expenses.create", "POST", "/expenses"],
    ["expenses.update", "PUT", "/expenses/{expenseId}"],
    ["expenses.get", "GET", "/expenses/{expenseId}"],
    ["projects.create", "POST", "/projects"],
    ["projects.list", "GET", "/projects"],
    ["projects.get", "GET", "/projects/{projectId}"],
    ["projects.update", "PUT", "/projects/{projectId}"],
    ["projects.updateTemplate", "PATCH", "/projects/{projectId}/template"],
    ["templateDeprecated.getTemplates", "GET", "/templates"],
    ["templateDeprecated.createMany", "POST", "/templates"],
    ["templateDeprecated.getTemplate", "GET", "/templates/{templateId}"],
    ["templateDeprecated.update", "PATCH", "/templates/{templateId}"],
    ["templateDeprecated.delete1", "DELETE", "/templates/{templateId}"],
    ["projects.delete", "DELETE", "/projects/{projectId}"],
    ["customFields.createForWorkspace", "POST", "/custom-fields"],
    ["customFields.listForWorkspace", "GET", "/custom-fields"],
    ["customFields.listForProject", "GET", "/projects/{projectId}/custom-fields"],
    ["customFields.updateForProject", "PATCH", "/projects/{projectId}/custom-fields/{customFieldId}"],
    ["userGroups.create", "POST", "/user-groups"],
    ["sharedReports.list", "GET", "/shared-reports"],
    ["sharedReports.create", "POST", "/shared-reports"],
    ["sharedReports.delete", "DELETE", "/shared-reports/{sharedReportId}"],
    ["timeEntries.create", "POST", "/time-entries"],
    ["timeEntries.get", "GET", "/time-entries/{timeEntryId}"],
    ["timeEntries.delete", "DELETE", "/time-entries/{timeEntryId}"],
    ["timeEntries.update", "PUT", "/time-entries/{timeEntryId}"],
    ["timeEntries.listForUser", "GET", "/user/{userId}/time-entries"],
    ["timeEntries.updateForUser", "PATCH", "/user/{userId}/time-entries"],
    ["timeEntries.deleteMany", "DELETE", "/user/{userId}/time-entries"],
    ["timeEntries.markInvoiced", "PATCH", "/time-entries/invoiced"],
    ["reports.weekly", "POST", "/reports/weekly"],
    ["reports.detailed", "POST", "/reports/detailed"],
    ["auditLogReport.search", "POST", "/audit-log"],
    ["tasks.create", "POST", "/projects/{projectId}/tasks"],
    ["tasks.list", "GET", "/projects/{projectId}/tasks"],
    ["tasks.get", "GET", "/projects/{projectId}/tasks/{taskId}"],
].map(([name, method, path]) => ({ sdk: "client." + name, method, path: root + path, operationId: name }));
const actionFor = operationIndex(routes);
const reply = (status, http, code = null) => ({ status, http, code, ...(status !== "unknown" && { source }) });
const accepted = reply("supported", 201);
const abstain = reply("unknown", null);
const largeProfile = { forceDescription: false,
    ...Object.fromEntries(Array.from({ length: 63 }, (_, i) => ["setting" + i, true])) };

function call(action, overrides = {}) {
    const { method, path, operationId } = routes.find(route => route.operationId === action);
    const request = { path: path.replace("{workspaceId}", workspaceId).replace("{projectId}", project)
        .replace("{userId}", actor).replace("{sharedReportId}", project).replace("{invoiceId}", project), query: {} };
    return { method, path, operationId, request, settings: "before", plan: "TRIAL", role: "owner",
        region: "global", tokenType: "apiKey", case: "probe", status: 200, response: null, ...overrides };
}

const snapshot = call("workspaces.get", { response: { id: workspaceId, workspaceSettings: largeProfile } });
const updatedSnapshot = call("workspaces.get", { settings: "after",
    response: { id: workspaceId, workspaceSettings: { ...largeProfile, forceDescription: true } } });
const roster = call("users.list", { response: [{ id: actor, status: "ACTIVE",
    roles: [{ role: "WORKSPACE_OWN" }, { role: "WORKSPACE_ADMIN" }] }] });
const double = () => ({ configure() {}, state: { invoices: [], expenses: [] } });
const noTransport = () => ({ ...double(), fetch: async () =>
    new Response(null, { status: 501, headers: { "X-Clockify-Emulator": "unknown" } }) });

async function collect(rows, options = {}) {
    const run = { settings: { before: options.settings ?? largeProfile, after: { ...largeProfile, forceDescription: true } },
        recordedAt: options.recordedAt, rows };
    const { createClockifyEmulator = () => assert.fail("unexpected transport call"), ...answers } = options.model ?? {};
    const model = { predictClockifyResponse: () => abstain, predictClockifyRequest: () => abstain, ...answers,
        createClockifyEmulator: (settings) => ({ ...double(), ...createClockifyEmulator(settings) }) };
    return Array.fromAsync(compareRecording({ run, source: options.recording, model, historical: options.historical, actionFor, claims: options.claims, wanted: options.wanted }));
}

test("historical requests use the exact named scenario and keep skipped prerequisites in the denominator", async () => {
    const item = { role: "member", plan: "TRIAL", profile: "a", method: "GET", case: "project.list",
        route: root + "/projects?hydrated=true", status: 403, code: 501 };
    const seen = [];
    const rows = await collect([item, { ...item, status: null, observed: "prerequisite_missing" }], {
        historical: true,
        model: { predictClockifyResponse(action, context) {
            seen.push([action, context]);
            return reply("restricted", 403, 999);
        } },
    });
    assert.deepEqual(seen, [["projects.list", { role: "member", plan: "TRIAL", region: "global",
        tokenType: "apiKey", historical: { profile: "a", case: "project.list" } }]]);
    assert.equal(rows[0].results.http, true);
    assert.equal(rows[0].results.support, true);
    assert.equal(rows[0].results.code, false);
    assert.equal(rows[1].results.http, "prerequisite-missing");
    assert.throws(() => actionFor({ ...item, operationId: "projects.create" }), /unrecognized/);
});

test("role grants and removals retain assignedRole only when it agrees with the request", async () => {
    const entity = { assignedRole: "PROJECT_MANAGER" };
    for (const action of ["users.giveRole", "users.removeRole"]) {
        const item = call(action, { entity });
        const change = (role) => ({ ...item, request: { ...item.request, body: { role } } });
        const seen = [];
        const rows = await collect([snapshot, change("PROJECT_MANAGER"), change("TEAM_MANAGER")], {
            model: { predictClockifyResponse(name, context) { seen.push([name, context.entity]); return accepted; } },
        });
        assert.deepEqual(seen, [[action, entity]]);
        assert.equal(rows[2].results.http, "missing-or-conflicting-request-facts");
    }
});

test("a conflicting owner snapshot invalidates the prior workspace until a fresh matching read", async () => {
    const item = call("projects.create", { status: 201, entity: {} });
    const model = { predictClockifyResponse: () => accepted, predictClockifyRequest: () => accepted };
    for (const wrong of [{ id: project }, { featureSubscriptionType: "FREE" },
        { workspaceSettings: { forceDescription: true } }]) {
        const invalid = { ...snapshot, response: { ...snapshot.response, ...wrong } };
        const rows = await collect([snapshot, item, invalid, item, snapshot, item], { model });
        assert.equal(rows[1].results.http, true);
        assert.equal(rows[3].results.http, "no-prior-workspace-snapshot");
        assert.equal(rows[5].results.http, true);
    }
    const sorted = ["OWNER", "TEAM_MANAGER"];
    const withOrder = { ...largeProfile, approvalSettings: { approvalRoles: sorted } };
    const source = { ...snapshot, response: { ...snapshot.response, workspaceSettings: {
        ...withOrder, approvalSettings: { approvalRoles: sorted.toReversed() },
    } } };
    assert.equal((await collect([source, item], { model, settings: withOrder }))[1].results.http, true);
});

test("a workspace read that masks its plan still sets up the rows after it, for the owner and for another role", async () => {
    // A developer session masks the billing plan ("ENTERPRISE_YEAR_2021") and names the plan on each row.
    const masked = { ...snapshot, response: { id: workspaceId, featureSubscriptionType: "redacted", workspaceSettings: largeProfile } };
    const role = "member", own = { ...largeProfile, setting1: false }, seen = [];
    const list = call("projects.list", { role });
    const rows = await collect([masked, list,
        call("workspaces.get", { role, response: { ...masked.response, workspaceSettings: own } }), list], { model: {
        predictClockifyRequest(request, { settings }) {
            if (request.path.endsWith("/projects")) seen.push(settings.setting1);
            return reply("supported", 200);
        },
    } });
    assert.equal(rows[1].results.http, true);
    assert.deepEqual(seen, [largeProfile.setting1, false]);
});

test("an owner read that masks its plan confirms the workspace, and one that shows another plan does not", async () => {
    const usd = { id: "4".padStart(24, "0"), code: "USD", isDefault: true };
    const reached = async (featureSubscriptionType) => {
        const workspace = { ...snapshot, response: { ...snapshot.response, featureSubscriptionType, currencies: [usd] } };
        const created = call("invoices.create", { status: 201, response: { id: project } });
        const rows = await collect([workspace, roster, created, call("invoices.get")], { model: { createClockifyEmulator: () => ({
            ...noTransport(), workspace: { currencies: [{ id: "fixture" }] } }) } });
        return rows.at(-1).results.transport;
    };
    // An invoice is only sent on a confirmed workspace. The emulator here answers nothing.
    assert.equal(await reached("TRIAL"), "transport-abstained");
    assert.equal(await reached("redacted"), "transport-abstained");
    assert.notEqual(await reached("FREE"), "transport-abstained");
});

test("a response, annotation or later settings snapshot cannot change the input to its own prediction", async () => {
    const create = call("projects.create", { entity: {}, status: 201, response: { name: "hidden observation" } });
    const seen = [];
    const rows = await collect([
        snapshot, create, { ...create, status: 403, code: 501, case: "attempt", observed: "http-403" },
        call("workspaces.get", { entity: {}, settings: "after", response: { workspaceSettings: { forceDescription: true } } }),
        { ...create, settings: "after" },
    ], { model: { predictClockifyResponse(action, context) { seen.push([action, context]); return accepted; } } });
    assert.equal(rows[0].results.http, "no-prior-workspace-snapshot");
    assert.equal(seen.length, 4);
    assert.deepEqual(seen[0], seen[1]);
    assert.deepEqual(seen[0][1], { role: "owner", region: "global", tokenType: "apiKey", plan: "TRIAL",
        settings: largeProfile, entity: {} });
    assert.equal(seen[2][1].settings.forceDescription, false);
    assert.equal(seen[3][1].settings.forceDescription, true);
    assert.equal(rows[1].results.http, true);
    assert.equal(rows[2].results.http, false);
    assert.equal(rows[2].results.support, false);
    assert.equal(JSON.stringify(rows).includes("hidden observation"), false);
});

test("request inference sees only confirmed earlier targets, with isolation between recordings", async () => {
    const seen = [], paths = [];
    const model = {
        predictClockifyRequest(request, context) {
            seen.push({ request, user: context.userId, projects: context.seed.projects.map(r => r.id) });
            return abstain;
        },
        createClockifyEmulator() {
            return { fetch: async path => {
                paths.push(path);
                return new Response(null, { status: 501, headers: { "X-Clockify-Emulator": "unknown" } });
            } };
        },
    };
    const create = call("projects.create", { status: 201, response: { id: project, public: true } });
    const remove = call("projects.delete");
    const read = call("projects.get");
    read.request.query = { type: ["TAGS", "PROJECTS"] };
    const rows = await collect([snapshot, roster, create, read, { ...remove, status: 403 }, remove, read,
        call("projects.list", { status: null })], { model });
    await collect([snapshot, read], { model });
    assert.deepEqual(seen.map(item => item.projects), [[], [], [project], [project], [project], [], []]);
    assert.equal(seen[1].user, actor);
    assert.equal(seen.at(-1).user, undefined);
    assert.deepEqual(seen[2].request, { method: "GET", path: read.request.path, query: read.request.query });
    assert.ok(paths.includes(read.request.path + "?type=TAGS&type=PROJECTS"));
    assert.equal(rows[2].results.transport, "transport-abstained");
    assert.equal(rows.at(-1).results.http, "no-response");
});

test("a filtered replay predicts only the chosen operation and still learns from the rows it skips", async () => {
    const seen = [];
    const model = {
        predictClockifyRequest(request, context) {
            seen.push([request.method, context.seed.projects.map(row => row.id)]);
            return abstain;
        },
        createClockifyEmulator: noTransport,
    };
    const create = call("projects.create", { status: 201, response: { id: project, public: true } });
    const rows = [snapshot, roster, create, call("projects.get")];
    const full = await collect(rows, { model });
    seen.length = 0;
    const filtered = await collect(rows, { model, wanted: action => action === "projects.get" });
    assert.deepEqual(seen, [["GET", [project]]]);
    assert.deepEqual(filtered.at(-1), full.at(-1));
    assert.deepEqual(filtered.slice(1, -1).map(row => row.results.http), ["not-selected", "not-selected"]);
    const [historical] = await collect([call("projects.get")], { model, historical: true, wanted: () => false });
    assert.equal(historical.results.http, "not-selected");
});

test("a filtered replay of a real recording gives the chosen operations the verdicts of the full gate", async () => {
    const model = await import("../testkit/emulator.mjs");
    const file = folder + "capabilities-sweep-compact-duration-20261214072344371.json";
    const chosen = ({ action }) => /^(?:timeEntries|tags)\./.test(action);
    const full = await recordingReplay(model)(file);
    const filtered = await recordingReplay(model, ["timeEntries.", "tags."])(file);
    assert.ok(full.filter(chosen).length > 100);
    assert.deepEqual(filtered.filter(chosen), full.filter(chosen));
    const others = filtered.filter(row => !chosen(row));
    assert.ok(others.length && others.every(row => Object.values(row.results).every(result => typeof result === "string")));
});

test("a read preserves earlier evidence of a client-free project but an edit invalidates it", async () => {
    const prior = { ...snapshot, response: { ...snapshot.response, featureSubscriptionType: "TRIAL" } };
    const projectRow = { workspaceId, id: project, public: true, name: "Fresh", clientId: "redacted" };
    const create = call("projects.create", { status: 201, response: projectRow });
    create.request.body = { name: "Fresh", isPublic: true, billable: false };
    const toggle = call("projects.updateTemplate", { response: { ...projectRow, template: true } });
    toggle.request.body = { isTemplate: true };
    const read = call("projects.get", { response: projectRow });
    const update = call("projects.update", { response: projectRow });
    update.request.body = { name: "Fresh", clientId: "redacted" };
    const masks = [];
    const model = { createClockifyEmulator: noTransport, predictClockifyRequest(request, { seed }) {
        if (request.path.endsWith("/template")) masks.push(seed.projects[0].clientId);
        return abstain;
    } };
    await collect([prior, roster, create, read, toggle, update, read, toggle], { model });
    await collect([prior, roster, read, toggle], { model });
    assert.deepEqual(masks, [undefined, "redacted", "redacted"]);
});

test("a filtered template search never supplies a caller's full inventory", async () => {
    const list = call("templateDeprecated.getTemplates", { response: [] });
    const filtered = { ...list, request: { ...list.request, query: { name: "Schedule", "page-size": "1" } } };
    const seeded = [];
    await collect([snapshot, roster, filtered, list, filtered], { model: {
        createClockifyEmulator: noTransport,
        predictClockifyRequest(request, { seed }) {
            if (request.path.endsWith("/templates")) seeded.push(seed.templates);
            return abstain;
        },
    } });
    assert.deepEqual(seeded, [undefined, undefined, []]);
});

test("only an earlier verified read or edit can confirm a DELETE target", async () => {
    const before = { ...largeProfile, automaticLock: null, lockTimeEntries: null };
    const owner = call("workspaces.get", { response: { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: before } });
    const entry = { id: project, userId: actor, workspaceId, type: "REGULAR", billable: false, isLocked: false,
        description: "Meeting", customFieldValues: [], projectId: null, taskId: null, tagIds: null,
        timeInterval: { start: "2026-12-14T08:00:00Z", end: "2026-12-14T08:01:00Z" } };
    const create = call("timeEntries.create", { status: 201, response: entry });
    const read = call("timeEntries.get", { response: entry });
    const update = call("timeEntries.update", { response: entry });
    const remove = call("timeEntries.delete", { status: 204 });
    for (const row of [read, update, remove]) row.request.path = row.request.path.replace("{timeEntryId}", entry.id);
    const history = (...prior) => ({ settings: { before }, rows: [owner, roster, create, ...prior, remove] });
    const memberRead = { ...read, role: "member" };
    const otherEdit = { ...update, role: "team_manager" };
    const refusedEdit = { ...otherEdit, status: 403, response: null };
    const mark = call("timeEntries.markInvoiced", { status: 204 });
    mark.request.body = { timeEntryIds: [entry.id], invoiced: true };
    for (const prior of [[], [{ ...read, status: 404 }], [{ ...read, response: { ...entry, id: actor } }],
        [{ ...read, request: { path: read.request.path.replace(entry.id, actor), query: {} } }],
        [memberRead], [otherEdit], [read, otherEdit], [read, mark],
        [{ ...read, plan: "PRO" }], [{ ...read, response: { ...entry, isLocked: true } }]]) {
        assert.deepEqual([...entryReceipts(history(...prior), actionFor)], []);
    }
    for (const row of [memberRead, refusedEdit]) {
        const [control] = entryReceipts(history(read, row), actionFor);
        assert.equal(control.prior, 3);
    }
    for (const prior of [read, update]) {
        const [control] = entryReceipts(history(prior), actionFor);
        assert.equal(control.index, 4);
        assert.equal(control.prior, 3);
        assert.equal(control.status, 204);
    }
    const future = history();
    future.rows.push(read);
    assert.deepEqual([...entryReceipts(future, actionFor)], []);

    const observed = [];
    const model = {
        createClockifyEmulator: noTransport,
        predictClockifyRequest(request, context) {
            if (request.method === "DELETE") observed.push(structuredClone(context.entryReceipt));
            return abstain;
        },
    };
    const denied = history(read);
    denied.rows[4] = { ...remove, status: 400, response: { code: 501 } };
    const [control] = entryReceipts(denied, actionFor);
    assert.equal(control.status, 400);
    for (const run of [history(), history(read), denied, history(memberRead), history(read, otherEdit),
        history(read, memberRead), history(read, refusedEdit), history(read, mark)]) {
        await Array.fromAsync(compareRecording({ run, model, actionFor }));
    }
    const confirmation = { method: "GET", status: 200, entry };
    assert.deepEqual(observed, [undefined, confirmation, confirmation, undefined, undefined, confirmation, confirmation, undefined]);
});

test("a narrow user lookup preserves an earlier roster and cannot supply an absent role", async () => {
    const users = call("users.list", { response: [{ id: actor, status: "ACTIVE", name: "Owner",
        roles: [{ role: "WORKSPACE_OWN" }, { role: "WORKSPACE_ADMIN" }] }] });
    const filtered = call("users.filterWorkspaceUsers", { response: [{ id: actor, name: "Updated" }] });
    const managers = call("users.findUserTeamManagers", { response: [{ id: actor }] });
    const check = call("projects.list");
    const seen = [];
    await collect([snapshot, filtered, check, users, filtered, managers, check], { model: {
        createClockifyEmulator: noTransport,
        predictClockifyRequest(request, context) {
            if (request.path.endsWith("/projects")) seen.push(context.seed.users[0]);
            return abstain;
        },
    } });
    assert.equal(seen[0].roles, undefined);
    assert.deepEqual(seen[1], { ...users.response[0], name: "Updated" });
});

test("an incomplete or stale owner assignment cannot establish a benchmark caller", async () => {
    const check = call("webhooks.list");
    for (const override of [{ roles: [{ role: "WORKSPACE_OWN" }] }, { status: "INACTIVE" }, { roles: undefined }]) {
        const missing = call("users.list", { response: [{ ...roster.response[0], ...override }] });
        for (const earlier of [[], [roster]]) {
            const rows = await collect([snapshot, ...earlier, missing, check], { model: { createClockifyEmulator: noTransport } });
            assert.equal(rows.at(-1).results.transport, "actor-not-established");
        }
    }
});

test("the manager's grant uses an earlier confirmed entry owner even when the current reply is different", async () => {
    const target = "5".padStart(24, "0");
    const first = call("timeEntries.create", { role: "team_manager", status: 201,
        response: { id: actor, userId: actor, timeInterval: {} } });
    const entry = { id: project, userId: target, workspaceId, timeInterval: {} };
    const read = call("timeEntries.get", { response: entry });
    const edit = call("timeEntries.update", { role: "team_manager", entity: { subject: "other", managedUser: true },
        response: { ...entry, userId: actor } });
    for (const row of [edit, read]) row.request.path = row.request.path.replace("{timeEntryId}", entry.id);
    const seen = [];
    await collect([snapshot, first, read, edit], { model: {
        createClockifyEmulator(options) {
            if (options.scope.managedUser) seen.push(options.scope.userId);
            return noTransport();
        },
    } });
    assert.deepEqual(seen, [target]);
});

test("field setup verifies the saved definition and conflicting override reads veto their earlier shape", () => {
    const owner = { ...snapshot, response: { ...snapshot.response, featureSubscriptionType: "TRIAL" } };
    const id = "5".padStart(24, "0");
    const body = { name: "Cost center", type: "TXT", entityType: "TIMEENTRY", required: false, status: "INACTIVE" };
    const field = { ...body, id, workspaceId, onlyAdminCanEdit: false };
    const create = call("customFields.createForWorkspace", { status: 201, response: field });
    create.request.body = body;
    const target = call("projects.get", { response: { workspaceId, id: project, public: true, archived: false } });
    const patch = call("customFields.updateForProject", { response: field });
    patch.request.path = patch.request.path.replace("{customFieldId}", id);
    patch.request.body = { status: "VISIBLE", defaultValue: "Value" };
    const read = call("customFields.listForProject", { response: [field] });
    read.request.query = { "entity-type": "TIMEENTRY" };
    const controls = (...rows) => [...fieldReceipts({ settings: { before: largeProfile }, rows }, actionFor)];
    assert.deepEqual(controls(owner, create), []);
    assert.deepEqual(controls(owner, roster, target, patch), []);
    assert.deepEqual(controls(owner, roster, create, patch).map(row => row.index), [2]);
    const [wrong] = controls(owner, roster, { ...create, response: { ...field, status: "VISIBLE" } });
    assert.equal(wrong.status, null);
    const receipts = controls(owner, roster, target, create, patch, read, { ...read, response: [] });
    assert.deepEqual(receipts.map(receipt => receipt.status), [201, 200, 200, null]);
    assert.equal(receipts.at(-1).shape, receipts.at(-2).shape);
    assert.doesNotMatch(JSON.stringify(receipts), /Cost center|Value/);
});

async function compareBody(action, observed, predicted) {
    const target = call(action, { response: observed });
    target.request.path = target.request.path.replace("{timeEntryId}", project);
    const rows = await collect([snapshot, roster, target], { model: {
        createClockifyEmulator: () => ({ requests: [{ action, source }], fetch: async () =>
            Response.json(predicted, { headers: { "X-Clockify-Emulator": "observed" } }) }),
    } });
    const check = rows.at(-1);
    assert.equal(check.results.transport, true);
    return check;
}

test("a correct GET status can conceal a different project or task duration", async () => {
    const owner = call("workspaces.get", { response: { ...snapshot.response, featureSubscriptionType: "TRIAL" } });
    const taskId = "4".padStart(24, "0");
    const create = call("projects.create", { status: 201,
        response: { id: project, workspaceId, public: true, name: "New", duration: "PT0S" } });
    create.request.body = { name: "New", isPublic: true };
    const add = call("tasks.create", { status: 201,
        response: { id: taskId, projectId: project, status: "ACTIVE", name: "Testing", duration: "PT0S" } });
    add.request.body = { name: "Testing" };
    const projectTotal = call("projects.get", { response: { id: project, duration: "PT4M" } });
    const taskTotal = call("tasks.get", { response: { id: taskId, projectId: project, duration: "PT1M" } });
    taskTotal.request.path = taskTotal.request.path.replace("{taskId}", taskId);
    const code = { headers: { "X-Clockify-Emulator": "observed" } };
    let reply = { id: taskId, duration: "PT0S" };
    const model = { createClockifyEmulator: () => {
        const requests = [];
        return { requests, fetch: async path => {
            if (!path.endsWith(project) && !path.endsWith(taskId)) return noTransport().fetch();
            const task = path.endsWith(taskId);
            requests.push({ action: task ? "tasks.get" : "projects.get", source });
            return Response.json(task ? reply : { id: project, duration: "PT0S" }, code);
        } };
    } };
    const rows = await collect([owner, roster, create, add, projectTotal, taskTotal], { model });
    for (const item of rows.slice(-2)) {
        assert.equal(item.results.transport, true);
        assert.equal(item.results.fields, false);
        assert.deepEqual(item.differingFields, ["duration"]);
    }
    const listed = call("tasks.list", { response: [{ ...add.response, duration: null }] });
    const seeded = { createClockifyEmulator: ({ seed }) => {
        const requests = [];
        return { requests, fetch: async path => {
            if (!path.endsWith(taskId)) return noTransport().fetch();
            requests.push({ action: "tasks.get", source });
            return Response.json(seed.tasks[0], code);
        } };
    } };
    const projected = await collect([owner, roster, create, add, listed, { ...taskTotal, response: add.response }],
        { model: seeded });
    assert.equal(projected.at(-1).results.fields, true);
    reply = { id: taskId, duration: null };
    const hidden = await collect([owner, roster, create, add, { ...taskTotal,
        response: { id: taskId, projectId: project, duration: null } }], { model });
    assert.equal(hidden.at(-1).results.fields, true);
    reply = { id: project, duration: "PT1M" };
    const wrong = await collect([owner, roster, create, add, taskTotal], { model });
    assert.deepEqual(wrong.at(-1).differingFields, ["id"]);
    const unknown = await collect([owner, roster, projectTotal], { model });
    assert.equal(typeof unknown.at(-1).results.fields, "string");
    const masked = await collect([owner, roster, create, { ...projectTotal,
        response: { id: project, duration: "redacted" } }], { model });
    assert.equal(typeof masked.at(-1).results.fields, "string");
});

test("field agreement detects edits of the wrong target without comparing fresh IDs", async () => {
    const wrong = "4".padStart(24, "0");
    for (const action of ["timeEntries.update", "projects.update", "timeEntries.updateForUser"]) {
        const observed = { id: project, billable: true };
        const check = await compareBody(action, observed, { ...observed, id: wrong });
        assert.equal(check.results.fields, false);
        assert.deepEqual(check.differingFields, ["id"]);
    }
    const created = await compareBody("projects.create", { id: project, name: "sample" }, { id: wrong, name: "sample" });
    assert.equal(created.results.fields, true);
});

test("field agreement consumes each matching list target once in either response order", async () => {
    const first = { id: project, billable: false, name: "Test", workspaceId };
    const second = { ...first, id: "4".padStart(24, "0") };
    for (const action of ["scheduling.list", "customFields.listForWorkspace", "expenseCategories.list", "timeEntries.deleteMany"]) {
        const wrap = list => action === "expenseCategories.list" ? { categories: list, count: 2 } : list;
        const both = wrap([first, second]);
        const repeated = wrap([first, first]);
        assert.equal((await compareBody(action, both, wrap([second, first]))).results.fields, true);
        assert.deepEqual((await compareBody(action, repeated, both)).differingFields, ["id"]);
        assert.deepEqual((await compareBody(action, both, repeated)).differingFields, ["id"]);
    }
});

test("the field benchmark checks the stored requirement and the prior list target, excluding fresh generated IDs", async () => {
    const id = "5".padStart(24, "0");
    const body = { name: "Internal label", type: "TXT", entityType: "TIMEENTRY", required: true,
        onlyAdminCanEdit: false, status: "VISIBLE" };
    const field = { ...body, id, workspaceId, required: false };
    const create = call("customFields.createForWorkspace", { status: 201, response: field });
    create.request.body = body;
    const list = call("customFields.listForWorkspace", { response: [field] });
    const seen = [];
    const rows = await collect([snapshot, roster, create, list], { model: {
        createClockifyEmulator({ seed }) {
            const creating = !seed.customFields.length;
            seen.push(seed.customFields.map(item => item.required));
            const action = creating ? "customFields.createForWorkspace" : "customFields.listForWorkspace";
            return { requests: [{ action, source }], fetch: async () => Response.json(
                creating ? { ...field, id: "generated", required: true } : [{ ...field, id: "wrong" }],
                { status: creating ? 201 : 200, headers: { "X-Clockify-Emulator": "observed" } },
            ) };
        },
    } });
    assert.deepEqual(seen, [[], [false]]);
    assert.deepEqual(rows[2].differingFields, ["required"]);
    assert.deepEqual(rows[3].differingFields, ["id"]);
    assert.doesNotMatch(JSON.stringify(rows), /Internal label|generated/);
});

test("a delayed assignment list stays a disagreement and cannot erase a confirmed draft", async () => {
    const item = { id: "4".padStart(24, "0"), projectId: project, workspaceId, userId: actor, hoursPerDay: 1 };
    const create = call("scheduling.createRecurring", { status: 201, response: [item] });
    const scan = call("scheduling.list", { response: [] });
    const views = [];
    const rows = await collect([snapshot, roster, create, scan, call("scheduling.list", { response: [item] })], { model: {
        createClockifyEmulator({ seed }) {
            views.push(seed.assignments.length);
            if (!seed.assignments.length) return noTransport();
            return { requests: [{ action: "scheduling.list", source }], fetch: async () =>
                Response.json(seed.assignments, { headers: { "X-Clockify-Emulator": "observed" } }) };
        },
    } });
    assert.deepEqual(views, [0, 1, 1]);
    assert.deepEqual(rows[3].differingFields, ["length"]);
    assert.deepEqual(rows[4].differingFields, []);
});

test("category lists check counts and saved names without seeding their own responses", async () => {
    const category = { id: project, workspaceId, archived: false, name: "Mileage" };
    const response = { count: 1, categories: [category] };
    const page = call("expenseCategories.list", { response });
    const seen = [];
    const rows = await collect([snapshot, roster, page, page], { model: {
        createClockifyEmulator({ seed }) {
            seen.push(seed.expenseCategories.map(item => item.name));
            const result = seen.length === 1 ? { ...response, count: 0 }
                : { ...response, categories: [{ ...category, name: "Old name" }] };
            return { requests: [{ action: "expenseCategories.list", source }], fetch: async () => Response.json(
                result, { headers: { "X-Clockify-Emulator": "observed" } },
            ) };
        },
    } });
    assert.deepEqual(seen, [[], ["Mileage"]]);
    assert.deepEqual(rows[2].differingFields, ["count"]);
    assert.deepEqual(rows[3].differingFields, ["name"]);
    assert.doesNotMatch(JSON.stringify(rows), /Mileage|Old name/);
});

test("invoice reads check paid, items and the payments page against prior evidence only", async () => {
    const currencyId = "4".padStart(24, "0");
    const workspace = call("workspaces.get", { response: {
        ...snapshot.response, featureSubscriptionType: "TRIAL", currencies: [{ id: currencyId, code: "USD", isDefault: true }],
    } });
    const draft = { id: project, userId: actor, status: "UNSENT", amount: 0, paid: null, items: [] };
    const read = call("invoices.get", { response: draft });
    const payments = call("invoicePayments.list", { response: [], lastPage: true });
    payments.request.query = { "page-size": "5" };
    const seen = [];
    const model = { createClockifyEmulator({ seed }) {
        const requests = [], currencies = [{ id: "fixture" }];
        return { workspace: { currencies }, requests, fetch: async path => {
            if (path.endsWith("/items")) return noTransport().fetch();
            assert.equal(currencies[0].id, currencyId);
            seen.push(seed.invoices);
            const list = path.includes("/payments?");
            requests.push({ action: list ? "invoicePayments.list" : "invoices.get", source });
            return Response.json(list ? [] : draft, { headers: { "X-Clockify-Emulator": "observed", "Last-Page": "true" } });
        } };
    } };
    const withLine = { ...draft, paid: 0, items: [{ description: "Private item" }] };
    const [, , first, ...rows] = await collect([workspace, roster, read, read, payments, call("invoiceItems.create"),
        { ...read, response: withLine },
        { ...payments, response: [{ amount: 1 }], lastPage: false }, read], { model });
    assert.equal(first.results.transport, "unrecorded-state");
    assert.deepEqual(seen, [[draft], [draft], [{ id: project }], [withLine], [{ id: project, items: withLine.items }]]);
    assert.equal(rows[0].results.fields, true);
    assert.equal(rows[1].results.fields, true);
    assert.deepEqual(rows[3].differingFields, ["paid", "items"]);
    assert.deepEqual(rows[4].differingFields, ["payments", "Last-Page"]);
    assert.doesNotMatch(JSON.stringify(rows), /Private item/);
    const missing = await collect([snapshot, roster, read], { model: {
        createClockifyEmulator: () => assert.fail("a default currency cannot fill an absent workspace receipt"),
    } });
    assert.equal(missing[2].results.transport, "unrecorded-state");
});

test("a write that names a currency reaches a twin with the currencies that the workspace read showed", async () => {
    const [usd, eur] = [["4", "USD", true], ["5", "EUR", false]].map(([key, code, isDefault]) => ({ id: key.padStart(24, "0"), code, isDefault }));
    const read = currencies => call("workspaces.get", { response: { ...snapshot.response, featureSubscriptionType: "TRIAL", currencies } });
    const create = call("clients.create", { status: 201, response: { id: project, name: "Drafts", workspaceId, archived: false } });
    create.request.body = { name: "Drafts" };
    const update = call("clients.update", { response: { ...create.response, currencyId: eur.id } });
    update.request = { path: update.request.path.replace("{clientId}", project), query: {}, body: { name: "Drafts", archived: false, currencyId: eur.id } };
    for (const [recorded, held] of [[[usd, eur], [usd, eur]], [[usd, { ...eur, isDefault: undefined }], [{ id: "fixture" }]]]) {
        let given;
        await collect([read(recorded), roster, create, update], { model: { createClockifyEmulator() {
            const workspace = { currencies: [{ id: "fixture" }] };
            return { workspace, requests: [], fetch: async path => {
                if (path.includes("/clients/")) given = [...workspace.currencies];
                return noTransport().fetch();
            } };
        } } });
        assert.deepEqual(given, held);
    }
});

test("an empty invoice filter needs a client created earlier in the same recording", async () => {
    const workspace = call("workspaces.get", { response: { ...snapshot.response,
        featureSubscriptionType: "TRIAL", currencies: [{ id: "4".padStart(24, "0"), code: "USD", isDefault: true }] } });
    const client = call("clients.create", { status: 201, response: { id: project, name: "Drafts", workspaceId, archived: false } });
    client.request.body = { name: "Drafts" };
    const page = call("invoices.filter", { response: { total: 0, invoices: [] }, lastPage: true });
    page.request.body = { clients: { contains: "CONTAINS", ids: [project], status: "ACTIVE" }, page: 1, pageSize: 1 };
    const rows = await collect([workspace, roster, page, client, page], { model: {
        createClockifyEmulator({ seed }) {
            if (!seed.clients.length) return noTransport();
            return { workspace: { currencies: [{}] }, requests: [{ action: "invoices.filter", source }],
                fetch: async () => Response.json({ total: 2, invoices: [] }, {
                    headers: { "X-Clockify-Emulator": "observed", "Last-Page": "true" },
                }) };
        },
    } });
    assert.equal(rows[2].results.transport, "unrecorded-state");
    assert.equal(rows[4].results.transport, true);
    assert.deepEqual(rows[4].differingFields, ["total"]);
});

test("wire fields are checked even when HTTP matches, with no fabricated redacted values", async () => {
    const create = call("projects.create", { status: 201,
        response: { name: "secret fixture name", clientId: "redacted", archived: false, public: true } });
    const model = {
        createClockifyEmulator({ userId, seed, rateLimit }) {
            assert.equal(userId, actor);
            assert.deepEqual(seed.projects, []);
            assert.equal(rateLimit, false);
            return {
                requests: [{ action: "projects.create", source }],
                fetch: async () => Response.json({ name: "secret fixture name", archived: false, public: false, clientId: "" },
                    { status: 201, headers: { "X-Clockify-Emulator": "observed" } }),
            };
        },
    };
    const rows = await collect([snapshot, roster, create], { model });
    assert.equal(rows[2].results.transport, true);
    assert.equal(rows[2].results.fields, false);
    assert.deepEqual(rows[2].differingFields, ["public"]);
    assert.equal(JSON.stringify(rows).includes("secret fixture name"), false);
});

test("only a verified pre-dispatch offset sets the timer replay clock", async () => {
    const defaults = { recordedAt: "2026-12-14T07:09:00Z", start: "2026-12-14T07:10:00.000Z",
        timerStart: "current", offset: 987, status: 201 };
    async function replay(overrides) {
        const { recordedAt, start, timerStart, offset, status } = { ...defaults, ...overrides };
        const row = call("timeEntries.create", {
            entity: { mode: "timer", timerStart, subject: "self", project: true, task: true, tag: true,
                taskStatus: "ACTIVE", visibility: "public", archived: false, approved: false, locked: false },
            observed: { startOffsetMs: offset, unrelated: "not a request fact" },
            status, code: status === 403 ? 4030 : null, response: { marker: "current reply " + status },
        });
        row.request.body = { start, description: "Planning", projectId: project, taskId: "4".padStart(24, "0"),
            tagIds: ["5".padStart(24, "0")], ...overrides.body };
        const decisions = [], clocks = [];
        const results = await collect([snapshot, roster, row], { recordedAt, model: {
            predictClockifyResponse(action, context) {
                decisions.push({ action, context });
                return accepted;
            },
            createClockifyEmulator(context) {
                clocks.push(context);
                return noTransport();
            },
        } });
        return { results: results[2].results, decisions, clocks };
    }
    const start = await replay({});
    const refusal = await replay({ status: 403 });
    assert.equal(start.results.http, true);
    assert.equal(refusal.results.http, false);
    assert.deepEqual(start.decisions, refusal.decisions);
    assert.deepEqual(start.clocks, refusal.clocks);
    assert.equal(start.clocks[0].now, "2026-12-14T07:10:00.987Z");
    assert.equal(start.decisions[0].context.entity.timerStart, "current");
    assert.doesNotMatch(JSON.stringify(start), /startOffsetMs|not a request fact|current reply/);
    const earlier = await replay({ timerStart: "backdated", start: "2026-12-14T07:08:55Z", offset: 65987 });
    assert.equal(earlier.clocks[0].now, start.clocks[0].now);
    assert.equal(earlier.decisions[0].context.entity.timerStart, "backdated");
    for (const invalid of [
        { offset: undefined }, { offset: 1000 }, { offset: 10.5 }, { offset: -1 }, { offset: 65100 },
        { timerStart: "backdated", offset: 64999 }, { timerStart: "backdated", offset: 66000 },
        { recordedAt: undefined }, { recordedAt: "2026-12-14T07:10:01Z" }, { start: "invalid" },
        { body: { tagIds: [] } }, { body: { taskId: undefined } }, { body: { end: "2026-12-14T07:11:01Z" } },
    ]) {
        const { results, decisions, clocks } = await replay(invalid);
        assert.equal(results.http, "missing-or-conflicting-request-facts");
        assert.deepEqual(decisions, []);
        assert.deepEqual(clocks, []);
    }
});

test("an entity annotation cannot admit nested tasks or override an assignment known before the write", async () => {
    const task = "4".padStart(24, "0");
    const nested = call("projects.create", { entity: {} });
    nested.request.body = { name: "Parent", isPublic: true, tasks: [{ name: "Nested" }] };
    const assigned = call("tasks.create", { entity: { managed: true }, status: 201,
        response: { id: task, projectId: project, status: "ACTIVE", assigneeIds: [actor], userGroupIds: [] } });
    assigned.request.body = { name: "Assigned", assigneeIds: [actor] };
    const linked = call("timeEntries.create", { entity: { mode: "manual", taskStatus: "ACTIVE" } });
    linked.request.body = { start: "2026-12-14T07:00:00Z", end: "2026-12-14T07:01:00Z", projectId: project, taskId: task };
    // The request itself is predicted, with what the replay knows, and not the annotation.
    const asked = [];
    await collect([snapshot, roster, nested, assigned, linked], { model: {
        createClockifyEmulator: noTransport,
        predictClockifyResponse: () => assert.fail("unexpected bare permission"),
        predictClockifyRequest({ body }, { seed }) {
            if (body) asked.push([body.name ?? body.taskId, seed.tasks.map(({ id, assigneeIds }) => [id, assigneeIds])]);
            return abstain;
        },
    } });
    assert.deepEqual(asked, [["Parent", []], ["Assigned", []], [task, [[task, [actor]]]]]);
});

test("only verified compact receipts opt in to replay across entity, wire and transport predictions", async () => {
    const label = compactRun.rows[0].settings;
    const compact = compactRun.settings[label];
    const actorSettings = { ...compact, onlyAdminsSeeAllTimeEntries: true };
    const actorRead = call("workspaces.get", { role: "member", response: {
        id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: actorSettings,
    } });
    const list = call("projects.list");
    const rows = [snapshot, roster, { ...list, entity: {} }, list, actorRead, { ...list, role: "member" },
        { ...actorRead, response: { ...actorRead.response, workspaceSettings: { ...actorSettings, timeOff: { active: false } } } },
        { ...list, role: "member" }].map(row => ({ ...row, settings: label }));
    const seen = [];
    const note = (route, context) => {
        seen.push([route, context.recordedSettings, context.settings.onlyAdminsSeeAllTimeEntries]);
        return abstain;
    };
    const model = {
        predictClockifyRequest(request, context) {
            return request.path.endsWith("/projects") ? note("request", context) : abstain;
        },
        predictClockifyResponse: (_, context) => note("entity", context),
        createClockifyEmulator(context) { note("transport", context); return noTransport(); },
    };
    for (const settings of [compact, { ...compact, forceTags: true }, largeProfile]) {
        const run = { schemaVersion: compactRun.schemaVersion, rows, settings: { [label]: settings } };
        rows[0] = { ...rows[0], response: { ...rows[0].response, workspaceSettings: settings } };
        seen.length = 0;
        await Array.fromAsync(compareRecording({ run, model, actionFor }));
        if (settings !== compact) {
            assert.ok(seen.length && seen.every(([, marker]) => marker === undefined));
            continue;
        }
        assert.deepEqual(seen, [
            ["entity", "0.11", false], ["transport", "0.11", false],
            ["request", "0.11", false], ["transport", "0.11", false],
            ["request", "0.11", true], ["request", undefined, true],
        ]);
    }
});

test("only prior caller settings from this workspace and profile adjust actor-specific flags", async () => {
    const role = "team_manager";
    const seen = [];
    const check = call("projects.list", { role });
    const effective = { ...largeProfile, setting1: false };
    const caller = (workspaceSettings = effective, id = workspaceId) =>
        call("workspaces.get", { role, response: { id, featureSubscriptionType: "TRIAL", workspaceSettings } });
    await collect([snapshot, check, caller(), check, { ...check, role: "member" }, snapshot, check,
        caller({ setting1: false }), check, caller(effective, project), check, caller(), check,
        updatedSnapshot, { ...check, settings: "after" }, snapshot, check],
    { model: {
        predictClockifyRequest(request, context) {
            if (request.path.endsWith("/projects")) seen.push(context.settings.setting1);
            if (context.role === role && !request.path.endsWith("/projects")) seen.push("prior:" + context.settings.setting1);
            return abstain;
        },
    } });
    assert.deepEqual(seen, [true, "prior:true", false, true, false, "prior:false", true,
        "prior:true", true, "prior:true", false, true, true]);
});

test("a list supplies no maker of a report that others can see, and never erases a confirmed creator", async () => {
    const sparse = { id: project, name: "Synthetic", type: "SUMMARY", isPublic: false,
        visibleToUsers: ["4".padStart(24, "0")], visibleToUserGroups: [] };
    const list = call("sharedReports.list", { response: { count: 1, reports: [sparse] } });
    const create = call("sharedReports.create", { response: {
        ...sparse, workspaceId, userId: actor, visibleToUsers: null, visibleToUserGroups: null,
    } });
    create.request.body = { isPublic: false };
    const seen = [];
    await collect([snapshot, list, create, list, call("sharedReports.delete", { status: 204 }), list], { model: {
        createClockifyEmulator: noTransport,
        predictClockifyRequest(request, context) {
            seen.push([context.userId, context.seed.sharedReports.map((r) => r.userId)]);
            return abstain;
        },
    } });
    // The saved report names its creator, so it names the caller of every other row, but not of its own. The list shows a report
    // without its creator.
    assert.deepEqual(seen, [[actor, []], [undefined, [undefined]], [actor, [actor]], [actor, [actor]], [actor, []]]);
});

test("a private report that names nobody belongs to the caller whose list shows it", async () => {
    const item = { id: project, name: "Synthetic", type: "SUMMARY", isPublic: false, userId: null }, nobody = { visibleToUsers: null, visibleToUserGroups: [] };
    const note = "isPrivate-true.emptyUsers-true.emptyGroups-true.linkPresent-true";
    const maker = async (reports, observed) => {
        let seen;
        await collect([snapshot, roster, call("sharedReports.list", { response: { count: reports.length, reports }, observed }), call("sharedReports.delete", { status: 204 })], { model: {
            createClockifyEmulator: noTransport,
            predictClockifyRequest(request, context) {
                seen = context.seed.sharedReports.find(report => report.id === project)?.userId;
                return abstain;
            },
        } });
        return seen;
    };
    assert.equal(await maker([{ ...item, ...nobody }]), actor);
    assert.equal(await maker([item], note), actor);
    // Somebody else can have made each of these.
    const other = { ...item, ...nobody, id: "5".padStart(24, "0") };
    for (const [reports, observed] of [[[{ ...item, ...nobody, isPublic: true }]], [[{ ...item, ...nobody, visibleToUsers: [actor] }]],
        [[{ ...item, ...nobody, visibleToUserGroups: [actor] }]], [[item]], [[{ ...item, visibleToUsers: [] }]], [[item, other], note], [[item], note.replace("Users-true", "Users-false")]]) {
        assert.equal(await maker(reports, observed), undefined, JSON.stringify([reports, observed]));
    }
});

test("a successful group receipt with an unexpected member fails the field comparison", async () => {
    const create = call("userGroups.create", { status: 201, response: { workspaceId, userIds: [] } });
    const rows = await collect([snapshot, roster, create], { model: {
        createClockifyEmulator: () => ({
            requests: [{ action: "userGroups.create", source }],
            fetch: async () => Response.json({ workspaceId, userIds: [actor] },
                { status: 201, headers: { "X-Clockify-Emulator": "observed" } }),
        }),
    } });
    assert.equal(rows[2].results.transport, true);
    assert.equal(rows[2].results.fields, false);
    assert.deepEqual(rows[2].differingFields, ["userIds"]);
});

test("the wire input distinguishes private creation from project defaults and detects contradictory labels", async () => {
    const create = (body, entity = {}) => {
        const row = call("projects.create", { status: 201, entity });
        row.request.body = { name: "Synthetic", ...body };
        return row;
    };
    const seen = [];
    const rows = await collect([snapshot, create({}), create({ isPublic: false }), create({ isPublic: true }),
        create({ isPublic: true }, { usesProjectDefault: true })], { model: {
        predictClockifyResponse(action, context) {
            seen.push(context.entity);
            return abstain;
        },
    } });
    assert.deepEqual(seen, [{ usesProjectDefault: true }, { visibility: "private" }, {}]);
    assert.equal(rows.at(-1).results.http, "missing-or-conflicting-request-facts");
});

test("explicit request facts include required fields and reject contradictions or injected answers", async () => {
    const create = call("timeEntries.create", { settings: "after", entity: { subject: "self" }, status: 400, code: 501 });
    create.request.body = { start: "2026-01-01T00:00:00Z", end: "2026-01-01T00:01:00Z" };
    const seen = [];
    const rows = await collect([updatedSnapshot, create,
        { ...create, entity: { description: true } }, { ...create, entity: { mode: "timer" } },
        { ...create, entity: { observed: "expected failure" } },
    ], { model: { predictClockifyResponse(action, context) {
        seen.push(context.entity);
        return reply("restricted", 400, 501);
    } } });
    assert.deepEqual(seen, [{ subject: "self", mode: "manual", description: false }]);
    assert.equal(rows[1].results.http, true);
    assert.equal(rows[1].results.support, "ambiguous-observation");
    for (const row of rows.slice(2)) assert.equal(row.results.http, "missing-or-conflicting-request-facts");
});

function recordedExpense() {
    const categoryId = "4".padStart(24, "0");
    const body = { amount: 1, billable: false, categoryId, userId: actor, date: "2026-12-16T11:50:00Z" };
    const dto = { id: "5".padStart(24, "0"), workspaceId, userId: actor, date: body.date, locked: false,
        billable: false, fileId: null, projectId: null, taskId: null };
    const category = call("expenseCategories.create", { status: 201,
        response: { id: categoryId, name: "Travel", archived: false, workspaceId } });
    category.request.body = { name: "Travel" };
    const create = call("expenses.create", { status: 201, response: dto });
    create.request.body = body;
    const read = call("expenses.get", { response: dto });
    const update = call("expenses.update", { response: dto, entity: {
        subject: "self", billable: false, locked: false, project: false,
    } });
    update.request.body = { ...body, changeFields: "NOTES" };
    for (const row of [update, read]) row.request.path = row.request.path.replace("{expenseId}", dto.id);
    return { category, create, read, update };
}

test("redacted expense forms supply permission facts and never reach the scored transport", async () => {
    const { category, create, read, update } = recordedExpense();
    const sparse = structuredClone(read);
    delete sparse.response.billable;
    const changed = { ...read, response: { ...read.response, locked: true } };
    const permissions = [], targets = [];
    const rows = await collect([snapshot, roster, category, create, sparse, update, changed], {
        settings: { ...largeProfile, lockTimeEntries: null, automaticLock: null },
        model: {
            predictClockifyResponse(action, context) {
                permissions.push([action, context.entity]);
                return action === "expenses.create" ? accepted : reply("supported", 200);
            },
            createClockifyEmulator({ seed }) {
                return { requests: [{ action: "expenses.get", source }], async fetch(path, init) {
                    if (path.endsWith("/categories")) return noTransport().fetch(path, init);
                    assert.equal(init.method, "GET");
                    assert.equal(init.body, undefined);
                    const [target] = seed.expenses;
                    targets.push(target);
                    return Response.json(target, { headers: { "X-Clockify-Emulator": "observed" } });
                } };
            },
        },
    });
    assert.deepEqual(permissions, [
        ["expenses.create", { subject: "self", project: false, billable: false }],
        ["expenses.update", update.entity],
    ]);
    for (const row of [rows[3], rows[5]]) {
        assert.equal(row.results.http, true);
        assert.equal(row.results.transport, "expense-form-redacted");
        assert.equal(row.results.fields, "expense-form-redacted");
    }
    const expected = { ...read.response, categoryId: category.response.id, quantity: 1, total: 100 };
    assert.deepEqual(targets, [expected, expected]);
    assert.equal(rows[4].results.fields, true);
    assert.equal(rows[6].results.fields, false);
    assert.deepEqual(rows[6].differingFields, ["locked"]);
});

test("expense reads never inherit a failed creation, an unseen field or a different target's inputs", async () => {
    const { category, create, read } = recordedExpense();
    const failed = { ...create, status: 403 };
    const mismatch = { ...read, response: { ...read.response, date: "2026-12-01T00:00:00Z" } };
    const earlier = [];
    await collect([snapshot, roster, category, failed, read, read, create, mismatch, read], { model: {
        createClockifyEmulator: noTransport,
        predictClockifyRequest(request, { seed }) {
            if (request.path === read.request.path) earlier.push(seed.expenses[0]);
            return abstain;
        },
    } });
    assert.deepEqual(earlier, [undefined, read.response,
        { ...read.response, categoryId: category.response.id, quantity: 1, total: 100 }, mismatch.response]);
});

test("the total of an expense is known only in a category that was created without a unit price", async () => {
    const { category, create } = recordedExpense();
    const total = async (body, response) => {
        const seen = [];
        await collect([snapshot, roster, { ...category, request: { ...category.request, body }, response: { ...category.response, ...response } }, create, call("projects.list")],
            { model: { createClockifyEmulator: modelOnly("projects.list", undefined, seen) } });
        return seen.at(-1).seed.expenses[0].total;
    };
    assert.equal(await total({ name: "Travel" }), 100);
    assert.equal(await total({ name: "Travel", hasUnitPrice: true, priceInCents: 73 }), undefined);
    // A reply that shows a price wins over the request.
    assert.equal(await total({ name: "Travel" }, { hasUnitPrice: true }), undefined);
});

test("a client that a team manager may or may not create decides its right to create in the rows after it", async () => {
    const settings = { ...largeProfile, onlyAdminsCreateProject: true };
    const workspace = call("workspaces.get", { response: { id: workspaceId, workspaceSettings: settings } });
    const attempt = status => {
        const row = call("clients.create", { role: "team_manager", status, response: status === 201 ? { id: "9".padStart(24, "0"), workspaceId, name: "zz" } : { code: 501 } });
        row.request.body = { name: "zz" };
        return row;
    };
    const list = call("projects.list", { role: "team_manager" }), tags = call("tags.create", { role: "team_manager", status: 201, response: { id: project, name: "zz", workspaceId } });
    tags.request.body = { name: "zz" };
    const seen = [];
    await collect([workspace, attempt(403), list, tags, attempt(201), list], { settings, model: {
        createClockifyEmulator: noTransport,
        predictClockifyRequest(request, { scope }) {
            seen.push([request.path.split("/").at(-1), scope.teamManagerCreation]);
            return abstain;
        },
    } });
    assert.deepEqual(seen.filter(([path]) => path !== workspaceId), [["clients", undefined], ["projects", false], ["tags", undefined], ["clients", false], ["projects", true]]);
});

test("a listed policy keeps the fields that the recorder dropped from the list", async () => {
    const id = "5".padStart(24, "0"), policy = { id, workspaceId, name: "zz-policy", allowHalfDay: false, archived: false, userIds: [] };
    const created = call("timeOffPolicies.create", { status: 201, response: policy }), seen = [];
    const list = call("timeOffPolicies.list", { response: [{ id, name: "zz-policy", archived: true }] });
    await collect([snapshot, roster, created, list, call("projects.list")], { model: { createClockifyEmulator: modelOnly("projects.list", undefined, seen) } });
    assert.deepEqual(seen.at(-1).seed.policies, [{ ...policy, archived: true }]);
});

test("recorded expense transport requires an earlier roster entry for the target", async () => {
    const { category, create, read } = recordedExpense();
    const missing = "9".padStart(24, "0");
    create.request.body.userId = missing;
    create.response = { ...create.response, userId: missing };
    read.response = create.response;
    const rows = await collect([snapshot, roster, category, create, read], { model: {
        createClockifyEmulator: () => ({ fetch(path) {
            assert.equal(path, category.request.path);
            return noTransport().fetch(path);
        } }),
    } });
    assert.equal(rows.at(-1).results.transport, "unrecorded-state");
});

test("a masked timer read preserves a proven blank and a later edit supersedes it", async () => {
    const start = "2026-01-01T00:00:00Z";
    const timer = { id: "4".padStart(24, "0"), userId: actor, workspaceId, description: null,
        timeInterval: { start, end: null } };
    const create = call("timeEntries.create", { status: 201, response: timer });
    create.request.body = { start };
    const read = call("timeEntries.listForUser", { lastPage: true, response: [{ ...timer, description: "Example" }] });
    read.request.query = { "in-progress": "true" };
    const stop = call("timeEntries.updateForUser", { status: 400, code: 501 });
    stop.request.body = { end: "2026-01-01T01:00:00Z" };
    const update = call("timeEntries.update", { response: { ...timer, description: "edited" } });
    update.request.path = update.request.path.replace("{timeEntryId}", timer.id);
    update.request.body = { start, description: "edited" };
    const observed = [];
    await collect([snapshot, create, read, stop, update, stop, read, stop], { model: {
        createClockifyEmulator: noTransport,
        predictClockifyRequest(request, context) {
            if (request.method === "PATCH") observed.push(context.seed.entries[0].description);
            return abstain;
        },
    } });
    assert.deepEqual(observed, [null, "edited", "Example"]);
});

test("an immediate stale list after a confirmed bulk delete cannot resurrect its targets", async () => {
    const entries = [4, 5].map(n => ({ id: String(n).padStart(24, "0"), userId: actor, workspaceId,
        timeInterval: { start: "2026-01-01T00:00:00Z", end: "2026-01-01T01:00:00Z" } }));
    const list = call("timeEntries.listForUser", { response: entries });
    const remove = call("timeEntries.deleteMany", { response: entries });
    remove.request.query = { "time-entry-ids": entries.map(entry => entry.id) };
    const seen = [];
    const rows = await collect([snapshot, roster, list, remove, list, list], { model: {
        createClockifyEmulator: () => ({
            requests: [{ action: "timeEntries.deleteMany", source }],
            fetch: async (url, options) => options.method === "DELETE" ?
                Response.json([...entries].reverse(), { headers: { "X-Clockify-Emulator": "observed" } }) :
                noTransport().fetch(url, options),
        }),
        predictClockifyRequest(request, { seed }) {
            seen.push(seed.entries.length);
            return abstain;
        },
    } });
    assert.deepEqual(seen, [0, 0, 2, 0, 0]);
    assert.equal(rows[3].results.fields, true);
});

test("dated weekly requests check wire eligibility separately from permission, even with an explicit entity", async () => {
    const weekly = call("reports.weekly", { entity: { subject: "self" } });
    weekly.request.body = { dateRangeStart: "2026-01-05T00:00:00Z", dateRangeEnd: "2026-01-11T23:59:59.999Z" };
    const day = structuredClone(weekly);
    day.request.body.dateRangeEnd = "2026-01-05T23:59:59.999Z";
    day.status = 400;
    const supported = reply("supported", 200);
    const seen = [];
    const records = await collect([snapshot, roster, day, weekly], { model: {
        createClockifyEmulator: noTransport, predictClockifyResponse: () => supported,
        predictClockifyRequest(request) {
            if (request.method !== "POST") return abstain;
            seen.push(request.body.dateRangeEnd);
            return seen.length === 1 ? abstain : supported;
        },
    } });
    assert.deepEqual(seen, [day.request.body.dateRangeEnd, weekly.request.body.dateRangeEnd]);
    // The permission keeps its status, so that its citation is checked against it.
    assert.deepEqual([records[2].permission.status, records[2].permission.http], ["supported", 200]);
    assert.equal(records[2].results.http, "transport-abstained");
    assert.equal(records[2].results.support, "ambiguous-observation");
    assert.equal(records[3].results.http, true);
    assert.equal(records[3].results.support, true);
    const [, missing] = await collect([snapshot, { ...weekly, entity: { subject: "other" } }], {
        model: { predictClockifyResponse: () => supported },
    });
    assert.equal(missing.results.http, "actor-not-established");
    assert.equal(missing.results.support, true);
});

test("a weekly report whose permission alone is unknown is scored by the answer to the whole request", async () => {
    const weekly = call("reports.weekly", { entity: { subject: "other" } });
    weekly.request.body = { dateRangeStart: "2026-01-05T00:00:00Z", dateRangeEnd: "2026-01-11T23:59:59.999Z" };
    const score = async answer => (await collect([snapshot, roster, weekly], { model: { createClockifyEmulator: noTransport,
        predictClockifyResponse: () => abstain, predictClockifyRequest: ({ method }) => method === "POST" ? answer : abstain } })).at(-1);
    const { results, permission } = await score(reply("supported", 200));
    assert.deepEqual([results.http, results.support, permission], [true, true, undefined]);
    assert.equal((await score(reply("restricted", 403))).results.support, false);
});

test("report field checks catch leaked amounts and daily drift despite matching HTTP and totals", async () => {
    const workspace = structuredClone(snapshot);
    workspace.response.currencies = [{ code: "USD", isDefault: true }];
    const users = structuredClone(roster);
    users.response[0].status = "ACTIVE";
    const request = call("reports.weekly", { entity: { subject: "self" } });
    request.request.body = { amountShown: "HIDE_AMOUNT", users: { ids: [actor], contains: "CONTAINS" } };
    request.response = {
        totals: [{ _id: "redacted", totalTime: 60, entriesCount: 1, amounts: [] }],
        groupOne: [{ _id: actor, duration: 60, amounts: [], children: [{ duration: 60 }] }],
        totalsByDay: [{ date: "2026-12-01", duration: 60 }],
    };
    const normal = structuredClone(request.response);
    delete normal.totals[0]._id;
    const wrong = structuredClone(normal);
    wrong.groupOne[0].amount = 0;
    wrong.totalsByDay[0].duration = 0;
    const replies = [normal, wrong, wrong];
    const rows = await collect([workspace, users, request, request, snapshot, users, request], { model: {
        predictClockifyResponse: () => reply("supported", 200),
        createClockifyEmulator: () => ({
            requests: [{ action: "reports.weekly", source }],
            fetch: async (path) => path.endsWith("/reports/weekly") ?
                Response.json(replies.shift(), { headers: { "X-Clockify-Emulator": "observed" } }) : noTransport().fetch(),
        }),
    } });
    assert.equal(rows[2].results.fields, true);
    assert.equal(rows[3].results.transport, true);
    assert.equal(rows[3].results.fields, false);
    assert.deepEqual(rows[3].differingFields, ["groupOne", "totalsByDay"]);
    // The second workspace read names no currency. The status still counts, but the amounts do not.
    assert.equal(rows[6].results.transport, true);
    assert.equal(rows[6].results.fields, "no-comparable-write-fields");
    const card = scorecard();
    const counter = card.recording({ pool: "derive", cassette: training, feature: "capabilities", calls: rows.length });
    rows.forEach(row => counter.append(row));
    counter.finish();
    assert.deepEqual(card.result.reportFields.training["reports.weekly"], { compared: 2, matched: 1 });
    assert.equal(card.result.totals.fields.compared, 2);
    const template = "<!-- emulator-agreement:start -->\n<!-- emulator-agreement:end -->";
    const rendered = updateDocumentation(template, { ...card.result, supplemental: {
        manifest: { records: {} }, campaign: { deferred: 0 }, differential: { checked: 0, skipped: 0 },
        fixtures: [], replayExamples: [],
    } });
    assert.match(rendered, /Training pool \| — \| — \| 1\/2 \(50\.00%\)/);
});

test("the emulator reads, renames and deletes the templates of a real recording as Clockify did", async () => {
    const replay = recordingReplay(await import("../testkit/emulator.mjs"), ["templateDeprecated."]);
    const rows = await replay(folder + "capabilities-sweep-baseline-20261213213822215.json");
    for (const at of [1179, 1180, 1181, 1182, 1186, 1192, 1198]) {
        assert.deepEqual([rows[at].http, rows[at].results.http, rows[at].results.transport], [200, true, true], "row " + at);
    }
});

test("a template that the recording creates is read, renamed and deleted, and an unknown one is not compared", async () => {
    // The shape of rows 1178 to 1182 of capabilities-sweep-baseline-20261213213822215.json.
    const templateId = "4".padStart(24, "0"), root = "/workspaces/" + workspaceId + "/templates";
    const saved = { id: templateId, name: "zz-sdk-test-1-owner", userId: actor, workspaceId,
        projectsAndTasks: [{ projectId: project, taskId: null }], weekStart: null, entries: [] };
    const step = (verb, response, body, path = root + "/" + templateId) => call("templateDeprecated." + verb,
        { response, request: { path, query: {}, ...(body && { body }) } });
    const list = step("getTemplates", [], undefined, root);
    const create = step("createMany", [saved], [{ name: saved.name, projectsAndTasks: [{ projectId: project }] }], root);
    const read = step("getTemplate", saved), renamed = { ...saved, name: "zz-sdk-test-1-owner-edit" };
    const rename = step("update", renamed, { name: renamed.name }), remove = step("delete1", renamed);
    const gone = { ...read, status: 400, code: 501, response: { code: 501 } };
    const verbs = { POST: "createMany", PATCH: "update", DELETE: "delete1" };
    const transports = async (...rows) => {
        const seeds = [];
        // A behaviour model that takes a missing list as an empty one, and refuses a template that its seed lacks.
        const createClockifyEmulator = ({ seed: { templates } }) => {
            const requests = [];
            return { requests, fetch: async (path, { method }) => {
                if (!path.startsWith(root)) return noTransport().fetch();
                const list = path === root || path.startsWith(root + "?");
                requests.push({ action: "templateDeprecated." + (verbs[method] ?? (list ? "getTemplates" : "getTemplate")) });
                seeds.push(templates);
                return new Response(null, { status: list || templates?.some(({ id }) => path.endsWith(id)) ? 200 : 400,
                    headers: { "X-Clockify-Emulator": "synthetic", "X-Clockify-Emulator-Decision": "model" } });
            } };
        };
        const scored = await collect([snapshot, roster, ...rows], { model: { createClockifyEmulator },
            claims: outcomeClaims(() => [outcome("owner", 200, source)], () => true) });
        return { results: scored.slice(2).map(({ results }) => results.transport), seeds };
    };
    // Without a list read, the replay knows the template from its creation to its deletion only.
    const followed = await transports(create, read, rename, { ...read, response: renamed }, remove);
    assert.deepEqual(followed.results, [true, true, true, true, true]);
    assert.deepEqual(followed.seeds, [undefined, [saved], [saved], [renamed], [renamed]]);
    for (const unknown of [read, rename, remove]) {
        assert.deepEqual((await transports(unknown)).results, ["unrecorded-state"]);
        assert.equal((await transports(create, remove, unknown)).results.at(-1), "unrecorded-state");
    }
    // After an empty list, the replay knows every template of the role, so a request for another one is compared and refused.
    assert.deepEqual((await transports(list, gone)).seeds.at(-1), []);
    assert.equal((await transports(list, gone)).results.at(-1), "uncited-answer");
    assert.equal((await transports(list, read)).results.at(-1), false);
    assert.equal((await transports(list, create, remove, read)).results.at(-1), false);
    // A filtered list says nothing about the others, and a template that nobody created here shows that the list was not complete.
    const filtered = { ...list, request: { ...list.request, query: { name: "zz", "page-size": "1" } } };
    const otherId = "5".padStart(24, "0");
    const other = { ...read, response: { ...saved, id: otherId }, request: { path: root + "/" + otherId, query: {} } };
    assert.equal((await transports(filtered, read)).results.at(-1), "unrecorded-state");
    assert.equal((await transports(list, other, read)).results.at(-1), "unrecorded-state");
});

const sweep = { pool: "derive", feature: "capabilities", cassette: folder + "capabilities-sweep-baseline-1.json" };

test("a field that the recorder never keeps is no difference, and every kept field is compared exactly", async () => {
    const workspace = structuredClone(snapshot);
    workspace.response.currencies = [{ code: "USD", isDefault: true }];
    const request = call("reports.weekly", { entity: { subject: "self" } });
    request.request.body = { amountShown: "HIDE_AMOUNT", users: { ids: [actor], contains: "CONTAINS" } };
    const group = { _id: actor, name: "Example", type: "USER", duration: 60, amounts: [], children: [{ _id: project, duration: 60 }] };
    request.response = { totals: [{ totalTime: 60, entriesCount: 1, amounts: [] }], groupOne: [group], totalsByDay: [{ date: "2026-12-01", duration: 60 }] };
    const whole = structuredClone(request.response);
    Object.assign(whole.groupOne[0], { name: "Someone", color: "#000000", hasMembership: true });
    whole.groupOne[0].children[0].sortingField = "x";
    const changed = (change) => {
        const body = structuredClone(whole);
        change(body.groupOne[0]);
        return body;
    };
    const differing = async (body, recording = sweep) => (await collect([workspace, roster, request], { recording, model: {
        predictClockifyResponse: () => reply("supported", 200),
        createClockifyEmulator: () => ({ requests: [{ action: "reports.weekly", source }],
            fetch: async (path) => path.endsWith("/reports/weekly") ?
                Response.json(body, { headers: { "X-Clockify-Emulator": "observed" } }) : noTransport().fetch() }),
    } })).at(-1).differingFields;
    assert.deepEqual(await differing(whole), []);
    for (const change of [
        // A wrong value of a kept field, also an ID at any depth.
        item => { item.duration = 59; }, item => { item.type = "unknown to the recorder"; }, item => { item._id = project; }, item => { item.children[0]._id = actor; },
        // A field that the recorder keeps and only the emulator sends, also when the recorder would mask its value.
        item => { item.billable = true; }, item => { item.children[0].name = "Someone"; }, item => { item.children[0].type = "NEW"; },
        // A kept field that the emulator does not send, and one more item.
        item => { delete item.amounts; }, item => { item.children.push({ _id: actor, duration: 0 }); },
    ]) assert.deepEqual(await differing(changed(change)), ["groupOne"]);
});

test("an item inside a write or a list is compared by the fields that the recorder keeps", async () => {
    const period = { start: "2026-12-14T00:00:00Z", end: "2026-12-15T00:00:00Z" };
    const row = call("scheduling.list", { response: [{ id: project, userId: actor, period }] });
    const differing = async (sent) => (await collect([snapshot, roster, row], { recording: sweep, model: {
        createClockifyEmulator: () => ({ requests: [{ action: "scheduling.list", source }],
            fetch: async () => Response.json([{ id: project, userId: actor, period: sent }], { headers: { "X-Clockify-Emulator": "observed" } }) }),
    } })).at(-1).differingFields;
    assert.deepEqual(await differing({ ...period, zone: "x" }), []);
    assert.deepEqual(await differing({ ...period, end: "2026-12-16T00:00:00Z" }), ["period"]);
    assert.deepEqual(await differing({ ...period, type: "DAY" }), ["period"]);
});

test("a holiday and a profile value are compared by what the recorder keeps of them", async () => {
    const compared = async (action, recorded, sent, recording) => (await collect([snapshot, roster, call(action, { response: recorded })], { recording, model: {
        createClockifyEmulator: () => ({ requests: [{ action, source }],
            fetch: async () => Response.json(sent, { headers: { "X-Clockify-Emulator": "observed" } }) }),
    } })).at(-1).differingFields;
    const holiday = (automaticTimeEntryCreation) => ({ id: project, name: "zz-sdk-test-holiday", automaticTimeEntryCreation });
    assert.deepEqual(await compared("holidays.delete", holiday({ enabled: false }), holiday({ enabled: false, defaultEntities: {} }), sweep), []);
    assert.deepEqual(await compared("holidays.delete", holiday({ enabled: false }), holiday({ enabled: true, defaultEntities: {} }), sweep), ["automaticTimeEntryCreation"]);
    // The probe chose the fields of a profile value itself, so the recorder's own list does not reduce the emulator's reply.
    const value = { customFieldId: project, userId: actor, value: "zz-sdk-test-value" }, profile = (...items) => ({ userCustomFieldValues: items });
    const whole = { ...value, customFieldName: "Example", customFieldType: "TXT" }, { value: _, ...cleared } = value;
    const differing = (recorded, sent) => compared("memberProfiles.get", profile(recorded), profile(...sent));
    assert.deepEqual(await differing(value, [whole]), []);
    assert.deepEqual(await differing(cleared, [{ ...whole, value: null }]), []);
    for (const [recorded, sent] of [[value, [{ ...whole, value: "other" }]], [value, [{ ...whole, userId: project }]], [value, []],
        [value, [whole, whole]], [cleared, [whole]]]) assert.deepEqual(await differing(recorded, sent), ["userCustomFieldValues"]);
});

test("the emulator gets the lost fields of a body, and a body that the recorder kept whole stays a mismatch", async () => {
    const bodies = [];
    const strict = { createClockifyEmulator: () => {
        const requests = [];
        return { requests, fetch: async (path, { body }) => {
            const sent = JSON.parse(body), action = path.endsWith("/tags") ? "tags.create" : "invoicePayments.create";
            bodies.push(sent);
            requests.push({ action, source });
            const complete = action === "tags.create" ? sent.color : sent.amount && sent.paymentDate;
            return Response.json({}, { status: complete ? 201 : 400, headers: { "X-Clockify-Emulator": "observed" } });
        } };
    } };
    const write = (action, body, status) => {
        const row = call(action, { status, ...(status !== 201 && { code: 501 }) });
        return { ...row, request: { ...row.request, body } };
    };
    const rows = await collect([snapshot, roster, write("invoicePayments.create", { amount: 100 }, 201),
        write("invoicePayments.create", { amount: 100 }, 400), write("invoicePayments.create", {}, 201), write("tags.create", { name: "Example" }, 201)],
    { recording: sweep, model: strict });
    // The amount and the name are in the recorder's field list. The refused body goes out as it was kept.
    assert.deepEqual(rows.slice(2).map(({ results }) => results.transport), [true, true, false, false]);
    assert.deepEqual(bodies.map(Object.keys), [["amount", "paymentDate"], ["amount"], ["paymentDate"], ["name"]]);
});

test("a read of a record that no earlier row shows is not compared, and a refused one is", async () => {
    const entryId = "7".padStart(24, "0"), path = "/workspaces/" + workspaceId + "/time-entries/" + entryId;
    const get = call("timeEntries.get", { request: { path, query: {} }, response: { id: entryId } });
    const model = { createClockifyEmulator: () => {
        const requests = [];
        return { requests, fetch: async (_, { method }) => {
            requests.push({ action: method === "GET" ? "timeEntries.get" : "timeEntries.delete", source });
            return Response.json({ code: 501 }, { status: 400, headers: { "X-Clockify-Emulator": "observed" } });
        } };
    } };
    const reached = async (rows) => (await collect([snapshot, roster, ...rows], { model })).at(-1).results.transport;
    assert.equal(await reached([get]), "unrecorded-state");
    // The first read shows the entry. After its deletion the emulator knows that it is gone.
    assert.equal(await reached([{ ...get, response: { id: entryId, userId: actor, timeInterval: {} } }, get]), false);
    assert.equal(await reached([call("timeEntries.delete", { request: get.request, status: 204 }), get]), false);
    assert.equal(await reached([{ ...get, status: 400, code: 501, response: { code: 501 } }]), true);
    assert.equal(await reached([{ ...get, status: 403, code: 501, response: { code: 501 } }]), false);
    const payment = call("invoicePayments.delete", { request: { path: "/workspaces/" + workspaceId + "/invoices/" + project + "/payments/" + entryId, query: {} } });
    // No recording shows a payment, so a deletion of one has no counterpart either.
    assert.equal(await reached([payment]), "unrecorded-state");
});

test("the emulator answers real rows about records that only a list, or no row, shows", async () => {
    const replay = recordingReplay(await import("../testkit/emulator.mjs"), ["sharedReports.", "timeEntries.get"]);
    const reports = await replay(folder + "capabilities-private-check-20261213054322222.json");
    assert.deepEqual(reports.slice(2, 4).map(({ http, results }) => [http, results.http, results.transport]), [[200, true, true], [204, true, true]]);
    const approved = await replay(folder + "capabilities-approved-20261213051250912.json");
    assert.deepEqual([3, 6].map(at => approved[at].results.transport), ["unrecorded-state", true]);
    // A list of approval requests shows the entry that the next row reads.
    const [, , entry] = await replay(folder + "capabilities-approved-entry-20261213052620101.json");
    assert.deepEqual([entry.http, entry.results.http, entry.results.support, entry.results.transport], [200, true, true, true]);
});

test("the entries of an approval request belong to its owner, and a fuller or deleted entry stays as it is", async () => {
    const entryId = "7".padStart(24, "0"), otherId = "6".padStart(24, "0"), timeInterval = { start: "2026-12-01T08:00:00Z", end: "2026-12-01T09:00:00Z" };
    const list = call("approvals.list", { response: [{ approvalRequest: { id: otherId, workspaceId, owner: { userId: actor } }, entries: [{ id: entryId, timeInterval }] }] });
    const request = { path: "/workspaces/" + workspaceId + "/time-entries/" + entryId, query: {} };
    const full = { id: entryId, workspaceId, userId: project, billable: true, timeInterval };
    const seeded = async (...rows) => {
        const seen = [];
        await collect([snapshot, roster, ...rows, call("projects.list")], { model: { createClockifyEmulator: modelOnly("projects.list", undefined, seen) } });
        return seen.at(-1).seed.entries;
    };
    assert.deepEqual(await seeded(list), [{ id: entryId, timeInterval, workspaceId, userId: actor }]);
    assert.deepEqual(await seeded(call("timeEntries.get", { request, response: full }), list), [full]);
    assert.deepEqual(await seeded(call("timeEntries.delete", { request, status: 204 }), list), []);
});

test("a read of a record that an earlier reply shows but the replay does not remember stays compared", async () => {
    const model = { createClockifyEmulator: () => {
        const requests = [];
        return { requests, fetch: async (path) => {
            requests.push({ action: path.includes("/projects/") ? "projects.get" : "approvals.list", source });
            return Response.json({ code: 501 }, { status: 400, headers: { "X-Clockify-Emulator": "observed" } });
        } };
    } };
    const list = (response) => call("approvals.list", { response });
    const reached = async (row) => (await collect([snapshot, roster, row, call("projects.get")], { model })).at(-1).results.transport;
    assert.equal(await reached(list([{ entries: [{ project: { id: project } }] }])), false);
    assert.equal(await reached(list([])), "unrecorded-state");
});

test("the state of a time-off request comes from its policy and from the accepted changes", async () => {
    const policyId = "5".padStart(24, "0"), requestId = "6".padStart(24, "0"), otherId = "7".padStart(24, "0");
    const root = "/workspaces/" + workspaceId + "/time-off/";
    const policy = (requiresApproval) => call("timeOffPolicies.create", { status: 201, response: { id: policyId, approve: { requiresApproval } } });
    const item = { id: requestId, workspaceId, policyId, userId: actor, status: {} };
    const submit = call("timeOff.submit", { request: { path: root + "policies/" + policyId + "/requests", query: {}, body: {} }, response: item });
    const change = call("timeOff.changeTimeOffRequestStatus", { response: item,
        request: { path: root + "policies/" + policyId + "/requests/" + requestId, query: {}, body: { status: "REJECTED" } } });
    const list = call("timeOff.list", { request: { path: root + "requests", query: {}, body: {} }, response: { count: 2, requests: [item, { ...item, id: otherId }] } });
    const states = async (...rows) => {
        const seen = [];
        await collect([snapshot, roster, ...rows, call("projects.list")], { model: { createClockifyEmulator: modelOnly("projects.list", undefined, seen) } });
        return seen.at(-1).seed.timeOffRequests.map(({ id, status }) => [id, status.statusType]);
    };
    assert.deepEqual(await states(policy(true), submit), [[requestId, "PENDING"]]);
    assert.deepEqual(await states(policy(false), submit), [[requestId, "APPROVED"]]);
    assert.deepEqual(await states(submit), [[requestId, undefined]]);
    assert.deepEqual(await states(policy(true), submit, change, list), [[requestId, "REJECTED"], [otherId, undefined]]);
    assert.deepEqual(await states(policy(true), submit, { ...change, status: 403, response: { code: 501 } }, list), [[requestId, "PENDING"], [otherId, undefined]]);
});

test("a report without a users filter reaches the transport when the caller is an active roster user", async () => {
    const workspace = structuredClone(snapshot);
    workspace.response.currencies = [{ code: "USD", isDefault: true }];
    const everyone = call("reports.detailed", { response: { totals: [null], timeentries: [] } });
    everyone.request.body = { amountShown: "HIDE_AMOUNT" };
    const stranger = structuredClone(everyone);
    stranger.request.body.users = { ids: ["4".padStart(24, "0")], contains: "CONTAINS" };
    const rows = await collect([workspace, roster, everyone, stranger], { model: {
        predictClockifyRequest: () => reply("supported", 200),
        createClockifyEmulator: () => ({
            requests: [{ action: "reports.detailed", source }],
            fetch: async () => Response.json({ totals: [null], timeentries: [] }, { headers: { "X-Clockify-Emulator": "observed" } }),
        }),
    } });
    assert.equal(rows[2].results.fields, true);
    assert.equal(rows[3].results.transport, "unrecorded-state");
});

test("an unconfirmed success and an unexplained 400 or 401 give no permission verdict", () => {
    const refusal = { status: 400, code: 501, observed: "required-description" };
    assert.equal(observedSupport("timeEntries.create", refusal), "restricted");
    assert.equal(observedSupport("projects.create", refusal), undefined);
    assert.equal(observedSupport("projects.list", { status: 200, case: "core-unconfirmed" }), undefined);
    assert.equal(observedSupport("reports.detailed", { status: 200, case: "unconfirmed-report",
        observed: "seconds-0-billable-0-usd-unavailable" }), undefined);
    assert.equal(observedSupport("reports.weekly", { status: 200, case: "request-unverified-weekly" }), undefined);
    const audit = call("auditLogReport.search", { status: 401, observed: "plan-feature-unavailable" });
    const credential = { ...snapshot, case: "audit-credential-control" };
    assert.equal(observedSupport("auditLogReport.search", audit), undefined);
    assert.equal(observedSupport("auditLogReport.search", audit, { ...credential, role: "member" }), undefined);
    assert.equal(observedSupport("auditLogReport.search", audit, credential), "restricted");
});

test("documented restrictions count toward support without inventing a status or numeric code", async () => {
    const file = "spec/model/plans.json";
    const result = { ...reply("restricted", null), source: file + "#/actions/auditLogReport.search" };
    checkProvenance(new Map(), { sources: [] }, [file])(result);
    const audit = call("auditLogReport.search", { status: 401, entity: {}, observed: "plan-feature-unavailable" });
    const [, row] = await collect([{ ...snapshot, case: "audit-credential-control" }, audit], {
        model: { predictClockifyResponse: () => result },
    });
    assert.equal(row.results.http, "actor-not-established");
    assert.equal(row.results.support, true);
    assert.equal(row.results.code, "no-observed-code");
});

test("recording errors never echo arbitrary wire values", async () => {
    for (const overrides of [{ code: "private" }, { status: "private" }, { request: { path: "/private" } }]) {
        await assert.rejects(collect([snapshot, call("projects.list", overrides)]), {
            message: "invalid or unredacted recording row",
        });
    }
});

test("validation inputs cannot enter the trusted source set through relabeling or an indirect prediction", () => {
    const primary = { pool: "derive", cassette: training, feature: "capabilities", sha256: "digest", calls: 3 };
    const records = new Map([[training, primary]]);
    const shown = [204, 201, 204].map(status => ({ action: "timeEntries.delete", status }));
    const certify = (file, sha256 = "digest") => checkProvenance(records, { sources: [{ file, sha256 }] }, [], [], () => shown);
    const certified = certify(training);
    const check = prediction => certified(prediction, "timeEntries.delete", "owner");
    check(accepted);
    const deletion = { ...accepted, http: 204, source: training + "#rows/2", entryReceiptSource: training + "#rows/0" };
    check(deletion);
    for (const entryReceiptSource of [training + "#rows/2", training + "#rows/3", folder + "other.json#rows/0"]) {
        assert.throws(() => check({ ...deletion, entryReceiptSource }), /precede/);
    }
    assert.throws(() => certify(training, "changed"), /changed/);
    const partial = folder + "capabilities-sweep-1.json";
    records.set(partial, { ...primary, pool: "interrupted", cassette: partial, feature: "capabilities-incomplete" });
    assert.equal(partition(records.get(partial)), "interrupted");
    assert.throws(() => certify(partial), /held-out/);
    assert.throws(() => check({ ...accepted, source: training + "#rows/3" }), /invalid/);
    assert.throws(() => check({ ...abstain, http: 200 }), /invalid/);
    for (const [file, feature] of [
        ["capabilities-validation-incomplete-1", "capabilities"],
        ["renamed-1", "capabilities-validation-mismatch"],
        ["capabilities-sweep-holdout-a-1", "capabilities"],
        ["reports-measures-subjects-verify-1", "reports"],
    ]) {
        const cassette = folder + file + ".json";
        const run = { ...primary, pool: "heldOut", cassette, feature };
        records.set(cassette, run);
        assert.equal(partition(run), "heldOut");
        assert.throws(() => certify(cassette), /held-out/);
        assert.throws(() => checkProvenance(records, { sources: [] }, [], [cassette]), /withheld/);
        assert.throws(() => check({ ...accepted, source: cassette + "#rows/0" }), /withheld/);
        assert.throws(() => check({ ...deletion, entryReceiptSource: cassette + "#rows/0" }), /precede/);
    }
});

test("the report counts attempts once, exposes both differences and gaps, and fails when stale", async () => {
    const card = scorecard();
    const cassette = folder + "capabilities-validation-1.json";
    const counter = card.recording({ pool: "heldOut", cassette, feature: "capabilities-validation", calls: 3 });
    const rows = await collect([snapshot, call("projects.create", { entity: {}, status: 403 }),
        call("projects.create", { entity: {}, status: 201 })], {
        model: { predictClockifyResponse: () => accepted },
    });
    counter.append(rows[0]);
    assert.throws(() => counter.finish(), /omitted/);
    assert.throws(() => counter.append(rows[0]), /duplicated/);
    for (const row of rows.slice(1)) counter.append(row);
    counter.finish();
    const report = JSON.parse(renderJson(card.result));
    assert.equal(report.totals.rows, 3);
    assert.equal(report.byAction["workspaces.get"].rows, 1);
    assert.equal(report.byAction["workspaces.get"].http.compared, 0);
    assert.deepEqual(report.byAction["projects.create"].http, { compared: 2, matched: 1 });
    assert.deepEqual(report.cohorts.heldOut.http, { compared: 2, matched: 1 });
    assert.equal(report.cohorts.training.rows, 0);
    assert.deepEqual(report.differences.http, [cassette + "#rows/1"]);
    assert.equal(report.omitted.http["no-prior-workspace-snapshot"].count, 1);
    assert.equal(report.recordings.length, 1);
    report.supplemental = { manifest: { records: { "live-success": 1 } }, campaign: { deferred: 0 },
        differential: { checked: 0, skipped: 0 },
        fixtures: [], replayExamples: [] };
    const text = "intro\n<!-- emulator-agreement:start -->\n<!-- emulator-agreement:end -->\nend";
    const rendered = updateDocumentation(text, report);
    assert.match(rendered, /2\/3 \(66\.67%\).*1\/2 \(50\.00%\)/);
    assert.match(rendered, /1 had no HTTP prediction/);
    assert.ok(rendered.includes("| No earlier workspace read | 1 | [Row 0](../" + cassette + ") |"));
    assert.match(rendered, /\x60projects\.create\x60 \| 2 \| 2\/2 \(100\.00%\) \| 1\/2 \(50\.00%\)/);
    assert.match(rendered, /\x60workspaces\.get\x60 \| 1 \| 0\/1 \(0\.00%\) \| —/);
    assert.match(rendered, /Disagreements affected 1 HTTP/);
    assert.match(rendered, /projects\.create.*403.*201.*http, support/);
    assert.ok(rendered.includes("[Row 1](../" + cassette + ")"));
    assert.equal(updateDocumentation(rendered, report), rendered);
    checkFiles([["docs", rendered]], () => rendered);
    assert.throws(() => checkFiles([["docs", rendered]], () => text), /stale/);
    const timing = { compared: 1, compatible: 1 };
    const calibrated = updateDocumentation(text, { ...report, visibilitySources: [folder + "timed.json"], visibility: {
        clients: { creates: 1, misses: 0, reads: 1, firstReceiptMinMs: 10, firstReceiptMaxMs: 10,
            immediate: timing, upperBound: timing },
    } });
    assert.ok(calibrated.includes("](../" + folder + "timed.json)"));
    assert.match(calibrated, /each lower bound is zero/);

    const totalVisibility = {};
    const deleted = { resource: "tasks", operation: "delete", linked: true };
    const never = { dispatched: false, received: false };
    const always = { dispatched: true, received: true };
    recordTotalVisibility(totalVisibility, new Map([
        [4, { ...deleted, elapsedMs: 42, current: false, immediate: never, upperBound: always }],
        [5, { ...deleted, elapsedMs: 251, current: true, immediate: always,
            upperBound: { dispatched: false, received: true } }],
    ]));
    const aggregate = updateDocumentation(text, { ...report, totalVisibility, totalSources: [folder + "totals.json"] });
    assert.ok(aggregate.includes("](../" + folder + "totals.json)"));
    assert.ok(aggregate.includes("| tasks | Task | DELETE | 1 | 2 | 1 | 251–251 ms | 1/2 (50.00%) | 2/2 (100.00%) |"));
    assert.equal(totalVisibility["tasks/delete/linked"].upperBound.atDispatch, 1);
    assert.equal(totalVisibility["tasks/delete/linked"].upperBound.atReceipt, 2);
});

test("the scorecard retains every disagreement, with one example per response pattern", () => {
    const card = scorecard();
    const run = card.recording({ pool: "derive", cassette: training, feature: "capabilities", calls: 8 });
    for (let index = 0; index < 8; index++) {
        run.append({ index, kind: "request", role: "owner", action: "projects.update", http: 200,
            differingFields: index ? ["duration"] : ["archived"], predicted: { http: 200 }, decision: "recorded",
            results: { http: true, support: true, code: "absent", transport: true, fields: false } });
    }
    run.finish();
    const report = JSON.parse(renderJson(card.result));
    assert.equal(report.differences.fields.length, 8);
    assert.deepEqual(report.byAction["projects.update"].fields, { compared: 8, matched: 0 });
    assert.deepEqual(report.byAction["projects.update"].transport, { compared: 8, matched: 8 });
    assert.equal(report.differences.fields.at(-1), training + "#rows/7");
    assert.deepEqual(report.disagreements.map(({ fields, count }) => [fields, count]), [[["archived"], 1], [["duration"], 7]]);
    // A reason can cite each row of its group, not only the example.
    assert.deepEqual(card.result.disagreements.map(group => card.rowsOf.get(group).size), [1, 7]);
    assert.ok(card.rowsOf.get(card.result.disagreements[1]).has(training + "#rows/5"));
});

test("five held-out profiles include manager, audit, interrupted and disputed attempts only as scored rows", () => {
    const card = scorecard();
    const records = new Map();
    for (const label of ["a", "b", "c", "d", "e"]) {
        for (const [section, suffix] of [["sweep", ""], ["sweep", "-manager-all"], ["audit", "-member"],
            ["sweep", "-entries"], ["sweep", "-field-link"]]) {
            const cassette = folder + "capabilities-validation-" + section + "-holdout-" + label + suffix + "-123.json";
            const state = suffix === "-entries" ? "-incomplete" : suffix === "-field-link" ? "-mismatch" : "";
            const record = { pool: "heldOut", cassette, feature: "capabilities-validation" + state, calls: 1, sha256: "digest" };
            records.set(cassette, record);
            assert.throws(() => checkProvenance(records, { sources: [{ file: cassette, sha256: "digest" }] }), /held-out/);
            const group = card.recording(record);
            group.append({ role: "member", kind: "entity", index: 0, http: 403, decision: "recorded",
                results: { http: true, support: true, code: true, transport: true, fields: "no-write" } });
            group.finish();
        }
    }
    const { holdoutProfiles, cohorts } = card.result;
    assert.equal(cohorts.training.rows, 0);
    assert.equal(cohorts.heldOut.rows, 25);
    assert.equal(Object.keys(holdoutProfiles).length, 5);
    assert.equal(holdoutProfiles["holdout-e"].rows, 5);
    assert.equal(holdoutProfiles["holdout-a"].disagreements, 1);
    assert.equal(holdoutProfiles["holdout-b"].incomplete, 1);
});

test("timing calibration requires all completed timing recordings and refuses interrupted ones", () => {
    const file = folder + "testkit-timing-run-123.json";
    const record = { pool: "timing", feature: "testkit-timing", cassette: file, sha256: "digest" };
    const registry = new Map([[file, record]]);
    const evidence = { sources: [], timing: [{ file, sha256: "digest" }] };
    checkProvenance(registry, evidence);
    assert.throws(() => checkProvenance(registry, { sources: [] }), /unaccounted/);
    assert.throws(() => checkProvenance(registry, { ...evidence, sources: evidence.timing }), /held-out/);
    registry.set(file, { ...record, feature: "testkit-timing-incomplete" });
    assert.throws(() => checkProvenance(registry, evidence), /timing source/);
});

test("the timing experiment independently queries both clocks at dispatch and receipt, including misses", async () => {
    const post = call("projects.create", { case: "visibility-create", status: 201, response: { id: project },
        observed: { sentMs: 10, receivedMs: 20 } });
    post.request.body = { name: "transient name", isPublic: true };
    const miss = call("projects.get", { case: "visibility-read", status: 404, observed: { sentMs: 26, receivedMs: 42 } });
    const get = call("projects.get", { case: "visibility-read", response: { id: project },
        observed: { sentMs: 55, receivedMs: 60 } });
    const run = { feature: "testkit-timing", rows: [snapshot, post, miss, get], settings: { before: largeProfile } };
    const observed = [];
    const fake = { createClockifyEmulator(options) {
        assert.equal(options.role, "owner");
        assert.equal(options.rateLimit, false);
        assert.equal(options.recordedSettings, undefined);
        let clock = 1_000;
        const measured = options.readAfterWrite === "upper-bound";
        return {
            now: () => clock, async advance(ms) { clock += ms; },
            async fetch(path, request) {
                if (request?.method === "POST") {
                    assert.equal(clock, 1_020);
                    return Response.json({ id: "local" }, { status: 201 });
                }
                assert.equal(path, post.request.path + "/local");
                observed.push([measured, clock]);
                return measured && clock < 1_060 ? Response.json({ code: 501 }, { status: 400 }) :
                    Response.json({ id: "local" });
            },
        };
    } };
    const times = await visibilityTrial(fake, run, actionFor);
    const report = {};
    recordVisibility(report, times);
    assert.deepEqual(observed.filter(([calibrated]) => calibrated).map(([, time]) => time), [1026, 1042, 1055, 1060]);
    assert.equal(report.projects.creates, 1);
    assert.equal(report.projects.misses, 1);
    assert.equal(report.projects.firstReceiptMaxMs, 40);
    assert.equal(report.projects.immediate.compatible, 1);
    assert.equal(report.projects.upperBound.compatible, 2);
    assert.equal(report.projects.upperBound.atDispatch, 1);
    assert.equal(report.projects.upperBound.atReceipt, 2);
    assert.equal(JSON.stringify([...times]).includes("transient name"), false);
});

test("both visibility simulations use the prior compact workspace recording, never the built-in default", async () => {
    const settings = compactRun.rows[0].settings;
    const post = call("projects.create", { settings, case: "visibility-create", status: 201, response: { id: project },
        observed: { sentMs: 10, receivedMs: 20 } });
    const get = call("projects.get", { settings, case: "visibility-read", response: { id: project },
        observed: { sentMs: 25, receivedMs: 31 } });
    const run = { schemaVersion: compactRun.schemaVersion, feature: "testkit-timing", settings: compactRun.settings,
        rows: [{ ...snapshot, settings, response: compactRun.rows[0].response }, post, get] };
    const seen = [];
    const model = { createClockifyEmulator(options) {
        seen.push([options.readAfterWrite, options.recordedSettings]);
        assert.deepEqual(options.settings, compactRun.settings[settings]);
        return { now: () => 0, async advance() {}, async fetch(_, init) {
            return Response.json({ id: "local" }, { status: init ? 201 : 200 });
        } };
    } };
    await visibilityTrial(model, run, actionFor);
    assert.deepEqual(seen, [[undefined, "0.11"], ["upper-bound", "0.11"]]);
    await assert.rejects(visibilityTrial(model, { ...run, settings: {} }, actionFor), /invalid visibility/);
});

test("a 200 for another item cannot count as a correct owner visibility miss", async () => {
    const post = call("projects.create", { case: "visibility-create", status: 201,
        response: { id: project }, observed: { sentMs: 1, receivedMs: 2 } });
    const miss = call("projects.get", { case: "visibility-read", status: 404, observed: { sentMs: 3, receivedMs: 4 } });
    const hit = call("projects.get", { case: "visibility-read", response: { id: project }, observed: { sentMs: 5, receivedMs: 6 } });
    const run = { feature: "testkit-timing", rows: [snapshot, post, miss, hit], settings: { before: largeProfile } };
    const model = { createClockifyEmulator() {
        let reads = 0;
        return { now: () => 0, async advance() {}, async fetch(_, init) {
            return Response.json({ id: !init && reads++ < 2 ? "unrelated" : "local" }, { status: init ? 201 : 200 });
        } };
    } };
    await assert.rejects(visibilityTrial(model, run, actionFor), /invalid visibility/);
});

test("timing measurements follow the newly generated project ID for each simulator's task", async () => {
    const taskId = "4".padStart(24, "0");
    const sample = (action, id, start) => {
        const create = action.endsWith(".create");
        const row = call(action, { case: create ? "visibility-create" : "visibility-read",
            status: create ? 201 : 200, response: { id }, observed: { sentMs: start, receivedMs: start + 1 } });
        row.request.path = row.request.path.replace("{taskId}", taskId);
        return row;
    };
    const rows = [snapshot, sample("projects.create", project, 1), sample("projects.get", project, 3),
        sample("tasks.create", taskId, 5), sample("tasks.get", taskId, 7)];
    const run = { feature: "testkit-timing", rows, settings: { before: largeProfile } };
    let links = 0;
    const model = { createClockifyEmulator(options) {
        const local = options.readAfterWrite ? "measured" : "immediate";
        return {
            now: () => 0, async advance() {},
            async fetch(path, init) {
                if (init && path.endsWith("/tasks")) {
                    assert.ok(path.endsWith("/projects/" + local + "/tasks"));
                    links++;
                }
                const id = path.includes("/tasks") ? "task" : local;
                if (!init) assert.ok(path.endsWith("/" + id));
                return Response.json({ id }, { status: init ? 201 : 200 });
            },
        };
    } };
    const trials = await visibilityTrial(model, run, actionFor);
    assert.equal(trials.size, 2);
    assert.equal(links, 2);
});

test("owner reads follow generated IDs across four local writers with independent timing totals", async () => {
    const run = actorTiming();
    const posts = run.rows.filter(row => row.case === "visibility-create");
    const recordedIds = new Set(posts.map(row => row.response.userId));
    let writes = 0, reads = 0;
    for (const [row, ready] of [[run.rows[3], () => writes >= 2], [run.rows[4], () => reads >= 4]]) {
        for (const field of ["response", "status"]) {
            const value = row[field];
            Object.defineProperty(row, field, { get() { assert.ok(ready()); return value; } });
        }
    }
    const modes = [];
    const model = { createClockifyEmulator(options) {
        modes.push(options.readAfterWrite);
        assert.equal(options.role, "owner");
        assert.equal(options.rateLimit, false);
        const { users } = options.seed;
        assert.deepEqual(users.map(user => user.roles), [[{ role: "TEAM_MANAGER" }], [{ role: "PROJECT_MANAGER" }], []]);
        assert.ok(users.every(user => user.status === "ACTIVE"));
        const local = [options.userId, ...users.map(user => user.id)];
        assert.equal(new Set(local).size, 4);
        assert.ok(local.every(id => !recordedIds.has(id)));
        let index = 0, now = 0, target, visibleAt;
        function post(userId, path, init) {
            assert.equal(init.method, "POST");
            assert.equal(path, posts[index].request.path);
            assert.equal(userId, local[index % 4]);
            const body = JSON.parse(init.body);
            assert.deepEqual(body, posts[index].request.body);
            target = { id: "local-" + index, userId, description: body.description };
            visibleAt = now + (options.readAfterWrite ? index === 1 ? 24 : 8 : 0);
            index++;
            writes++;
            return Response.json(target, { status: 201 });
        }
        return {
            now: () => now, advance(ms) { now += ms; },
            asUser(id, { settings }) {
                assert.notEqual(id, options.userId);
                assert.deepEqual(settings, run.settings.profile);
                return { fetch: (path, init) => post(id, path, init) };
            },
            fetch(path, init) {
                if (init) return post(options.userId, path, init);
                reads++;
                assert.ok(path.endsWith("/" + target.id));
                return now >= visibleAt ? Response.json(target) : Response.json({ code: 501 }, { status: 400 });
            },
        };
    } };
    const trials = await visibilityTrial(model, run, actionFor);
    assert.deepEqual(modes, [undefined, "actor-upper-bound"]);
    assert.equal(writes, 160);
    assert.equal(reads, 328);
    const visibility = {};
    const owner = { ...trials.get(4) };
    delete owner.writer;
    recordVisibility(visibility, new Map([[0, owner]]));
    recordVisibility(visibility, trials);
    assert.equal(visibility.timeEntries.creates, 1);
    for (const role of ["owner", "team_manager", "project_manager", "member"]) {
        const group = visibility["timeEntries/" + role];
        assert.equal(group.creates, 20);
        assert.equal(group.immediate.compatible, 20);
        assert.equal(group.upperBound.compatible, role === "team_manager" ? 22 : 20);
    }
    const rendered = updateDocumentation("<!-- emulator-agreement:start -->\n<!-- emulator-agreement:end -->", {
        ...scorecard().result, visibility, visibilitySources: [folder + "timed.json"],
        supplemental: { manifest: { records: {} }, campaign: { deferred: 0 }, differential: { checked: 0, skipped: 0 },
            fixtures: [], replayExamples: [] },
    });
    assert.ok(rendered.includes("timeEntries / team_manager | 20 | 22 | 2 | 8–24 ms"));
    assert.ok(rendered.includes("timeEntries (original owner run) | 1 | 1 | 0"));
    assert.ok(rendered.includes("last missed GET"));
    assert.ok(rendered.includes("fresh emulator at the first delay"));
});

test("actor measurements require a complete roster and never substitute owner for an unsupported actor", async () => {
    const run = actorTiming();
    let creates = 0;
    const model = { createClockifyEmulator({ userId }) {
        let entry;
        return {
            now: () => 0, advance() {},
            fetch(_, init) {
                if (init) {
                    const { description } = JSON.parse(init.body);
                    entry = { id: "local-" + creates++, userId, description };
                }
                return Response.json(entry, { status: init ? 201 : 200 });
            },
        };
    } };
    run.rows[2].lastPage = false;
    await assert.rejects(visibilityTrial(model, run, actionFor), /invalid visibility/);
    assert.equal(creates, 0);
    run.rows[2].lastPage = true;
    const report = {};
    recordVisibility(report, await visibilityTrial(model, run, actionFor));
    assert.equal(creates, 40);
    assert.equal(report["timeEntries/owner"].immediate.compared, 20);
    assert.equal(report["timeEntries/team_manager"].immediate.compared, 0);
    assert.equal(report["timeEntries/member"].upperBound.compared, 0);
});

test("total timing cannot supply permission evidence, or replace a create-read delay", () => {
    const file = folder + "testkit-totals-read-after-write-1.json";
    const item = { pool: "timing", cassette: file, feature: "testkit-totals", sha256: "sum" };
    const registry = new Map([[file, item]]);
    const sample = [{ file, sha256: "sum" }];
    checkProvenance(registry, { sources: [], totals: sample });
    assert.throws(() => checkProvenance(registry, { sources: [] }), /unaccounted/);
    assert.throws(() => checkProvenance(registry, { sources: [], timing: sample }), /timing source/);
    assert.throws(() => checkProvenance(registry, { sources: sample, totals: sample }), /held-out/);
    registry.set(file, { ...item, feature: "testkit-totals-incomplete" });
    assert.throws(() => checkProvenance(registry, { sources: [], totals: sample }), /timing source/);
});

test("the live delivery comparison detects missing headers or fields without publishing values", async () => {
    const model = await import("../testkit/emulator.mjs");
    const fixture = JSON.parse(readFileSync(new URL("../wrapper/tests/fixtures/webhook-events/new-tag.json", import.meta.url)));
    const result = await compareTagDelivery(model, fixture);
    assert.equal(result.matched, true);
    assert.ok(!JSON.stringify(result).includes(fixture.expectedToken));
    const altered = structuredClone(fixture);
    altered.headers["Action-Url"] = "https://example.invalid/";
    altered.payload.unexpected = true;
    const comparison = await compareTagDelivery(model, altered);
    assert.equal(comparison.matched, false);
    assert.equal(comparison.checks.actionUrl, false);
    assert.equal(comparison.checks.payloadKeys, false);
    assert.equal(comparison.checks.signed, true);
});

test("the time-entry delivery comparison names differing headers and fields without publishing values", async () => {
    const model = await import("../testkit/addon.mjs");
    const fixture = JSON.parse(readFileSync(new URL("../wrapper/tests/fixtures/webhook-events/new-time-entry.json", import.meta.url)));
    const result = await compareTimeEntryDelivery(model, fixture);
    assert.deepEqual([result.checks.once, result.checks.headerNames, result.checks.contentType, result.checks.event, result.checks.identity],
        [true, true, true, true, true]);
    assert.ok(!JSON.stringify(result).includes(fixture.expectedToken) && !JSON.stringify(result).includes("Fixture"));
    const altered = structuredClone(fixture);
    altered.headers["X-Unexpected"] = "1";
    altered.payload.unexpected = true;
    altered.payload.timeInterval.unexpected = true;
    altered.payload.timeInterval.duration = 1800;
    const comparison = await compareTimeEntryDelivery(model, altered);
    assert.equal(comparison.matched, false);
    assert.ok(comparison.differences.headers.missing.includes("x-unexpected"));
    assert.ok(comparison.differences.payload.missing.includes("unexpected"));
    assert.ok(comparison.differences.nested.missing.includes("timeInterval.unexpected"));
    assert.ok(comparison.differences.nested.types.includes("timeInterval.duration"));
    assert.ok(!result.differences.nested.types.includes("timeInterval.duration"));
});

const tagPath = "/workspaces/" + workspaceId + "/tags", tagId = "9".padStart(24, "0");
const exchange = (method, path, status, extra = {}) => ({ method, role: "owner", status, code: null, response: null, ...extra,
    request: { path, query: {}, ...extra.request } });
const tagCreated = exchange("POST", tagPath, 201, { response: { id: tagId } });
const tagMissing = exchange("GET", tagPath + "/" + tagId, 400, { code: 501 });
const tagFound = exchange("GET", tagPath + "/" + tagId, 200);

test("a proven retry separates delayed visibility from a service error", () => {
    assert.deepEqual(transientReply([tagCreated, tagMissing, tagFound], 1), { kind: "transient-visibility", retry: 2 });
    assert.deepEqual(transientReply([tagMissing, tagFound], 0), { kind: "other-retry", retry: 1 });
    assert.deepEqual(transientReply([{ ...tagMissing, status: 500 }, tagFound], 0), { kind: "transient-service", retry: 1 });
    assert.deepEqual(transientReply([exchange("GET", tagPath, 404), exchange("GET", tagPath, 200)], 0),
        { kind: "transient-service", retry: 1 });
});

test("a write, another caller or a changed request cannot prove a retry", () => {
    const rename = exchange("PUT", tagPath + "/" + tagId, 200);
    const unexplained = { kind: "unexplained" };
    assert.deepEqual(transientReply([tagCreated, tagMissing, rename, tagFound], 1), unexplained);
    assert.deepEqual(transientReply([tagCreated, tagMissing, { ...rename, status: 500 }, tagFound], 1), unexplained);
    assert.deepEqual(transientReply([tagCreated, tagMissing, { ...rename, status: 403 }, tagFound], 1),
        { kind: "transient-visibility", retry: 3 });
    for (const changed of [{ role: "member" }, { settings: "other" }, { tokenType: "addonToken" }, { plan: "BASIC" }, { region: "eu" }]) {
        assert.deepEqual(transientReply([tagCreated, tagMissing, { ...tagFound, ...changed }], 1), unexplained);
    }
    assert.deepEqual(transientReply([tagCreated, tagMissing, exchange("GET", tagPath + "/" + tagId, 200, { request: { query: { a: "1" } } })], 1),
        unexplained);
    assert.deepEqual(transientReply([exchange("GET", tagPath, 404), tagCreated, exchange("GET", tagPath, 200)], 0), unexplained);
});

test("a proven retry stays in the HTTP comparison as a difference", () => {
    const card = scorecard();
    const record = { pool: "derive", cassette: training, feature: "capabilities", calls: 1 };
    const counter = card.recording(record);
    counter.append({ index: 0, kind: "request", action: "tags.get", role: "owner", http: 400, predicted: { http: 200 },
        decision: "recorded", transient: { kind: "transient-visibility", retry: 4 },
        results: { http: false, support: "ambiguous-observation", code: "x", transport: "x", fields: "x" } });
    counter.finish();
    assert.deepEqual(card.result.totals.http, { compared: 1, matched: 0 });
    assert.deepEqual(card.result.differences.http, [training + "#rows/0"]);
    assert.deepEqual(card.result.transient["transient-visibility"],
        [{ row: training + "#rows/0", status: 400, retry: training + "#rows/4" }]);
});

test("an inferred HTTP prediction needs a policy and an observed training reply", () => {
    const record = { pool: "derive", cassette: training, sha256: "digest", calls: 3, feature: "capabilities" };
    const policy = "spec/evidence/capability-roles.json";
    const shown = [200, 400, 200].map(status => ({ action: "timeEntries.update", status }));
    const certified = checkProvenance(new Map([[training, record]]), { sources: [{ file: training, sha256: "digest" }] }, [policy], [], () => shown);
    const check = prediction => certified(prediction, "timeEntries.update", "admin");
    const inferred = { status: "restricted", http: 400, code: 501, source: policy + "#/admin/exceptions/0", httpSource: source };
    check(inferred);
    check({ ...inferred, source: policy + "#/admin" });
    for (const change of [{ httpSource: undefined }, { httpSource: training + "#rows/0" }, { httpSource: training + "#rows/3" }, { httpSource: policy + "#/admin" },
        { source }, { http: null, code: null }]) {
        assert.throws(() => check({ ...inferred, ...change }), /observed training reply/);
    }
    assert.throws(() => check({ ...inferred, source: policy + "#/admin/other" }), /withheld/);
});

test("a measured recording row counts only for the operation and HTTP status it shows", () => {
    const file = "spec/evidence/recordings/example.json";
    const shown = [shownRow("tags.create", 400), shownRow("tags.delete", 403)];
    const measured = name => name === file ? shown : undefined;
    const check = checkProvenance(new Map(), { sources: [] }, [], [], measured);
    const refusal = { status: "restricted", http: 400, code: 501, source: file + "#/rows/0" };
    check(refusal, "tags.create", "owner");
    check({ ...refusal, http: null, code: null, source: file + "#/rows/1" }, "tags.delete", "owner");
    for (const [change, action] of [[{ http: 403, code: 403 }, "tags.create"], [{}, "tags.delete"], [{}, undefined],
        [{ source: file + "#/rows/2" }, "tags.create"], [{ source: file }, "tags.create"], [{ source: file + "#/rows/0#x" }, "tags.create"],
        [{ source: "spec/evidence/other.json#/rows/0" }, "tags.create"]]) {
        assert.throws(() => check({ ...refusal, ...change }, action, "owner"), /missing, invalid or withheld/);
    }
    // A file registered as a benchmark recording is judged by its pool, never as a measured recording.
    const heldOut = { pool: "heldOut", cassette: file, sha256: "digest", calls: 2, feature: "capabilities" };
    assert.throws(() => checkProvenance(new Map([[file, heldOut]]), { sources: [] }, [], [], measured)(refusal, "tags.create", "owner"),
        /missing, invalid or withheld/);
});

test("a citation shows the prediction's own answer, also when the prediction names no HTTP status", () => {
    const measuredFile = "spec/evidence/recordings/example.json", matrix = "spec/evidence/role-access-matrix.json";
    const rows = [200, 403, 400].map(status => shownRow("tags.create", status)).concat(shownRow("tags.delete", 403),
        [404, 429, 500].map(status => shownRow("tags.create", status)), shownRow("tags.create", 200, { observed: "unconfirmed" }));
    const named = [{ ...shownRow("tags.create", 200), scenario: "base/member/tag" }, { ...shownRow("tags.create", 403), scenario: "off/member/tag" }];
    const records = new Map([[training, { pool: "derive", cassette: training, sha256: "digest", calls: 8, feature: "capabilities" }],
        [matrix, { pool: "historical", cassette: matrix, sha256: "digest", calls: 2 }]]);
    const check = checkProvenance(records, { sources: [{ file: training, sha256: "digest" }, { file: matrix, sha256: "digest" }] }, [], [],
        file => file === matrix ? named : [measuredFile, training].includes(file) ? rows : undefined);
    const cites = (status, http, citation) => check({ status, http, code: null, source: citation }, "tags.create", "member");
    for (const at of [measuredFile + "#/rows/", training + "#rows/"]) {
        cites("restricted", null, at + 1);
        cites("restricted", 400, at + 2);
        cites("supported", null, at + 0);
        cites("restricted", 403, at + 1);
        for (const [status, http, row] of [["restricted", null, 0], ["supported", null, 1], ["restricted", null, 3], ["restricted", 403, 2], ["supported", 200, 1],
            // A refused request, a missing object, a rate limit and a server error say nothing about the role.
            ["restricted", null, 2], ["restricted", null, 4], ["restricted", null, 5], ["restricted", null, 6], ["supported", null, 7]]) {
            assert.throws(() => cites(status, http, at + row), /missing, invalid or withheld|shows another answer/);
        }
    }
    // A refused entry write with code 501 names the missing field, so it shows a restriction.
    const required = shownRow("timeEntries.create", 400, { code: 501, observed: "required-field" });
    checkProvenance(records, { sources: [{ file: training, sha256: "digest" }] }, [], [], () => [required])(
        { status: "restricted", http: null, code: null, source: training + "#rows/0" }, "timeEntries.create", "member");
    cites("restricted", null, matrix + "#off/member/tag");
    cites("supported", null, matrix + "#base/member/tag");
    assert.throws(() => cites("restricted", null, matrix + "#base/member/tag"), /shows another answer/);
    assert.throws(() => cites("restricted", null, matrix + "#other/member/tag"), /shows another answer/);
});

test("a write with a body that the recorder withheld never reaches the transport", async () => {
    const policy = "5".padStart(24, "0");
    const request = { path: `/workspaces/${workspaceId}/time-off/policies/${policy}/requests`, query: {}, body: {} };
    const withheld = call("timeOff.submit", { request, response: { id: project } });
    const sent = call("timeOff.submit", { request: { ...request, body: { timeOffPeriod: { period: {} } } }, response: { id: project } });
    const refused = call("timeOff.submit", { request, status: 400, code: 501, response: { code: 501 } });
    let calls = 0;
    const denied = call("timeOff.submit", { request, status: 403, code: 501, response: { code: 501 } });
    const rows = await collect([snapshot, roster, withheld, sent, refused, denied], { model: {
        predictClockifyRequest: () => reply("supported", 200),
        createClockifyEmulator: () => ({
            requests: [{ action: "timeOff.submit", source }],
            fetch: async () => {
                calls++;
                return Response.json({ id: project }, { headers: { "X-Clockify-Emulator": "observed" } });
            },
        }),
    } });
    assert.deepEqual(rows.slice(2).map(row => row.results.transport === "request-body-withheld"), [true, false, false, true]);
    assert.deepEqual(rows.slice(2).map(row => row.withheld), [["timeOffPeriod"], undefined, undefined, ["timeOffPeriod"]]);
    assert.equal(calls, 2);
    const role = await collect([snapshot, roster, ...["users.giveRole", "users.removeRole"].map(action => {
        const row = call(action);
        return { ...row, request: { ...row.request, body: { role: "PROJECT_MANAGER" } } };
    })], { model: { createClockifyEmulator: () => assert.fail("no project or user of the role is known") } });
    assert.deepEqual(role.slice(2).map(row => [row.results.transport, row.withheld]), Array(2).fill(["request-body-withheld", ["entityId"]]));
});

const outcome = (role, status, row, context = {}) => ({ subject: "outcome", label: "observed", context: { role, plan: "TRIAL", ...context },
    value: { status }, evidence: [{ kind: "recording", rows: [row] }] });

/** A recorded row as a citation sees it: its operation, its status and what the status shows about the role. */
const shownRow = (action, status, row = {}) => ({ action, status, code: row.code, support: observedSupport(action, { status, ...row }) });

/** An emulator that decides nothing from a recording, and gives `status` when it may use its behaviour model. */
const modelOnly = (action, status, seen = [], body = null) => (context) => {
    seen.push(context);
    let decisions = "recorded";
    const requests = [];
    return { requests, configure: (options) => { decisions = options.decisions; }, fetch: async () => {
        if (decisions !== "model" || status === undefined) return noTransport().fetch();
        requests.push({ action });
        return new Response(body && JSON.stringify(body), { status, headers: { "X-Clockify-Emulator": "synthetic", "X-Clockify-Emulator-Decision": "model" } });
    } };
};

test("the behaviour model completes a prediction that no recorded decision covers, and needs a row that shows its answer", async () => {
    const remove = call("projects.delete");
    const score = async (status, claims, row = remove) => (await collect([snapshot, roster, row],
        { model: { createClockifyEmulator: modelOnly("projects.delete", status) }, claims })).at(-1);
    const claims = outcomeClaims(() => [outcome("owner", 200, source), outcome("owner", 400, training + "#rows/2")], () => true);
    const matched = await score(200, claims);
    assert.deepEqual([matched.results.http, matched.results.support, matched.results.transport, matched.decision, matched.predicted.source],
        [true, true, true, "model", source]);
    const differs = await score(400, claims);
    assert.deepEqual([differs.results.http, differs.predicted.http, differs.predicted.source], [false, 400, training + "#rows/2"]);
    // The recorded reply disproves a status that no row shows to the role. An equal status still needs a row that shows it.
    const absurd = await score(403, claims);
    assert.deepEqual([absurd.results.http, absurd.results.support, absurd.results.transport, absurd.predicted.http, absurd.predicted.source, absurd.decision],
        [false, false, false, 403, undefined, "model"]);
    assert.equal((await score(200, outcomeClaims(() => [outcome("owner", 200, source)], () => false))).results.http, "uncited-answer");
    assert.equal((await score(undefined, claims)).results.http, "transport-abstained");
    // Another role's row is no citation, except the owner's for an admin, whose answers the emulator uses as well.
    const admin = { ...remove, role: "admin", entity: undefined };
    const shown = call("timeEntries.create", { role: "admin", status: 201, response: { id: project, userId: "7".padStart(24, "0") } });
    const [asAdmin] = (await collect([snapshot, roster, shown, admin], { model: { createClockifyEmulator: modelOnly("projects.delete", 200) }, claims })).slice(-1);
    assert.deepEqual([asAdmin.results.http, asAdmin.predicted.source], [true, source]);
    const memberOnly = outcomeClaims(() => [outcome("member", 200, source)], () => true);
    assert.equal(memberOnly.cite("projects.delete", "member", 200), source);
    assert.equal(memberOnly.cite("projects.delete", "owner", 200), undefined);
    assert.equal((await score(200, memberOnly)).results.http, "uncited-answer");
});

test("a model answer keeps its error code, and the permission that the admission gave stays scored", async () => {
    const claims = outcomeClaims(() => [200, 400].map(status => outcome("owner", status, source)), () => true);
    const score = async (status, body, row, admission = abstain) => (await collect([snapshot, roster, call("projects.delete", row)], { claims, model: {
        predictClockifyRequest: () => admission, createClockifyEmulator: modelOnly("projects.delete", status, [], body) } })).at(-1);
    const refused = { status: 400, code: 501 };
    const same = await score(400, { code: 501 }, refused);
    assert.deepEqual([same.results.http, same.results.code, same.predicted.code], [true, true, 501]);
    assert.equal((await score(400, { code: 4005 }, refused)).results.code, false);
    // The admission says "restricted" without a status. The model's 200 decides the HTTP score, not the support score.
    const { results, permission } = await score(200, null, {}, reply("restricted", null));
    assert.deepEqual([results.http, results.support, permission.status], [true, false, "restricted"]);
});

test("recorded outcomes that all agree never stand in for an answer that the emulator did not give", async () => {
    const get = call("projects.get"), claims = outcomeClaims(() => [outcome("owner", 200, source), outcome("owner", 200, training + "#rows/2")], () => true);
    const score = async (rows, options) => (await collect(rows, { claims, ...options })).at(-1);
    const first = await score([get]);
    const shown = call("projects.create", { status: 201, response: { id: project } });
    const silent = await score([snapshot, roster, shown, get], { model: { createClockifyEmulator: modelOnly("projects.get", undefined) } });
    const unknown = await score([snapshot, get]);
    for (const [row, reason] of [[first, "no-prior-workspace-snapshot"], [silent, "transport-abstained"], [unknown, "actor-not-established"]]) {
        assert.deepEqual([row.results.http, row.results.support, row.predicted.http, row.decision], [reason, reason, null, undefined]);
    }
});

test("a claim that holds two recorded answers still shows a row for each", () => {
    const conflict = { ...outcome("owner", 200, source), value: undefined, evidence: [],
        conflict: [200, 404].map(status => ({ value: { status }, evidence: outcome("owner", status, source).evidence })) };
    assert.equal(outcomeClaims(() => [conflict], () => true).cite("projects.get", "owner", 404), source);
});

test("a later row names the caller of an earlier one, but a row never names its own", async () => {
    const own = call("timeEntries.create", { role: "member", status: 201, response: { id: project, userId: "7".padStart(24, "0") } });
    const list = call("projects.list", { role: "member" });
    const users = async (...rows) => {
        const seen = [];
        const scored = await collect([snapshot, roster, ...rows], { model: { createClockifyEmulator: modelOnly("projects.list", undefined, seen) } });
        return [seen.map(({ userId }) => userId), scored.at(-1).results.transport];
    };
    assert.deepEqual((await users(list, own))[0], [own.response.userId]);
    assert.deepEqual(await users(own), [[], "actor-not-established"]);
    assert.deepEqual((await users(own, list))[0], [own.response.userId]);
});

test("a new entry of the caller shows its time zone to every other row, but not to its own", async () => {
    const zoned = (timeZone) => call("timeEntries.create", { status: 201,
        response: { id: project, userId: actor, timeInterval: { start: "2026-12-14T10:00:00Z", end: null, duration: null, timeZone } } });
    const list = call("projects.list"), own = zoned("America/Los_Angeles");
    const zones = async (...rows) => {
        const seen = [];
        await collect([snapshot, roster, ...rows], { wanted: action => [list.operationId, own.operationId].includes(action),
            model: { createClockifyEmulator: modelOnly(list.operationId, undefined, seen) } });
        return seen.map(({ seed, userId }) => seed.users.find(user => user.id === userId).settings?.timeZone);
    };
    assert.deepEqual(await zones(list, own), ["America/Los_Angeles", undefined]);
    assert.deepEqual(await zones(own, list), [undefined, "America/Los_Angeles"]);
    // An update keeps the zone that the entry has, and another person may have made the entry.
    const update = call("timeEntries.update", { response: zoned("Europe/Belgrade").response,
        request: { path: "/workspaces/" + workspaceId + "/time-entries/" + project, query: {}, body: {} } });
    // A masked zone names none, and a caller with two zones in one recording has no known zone.
    for (const rows of [[update], [zoned("redacted")], [own, zoned("Europe/Belgrade")]]) {
        assert.equal((await zones(...rows, list)).at(-1), undefined);
    }
});

test("item writes, time-off requests and receipts are known to the rows after them", async () => {
    const policy = "5".padStart(24, "0"), requestId = "6".padStart(24, "0"), category = "8".padStart(24, "0"), expense = "9".padStart(24, "0");
    const seeds = async (action, ...rows) => {
        const seen = [];
        await collect([snapshot, roster, ...rows, call(action)], { model: { createClockifyEmulator: modelOnly(action, undefined, seen) } });
        return seen.at(-1).seed;
    };
    const draft = { id: project, userId: actor, status: "UNSENT", amount: 0 };
    const invoice = call("invoices.create", { status: 201, response: { id: project } });
    const line = { quantity: 100, unitPrice: 0 };
    const write = (action, body, order) => call(action, { response: draft, request: {
        path: "/workspaces/" + workspaceId + "/invoices/" + project + "/items" + (order ? "/" + order : ""), query: {}, body } });
    const add = write("invoiceItems.create", line), drop = write("invoiceItems.delete", undefined, "1");
    // The shape of a recorded line: capabilities-sweep-targets-invoicing-20261213235709808.json#rows/39.
    assert.deepEqual((await seeds("projects.list", invoice, add)).invoices, [{ ...draft, items: [{ order: 1, ...line }] }]);
    // The reply to a creation leaves out who made the invoice. Later reads name that person, also to another reader:
    // money-owners.json rows 11 and 12. A creation by an unknown caller names nobody.
    assert.equal((await seeds("projects.list", invoice)).invoices[0].userId, actor);
    assert.equal((await seeds("projects.list", { ...invoice, role: "member" })).invoices[0].userId, undefined);
    assert.deepEqual((await seeds("projects.list", invoice, add, add, drop)).invoices, [{ ...draft, items: [{ order: 1, ...line }] }]);
    // The lines of an invoice from before the recording, or after a write that the recording does not show, are unknown.
    for (const rows of [[add], [invoice, write("invoiceItems.create", {})], [invoice, drop]]) {
        assert.deepEqual((await seeds("projects.list", ...rows)).invoices, [draft]);
    }
    const root = "/workspaces/" + workspaceId + "/time-off/policies/" + policy + "/requests";
    const submitted = call("timeOff.submit", { request: { path: root, query: {}, body: {} }, response: { id: requestId, policyId: policy, userId: actor } });
    const withdrawn = call("timeOff.withdraw", { request: { path: root + "/" + requestId, query: {} }, response: { ...submitted.response } });
    assert.deepEqual((await seeds("projects.list", submitted)).timeOffRequests, [submitted.response]);
    assert.deepEqual((await seeds("projects.list", submitted, withdrawn)).timeOffRequests, []);
    // The real emulator takes every table that the replay remembers.
    const { createClockifyEmulator } = await import("../testkit/emulator.mjs");
    createClockifyEmulator({ settings: largeProfile, workspaceId, userId: actor, seed: await seeds("projects.list", invoice, add, submitted) });
    const body = { amount: 1, billable: false, date: "2026-12-14T02:30:28Z", userId: actor, categoryId: category };
    const saved = { id: expense, workspaceId, userId: actor, date: body.date, projectId: null, taskId: null, billable: false, locked: false };
    const kept = call("expenseCategories.create", { status: 201, response: { id: category, workspaceId, archived: false } });
    const upload = (file, fileId) => call("expenses.create", { status: 201, response: { ...saved, fileId },
        request: { path: "/workspaces/" + workspaceId + "/expenses", query: {}, body: { ...body, ...(file && { file }) } } });
    const receipt = "4".padStart(24, "0");
    assert.deepEqual((await seeds("projects.list", kept, upload("a.png", receipt))).expenses,
        [{ ...saved, categoryId: category, quantity: 1, fileId: receipt }]);
    for (const [file, fileId] of [["a.png", null], [undefined, receipt]]) {
        assert.equal(Object.hasOwn((await seeds("projects.list", kept, upload(file, fileId))).expenses[0], "categoryId"), false);
    }
});

test("a recording that decides a time-off request without its days replays to the end", async () => {
    // The replay knows no timeOffPeriod for the request of row 38. An exception in the twin stops the whole gate.
    const rows = await recordingReplay(await import("../testkit/emulator.mjs"))(folder + "capabilities-sweep-time-off-20261215205531714.json");
    assert.deepEqual(rows.filter(({ action }) => action === "timeOff.changeTimeOffRequestStatus").map(({ http, transport }) => [http, transport]), [[200, 200]]);
});

test("the replay gives the twin a number for each invoice and a file for each receipt, unless a number is recorded", async () => {
    const [first, second, expense, receipt, category] = [3, 5, 9, 4, 8].map(digit => String(digit).padStart(24, "0"));
    const made = (id, number) => call("invoices.create", { status: 201, response: { id, ...(number && { number }) } });
    const saved = { id: expense, workspaceId, userId: actor, date: "2026-12-14T02:30:28Z", projectId: null, taskId: null, billable: false, locked: false };
    const kept = call("expenseCategories.create", { status: 201, response: { id: category, workspaceId, archived: false } });
    const upload = call("expenses.create", { status: 201, response: { ...saved, fileId: receipt }, request: { path: "/workspaces/" + workspaceId + "/expenses",
        query: {}, body: { amount: 1, billable: false, date: saved.date, userId: actor, categoryId: category, file: "a.png" } } });
    const asked = async (...rows) => {
        let state;
        await collect([snapshot, roster, ...rows, call("projects.list")], { model: { createClockifyEmulator: ({ seed: { invoices, expenses } }) =>
            ({ ...noTransport(), state: state = { invoices: structuredClone(invoices), expenses } }) } });
        return state;
    };
    const { invoices, receipts } = await asked(made(first), made(second), kept, upload);
    assert.deepEqual(invoices.map(({ number }) => number), ["stand-in-1", "stand-in-2"]);
    assert.deepEqual([...receipts.keys()], [receipt]);
    assert.deepEqual((await asked(made(first, "INV-7"), made(second))).invoices.map(({ number }) => number), ["INV-7", undefined]);
});

test("a filtered list of invoices is compared in its order only when a recording has a number of them", async () => {
    const [first, second, third] = [3, 5, 7].map(digit => String(digit).padStart(24, "0")), listed = (...ids) => ({ total: ids.length, invoices: ids.map(id => ({ id })) });
    const paid = call("workspaces.get", { response: { ...snapshot.response, featureSubscriptionType: "TRIAL", currencies: [{ id: "4".padStart(24, "0"), code: "USD", isDefault: true }] } });
    const compared = async (number, reply) => {
        const made = [{ id: first, ...(number && { number }) }, { id: second }].map(response => call("invoices.create", { status: 201, response }));
        const createClockifyEmulator = ({ seed: { invoices } }) => ({ ...noTransport(), workspace: { currencies: [{}] }, ...(invoices.length === 2 && {
            state: { invoices: structuredClone(invoices), expenses: [] }, requests: [{ action: "invoices.filter", source }],
            fetch: async () => Response.json(reply, { headers: { "X-Clockify-Emulator": "observed" } }) }) });
        return (await collect([paid, roster, ...made, call("invoices.filter", { response: listed(second, first) })], { model: { createClockifyEmulator } })).at(-1).results.fields;
    };
    assert.deepEqual([await compared(undefined, listed(first, second)), await compared("INV-7", listed(first, second)), await compared("INV-7", listed(second, first))], [true, false, true]);
    assert.equal(await compared(undefined, listed(first, third)), false);
    // The recorded list has only the IDs, so the other fields of the twin's list are no difference.
    const whole = { total: 2, invoices: [first, second].map(id => ({ id, status: "UNSENT", amount: 0 })) };
    assert.equal(await compared(undefined, whole), true);
});

test("the reply to a copied invoice is compared like that of a new one, without its ID", async () => {
    const [invoice, copied, other] = [3, 5, 7].map(digit => String(digit).padStart(24, "0"));
    const paid = call("workspaces.get", { response: { ...snapshot.response, featureSubscriptionType: "TRIAL", currencies: [{ id: "4".padStart(24, "0"), code: "USD", isDefault: true }] } });
    const draft = { userId: actor, status: "UNSENT", amount: 0, paid: null, currency: "USD" };
    const compared = async (reply) => {
        const copy = call("invoices.duplicate", { status: 201, response: { id: copied, ...draft } });
        copy.request.path = copy.request.path.replace(project, invoice);
        const createClockifyEmulator = () => {
            const requests = [];
            return { workspace: { currencies: [{}] }, requests, fetch: async path => {
                requests.push({ action: path.endsWith("/duplicate") ? "invoices.duplicate" : "invoices.create", source });
                return Response.json(reply, { status: 201, headers: { "X-Clockify-Emulator": "observed" } });
            } };
        };
        const made = call("invoices.create", { status: 201, response: { id: invoice, ...draft } });
        return (await collect([paid, roster, made, copy], { model: { createClockifyEmulator } })).at(-1);
    };
    assert.equal((await compared({ id: other, ...draft })).results.fields, true);
    assert.deepEqual((await compared({ id: other, ...draft, amount: 500 })).differingFields, ["amount"]);
});

test("an answer of the behaviour model may cite any recording its claims come from, but no held-out row", () => {
    const heldOut = folder + "capabilities-validation-1.json", interrupted = folder + "capabilities-sweep-1.json";
    const pools = { [training]: "derive", [interrupted]: "interrupted", [heldOut]: "heldOut" };
    const records = new Map(Object.entries(pools).map(([cassette, pool]) => [cassette, { pool, cassette, sha256: "digest", calls: 1, feature: "capabilities" }]));
    const check = checkProvenance(records, { sources: [] }, [], [], () => [{ action: "tags.create", status: 403 }]);
    const cites = (file, http = 403, claimed = true, recorded = 403) => check({ status: "restricted", http, code: null, source: file && file + "#rows/0" }, "tags.create", "member", claimed && { modeled: true, recorded });
    cites(training);
    cites(interrupted);
    for (const [file, http] of [[heldOut], [undefined], [training, 400]]) assert.throws(() => cites(file, http), /needs a recorded row/);
    // Without a citation, only an answer that differs from the recorded reply passes, as a disagreement.
    cites(undefined, 400);
    assert.throws(() => cites(undefined, 400, true, null), /needs a recorded row/);
});

test("a measured rule may cite a training run that the evidence list lacks, and no recording of another pool", () => {
    const cassettes = { derive: "developer-walk-1", heldOut: "capabilities-validation-1", interrupted: "capabilities-sweep-1", timing: "testkit-1", other: "reports-1" };
    const at = pool => folder + cassettes[pool] + ".json";
    const records = new Map(Object.keys(cassettes).map(pool => [at(pool), { pool, cassette: at(pool), sha256: "digest", calls: 2, feature: "developer-walk" }]));
    const check = checkProvenance(records, { sources: [] }, [], [], () => [shownRow("timeEntries.listForUser", 400), shownRow("timeEntries.listForUser", 200)]);
    const cites = (pool, row = 0, action = "timeEntries.listForUser") =>
        check({ status: "restricted", http: 400, code: 501, source: at(pool) + "#/rows/" + row }, action, "member");
    cites("derive");
    cites("interrupted");
    // The row must show this answer to this operation.
    for (const [row, action] of [[1], [2], [0, "timeEntries.get"]]) assert.throws(() => cites("derive", row, action), /missing, invalid or withheld/);
    for (const pool of ["heldOut", "timing", "other"]) assert.throws(() => cites(pool), /missing, invalid or withheld/);
});

test("the report tells apart what decided the HTTP status", () => {
    const card = scorecard(), counter = card.recording({ pool: "derive", cassette: training, feature: "capabilities", calls: 3 });
    const other = { support: "no-support-prediction", code: "no-observed-code", transport: "transport-abstained", fields: "transport-abstained" };
    for (const [index, [decision, http]] of [["recorded", true], ["model", false], ["model", true]].entries()) {
        counter.append({ index, kind: "request", action: "tags.get", role: "owner", http: 200, predicted: { http: http ? 200 : 400 },
            decision, results: { http, ...other } });
    }
    counter.finish();
    assert.deepEqual(card.result.decisions, { recorded: { compared: 1, matched: 1 }, model: { compared: 2, matched: 1 } });
    const rendered = updateDocumentation("<!-- emulator-agreement:start -->\n<!-- emulator-agreement:end -->", { ...card.result, supplemental: {
        manifest: { records: {} }, campaign: { deferred: 0 }, differential: { checked: 0, skipped: 0 }, fixtures: [], replayExamples: [],
    } });
    assert.match(rendered, /behaviour model decides [^|]*\| 1\/2 \(50\.00%\)/);
});

test("an accepted status change is in the roster of the next request, also when its reply shows no person", async () => {
    const change = status => call("workspaces.updateUserStatus", { request: { path: `/workspaces/${workspaceId}/users/${project}`, query: {}, body: { status } } });
    const people = { ...roster, response: [...roster.response, { id: project, status: "ACTIVE", roles: [] }] };
    const seen = [];
    await collect([snapshot, people, change("INACTIVE"), { ...change("ACTIVE"), status: 403 }, change("ACTIVE"), change("INACTIVE")], { model: {
        predictClockifyRequest(request, { seed }) {
            if (request.method !== "PUT") return abstain;
            const { status, memberships } = seed.users.find(user => user.id === project);
            seen.push([status, memberships?.map(({ targetId, membershipType, membershipStatus }) => [targetId, membershipType, membershipStatus])]);
            return abstain;
        },
        createClockifyEmulator: noTransport,
    } });
    // The account of an inactive member stays active, and the membership has the new status (live-inactive-members.json rows 0 to 31).
    const own = status => ["ACTIVE", [[workspaceId, "WORKSPACE", status]]];
    assert.deepEqual(seen, [["ACTIVE", undefined], own("INACTIVE"), own("INACTIVE"), own("ACTIVE")]);
});

test("a person whose status the recorder masked is in the roster without one, and the emulator takes that roster", async () => {
    const people = { ...roster, response: [...roster.response, { id: project, name: "redacted", status: "redacted", roles: [] }] }, seen = [];
    await collect([snapshot, people, call("workspaces.updateUserStatus", { request: { path: `/workspaces/${workspaceId}/users/${project}`, query: {}, body: { status: "ACTIVE" } } })], { model: {
        predictClockifyRequest(request, { seed }) {
            if (request.method === "PUT") seen.push(seed.users);
            return abstain;
        },
        createClockifyEmulator: noTransport,
    } });
    const [users] = seen, person = users.find(user => user.id === project);
    assert.deepEqual(["status" in person, person.name, users.length], [false, "redacted", roster.response.length + 1]);
    assert.doesNotThrow(() => createClockifyEmulator({ workspaceId, seed: { users } }));
});

test("a derived refusal needs its rule and every anchor, and never supplies HTTP", () => {
    const file = folder + "capabilities-sweep-task-rates-off-20261214010011932.json";
    const ledger = JSON.parse(readFileSync(new URL("../spec/evidence/live-probe-ledger.json", import.meta.url)));
    const record = ledger.elevation.runs.find(item => item.cassette === file);
    let refused = Array(record.calls).fill(shownRow("tasks.updateCostRate", 403));
    const check = checkProvenance(new Map([[file, record]]), { sources: [{ file, sha256: record.sha256 }] }, [], [], () => refused);
    const anchor = file + "#rows/757", workspace = file + "#rows/0";
    const derived = { action: "tasks.updateCostRate", role: "member", status: "restricted", evidence: "derived",
        rule: "disabled-module", source: anchor, derivedFrom: [anchor], http: null, code: null };
    check(derived);
    // The rule names the refusal, so an unlabelled 400 with code 501 is enough. An error of another kind is not.
    const citing = (status, code) => {
        refused = Array(record.calls).fill(shownRow("tasks.updateCostRate", status, { code }));
        check(derived);
    };
    for (const [status, code] of [[400, null], [404, 501], [500, 501], [200, null]]) assert.throws(() => citing(status, code), /shows another answer/);
    citing(400, 501);
    for (const changed of [{ rule: "other" }, { status: "supported" }, { http: 403 }, { derivedFrom: [] },
        { source: workspace, derivedFrom: [workspace] }, { action: "workspaces.get", source: workspace, derivedFrom: [workspace] },
        { action: "tasks.delete" }, { rule: "required-field" }, { derivedFrom: [anchor, workspace] },
        { derivedFrom: [anchor, file + "#rows/" + record.calls] }, { source: workspace }]) {
        assert.throws(() => check({ ...derived, ...changed }), /derived refusal/);
    }
});

test("the agreement tool uses the registered pool and retains its training label",()=>{
    assert.equal(partition({feature:"testkit",cassette:"x.json",pool:"heldOut"}),"heldOut");
    assert.equal(partition({feature:"other",cassette:"x.json",pool:"derive"}),"training");
});

test("missing, forged and unknown ledger pools cannot select a cohort",async()=>{
    const {recordingInventory}=await import("./emulator-agreement.mjs");
    for(const pool of [undefined,"training","broken",null]) {
        assert.throws(()=>partition({pool,feature:"capabilities",cassette:"f.json"}),/pool/);
    }
    const ledger = JSON.parse(readFileSync(new URL("../spec/evidence/live-probe-ledger.json",import.meta.url)));
    for(const pool of [undefined,"heldOut","derive"]){
        const tampered=structuredClone(ledger);
        tampered.elevation.runs.find(r=>r.pool!==pool).pool=pool;
        assert.throws(()=>recordingInventory(()=>Buffer.from(JSON.stringify(tampered))),/ledger digest/);
    }
});

test("recomputing the assignment hash cannot authorize an edited ledger",async()=>{
    const {recordingInventory}=await import("./emulator-agreement.mjs");
    const {assignmentHash}=await import("./model/pools.mjs");
    const ledger=JSON.parse(readFileSync(new URL("../spec/evidence/live-probe-ledger.json",import.meta.url)));
    ledger.elevation.runs.find(r=>r.pool==="heldOut").pool="derive";
    ledger.elevation.assignmentsSha256=assignmentHash(ledger.elevation.runs);
    const edited=Buffer.from(JSON.stringify(ledger,null,2)+"\n");
    assert.throws(()=>recordingInventory(path=>path.endsWith("live-probe-ledger.json")?edited:
        readFileSync(new URL("../"+path,import.meta.url))),/ledger digest/);
});

test("the agreement budget fails on one more mismatch or one more omitted row, and a write only lowers it", async () => {
    const { budgetCounts, checkBudget, lowerBudget, renderBudget } = await import("./emulator-agreement.mjs");
    const skip = { support: "no-support-prediction", code: "no-observed-code", transport: "transport-abstained", fields: "transport-abstained" };
    const rows = [
        { http: 200, predicted: { http: 200 }, results: { http: true, ...skip } },
        { http: 403, predicted: { http: 200 }, results: { http: false, ...skip } },
        { http: 200, predicted: { http: null }, results: { http: "unmodeled-request-or-target", ...skip } },
    ];
    const counted = (list) => {
        const card = scorecard();
        const run = card.recording({ pool: "derive", cassette: training, feature: "capabilities", calls: list.length });
        list.forEach((row, index) => run.append({ index, kind: "request", role: "owner", action: "tags.get", decision: "recorded", ...row }));
        run.finish();
        return budgetCounts(JSON.parse(renderJson(card.result)));
    };
    const counts = counted(rows);
    assert.equal(counts["mismatches.http"], 1);
    assert.equal(counts.disagreements, 1);
    assert.equal(counts["omitted.http.unmodeled-request-or-target"], 1);
    assert.equal(counts["omitted.code.no-observed-code"], 3);
    const reason = "The recording holds no code.";
    const budget = lowerBudget(Object.fromEntries(Object.keys(counts).map(name => [name, { allowed: 9, reason }])), counts);
    assert.deepEqual(budget["omitted.code.no-observed-code"], { allowed: 3, reason });
    checkBudget(budget, counts);

    const mismatch = counted([...rows, { http: 404, predicted: { http: 200 }, results: { http: false, ...skip } }]);
    assert.throws(() => checkBudget(budget, mismatch),
        error => /mismatches\.http is 2, the budget allows 1\b/.test(error.message) &&
            /disagreements is 2, the budget allows 1\b/.test(error.message) && /reason/.test(error.message));
    const omitted = counted([...rows, { http: 200, predicted: { http: null }, results: { http: "no-matching-context", ...skip } }]);
    assert.throws(() => checkBudget(budget, omitted), /omitted\.http\.no-matching-context is 1, the budget allows 0\b/);
    assert.throws(() => checkBudget(budget, counted([...rows, rows[2]])),
        /omitted\.http\.unmodeled-request-or-target is 2, the budget allows 1\b/);

    // A write keeps an entry that the count is above, so the check stays red until a person raises it.
    assert.deepEqual(lowerBudget(budget, mismatch)["mismatches.http"], { allowed: 1, reason });
    assert.deepEqual(lowerBudget(budget, omitted)["omitted.http.no-matching-context"], { allowed: 0 });
    // A reason stays when the count falls, and goes at zero.
    // The extra row is one more mismatch and one more omitted row in the four other metrics: each count needs its own raise.
    assert.throws(() => checkBudget({ ...budget, "mismatches.http": { allowed: 2, reason } }, mismatch),
        /disagreements is 2/);
    const raised = Object.fromEntries(Object.entries(mismatch).map(([name, count]) =>
        [name, count > budget[name].allowed ? { allowed: count, reason } : budget[name]]));
    checkBudget(raised, mismatch);
    assert.deepEqual(lowerBudget(raised, mismatch), raised);
    assert.deepEqual(lowerBudget(raised, counts), budget);
    assert.deepEqual(lowerBudget(budget, { "mismatches.http": 0 }), { "mismatches.http": { allowed: 0 } });
    const fewer = counted(rows.slice(0, 2));
    assert.equal(lowerBudget(budget, fewer)["omitted.http.unmodeled-request-or-target"], undefined);
    assert.throws(() => checkBudget({ ...budget, "mismatches.http": { allowed: "1" } }, counts), /invalid budget entry mismatches\.http/);
    // A count above zero needs a reason, whether the count is new or old.
    for (const missing of [undefined, "", " "]) {
        assert.throws(() => checkBudget({ ...budget, "mismatches.http": { allowed: 1, reason: missing } }, counts),
            /mismatches\.http allows 1 without a reason/);
    }
    assert.equal(renderBudget(JSON.parse(renderBudget(raised))), renderBudget(raised));
});

test("the rows that the emulator does not answer are open work by operation, outside the budget", async () => {
    const { budgetCounts, checkAbstained, lowerAbstained, renderAbstained } = await import("./emulator-agreement.mjs");
    const card = scorecard(), run = card.recording({ pool: "derive", cassette: training, feature: "capabilities", calls: 3 });
    const silent = "transport-abstained", none = "no-observed-code";
    for (const [index, [action, http]] of [["tags.get", silent], ["tags.get", true], ["tags.list", silent]].entries()) {
        run.append({ index, kind: "request", role: "owner", action, http: 200, predicted: { http: 200 }, decision: "recorded",
            results: { http, support: "ambiguous-observation", code: none, transport: silent, fields: silent } });
    }
    run.finish();
    const report = JSON.parse(renderJson(card.result)), { abstained } = report;
    assert.deepEqual(abstained, { "tags.get": { example: training + "#rows/0", http: 1, transport: 2, fields: 2 },
        "tags.list": { example: training + "#rows/2", http: 1, transport: 1, fields: 1 } });
    // No reason can make such a row a limit of the recordings, so the budget has no entry for it.
    assert.deepEqual(Object.keys(budgetCounts(report)).filter(name => name.includes(silent)), []);

    const open = { "tags.get": { http: 1, transport: 2, fields: 2 }, "tags.list": { http: 1, transport: 1, fields: 1 } };
    checkAbstained(open, abstained);
    checkAbstained({}, {});
    assert.throws(() => checkAbstained({ ...open, "tags.get": { http: 1, transport: 1, fields: 2 } }, abstained),
        error => /tags\.get transport is 2, listed 1 \(example .*#rows\/0\)/.test(error.message) && !/tags\.list/.test(error.message));
    assert.throws(() => checkAbstained({ "tags.get": open["tags.get"] }, abstained), /tags\.list http is 1, listed 0/);
    assert.throws(() => checkAbstained({ ...open, "tags.get": { http: "1" } }, abstained), /invalid count/);
    // A write lowers a count, takes an answered operation out and puts none in.
    assert.deepEqual(lowerAbstained({ ...open, "tags.get": { http: 9, transport: 1, fields: 2 }, "tags.delete": { http: 1 } }, abstained),
        { "tags.get": { http: 1, transport: 1, fields: 2 }, "tags.list": open["tags.list"] });
    assert.deepEqual(lowerAbstained({}, abstained), {});
    assert.deepEqual(JSON.parse(renderAbstained(open)), open);
    assert.equal(renderAbstained({}), "{}\n");
});

test("the committed list of open requests is the committed report's counts", async () => {
    const { checkAbstained, lowerAbstained, renderAbstained } = await import("./emulator-agreement.mjs");
    const evidence = (name) => readFileSync(new URL("../spec/evidence/" + name, import.meta.url), "utf8");
    const { abstained } = JSON.parse(evidence("emulator-agreement.json")), text = evidence("agreement-abstained.json");
    checkAbstained(JSON.parse(text), abstained);
    assert.equal(renderAbstained(lowerAbstained(JSON.parse(text), abstained)), text);
});

test("the check of the whole report refuses a new disagreement and a request that is newly without an answer", async () => {
    const { main } = await import("./emulator-agreement.mjs");
    const committed = readFileSync(new URL("../spec/evidence/emulator-agreement.json", import.meta.url));
    const written = new URL("../spec/evidence/agreement-reasons/", import.meta.url);
    const reasons = readdirSync(written).flatMap(name => JSON.parse(readFileSync(new URL(name, written)))).filter(entry => entry.evidence);
    const check = (change = () => {}) => {
        const report = JSON.parse(committed);
        change(report);
        // The committed report holds one row of each group. The gate itself checks the rows that the reasons cite.
        const rowsOf = new Map(report.disagreements.map(group => [group, new Set([group.example, ...reasons
            .filter(({ match }) => Object.entries(match).every(([key, value]) => isDeepStrictEqual(value, group[key]))).map(({ evidence }) => evidence)])]));
        return main(["--check"], async () => ({ report, rowsOf }));
    };
    await check();
    // A changed group has no reason, and a reason that it had matches no group any more.
    for (const at of [0, -1]) {
        await assert.rejects(check(({ disagreements }) => { disagreements.at(at).observed = 418; }), /disagreement without a reason: .*418|entry \d+ matches no disagreement group/);
    }
    await assert.rejects(check(({ abstained }) => { abstained["tags.none"] = { http: 1, example: training + "#rows/0" }; }), /tags\.none http is 1/);
    await assert.rejects(check(({ totals }) => { totals.http.matched--; }), /mismatches\.http is/);
});

test("the committed agreement budget is the committed report's counts", async () => {
    const { budgetCounts, checkBudget, lowerBudget, renderBudget } = await import("./emulator-agreement.mjs");
    const evidence = (name) => readFileSync(new URL("../spec/evidence/" + name, import.meta.url), "utf8");
    const counts = budgetCounts(JSON.parse(evidence("emulator-agreement.json")));
    const text = evidence("agreement-budget.json");
    checkBudget(JSON.parse(text), counts);
    assert.equal(renderBudget(lowerBudget(JSON.parse(text), counts)), text);
});

test("every disagreement group needs a reason that fits it, or a line in open.json", async () => {
    const { checkReasons, lowerOpen, unexplainedGroups } = await import("./emulator-agreement.mjs");
    const groups = [
        { action: "tags.delete", metrics: ["http", "transport"], observed: 404, predicted: 200, transport: 200, count: 2, example: training + "#rows/7" },
        { action: "projects.get", metrics: ["fields"], observed: 200, fields: ["duration"], count: 5, example: training + "#rows/8" },
    ];
    const rowsOf = new Map([[groups[0], new Set([training + "#rows/0", training + "#rows/7"])], [groups[1], new Set([training + "#rows/8"])]]);
    const reason = { match: { action: "tags.delete", metrics: ["http", "transport"], observed: 404, predicted: 200, transport: 200 },
        reason: "The next identical request got 200.", evidence: training + "#rows/0" };
    const explain = (...entries) => unexplainedGroups(groups, { "tags.json": entries }, rowsOf);
    assert.deepEqual(explain(reason), [groups[1]]);
    assert.deepEqual(explain(), groups);

    const { transport: _, ...partial } = reason.match;
    for (const [change, problem] of [
        [{ match: { ...reason.match, observed: 400 } }, /matches no disagreement group/], [{ match: partial }, /matches no disagreement group/],
        [{ match: { ...reason.match, count: 2 } }, /matches no disagreement group/], [{ match: undefined }, /matches no disagreement group/],
        [{ reason: "  " }, /has no reason/], [{ reason: undefined }, /has no reason/],
        // A row where the emulator agrees, a row of another group, and no row at all.
        ...[training + "#rows/1", training + "#rows/8", training + "#rows/7#x", folder + "unregistered.json#rows/0", undefined]
            .map(evidence => [{ evidence }, /cites no row of its group of tags\.delete, for example .*#rows\/7/]),
    ]) assert.throws(() => explain({ ...reason, ...change }), problem);
    assert.throws(() => explain(reason, reason), /repeats the reason/);

    // A group without a reason fails unless open.json lists it. A write takes a line out of open.json and puts none in.
    const open = groups.map(({ count, example, ...match }) => match);
    checkReasons(explain(), open);
    checkReasons([], []);
    assert.throws(() => checkReasons(explain(reason), []), /without a reason: .*projects\.get.*agreement-reasons/);
    assert.throws(() => checkReasons(explain(), [open[0]]), error => /projects\.get/.test(error.message) && !/tags\.delete/.test(error.message));
    assert.deepEqual(lowerOpen(open, explain(reason)), [open[1]]);
    assert.deepEqual(lowerOpen([], explain()), []);
});

test("each disagreement group of the committed report has a reason or is open", async () => {
    const { checkReasons } = await import("./emulator-agreement.mjs");
    const evidence = (name) => JSON.parse(readFileSync(new URL("../spec/evidence/" + name, import.meta.url), "utf8"));
    const written = readdirSync(new URL("../spec/evidence/agreement-reasons/", import.meta.url))
        .flatMap(name => evidence("agreement-reasons/" + name).map(entry => entry.match ?? entry));
    checkReasons(evidence("emulator-agreement.json").disagreements, written);
});
