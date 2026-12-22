import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { accepted, classify, compareReplies, effectFinder, fromBefore, groupOf, groupsOf, improved, keptBy, madeFields, main, problems, recordings, replayRecordings, summary, skipped, textsInOneState } from "./live-agreement.mjs";
import { splitOf } from "./split.mjs";

const id = number => String(number).padStart(24, "0");
const unbound = "<unbound ID>", older = "<unbound ID> from before the recording";
const request = (path, query = {}, body = null) => ({ method: "GET", path: "/workspaces/" + id(1) + path, query, body });
const listRow = more => ({ method: "GET", status: 200, request: request("/tags"), headers: { "last-page": "true" }, ...more });
/** The differences of two replies as text: the kind and the field. */
const compare = (recorded, twin, { action = "tags.list", row = listRow(), ...rest } = {}) =>
    compareReplies(recorded, twin, { action, row, ...rest }).map(({ kind, field }) => (kind + " " + field).trim());

test("each value counts, and a field is a path without numbers, IDs and dates", () => {
    const recorded = { id: id(5), hourlyRate: { amount: 50, currency: "USD" }, days: { "2026-01-05T00:00:00Z": 1 }, totals: { [id(7)]: 3 }, note: "" };
    assert.deepEqual(compare(recorded, structuredClone(recorded)), []);
    assert.deepEqual(compare(recorded, { ...recorded, hourlyRate: { amount: 60, currency: "USD" } }), ["value .hourlyRate.amount"]);
    assert.deepEqual(compare(recorded, { ...recorded, days: { "2026-01-05T00:00:00Z": 2 }, totals: { [id(7)]: 4 } }), ["value .days.*", "value .totals.*"]);
    assert.deepEqual(compare(recorded, { ...recorded, note: null }), ["value .note"]);
    assert.deepEqual(compare({ ...recorded, extra: 1 }, { ...recorded, other: 1 }), ["missing .extra", "extra .other"]);
    assert.deepEqual(compare([{ id: id(5), n: 1 }], [{ id: id(5), n: "1" }]), ["value [].n"]);
    assert.deepEqual(compare(null, {}), ["value"]);
});

test("the items of a list are paired by their ID, and another order is one difference", () => {
    const [a, b, c] = [5, 6, 7].map(number => ({ id: id(number), name: "zz-live-" + number, n: number }));
    assert.deepEqual(compare([a, b, c], [c, a, b]), ["order []"]);
    assert.deepEqual(compare([a, b], [b, { ...a, n: 0 }]), ["value [].n", "order []"]);
    assert.deepEqual(compare([a, b], [b]), ["missing []"]);
    assert.deepEqual(compare([a], [a, b, c]), ["extra []", "extra []"]);
    assert.deepEqual(compare([a], [{ ...a, id: id(9) }]), ["missing []", "extra []"], "Two IDs are two records, also with equal values.");
    const [order] = compareReplies([a, b], [b, a], { action: "tags.list", row: listRow() });
    assert.deepEqual([order.recorded, order.twin], [[a.id, b.id], [b.id, a.id]]);
});

test("items without an ID are paired with the item that differs least", () => {
    const day = (date, total, count = 1) => ({ date, total, count });
    assert.deepEqual(compare([day("2026-01-05", 10), day("2026-01-06", 20)], [day("2026-01-06", 20), day("2026-01-05", 10)]), ["order []"]);
    assert.deepEqual(compare([day("2026-01-05", 10), day("2026-01-06", 20)], [day("2026-01-05", 11), day("2026-01-06", 20)]), ["value [].total"]);
    // A balance has an ID that no other row names. Its policy and its person say which one it is.
    const balance = (policy, days) => ({ id: unbound, policyId: id(policy), userId: id(2), balance: days });
    assert.deepEqual(compare([balance(5, 1), balance(6, 2)], [balance(6, 1), balance(5, 1)]), ["value [].balance", "order []"]);
    assert.deepEqual(compare([balance(5, 1)], [balance(6, 1)]), ["missing []", "extra []"]);
    // The replay never bound this ID, so it says nothing about which record this is.
    assert.deepEqual(compare([{ id: unbound, policy: "a" }, { id: unbound, policy: "b" }], [{ id: unbound, policy: "b" }, { id: unbound, policy: "c" }]), ["value [].policy", "order []"]);
});

test("a list that Clockify gives in two orders, and a page of people, have no order", () => {
    assert.deepEqual(compare({ workingDays: ["MONDAY", "TUESDAY"] }, { workingDays: ["TUESDAY", "MONDAY"] }), []);
    assert.deepEqual(compare({ workingDays: ["MONDAY"] }, { workingDays: ["TUESDAY"] }), ["missing .workingDays[]", "extra .workingDays[]"]);
    assert.deepEqual(compare([{ features: ["ALERTS", "BREAKS"] }], [{ features: ["BREAKS", "ALERTS"] }], { action: "workspaces.list" }), []);
    // The people of a policy have an order. One request gave the members of a project two (live-project-amounts.json row 18, live-settings-rates.json row 30).
    assert.deepEqual(compare({ userIds: [id(2), id(3)] }, { userIds: [id(3), id(2)] }), ["order .userIds[]"]);
    const memberships = list => ({ memberships: list.map(n => ({ userId: id(n), membershipType: "PROJECT" })) });
    assert.deepEqual(compare(memberships([2, 3]), memberships([3, 2])), []);
    assert.deepEqual(compare({ tagIds: [id(2), id(3)] }, { tagIds: [id(3), id(2)] }), ["order .tagIds[]"]);
    const people = [{ id: id(2), email: "a" }, { id: id(3), email: "b" }];
    assert.deepEqual(compare(people, people.toReversed(), { action: "users.list" }), []);
    // The entities of a role have no order, and the people and days of an attendance report have one.
    const role = names => [{ id: id(2), email: "a", roles: [{ role: "TEAM_MANAGER", entities: names.map(number => ({ id: id(number) })) }] }];
    assert.deepEqual(compare(role([5, 6]), role([6, 5]), { action: "users.list" }), []);
    assert.deepEqual(compare({ visibleZeroFields: ["TAX", "DISCOUNT"] }, { visibleZeroFields: ["DISCOUNT", "TAX"] }), []);
    // One request gave the free days of an assignment in three orders (live-plan-forms.json rows 153, 155 and 157).
    const free = days => [{ id: id(2), excludeDays: days.map(day => ({ date: "2093-03-" + day + "T00:00:00Z", type: "WEEKEND" })) }];
    assert.deepEqual(compare(free([28, 29, 21, 22]), free([21, 22, 28, 29])), []);
    assert.deepEqual(compare(free([21, 22]), free([21, 28])), ["value [].excludeDays[].date"]);
    // The custom fields of an entry have an order in the entry itself, and none in the detailed report.
    const fields = (name, numbers) => ({ [name]: numbers.map(number => ({ customFieldId: id(number), value: null })) });
    assert.deepEqual(compare({ timeentries: [{ id: id(2), ...fields("customFields", [5, 6]) }] }, { timeentries: [{ id: id(2), ...fields("customFields", [6, 5]) }] }, { action: "reports.detailed" }), []);
    assert.deepEqual(compare(fields("customFieldValues", [5, 6]), fields("customFieldValues", [6, 5]), { action: "timeEntries.create" }), ["order .customFieldValues[]"]);
    const report = days => ({ entities: days.map(date => ({ date })) });
    assert.deepEqual(compare(report(["2026-01-05", "2026-01-06"]), report(["2026-01-06", "2026-01-05"]), { action: "reports.attendance" }), ["order .entities[]"]);
});

