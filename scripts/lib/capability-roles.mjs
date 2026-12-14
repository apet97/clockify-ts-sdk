import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { requestFacts } from "./capability-settings.mjs";
const file = "spec/evidence/capability-roles.json";
const read = () => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url)));

// The historical matrix predates entity.subject. Only these named controls
// in role-access-probe.mjs establish that the caller edited their own time.
// The catalog's startTimer operation sends a bulk edit PUT.
const ownTime = new Map([
    ["timeEntries.createForUser", "entry.create_own_plain"],
    ["timeEntries.update", "entry.update_own"],
    ["timeEntries.startTimer", "entries.bulk_edit_own"],
]);

// A published restriction and a concrete denial must agree. Fail closed if a
// successful request contradicts a rule, even for a fixture or a case the
// observation compiler cannot represent. The caller supplies training data only.
export function compileRoleLimits({ operations, matrix, captures }, data, table = read()) {
    assert.equal(table.schemaVersion, 1);
    const byId = new Map(operations.map((o) => [o.operationId, o.sdk.slice(7)]));
    const byRoute = new Map(operations.map((o) => [o.method + " " + o.path, byId.get(o.operationId)]));
    const limits = {};
    const proofs = new Map();
    for (const [key, rule] of Object.entries(table.rules)) {
        assert.match(key, /^[a-zA-Z]+$/);
        assert.ok(rule.sources.includes("api") && rule.sources.includes("permissions") && rule.sources.length >= 3);
        for (const name of rule.sources) {
            const source = table.sources[name];
            assert.equal(source?.evidence, "documented");
            assert.match(source.url, /^https:\/\/clockify\.me\/help\//);
            assert.ok(source.fact?.trim());
        }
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
        // A success without a confirmed subject could be for another user.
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

// For a given project state and role, require two actual responses under
// identical workspace settings with opposite team-manager choices. Never
// infer the team manager's own grant from the DTO's creation policy.
export function compileCreationControls({ captures }, data, table = read()) {
    const files = new Map(captures.map(({ cassette, run }) => [cassette, run]));
    const controls = new Map();
    for (const [action, config] of Object.entries(table.creation)) {
        assert.ok(data.actions.includes(action));
        for (const source of ["api", "permissions", "creation"]) assert.ok(config.sources.includes(source));
        for (const key of config.sources) {
            const source = table.sources[key];
            assert.equal(source?.evidence, "documented");
            assert.match(source.url, /^https:\/\/clockify\.me\/help\//);
            assert.ok(source.fact?.trim());
        }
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
