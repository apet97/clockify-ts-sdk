import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { changesOf, compare, valuesOf } from "./settings-session.mjs";
import { states, weekNames } from "./whole-reply-settings.mjs";

const baseline = { lockTimeEntries: null, automaticLock: null, taskRateEnabled: false, taskBillableEnabled: false, onlyAdminsSeeBillableRates: true, timeOff: { active: true, showDefaultPoliciesMessageToUsers: [] },
    approvalSettings: { approvalPeriod: "WEEKLY", approvalRoles: ["TEAM_MANAGER", "ADMIN"] } };
const changed = (more) => changesOf(baseline, { ...baseline, ...more });

test("settings are compared by their path, and the order of a list does not count", () => {
    assert.deepEqual(valuesOf({ a: 1, b: { c: null, d: [] } }), [["a", 1], ["b.c", null], ["b.d", []]]);
    assert.deepEqual(changed({ approvalSettings: { approvalPeriod: "WEEKLY", approvalRoles: ["ADMIN", "TEAM_MANAGER"] } }), {});
    assert.deepEqual(changed({ timeOff: { ...baseline.timeOff, active: false } }), { "timeOff.active": { from: true, to: false } });
});

test("a state is reached only by its own settings", () => {
    const right = [["time-off", { timeOff: { ...baseline.timeOff, active: false } }], ["rates", { onlyAdminsSeeBillableRates: false, taskRateEnabled: true }],
        ["rates", { onlyAdminsSeeBillableRates: false, taskRateEnabled: true, taskBillableEnabled: true }], ["lock", { lockTimeEntries: new Date(Date.now() - 86_400_000).toISOString() }]];
    for (const [name, more] of right) assert.deepEqual(compare(states[name], changed(more)), { missing: [], other: [] }, name);
    // One of two settings is still missing, a lock date is too old, and another setting was changed as well.
    assert.deepEqual(compare(states.rates, changed({ taskRateEnabled: true })), { missing: ["onlyAdminsSeeBillableRates"], other: [] });
    assert.deepEqual(compare(states.lock, changed({ lockTimeEntries: "2020-01-01T00:00:00Z" })).missing, ["lockTimeEntries"]);
    const both = changed({ timeOff: { ...baseline.timeOff, active: false }, taskRateEnabled: true });
    assert.deepEqual(compare(states["time-off"], both).other, ["taskRateEnabled"]);
    assert.deepEqual(compare(states["time-off"], both, ["taskRateEnabled"]).other, []);
});

test("every state says what a person changes, and records what it is about", () => {
    for (const [name, state] of Object.entries(states)) {
        assert.ok(state.change && state.description && Object.keys(state.wants).length, name);
        assert.equal(typeof state.prepare, "function", name);
        assert.equal(typeof state.cases, "function", name);
    }
});

test("the names of weeks stay readable in an attendance report, and no name of a person", () => {
    const week = { _id: "week 1", name: "first week" }, day = { _id: "2017-05-01T00:00:00.000Z", date: "2017-05-01T00:00:00.000Z", name: "2017-05-01T00:00:00.000Z" };
    const person = (...children) => ({ _id: "000000000000000000000005", name: "Real person", userName: "Real person", children });
    assert.deepEqual(weekNames({ groupOne: [week] }), ["week 1", "first week"]);
    assert.deepEqual(weekNames({ groupOne: [person({ ...week, children: [day] })] }), ["week 1", "first week"]);
    // Without weeks, a person has days or nothing below, or the report is a list of days. A refusal has no groups.
    for (const reply of [{ groupOne: [person(day)] }, { groupOne: [{ _id: "000000000000000000000005", name: "Real person", userName: "Real person" }] }, { entities: [day] }, { groupOne: null }, { code: 501, message: "zz" }, null]) assert.deepEqual(weekNames(reply), []);
});

test("only one file names the lock that a settings session holds, so no probe waits for another one", () => {
    const folder = new URL("./", import.meta.url), lock = ["R12", "settings.lock"].join("/");
    assert.deepEqual(readdirSync(folder).filter((file) => file.endsWith(".mjs") && readFileSync(new URL(file, folder), "utf8").includes(lock)), ["whole-reply-helpers.mjs"]);
});