test("a person whom the recording does not name is in neither list", () => {
    assert.deepEqual(compare({ userIds: [id(2), unbound, unbound] }, { userIds: [id(2), unbound] }), []);
    assert.deepEqual(compare([{ id: id(2), email: "a" }, { id: unbound, email: "b" }], [{ id: id(2), email: "a" }], { action: "users.list" }), []);
    assert.deepEqual(compare([{ userId: unbound, total: 1 }], [], { action: "reports.attendance" }), []);
    assert.deepEqual(compare({ userIds: [id(2)] }, { userIds: [id(2), id(3)] }), ["extra .userIds[]"], "A named person counts.");
    assert.deepEqual(compare([{ id: unbound, name: "a" }], []), ["missing []"], "A record is no person.");
    assert.deepEqual(compare({ tagIds: [unbound] }, { tagIds: [] }), ["missing .tagIds[]"], "A lost tag counts.");
    assert.deepEqual(compare({ tagIds: [unbound] }, { tagIds: [unbound] }), []);
    // lag-people.json row 242: the recording names the webhook, and nowhere the person who made it.
    assert.deepEqual(compare([{ id: id(5), name: "a" }], [{ id: id(5), name: "a", userId: unbound }], { chosen: true }), []);
});

// For each rule: a place that it skips, and the nearest place that it must not skip, with the difference there.
const person = { id: id(2), email: "person-01@example.invalid", status: "ACTIVE" };
const page = (name, more) => ({ row: listRow({ headers: { "last-page": "false" }, request: request("/" + name, { page: "1", "page-size": "2" }), ...more }), others: true });
const tag = number => ({ id: id(number), n: number });
const cases = {
    "masked text": [
        [[{ name: "Person 04", billFrom: "(the workspace name)" }], [{ name: "Local member", billFrom: "Mock Workspace" }]],
        [{ name: "Person 04", billFrom: "The workspace" }, { name: null, billFrom: "Mock Workspace" }, {}, ["value .name", "value .billFrom"]]],
    // report-surface-attendance-expenses-shared.json row 131 has the time of the recorded ID, and the live recordings have 1 and 1000.
    "time of an ID": [
        [[{ id: { timestamp: 1, date: 1000 } }, { id: { timestamp: 1774036659, date: 1774036659000 } }], [{ id: { timestamp: 1766390000, date: 1766390000000 } }, { id: { timestamp: 0, date: 0 } }]],
        [{ id: { timestamp: 2, date: 2000 } }, { id: { timestamp: 3, date: 2000 } }, {}, ["value .id.timestamp"]]],
    "clock": [
        [[{ createdAt: "2026-12-22T07:41:46Z", approvalTime: "18:53:10" }, { approvalTime: "06:53:10 PM" }], [{ createdAt: "2026-12-22T07:41:45Z", approvalTime: "18:53:09" }, { approvalTime: "06:53:09 PM" }]],
        [{ createdAt: "2026-12-22T07:41:46Z", approvalTime: "06:53:10 PM", start: "2026-12-22T07:41:46Z" }, { createdAt: "2026-12-22T07:41:43Z", approvalTime: "06:53:10 AM", start: "2026-12-22T07:41:45Z" }, {},
            ["value .createdAt", "value .approvalTime", "value .start"]]],
    "colour that Clockify chose": [
        [{ color: "#8D6E63" }, { color: "#689F38" }],
        [{ color: "#8D6E63" }, { color: "#689F38" }, { sent: new Set(["#8D6E63"]) }, ["value .color"]]],
    "field that the recorder cut": [
        [[{ id: id(2), status: "ACTIVE" }], [person], { action: "users.list" }],
        [[{ id: id(2), email: person.email }], [person], { action: "users.list" }, ["extra [].status"]]],
    "custom field of another run": [
        [{ customFields: [] }, {}, { row: listRow({ foreignFields: 2 }) }],
        [{ customFields: [] }, {}, {}, ["missing .customFields"]]],
    "count with other records": [
        [{ count: 17, categories: [tag(5)] }, { count: 3, categories: [tag(5)] }, page("expenses/categories")],
        [{ count: 17, categories: [tag(5)] }, { count: 3, categories: [tag(5)] }, {}, ["value .count"]]],
    "total of a dropped record": [
        [{ dailyTotals: [] }, { dailyTotals: [{ date: "2026-01-05", total: 5 }] }, { row: listRow({ dropped: 2 }) }],
        [{ dailyTotals: [] }, { dailyTotals: [{ date: "2026-01-05", total: 5 }] }, {}, ["extra .dailyTotals[]"]]],
    "page with other records": [
        [[tag(5)], [tag(5), tag(6)], page("tags")],
        [[tag(5)], [tag(5), tag(6)], { others: true }, ["extra []"]]],
    "people found by a masked name": [
        [[person], [], { action: "users.list", row: listRow({ request: request("/users", { name: "a" }) }) }],
        [[person], [], { action: "users.list" }, ["missing []"]]],
    // live-settings-rates.json row 81: the recorder kept four members of the workspace, and the twin has more.
    "people that the recorder cut": [
        [[{ id: id(2), status: "ACTIVE" }], [{ id: id(2), status: "ACTIVE" }, { id: id(3), status: "ACTIVE" }], { action: "users.list" }],
        [[person], [person, { ...person, id: id(3) }], { action: "users.list" }, ["extra []"]]],
    // The probes that kept the fields that they asked about: a value that they kept counts.
    "field that an older probe left out": [
        [[{ id: id(5), n: 5 }], [{ ...tag(5), workspaceId: id(1) }], { chosen: true }],
        [[{ id: id(5), n: 5, note: "a" }], [{ ...tag(5), n: 6 }], { chosen: true }, ["value [].n", "missing [].note"]]],
    // lag-core.json row 51: the list has a client that the probe made before the first row. A record without such a proof counts.
    "record from before the recording": [
        [[{ id: older, n: 4 }, tag(5)], [tag(5)]],
        [[{ id: unbound, n: 4 }, tag(5)], [tag(5)], {}, ["missing []"]]],
    // report-surface-edges.json: an entry shows the values of all fields of the workspace.
    "custom field from before the recording": [
        [[{ id: id(5), values: [{ customFieldId: older, value: null }] }, { id: id(6), values: [{ customFieldId: older, value: null }] }], [{ id: id(5), values: [] }, { id: id(6) }]],
        [[{ id: id(5), values: [{ customFieldId: unbound, value: null }] }, { id: id(6), values: [] }], [{ id: id(5), values: [] }, { id: id(6) }], {}, ["missing [].values[]", "missing [].values"]]],
    "count with records from before the recording": [
        [{ total: 2, tags: [{ id: older, n: 4 }] }, { total: 1, tags: [{ id: unbound, n: 4 }] }],
        [{ total: 3, tags: [{ id: older, n: 4 }] }, { total: 1, tags: [{ id: unbound, n: 4 }] }, {}, ["value .total"]]],
    // lag-core.json: a read keeps the record that the write changed. When Clockify's list does not have it yet and the twin's has it, they differ.
    "record that an older probe left out": [
        [[tag(5)], [tag(5), tag(6)], { chosen: true, row: listRow({ probe: { id: id(5) } }) }],
        [[], [tag(5), tag(6)], { chosen: true, row: listRow({ probe: { id: id(5) } }) }, ["extra []"]]],
    "last digit of a sum": [
        [{ amount: 8841.708333333332 }, { amount: 8841.708333333334 }],
        [{ amount: 8841.708333333332, total: 5 }, { amount: 8841.7083333, total: 6 }, {}, ["value .amount", "value .total"]]],
    // input-limits.json keeps a long text as its length.
    "length of a long text": [
        [{ name: { length: 3 } }, { name: "abc" }],
        [{ name: { length: 3 } }, { name: "ab" }, {}, ["value .name"]]],
};

