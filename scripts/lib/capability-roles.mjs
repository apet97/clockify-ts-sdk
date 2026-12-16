import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { requestFacts } from "./capability-settings.mjs";
const file = "spec/evidence/capability-roles.json";
const read = () => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url)));

const ownTime = new Map([
    ["timeEntries.createForUser", "entry.create_own_plain"],
    ["timeEntries.update", "entry.update_own"],
    ["timeEntries.startTimer", "entries.bulk_edit_own"],
]);

export function compileRoleLimits({ operations, matrix, captures }, data, table = read()) {
    assert.equal(table.schemaVersion, 1);
    const byId = new Map(operations.map((o) => [o.operationId, o.sdk.slice(7)]));
    const byRoute = new Map(operations.map((o) => [o.method + " " + o.path, byId.get(o.operationId)]));
    const limits = {};
    const proofs = new Map();
    for (const [key, rule] of Object.entries(table.rules)) {
        assert.match(key, /^[a-zA-Z]+$/);
        assert.ok(rule.sources.includes("api") && rule.sources.includes("permissions") && rule.sources.length >= 3);
        documentedSources(rule.sources, table);
        assert.ok(rule.roles.length && rule.actions.length && rule.recovery?.trim());
        assert.equal(rule.roles.length, new Set(rule.roles).size);
        for (const action of rule.actions) {
            assert.ok(data.actions.includes(action) && !Object.hasOwn(limits, action), "invalid role rule " + action);
            if (ownTime.has(action)) {
                assert.equal(rule.subject, "other", "time permission requires another user");
                assert.ok(rule.roles.every(role => role === "member" || role === "project_manager"),
                    "team managers can have permission to edit others' time");
                assert.ok(rule.sources.includes(action === "timeEntries.createForUser" ? "addTime" : "editTime"));
            } else assert.equal(rule.subject, undefined, "unsupported role subject for " + action);
            const definition = { source: file + "#/rules/" + key, recovery: rule.recovery,
                ...(rule.subject && { subject: rule.subject }), cases: {} };
            limits[action] = definition;
            for (const role of rule.roles) {
                assert.ok(["member", "team_manager", "project_manager"].includes(role));
                proofs.set(action + "/" + role, definition);
            }
        }
    }

    function check(action, { role, status }, self) {
        const limit = proofs.get(action + "/" + role);
        if (!limit || (limit.subject === "other" && self)) return;
        if (status >= 200 && status < 300) {
            throw new Error("role rule contradicted by " + action + " for " + role);
        }
    }
    for (const { run } of captures) {
        for (const row of run.rows) check(byId.get(row.operationId), row, row.entity?.subject === "self");
    }
    for (const row of matrix.rows) {
        const action = byRoute.get(row.method + " " + row.route.split("?")[0]);
        check(action, row, ownTime.get(action) === row.case);
    }
    const files = new Map(captures.map(({ cassette, run }) => [cassette, run]));
    for (const [action, role, , entity, status, source, index] of data.rows) {
        const limit = proofs.get(action + "/" + role);
        if (!limit || limit.cases[role] || status !== "restricted") continue;
        const row = files.get(data.sources[source]).rows[index];
        if (limit.subject && (entity?.subject !== limit.subject || row.entity?.subject !== limit.subject)) continue;
        if (row.status === 403 && row.role === role && byId.get(row.operationId) === action) {
            limit.cases[role] = data.sources[source] + "#rows/" + index;
        }
    }
    for (const [pair, { cases }] of proofs) assert.ok(cases[pair.split("/")[1]], "no role denial for " + pair);
    return limits;
}

export function compileCreationControls({ captures }, data, table = read()) {
    const files = new Map(captures.map(({ cassette, run }) => [cassette, run]));
    const controls = new Map();
    for (const [action, config] of Object.entries(table.creation)) {
        assert.ok(data.actions.includes(action));
        for (const source of ["api", "permissions", "creation"]) assert.ok(config.sources.includes(source));
        documentedSources(config.sources, table);
    }
    for (const [action, role, profile, facts, status, source, index] of data.rows) {
        const rule = table.creation[action];
        const { teamManagerCreation, ...entity } = facts;
        if (!rule || role === "team_manager" || typeof teamManagerCreation !== "boolean") continue;
        const settings = data.profiles[profile].settings;
        const policy = settings.entityCreationPermissions?.[rule.policy];
        if (settings[rule.flag] !== true || !["ADMINS", "ADMINS_AND_PROJECT_MANAGERS"].includes(policy)) continue;
        const cassette = data.sources[source];
        const wire = files.get(cassette).rows[index];
        if (wire.status !== (status === "supported" ? 201 : 403)) continue;
        const key = JSON.stringify([action, role, entity, profile, requestFacts(wire, action, false)]);
        if (!controls.has(key)) controls.set(key, { action, role, policy, entity, status, cases: [] });
        const control = controls.get(key);
        if (control.status !== status) control.conflict = true;
        control.cases[Number(teamManagerCreation)] = cassette + "#rows/" + index;
    }
    const result = {};
    for (const { action, role, policy, entity, status, cases, conflict } of controls.values()) {
        if (conflict || !cases[0] || !cases[1]) continue;
        const { flag, policy: field } = table.creation[action];
        result[action] ??= { source: file + "#/creation/" + action, flag, field, pairs: [] };
        result[action].pairs.push({ role, policy, entity, status, cases });
    }
    return result;
}

