#!/usr/bin/env node
// Records requests to the developer workspace with the whole reply, so that the twin can repeat them.
//
//   node scripts/live/whole-reply-probe.mjs <topic> --out <recording.json>
//       Runs one topic of a whole-reply-*.mjs file beside this one: it makes its own records, sends its requests
//       and stops. The script then removes every record that it made, also after an error, and reads back that they are gone.
//   node scripts/live/whole-reply-probe.mjs --leftovers
//       Lists the records of an interrupted run by their prefix. --sweep also removes them. --holds-lock: whoever holds the settings lock runs it.
//
// A row keeps the request as it was sent and the reply with every field. Private text gets a stand-in:
//   - an ID becomes an ordinal, in the order of the file. The workspace is the first;
//   - a person becomes "Person NN" in name order, with the address person-NN@example.invalid;
//   - any other text that the run did not send becomes "redacted";
//   - a listed record that the run did not make is left out and counted in `dropped`, and the value of a custom field that
//     the run did not make in `foreignFields`.
// A topic with `existing` reads records that the workspace already had. No row shows how they were made, so a replay cannot
// compare those answers: each success of the topic has `existing` too.
// `observed` holds the times at which the request left and its reply arrived, in milliseconds after `recordedAt`.
// `context` names the ID, the time zone and the rates of each caller, so that a replay starts from the same state. `idBuckets` gives four
// bits of a hash of each real ID (bucketOf), which decide the order of a list of people.
// A topic with `addon` also asks with the tokens of the project's own test add-on. Each of its rows names its `credential`:
// "API key", "installation token" (its role is the owner, as whom it acts) or "user token".
// Every request goes to the pinned workspace (checkTarget). The keys come from roleKeys() and are never written.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { roleKeys } from "../sealed/live-walk.mjs";
import { DEVELOPER_WORKSPACE as ws, checkTarget, evidenceText } from "./developer-recording.mjs";
import { verifyActorRole } from "./elevation.mjs";
import { redactor } from "./invoice-units-probe.mjs";
import { orderedSettings } from "./reads-probe.mjs";
import { personMask } from "./report-surface-probe.mjs";
import { LOCK, UNKNOWN } from "./whole-reply-helpers.mjs";

export const PREFIX = "zz-live-";
/** A topic can ask for the other prefix. The search for leftovers finds both. */
const OURS = /^zz-(?:live|sdk-test)-/, SEARCH = "zz-";
const API = "https://developer.clockify.me/api/v1", REPORTS = "https://developer.clockify.me/report/v1";
const ROLES = ["owner", "admin", "team_manager", "member"];
const spacingMs = 12; // under 100 requests a second for all agents together
const identifier = /^[0-9a-f]{24}$/;
const ok = (status) => status >= 200 && status < 300;
const { operations } = JSON.parse(readFileSync(new URL("../../spec/surface/operation-parity.json", import.meta.url), "utf8"));
const routes = operations.map(({ method, path, operationId }) => ({ method, path, operationId, parts: path.split("/") }))
    .sort((a, b) => literals(b) - literals(a));

function literals({ parts }) {
    return parts.filter((part) => !part.startsWith("{")).length;
}

/** The operation of a request, or undefined when the API has none for it. */
export function routeOf(method, path) {
    const parts = path.split("/");
    return routes.find((route) => route.method === method && route.parts.length === parts.length &&
        route.parts.every((part, i) => part.startsWith("{") || part === parts[i]));
}

/** The address of a request. The four operations without a workspace in their path are named; anything else is refused. */
export function addressOf(method, path, query) {
    const host = /^(?:\/workspaces\/[^/]+)?\/(?:shared-)?reports(?:\/|$)/.test(path) ? REPORTS : API;
    const search = new URLSearchParams(query);
    const url = host + path + (search.size ? "?" + search : "");
    if (!/^(?:GET \/user|GET \/workspaces|POST \/file\/image|GET \/shared-reports\/[0-9a-f]{24})$/.test(method + " " + path)) checkTarget(url);
    return url;
}