test("the value of a custom field is skipped only where the recorder left values out, and only for a field of another run", () => {
    // live-user-field-values.json row 21: the entry has values for seven older fields, and the recorder kept the values of its own fields only.
    const [made, older] = [id(26), id(23)], value = customFieldId => ({ customFieldId, value: null }), row = listRow({ foreignFields: 7 }), fields = new Set([made]);
    for (const key of ["customFieldValues", "customFields", "userCustomFields"]) {
        assert.deepEqual(compare({ [key]: [] }, { [key]: [value(older)] }, { row, fields }), [], key);
        assert.deepEqual(compare({ [key]: [value(made)] }, { [key]: [value(older), value(made)] }, { row, fields }), [], key);
        assert.deepEqual(compare({ [key]: [] }, { [key]: [value(older)] }, { fields }), ["extra ." + key + "[]"], key);
        assert.deepEqual(compare({ [key]: [] }, { [key]: [value(older), value(made)] }, { row, fields }), ["extra ." + key + "[]"], key);
        // Values have no ID of their own, so the gate pairs the two that are left.
        assert.deepEqual(compare({ [key]: [value(made)] }, { [key]: [value(older)] }, { row, fields }), ["value ." + key + "[].customFieldId"], key);
        assert.deepEqual(compare({ [key]: [value(made)] }, { [key]: [{ ...value(made), value: "Day" }] }, { row, fields }), ["value ." + key + "[].value"], key);
    }
});

const members = numbers => numbers.map(number => ({ userId: id(number), costRate: null }));

test("the custom fields of a recording are those that its rows make", () => {
    // live-user-field-values.json row 20 makes one field, and 31 rows leave out the values of others.
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-user-field-values.json", import.meta.url), "utf8"));
    assert.deepEqual([...madeFields(rows)], [rows[20].response.id]);
});

test("a record that the twin could not make is missing in the lists after it too", async () => {
    // lag-more-admin.json row 360 makes an invoice for a client that the probe made before the first row. Rows 374 and 380 show the invoice in two lists.
    const { rows } = await replayRecordings(["lag-more-admin.json"]), ruleOf = index => rows.find(row => row.index === index)?.rule;
    assert.deepEqual([360, 374, 380].map(ruleOf), ["record that the recording did not make", "record from before the recording", "record from before the recording"]);
});

test("the replay seeds a task, an entry and a client as Clockify shows them, sends the receipt that an answer shows, and finds the caller", async () => {
    // A task shows no workspace (row 23), and an entry names itself in its custom fields (rows 31 and 48). The reports from row 125 on list three receipts.
    // A client from the recording has the currency of the twin, so its entries have rates. A new webhook and a new shared report name their caller.
    const places = { "reads-role-admin-nulls.json": [23, 31, 48], "report-surface-attendance-expenses-shared.json": [122, 123, 124, 125], "probe-project-lists.json": [47, 48],
        "reads-nulls.json": [24], "reads-effect-e3-admin.json": [45, 89] };
    const { rows } = await replayRecordings(Object.keys(places));
    assert.deepEqual(rows.filter(({ recording, index }) => places[recording].includes(index)).map(({ recording, index }) => recording + " " + index), []);
});

test("the replay sends a bulk update as the person of its path, for an entry and a project that it knows only in part", async () => {
    // The probe kept four fields of the entry, without its person and its time, and no row shows the project. Clockify accepted each update, and row 8
    // reads an empty description after an update without one. Row 15 leaves out the billable flag: what the entry gets depends on the project.
    const { rows } = await replayRecordings(["omissions-gap2-admin.json", "omissions-gap2-member.json"]);
    assert.deepEqual(rows.filter(({ differences }) => differences).map(({ recording, index, twin }) => [recording, index, twin.status]), [["omissions-gap2-member.json", 15, 501]]);
});

test("each rule skips what the recorder or Clockify makes, and nothing beside it", () => {
    assert.deepEqual(Object.keys(cases), Object.keys(skipped));
    for (const [rule, [[recorded, twin, options], [nearRecorded, nearTwin, nearOptions, differences]]] of Object.entries(cases)) {
        const used = new Set();
        assert.deepEqual(compare(recorded, twin, { ...options, onSkip: name => used.add(name) }), [], rule);
        assert.deepEqual([...used], [rule]);
        assert.deepEqual(compare(nearRecorded, nearTwin, nearOptions), differences, rule + ", the nearest place");
    }
    const workspace = { id: id(1), memberships: members([2]) }, action = "workspaces.get";
    assert.deepEqual(compare(workspace, { ...workspace, memberships: members([2, 3]) }, { action }), []);
    assert.deepEqual(compare({ ...workspace, name: "zz-workspace" }, { ...workspace, name: "Mock", memberships: members([2, 3]) }, { action }), ["extra .memberships[]"]);
    assert.deepEqual(compare({ ...workspace, features: ["KIOSK"] }, { ...workspace, features: ["KIOSK", "TOIL"] }, { action }), ["extra .features[]"], "A feature is no person.");
});

test("the members of a workspace are cut when only callers are among them, also in a record with its name", () => {
    // The recorder kept the four callers in live-settings-overtime.json row 51. live-roles.json row 4 has all ten people of this workspace.
    const workspace = numbers => ({ id: id(1), name: "zz-workspace", memberships: members(numbers) }), options = { action: "workspaces.get", callers: [id(2), id(3)] };
    assert.deepEqual(compare(workspace([2, 3]), workspace([2, 3, 4]), options), []);
    assert.deepEqual(compare(workspace([2]), workspace([2, 3, 4]), options), ["extra .memberships[]"], "The recorder keeps each caller, so Clockify did not show this one.");
    assert.deepEqual(compare(workspace([2, 3]), workspace([2, 4]), options), ["missing .memberships[]"]);
    assert.deepEqual(compare(workspace([2, 5]), workspace([2, 4, 5]), options), ["extra .memberships[]"], "With somebody else in it, the list is whole.");
    assert.deepEqual(compare(workspace([]), workspace([4]), options), ["extra .memberships[]"], "An empty list is an answer of Clockify.");
    assert.deepEqual(compare(workspace([2]), workspace([2, 4]), { ...options, action: "projects.get" }), ["extra .memberships[]"], "The recorder keeps the members of a project.");
});

