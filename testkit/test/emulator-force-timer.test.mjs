import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator, emulatorSettings, predictClockifyRequest } from "../emulator.mjs";

const comparison = "capabilities-sweep-targets-timer-mode-20261214070656640.json";
const measured = existsSync(new URL("../../spec/evidence/cassettes/elevation/" + comparison, import.meta.url));
const now = "2026-12-18T14:03:21.589Z";
const roles = ["owner", "team_manager", "project_manager", "member"];
const force = (role, options) => createClockifyEmulator({
    role, now, settings: { ...emulatorSettings(), timeTrackingMode: "STOPWATCH_ONLY" }, ...options,
});
const root = e => "/workspaces/" + e.workspaceId;
const post = (e, body, path = "/time-entries", method = "POST") =>
    e.fetch(root(e) + path, { method, body: JSON.stringify(body) });
const facts = e => ({
    role: e.role, workspaceId: e.workspaceId, userId: e.userId, settings: e.settings, scope: e.scope,
    recordedSettings: e.recordedSettings, seed: e.state, now: new Date(e.now()).toISOString(),
});
const timed = (e, start) => ({
    description: "Morning", start, projectId: e.fixtures.projects.public.id,
    taskId: e.fixtures.tasks.public.id, tagIds: [e.state.tags[0].id],
});
const predict = (e, body, context = facts(e)) =>
    predictClockifyRequest({ method: "POST", path: root(e) + "/time-entries", body }, context);

test("Force timer distinguishes two starts for every role and a refused start creates no running entry", async () => {
    for (const role of roles) {
        const e = force(role);
        const before = structuredClone(e.state.entries);
        const earlier = timed(e, "2026-12-18T14:02:16.000Z");
        const current = timed(e, "2026-12-18T14:03:21.000Z");
        const denied = await post(e, earlier);
        assert.equal(denied.status, measured ? 403 : 501);
        assert.deepEqual(e.state.entries, before);
        const decision = predict(e, current);
        const started = await post(e, current);
        assert.equal(started.status, measured ? 201 : 501);
        assert.equal(decision.http, measured ? 201 : null);
        if (!measured) {
            assert.deepEqual(e.state.entries, before);
            continue;
        }
        assert.equal((await denied.json()).code, 4030);
        assert.equal(decision.entity.timerStart, "current");
        assert.ok(decision.source.includes(comparison));
        const timer = await started.json();
        assert.equal(timer.timeInterval.end, null);
        await e.advance(2000);
        const stopped = await post(e, { end: "2026-12-18T14:03:23Z" }, "/user/" + e.userId + "/time-entries", "PATCH");
        assert.equal(stopped.status, 200);
        assert.equal((await stopped.json()).id, timer.id);
        assert.equal(e.state.entries.find(entry => entry.id === timer.id).timeInterval.duration, "PT2S");
    }
});

test("default and compact settings still admit ordinary timer starts", async () => {
    for (const recordedSettings of [undefined, "0.11"]) {
        for (const start of ["2026-12-18T14:03:21Z", "2026-12-18T14:02:16Z"]) {
            const e = createClockifyEmulator({ now, recordedSettings });
            const body = timed(e, start);
            const decision = predict(e, body);
            assert.equal(decision.http, 201);
            if (recordedSettings || !measured) assert.equal(decision.entity.timerStart, undefined);
            else assert.ok(decision.source.includes(comparison));
            assert.equal((await post(e, body)).status, 201);
        }
    }
});

test("a virtual second is neither a grace period nor an estimate of the allowed backdate", async () => {
    const e = force("member", { rateLimit: { limit: 1, windowMs: 1000 } });
    const before = structuredClone(e.state.entries);
    const body = timed(e, "2026-12-18T14:03:21Z");
    assert.equal(predict(e, body, { ...facts(e), now: undefined }).http, null);
    for (const start of [
        "2026-12-18T14:03:22Z", "2026-12-18T14:03:21.100Z", "2026-12-18T14:03:20Z",
        "2026-12-18T14:02:17Z", "2026-12-18T14:02:15Z", "2026-12-18T14:02:16.0001Z",
    ]) {
        assert.equal((await post(e, { ...body, start })).status, 501);
    }
    for (const key of ["description", "projectId", "taskId", "tagIds"]) {
        const partial = { ...body };
        delete partial[key];
        // A task without its project is refused in every tracking mode the recordings hold (entry-rules-2026-12-22.json).
        assert.equal((await post(e, partial)).status, key === "projectId" ? 400 : 501);
    }
    await e.advance(411);
    assert.equal((await post(e, body)).status, 501);
    assert.deepEqual(e.state.entries, before);
    await e.advance(64000);
    assert.equal((await post(e, body)).status, measured ? 403 : 501, "the same input becomes the other control only at the measured offset");
    assert.deepEqual(e.state.entries, before);
});

test("Force timer distinguishes a complete manual POST from a projectless description edit", async () => {
    for (const role of roles) {
        const e = force(role);
        const manual = { ...timed(e, "2026-12-18T14:02:16Z"), end: "2026-12-18T14:03:16Z", billable: false };
        const response = await post(e, manual);
        assert.equal(response.status, measured ? 403 : 501);
        if (measured) assert.equal((await response.json()).code, 4030);
        const entry = e.state.entries.find(row => row.id === e.fixtures.entries.own.id);
        const { start, end } = entry.timeInterval;
        const path = "/time-entries/" + entry.id;
        const replacement = { start, end, description: "Updated", billable: false };
        const moved = await post(e, { ...replacement, end: manual.end }, path, "PUT");
        // A member's end change under timer-only tracking is refused as recorded (spec/evidence/recordings/settings-variation.json).
        assert.equal(moved.status, role === "member" ? 403 : 501);
        const result = await post(e, replacement, path, "PUT");
        assert.equal(result.status, measured ? role === "owner" ? 200 : 403 : 501);
        if (measured && role !== "owner") assert.equal((await result.json()).code, 4030);
    }
});
