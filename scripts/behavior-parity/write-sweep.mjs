// The write sweep. Each writing MCP tool and CLI command runs against the twin: once with its required inputs, once with
// all of them, and once more for each input that excludes another one. The answer, the inputs and the records that the
// twin then holds must agree. write-sweep-mcp.test.mjs and write-sweep-cli.test.mjs hold one row for each name.
//
// A row:
//   all        the inputs of the fullest call. The call with the required inputs is made from it.
//   required   that smaller call, when the declared inputs do not give it.
//   more       further calls by name: inputs that exclude each other, and values that went wrong before.
//   table      the table of the twin with the record that the call writes.
//   as         where that record keeps an input that has another name or form there: "field" or ["field", convert].
//              "id" names the record. Without an "id" (here or in `id`) the call makes a new record. `false`: the record
//              does not keep the input.
//   id         the record, when no input names it.
//   otherwise  what the record holds for an input that the call leaves out.
//   gone       the call deletes the record.
//   also       what the call changes besides: "<table>/<id>" (or "<table>/+" for a new one) and its fields, or GONE.
//   follows    fields that Clockify works out from the others.
//   says       where that record keeps a field of the answer, when the name differs: a rule as in `as`. The rules of `as` hold
//              for the answer too. `false`: the answer works the field out, so the record itself holds something else there.
//   part       the call deletes a part of a record. The answer names it by an ID that stays.
//   read       reads records that the state of the twin does not list: "<table>" to a function of (world, made).
//   given      makes what the call needs. Its result goes to each function of the row as `made`.
//   but        for a run by name, what is different there:
//                refused  the text of the refusal. Nothing may be stored.
//                warns    the text of a warning. `stored` says what the record keeps instead.
//                model    no recording decides this request, so the behaviour model does.
//                open     a known fault: { fault: its number and reason, shows: the text of its problems }. The run must still show it, and
//                         the report lists it as TODO. Any other problem of the run is an error.
//              and any field of the row, for this run alone.
//   unsent     inputs that no run sends, each with the reason.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { isDeepStrictEqual } from "node:util";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { MOCK_ROLE_FIXTURES } from "../mock-clockify-server.mjs";

export const seeded = MOCK_ROLE_FIXTURES;
export const me = "000000000000000000000002";
export const colleague = seeded.otherUserId;
export const GONE = Symbol("gone");

/** 20:00 on Saturday 19 December in Los Angeles. In UTC it is the 20th, so a date from the wrong clock shows. */
const zone = "America/Los_Angeles";
export const now = "2026-12-20T04:00:00Z";
export const day = (offset) => new Date(Date.UTC(2026, 11, 19 + offset)).toISOString().slice(0, 10);
export const midnight = (date) => `${date}T00:00:00Z`;
export const minutesAgo = (minutes) => new Date(Date.parse(now) - minutes * 60_000).toISOString().replace(".000", "");
export const cents = (amount) => Math.round(amount * 100);
/** Whether an instant is on this calendar day in the account's time zone. */
export const onDay = (date) => (instant) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(Date.parse(instant)) === date;

const localDay = (offset, seconds = 0) => new Date(Date.parse(`${day(offset)}T08:00:00Z`) + seconds * 1000).toISOString().replace(".000", "");
/** Leave of whole days: from midnight on the first day to the last second of the last day, in the account's time zone. */
export const twoDays = () => ({ "timeOffPeriod.period": { start: localDay(12), end: localDay(14, -1) } });

/** For `as`: inputs that the record does not keep. */
export const unkept = (...names) => Object.fromEntries(names.map((name) => [name, false]));
/** An update that names only its record. */
export const nothingToChange = { refused: /no-op|at least one/i };
/** The filter of a shared report. Clockify keeps the export type JSON under another name. */
export const keptFilter = ["filter", (filter) => ({ ...(typeof filter === "string" ? JSON.parse(filter) : filter), exportType: "JSON_V1" })];

const { projects: { joined: project }, client, entries: { own: entry } } = seeded;
export const runningTimer = ({ api }) => api("POST", "/time-entries", { start: minutesAgo(60), description: "running" });
export const invoice = ({ api }) =>
    api("POST", "/invoices", { clientId: client.id, currency: "USD", number: "S-1", issuedDate: midnight(day(-2)), dueDate: midnight(day(20)) });
export const invoiceLine = async (world) => {
    const made = await invoice(world);
    await world.api("POST", `/invoices/${made.id}/items`, { description: "It", itemType: "Service", quantity: 200, unitPrice: 1250, applyTaxes: "NONE" });
    return made;
};
/** The seeded policy counts days. It takes half days after this, and a second policy counts hours. */
export const hourPolicy = "0000000000000000000f0002";
export const leavePolicies = ({ twin: { state: { policies } } }) => {
    policies[0].allowHalfDay = true;
    policies.push({ ...structuredClone(policies[0]), id: hourPolicy, name: "Mock Hours", timeUnit: "HOURS" });
};

