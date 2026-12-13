import assert from "node:assert/strict";
import { test } from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { createReplay } from "../../testkit/cassettes.mjs";

import { createProfileFieldProbe } from "./elevation-profile-field.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";

// Synthetic success and denial patterns only. The real SDK serializes every call,
// and the same beforeRequest hook as the live harness checks it without a socket.
function sandbox(mode = "", admin = false) {
    const { execute, beforeRequest } = createProfileFieldProbe({ admin });
    let serial = 0, label, field, changed;
    const id = () => "abcde" + String(++serial).padStart(19, "0");
    const workspaceId = id(), prefix = "zz-sdk-test-20261213000000000-";
    const { clean, path, query } = projectEvidence(workspaceId);
    const users = roleNames.map((role) => ({ id: id(), roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const prior = { id: id(), workspaceId, name: "prior", entityType: "USER", type: "TXT" };
    const values = new Map(), rows = [], refused = [];
    const clients = Object.fromEntries(roleNames.map((role, index) => [role, createClockifyClient({
        apiKey: "synthetic", retryPolicy: false, maxRetries: 0,
        fetch: async (request) => {
            const { op, url, path: route } = elevationRoute(request, path);
            const body = request.body ? await request.json() : undefined;
            if (op.name === "memberProfiles.update") {
                if (mode === "builtin") body.weekStart = "MONDAY";
                if (mode === "second") body.userCustomFields.push({ customFieldId: prior.id, value: "other" });
                if (mode === "field") body.userCustomFields[0].customFieldId = prior.id;
                if (mode === "user") url.pathname = url.pathname.replace(users[0].id, users[1].id);
            }
            if (op.name === "users.updateUserCustomFieldValue") {
                if (mode === "value") body.value = "other";
                if (mode === "query") url.searchParams.append("notify", "true");
                if (mode === "path") url.pathname = url.pathname.replace(field.id, prior.id);
            }
            try {
                beforeRequest({ role, op, url, dataSent: body });
            } catch (error) {
                refused.push(op.name);
                throw error;
            }
            const row = { ...label, role, operationId: op.operationId, method: request.method, status: null,
                request: { path: route, query: query(url.searchParams), ...(body && { body: clean(body) }) } };
            rows.push(row);
            const reply = (data, status = 200) => {
                row.status = status;
                row.response = clean(data);
                return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
            };
            if (op.name === "users.list") return reply(users);
            if (op.name === "timeEntries.create") return reply({ ...body, workspaceId, id: id(), userId: users[index].id }, 201);
            if (op.name === "timeEntries.delete") return reply(null, 204);
            const segments = url.pathname.split("/");
            if (op.name.startsWith("customFields.")) {
                assert.equal(role, "owner");
                if (op.name === "customFields.listForWorkspace") {
                    assert.equal(url.searchParams.get("entity-type"), "USER");
                    if (mode === "partial") row.lastPage = false;
                    if (mode === "existing") return reply([prior]);
                    if (mode === "concurrent" && field) return reply([prior, field]);
                    return reply(field ? [field] : []);
                }
                if (op.name === "customFields.createForWorkspace") {
                    assert.equal(field, undefined);
                    assert.deepEqual(body, { name: prefix + (admin ? "profile-admin" : "profile"),
                        type: "TXT", entityType: "USER", required: false, status: "VISIBLE", onlyAdminCanEdit: admin });
                    field = { ...body, workspaceId, id: mode === "reused" ? users[1].id : id() };
                    if (mode === "required") field.required = true;
                    if (mode === "wrong-admin") field.onlyAdminCanEdit = !admin;
                    return reply(field, 201);
                }
                assert.equal(op.name, "customFields.deleteForWorkspace");
                assert.equal(segments.at(-1), field.id);
                assert.notEqual(field.id, prior.id);
                if (mode !== "leak") {
                    field = undefined;
                    values.clear();
                }
                return reply(null, 204);
            }
            const put = op.name === "users.updateUserCustomFieldValue";
            const userId = segments.at(put ? -4 : -1);
            assert.ok(users.some((u) => u.id === userId));
            function profile() {
                const item = field && { userId, customFieldId: field.id, value: values.get(userId) ?? null };
                if (item && mode === "drift" && changed) item.userId = id();
                return { name: "zz-sdk-test-contact", email: "private", imageUrl: "private", hasPassword: true,
                    workCapacity: "PT8H", workingDays: ["MONDAY"], weekStart: mode === "changed" && changed ? "MONDAY" : "SUNDAY",
                    userCustomFieldValues: mode === "unlisted" ? [{ customFieldId: prior.id, value: "private" }] : item ? [item] : [] };
            }
            if (op.name === "memberProfiles.get") {
                assert.equal(role, "owner");
                return reply(profile());
            }
            const self = row.entity.subject === "self";
            const target = self ? index : roleNames.indexOf(role === "member" ? "owner" : "member");
            assert.equal(userId, users[target].id);
            const value = prefix + role.replace("_", "-") + "-" + row.entity.subject + (put ? "-put" : "-patch");
            if (put) {
                assert.equal(segments.at(-2), field.id);
                assert.deepEqual(body, { value });
            } else {
                assert.equal(op.name, "memberProfiles.update");
                assert.deepEqual(body, { userCustomFields: [{ customFieldId: field.id, value }] });
            }
            if (mode === "invalid") return reply({ code: 501 }, 400);
            if (role !== "owner" && (admin || !self)) return reply({ code: 501 }, 403);
            changed = true;
            if (mode !== "ignored") values.set(userId, value);
            if (put && mode === "empty") return reply(null, 201);
            return put ? reply({ userId: mode === "receipt" ? id() : userId,
                customFieldId: field.id, value, customFieldType: "TXT", customFieldName: field.name }, 201) : reply(profile());
        },
    })]));
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: {
        lockTimeEntries: null, automaticLock: null, forceDescription: false, forceTasks: false, forceProjects: false, forceTags: false,
    } };
    const ctx = { workspaceId, workspace, prefix, clients, project: clean, last: () => rows.at(-1), calls: () => rows.length,
        mark: (name, extra = {}) => { label = { case: name, ...extra }; } };
    return { run: () => execute(ctx), rows, refused, present: () => Boolean(field), values };
}

for (const admin of [false, true]) test("confirms every target and removes the optional field, admin-only " + admin, async () => {
    const { run, rows, present, values } = sandbox("", admin);
    assert.deepEqual(await run(), { supported: admin ? 4 : 10, restricted: admin ? 12 : 6, unknown: 0, mismatches: 0 });
    assert.equal(present(), false);
    assert.equal(values.size, 0);
    const observations = rows.filter((row) => row.case === "probe");
    assert.equal(observations.length, 16);
    for (const role of roleNames) for (const subject of ["self", "other"]) {
        const selected = observations.filter((row) => row.role === role && row.entity.subject === subject);
        assert.deepEqual(selected.map((row) => row.operationId), ["updateUserCustomFieldValue", "updateMemberProfile"]);
        for (const row of selected) {
            assert.deepEqual(row.entity, { subject, fieldType: "TXT", fieldTarget: "USER",
                requiredCustomField: false, onlyAdminCanEdit: admin });
            assert.equal(row.observed, row.status === 403 ? "field-unchanged" : "field-readback-confirmed");
        }
    }
    assert.doesNotMatch(JSON.stringify(rows), /abcde\d{19}|zz-sdk-test-contact|private|hasPassword|email|imageUrl|weekStart|workCapacity/);
    const index = rows.findIndex((r) => r.operationId === "updateMemberProfile");
    const recorded = rows.slice(index, index + 2);
    const replay = createReplay({ schemaVersion: 1, rows: recorded });
    const [, , workspaceId, , userId] = recorded[0].request.path.split("/");
    const api = createClockifyClient({ apiKey: "offline", fetch: replay.fetch }).workspace(workspaceId);
    const body = recorded[0].request.body;
    const edited = await api.memberProfiles.update({ userId, body });
    assert.equal(edited.userCustomFieldValues[0].customFieldId, body.userCustomFields[0].customFieldId);
    const after = await api.memberProfiles.get({ userId });
    assert.equal(after.userCustomFieldValues[0].value, body.userCustomFields[0].value);
    replay.assertDone();
});

test("an existing field, stale profile or incomplete inventory prevents setup", async () => {
    for (const mode of ["existing", "partial", "unlisted"]) {
        const { run, rows } = sandbox(mode);
        await assert.rejects(run(), /existing_user_fields|profile_field_list_incomplete|profile_scope_unconfirmed/);
        assert.ok(rows.every((row) => row.operationId !== "createWorkspaceCustomField"));
    }
});

test("never changes a required, misconfigured, newly competing or ambiguous field", async () => {
    for (const mode of ["wrong-admin", "required", "concurrent", "reused"]) {
        const { run, rows, present } = sandbox(mode);
        await assert.rejects(run(), /profile_field_controls_unconfirmed|unverified_created_profile_field/);
        assert.equal(present(), mode === "reused");
        assert.ok(rows.every((row) => row.case !== "profile-field-attempt"));
    }
});

test("the final wire check rejects profile attributes, a second field, changed IDs, extra queries and arbitrary values", async () => {
    for (const mode of ["builtin", "second", "field", "user", "value", "query", "path"]) {
        const { run, refused, present, rows } = sandbox(mode);
        await assert.rejects(run());
        assert.equal(refused.length, 1);
        assert.equal(present(), false);
        assert.ok(rows.every((row) => row.case !== "probe"));
    }
});

test("no successful evidence survives inconsistent readback, changed built-ins or incomplete cleanup", async () => {
    for (const mode of ["drift", "ignored", "changed", "leak", "receipt"]) {
        const { run, present, rows } = sandbox(mode);
        await assert.rejects(run(), /profile_field_value_unconfirmed|profile_attributes_changed|profile_field_not_removed|profile_receipt_mismatch/);
        assert.equal(present(), mode === "leak");
        assert.ok(rows.every((row) => row.case !== "probe"));
    }
});

test("generic validation errors stay unknown without touching a different target", async () => {
    const { run, present } = sandbox("invalid");
    assert.deepEqual(await run(), { supported: 0, restricted: 0, unknown: 16, mismatches: 0 });
    assert.equal(present(), false);
});

test("an empty PUT receipt requires independent confirmation from the workspace owner", async () => {
    const { run, rows } = sandbox("empty");
    assert.equal((await run()).supported, 10);
    const put = rows.find((row) => row.operationId === "updateUserCustomFieldValue");
    assert.deepEqual(put.response, {});
    assert.equal(put.observed, "field-readback-confirmed");
});
