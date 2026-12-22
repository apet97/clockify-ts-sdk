// Replays each recording of scripts/live/money-probe.mjs against the twin, and compares every answer of an operation with
// money: the status, the refusal text and the whole body. The records that the recording makes are made in the twin too.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { matchRoute } from "../emulator-admission.mjs";
import { moneyAnswers } from "../emulator-finance.mjs";
import { createClockifyEmulator } from "../emulator.mjs";

const read = file => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url), "utf8"));
const topics = ["invoices", "items", "payments", "statuses", "states", "status-writes", "owners", "lists", "list-sorts", "list-orders", "imports", "import-ranges", "expenses", "expense-lists", "settings", "roles"];

// The twin says that it does not know the answer to these requests, and why the recording does not settle it.
const abstains = {
    owners: { "duplicate.long-digits": "A copy after a number with twenty digits is called \"…Invoice1\"." },
    payments: { "pay.missing": "Clockify answers 500 to a payment without an amount, and stores one." },
    "list-sorts": { "info.page-size-0": "The filter shows no rows for a page size of 0, and still counts them." },
};
const bindings = { admin: [{ role: "WORKSPACE_ADMIN" }], team_manager: [{ role: "TEAM_MANAGER", entities: [] }],
    project_manager: [{ role: "PROJECT_MANAGER" }], second_member: [], member: [] };
/** The caller of a row. Two members have the same role, so the row names the user of the second one. */
const callerOf = ({ role, user }, users) => user ? Object.keys(users).find(name => users[name] === user) : role;

// In the order of the recording, where the owner's name comes before the admin's.
const names = ["Local", "Local admin"];

function twin({ context, recordedAt, rows }, decisions) {
    const { workspaceId } = matchRoute({ method: rows[0].method, path: rows[0].request.path }).params;
    const { owner, ...others } = context.users;
    const users = Object.entries(others).map(([role, id]) => ({ id, name: role === "admin" ? names[1] : "Local " + role, email: role + "@example.invalid", status: "ACTIVE",
        roles: bindings[role], settings: context.calendars?.[role] ?? {} }));
    const { workspaceSettings } = createClockifyEmulator({ plan: context.plan }).workspace;
    const settings = { ...workspaceSettings, ...context.settings };
    const local = createClockifyEmulator({ workspaceId, userId: owner, role: "owner", plan: context.plan, settings, now: recordedAt, decisions,
        rateLimit: false, visibilityDelayMs: {}, seed: { clients: [], projects: [], tasks: [], tags: [], entries: [], invoices: [], expenses: [], expenseCategories: [],
            users } });
    Object.assign(local.state.users.find(user => user.id === owner), { name: names[0], settings: context.calendars?.owner ?? {} });
    local.state.expenseCategories = [];
    local.workspace.name = "(the workspace name)";
    const actors = Object.fromEntries(Object.entries(context.users).map(([role, id]) => [role, role === "owner" ? local : local.asUser(id, { settings })]));
    return { local, actors };
}

const translated = (value, ids) => Array.isArray(value) ? value.map(item => translated(item, ids)) : value && typeof value === "object" ?
    Object.fromEntries(Object.entries(value).map(([key, item]) => [key, translated(item, ids)])) : ids.get(value) ?? value;

/** Sends the recorded request with the IDs that the twin gave to the same records. */
async function send(actor, { method, request: { path, query, body } }, ids) {
    const translate = value => translated(value, ids);
    const search = new URLSearchParams(Object.entries(translate(query ?? {})).flatMap(([key, value]) => [value].flat().map(item => [key, String(item)])));
    const target = path.split("/").map(translate).join("/") + (search.size ? "?" + search : "");
    const multipart = /\/expenses(\/[0-9a-f]{24})?$/.test(path) && ["POST", "PUT"].includes(method);
    const form = new globalThis.FormData();
    if (multipart) for (const [key, value] of Object.entries(translate(body))) {
        if (key === "file") form.append(key, new Blob([Buffer.from(value.base64, "base64")], { type: value.type }), value.name);
        else for (const item of [value].flat()) form.append(key, String(item));
    }
    const response = await actor.fetch(target, { method, ...(body !== undefined && (multipart ? { body: form } :
        { body: JSON.stringify(translate(body)), headers: { "Content-Type": "application/json" } })) });
    const text = await response.text(), type = response.headers.get("Content-Type") ?? "";
    return { status: response.status, body: /json/.test(type) && text ? JSON.parse(text) : null, last: response.headers.get("Last-Page"), type, text };
}