function documentedSources(names, table) {
    assert.ok(Array.isArray(names) && names.length, "missing sources");
    for (const name of names) {
        assert.ok(Object.hasOwn(table.sources, name), "unknown source " + name);
        const source = table.sources[name];
        assert.equal(source.evidence, "documented");
        assert.match(source.url, /^https:\/\/clockify\.me\/help\//);
        assert.ok(source.fact?.trim(), "missing fact for " + name);
    }
}

export function compileAdminModel(data, table = read(), { operations = [], captures } = {}) {
    assert.equal(table.schemaVersion, 1);
    const { admin } = table;
    assert.ok(admin, "missing admin model");
    assert.equal(admin.equivalentTo, "owner");
    documentedSources(admin.sources, table);
    const pointer = file + "#/admin";
    const seen = new Set();

    const files = captures && new Map(captures.map(({ cassette, run }) => [cassette, run]));
    const byId = new Map(operations.map((o) => [o.operationId, o.sdk.slice(7)]));

    function checkRecording({ action, entity, request, status, recording, http }) {
        assert.match(recording, /^spec\/evidence\/cassettes\/.+\.json#rows\/\d+$/, "a recorded exception requires a recording");
        if (!files) return;
        const [cassette, index] = recording.split("#rows/");
        const rows = files.get(cassette)?.rows;
        const row = rows?.[Number(index)];
        assert.ok(row?.case === "probe" && row.role === "admin" && byId.get(row.operationId) === action &&
            row.entity?.targetRole === entity.targetRole, "recording doesn't match the exception for " + action);
        if (request) assert.deepEqual(row.request.body, request, "recording has another request for " + action);
        if (status !== "restricted") return;
        assert.deepEqual(http, { status: row.status, code: row.code }, "recording has another response for " + action);
        assert.ok(row.status === 403 || row.status === 400, "recording doesn't refuse " + action);
        const next = rows.findIndex((r, i) => i > Number(index) && r.case === "probe");
        assert.ok(rows.slice(Number(index) + 1, next < 0 ? rows.length : next).some((r) =>
            r.role === "owner" && r.status === 200 && r.observed === "target-user-unchanged"), "unconfirmed refusal of " + action);
    }

    function exception(rule, source) {
        const { action, entity, request, status, recovery } = rule;
        assert.ok(data.actions.includes(action), "unknown action " + action);
        assert.deepEqual(Object.keys(entity ?? {}), ["targetRole"], "an exception requires only a target role");
        assert.ok(["admin", "owner", "other"].includes(entity.targetRole), "invalid target role " + entity.targetRole);
        assert.ok(["restricted", "unknown"].includes(status), "invalid status for " + action);
        assert.ok(recovery?.trim(), "missing recovery for " + action);
        if (request !== undefined) {
            assert.ok(Object.keys(request).length && Object.values(request).every(v => typeof v === "string" && v),
                "invalid request for " + action);
        }
        const contradicted = (data.rows ?? []).some(([name, role, , facts, observed]) => name === action && role === "admin" &&
            facts.targetRole === entity.targetRole && status === "restricted" && observed === "supported");
        assert.ok(!contradicted, "admin exception contradicted by a recorded success for " + action);
        const key = action + "/" + entity.targetRole;
        assert.ok(!seen.has(key), "duplicate exception for " + key);
        seen.add(key);
        if (rule.recording !== undefined) checkRecording(rule);
        return { action, entity, ...(request && { request }), status, recovery, source, ...(rule.recording && { recording: rule.recording }) };
    }

    assert.ok(Array.isArray(admin.exceptions) && admin.exceptions.length, "missing exceptions");
    const exceptions = admin.exceptions.map((rule, i) => {
        documentedSources(rule.sources, table);
        assert.ok(rule.sources.every(name => admin.sources.includes(name)), "exception source missing from the admin model");
        return exception(rule, pointer + "/exceptions/" + i);
    });
    assert.ok(Array.isArray(admin.recordedExceptions), "recordedExceptions must be an array");
    const recordedExceptions = admin.recordedExceptions.map((rule, i) => {
        assert.ok(rule.recording, "a recorded exception requires a recording");
        return exception(rule, pointer + "/recordedExceptions/" + i);
    });
    for (const name of ["ownershipTransfer", "sso"]) {
        assert.ok(Object.hasOwn(admin.documentedExclusions ?? {}, name), "missing exclusion " + name);
    }
    const documentedExclusions = {};
    for (const [name, rule] of Object.entries(admin.documentedExclusions)) {
        assert.equal(rule.scope, "out_of_api_scope");
        documentedSources(rule.sources, table);
        assert.ok(rule.fact?.trim(), "missing fact for " + name);
        documentedExclusions[name] = { scope: rule.scope, source: pointer + "/documentedExclusions/" + name };
    }
    return { equivalentTo: admin.equivalentTo, source: pointer, exceptions, recordedExceptions, documentedExclusions };
}