const known = /^(?:|zz-.*|\d+-(?:name|zz-.*|Person \d\d)|[A-Z][A-Z0-9_]*|[0-9a-f]{24}|\d{4}-\d\d-\d\d(?:T[\d:.]+(?:Z|[+-]\d\d:\d\d)?)?|-?PT?[\d.]+[\dHMSD.]*|#[0-9A-Fa-f]{3,6}|true|false|\d\d\/\d\d\/\d{4} - \d\d\/\d\d\/\d{4}|Person \d\d|person-\d\d@example\.invalid|https:\/\/example\.invalid\/.*)$/s;
// Text of Clockify itself, and settings that change how the twin answers.
const keptKeys = new Set(["message", "formatterRoleName", "timeZone", "timezone", "userTimeZone", "changedAtTimeZone", "lockTimeZone", "timeFormat", "dateFormat", "lang", "currency", "code", "round", "minutes", "group", "subgroup", "myStartOfDay", "approvalDate", "approvalTime", "approvalSubmissionDate", "approvalSubmissionTime"]);

const LOWER = "zz-lower-case-name";
/** A report repeats a name in small letters. The copy follows the stand-in: `hold` marks it before the masks and `drop` fills it in. */
const lowerNames = {
    hold: (value) => eachObject(value, (item) => typeof item.name === "string" && item.nameLowerCase === item.name.toLowerCase() ? { ...item, nameLowerCase: LOWER } : item),
    drop: (value) => eachObject(value, (item) => item.nameLowerCase === LOWER ? { ...item, nameLowerCase: item.name.toLowerCase() } : item),
};

function eachObject(value, change) {
    if (Array.isArray(value)) return value.map((item) => eachObject(item, change));
    if (value === null || typeof value !== "object") return value;
    return change(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, eachObject(item, change)])));
}

/** Masks the text of a reply. `sent` holds every text of the run's requests. */
export function clean(value, sent, key = "") {
    if (key === "authToken") return "redacted";
    if (Array.isArray(value)) return value.map((item) => clean(item, sent, key));
    // The expense report gives an ID as its creation time, which is the start of the ID.
    if (typeof value?.timestamp === "number" && typeof value.date === "number") return { ...value, timestamp: 1, date: 1000 };
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, clean(item, sent, name)]));
    if (key === "itemType" && /^(?:Service|Product|Expense)$/.test(value)) return value; // Clockify's own item types
    return typeof value !== "string" || known.test(value) || keptKeys.has(key) || sent.has(value) ? value : "redacted";
}

/** A list, or the lists inside an envelope, without the records that the run did not make. */
export function ownRecords(data, isOwn) {
    let dropped = 0;
    const own = (list) => list.filter((item) => item === null || typeof item !== "object" || isOwn(item) || !++dropped);
    const inside = (value) => Array.isArray(value) ? own(value) : value && typeof value === "object" && !value.id ?
        Object.fromEntries(Object.entries(value).map(([key, item]) => [key, inside(item)])) : value;
    return { kept: inside(data), dropped };
}

/** A reply without the values of the workspace's own custom fields. Clockify adds one for each field to every entry and user. */
export function ownFields(data, isOwn) {
    let foreignFields = 0;
    const inside = (value) => Array.isArray(value) ? value.filter((item) => !item?.customFieldId || isOwn(item.customFieldId) || !++foreignFields).map(inside) :
        value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, inside(item)])) : value;
    return { kept: inside(data), foreignFields };
}