/** Lines with the same text are in any order in the recordings: their other fields put them in one order. */
function settled(body) {
    if (!Array.isArray(body?.items)) return body;
    const key = ({ description, unitPrice, quantity, timeEntryIds }) => [description, unitPrice, String(quantity).padStart(9, "0"), timeEntryIds].join("\n");
    const items = [];
    for (const line of body.items) {
        const group = items.at(-1);
        if (group?.[0].description === line.description) group.push(line);
        else items.push([line]);
    }
    return { ...body, items: items.flatMap(group => {
        const orders = group.map(({ order }) => order);
        return group.sort((a, b) => key(a) < key(b) ? -1 : 1).map((line, index) => ({ ...line, order: orders[index] }));
    }) };
}

const isId = value => typeof value === "string" && /^0{18}[0-9a-f]{6}$/.test(value);

/** The recorded answer in the words of the twin. An ID that the recording shows for the first time takes the ID of the twin. */
function expected(recorded, actual, ids, key) {
    if (Array.isArray(recorded)) {
        const items = recorded.map((item, index) => expected(item, actual?.[index], ids, key));
        // Clockify gives the records of one line, and the zero fields, in any order.
        return ["timeEntryIds", "expenseIds", "visibleZeroFields"].includes(key) && actual?.length === items.length && items.every(id => actual.includes(id)) ? actual : items;
    }
    if (recorded && typeof recorded === "object") {
        return Object.fromEntries(Object.entries(recorded).map(([name, item]) => [name, expected(item, actual?.[name], ids, name)]));
    }
    if (recorded === "redacted") return typeof actual === "string" && actual ? actual : recorded;
    // The lines of an import hold the names of the users.
    if (key === "description") return names.map(name => recorded.replaceAll("redacted", name)).find(text => text === actual) ?? recorded;
    if (key === "message") return [...ids].reduce((text, [from, to]) => text.replaceAll(from, to), recorded);
    if (!isId(recorded)) return recorded;
    if (!ids.has(recorded) && typeof actual === "string" && ![...ids.values()].includes(actual)) ids.set(recorded, actual);
    return ids.get(recorded) ?? recorded;
}

/** Puts the recorded client, project, task, tag or time entry into the twin. How the twin makes one belongs to other tests. */
function place(state, action, { method, status, request, response }) {
    const [name] = action.split("."), table = name === "timeEntries" ? "entries" : name;
    if (method === "GET" || status >= 300) return;
    const id = response?.id ?? request.path.split("/").at(-1);
    state[table] = state[table].filter(item => item.id !== id);
    if (method === "DELETE") return;
    const row = structuredClone(response);
    // The answer to a new entry shows no rate; it has the rate of its project.
    if (table === "entries") row.hourlyRate ??= state.projects.find(item => item.id === row.projectId)?.hourlyRate;
    state[table].push(row);
}

/** A list of the live workspace also counts the records that the run did not make, on this page or on another. */
function ownPart(body, row) {
    if (body?.expenses?.expenses) {
        const { expenses: { count, ...expenses }, ...totals } = body;
        return { expenses, ...(row.response.dailyTotals !== "redacted" && totals) };
    }
    if (!row.others || row.status !== 200) return body;
    const { total, count, ...rest } = body;
    return rest;
}