/** A plan with creates, updates and a delete, and what it leaves in the twin. */
export const plan = [
    { key: "p", action: "projects.create", body: { name: "Plan project", billable: true, note: "PN" } },
    { key: "t", action: "tags.create", body: { name: "Plan tag" } },
    { key: "c", action: "clients.update", path: { clientId: client.id }, patch: { name: "Plan client", note: "CN" } },
    { key: "k", action: "tasks.create", path: { projectId: project.id }, body: { name: "Plan task", estimate: "PT2H" } },
    {
        key: "e", action: "timeEntries.create",
        body: { description: "Plan entry", start: `${day(-1)}T13:00:00Z`, end: `${day(-1)}T14:00:00Z`, projectId: project.id },
    },
    { key: "u", action: "projects.update", path: { projectId: project.id }, patch: { color: "#FF5722" } },
    { key: "d", action: "timeEntries.delete", path: { timeEntryId: entry.id } },
];
export const planned = {
    "projects/+": { name: "Plan project", billable: true, note: "PN" },
    "tags/+": { name: "Plan tag" },
    [`clients/${client.id}`]: { name: "Plan client", note: "CN" },
    "tasks/+": { name: "Plan task", estimate: "PT2H", projectId: project.id },
    "entries/+": { description: "Plan entry", projectId: project.id, timeInterval: { start: `${day(-1)}T13:00:00Z`, end: `${day(-1)}T14:00:00Z` } },
    [`projects/${project.id}`]: { color: "#FF5722" },
    [`entries/${entry.id}`]: GONE,
};

async function openWorld(decisions) {
    const twin = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false, timeZone: zone, now, decisions });
    const baseUrl = await twin.listen();
    /** A request of the owner that prepares a call. */
    const api = async (method, path, body) => {
        const response = await fetch(`${baseUrl}/workspaces/${twin.workspaceId}${path}`, {
            method,
            headers: { "X-Api-Key": "mock", ...(body && { "Content-Type": "application/json" }) },
            body: body && JSON.stringify(body),
        });
        const text = await response.text();
        if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
        return text ? JSON.parse(text) : undefined;
    };
    return { twin, baseUrl, workspaceId: twin.workspaceId, api };
}

function recordsOf({ state }) {
    const records = new Map();
    for (const [table, rows] of Object.entries(state)) {
        if (Array.isArray(rows)) for (const row of rows) records.set(`${table}/${row.id ?? row.userId}`, structuredClone(row));
    }
    return records;
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isInstant = (value) => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value);
const same = (one, other) =>
    one === other || (one ?? null) === (other ?? null) || (isInstant(one) && isInstant(other) && Date.parse(one) === Date.parse(other));

/** Whether the twin holds a value. An object may hold more than the call named. */
function holds(stored, expected) {
    if (typeof expected === "function") return expected(stored);
    if (Array.isArray(expected)) {
        return Array.isArray(stored) && stored.length === expected.length && expected.every((item, index) => holds(stored[index], item));
    }
    if (isObject(expected)) return isObject(stored) && Object.entries(expected).every(([key, value]) => holds(stored[key], value));
    return same(stored, expected);
}

const at = (record, path) => path.split(".").reduce((value, key) => value?.[key], record);

function* changedFields(before, after, path = []) {
    if ((isObject(before) && isObject(after)) || (Array.isArray(before) && Array.isArray(after))) {
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) yield* changedFields(before[key], after[key], [...path, key]);
    } else if (!same(before, after)) yield path.join(".");
}

const within = (path, field) => path === field || path.startsWith(`${field}.`) || field.startsWith(`${path}.`);

/** What the twin should hold after the call: record key to fields, or to GONE. */
function expectedRecords(row, sent, made) {
    const expected = {};
    let id = row.id?.(sent, made);
    if (row.table) {
        const fields = { ...row.otherwise };
        for (const [input, value] of Object.entries(sent)) {
            const rule = row.as?.[input] ?? input;
            if (rule === false) continue;
            const [field, convert = (kept) => kept] = Array.isArray(rule) ? rule : [rule];
            if (field === "id") id = value;
            else fields[field] = convert(value);
        }
        expected[`${row.table}/${id ?? "+"}`] = row.gone ? GONE : { ...fields, ...row.stored?.(sent, made) };
    }
    return { ...expected, ...row.also?.(sent, made) };
}

const show = (value) => (typeof value === "function" ? "another value" : JSON.stringify(value));