test("on a whole page the twin counts the records that the recording made", () => {
    // live-whole-lists.json row 32: Clockify counts 17 categories, and 3 of them are of the recording.
    const recorded = { count: 17, categories: [tag(5), tag(6), tag(7)] }, options = { row: listRow({ dropped: 14 }), others: true };
    assert.deepEqual(compare(recorded, { ...recorded, count: 3 }, options), []);
    assert.deepEqual(compare(recorded, { ...recorded, count: 4 }, options), ["value .count"]);
});

const scored = { status: true, code: true, message: true };
const reply = (body, more) => ({ status: 200, body, recordedIds: new Map(), ...more });

test("a row is equal, different, unanswered or not scored", () => {
    const judge = (row, answer, more = {}) => classify({ action: "tags.list", row: listRow(row), reply: answer, same: scored, sent: new Set(), others: false, ...more });
    assert.deepEqual(judge({ response: [tag(5)] }, reply([{ id: "e9".padEnd(24, "0"), n: 5 }], { recordedIds: new Map([["e9".padEnd(24, "0"), id(5)]]) })), { class: "equal" });
    assert.deepEqual(judge({ response: { n: 1 } }, reply({ n: 2 })), { class: "different", differences: [{ kind: "value", field: ".n", recorded: 1, twin: 2 }] });
    assert.deepEqual(judge({ response: [] }, reply({ code: "emulator_unknown", parameter: "body.userGroups" }, { status: 501 }), { same: { ...scored, status: false } }),
        { class: "unanswered", differences: [{ kind: "unanswered", field: "body.userGroups" }] });
    assert.deepEqual(judge({ response: [] }, reply([]), { unnamed: true }), { class: "not scored", rule: "record that the recording did not make" });
    assert.deepEqual(judge({ response: [] }, reply([]), { lacked: true }), { class: "not scored", rule: "key without the role of its label" });
    assert.deepEqual(judge({ response: [person] }, reply([], { learned: true })), { class: "not scored", rule: "state from before the recording" });
    assert.deepEqual(judge({ response: null, download: { bytes: 70 } }, reply("PNG")), { class: "not scored", rule: "download without its body" });
});

test("an older recording is compared by what its probe kept of the reply", () => {
    const judge = (row, answer, kept) => classify({ action: "tags.list", row: listRow(row), reply: answer, same: scored, sent: new Set(), others: false, kept });
    const notScored = rule => ({ class: "not scored", rule }), recordedIds = new Map([5, 6, 7].map(number => [id(number), id(number)])), list = reply([tag(5), tag(6)], { recordedIds });
    // effects-*.json: "The workers recorded the path template, not the concrete path."
    assert.deepEqual(judge({ request: request("/tags/{tagId}"), response: tag(5) }, reply({ code: 501 }, { status: 400 }), "chosen"), notScored("path without its IDs"));
    // A live recording has each path as it was sent.
    assert.equal(judge({ request: request("/tags/undefined"), response: tag(5) }, reply({ code: 501 }, { status: 400 })).class, "different");
    // A hash, a count or the first ID in place of the reply, and no body at all.
    for (const response of [{ hash: "58e3326c6c35aab4" }, { count: 50, firstId: id(5) }, { count: 1, ids: [id(5)] }]) assert.deepEqual(judge({ response }, list, "whole"), notScored("summary of the reply"));
    assert.deepEqual(judge({ response: null }, list, "whole"), notScored("reply without its body"));
    assert.deepEqual(judge({ response: {} }, list, "chosen"), notScored("reply without its body"));
    assert.deepEqual(judge({ response: null }, reply(null), "whole"), { class: "equal" });
    // One record of the list, and the list without the object around it.
    assert.deepEqual(judge({ response: tag(6) }, list, "chosen"), { class: "equal" });
    assert.deepEqual(judge({ response: { ...tag(6), n: 7 } }, list, "chosen").differences, [{ kind: "value", field: "[].n", recorded: 7, twin: 6 }]);
    for (const response of [tag(6), [tag(6)]]) assert.deepEqual(judge({ response }, reply({ count: 2, categories: list.body }, { recordedIds }), "chosen"), { class: "equal" });
    assert.deepEqual(judge({ response: tag(7) }, list, "chosen").differences.map(({ kind }) => kind), ["missing"]);
    // reports.json lists the keys of the reply. admin-domain-reads.json keeps the first rows of a list and its count.
    assert.deepEqual(judge({ response: { keys: ["n"], n: 5 } }, reply({ n: 5 }), "whole"), { class: "equal" });
    assert.deepEqual(judge({ count: 2, response: [tag(5)] }, list, "whole"), { class: "equal" });
    // A whole reply counts in full, and a live recording is never reduced.
    assert.deepEqual(judge({ response: [tag(5)] }, list, "whole").differences.map(({ kind }) => kind), ["extra"]);
    assert.equal(judge({ response: null }, list).class, "different");
});

test("an older request that the replay cannot send as Clockify got it is not scored", () => {
    const judge = (row, answer, kept) => classify({ action: "timeEntries.create", row: listRow(row), reply: answer, sent: new Set(), others: false, kept,
        same: { status: row.status === answer.status, code: true, message: true } });
    const refused = more => reply({ code: 501, message: "No" }, { status: 400, ...more }), accepted = { status: 200, response: [] };
    // lag-entries.json row 2 changes an entry that no row shows, and Clockify accepts it.
    assert.deepEqual(judge(accepted, refused({ unshown: true }), "chosen"), { class: "not scored", rule: "record that the recording did not make" });
    // A refusal of Clockify does not tell whether the record was there.
    assert.equal(judge({ status: 403, response: { code: 501, message: "Access Denied" } }, refused({ unshown: true }), "chosen").class, "different");
    // reads-effect-e1-admin.json row 24 has "redacted" in place of a name, and the twin has a category with that name already.
    for (const sent of [request("/tags", {}, { name: "redacted" }), request("/tags", { "time-entry-ids": "redacted" })]) {
        assert.deepEqual(judge({ ...accepted, request: sent }, refused(), "whole"), { class: "not scored", rule: "request with a masked text" });
        assert.deepEqual(judge({ ...accepted, request: sent }, reply([]), "whole"), { class: "equal" });
    }
    // A live recording shows each record, and its recorder masks nothing in a request.
    assert.equal(judge(accepted, refused({ unshown: true })).class, "different");
    assert.equal(judge({ ...accepted, request: request("/tags", {}, { name: "redacted" }) }, refused()).class, "different");
});

test("a record is from before the recording when a reply shows it before the first write, or when a request names it and no row made it", () => {
    const row = (method, path, response, body = null, status = 200) => ({ method, path: "", status, request: { path: "/workspaces/" + id(1) + path, query: {}, body }, response });
    const since = fromBefore([
        row("GET", "/tags", [{ id: id(5), name: "old" }]),
        row("POST", "/tags", { id: id(6), name: "new" }, { name: "new" }, 201),
        row("GET", "/tags", [{ id: id(5) }, { id: id(6) }, { id: id(7) }]),
        row("PUT", "/clients/" + id(8), { id: id(8) }, { name: "changed" }),
        row("PUT", "/tags/" + id(6), { id: id(6) }, { name: "changed" }),
        row("GET", "/clients/" + id(9), { code: 501 }, null, 400)]);
    // Row 2 shows a record after a write. A write can make a second record, such as the entry of a day off, so this proves nothing.
    assert.deepEqual([5, 6, 7, 8, 9].map(number => since.get(id(number))), [0, undefined, undefined, 3, 5]);
});