async function replay(topic, decisions) {
    const recording = read("spec/evidence/recordings/money-" + topic + ".json");
    const { local, actors } = twin(recording, decisions), { workspaceId } = local, ids = new Map(), differences = [], silent = new Set();
    for (const [index, row] of recording.rows.entries()) {
        const { action } = matchRoute({ method: row.method, path: row.request.path }), at = topic + "#/rows/" + index + " " + row.case;
        if (!moneyAnswers[action]) {
            place(local.state, action, row);
            continue;
        }
        // The records of the run are not on this page of the live list.
        if (row.others && row.lastPage === false) continue;
        // The payment without an amount, which Clockify stored with its error.
        if (topic === "payments" && Array.isArray(row.response)) row.response = row.response.filter(item => item.amount !== null);
        // The twin did not make the record that this row removes.
        if (row.case.startsWith("cleanup") && row.request.path.split("/").some(part => isId(part) && part !== ids.get(part) && !ids.has(part) && part !== workspaceId)) continue;
        const got = await send(actors[callerOf(row, recording.context.users)], row, ids);
        got.body = settled(got.body);
        row.response = settled(row.response);
        if (got.status === 501) silent.add(row.case);
        const want = { status: row.status, body: ownPart(expected(row.response, got.body, ids), row), ...(row.lastPage !== undefined && !row.others && { last: String(row.lastPage) }),
            ...(row.contentType && { type: row.contentType, start: row.bytes }) };
        const have = { status: got.status, body: got.status === row.status ? ownPart(got.body, row) : got.body, ...(want.last && { last: got.last }),
            ...(row.contentType && { type: got.type, start: got.text.slice(0, 5) }) };
        try {
            assert.deepEqual(have, want);
        } catch (error) {
            if (got.status !== 501 || !abstains[topic]?.[row.case]) differences.push(at + "\n" + error.message);
        }
    }
    return { differences, silent };
}

for (const topic of topics) {
    for (const decisions of ["recorded", "model"]) {
        test("the twin gives the recorded answers of money-" + topic + " with " + decisions + " decisions", async () => {
            const { differences, silent } = await replay(topic, decisions);
            assert.deepEqual(differences, []);
            assert.deepEqual([...silent].sort(), Object.keys(abstains[topic] ?? {}).sort());
        });
    }
}

// Recorded two days before the money recordings, by another probe: each update leaves one field out, between two reads.
for (const name of readdirSync(new URL("../../spec/evidence/recordings/", import.meta.url)).filter(file => /^omissions-(expense|invoice)-/.test(file))) {
    test("the twin keeps, clears or refuses each field that an update leaves out, as in " + name, async () => {
        const { recordedAt, context, rows } = read("spec/evidence/recordings/" + name), { role } = context, ids = new Map(), differences = [];
        // The expense of the run belongs to the caller; an invoice names no caller.
        const caller = rows.find(row => row.request.body?.userId)?.request.body.userId ?? "c".repeat(24);
        const { local, actors } = twin({ recordedAt, rows, context: { plan: context.plan, settings: context.workspaceSettings,
            users: role === "owner" ? { owner: caller } : { owner: "d".repeat(24), [role]: caller } } }, "recorded");
        local.workspace.currencies.push({ id: "e".repeat(24), code: "EUR", isDefault: false });
        for (const [index, row] of rows.entries()) {
            const { action } = matchRoute({ method: row.method, path: row.request.path });
            if (!moneyAnswers[action]) {
                const { isPublic, ...body } = row.request.body ?? {};
                if (!action.startsWith("userGroups")) place(local.state, action, { ...row, response: { archived: false, public: isPublic, ...body, ...row.response } });
                continue;
            }
            const got = await send(actors[row.role], row, ids);
            if (row.method === "POST" && got.body?.id) ids.set(row.response.id, got.body.id);
            // Of a category list the recording keeps the category that the update changed.
            const want = translated(row.response, ids), have = got.body?.categories?.find(item => item.id === want?.id) ?? got.body;
            try {
                assert.equal(got.status, row.status, got.text);
                // The recording keeps the fields of the update and the refusal, not the whole answer.
                if (want && !Array.isArray(want)) assert.deepEqual(Object.fromEntries(Object.keys(want).map(key => [key, have?.[key]])), want);
            } catch (error) {
                differences.push(name + "#/rows/" + index + " " + row.case + "\n" + error.message);
            }
        }
        assert.deepEqual(differences, []);
    });
}

test("each success cites a recording row of its operation with its status", () => {
    for (const [action, [status, source]] of Object.entries(moneyAnswers)) {
        const [file, index] = source.split("#/rows/"), row = read("spec/evidence/recordings/" + file).rows[index];
        assert.equal(matchRoute({ method: row.method, path: row.request.path }).action, action);
        assert.equal(row.status, status, action);
    }
});
