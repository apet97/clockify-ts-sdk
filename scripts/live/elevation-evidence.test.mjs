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

test("read-after-write timing receipts require serial, monotonic, relative milliseconds", () => {
    const capture = (t, feature = "testkit-timing") => validateElevationCassette({ ...run, feature,
        rows: [{ ...row, observed: { sentMs: 3, receivedMs: 37 } }, { ...row, observed: t }] });
    capture({ sentMs: 37, receivedMs: 41 });
    for (const observed of [{ sentMs: 38 }, { sentMs: 12, receivedMs: 39 }, { sentMs: 41, receivedMs: 40 },
        { sentMs: 37.5, receivedMs: 69 }, { sentMs: 37, receivedMs: 82, detail: "extra" }]) {
        assert.throws(() => capture(observed), /measurement time/);
        for (const feature of ["testkit-totals", "testkit-totals-incomplete"]) {
            assert.throws(() => capture(observed, feature), /measurement time/);
        }
    }
});

test("a capture needs a pinned workspace, scoped operation and complete observation context", () => {
    assert.doesNotThrow(() => validateElevationCassette(run));
    assert.doesNotThrow(() => validateElevationCassette({ ...run, rows: [{ ...row, lastPage: false }] }));
    assert.throws(() => validateElevationCassette({ ...run, workspaceIdSha256: "0".repeat(64) }), /fingerprint/);
    assert.throws(() => validateElevationCassette({ ...run, rows: [] }), /empty/);
    for (const patch of [
        { role: "viewer" }, { plan: "" }, { settings: "unobserved" }, { region: "other" }, { tokenType: "addon" },
        { method: "POST" }, { operationId: "getWorkspaceInfo" }, { request: { ...request, path: "/user" } },
        { request: { ...request, path: request.path.replace(workspaceId, "000000000000000000000002") } },
        { operationId: "getCurrentUser", path: "/user", request: { path: "/user", query: {} } },
        { status: null }, { status: 999 }, { lastPage: "true" }, { request: { ...request, query: { page: 1 } } },
    ]) assert.throws(() => validateElevationCassette({ ...run, rows: [{ ...row, ...patch }] }), /row 0/);
});

test("the two measured history filters accept only the scoped query and retain wire order", () => {
    const valid = { type: ["TAGS", "PROJECTS"], start: "2026-12-08T03:17:00Z", end: "2026-12-08T03:18:00Z", limit: "1" };
    const check = (query) => validateElevationCassette({ ...run, rows: [{
        ...row, operationId: "getCreatedEntityInfo", path: "/workspaces/{workspaceId}/entities/created",
        request: { path: "/workspaces/" + workspaceId + "/entities/created", query },
    }] });
    check(valid);
    assert.deepEqual(valid.type, ["TAGS", "PROJECTS"]);
    check({ ...valid, type: [...valid.type].reverse(), limit: "2" });
    for (const extra of [
        { type: ["PROJECTS"] }, { type: ["TAGS", "TAGS"] }, { type: ["PROJECTS", "TAGS", "USER"] },
        { type: ["PROJECTS", "USER"] }, { start: [valid.start] }, { end: "2026-12-09T03:18:00Z" },
        { offset: "0" }, { limit: "200" },
    ]) assert.throws(() => check({ ...valid, ...extra }), /invalid request/);
    assert.throws(() => validateElevationCassette({ ...run, rows: [{ ...row, request: { ...request, query: valid } }] }));
});

test("no unredacted identifiers, headers, email addresses or credential fields are stored, even inside JSON", () => {
    for (const response of [
        { nested: [{ "X-Api-Key": "unsafe" }] }, { "X-Addon-Token": "unsafe" }, { authorization: "unsafe" },
        { headers: {} }, { cookie: "unsafe" }, { workspaceId: "000000000000000000000002" },
        { note: "Someone at user@example.org" }, { note: "https://example.org" }, { id: "f".repeat(24) },
        { note: "thing_" + "a".repeat(24) + "_suffix" }, { note: "Bearer unsafe" }, { note: ["eyJ0", "a", "b"].join(".") },
        { note: "-----BEGIN " + "PRIVATE KEY-----" }, { note: "token: unsafe" },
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
    const register = () => checkElevationEvidence({ dir, register: true, pool: "derive" });
    for (const pool of [undefined,"released","bogus"]) {
        assert.throws(()=>checkElevationEvidence({dir,register:true,pool}),/pool/);
    }
    assert.throws(() => checkElevationEvidence({ dir }), /unregistered/);
    assert.deepEqual(register(), { runs: 1, calls: 1 });
    assert.deepEqual(JSON.parse(readFileSync(ledger)).rows, history);
    const second = path.join(folder, "offline.json");
    const failure = { ...row, status: null, response: null, code: null };
    writeFileSync(second, JSON.stringify({ ...run, rows: [failure, row] }));
    assert.deepEqual(register(), { runs: 2, calls: 3 });
    const registered = readFileSync(ledger);
    for (const pool of [undefined,"bogus","fresh"]) assert.throws(()=>checkElevationEvidence({dir,register:true,pool}),/pool/);
    const tampered = JSON.parse(registered);
    tampered.elevation.runs[0].pool = "other";
    writeFileSync(ledger,JSON.stringify(tampered));
    assert.throws(register,/pool/);
    writeFileSync(ledger,registered);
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

test("only the bulk-delete route accepts a pair of repeated synthetic entry identifiers", () => {
    const one = "2".padStart(24, "0");
    const two = "3".padStart(24, "0");
    const user = "4".padStart(24, "0");
    const bulk = (ids, extra = {}) => validateElevationCassette({
        ...run, rows: [{
            ...row, method: "DELETE", operationId: "deleteMany", path: "/workspaces/{workspaceId}/user/{userId}/time-entries",
            request: { path: "/workspaces/" + workspaceId + "/user/" + user + "/time-entries",
                query: { "time-entry-ids": ids, ...extra } },
        }],
    });
    assert.doesNotThrow(() => bulk([one, two]));
    for (const ids of [one, [one], [one, one], [workspaceId, one], [1, 2], ["a".repeat(24), two], [one, two, user]]) {
        assert.throws(() => bulk(ids), /invalid request/);
    }
    assert.throws(() => bulk([one, two], { page: "1" }), /invalid request/);
    const query = { "time-entry-ids": [one, two] };
    assert.throws(() => validateElevationCassette({ ...run, rows: [{ ...row, request: { ...request, query } }] }), /invalid request/);
});

test("a parameter that the operation declares as a list may repeat: at least two strings", () => {
    const query = (extra) => validateElevationCassette({ ...run, rows: [{ ...row, request: { ...request, query: { page: "1", ...extra } } }] });
    assert.doesNotThrow(() => query({ statuses: "PAID" }));
    assert.doesNotThrow(() => query({ statuses: ["PAID", "SENT"] }));
    assert.doesNotThrow(() => query({ statuses: ["PAID", "SENT", "VOID"] }));
    for (const statuses of [[], ["PAID"], ["PAID", 2], [["PAID"], "SENT"], { 0: "PAID", 1: "SENT" }]) {
        assert.throws(() => query({ statuses }), /invalid request/);
    }
    // The operation takes one page, and it has no parameter "tags".
    for (const extra of [{ page: ["1", "2"] }, { tags: ["one", "two"] }]) assert.throws(() => query(extra), /invalid request/);
});