const removal = {
    client: (id, { name }) => [["PUT", "/clients/" + id, { name, archived: true }], ["DELETE", "/clients/" + id]],
    project: (id) => [["PUT", "/projects/" + id, { archived: true }], ["DELETE", "/projects/" + id]],
    task: () => [], // its project takes it along
    tag: (id) => [["DELETE", "/tags/" + id]],
    entry: (id) => [["DELETE", "/time-entries/" + id]],
    group: (id) => [["DELETE", "/user-groups/" + id]],
    field: (id) => [["DELETE", "/custom-fields/" + id]],
    category: (id) => [["PATCH", "/expenses/categories/" + id + "/status", { archived: true }], ["DELETE", "/expenses/categories/" + id]],
    expense: (id) => [["DELETE", "/expenses/" + id]],
    invoice: (id) => [["DELETE", "/invoices/" + id]],
    webhook: (id) => [["DELETE", "/webhooks/" + id]],
    holiday: (id) => [["DELETE", "/holidays/" + id]],
    request: (id, { policyId }) => [["DELETE", "/time-off/policies/" + policyId + "/requests/" + id]],
    policy: (id) => [["PATCH", "/time-off/policies/" + id, { status: "ARCHIVED" }], ["DELETE", "/time-off/policies/" + id]],
    assignment: (id) => [["DELETE", "/scheduling/assignments/recurring/" + id + "?seriesUpdateOption=ALL"]],
    sharedReport: (id) => [["DELETE", "/shared-reports/" + id]],
    template: (id) => [["DELETE", "/templates/" + id]], // only the person who made it can see it
    approval: () => [], // no operation deletes one: record() compares the lists
};
const tails = { client: "/clients", project: "/projects", tag: "/tags", entry: "/time-entries", group: "/user-groups", field: "/custom-fields",
    category: "/expenses/categories", expense: "/expenses", invoice: "/invoices", webhook: "/webhooks", holiday: "/holidays",
    policy: "/time-off/policies", assignment: "/scheduling/assignments/recurring", sharedReport: "/shared-reports" };
const forms = new Set(["createExpense", "updateExpense"]);
/** The body of an expense as a form. A file is { name, type, base64 }, as the recordings keep it. A field that is undefined is not sent, as in JSON. */
export function formOf(body) {
    const form = new FormData();
    for (const [key, value] of Object.entries(body)) {
        if (value === undefined) continue;
        if (value?.base64 === undefined) form.append(key, String(value));
        else form.append(key, new Blob([Buffer.from(value.base64, "base64")], { type: value.type }), value.name);
    }
    return form;
}

/**
 * Throws for a change that no run can take back. An approval request that is approved, or that takes the state
 * WITHDRAWN_APPROVAL in any other way, stays in a list for good. Clockify accepts that state for a pending request too.
 */
export function checkChange(route, path, body) {
    if (route?.method === "PATCH" && route.path.endsWith("/approval-requests/{approvalRequestId}") && /^(?:APPROVED|WITHDRAWN_APPROVAL)$/.test(body?.state) && !path.endsWith("/" + UNKNOWN)) {
        throw new Error("the state " + body.state + " would leave an approval request in a list for good");
    }
}

/**
 * Sends as one role. Requests start at most every `spacingMs`. A write waits while another agent changes the settings, unless
 * the change is made for this run (`ownChange`). An abort of `signal` ends the request, and no later try follows it.
 * `approves` is for a topic that needs an approved week: its request stays in the list of withdrawn approvals for good.
 */
export function sender(keys, { spacing = spacingMs, clock = Date.now, ownChange = false, approves = false } = {}) {
    let next = 0;
    return async function send(role, method, path, { query, body, holdsLock = false, token, signal } = {}) {
        const url = addressOf(method, path, query), route = routeOf(method, path);
        if (!approves) checkChange(route, path, body);
        for (let said = false; method !== "GET" && !holdsLock && !ownChange && existsSync(LOCK); said = true) {
            if (!said) console.error("waiting: somebody changes a setting (" + LOCK + ")");
            await wait(1_000);
        }
        for (;;) {
            const start = Math.max(next, clock());
            next = start + spacing;
            if (start > clock()) await wait(start - clock());
            const form = forms.has(route?.operationId) ? formOf(body) : body instanceof FormData ? body : undefined;
            const sentMs = clock();
            const response = await fetch(url, { method, redirect: "error", signal, body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
                headers: { ...(token ? { "X-Addon-Token": token } : { "X-Api-Key": keys[role] }), ...(!form && body !== undefined && { "Content-Type": "application/json" }) } });
            const bytes = Buffer.from(await response.arrayBuffer()), text = bytes.toString("utf8"), receivedMs = clock();
            if (response.status === 429) {
                await wait(30_000, undefined, { signal });
                continue;
            }
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = { notJson: text.length }; }
            return { status: response.status, data, bytes, headers: response.headers, sentMs, receivedMs };
        }
    };
}