function* recordProblems(row, expected, before, after) {
    const made = new Set([...after.keys()].filter((key) => !before.has(key)));
    const gone = new Set([...before.keys()].filter((key) => !after.has(key)));
    for (const [name, fields] of Object.entries(expected)) {
        if (fields === GONE) {
            if (!gone.delete(name)) yield `${name} is still there`;
            continue;
        }
        const table = name.slice(0, name.indexOf("/") + 1);
        const key = name.endsWith("/+") ? [...made].find((candidate) => candidate.startsWith(table)) : name;
        const record = after.get(key);
        if (!record) {
            yield `${name} is not there`;
            continue;
        }
        const isNew = made.delete(key);
        for (const [field, value] of Object.entries(fields)) {
            if (!holds(at(record, field), value)) yield `${name} ${field} should be ${show(value)} and is ${show(at(record, field))}`;
        }
        if (isNew) continue;
        for (const path of changedFields(before.get(key), record)) {
            const known = [...Object.keys(fields), ...(row.follows ?? [])];
            if (!known.some((field) => within(path, field))) yield `${name} ${path} also changed to ${show(at(record, path))}`;
        }
        before.delete(key);
    }
    for (const key of made) yield `also made ${key} ${show(after.get(key))}`;
    for (const key of gone) yield `also deleted ${key}`;
    for (const [key, record] of before) {
        if (after.has(key) && !isDeepStrictEqual(record, after.get(key)))
            yield `also changed ${key}: ${[...changedFields(record, after.get(key))].join(", ")}`;
    }
}

function* objectsWithId(value) {
    if (Array.isArray(value)) for (const item of value) yield* objectsWithId(item);
    else if (isObject(value)) {
        if (typeof value.id === "string") yield value;
        for (const item of Object.values(value)) yield* objectsWithId(item);
    }
}

const envelope = ["ok", "action", "entity", "ids", "changed", "warnings", "next"];
/** Fields that Clockify's answer adds to the record. */
const added = {
    clients: ["currencyCode"],
    entries: ["zonedStart", "zonedEnd", "approvalStatus", "detailedApprovalStatus"],
    invoices: ["calculationType", "clientName", "billFrom", "discount", "discountAmount", "taxAmount", "tax2Amount", "balance"],
    projects: ["clientName", "duration", "estimate", "timeEstimate", "targetId", "membershipType"],
    tasks: ["duration"],
};

/** Where the record keeps a field of the answer. */
function ruleFor(key, stored, { says = {}, as = {} }) {
    if (key in says) return says[key];
    if (key in stored) return key;
    if (typeof as[key] === "string" || as[key]?.[1]?.length > 0) return as[key];
    // An entry or an invoice has no name, so a reference to it carries its text or its number.
    return key === "name" ? ["description", "number"].find((field) => field in stored) : undefined;
}

function* contradictions(said, stored, row, table, path = []) {
    for (const [key, value] of Object.entries(said)) {
        const name = [...path, key].join(".");
        const rule = ruleFor(key, stored, path.length === 0 ? row : {});
        // A lower-case type names the kind of the record, and a secret is hidden.
        if (rule === false || ("ok" in said && envelope.includes(key)) || (key === "type" && /^[a-z_]+$/.test(value)) || value === "***redacted***") continue;
        if (rule === undefined) {
            if ((value ?? "") !== "" && !added[table]?.includes(key)) yield `${name} is ${show(value)}, and the record has no such field`;
            continue;
        }
        const [field, convert = (kept) => kept] = [rule].flat();
        const kept = at(stored, field), expected = convert(value);
        if ((isObject(expected) && isObject(kept)) || (Array.isArray(expected) && Array.isArray(kept) && expected.length === kept.length)) {
            yield* contradictions(expected, kept, row, table, [...path, key]);
        } else if (!same(expected === "" ? null : expected, kept === "" ? null : kept) && !isDeepStrictEqual(expected, kept))
            yield `${name} is ${show(value)}, and the twin holds ${show(kept)}`;
    }
}

