import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { checkElevationEvidence, validateElevationCassette } from "./elevation-evidence.mjs";

const evidence = new URL("../../spec/evidence/", import.meta.url);
const { workspaceIdSha256 } = JSON.parse(readFileSync(new URL("live-sandbox-fingerprint.json", evidence)));
const workspaceId = "000000000000000000000001";
const request = { path: `/workspaces/${workspaceId}/invoices`, query: { page: "1" } };
const row = {
    case: "invoices.list", operationId: "getWorkspaceInvoices", method: "GET", path: "/workspaces/{workspaceId}/invoices",
    role: "member", plan: "TRIAL", settings: "a", region: "global", tokenType: "apiKey",
    request, status: 403, response: { code: 501 }, code: 501,
};
const run = {
    schemaVersion: 1, workspaceIdSha256, feature: "capabilities", recordedAt: "2026-01-01T00:00:00Z",
    settings: { a: { forceDescription: true } }, rows: [row],
};

test("a capture needs a pinned workspace, scoped operation and complete observation context", () => {
    assert.doesNotThrow(() => validateElevationCassette(run));
    assert.doesNotThrow(() => validateElevationCassette({ ...run, rows: [{ ...row, lastPage: false }] }));
    assert.throws(() => validateElevationCassette({ ...run, workspaceIdSha256: "0".repeat(64) }), /fingerprint/);
    assert.throws(() => validateElevationCassette({ ...run, rows: [] }), /empty/);
    for (const patch of [
        { role: "admin" }, { plan: "" }, { settings: "unobserved" }, { region: "other" }, { tokenType: "addon" },
        { method: "POST" }, { operationId: "getWorkspaceInfo" }, { request: { ...request, path: "/user" } },
        { request: { ...request, path: request.path.replace(workspaceId, "000000000000000000000002") } },
        { operationId: "getCurrentUser", path: "/user", request: { path: "/user", query: {} } },
        { status: null }, { status: 999 }, { lastPage: "true" }, { request: { ...request, query: { page: 1 } } },
    ]) assert.throws(() => validateElevationCassette({ ...run, rows: [{ ...row, ...patch }] }), /row 0/);
});

test("no unredacted identifiers, headers, email addresses or credential fields are stored, even inside JSON", () => {
    for (const response of [
        { nested: [{ "X-Api-Key": "unsafe" }] }, { "X-Addon-Token": "unsafe" }, { authorization: "unsafe" },
        { headers: {} }, { cookie: "unsafe" }, { workspaceId: "000000000000000000000002" },
        { note: "Someone at user@example.org" }, { note: "https://example.org" }, { id: "f".repeat(24) },
        { note: "thing_" + "a".repeat(24) + "_suffix" },
    ]) {
        assert.throws(() => validateElevationCassette({ ...run, rows: [{ ...row, response }] }),
            /sensitive|unredacted|unexpected workspace/);
    }
    assert.throws(() => validateElevationCassette({ ...run, settings: { a: { secret: "unsafe" } } }), /sensitive/);
});

test("registration preserves prior proof and counts every attempt, including transport failures", (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), "elevation-evidence-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const name of ["approval", "manifest", "campaign-receipt"]) {
        const file = "live-evidence-" + name + ".json";
        copyFileSync(new URL(file, evidence), path.join(dir, file));
    }
    const ledger = path.join(dir, "live-probe-ledger.json");
    const history = [{ bucket: "fixture-only" }];
    writeFileSync(ledger, JSON.stringify({ schemaVersion: 1, rows: history }));
    const folder = path.join(dir, "cassettes/elevation");
    mkdirSync(folder, { recursive: true });
    const first = path.join(folder, "roles.json");
    writeFileSync(first, JSON.stringify(run));
    const register = () => checkElevationEvidence({ dir, register: true });
    assert.throws(() => checkElevationEvidence({ dir }), /unregistered/);
    assert.deepEqual(register(), { runs: 1, calls: 1 });
    assert.deepEqual(JSON.parse(readFileSync(ledger)).rows, history);
    const second = path.join(folder, "offline.json");
    const failure = { ...row, status: null, response: null, code: null };
    writeFileSync(second, JSON.stringify({ ...run, rows: [failure, row] }));
    assert.deepEqual(register(), { runs: 2, calls: 3 });
    const registered = readFileSync(ledger);
    assert.deepEqual(checkElevationEvidence({ dir }), { runs: 2, calls: 3 });
    register();
    assert.deepEqual(readFileSync(ledger), registered);
    writeFileSync(first, JSON.stringify({ ...run, feature: "other" }));
    assert.throws(register, /changed or missing/);
    rmSync(first);
    assert.throws(register, /changed or missing/);
    assert.deepEqual(readFileSync(ledger), registered);
    writeFileSync(path.join(dir, "live-evidence-manifest.json"), "{}");
    assert.throws(register, /historical approval/);
});