/** The records that carry the prefix, as removals. It asks the lists of every kind. */
export async function leftovers(send) {
    const get = async (tail, query, body, role = "owner") => {
        // A search changes nothing, so it does not wait for the settings lock.
        const { status, data } = await send(role, body ? "POST" : "GET", "/workspaces/" + ws + tail, { query, body, holdsLock: true });
        if (!ok(status)) throw new Error("the list " + tail + " answered " + status);
        return data;
    };
    const named = (kind, list, field = "name") => (list ?? []).filter((item) => OURS.test(String(item[field] ?? ""))).map((item) => ({ kind, id: item.id, name: item[field] }));
    const all = { "page-size": "200" };
    const [users, projects, clients, tags, groups, fields, categories, holidays, policies, webhooks, invoices, assignments, leave] = await Promise.all([
        get("/users", all), get("/projects", { ...all, name: SEARCH }), get("/clients", { ...all, name: SEARCH }), get("/tags", { ...all, name: SEARCH }),
        get("/user-groups", { ...all, name: SEARCH }), get("/custom-fields", [["entity-type", "TIMEENTRY"], ["entity-type", "USER"]]),
        get("/expenses/categories", { ...all, name: SEARCH }), get("/holidays"), get("/time-off/policies", { ...all, status: "ALL" }), get("/webhooks"),
        get("/invoices", all),
        get("/scheduling/assignments/all", { ...all, start: "2015-01-01T00:00:00Z", end: "2100-01-01T00:00:00Z" }),
        get("/time-off/requests", undefined, { page: 1, pageSize: 200, statuses: ["ALL"], start: "2015-01-01T00:00:00Z", end: "2100-01-01T00:00:00Z" }),
    ]);
    // Nobody else sees a private template, or a private shared report: the owner of the workspace does not either. So each role looks for its own.
    const ofRoles = async (find) => (await Promise.all(ROLES.map(async (role) => (await find(role)).map((item) => ({ ...item, role }))))).flat();
    const templates = await ofRoles(async (role) => named("template", await get("/templates", all, undefined, role)));
    const shared = await ofRoles(async (role) => named("sharedReport", (await get("/shared-reports", { pageSize: "200", sharedReportsFilter: "CREATED_BY_ME" }, undefined, role)).reports));
    const entries = (await Promise.all(users.map((user) => get("/user/" + user.id + "/time-entries", { ...all, description: SEARCH })))).flat();
    // Without user-id the list of expenses holds only those of the caller, also for the owner of the workspace.
    const expenses = (await Promise.all(users.map(async (user) => (await get("/expenses", { ...all, "user-id": user.id })).expenses.expenses))).flat();
    // Deleting an archived policy also removes its decided requests, which nobody can withdraw.
    return [...templates, ...named("entry", entries, "description"), ...named("request", leave.requests, "note").map((item) => ({ ...item, policyId: leave.requests.find(({ id }) => id === item.id).policyId })), ...named("expense", expenses, "notes"), ...named("invoice", invoices.invoices, "number"),
        ...named("assignment", assignments, "projectName").map(({ id }) => ({ kind: "assignment", id })), ...shared, ...named("webhook", webhooks.webhooks),
        ...named("policy", policies), ...named("holiday", holidays), ...named("category", categories.categories), ...named("field", fields),
        ...named("group", groups), ...named("tag", tags), ...named("project", projects), ...named("client", clients)];
}

export async function remove(send, records) {
    for (const { kind, id, role = "owner", ...record } of records) {
        for (const [method, tail, body] of removal[kind](id, record)) {
            const [path, query] = ("/workspaces/" + ws + tail).split("?");
            await send(role, method, path, { query, body });
        }
    }
}