/** What the answer says and the twin does not hold, and what it leaves unsaid. */
function* answerProblems(row, { body }, before, after) {
    const { created = [], updated = [], deleted = [] } = body?.changed ?? {};
    const byId = (records) => new Map([...records].map(([key, record]) => [key.slice(key.indexOf("/") + 1), { table: key.slice(0, key.indexOf("/")), record }]));
    const had = byId(before), has = byId(after);
    const removed = new Set(deleted.map(({ id }) => id));
    for (const { type, id } of created) if (had.has(id) || !has.has(id)) yield `the answer says that it created ${type} ${id}`;
    for (const { type, id } of updated) if (!has.has(id) && !removed.has(id)) yield `the answer says that it updated ${type} ${id}`;
    for (const { type, id } of deleted) if (has.has(id) && !row.part) yield `the answer says that it deleted ${type} ${id}`;
    for (const [name, id] of Object.entries(body?.ids ?? {}))
        if (name !== "workspaceId" && !had.has(id) && !has.has(id)) yield `the answer gives ${name} ${show(id)}, and no record has that ID`;
    const text = JSON.stringify(body);
    // Some routes answer without the ID, and the tool or command then says so in a warning.
    const unnamed = (key, id) => !before.has(key) && !text.includes(id) && !/_ids?_unavailable|returns no \w+ ID/.test(text);
    for (const [key, { id, userId }] of after) if (unnamed(key, id ?? userId)) yield `the answer does not name the new ${key}`;
    for (const said of objectsWithId(body)) {
        const stored = has.get(said.id);
        if (stored) for (const problem of contradictions(said, stored.record, row, stored.table)) yield `the answer says that ${said.id} ${problem}`;
    }
}

/** Every way in which the answer, the inputs and the records of one call differ. */
async function problemsOf(row, run, send, callWith) {
    const world = await openWorld(run.model ? "model" : "recorded");
    try {
        const helpers = callWith(world);
        const made = await row.given?.({ ...world, ...helpers });
        const sent = typeof send === "function" ? send(made) : send;
        const readAll = async () => {
            const records = recordsOf(world.twin);
            for (const [table, read] of Object.entries(row.read ?? {}))
                for (const record of await read(world, made)) records.set(`${table}/${record.id}`, record);
            return records;
        };
        const before = await readAll();
        const answer = await helpers.call(sent);
        const after = await readAll();
        const text = JSON.stringify(answer.body);
        const problems = [];
        if (answer.ok === Boolean(run.refused)) problems.push(answer.ok ? "it was not refused" : "it was refused");
        else if (run.refused) {
            if (!run.refused.test(text)) problems.push(`the refusal does not say ${run.refused}`);
            problems.push(...recordProblems({}, {}, before, after));
        } else {
            const warnings = JSON.stringify(answer.body?.warnings ?? []);
            if (run.warns && !run.warns.test(warnings)) problems.push(`no warning says ${run.warns}`);
            problems.push(...answerProblems(row, answer, before, after));
            problems.push(...recordProblems(row, expectedRecords(row, sent, made), new Map(before), after));
        }
        return { problems, used: answer.used ?? Object.keys(sent), text };
    } finally {
        await world.twin.close();
    }
}

const pick = (all, names) => Object.fromEntries(names.filter((name) => name in all).map((name) => [name, all[name]]));

/**
 * One test for each name, and one that names and rows are the same.
 * `commands`: a map from the name to { required, inputs, callWith }. `callWith(world)` returns `call(sent)`, which
 * answers { ok, body, used }, and what `given` may use besides. `used` names the inputs, when not the keys of `sent` do.
 */
export function sweep(rows, commands) {
    mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });

    test("every name has a row, and every row has a name", () => {
        assert.deepEqual(Object.keys(rows).sort(), [...commands.keys()].sort());
    });

    for (const [name, { required, inputs, callWith }] of commands) {
        const row = rows[name];
        if (!row) continue;
        test(name, async (t) => {
            const { all } = row;
            const withRequired = typeof all === "function" ? (made) => pick(all(made), required) : pick(all, required);
            const runs = { ...(required.length < inputs.length && { required: row.required ?? withRequired }), all, ...row.more };
            const wrong = [];
            const faults = [];
            const unsent = new Set(inputs);
            for (const [runName, send] of Object.entries(runs)) {
                const { open, ...run } = row.but?.[runName] ?? {};
                const { problems, used, text } = await problemsOf({ ...row, ...run }, run, send, callWith);
                for (const input of used) unsent.delete(input);
                if (run.model) {
                    const recorded = await problemsOf({ ...row, ...run }, { ...run, model: false }, send, callWith);
                    if (recorded.problems.length === 0) wrong.push(`${runName}: a recording decides it now. Remove "model".`);
                }
                const unknown = problems.filter((problem) => !open?.shows.test(problem));
                if (open && unknown.length === problems.length) wrong.push(`${runName}: ${open.fault}. No problem shows it. Remove "open".`);
                else if (open) faults.push(`${runName}: ${open.fault}`);
                for (const problem of unknown) wrong.push(`${runName}: ${problem}\n    answer: ${text.slice(0, 700)}`);
            }
            for (const input of Object.keys(row.unsent ?? {})) {
                if (!unsent.delete(input)) wrong.push(`"unsent" names ${input}, which a run sends or which is gone`);
            }
            for (const input of unsent) wrong.push(`no run sends ${input}`);
            assert.ok(wrong.length === 0, `\n${wrong.join("\n")}`);
            if (faults.length > 0) t.todo(faults.join("; "));
        });
    }
}
