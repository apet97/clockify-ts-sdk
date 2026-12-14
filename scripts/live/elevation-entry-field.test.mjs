import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { projectEvidence } from "../../testkit/cassettes.mjs";
import { createEntryFieldProbe, entryFieldOptions } from "./elevation-entry-field.mjs";
import { elevationRoute, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const flagged = "--kiosk-off";
const owner = "owner";
const variants = [
    ["TXT", "txt"], ["NUMBER", "number"], ["LINK", "link"], ["CHECKBOX", "checkbox"],
    ["DROPDOWN_SINGLE", "single"], ["DROPDOWN_MULTIPLE", "multiple"],
];

function assertRedacted(rows) {
    assert.ok(!/abcdef\d{18}|entry-check-|"value":|allowedValues|zz-sdk-test-(alpha|beta)|app\.clockify\.me/.test(JSON.stringify(rows)));
}

// Use a generated client and its real serializer. The only transport is this
// in-memory workspace, which persists across separate simulated CLI invocations.
function sandbox() {
    let counter = 0;
    const id = () => "abcdef" + String(++counter).padStart(18, "0");
    const workspaceId = id();
    const settings = { forceProjects: false, forceTasks: false, forceTags: false, forceDescription: false,
        lockTimeEntries: null, automaticLock: null };
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: settings };
    const users = roleNames.map((role) => ({ id: id(), status: "ACTIVE",
        roles: role === "member" ? [] : [{ role: role === owner ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    // Ambiguous role labels make a blind first-match implementation unsafe.
    const roster = [...users.slice(1).map((user) => ({ ...user, id: id() })), ...users];
    const original = { id: id(), entityType: "TIMEENTRY", type: "TXT", status: "VISIBLE", name: "prior", required: false, workspaceId };
    const entries = new Map();
    const state = { mode: "", field: null, project: null, rows: [], original, users, entries, id, settings };
    async function run(...args) {
        const { execute, beforeRequest } = createEntryFieldProbe(args);
        const rows = state.rows = [];
        const prefix = "zz-sdk-test-202612130000" + String(++counter).padStart(5, "0") + "-";
        const { clean, query, path } = projectEvidence(workspaceId);
        let marker = { case: "workspace" };
        const fetchFor = (role, actor) => workspaceOnlyFetch(workspaceId, async (request) => {
            const { op, url, path: route } = elevationRoute(request, path);
            const body = await scopedRequestBody(request, workspaceId);
            const wire = { op, role, url: new URL(url), dataSent: body };
            const { mode, field } = state;
            if (op.name === "timeEntries.createForUser") {
                if (mode === "wire-target") wire.url.pathname = wire.url.pathname.replace(actor.id, original.id);
                if (mode === "wire-field") body.customFields[0].customFieldId = original.id;
                if (mode === "wire-extra") body.customFields.push({ customFieldId: original.id });
                if (mode === "wire-value") body.customFields[0].value = "substituted";
            }
            if (mode === "wire-choices" && op.name === "customFields.updateForWorkspace") body.allowedValues.push("extra");
            if (mode === "wire-memberships" && op.name === "customFields.createForWorkspace") body.memberships = [actor.id];
            if (mode === "wire-delete" && op.name === "customFields.deleteForWorkspace") {
                wire.url.pathname = wire.url.pathname.replace(field.id, original.id);
            }
            if (op.name === "timeEntries.updateForUser") {
                if (mode === "wire-stop-role") wire.role = "other";
                if (mode === "wire-stop-target") wire.url.pathname = wire.url.pathname.replace(actor.id, original.id);
                if (mode === "wire-stop-extra") body.description = "not requested";
                if (mode === "wire-stop-method") wire.op = { ...op, method: "DELETE" };
                if (mode === "wire-stop-repeat") beforeRequest(wire);
            }
            beforeRequest(wire);
            const row = { ...marker, role, operationId: op.operationId, action: op.name, method: request.method,
                request: { path: route, query: query(url.searchParams), ...(body && { body: clean(body) }) } };
            rows.push(row);
            function reply(data, status = 200) {
                row.status = status;
                row.response = clean(data);
                if (status === 400) row.code = 501;
                return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
            }
            const parts = url.pathname.split("/");
            const target = parts.at(-1);
            if (!op.name.startsWith("timeEntries.")) assert.equal(role, owner);
            switch (op.name) {
                case "workspaces.get": return reply(workspace);
                case "webhooks.list": return reply({ webhooks: [], workspaceWebhookCount: mode === "stop-listener" ? 1 : 0 });
                case "users.list": return reply(roster);
                case "customFields.listForWorkspace":
                    assert.equal(url.searchParams.get("entity-type"), "TIMEENTRY");
                    if (mode === "partial") row.lastPage = false;
                    return reply(field ? [original, field] : [original]);
                case "customFields.createForWorkspace":
                    assert.ok(!field);
                    assert.equal(body.entityType, "TIMEENTRY");
                    assert.equal(body.required, !args.includes("--optional"));
                    assert.equal(body.onlyAdminCanEdit, false);
                    assert.equal(Object.hasOwn(body, "workspaceDefaultValue"), false);
                    if (["DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE"].includes(body.type)) {
                        assert.deepEqual(body.allowedValues, ["zz-sdk-test-alpha", "zz-sdk-test-beta"]);
                    } else assert.equal(Object.hasOwn(body, "allowedValues"), false);
                    state.field = { ...body, workspaceId, id: id(), required: body.required && !["needs-update", "needs-ui"].includes(mode) };
                    if (body.type === "CHECKBOX") state.field.workspaceDefaultValue = state.field.required ? null : false;
                    return reply(state.field, 201);
                case "customFields.updateForWorkspace":
                    assert.equal(field.id, target);
                    assert.equal(field.name, body.name);
                    assert.deepEqual(body, { name: field.name, type: field.type, status: "VISIBLE", onlyAdminCanEdit: false,
                        ...(field.allowedValues && { allowedValues: field.allowedValues }),
                        required: marker.case === "entry-field-enable" || args[0] === "--required" });
                    if (mode !== "needs-ui") field.required = body.required;
                    if (field.type === "CHECKBOX") field.workspaceDefaultValue = field.required ? null : false;
                    return reply(field);
                case "customFields.deleteForWorkspace":
                    assert.equal(field.id, target);
                    assert.notEqual(target, original.id);
                    if (mode !== "leftover") state.field = null;
                    return reply(null, 204);
                case "projects.create":
                    assert.equal(body.isPublic, true);
                    state.project = { id: id(), workspaceId, name: body.name, public: true, archived: false, memberships: [] };
                    return reply(state.project, 201);
                case "projects.get": return reply(state.project);
                case "customFields.listForProject":
                    if (mode === "project-choices") return reply([{ ...field, allowedValues: ["extra"] }]);
                    return reply(mode === "not-inherited" ? [] : [field]);
                case "projects.update":
                    assert.equal(target, state.project.id);
                    assert.equal(body.archived, true);
                    state.project.archived = true;
                    return reply(state.project);
                case "projects.delete":
                    assert.equal(target, state.project.id);
                    assert.equal(state.project.archived, true);
                    state.project = null;
                    return reply(null, 204);
                case "projects.list": return reply(state.project ? [state.project] : []);
                case "timeEntries.listInProgress":
                    if (mode !== "stop-incomplete") row.lastPage = true;
                    return reply(mode === "busy" ? [{ id: original.id }] : [...entries.values()].filter((e) => !e.timeInterval.end));
                case "timeEntries.listForUser":
                    row.lastPage = true;
                    if (state.stale && marker.case === "entry-field-entry-cleanup") {
                        const item = state.stale;
                        state.stale = null;
                        return reply([item]);
                    }
                    if (url.searchParams.has("in-progress")) {
                        assert.equal(parts.at(-2), actor.id);
                        if (state.staleCaller) {
                            const item = state.staleCaller;
                            state.staleCaller = null;
                            return reply([item]);
                        }
                        const active = [...entries.values()].filter((entry) => entry.userId === actor.id && !entry.timeInterval.end);
                        if (mode === "race") return reply([{ id: original.id }]);
                        if (active.length && mode === "stop-many") return reply([...active, { id: original.id }]);
                        if (active.length && mode === "stop-replaced") return reply([{ ...active[0], id: original.id }]);
                        if (active.length && mode === "stop-partial") row.lastPage = false;
                        return reply(active);
                    }
                    return reply([...entries.values()].filter((item) => item.description === url.searchParams.get("description")));
                case "timeEntries.get": {
                    if (mode === "not-yet-visible" && rows.filter(r => r.action === op.name).length === 1) {
                        return reply({}, 404);
                    }
                    if (mode === "delayed-timer" && rows.filter((r) => r.action === op.name).length === 1) {
                        return reply({ code: 501 }, 400);
                    }
                    const entry = structuredClone(entries.get(target));
                    if (mode === "stop-wrong-read" && marker.case === "entry-field-stop-before") entry.userId = original.id;
                    if (mode === "stop-wrong-after" && marker.case === "entry-field-stop-after") entry.timeInterval.end = null;
                    if (marker.case === "entry-field-omission-check") {
                        assert.equal(role, owner);
                        assert.deepEqual(entry.customFieldValues, []);
                        return reply(entry);
                    }
                    const value = entry.customFieldValues[0];
                    if (mode === "empty") value.value = null;
                    if (mode === "absent") entry.customFieldValues = [];
                    if (mode === "duplicate") entry.customFieldValues.push(value);
                    if (mode === "reference") value.timeEntryId = original.id;
                    if (mode === "entry-source") value.sourceType = "TIMEENTRY";
                    if (mode === "source") value.sourceType = "PROJECT";
                    if (mode === "type") value.value = JSON.stringify(value.value);
                    if (mode === "value") value.value = ["substituted"];
                    return reply(entry);
                }
                case "timeEntries.updateForUser": {
                    assert.equal(parts.at(-2), actor.id);
                    assert.equal(rows.at(-2).action, "timeEntries.listForUser");
                    assert.equal(rows.at(-2).role, role);
                    assert.equal(rows.at(-2).lastPage, true);
                    assert.equal(rows.at(-2).response.length, 1);
                    assert.deepEqual(body, { end: body.end });
                    const active = [...entries.values()].filter((entry) => !entry.timeInterval.end && entry.userId === actor.id);
                    assert.equal(active.length, 1);
                    const [entry] = active;
                    assert.equal(rows.at(-2).response[0].id, clean(entry.id));
                    assert.ok(Date.parse(body.end) > Date.parse(entry.timeInterval.start));
                    assert.equal(field.required, !args.includes("--optional"));
                    if (mode === "stop-denied") return reply({ code: 501 }, 403);
                    if (mode === "stop-required") return reply({ code: 501, message: field.name + " is required." }, 400);
                    if (mode === "stop-unknown") return reply({ code: 501, message: "A custom field is required." }, 400);
                    entry.timeInterval.end = body.end;
                    if (mode === "stop-lost") throw new Error("lost_stop");
                    if (mode === "stop-wrong-result") return reply({ ...entry, id: original.id });
                    return reply(entry);
                }
                case "timeEntries.delete":
                    assert.equal(role, owner);
                    if (!state.checkedCleanup && ["late-delete", "different-entry"].includes(mode)) {
                        state.checkedCleanup = true;
                        state.stale = structuredClone(entries.get(target));
                        if (mode === "different-entry") state.stale.id = original.id;
                    }
                    if (!state.checkedCleanup && ["late-actor", "foreign-actor"].includes(mode) &&
                        !entries.get(target).timeInterval.end) {
                        state.checkedCleanup = true;
                        state.staleCaller = structuredClone(entries.get(target));
                        if (mode === "foreign-actor") state.staleCaller.id = original.id;
                    }
                    assert.ok(entries.delete(target));
                    return reply(null, 204);
                case "timeEntries.createForUser":
                case "timeEntries.create": {
                    const item = body.customFields?.[0];
                    if (op.name === "timeEntries.createForUser") assert.equal(parts.at(-2), actor.id);
                    if (field) {
                        assert.equal(field.required, !args.includes("--optional"));
                        assert.equal(body.projectId, state.project?.id);
                        if (item) {
                            assert.equal(item.customFieldId, field.id);
                            switch (field.type) {
                                case "TXT": assert.equal(typeof item.value, "string"); break;
                                case "NUMBER": assert.equal(typeof item.value, "number"); break;
                                case "LINK": assert.ok(item.value === "https://app.clockify.me/workspaces/" + workspaceId + "/settings"); break;
                                case "CHECKBOX": assert.equal(item.value, !args.includes("--unchecked-only")); break;
                                case "DROPDOWN_SINGLE": assert.equal(item.value, field.allowedValues[0]); break;
                                case "DROPDOWN_MULTIPLE": assert.deepEqual(item.value, field.allowedValues); break;
                                default: throw new Error("unexpected fixture type");
                            }
                            assert.equal(item.sourceType, "WORKSPACE");
                        } else if (body.end && field.required) {
                            const message = {
                                generic: "Unknown", unnamed: "A custom field is required.", unrelated: "Another field is mandatory.",
                                invalid: "Invalid value for " + field.name, negative: field.name + " is not required.",
                                missing: "Missing value for " + field.id, substring: field.name + "-other is mandatory.",
                                separate: field.name + ". A project is required.",
                            }[mode] ?? "Custom field " + field.name + " is required.";
                            return reply({ code: 501, message }, 400);
                        }
                    }
                    const entry = { id: id(), userId: actor.id, workspaceId, isLocked: false, projectId: body.projectId ?? null,
                        description: body.description, timeInterval: { start: body.start, end: body.end ?? null },
                        customFieldValues: item ? [{ customFieldId: field.id, value: mode === "ignored" ? null : item.value }] : [] };
                    entries.set(entry.id, entry);
                    if (mode === "stop-start-lost" && !body.end) throw new Error("lost_start");
                    return reply(entry, 201);
                }
                default: throw new Error("unexpected fixture operation");
            }
        });
        const clients = Object.fromEntries(roleNames.map((role, index) => {
            const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, maxRetries: 0, fetch: fetchFor(role, users[index]) });
            const ws = client.workspace(workspaceId);
            ws.can = (_action, { entity }) => {
                assert.ok(args.includes("--verify"));
                if (state.mode === "mismatch") return { status: "unknown" };
                if (entity.running) return { status: state.mode === "stop-required" ? "restricted" : "supported" };
                return { status: !entity.requiredCustomField || entity.customFieldSupplied || entity.mode === "timer"
                    ? "supported" : "restricted" };
            };
            return [role, { workspace: (ref) => { assert.equal(ref, workspaceId); return ws; } }];
        }));
        return execute({
            clients, workspaceId, prefix, workspace: await clients.owner.workspace(workspaceId).workspaces.get(), project: clean,
            calls: () => rows.length, last: () => rows.at(-1), mark(label, extra) { marker = { case: label, ...extra }; },
        });
    }
    return Object.assign(state, { run });
}

for (const [type, suffix] of variants) test(type + " uses all four actors, values and omissions, with exact cleanup", async () => {
    const s = sandbox();
    const { receipt, required } = await s.run("--setup", flagged, ...(type === "TXT" ? [] : ["--" + suffix]));
    assert.equal(s.field.type, type);
    assert.ok(s.field.name.endsWith("-entry-" + suffix));
    assertRedacted(s.rows);
    assert.equal(required, true);
    assert.doesNotMatch(receipt, /abcdef\d{18}/);
    assert.equal(s.entries.size, 0);
    assert.deepEqual(await s.run("--inspect", receipt), { visible: true, required: true, identitiesConfirmed: 4 });
    assert.ok(s.rows.every((row) => row.method === "GET"));
    for (const project of [false, true]) {
        const result = await s.run("--measure", receipt, flagged, ...(project ? ["--project", "--verify"] : []));
        assert.deepEqual(result, { supported: 8, restricted: 8, unknown: 0, mismatches: 0 });
        const probes = s.rows.filter((row) => row.case === "probe");
        assert.equal(probes.length, 16);
        for (const role of roleNames) {
            const rows = probes.filter((row) => row.role === role);
            const common = { project, requiredCustomField: true, kiosk: false, task: false, locked: false, approved: false,
                subject: "self", ...(project && { archived: false, visibility: "public" }) };
            const typed = { ...common, fieldType: type, fieldTarget: "TIMEENTRY", ...(type === "CHECKBOX" && { checkboxDefault: null }) };
            assert.deepEqual(rows.map((row) => row.entity), [
                { ...typed, customFieldSupplied: true, ...(type === "CHECKBOX" && { customFieldChecked: true }) },
                { ...typed, customFieldSupplied: false },
                { ...(type === "TXT" ? common : typed), mode: "manual" }, { ...(type === "TXT" ? common : typed), mode: "timer" },
            ]);
            assert.equal(rows[0].observed, "field-readback-confirmed");
            assert.equal(rows[0].request.body.customFields[0].sourceType, "WORKSPACE");
            assert.equal(rows[1].observed, "omission-refused");
            assert.equal(rows[3].observed, "omission-accepted");
        }
        assert.ok(!s.rows.some((row) => row.case === "identity-entry"));
        assertRedacted(s.rows);
        assert.equal(s.entries.size, 0);
        assert.equal(s.project, null);
    }
    assert.deepEqual(await s.run("--cleanup", receipt), { removed: true });
    assert.equal(s.field, null);
});

for (const [type, suffix] of variants) test(type + " stop-only checks all four new timers with and without a project", async () => {
    const s = sandbox();
    const { receipt } = await s.run("--setup", flagged, ...(type === "TXT" ? [] : ["--" + suffix]));
    for (const project of [false, true]) {
        const result = await s.run("--measure", receipt, flagged, "--stop-only", "--verify", ...(project ? ["--project"] : []));
        assert.deepEqual(result, { supported: 4, restricted: 0, unknown: 0, mismatches: 0 });
        const probes = s.rows.filter((row) => row.case === "probe");
        assert.deepEqual(probes.map((row) => row.role), roleNames);
        const starts = s.rows.filter((row) => row.action === "timeEntries.create");
        const deletes = s.rows.filter((row) => row.action === "timeEntries.delete");
        assert.equal(starts.length, 4);
        assert.equal(deletes.length, 4);
        assert.ok(!s.rows.some((row) => row.action === "timeEntries.createForUser"));
        for (const [index, row] of probes.entries()) {
            const start = starts[index], entry = start.response;
            const position = s.rows.indexOf(row);
            assert.equal(row.action, "timeEntries.updateForUser");
            assert.equal(row.method, "PATCH");
            assert.equal(row.observed, "omission-accepted");
            assert.equal(row.request.path.split("/").at(-2), entry.userId);
            assert.deepEqual(Object.keys(row.request.body), ["end"]);
            assert.equal(start.request.body.end, undefined);
            assert.equal(entry.timeInterval.end, null);
            assert.equal(s.rows[position - 2].response.id, entry.id);
            assert.equal(s.rows[position - 1].response[0].id, entry.id);
            assert.equal(s.rows[position + 1].response.id, entry.id);
            assert.equal(s.rows[position + 1].response.timeInterval.end, row.request.body.end);
            assert.equal(deletes[index].request.path.split("/").at(-1), entry.id);
            assert.deepEqual(row.entity, { subject: "self", approved: false, locked: false, task: false, running: true,
                requiredCustomField: true, kiosk: false, project, ...(project && { archived: false, visibility: "public" }),
                ...(type === "CHECKBOX" && { checkboxDefault: null }),
                ...(type !== "TXT" && { fieldTarget: "TIMEENTRY", fieldType: type }) });
        }
        assert.equal(s.entries.size, 0);
        assert.equal(s.project, null);
        assertRedacted(s.rows);
    }
});

for (const [mode, status] of [["delayed-timer", 400], ["not-yet-visible", 404]]) test(
    "a newly created timer can appear late without creating, stopping or deleting it twice after " + status, async () => {
    const s = sandbox();
    const { receipt } = await s.run("--setup", flagged, "--number");
    s.mode = mode;
    const result = await s.run("--measure", receipt, flagged, "--stop-only", "--project");
    assert.equal(result.supported, 4);
    const missed = s.rows.findIndex((r) => r.action === "timeEntries.get" && r.status === status);
    assert.ok(missed > 0);
    assert.equal(s.rows[missed + 1].request.path, s.rows[missed].request.path);
    assert.equal(s.rows[missed + 1].status, 200);
    for (const action of ["timeEntries.create", "timeEntries.updateForUser", "timeEntries.delete"]) {
        assert.equal(s.rows.filter((row) => row.action === action).length, 4);
    }
    assert.equal(s.entries.size, 0);
});

test("cleanup waits for a deleted timer to disappear and refuses a substituted ID", async () => {
    for (const mode of ["late-delete", "different-entry"]) {
        const s = sandbox();
        const { receipt } = await s.run("--setup", flagged, "--single");
        s.mode = mode;
        const batch = s.run("--measure", receipt, flagged, "--stop-only");
        if (mode === "late-delete") assert.equal((await batch).supported, 4);
        else await assert.rejects(batch, /entry_field_entry_cleanup_failed/);
        const deletes = s.rows.filter((row) => row.action === "timeEntries.delete");
        assert.equal(deletes.length, mode === "late-delete" ? 4 : 1);
        assert.equal(new Set(deletes.map((r) => r.request.path)).size, deletes.length);
        assert.equal(s.entries.size, 0);
    }
});

test("a deleted running entry can outlive its owner listing only for that exact caller timer", async () => {
    for (const mode of ["late-actor", "foreign-actor"]) {
        const s = sandbox();
        const { receipt } = await s.run("--setup", flagged, "--single");
        s.mode = mode;
        const batch = s.run("--measure", receipt, flagged, "--project");
        if (mode === "late-actor") assert.equal((await batch).supported, 8);
        else await assert.rejects(batch, /active_timer/);
        const timers = s.rows.filter(row => row.action === "timeEntries.create" && !row.request.body.end);
        assert.equal(timers.length, mode === "late-actor" ? 4 : 1);
        for (const timer of timers) {
            const deletes = s.rows.filter(r => r.action === "timeEntries.delete" && r.request.path.endsWith("/" + timer.response.id));
            assert.equal(deletes.length, 1);
        }
        assert.equal(s.entries.size, 0);
    }
});

test("stop-only distinguishes named and generic refusals and never retries a refusal", async () => {
    for (const mode of ["stop-required", "stop-denied", "stop-unknown"]) {
        const s = sandbox();
        const { receipt } = await s.run("--setup", flagged);
        s.mode = mode;
        const result = await s.run("--measure", receipt, flagged, "--stop-only");
        const unknown = mode === "stop-unknown";
        assert.deepEqual(result, { supported: 0, restricted: unknown ? 0 : 4, unknown: unknown ? 4 : 0, mismatches: 0 });
        const attempts = s.rows.filter((row) => row.action === "timeEntries.updateForUser");
        assert.equal(attempts.length, 4);
        assert.ok(attempts.every((row) => row.case === (unknown ? "entry-field-stop-attempt" : "probe")));
        if (mode === "stop-required") assert.ok(attempts.every((row) => row.observed === "omission-refused"));
        assert.equal(s.entries.size, 0);
        assertRedacted(s.rows);
    }
});

test("optional stop controls require the matching optional field and check each actor's fresh timer", async () => {
    const s = sandbox();
    const { receipt } = await s.run("--setup", flagged, "--number");
    await assert.rejects(s.run("--measure", receipt, flagged, "--stop-only", "--optional"), /not_optional/);
    assert.ok(s.rows.every((row) => row.method === "GET"));
    await s.run("--optional", receipt, flagged);
    for (const flags of [[], ["--project"]]) {
        const result = await s.run("--measure", receipt, flagged, "--stop-only", "--optional", ...flags);
        assert.equal(result.supported, 4);
        assert.equal(s.entries.size, 0);
        assert.deepEqual(s.rows.filter((r) => r.case === "probe" && !r.entity.requiredCustomField &&
            r.entity.running && r.method === "PATCH").map((r) => r.role), roleNames);
    }
});

test("stop-only requires a matching field receipt, an idle workspace and a complete listener inventory", async () => {
    const s = sandbox();
    const { receipt } = await s.run("--setup", flagged);
    for (const args of [["--measure", receipt, flagged, "--optional", "--supplied"], ["--measure", receipt, flagged, "--supplied"],
        ["--measure", receipt], ["--setup", flagged], ["--cleanup", receipt], ["--inspect", receipt]]) {
        assert.throws(() => entryFieldOptions([...args, "--stop-only"]), /invalid_entry_field_arguments/);
    }
    for (const mode of ["busy", "race", "stop-incomplete", "stop-listener"]) {
        s.mode = mode;
        await assert.rejects(s.run("--measure", receipt, flagged, "--stop-only"));
        assert.ok(s.rows.every((row) => row.method === "GET"));
    }
    s.mode = "";
    s.field.required = false;
    await assert.rejects(s.run("--measure", receipt, flagged, "--stop-only"), /not_required/);
    assert.ok(s.rows.every((row) => row.method === "GET"));
});

test("a changed timer or wire cannot authorize a PATCH or a delete against a different entry", async () => {
    for (const mode of ["stop-many", "stop-replaced", "stop-partial", "stop-wrong-read",
        "wire-stop-role", "wire-stop-target", "wire-stop-extra", "wire-stop-method", "wire-stop-repeat"]) {
        const s = sandbox();
        const { receipt } = await s.run("--setup", flagged);
        s.mode = mode;
        await assert.rejects(s.run("--measure", receipt, flagged, "--stop-only", "--project"));
        assert.ok(!s.rows.some((row) => row.method === "PATCH" || row.case === "probe"));
        const created = s.rows.find((row) => row.action === "timeEntries.create");
        const deleted = s.rows.filter((row) => row.action === "timeEntries.delete");
        assert.deepEqual(deleted.map((row) => row.request.path.split("/").at(-1)), [created.response.id]);
        assert.equal(s.entries.size, 0);
        assert.equal(s.project, null);
    }
});

test("a lost start or stop reply and changed readbacks trigger exact cleanup without repeating either write", async () => {
    for (const mode of ["stop-start-lost", "stop-lost", "stop-wrong-after", "stop-wrong-result"]) {
        const s = sandbox();
        const { receipt } = await s.run("--setup", flagged);
        s.mode = mode;
        await assert.rejects(s.run("--measure", receipt, flagged, "--stop-only"));
        assert.equal(s.rows.filter((row) => row.action === "timeEntries.create").length, 1);
        assert.equal(s.rows.filter((row) => row.method === "PATCH").length, mode === "stop-start-lost" ? 0 : 1);
        assert.equal(s.rows.filter((row) => row.action === "timeEntries.delete").length, 1);
        assert.ok(!s.rows.some((row) => row.case === "probe"));
        assert.equal(s.entries.size, 0);
    }
});

test("setup reads back a failed required flag and updates only the freshly created field", async () => {
    for (const mode of ["needs-update", "needs-ui"]) {
        const s = sandbox();
        s.mode = mode;
        const { receipt, required } = await s.run("--setup", flagged);
        assert.equal(required, mode === "needs-update");
        assert.equal(s.rows.filter((r) => r.action === "customFields.updateForWorkspace").length, 1);
        assert.equal(s.original.required, false);
        if (!required) {
            await assert.rejects(s.run("--measure", receipt, flagged), /entry_field_not_required/);
            assert.ok(s.rows.every((row) => row.method === "GET"));
            s.field.required = true;
        }
        assert.equal((await s.run("--inspect", receipt)).required, true);
        await s.run("--cleanup", receipt);
    }
});

test("unchecked checkbox values must survive a separate read and never count as omissions", async () => {
    const s = sandbox();
    const { receipt } = await s.run("--setup", flagged, "--checkbox");
    for (const project of [false, true]) {
        const result = await s.run("--measure", receipt, flagged, "--unchecked-only", ...(project ? ["--project"] : []));
        assert.deepEqual(result, { supported: 4, restricted: 0, unknown: 0, mismatches: 0 });
        assertRedacted(s.rows);
        const probes = s.rows.filter((row) => row.case === "probe");
        assert.deepEqual(probes.map((row) => row.role), roleNames);
        for (const row of probes) {
            assert.equal(row.entity.customFieldSupplied, true);
            assert.equal(row.entity.customFieldChecked, false);
            assert.equal(row.observed, "field-readback-confirmed");
        }
        assert.equal(s.entries.size, 0);
    }
    assert.throws(() => entryFieldOptions(["--measure", receipt, flagged, "--optional", "--supplied", "--unchecked-only"]));
    assert.throws(() => entryFieldOptions(["--measure", receipt, flagged, "--stop-only", "--unchecked-only"]));
    assert.throws(() => entryFieldOptions(["--measure", receipt.replace("checkbox", "txt"), flagged, "--unchecked-only"]));
    for (const value of [true, "false", false]) {
        s.field.workspaceDefaultValue = value;
        await assert.rejects(s.run("--measure", receipt, flagged), /entry_field_unexpected_default/);
        assert.ok(s.rows.every((row) => row.method === "GET"));
    }
});

test("optional controls preserve exact choices and only measure supplied values on request", async () => {
    for (const [type, suffix] of variants.slice(2)) {
        const s = sandbox();
        const { receipt, required } = await s.run("--setup", flagged, "--" + suffix, "--optional");
        assert.equal(required, false);
        assert.ok(!s.rows.some((row) => row.action === "customFields.updateForWorkspace"));
        const initial = structuredClone(s.field);
        assert.deepEqual(await s.run("--required", receipt, flagged), { changed: true, required: true });
        assert.deepEqual(s.field, { ...initial, required: true, ...(type === "CHECKBOX" && { workspaceDefaultValue: null }) });
        assert.deepEqual(await s.run("--optional", receipt, flagged), { changed: true, required: false });
        assert.deepEqual(s.field, initial);
        for (const supplied of [false, true]) {
            const result = await s.run("--measure", receipt, flagged, "--optional", "--verify",
                ...(supplied ? ["--supplied", "--project"] : []));
            assert.deepEqual(result, { supported: supplied ? 12 : 8, restricted: 0, unknown: 0, mismatches: 0 });
            const probes = s.rows.filter((row) => row.case === "probe");
            assert.ok(probes.every((r) => r.entity.fieldType === type && r.entity.requiredCustomField === false &&
                r.entity.mode !== "timer"));
            const reads = probes.filter((row) => row.observed === "field-readback-confirmed");
            assert.deepEqual(reads.map((row) => row.role), supplied ? roleNames : []);
            assertRedacted(s.rows);
            assert.equal(s.entries.size, 0);
            assert.equal(s.project, null);
        }
        assert.deepEqual(await s.run("--cleanup", receipt), { removed: true });
    }
});

test("changed choices, assignments and defaults block setup updates, measurements, toggles and cleanup", async () => {
    const s = sandbox();
    s.mode = "wire-memberships";
    await assert.rejects(s.run("--setup", flagged, "--multiple"));
    assert.equal(s.field, null);
    s.mode = "needs-update";
    const { receipt, required } = await s.run("--setup", flagged, "--multiple");
    assert.equal(required, true);
    const initial = structuredClone(s.field);
    for (const changes of [{ allowedValues: ["extra"] }, { workspaceDefaultValue: false }, { projectDefaultValues: [{}] },
        { memberships: [{}] }, { userIds: [s.id()] }, { userGroupIds: [s.id()] }, { projectIds: [s.id()] }]) {
        s.field = { ...initial, ...changes };
        for (const args of [["--measure", receipt, flagged], ["--optional", receipt, flagged], ["--cleanup", receipt]]) {
            await assert.rejects(s.run(...args), /entry_field_unexpected_(choices|assignments|default)/);
            assert.ok(s.rows.every((row) => row.method === "GET"));
        }
    }
    s.field = initial;
    s.mode = "wire-choices";
    await assert.rejects(s.run("--optional", receipt, flagged));
    assert.ok(s.rows.every((row) => row.method === "GET"));
    s.mode = "project-choices";
    await assert.rejects(s.run("--measure", receipt, flagged, "--project"), /entry_field_unexpected_choices/);
    assert.ok(!s.rows.some((row) => row.case === "probe"));
    assert.equal(s.project, null);
    assert.equal(s.entries.size, 0);
    await s.run("--cleanup", receipt);
});

test("unconfirmed assigned values stay unknown with enum diagnostics and exact entry cleanup", async () => {
    for (const [suffix, modes] of [["multiple", ["empty", "absent", "duplicate", "reference", "type", "value"]],
        ["checkbox", ["type"]], ["link", ["reference", "entry-source", "source"]]]) {
        const s = sandbox();
        const { receipt } = await s.run("--setup", flagged, "--" + suffix, "--optional");
        s.mode = "wire-value";
        await assert.rejects(s.run("--measure", receipt, flagged, "--optional", "--supplied"));
        assert.ok(s.rows.every((row) => row.method === "GET"));
        for (const mode of modes) {
            s.mode = mode;
            const result = await s.run("--measure", receipt, flagged, "--optional", "--supplied", "--verify");
            assert.deepEqual(result, { supported: 8, restricted: 0, unknown: 4, mismatches: 0 });
            const attempts = s.rows.filter((row) => row.entity?.customFieldSupplied === true);
            assert.equal(attempts.length, 4);
            assert.ok(attempts.every((r) => r.case === "entry-field-attempt" && r.observed === "field-readback-" + mode));
            assertRedacted(s.rows);
            assert.equal(s.entries.size, 0);
        }
        await s.run("--cleanup", receipt);
    }
});

test("preexisting requirements, incomplete inventory or running timers refuse setup before writes", async () => {
    for (const mode of ["force", "prior-required", "partial", "busy"]) {
        const s = sandbox();
        s.mode = mode;
        if (mode === "force") s.settings.forceTasks = true;
        if (mode === "prior-required") s.original.required = true;
        await assert.rejects(s.run("--setup", flagged));
        assert.ok(s.rows.every((row) => row.method === "GET"));
    }
});

test("role drift, a substituted field, or a changed target cannot authorize a later write", async () => {
    const s = sandbox();
    const { receipt } = await s.run("--setup", flagged);
    const actor = s.users[1].id;
    s.users[1].id = s.id();
    await assert.rejects(s.run("--measure", receipt, flagged), /actor_changed/);
    assert.ok(s.rows.every((row) => row.method === "GET"));
    s.users[1].id = actor;
    s.users[2].roles = [];
    await assert.rejects(s.run("--inspect", receipt), /actor_changed/);
    s.field.id = s.id();
    await assert.rejects(s.run("--cleanup", receipt), /receipt_mismatch/);
    assert.ok(s.rows.every((row) => row.method === "GET"));
});

test("altered self paths, field references, additional fields and delete requests fail the wire guard", async () => {
    const s = sandbox();
    const { receipt } = await s.run("--setup", flagged);
    for (const mode of ["wire-target", "wire-field", "wire-extra", "wire-delete"]) {
        s.mode = mode;
        await assert.rejects(mode === "wire-delete" ? s.run("--cleanup", receipt) : s.run("--measure", receipt, flagged));
        assert.ok(s.rows.every((row) => row.method === "GET"));
        assert.ok(s.field);
    }
    s.mode = "leftover";
    await assert.rejects(s.run("--cleanup", receipt), /cleanup_failed/);
});

test("a concurrent timer, an uninherited project field or incorrect prediction cannot produce probes", async () => {
    for (const mode of ["race", "not-inherited", "mismatch"]) {
        const s = sandbox();
        const { receipt } = await s.run("--setup", flagged);
        s.mode = mode;
        await assert.rejects(s.run("--measure", receipt, flagged, "--project", "--verify"),
            mode === "race" ? /active_timer/ : mode === "not-inherited" ? /unexpected_project_fields/ : /predictions_changed/);
        if (mode === "race") assert.ok(!s.rows.some((r) => r.entity?.mode === "timer"));
        assert.ok(!s.rows.some((r) => r.case === "probe"));
        assert.equal(s.project, null);
        assert.equal(s.entries.size, 0);
    }
});

test("a success with no saved value and a generic error do not identify a permission", async () => {
    const s = sandbox();
    const { receipt } = await s.run("--setup", flagged);
    for (const mode of ["generic", "ignored"]) {
        s.mode = mode;
        const { unknown } = await s.run("--measure", receipt, flagged);
        assert.equal(unknown, mode === "ignored" ? 4 : 8);
        const unsupported = s.rows.filter((r) => r.case === "entry-field-attempt");
        assert.equal(unsupported.length, unknown);
        assert.ok(unsupported.every((r) => r.observed === (mode === "ignored" ? "field-readback-unconfirmed" : "unclassified-validation")));
        assert.equal(s.entries.size, 0);
    }
});

test("the CLI requires an explicit Kiosk control and a complete receipt", async () => {
    const s = sandbox();
    const { receipt } = await s.run("--setup", flagged);
    for (const args of [[], ["--setup"], ["--measure", receipt], ["--cleanup"], ["--cleanup", "zz-sdk-test-invalid"],
        ["--setup", flagged, "--number", "--single"], ["--setup", flagged, "--multiple", "--link"],
        ["--setup", flagged, "--supplied"], ["--setup", flagged, "--optional"], ["--setup", flagged, "--number", "--optional"],
        ["--measure", receipt, flagged, "--supplied"], ["--measure", receipt, flagged, "--link"],
        ["--inspect", receipt, "--project"], ["--setup", flagged, flagged], ["--measure", receipt, flagged, "--number"]]) {
        assert.throws(() => entryFieldOptions(args), /invalid_entry_field_arguments/);
    }
});

test("optional controls change only required, match the omitted cases and never start a timer", async () => {
    const s = sandbox();
    const { receipt } = await s.run("--setup", flagged);
    const initial = structuredClone(s.field);
    await assert.rejects(s.run("--measure", receipt, flagged, "--optional"), /not_optional/);
    assert.ok(s.rows.every((row) => row.method === "GET"));
    assert.deepEqual(await s.run("--optional", receipt, flagged), { required: false, changed: true });
    assert.deepEqual(s.field, { ...initial, required: false });
    assert.deepEqual(await s.run("--optional", receipt, flagged), { required: false, changed: false });
    assert.ok(s.rows.every((row) => row.method === "GET"));
    await assert.rejects(s.run("--measure", receipt, flagged), /not_required/);
    for (const project of [false, true]) {
        const result = await s.run("--measure", receipt, flagged, "--optional", "--verify", ...(project ? ["--project"] : []));
        assert.deepEqual(result, { supported: 8, restricted: 0, unknown: 0, mismatches: 0 });
        assert.ok(s.rows.some((row) => row.observed === "ui-kiosk-off-optional-checked"));
        const probes = s.rows.filter((row) => row.case === "probe");
        assert.equal(probes.length, 8);
        for (const role of roleNames) {
            const pair = probes.filter((row) => row.role === role);
            assert.deepEqual(pair.map((row) => row.action), ["timeEntries.createForUser", "timeEntries.create"]);
            assert.equal(pair[0].entity.customFieldSupplied, false);
            assert.equal(pair[1].entity.mode, "manual");
            for (const row of pair) {
                assert.equal(row.entity.requiredCustomField, false);
                assert.equal(row.entity.project, project);
                assert.equal(row.request.body.customFields, undefined);
                assert.equal(row.request.body.start, "2026-11-17T10:05:00Z");
                assert.equal(row.request.body.end, "2026-11-17T10:06:00Z");
            }
        }
        assert.equal(s.entries.size, 0);
        assert.equal(s.project, null);
    }
    assert.deepEqual(await s.run("--required", receipt, flagged), { required: true, changed: true });
    assert.deepEqual(s.field, initial);
    assert.equal((await s.run("--inspect", receipt)).required, true);
});

test("toggles reject changes to the fixture and check that the server actually saved the flag", async () => {
    const s = sandbox();
    const { receipt } = await s.run("--setup", flagged);
    for (const mode of ["--optional", "--required"]) {
        assert.throws(() => entryFieldOptions([mode, receipt]), /invalid_entry_field_arguments/);
        assert.throws(() => entryFieldOptions([mode, receipt, flagged, "--project"]), /invalid_entry_field_arguments/);
    }
    s.mode = "needs-ui";
    await assert.rejects(s.run("--optional", receipt, flagged), /toggle_unconfirmed/);
    s.mode = "";
    s.field.description = "Unrelated edit";
    await assert.rejects(s.run("--optional", receipt, flagged), /entry_field_changed/);
    assert.ok(s.rows.every((row) => row.method === "GET"));
    s.field.id = s.id();
    await assert.rejects(s.run("--required", receipt, flagged), /receipt_mismatch/);
    assert.ok(s.rows.every((row) => row.method === "GET"));
});

test("generic or unrelated errors never promote a restriction or trigger a verification mismatch", async () => {
    const s = sandbox();
    const { receipt } = await s.run("--setup", flagged);
    for (const mode of ["generic", "unnamed", "unrelated", "invalid", "negative", "substring", "separate", "missing"]) {
        s.mode = mode;
        const { restricted, unknown, mismatches } = await s.run("--measure", receipt, flagged, "--verify");
        assert.equal(mismatches, 0);
        assert.equal(unknown, mode === "missing" ? 0 : 8, mode);
        assert.equal(restricted, mode === "missing" ? 8 : 0, mode);
        const failed = s.rows.filter((row) => row.status === 400);
        assert.equal(failed.length, 8);
        for (const row of failed) {
            assert.deepEqual(row.response, { code: 501 });
            assert.equal(row.case, mode === "missing" ? "probe" : "entry-field-attempt");
            assert.ok(["omission-refused", "unclassified-validation", "field-reference-only", "unattributed-requirement"].includes(row.observed));
        }
    }
});