/** What a topic works with. `rows` keep the raw replies until finish() masks them. */
export function session({ send, users, zones, stamp, journal, roster, existing = false, prefix = PREFIX, tokenOf }) {
    const started = Date.now(), rows = [], others = [], made = [], undo = [], own = new Set(), sent = new Set();
    let always = {};
    const note = (value) => {
        if (typeof value === "string") sent.add(value);
        else if (value && typeof value === "object") Object.values(value).forEach(note);
    };
    const isOwn = (item) => {
        const text = JSON.stringify(item);
        return text.includes(prefix) || [...own].some((id) => text.includes(id));
    };
    /** The script removes a claimed record at the end: as the owner, or as the `role` of `more`. */
    const claim = (kind, id, name, more) => {
        own.add(id);
        made.push({ kind, id, name, ...more });
        appendFileSync(journal, JSON.stringify(made.at(-1)) + "\n");
    };
    /**
     * One recorded request. `all` keeps listed records that the run did not make, such as people or the sums of a report.
     * `keep` cuts the reply down, `outside` sends a path without the workspace, and `more` adds fields to the row. `unrouted`
     * is for a request that the API may not have: its row goes to a list of its own, because a replay needs an operation for
     * each row. `credential` is for a topic with `addon`. The result is the reply with its row.
     */
    async function call(role, name, method, tail, { query, body, all = false, keep, outside = false, more, record = true, unrouted = false, holdsLock, credential = "API key" } = {}) {
        note(body instanceof FormData ? undefined : body);
        note(Object.fromEntries(new URLSearchParams(query)));
        const path = (outside ? "" : "/workspaces/" + ws) + tail, route = routeOf(method, path);
        if (record && Boolean(route) === unrouted) throw new Error((route ? "an" : "no") + " operation for " + method + " " + tail);
        const token = credential === "API key" ? undefined : tokenOf(role, credential);
        const answer = await send(role, method, path, { query, body, holdsLock, token });
        return record ? { ...answer, row: keepRow(role, name, method, tail, { query, body, all, keep, outside, more: tokenOf ? { credential, ...more } : more, unrouted }, answer) } : answer;
    }
    /** Adds the row of a request and its reply. */
    function keepRow(role, name, method, tail, { query, body, all = false, keep, outside = false, more, unrouted = false }, answer) {
        const path = (outside ? "" : "/workspaces/" + ws) + tail, route = routeOf(method, path);
        const { kept: listed, dropped } = ok(answer.status) && !all ? ownRecords(answer.data, isOwn) : { kept: answer.data, dropped: 0 };
        const { kept, foreignFields } = ownFields(listed, isOwn);
        const parameters = {};
        for (const [key, value] of new URLSearchParams(query)) parameters[key] = Object.hasOwn(parameters, key) ? [parameters[key], value].flat() : value;
        const lastPage = answer.headers.get("Last-Page");
        const list = unrouted ? others : rows;
        list.push({ case: name, role, operationId: route?.operationId, method, path: route?.path, status: answer.status,
            ...(lastPage !== null && { headers: { "last-page": lastPage } }), observed: { sentMs: answer.sentMs - started, receivedMs: answer.receivedMs - started },
            request: { path, ...(Object.keys(parameters).length && { query: parameters }), ...(body !== undefined && !(body instanceof FormData) && { body }) },
            response: keep && ok(answer.status) ? keep(kept) : kept, ...(dropped && { dropped }), ...(foreignFields && { foreignFields }), ...(existing && ok(answer.status) && { existing }), ...always, ...more });
        console.log([list.length - 1, role, name, method, answer.status, ok(answer.status) ? "" : JSON.stringify(answer.data)?.slice(0, 200)].join(" "));
        return list.at(-1);
    }
    return {
        rows, users, zones, stamp, undo, call, claim, roster,
        name: (text) => prefix + stamp + "-" + text,
        /** Adds these fields to every row from now on. */
        always: (fields) => { always = fields; },
        /** Clockify's own text, such as the name of a week: it stays readable, like the text of a request. */
        readable: note,
        /** A request that is not a row: a preparation, or a check. */
        quiet: (role, method, tail, options) => call(role, "", method, tail, { ...options, record: false }),
        /** A recorded create. The script removes the record at the end. It throws when Clockify refuses it. */
        async make(kind, role, name, body, { tail = tails[kind], ...options } = {}) {
            const answer = await call(role, name, "POST", tail, { body, ...options });
            const record = Array.isArray(answer.data) ? answer.data[0] : answer.data;
            if (!ok(answer.status) || !record?.id) throw new Error(name + " was not made: " + answer.status);
            claim(kind, record.id, body.name);
            return record;
        },
        /**
         * Repeats a recorded read until `shows(data)` is true, at most for `forMs` after `sinceMs`. It keeps the last reply without
         * the change and the first one with it. `waited` counts the replies without the change, and gives the time after `sinceMs`
         * at which each of the two reads was sent.
         */
        async until(role, name, method, tail, options, shows, { sinceMs, everyMs = 250, forMs = 10_000 }) {
            for (let misses = 0, last; ; misses++) {
                const query = typeof options.query === "function" ? options.query() : options.query;
                const answer = await send(role, method, "/workspaces/" + ws + tail, { query, body: options.body });
                const afterMs = answer.sentMs - sinceMs, shown = ok(answer.status) && shows(answer.data);
                if (shown || afterMs > forMs || !ok(answer.status)) {
                    if (last) keepRow(role, name + ".before", method, tail, { ...last.options, more: { waited: { replies: misses, afterMs: last.afterMs } } }, last.answer);
                    keepRow(role, name, method, tail, { ...options, query, more: { waited: { replies: misses, afterMs, shown } } }, answer);
                    return shown ? answer : undefined;
                }
                last = { answer, afterMs, options: { ...options, query } };
                await wait(everyMs);
            }
        },
        finish({ mask, workspaceName }) {
            const redact = redactor();
            redact(ws);
            const text = (value) => typeof value === "string" ? value.replaceAll(workspaceName, "zz-workspace") : Array.isArray(value) ? value.map(text) :
                value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, text(item)])) : value;
            const [all, unrouted] = [rows, others].map((list) => list.map((row) => redact({ ...row, request: mask(row.request), response: lowerNames.drop(clean(mask(text(lowerNames.hold(row.response))), sent)) })));
            return { redact, recordedAt: new Date(started).toISOString(), rows: all, unrouted };
        },
        made,
    };
}