test("what the workspace had before is no difference in an older recording", () => {
    const field = (number, value) => ({ customFieldId: id(number), value }), recordedIds = new Map([[id(5), id(5)], [id(21), id(21)]]);
    const judge = (response, answer, more) => classify({ action: "tags.list", row: listRow({ response }), reply: reply(answer, { recordedIds }), same: scored, sent: new Set(), others: false,
        kept: "whole", fields: new Set([id(21), id(22)]), isOld: one => one === id(8), ...more });
    const before = { class: "not scored", rule: "record from before the recording" };
    // The list has a record that a row before it names. The count has that record too.
    assert.deepEqual(judge([tag(8), tag(5)], [tag(5)]), before);
    assert.deepEqual(judge({ count: 2, tags: [tag(8), tag(5)] }, { count: 1, tags: [tag(5)] }), before);
    assert.deepEqual(judge([tag(8), tag(5)], [{ ...tag(5), n: 6 }]).differences.map(({ kind, field: at }) => [kind, at]), [["value", "[].n"]]);
    // A record that the twin has of its own is that record, such as the currency of the workspace, and it is no record of the recording.
    assert.deepEqual(judge([tag(8)], [{ ...tag(8), id: "e9".padEnd(24, "0") }]), { class: "equal" });
    assert.deepEqual(judge([tag(8)], [{ ...tag(8), id: id(5) }]).differences.map(({ kind }) => kind), ["extra"]);
    // A record that the recording could have made itself stays a difference, and so does each one in a live recording.
    assert.deepEqual(judge([tag(9), tag(5)], [tag(5)]).differences.map(({ kind }) => kind), ["missing"]);
    assert.deepEqual(judge([tag(8), tag(5)], [tag(5)], { kept: undefined }).differences.map(({ kind }) => kind), ["missing"]);
    // The replay seeds an entry with the tags that the recording shows, and tag 8 is from before (reads-role-member-nulls.json row 29).
    assert.deepEqual(judge({ ...tag(5), tagIds: [id(8)] }, { ...tag(5), tagIds: [id(8)] }), { class: "equal" });
    assert.deepEqual(judge({ ...tag(5), tagIds: [id(8)] }, { ...tag(5), tagIds: [] }).differences.map(({ kind, field: at }) => [kind, at]), [["missing", ".tagIds[]"]]);
    // The value of a field that no row makes. Field 22 is made by a row of the recording, so the twin must show its value.
    const entry = (...values) => ({ ...tag(5), customFieldValues: values });
    assert.deepEqual(judge(entry(field(20, null), field(21, "a")), entry(field(21, "a"))), { class: "equal" });
    assert.deepEqual(judge(entry(field(22, "a"), field(21, "a")), entry(field(21, "a"))).differences.map(({ kind, field: at }) => [kind, at]), [["missing", ".customFieldValues[]"]]);
});

test("a list of invoices or expenses says how many records of others the probe left out", () => {
    // money-lists.json row 34: "total" is 16, the list has two invoices of the recording, and `others` is 14.
    const judge = answer => classify({ action: "invoices.filter", row: listRow({ others: 14, response: { total: 16, invoices: [tag(5), tag(6)] } }), same: scored, sent: new Set(), others: true, kept: "whole",
        reply: reply(answer, { recordedIds: new Map([5, 6].map(number => [id(number), id(number)])) }) });
    assert.deepEqual(judge({ total: 2, invoices: [tag(5), tag(6)] }), { class: "equal" });
    assert.deepEqual(judge({ total: 3, invoices: [tag(5), tag(6)] }).differences, [{ kind: "value", field: ".total", recorded: 2, twin: 3 }]);
    // Row 28 shows 3 of 4 invoices, and none was left out. In row 77 the page of five has five invoices of others, and there are more pages.
    const page = (own, response, answer) => classify({ action: "invoices.list", row: listRow({ ...own, response }), same: scored, sent: new Set(), others: true, kept: "whole",
        reply: reply(answer, { recordedIds: new Map([[id(5), id(5)]]) }) });
    assert.deepEqual(page({}, { total: 4, invoices: [tag(5)] }, { total: 4, invoices: [tag(5)] }), { class: "equal" });
    assert.deepEqual(page({ others: 5 }, { total: 18, invoices: [] }, { total: 4, invoices: [tag(5)] }), { class: "not scored", rule: "page with other records" });
});

test("the probe of the entry rules kept some fields of each record, and every record", () => {
    const judge = (response, answer) => classify({ action: "timeEntries.listForUser", row: listRow({ response }), same: scored, sent: new Set(), others: false, kept: "fields",
        reply: reply(answer, { recordedIds: new Map([5, 6].map(number => [id(number), id(number)])) }) });
    assert.deepEqual(judge([tag(5)], [{ ...tag(5), kioskId: null }]), { class: "equal" });
    assert.deepEqual(judge([{ ...tag(5), isLocked: true }], [tag(5)]).differences.map(({ kind, field }) => [kind, field]), [["missing", "[].isLocked"]]);
    assert.deepEqual(judge([tag(5)], [tag(5), tag(6)]).differences.map(({ kind }) => kind), ["extra"]);
});

test("the producer of a recording tells what it kept", () => {
    const kept = (name, producer) => keptBy(name, { producer: "scripts/live/" + producer });
    assert.equal(kept("live-tags.json", "whole-reply-probe.mjs"), undefined);
    assert.equal(kept("money-lists.json", "money-probe.mjs lists"), "whole");
    assert.equal(kept("reads-nulls.json", "reads-probe.mjs"), "whole");
    for (const producer of ["lag-probe.mjs", "repeat-probe.mjs", "report-measure-probe.mjs"]) assert.equal(kept("lag-core.json", producer), "chosen");
    assert.equal(kept("entry-rules-2026-12-22.json", "entry-rules-probe.mjs"), "fields");
});

test("a refusal counts by its status, its code and its text", () => {
    const refused = { status: 403, response: { message: "Access Denied", code: 501 } };
    const judge = (answer, same) => classify({ action: "tasks.update", row: listRow(refused), reply: answer, same: { ...scored, ...same } });
    assert.deepEqual(judge(reply(refused.response, { status: 403 })), { class: "equal" });
    assert.deepEqual(judge(reply({ id: id(5) }), { status: false }), { class: "different", differences: [{ kind: "status", recorded: 403, twin: 200 }] });
    assert.deepEqual(judge(reply({ message: "No", code: 4030 }, { status: 403 }), { code: false, message: false }), { class: "different", differences: [
        { kind: "code", recorded: 501, twin: 4030 }, { kind: "message", recorded: "Access Denied", twin: "No" }] });
});

// live-missing-fields.json rows 2, 12, 22 and 32 send one request: Clockify names the end, the start, the end and the start.
test("a plan without a start and an end is refused with either name", () => {
    const text = name => "You entered invalid value for field : [" + name + "]. Values that represent [" + name + "] can't be null and can't be empty.";
    const judge = (body, action = "scheduling.updateRecurring", query = {}) => classify({ action, same: { ...scored, message: false }, reply: reply({ code: 501, message: text("start") }, { status: 400 }),
        row: listRow({ status: 400, request: request("/scheduling/assignments/series/" + id(5), query, body), response: { code: 501, message: text("end") } }) }).class;
    assert.equal(judge({}), "equal");
    assert.equal(judge(null), "equal");
    assert.equal(judge({ start: null, end: "" }), "equal");
    assert.equal(judge({ start: "2098-06-01T00:00:00Z" }), "different");
    assert.equal(judge({ period: { start: "2098-06-01T00:00:00Z" } }), "different");
    assert.equal(judge(null, "scheduling.updateRecurring", { end: "2098-06-01T00:00:00Z" }), "different");
    assert.equal(judge({}, "timeEntries.update"), "different", "Clockify names the start of an entry each time (live-entry-replacements.json rows 56 and 115).");
});

