import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator, emulatorEvidence, parseReadAfterWrite } from "../emulator.mjs";
import { createClock, replica } from "../emulator-time.mjs";

function timing() {
    const workspaceId = "a".repeat(24);
    const tag = { workspaceId, id: "b".repeat(24), name: "Private fixture name", archived: false };
    const path = "/workspaces/" + workspaceId + "/tags";
    const create = {
        case: "visibility-create", method: "POST", role: "owner", status: 201, path: "/workspaces/{workspaceId}/tags",
        request: { path }, response: tag, observed: { sentMs: 10, receivedMs: 50 },
    };
    const read = {
        case: "visibility-read", method: "GET", role: "owner", request: { path: path + "/" + tag.id },
    };
    return { schemaVersion: 1, feature: "testkit-timing", rows: [
        create,
        { ...read, status: 400, code: 501, observed: { sentMs: 90, receivedMs: 125 } },
        { ...read, status: 404, observed: { sentMs: 185, receivedMs: 225 } },
        { ...read, status: 200, response: structuredClone(tag), observed: { sentMs: 415, receivedMs: 520 } },
    ] };
}

test("timed misses bound visibility at dispatch, while success bounds it at receipt", () => {
    const run = timing();
    const samples = parseReadAfterWrite(run);
    assert.deepEqual(samples, [{
        resource: "tags", createRow: 0, readRow: 3, lowerBoundMs: 135, upperBoundMs: 470,
        misses: [{ row: 1, status: 400, lowerBoundMs: 40 }, { row: 2, status: 404, lowerBoundMs: 135 }],
    }]);
    assert.doesNotMatch(JSON.stringify(samples), /Private fixture name|[ab]{24}/);
    run.rows.splice(1, 2);
    const [confirmed] = parseReadAfterWrite(run);
    assert.equal(confirmed.lowerBoundMs, 0);
    assert.equal(confirmed.upperBoundMs, 470);
});

test("an interrupted run, another actor, a different target or a refusal cannot be a lag measurement", () => {
    for (const corrupt of [
        (run) => { run.feature = "testkit-timing-incomplete"; },
        (run) => run.rows.pop(),
        (run) => { run.rows[2].status = 403; },
        (run) => { run.rows[1].code = 4030; },
        (run) => { run.rows[1].request.path += "/wrong"; },
        (run) => { run.rows[1].observed.sentMs = 49; },
        (run) => { run.rows[3].observed.receivedMs = 400; },
        (run) => { run.rows[3].response.id = "x".repeat(24); },
        (run) => { run.rows[3].response.workspaceId = "c".repeat(24); },
        (run) => { run.rows[3].response.name = "different"; },
        (run) => { run.rows[3].role = "member"; },
    ]) {
        const run = timing();
        corrupt(run);
        assert.throws(() => parseReadAfterWrite(run), TypeError);
    }
});

test("create samples cycle independently, and a delayed creation can never resurrect a deleted row", async () => {
    const clock = createClock("2026-12-13T12:00:00Z");
    const data = { tags: [], clients: [] };
    const samples = [
        ...parseReadAfterWrite(timing()), { resource: "tags", upperBoundMs: 12 }, { resource: "clients", upperBoundMs: 19 },
    ];
    const view = replica(clock, data, {}, samples);
    view.write("tags", "first", { id: "first" });
    view.write("tags", "second", { id: "second" });
    view.write("tags", "third", { id: "third" });
    view.write("clients", "client", { id: "client" });
    view.write("tags", "first", null);
    await clock.advance(12);
    assert.deepEqual(view.read("tags"), [{ id: "second" }]);
    assert.deepEqual(view.read("clients"), []);
    await clock.advance(7);
    assert.deepEqual(view.read("clients"), [{ id: "client" }]);
    await clock.advance(451);
    assert.deepEqual(view.read("tags"), [{ id: "second" }, { id: "third" }]);
    view.write("tags", "second", { id: "second", archived: true });
    assert.equal(view.read("tags")[0].archived, true);
});

test("the package exposes registered timing receipts separately from permissions", async () => {
    const { timing: measures, sources } = emulatorEvidence();
    const ledger = JSON.parse(readFileSync(new URL("../../spec/evidence/live-probe-ledger.json", import.meta.url)));
    const completed = ledger.elevation.runs.filter((run) => run.feature === "testkit-timing");
    assert.equal(measures.length, completed.length);
    for (const run of completed) {
        const capture = measures.find(({ file }) => file === run.cassette);
        assert.equal(capture.sha256, run.sha256);
        assert.ok(!sources.some(({ file }) => file === run.cassette));
        assert.ok(capture.samples.length > 0);
        assert.ok(capture.samples.every((sample) => sample.lowerBoundMs <= sample.upperBoundMs));
    }
    if (!completed.length) {
        assert.throws(() => createClockifyEmulator({ readAfterWrite: "upper-bound" }), /completed visibility/);
        return;
    }
    const e = createClockifyEmulator({ readAfterWrite: "upper-bound", rateLimit: false });
    for (const capture of measures) {
        const { rows } = JSON.parse(readFileSync(new URL("../../" + capture.file, import.meta.url)));
        let parentId;
        for (const { resource, createRow, upperBoundMs } of capture.samples) {
            const path = rows[createRow].path.replace("{workspaceId}", e.workspaceId).replace("{projectId}", parentId);
            const created = await e.fetch(path, { method: "POST", body: JSON.stringify(rows[createRow].request.body) });
            assert.equal(created.status, 201);
            const { id } = await created.json();
            if (resource === "projects") parentId = id;
            const read = () => e.fetch(path + "/" + id);
            if (upperBoundMs) {
                await e.advance(upperBoundMs - 1);
                const pending = await read();
                assert.equal(pending.status, 400);
                assert.equal(pending.headers.get("X-Clockify-Emulator"), "synthetic");
                await e.advance(1);
            }
            const visible = await read();
            assert.equal(visible.status, 200);
            assert.equal((await visible.json()).id, id);
        }
    }
});