export const ratesOf = ({ hourlyRate, costRate }) => ({ hourlyRate, costRate });

/** The place of an ID in a Java HashSet of up to twelve texts. The people of a policy and of a holiday come back in this order. */
export function bucketOf(id) {
    let hash = 0;
    for (const letter of id) hash = Math.imul(31, hash) + letter.charCodeAt(0) | 0;
    return (hash ^ (hash >>> 16)) & 15;
}

/** The file text of a recording: one row on a line. */
export function recordingText(head, rows, secrets) {
    const text = JSON.stringify({ ...head, rows: [] }, null, 1).replace(/"rows": \[\]\n\}$/, () => "\"rows\": [\n" + rows.map((row) => "  " + JSON.stringify(row)).join(",\n") + "\n ]\n}") + "\n";
    evidenceText(text, secrets);
    return text;
}

/**
 * Runs a topic and writes its recording. `during` is for a topic that runs while a setting is changed: it gives the settings of
 * that time and more fields for the head. The settings before and after the topic must be the same.
 */
export async function record(topic, name, out, { keys, send, producer = "scripts/live/whole-reply-probe.mjs", during }) {
    const at = (tail) => "/workspaces/" + ws + tail;
    const workspace = async () => {
        const { data } = await send("owner", "GET", at(""));
        if (data?.id !== ws) throw new Error("the owner's key does not open the developer workspace");
        return data;
    };
    const listed = async () => Object.fromEntries(await Promise.all(["PENDING", "APPROVED", "WITHDRAWN_APPROVAL"].map(async (status) =>
        [status, (await send("owner", "GET", at("/approval-requests"), { query: { status, "page-size": "200" } })).data.length])));
    const before = await workspace(), requestsBefore = await listed();
    const roster = (await send("owner", "GET", at("/users"), { query: { "include-roles": "true", "page-size": "200" } })).data;
    const users = {};
    for (const role of ROLES) {
        const { data } = await send(role, "GET", "/user");
        verifyActorRole(roster, data?.id, role);
        users[role] = data.id;
    }
    const zones = Object.fromEntries(ROLES.map((role) => [role, roster.find((user) => user.id === users[role]).settings.timeZone]));
    const journal = out + ".made", addon = topic.addon ? await topic.addon(users) : undefined;
    const run = session({ send, users, zones, stamp: Date.now().toString(36), journal, roster, existing: topic.existing, prefix: topic.prefix, tokenOf: addon?.tokenOf });
    let failure;
    try {
        // What a team manager may do and see depends on whom they manage, so each recording starts with the managers of every person.
        const others = roster.map(({ id }) => id).filter((id) => !Object.values(users).includes(id));
        for (const [label, id] of [...Object.entries(users), ...others.map((id, i) => ["person-" + (i + 1), id])]) await run.call("owner", "managers.of-" + label, "GET", "/users/" + id + "/managers", { query: { "page-size": "200" }, all: true });
        await topic.run(run);
    } catch (error) {
        failure = error;
    }
    for (const step of run.undo.reverse()) {
        try { await step(); } catch (error) { console.log("undo: " + error.message); }
    }
    await remove(send, run.made.toReversed());
    const left = await leftovers(send);
    for (const { kind, id } of run.made) {
        if (kind === "entry" && ok((await send("owner", "GET", at("/time-entries/" + id))).status)) left.push({ kind, id });
    }
    const after = await workspace(), requestsAfter = await listed(), sameRequests = isDeepStrictEqual(requestsBefore, requestsAfter);
    const unchanged = isDeepStrictEqual(orderedSettings(before.workspaceSettings), orderedSettings(after.workspaceSettings));
    console.log(run.rows.length + " rows, " + run.made.length + " records made, " + (left.length ? "LEFT: " + left.map(({ kind, id }) => kind + " " + id).join(", ") : "none left") +
        (unchanged ? ", settings unchanged" : ", SETTINGS CHANGED") + (sameRequests ? "" : ", APPROVAL REQUESTS " + JSON.stringify(requestsBefore) + " to " + JSON.stringify(requestsAfter)));
    if (!left.length) rmSync(journal, { force: true });
    const { redact, recordedAt, rows, unrouted } = run.finish({ mask: personMask(roster), workspaceName: before.name });
    const changed = during?.(), settings = clean(redact(changed?.settings ?? before.workspaceSettings), new Set());
    writeFileSync(out, recordingText({ description: topic.description + " Recorded by " + producer + " with one API key for each role" + (addon ? " and with the tokens of the project's test add-on (credential)" : "") + "; the roster of the same run " +
        "confirmed the roles. " + (/Only sizes/.test(topic.description) ? "" : "Replies are whole. ") + "IDs, people and foreign text are replaced, and a list leaves out the records that the run did not make (dropped, foreignFields). " +
        (topic.existing ? "The answers show records that the workspace already had (existing)." : "Every record was removed."),
    environment: "developer", recordedAt, producer: producer + " " + name,
    context: { plan: String(before.featureSubscriptionType).split("_")[0], tokenType: addon ? "addon" : "apiKey", workspaceSettings: settings, ...changed?.head,
        callers: redact(users), ...(addon && { addonUser: redact(addon.user) }), timeZones: zones, idBuckets: Object.fromEntries(redact(roster.map(({ id }) => id)).map((id, i) => [id, bucketOf(roster[i].id)])), rates: { workspace: ratesOf(before),
            ...Object.fromEntries(ROLES.map((role) => [role, ratesOf(before.memberships.find(({ userId }) => userId === users[role]))])) } },
    ...(unrouted.length && { unrouted }) }, rows, [...Object.values(keys), ...(addon?.secrets ?? [])]));
    if (failure) throw failure;
    if (left.length || !unchanged || !sameRequests) process.exitCode = 1;
}