test("a page with the records of others is not scored, but its own records are compared", () => {
    const { row, others } = page("tags"), judge = body => classify({ action: "tags.list", row: { ...row, response: [tag(5)] }, reply: reply(body, { recordedIds: new Map([[id(5), id(5)], [id(6), id(6)]]) }), same: scored, sent: new Set(), others });
    assert.deepEqual(judge([tag(6)]), { class: "not scored", rule: "page with other records" });
    assert.deepEqual(judge([tag(5)]), { class: "equal" });
    assert.equal(judge([{ ...tag(5), n: 0 }, tag(6)]).class, "different");
});

test("a group has the operation, the kind and the field, and a refusal both answers without IDs and names", () => {
    assert.deepEqual(groupOf("tags.list", { kind: "value", field: "[].name", recorded: "a", twin: "b" }), { action: "tags.list", kind: "value", field: "[].name" });
    assert.deepEqual(groupOf("tags.get", { kind: "unanswered" }), { action: "tags.get", kind: "unanswered", field: "" });
    assert.deepEqual(groupOf("tags.create", { kind: "message", recorded: "zz-live-mxy-tag already exists for " + id(5), twin: undefined }),
        { action: "tags.create", kind: "message", recorded: "* already exists for *", twin: null });
});

test("a row that shows a record of an untaken write is an effect of it", () => {
    const effectOf = effectFinder([id(1), id(2)]);
    const send = (index, action, method, path, status, twinStatus, response = null) =>
        effectOf({ index, action, row: { method, status, request: { method, path: "/workspaces/" + id(1) + path }, response }, reply: { status: twinStatus, body: null, recordedIds: new Map() } });
    assert.equal(send(0, "tags.list", "GET", "/tags", 200, 501), undefined);
    assert.equal(send(1, "tasks.update", "PUT", "/projects/" + id(5) + "/tasks/" + id(6), 403, 200), undefined);
    assert.equal(send(2, "tasks.get", "GET", "/projects/" + id(5) + "/tasks/" + id(6), 200, 200), 1);
    assert.equal(send(3, "projects.list", "GET", "/projects", 200, 200, [{ id: id(5), userId: id(2) }]), 1);
    assert.equal(send(4, "projects.get", "GET", "/projects/" + id(9), 200, 200, { id: id(9), userId: id(2) }), undefined, "It shares the caller only.");
    assert.equal(send(5, "users.filterWorkspaceUsers", "POST", "/users/info", 200, 501, [{ id: id(7) }]), undefined);
    assert.equal(send(6, "users.list", "GET", "/users", 200, 200, [{ id: id(7) }]), undefined, "A search changes nothing.");
});

// ---- The state file ----

const wrong = (index, more = {}) => ({ recording: "live-a.json", index, role: "member", case: "task.update", action: "tasks.update", method: "PUT", request: request("/projects/" + id(5) + "/tasks/" + id(6), {}, { name: "b" }),
    class: "different", differences: [{ kind: "status", recorded: 403, twin: 200 }], heldOut: false, recorded: { status: 403, body: { message: "Access Denied", code: 501 } }, twin: { status: 200, body: { id: id(6), name: "b" } }, ...more });
const value = (index, field = ".name", more = {}) => wrong(index, { differences: [{ kind: "value", field, recorded: "a", twin: "b" }], recorded: { status: 200, body: { name: "a" } }, ...more });
const count = (equal, wrongRows, more = {}) => ({ equal, unanswered: 0, different: wrongRows.length, notScored: 0, wrong: wrongRows, ...more });
const statusMatch = { action: "tasks.update", kind: "status", recorded: 403, twin: 200 }, valueMatch = { action: "tasks.update", kind: "value", field: ".name" };
const entry = (match, index, number = 1) => ({ match, count: number, evidence: "spec/evidence/recordings/live-a.json#rows/" + index, reason: "Clockify answers at random: rows 3 and 4." });
const state = (counts, ...groups) => ({ schemaVersion: 1, unexplained: 0, recordings: { "live-a.json": counts }, groups, reasons: [] });
const result = (counts, ...rows) => ({ counts: { "live-a.json": counts }, rows });

test("a 501 in place of a wrong answer is no loss, and a wrong answer in place of a 501 is one", () => {
    const old = more => ({ schemaVersion: 1, unexplained: 1, recordings: { "write-errors-a.json": count(8, [3, 4], more) }, groups: [], reasons: [] });
    const replay = more => ({ counts: { "write-errors-a.json": count(8, [3, 4], more) }, rows: [3, 4].map(index => wrong(index, { recording: "write-errors-a.json" })) });
    const [both, one] = [{ different: 2, unanswered: 0 }, { different: 1, unanswered: 1 }];
    assert.deepEqual(problems(old(both), replay(one)), []);
    assert.match(summary(old(both), replay(one)), /\n1 more rows than spec\/evidence\/live-agreement\.json says get a 501\./, "The output counts them.");
    assert.doesNotMatch(summary(old(one), replay(one)), /more rows than/);
    assert.deepEqual(improved(old(both), replay(one)).recordings["write-errors-a.json"], count(8, [3, 4], one), "--write takes the 501 over.");
    assert.match(problems(old(one), replay(both)).join(), /write-errors-a\.json got worse: equal 8, unanswered 0 \(was 1\), different 2 \(was 1\)/);
    assert.deepEqual(improved(old(one), replay(both)).recordings["write-errors-a.json"], count(8, [3, 4], one), "--write keeps the better counts.");
    const lost = { counts: { "write-errors-a.json": count(7, [3, 4, 5], one) }, rows: [3, 4, 5].map(index => wrong(index, { recording: "write-errors-a.json", class: "unanswered", differences: [{ kind: "unanswered", field: "body.name" }] })) };
    lost.counts["write-errors-a.json"].unanswered = 2;
    assert.match(problems(old(one), lost).join(), /got worse: equal 7 \(was 8\), unanswered 2 \(was 1\), different 1, notScored 0\.\n  write-errors-a\.json row 5/, "A right answer that becomes a 501 is a loss.");
});

test("the check passes when each count holds and each group has a reason", () => {
    assert.deepEqual(problems(state(count(9, [3]), entry(statusMatch, 3)), result(count(9, [3]), wrong(3))), []);
    assert.deepEqual(problems(state(count(8, [3, 4]), entry(statusMatch, 3, 2)), result(count(9, [3]), wrong(3))), [], "A better answer is no problem.");
    const fields = { ...valueMatch, field: [".name", ".note"] };
    assert.deepEqual(problems(state(count(8, [3, 4]), entry(fields, 3, 2)), result(count(8, [3, 4]), value(3), value(4, ".note"))), [], "One reason can cover several fields.");
});

