import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { completeRequiredFacts, duplicateControl, stoppedReportSeed, timerStartConfirmed } from "./lib/capability-requirements.mjs";

const capture = (name) => JSON.parse(readFileSync(
    new URL("../spec/evidence/cassettes/elevation/capabilities-" + name + ".json", import.meta.url),
));
const descriptions = capture("sweep-force-description-20261213214911121");
const all = capture("fields-all-20261213062036783");
const complete = (run, index, method, entity = run.rows[index].entity) =>
    completeRequiredFacts(run, index, "timeEntries." + method, entity);

test("a timer label cannot change the measured start age or turn a completed entry into a timer", () => {
    const current = {
        method: "POST", entity: { mode: "timer", timerStart: "current" }, observed: { startOffsetMs: 815 },
        request: { body: { start: "2026-12-14T06:28:00Z" } },
    };
    const valid = row => timerStartConfirmed("timeEntries.create", row, "2026-12-14T06:28:00Z");
    assert.ok(valid(current));
    const backdated = { ...current, entity: { mode: "timer", timerStart: "backdated" } };
    assert.equal(valid(backdated), false);
    assert.ok(valid({ ...backdated, observed: { startOffsetMs: 65980 } }));
    assert.equal(valid({ ...backdated, observed: undefined }), false);
    assert.equal(valid({ ...current, observed: { startOffsetMs: 15000 } }), false);
    assert.equal(valid({ ...current, request: { body: { ...current.request.body, end: "2026-12-14T06:29:00Z" } } }), false);
});

test("a timer dispatch may start at the recorder boundary even when its requested time predates the run", () => {
    const recordedAt = "2026-12-14T06:28:00.815Z";
    for (const [timerStart, start, age] of [["current", "2026-12-14T06:28:00Z", 815],
        ["backdated", "2026-12-14T06:26:55.000Z", 65815]]) {
        const row = { method: "POST", entity: { mode: "timer", timerStart }, request: { body: { start } } };
        const confirmed = (stamp, startOffsetMs) => timerStartConfirmed("timeEntries.create",
            { ...row, observed: { startOffsetMs } }, stamp);
        assert.ok(confirmed(recordedAt, age));
        assert.ok(confirmed(recordedAt, age + 1));
        assert.equal(confirmed(recordedAt, age - 1), false);
        assert.equal(confirmed(undefined, age), false);
        assert.equal(confirmed("invalid", age), false);
    }
});

test("a refused duplicate requires the same source, actor and settings except for one required field", () => {
    const run = capture("sweep-targets-forcedescription-20261213234252937");
    assert.equal(duplicateControl(run, 85), run.rows[45].settings);
    assert.equal(complete(run, 85, "duplicate").description, false);
    for (const change of [
        ({ rows }) => { rows[45].role = "member"; },
        ({ rows }) => { rows[45].request.path = rows[40].request.path; },
        ({ rows }) => { rows[44].response.taskId = rows[44].response.id; },
        ({ rows }) => { rows[47].status = 400; },
        ({ rows }) => { rows[86].lastPage = false; },
        ({ rows }) => { rows[86].response.push(rows[45].response); },
        ({ rows }) => { rows[85].entity.description = true; },
        ({ rows }) => { rows.at(-1).settings = rows[85].settings; },
        ({ rows, settings }) => { settings[rows[85].settings].forceTags = true; },
    ]) {
        const copy = structuredClone(run);
        change(copy);
        assert.equal(duplicateControl(copy, 85), undefined);
    }
});

test("a projectless source supplies an explicit tag fact only after the original receipt is checked", () => {
    const run = capture("sweep-targets-forcetags-20261213234340151");
    assert.deepEqual(complete(run, 50, "duplicate"), { subject: "self", approved: false, locked: false,
        project: false, task: false, tag: false, description: true });
    run.rows[49].response.tagIds = [run.rows[49].response.id];
    assert.equal(complete(run, 50, "duplicate"), undefined);
    assert.equal(duplicateControl(run, 50), undefined);
});

test("a report may use a finished timer only after the same user's confirmed stop", () => {
    const rows = structuredClone(descriptions.rows.slice(232, 235));
    rows[0].case = rows[2].case = "core-timer-seed";
    const run = { rows, settings: { [rows[0].settings]: { timeTrackingMode: "STOPWATCH_ONLY" } } };
    assert.deepEqual(stoppedReportSeed(run, 0, 3), rows[2].response);
    assert.equal(stoppedReportSeed(run, 0, 2), undefined);
    for (const change of [
        (copy) => { copy[2].response.id = copy[2].response.userId; },
        (copy) => { copy[1].response.push(copy[1].response[0]); },
        (copy) => { copy[2].role = "member"; },
        (copy) => { copy[2].response.projectId = null; },
        (copy) => { copy[2].request.body.end = copy[0].request.body.start; },
    ]) {
        const copy = structuredClone(rows);
        change(copy);
        assert.equal(stoppedReportSeed({ ...run, rows: copy }, 0, 3), undefined);
    }
});