async function main() {
    const { values, positionals: [name] } = parseArgs({ allowPositionals: true, options: { out: { type: "string" }, leftovers: { type: "boolean" }, sweep: { type: "boolean" }, "holds-lock": { type: "boolean" } } });
    const keys = roleKeys(), send = sender(keys, { ownChange: values["holds-lock"] });
    if (values.leftovers || values.sweep) {
        const found = await leftovers(send);
        if (values.sweep) await remove(send, found);
        const left = values.sweep ? await leftovers(send) : found;
        console.log(left.length ? "left: " + left.map(({ kind, id }) => kind + " " + id).join(", ") : "none left");
        process.exitCode = left.length ? 1 : 0;
        return;
    }
    const topics = Object.assign({}, ...(await Promise.all(["topics", "states", "leave", "areas", "money", "addon", "lists", "values"].map((part) => import("./whole-reply-" + part + ".mjs")))).map((part) => part.topics));
    if (!Object.hasOwn(topics, name ?? "") || !values.out) throw new Error("usage: <" + Object.keys(topics).join("|") + "> --out <file>, or --leftovers [--sweep]");
    await record(topics[name], name, values.out, { keys, send });
}

if (process.argv[1] && import.meta.filename === process.argv[1]) await main().catch((error) => { console.error(error.message); process.exitCode = 1; });