test("a row that got worse fails with its recording, its request and both answers", () => {
    const [text, ...rest] = problems(state(count(9, [3]), entry(statusMatch, 3, 2)), result(count(8, [3, 7]), wrong(3), wrong(7)));
    assert.deepEqual(rest, []);
    assert.equal(text, "live-a.json got worse: equal 8 (was 9), unanswered 0, different 2 (was 1), notScored 0.\n" +
        "  live-a.json row 7 (member, task.update): tasks.update, status\n" +
        "    request:  PUT /workspaces/" + id(1) + "/projects/" + id(5) + "/tasks/" + id(6) + " {\"name\":\"b\"}\n" +
        "    Clockify: 403 {\"message\":\"Access Denied\",\"code\":501}\n" +
        "    twin:     200 {\"id\":\"" + id(6) + "\",\"name\":\"b\"}");
    // One row got better and another one worse: the counts are the same.
    assert.match(problems(state(count(9, [3]), entry(statusMatch, 3)), result(count(9, [7]), wrong(7)))[0], /^live-a\.json got worse: equal 9, .*\n {2}live-a\.json row 7 /);
    // A 501 that became a wrong answer.
    assert.match(problems(state(count(9, [3], { unanswered: 1, different: 0 }), entry(statusMatch, 3)), result(count(9, [3]), wrong(3)))[0], /^live-a\.json got worse: .*unanswered 0 \(was 1\), different 1 \(was 0\).*\n {2}live-a\.json row 3 /);
    // An equal row that is not scored any more.
    const lost = { ...wrong(7), class: "not scored", differences: undefined, rule: "record that the recording did not make" };
    assert.match(problems(state(count(9, [])), result(count(8, [], { notScored: 1 }), lost))[0], /row 7 \(member, task\.update\): tasks\.update is not scored: record that the recording did not make$/);
});

test("a value shows the field and its two values", () => {
    const [text] = problems(state(count(9, [])), result(count(8, [7]), value(7)));
    assert.match(text, /tasks\.update, value at \.name\n.*\n {4}Clockify: 403 "a"\n {4}twin: {5}200 "b"$|tasks\.update, value at \.name\n.*\n {4}Clockify: 200 "a"\n {4}twin: {5}200 "b"$/);
});

