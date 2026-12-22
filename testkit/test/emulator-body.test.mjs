// What Clockify makes of a body value of another JSON type. live-other-types.json sends such values in the fields of 57 operations, with the owner's key.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { matchRoute } from "../emulator-admission.mjs";
import { filters, ignored, readBody, texts, types } from "../emulator-body.mjs";
import { createClockifyEmulator } from "../emulator.mjs";
import { recordedSession } from "./recorded-session.mjs";

const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-other-types.json", import.meta.url), "utf8"));
const inferred = response => response.headers.get("X-Clockify-Emulator-Evidence");
/** Whether Clockify could not read the JSON of the body. Its other refusals come from the checks of the operation. */
const unread = ({ response }) => /^(?:Could not parse JSON$|JSON parse error: Cannot (?!construct instance of `GetTimeOffRequestsV1Request`))/.test(response?.message ?? "");

test("the tables of the body types are those of the recording", () => {
    const tables = { texts: {}, types: {}, filters: {}, ignored: {} }, right = {}, rest = [];
    for (const [index, row] of rows.entries()) {
        const [, key, sent] = /\.([^.]+)\.as-(text|word|number|list)$/.exec(row.case) ?? [];
        if (!key) continue;
        const { action } = matchRoute({ method: row.method, path: row.request.path }), message = row.response?.message ?? "";
        const value = [row.request.body].flat().find(item => Object.hasOwn(item, key))?.[key];
        if (sent === "number") {
            if (unread(row) || message.includes(" custom field expects ")) rest.push(index);
            else (tables.texts[action] ??= []).push(key);
        } else if (unread(row)) {
            const java = /`([^`]+)`/.exec(message)?.[1] ?? (sent !== "word" ? "part" : /^\d+$/.test(right[action + key]) ? "number" : "flag");
            ((tables[sent === "list" ? "filters" : "types"][action] ??= {})[java] ??= {})[key] = index;
        } else if (/^(true|false|\d+)$/.test(value)) right[action + key] = value;
        else if (row.status < 400) (tables.ignored[action] ??= {})[key] = index;
        else rest.push(index);
    }
    for (const keys of Object.values(tables.texts)) keys.sort();
    assert.deepEqual({ texts, types, filters, ignored }, tables);
    // The default of a new custom field keeps its type (124), and taxType and visibleZeroFields of an invoice take no number (315 and 316). expensesGroupBy and
    // expensesGroupType of an import are texts, and "zz" gets the refusal of every wrong one (326 and 327).
    assert.deepEqual(rest, [124, 315, 316, 326, 327]);
});

test("each recorded value of another type gets its recorded status and refusal or a 501, and one that Clockify cannot read never a 501", async () => {
    const session = recordedSession("live-other-types"), wrong = [], refused = [], open = [];
    for (const [index, row] of rows.entries()) {
        const { status, body } = await session.send(row), { source } = session.twin.requests.at(-1);
        const right = status === row.status && (status < 400 || isDeepStrictEqual(body, row.response));
        if (unread(row) && ![315, 316].includes(index)) {
            if (right && source === "spec/evidence/recordings/live-other-types.json#/rows/" + index) refused.push(index);
        } else if (body?.code === "emulator_unknown") open.push(index);
        else if (!right) wrong.push(`${index} ${row.case}: ${status} ${JSON.stringify(body)?.slice(0, 160)}, recorded ${row.status} ${row.response?.message?.slice(0, 80)}`);
    }
    assert.deepEqual(wrong, []);
    // A report with a number for one of its formats, and a report of attendance filtered by a flag of the entries.
    assert.deepEqual(open, [142, 154, 157, 175, 187, 190, 208, 220, 223, 236, 241, 253, 256, 259, 283]);
    assert.deepEqual(refused, [types, filters].flatMap(table => Object.values(table).flatMap(Object.values).flatMap(Object.values)).toSorted((a, b) => a - b));
});

test("a value of another type counts as the right one where Clockify can read it", () => {
    const read = (action, body) => readBody(action, body);
    assert.deepEqual(read("timeOffPolicies.create", { color: 5, allowHalfDay: "true", archived: "FALSE", timeUnit: "DAYS" }), { body: { color: "5", allowHalfDay: true, archived: false, timeUnit: "DAYS" }, answer: undefined, ownerOnly: true });
    // In a list each item is read. A key that the operation does not read goes.
    assert.deepEqual(read("timeEntries.startTimer", [{ billable: "true" }, { billable: false }]).body, [{ billable: true }, { billable: false }]);
    assert.deepEqual(read("tasks.create", { name: "zz", billable: "zz" }).body, { name: "zz" });
    // The right type, null, an empty text and a key without a recording stay as they are.
    for (const [action, body] of [["timeOffPolicies.create", { name: "zz", allowHalfDay: true, archived: null, approve: {}, everyoneIncludingNew: "" }], ["timeOffPolicies.create", { unknown: 5 }], ["tags.get", undefined], ["tags.create", "zz"]]) {
        assert.equal(read(action, body).body, body);
    }
});

test("a value that no recording sends gets a 501 that names its key, and another role the owner's answer as inferred", async () => {
    const send = async (role, method, path, body) => {
        const twin = createClockifyEmulator({ role, decisions: "model" }), before = JSON.stringify(twin.state);
        const response = await twin.fetch(`/workspaces/${twin.workspaceId}${path}`, { method, body: JSON.stringify(body) }), reply = await response.json();
        assert.equal(JSON.stringify(twin.state), before);
        return [response.status, reply.code === "emulator_unknown" ? reply.parameter : reply.code, inferred(response)];
    };
    for (const [key, value] of [["billable", 1], ["billable", "yes please"], ["billable", []], ["memberships", {}], ["clientId", true], ["clientId", {}], ["clientId", -5], ["clientId", 5.5]]) {
        assert.deepEqual(await send("owner", "POST", "/projects", { name: "zz", [key]: value }), [501, "body." + key, null], key + " " + JSON.stringify(value));
    }
    for (const [value, status, about] of [[true, 400, 3002], [false, 501, "body.hoursPerDay"]]) {
        assert.deepEqual(await send("owner", "POST", "/scheduling/assignments/recurring", { hoursPerDay: value }), [status, about, null], String(value));
    }
    assert.deepEqual(await send("owner", "POST", "/projects", { name: "zz", billable: "zz", isPublic: "zz" }), [501, "body.isPublic", null]);
    assert.deepEqual(await send("owner", "POST", "/projects", { name: "zz", billable: "zz" }), [400, 3002, null]);
    // Clockify reads the JSON before the role: a member's text for a flag of a new project (input-limits-member.json row 16) and for a list of entries (live-timers.json row 84).
    assert.deepEqual(await send("member", "POST", "/projects", { name: "zz", billable: "zz" }), [400, 3002, "inferred"]);
    assert.deepEqual(await send("member", "PATCH", "/time-entries/invoiced", { timeEntryIds: "zz", invoiced: true }), [400, 3002, null]);
});

test("a bulk edit refuses a task ID that is none, and a task that the twin does not hold gets a 501", async () => {
    // live-other-types.json row 45 sends 5. entry-rules-2026-12-22.json row 57 names a task of the workspace, which a seed may lack.
    const twin = createClockifyEmulator({ role: "owner" }), projectId = twin.fixtures.projects.public.id;
    const entry = { start: "2026-12-01T10:00:00Z", end: "2026-12-01T11:00:00Z", billable: false, projectId };
    const send = async (method, path, body) => {
        const response = await twin.fetch(`/workspaces/${twin.workspaceId}${path}`, { method, body: JSON.stringify(body) });
        return { status: response.status, ...(await response.json()) };
    };
    const { id } = await send("POST", "/time-entries", entry), edit = (taskId) => send("PUT", `/user/${twin.userId}/time-entries`, [{ ...entry, id, taskId }]);
    const { status, message } = await edit(5);
    assert.deepEqual([status, message, (await edit("a".repeat(24))).status], [404, "TASK with ID '5' not found", 501]);
});