test("the member's supplied description and named refusal stay distinct without mutating the recording", () => {
    const first = descriptions.rows[81].entity;
    const supplied = complete(descriptions, 81, "create");
    assert.equal(descriptions.rows[0].observed, "ui-kiosk-off");
    assert.deepEqual(supplied, { ...first, description: true, kiosk: false });
    assert.equal(complete(descriptions, 81, "create", { ...first, kiosk: true }), undefined);
    assert.equal(Object.hasOwn(first, "description"), false);
    assert.equal(complete(descriptions, 531, "create", {}).description, false);
    assert.equal(complete(descriptions, 81, "create", { description: false }), undefined);
    assert.equal(complete(descriptions, 531, "create", { description: true }), undefined);
});

test("required facts are taken from the replacement itself, including a one-entry bulk edit", () => {
    assert.deepEqual(complete(descriptions, 202, "createForUser", {}), { description: true });
    assert.deepEqual(complete(descriptions, 204, "update", {}), { description: true });
    assert.deepEqual(complete(descriptions, 301, "createForUser", {}), { description: false });
    assert.deepEqual(complete(descriptions, 303, "update", {}), { description: false });
    assert.deepEqual(complete(descriptions, 305, "startTimer", {}), { description: false });
    const bulk = structuredClone(descriptions.rows[305]);
    const run = { rows: [bulk], settings: descriptions.settings };
    bulk.request.body.push({ ...bulk.request.body[0], description: "another entry" });
    assert.equal(complete(run, 0, "startTimer", {}), undefined);
    bulk.request.body = [];
    assert.equal(complete(run, 0, "startTimer", {}), undefined);
});

test("the original required-field controls distinguish an orphan task, missing tag and missing description", () => {
    const supplied = { project: true, task: true, tag: true, description: true };
    for (const [index, fields] of [
        [5, supplied], [7, { ...supplied, project: false }], [8, { ...supplied, task: false }],
        [9, { ...supplied, tag: false }], [10, { ...supplied, description: false }],
        [11, { ...supplied, project: false, task: false }],
    ]) {
        assert.deepEqual(complete(all, index, "create", {}), fields);
        assert.deepEqual(complete(all, index, "create"), all.rows[index].entity);
    }
    for (const field of ["project", "task", "tag", "description"]) {
        assert.equal(complete(all, 5, "create", { [field]: false }), undefined);
    }
});

test("unverified or contradictory input stays unknown, while blank descriptions are missing", () => {
    const row = structuredClone(descriptions.rows[81]);
    const run = { settings: descriptions.settings, rows: [row] };
    row.request.body.description = "   ";
    assert.deepEqual(complete(run, 0, "create", {}), { description: false });
    row.request.body.description = "Example";
    assert.equal(complete(run, 0, "create", {}), undefined);
    row.request.body.description = "zz-sdk-test-actual";
    row.observed = "required-description";
    row.status = 400;
    assert.equal(complete(run, 0, "create", {}), undefined);
    delete row.request;
    assert.equal(complete(run, 0, "create", {}), undefined);
    assert.equal(complete(run, 0, "create", { description: true }), undefined);
    assert.deepEqual(complete(run, 0, "create", { description: false }), { description: false });
});

test("timer stops use their own in-progress entry and handle a redacted empty description", () => {
    assert.equal(complete(descriptions, 234, "updateForUser").description, true);
    const { description: _missing, ...facts } = descriptions.rows[298].entity;
    assert.equal(complete(descriptions, 298, "updateForUser", facts).description, false);
    assert.equal(complete(descriptions, 298, "updateForUser", { ...facts, description: true }), undefined);
    const tags = capture("sweep-force-tags-20261213230024574");
    const { tag: _tag, ...withoutTag } = tags.rows[474].entity;
    assert.equal(complete(tags, 474, "updateForUser", withoutTag).tag, false);
    assert.deepEqual(complete(tags, 436, "startTimer", {}), { tag: false });
});

test("a missing, changed, ambiguous or unrelated timer cannot vouch for the stop", () => {
    for (const alter of [
        ([seed]) => { seed.status = 403; },
        ([seed]) => { seed.request.body.description = "other"; },
        ([, check]) => { check.response[0].userId = "000000000000000000000099"; },
        ([, check]) => { check.response[0].description = null; },
        ([, check]) => { check.response[0].timeInterval.end = check.response[0].timeInterval.start; },
        ([, check]) => { check.lastPage = false; },
        ([, check]) => { check.response.push(check.response[0]); },
        ([, check]) => { check.role = "member"; },
        ([, check]) => { check.settings = "other"; },
        ([, , stop]) => { stop.response.id = "000000000000000000000099"; },
        ([, , stop]) => { stop.request.path += "/other"; },
    ]) {
        const rows = structuredClone(descriptions.rows.slice(232, 235));
        alter(rows);
        assert.equal(complete({ rows, settings: descriptions.settings }, 2, "updateForUser"), undefined);
    }
});

test("stopping another user's timer needs that user's seed and readback", () => {
    const run = capture("time-timers-20261213052526416");
    const row = run.rows[28];
    assert.equal(row.entity.subject, "other");
    const original = complete(run, 28, "updateForUser");
    assert.deepEqual(original, row.entity);
    assert.notEqual(original, row.entity);
    run.settings[row.settings].forceDescription = true;
    assert.deepEqual(complete(run, 28, "updateForUser"), { ...original, description: true });
    assert.equal(complete(run, 28, "updateForUser", { ...original, subject: "self" }), undefined);
    const unchanged = complete(run, 28, "get");
    assert.deepEqual(unchanged, row.entity);
    assert.notEqual(unchanged, row.entity);
});
