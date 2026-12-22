import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator, emulatorSettings } from "../emulator.mjs";

// Answers recorded with one workspace setting changed (spec/evidence/recordings/settings-variation.json, role-rows/settings-approvals-off.json).
const now = "2026-12-18T14:03:21.589Z";
const twin = (role, change) => createClockifyEmulator({ role, now, settings: { ...emulatorSettings(), ...change } });
const call = (e, path, method = "GET", body) =>
    e.fetch("/workspaces/" + e.workspaceId + path, { method, ...(body && { body: JSON.stringify(body) }) });
const manual = (e, start) => ({ start, end: new Date(Date.parse(start) + 120_000).toISOString().replace(".000Z", "Z"),
    description: "zz", projectId: e.fixtures.projects.public.id });

test("a module that is off refuses its list read for every role", async () => {
    const reads = [["/expenses?page-size=1", { expensesEnabled: false }], ["/invoices?page-size=1", { invoicingEnabled: false }],
        ["/scheduling/assignments/all?start=2026-12-01T00:00:00Z&end=2026-12-31T00:00:00Z", { schedulingEnabled: false }],
        ["/time-off/policies?page-size=1", { timeOff: { ...emulatorSettings().timeOff, active: false } }],
        ["/approval-requests?status=PENDING", { timeApprovalEnabled: false }]];
    for (const role of ["owner", "admin", "team_manager", "project_manager", "member"]) {
        for (const [path, change] of reads) {
            const reply = await call(twin(role, change), path);
            assert.equal(reply.status, 403, role + " " + path);
            assert.deepEqual(await reply.json(), { code: 501, message: "Access Denied" });
        }
    }
});

test("timer-only tracking refuses a manual entry with the recorded code and message", async () => {
    const e = twin("member", { timeTrackingMode: "STOPWATCH_ONLY" });
    const before = structuredClone(e.state.entries);
    const reply = await call(e, "/time-entries", "POST", manual(e, "2026-12-18T10:00:00Z"));
    assert.equal(reply.status, 403);
    const body = await reply.json();
    assert.equal(body.code, 4030);
    assert.match(body.message, /^Manual time tracking disabled on '.+' workspace\. Creating time entry with 'end' value is not allowed$/);
    assert.deepEqual(e.state.entries, before);
});

test("a fixed lock refuses a member's and a manager's entry before the lock date", async () => {
    for (const role of ["member", "team_manager", "project_manager"]) {
        const e = twin(role, { lockTimeEntries: "2026-12-17T23:00:00Z", automaticLock: null });
        const reply = await call(e, "/time-entries", "POST", manual(e, "2026-12-15T10:00:00Z"));
        assert.equal(reply.status, 403, role);
        assert.deepEqual(await reply.json(), { code: 1003, message: "Can't edit locked time entry." });
    }
});

test("a user rate whose since lies in the future is refused with the recorded message", async () => {
    const e = twin("owner", {});
    const path = "/users/" + e.userId + "/hourly-rate";
    const reply = await call(e, path, "PUT", { amount: 70, since: "2027-06-01T00:00:00Z" });
    assert.equal(reply.status, 400);
    const body = await reply.json();
    assert.equal(body.code, 501);
    assert.match(body.message, /can't be in future/);
});
