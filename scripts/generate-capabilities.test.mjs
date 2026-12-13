import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { tsImport } from "tsx/esm/api";

import { compileCapabilities } from "./generate-capabilities.mjs";

const read = (name) => JSON.parse(readFileSync(new URL("../spec/" + name, import.meta.url)));
const { operations } = read("surface/operation-parity.json");
const matrix = { plan: "TRIAL", profiles: { a: "Initial" }, rows: [] };
const entry = {
    case: "probe", operationId: "postWorkspacesWorkspaceIdTimeEntries",
    method: "POST", path: "/workspaces/{workspaceId}/time-entries",
    role: "member", plan: "TRIAL", region: "global", tokenType: "apiKey",
    entity: { project: false, locked: false }, settings: "base", status: 201,
};
const base = { forceProjects: false, approvalSettings: { approvalRoles: ["ADMIN", "TEAM_MANAGER"] } };
const capture = (cassette, rows, settings = { base }) => ({
    cassette, run: { feature: "capabilities", rows, settings },
});
const compile = (...captures) => compileCapabilities({ operations, matrix, captures });

test("the action list agrees with all 175 names, and historical cases require a separate lookup", async () => {
    const { OPERATION_NAMES } = await tsImport("../wrapper/operations-data.ts", import.meta.url);
    const historical = read("evidence/role-access-matrix.json");
    const data = compileCapabilities({ operations, matrix: historical, captures: [] });
    assert.equal(data.actions.length, 175);
    assert.deepEqual(data.actions, OPERATION_NAMES);
    assert.deepEqual(data.rows, []);
    assert.deepEqual(data.profiles, []);
    assert.deepEqual(data.historical.find(([, profile, name]) => profile === "a" && name === "entry.update_in_approved_week"),
        ["timeEntries.update", "a", "entry.update_in_approved_week", [403, null, null, 403], [4005, null, null, 4005]]);
    // Other profiles returned 400 to a duplicate name, while the creation switch in c produced 403.
    assert.deepEqual(data.historical.filter(([, , name]) => name === "task.create_duplicate_name"),
        [["tasks.create", "c", "task.create_duplicate_name", [null, 403, 403, 403]]]);
});

test("only deliberate probes contribute, with an exact pointer to the first equivalent observation", () => {
    const ignored = capture("other-feature", [entry]);
    ignored.run.feature = "intent";
    const first = capture("original", [{ ...entry, case: "setup" }, { ...entry, case: "settings-probe" }]);
    const equivalent = capture("verification", [{ ...entry, entity: { locked: false, project: false } }], {
        base: { approvalSettings: { approvalRoles: ["TEAM_MANAGER", "ADMIN"] }, forceProjects: false },
    });
    const result = compile(ignored, first, equivalent);
    assert.equal(result.profiles.length, 1);
    assert.deepEqual(result.sources, ["original"]);
    assert.deepEqual(result.rows, [["timeEntries.create", "member", 0, entry.entity, "supported", 0, 1]]);
});

test("conflicting observations stay unknown for that setting, entity and role even after another success", () => {
    const result = compile(capture("observations", [
        entry, { ...entry, status: 403 }, entry,
        { ...entry, settings: "required", status: 400, observed: "required-field" },
        { ...entry, entity: { project: true, archived: true }, status: 400, observed: "archived" },
        { ...entry, role: "owner" },
    ], { base, required: { ...base, forceProjects: true } }));
    assert.equal(result.profiles.length, 2);
    assert.deepEqual(result.rows.map(([, role, , , status, , , reason]) => [role, status, reason]), [
        ["member", "restricted", "required-field"],
        ["member", "restricted", "archived"],
        ["owner", "supported", undefined],
    ]);
});

test("a lock refusal and an allowed write can coexist on opposite sides of the cutoff", () => {
    const locked = { ...entry, entity: { ...entry.entity, locked: true }, status: 403, code: 1003 };
    const result = compile(capture("lock", [locked, entry], { base: { lockTimeEntries: "2026-01-01T00:00:00Z" } }));
    assert.deepEqual(result.rows.map(([, , , entity, status, , , reason]) => [entity.locked, status, reason]), [
        [true, "restricted", "locked"], [false, "supported", undefined],
    ]);
});

test("a failed request or missing context does not become permission evidence", () => {
    const ignored = [
        ...[null, 400, 401, 402, 404, 409, 429, 503].map((status) => ({ ...entry, status })),
        { ...entry, plan: "unknown" }, { ...entry, case: "cleanup" }, { ...entry, settings: "empty" },
        { ...entry, role: "other" }, { ...entry, entity: undefined }, { ...entry, tokenType: "other" },
    ];
    assert.deepEqual(compile(capture("inconclusive", ignored, { base, empty: {} })).rows, []);
    assert.throws(() => compile(capture("drift", [{ ...entry, method: "GET" }])), /unknown probe operation/);
});