test("a group without a reason, a reason without a row and a new recording fail", () => {
    const [text, ...rest] = problems(state(count(9, [3])), result(count(9, [3]), wrong(3)));
    assert.deepEqual(rest, []);
    assert.match(text, /^1 row differs without a reason in spec\/evidence\/live-agreement\.json\.\n {2}live-a\.json row 3 /);
    const pasted = JSON.parse(text.split("\n").at(-1));
    assert.deepEqual(pasted, { match: statusMatch, evidence: "spec/evidence/recordings/live-a.json#rows/3", reason: "" });
    assert.match(problems(state(count(9, [3]), { ...pasted, count: 1 }), result(count(9, [3]), wrong(3)))[0], /has no text\.$/);
    assert.match(problems(state(count(9, [3]), { ...pasted, reason: "Because." }), result(count(9, [3]), wrong(3)))[0], /has no count\. Run: .*--write$/);
    assert.match(problems(state(count(9, []), entry(statusMatch, 3)), result(count(9, [])))[0], /has no row any more\. Run: .*--write$/);
    assert.match(problems(state(count(9, [3, 4]), entry(statusMatch, 3)), result(count(9, [3, 4]), wrong(3), wrong(4)))[0], /has 2 rows, and its count is 1\.\n {2}live-a\.json row 4 /);
    assert.match(problems(state(count(9, [3]), entry(statusMatch, 9)), result(count(9, [3]), wrong(3)))[0], /live-a\.json#rows\/9, and that row is not in the group/);
    assert.match(problems(state(count(9, [3]), entry({ ...valueMatch, field: [".name", ".note"] }, 3)), result(count(9, [3]), value(3)))[0], /names the field \.note, and no row differs there any more/);
    assert.match(problems({ recordings: {}, groups: [] }, result(count(9, [])))[0], /^live-a\.json is not in .*--accept live-a\.json$/);
    assert.match(problems(state(count(9, [])), { counts: {}, rows: [] })[0], /^live-a\.json is in .* and not in /);
    assert.deepEqual(problems(state(count(9, []), entry(statusMatch, 3)), result(count(9, [])), false), [], "One recording alone does not show that a reason has no row.");
});

test("an older recording may keep its differences, and the number without a reason never grows", () => {
    const old = (name, more) => wrong(3, { recording: name, ...more }), names = ["lag-core.json", "reads-nulls.json"];
    const both = { counts: { [names[0]]: count(9, [3]), [names[1]]: count(5, [3]) }, rows: names.map(name => old(name)) };
    const before = (unexplained, ...reasons) => ({ schemaVersion: 1, unexplained, recordings: both.counts, groups: [], reasons });
    const lag = { recordings: [names[0]], reason: "Clockify shows a write in its lists only later: rows 11 and 13 are one request." };
    assert.deepEqual(problems(before(2), both), []);
    assert.deepEqual(problems(before(1, lag), both), []);
    assert.match(problems(before(1), both)[0], /^2 older recordings have differences that nobody has explained, and .* allows 1: lag-core\.json, reads-nulls\.json\./);
    // A row that got worse fails as in a live recording, but it asks for no reason of its group.
    const worse = { counts: { ...both.counts, [names[0]]: count(8, [3, 7]) }, rows: [...both.rows, wrong(7, { recording: names[0] })] };
    const found = problems(before(2), worse);
    assert.equal(found.length, 1);
    assert.match(found[0], /^lag-core\.json got worse: equal 8 \(was 9\).*\n {2}lag-core\.json row 7 /);
    // Nobody reads a held-out recording, so nobody explains it.
    assert.equal(splitOf("write-errors-config.json"), "held-out");
    assert.deepEqual(problems({ ...before(0), recordings: { "write-errors-config.json": count(9, [3]) } }, { counts: { "write-errors-config.json": count(9, [3]) }, rows: [old("write-errors-config.json", { heldOut: true })] }), []);
    // A reason needs a text and a wrong row.
    assert.match(problems(before(1, { ...lag, reason: " " }), both)[0], /^The reason for lag-core\.json has no text\.$/);
    const repaired = { counts: { ...both.counts, [names[0]]: count(10, []) }, rows: both.rows.slice(1) };
    assert.match(problems(before(1, lag), repaired)[0], /^The reason for lag-core\.json has no row any more\. Run: .*--write$/);
    assert.deepEqual(problems(before(1, lag), repaired, false), []);
    // --write lowers the number and drops the reason. It never raises the number.
    const { unexplained, reasons } = improved(before(2, { ...lag, recordings: names }), repaired);
    assert.deepEqual([unexplained, reasons], [0, [{ ...lag, recordings: [names[1]] }]]);
    assert.deepEqual(improved(before(1, lag), repaired).reasons, []);
    // The role table reads the role that a key lacked, so that reason stays without a wrong row.
    const label = { ...lag, lacked: "project_manager" };
    assert.deepEqual(problems(before(1, label), repaired), []);
    assert.deepEqual(improved(before(1, label), repaired).reasons, [label]);
    assert.equal(improved(before(1), both).unexplained, 1);
    assert.equal(improved({ ...before(1), unexplained: undefined }, both).unexplained, 2);
});

test("groups with the same rows have one cause, and the check asks for one reason", () => {
    const both = [3, 4].map(index => value(index, ".name", { differences: [".name", ".note"].map(field => ({ kind: "value", field, recorded: "a", twin: "b" })) }));
    const found = problems(state(count(8, [3, 4, 5])), result(count(8, [3, 4, 5]), ...both, value(5, ".color")));
    assert.deepEqual(found.map(text => JSON.parse(text.split("\n").at(-1)).match), [{ ...valueMatch, field: [".name", ".note"] }, { ...valueMatch, field: ".color" }]);
    assert.match(found[0], /^2 rows differ .*\n {2}live-a\.json row 3 .*, value at \.name, \.note\n/);
});

test("a text is right when Clockify gave it for the same request in the same state", () => {
    // live-two-wrong-values.json rows 12 to 68 are one submission, eight times, with three texts. A write between two requests can be the cause of
    // another text, so it begins a new state. A report is a POST that writes nothing.
    const refused = (message, more) => ({ role: "member", method: "POST", status: 400, request: request("/approval-requests", {}, { type: "ZZ" }), response: { code: 501, message }, ...more });
    const done = path => ({ role: "member", method: "POST", status: 200, request: request(path), response: { id: id(5) } });
    const rows = [refused("a"), refused("b"), done("/reports/detailed"), refused("a"), done("/tags"), refused("c"), refused("d", { role: "owner" }), refused("e", { status: 403 }),
        refused("f", { response: { code: 1001, message: "f" } }), refused("g", { request: request("/approval-requests", {}, { type: "YY" }) })];
    assert.deepEqual(textsInOneState(rows).map(texts => texts && [...texts].join()), ["a,b", "a,b", undefined, "a,b", undefined, "c", "d", "e", "f", "g"]);

    const judge = (message, same) => classify({ action: "approvals.submit", row: rows[0], reply: { status: 400, body: { code: 501, message } }, same: { status: true, code: true, message: false, ...same }, texts: new Set(["a", "b"]) });
    assert.equal(judge("b").class, "equal");
    assert.deepEqual(judge("c").differences, [{ kind: "message", recorded: "a", twin: "c" }]);
    assert.deepEqual(judge("b", { code: false }).differences.map(({ kind }) => kind), ["code"]);
});

test("a held-out recording needs no reason, but it counts", () => {
    const rows = [value(5, ".name", { follows: 3 }), wrong(6, { heldOut: true })];
    assert.deepEqual(groupsOf(rows).map(({ match }) => match), [valueMatch]);
    assert.deepEqual(problems(state(count(8, [5, 6]), entry(valueMatch, 5)), result(count(8, [5, 6]), ...rows)), []);
    const [text] = problems(state(count(9, [5])), result(count(8, [5, 6]), ...rows));
    assert.match(text, /row 6 .*\n.*\n {4}Clockify: not shown, because the recording is held out/);
    assert.match(problems(state(count(9, [6])), result(count(8, [5, 6]), ...rows))[0], /value at \.name, after the write in row 3\n/);
});

test("a wrong row needs a reason also after an untaken write", () => {
    // live-more-time-forms.json: the twin had no answer to row 12, which names a project. It took rows 275 to 278, changes of that project that Clockify refuses.
    const after = { follows: 12 }, noAnswer = value(279, "body.start", { ...after, class: "unanswered", differences: [{ kind: "unanswered", field: "body.start" }] });
    const rows = [wrong(275, after), wrong(276, after), noAnswer, value(280, ".name", after)], counts = count(8, [275, 276, 279, 280]);
    assert.deepEqual(groupsOf(rows).map(({ match, rows: own }) => [match.kind, own.map(({ index }) => index)]), [["status", [275, 276]], ["unanswered", [279]], ["value", [280]]]);
    const found = problems(state(counts), result(counts, ...rows));
    assert.equal(found.length, 3);
    assert.match(found[0], /^2 rows differ without a reason .*\n {2}live-a\.json row 275 .*, status, after the write in row 12\n/);
    assert.deepEqual(problems(state(counts, entry(statusMatch, 275, 2), entry({ action: "tasks.update", kind: "unanswered", field: "body.start" }, 279), entry(valueMatch, 280)), result(counts, ...rows)), []);
});

test("--write takes each better count and never a worse one, and it adds no reason", () => {
    const before = state(count(8, [3, 4]), entry(statusMatch, 3, 2), entry(valueMatch, 9));
    const after = improved(before, result(count(9, [4], { notScored: 2 }), wrong(4)));
    assert.deepEqual(after.recordings["live-a.json"], count(9, [4], { notScored: 2 }));
    assert.deepEqual(after.groups, [{ ...entry(statusMatch, 4), count: 1 }]);
    assert.deepEqual(improved(before, result(count(6, [3, 4, 5, 6]), ...[3, 4, 5, 6].map(index => wrong(index)), value(9))), { ...before, groups: [before.groups[0], { ...before.groups[1] }] });
    assert.deepEqual(improved(state(count(9, [3])), result(count(9, [3]), wrong(3))).groups, []);
    assert.deepEqual(improved({ recordings: {}, groups: [] }, result(count(9, []))).recordings, {}, "A new recording comes in with --accept.");
    const { count: _, ...uncounted } = entry({ ...valueMatch, field: [".name", ".note"] }, 3);
    assert.deepEqual(improved(state(count(9, [3]), uncounted), result(count(9, [3]), value(3))).groups, [entry({ ...valueMatch, field: [".name"] }, 3)], "A new entry gets its count, and a field without a row goes.");
});

test("--accept takes the counts of the named recordings only", () => {
    const before = { schemaVersion: 1, recordings: { "live-a.json": count(9, [3]), "live-b.json": count(5, []) }, groups: [entry(statusMatch, 3)] };
    const other = index => wrong(index, { recording: "live-b.json" });
    const now = { counts: { "live-a.json": count(8, [3, 4]), "live-b.json": count(3, [1, 2]) }, rows: [wrong(3), wrong(4), other(1), other(2)] };
    const after = accepted(before, now, ["live-b.json"]);
    assert.deepEqual(after.recordings, { "live-a.json": count(9, [3]), "live-b.json": count(3, [1, 2]) });
    assert.equal(after.groups[0].count, 3, "The two rows of live-b.json come in, and the new wrong row of live-a.json does not.");
    assert.match(problems(after, now)[0], /^live-a\.json got worse/);
});

test("the command names its usage, and a replay gives each recorded row one class", async () => {
    await assert.rejects(main(["--check", "live-nothing.json"]), /^Error: Usage: node scripts\/twin\/live-agreement\.mjs --check/);
    await assert.rejects(main(["--accept"]), /Usage/);
    await assert.rejects(main([]), /Usage/);
    const name = "live-policies.json";
    assert.ok(recordings().includes(name));
    assert.ok(!recordings().includes("addon-scopes.json"), "It has the scopes of a token, and no requests.");
    const { counts, rows } = await replayRecordings([name]);
    const { equal, unanswered, different, notScored, wrong: indexes } = counts[name];
    assert.equal(equal + unanswered + different + notScored, 91);
    assert.equal(indexes.length, unanswered + different);
    assert.equal(rows.length, unanswered + different + notScored);
});
