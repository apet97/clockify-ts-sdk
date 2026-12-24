import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const periodStates = ["monthly-more", "monthly-both"], people = { owner: "owner-id", admin: "admin-id", team_manager: "manager-id", member: "member-id" };

/** A run against a stand-in that knows approval requests only. `accepts` says which submissions it takes, and `foreign` are the requests of other people. */
function standIn(accepts, foreign = []) {
    const rows = [], undo = [], requests = new Map(), made = [];
    let last = 0;
    const answer = (method, tail, { body } = {}) => {
        const id = tail.split("/").at(-1), request = requests.get(id);
        if (tail === "/approval-requests" && method === "GET") return { status: 200, data: [...foreign, ...[...requests.values()].filter(({ status }) => status.state === "PENDING").map((approvalRequest) => ({ approvalRequest }))] };
        if (method === "PATCH" && request) return { status: 200, data: Object.assign(request, { status: { state: body.state } }) };
        if (tail.startsWith("/approval-requests")) {
            if (!accepts) return { status: 400, data: { code: 501 } };
            const made = { id: "request-" + ++last, status: { state: "PENDING" } };
            requests.set(made.id, made);
            return { status: 201, data: made };
        }
        return { status: 200, data: { timeentries: [], expenses: [] } };
    };
    const call = async (role, label, method, tail, options) => { rows.push({ role, label, method, tail, body: options?.body }); return answer(method, tail, options); };
    const make = async (kind, role, label, body) => { rows.push({ role, label, method: "POST", tail: kind, body }); made.push(body); return { id: kind + "-" + ++last, ...body }; };
    return { rows, undo, requests, made, run: { call, make, undo, users: people, roster: [], name: (label) => "zz-" + label, claim() {}, quiet: async (role, method, tail, options) => answer(method, tail, options) } };
}

test("the states of the approval periods withdraw each request, make zz- records only and need less than 15 seconds", async () => {
    for (const name of periodStates) for (const accepts of [true, false]) {
        const { rows, requests, made, run } = standIn(accepts), kit = await states[name].prepare(run), before = rows.length;
        await states[name].cases(run, kit);
        // A request took 0.36 s in live-approval-months.json: 69 rows in 24.6 s.
        assert.ok((rows.length - before) * 0.36 < 15, name + " sends " + (rows.length - before) + " requests");
        assert.deepEqual([...requests.values()].filter(({ status }) => status.state === "PENDING"), [], name);
        assert.ok(made.every((body) => [body.name, body.description, body.notes].some((text) => text?.startsWith("zz-"))), name);
        const labels = rows.map(({ label }) => label);
        assert.equal(new Set(labels.slice(before)).size, labels.length - before, name + " names two rows alike");
    }
});

test("the states of the approval periods stop while a request waits, because a change of the period withdraws it", async () => {
    for (const name of periodStates) await assert.rejects(states[name].prepare(standIn(true, [{ approvalRequest: { id: "somebody", status: { state: "PENDING" } } }]).run), /approval request is pending/, name);
});

test("the states of the approval periods wait for exactly their settings", () => {
    const settings = (time, expenses) => ({ approvalSettings: { approvalPeriod: time }, expenseApprovalSettings: { approvalPeriod: expenses } });
    const reached = (time, expenses) => periodStates.filter((name) => {
        const { missing, other } = compare(states[name], changesOf(settings("WEEKLY", "WEEKLY"), settings(time, expenses)));
        return !missing.length && !other.length;
    });
    assert.deepEqual([reached("MONTHLY", "WEEKLY"), reached("MONTHLY", "MONTHLY"), reached("WEEKLY", "MONTHLY")], [["monthly-more"], ["monthly-both"], []]);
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
    const folder = new URL("./", import.meta.url), lock = [".clockify-live", "settings.lock"].join("/");
    assert.deepEqual(readdirSync(folder).filter((file) => file.endsWith(".mjs") && readFileSync(new URL(file, folder), "utf8").includes(lock)), ["whole-reply-helpers.mjs"]);
});

test("a new maintainer can take the settings lock in an empty home folder, and nobody else can take it then", () => {
    const home = mkdtempSync(join(tmpdir(), "settings-lock-")), helpers = new URL("./whole-reply-helpers.mjs", import.meta.url).href;
    const take = (lock) => spawnSync(process.execPath, ["--input-type=module", "-e", `const { LOCK, takeLock } = await import(${JSON.stringify(helpers)}); try { takeLock(); } catch (error) { console.log(error.code); } console.log(LOCK);`],
        { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, ...(lock && { CLOCKIFY_SETTINGS_LOCK: lock }) } }).stdout.trim().split("\n");
    try {
        const [lock] = take();
        assert.ok(lock.startsWith(home) && existsSync(lock), lock);
        assert.deepEqual(take(), ["EEXIST", lock]);
        // Two people on one computer name one lock.
        const shared = join(home, "shared", "settings.lock");
        assert.deepEqual([take(shared), take(shared)], [[shared], ["EEXIST", shared]]);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
