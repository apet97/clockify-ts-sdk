#!/usr/bin/env node
// Records what Clockify does with money: invoices with their items, payments and statuses, invoice imports and
// settings, expenses and expense categories. One topic per run, in the pinned developer workspace, with the keys
// that scripts/sealed/live-walk.mjs reads. A key's name does not say what its user is: the run stops when the workspace
// gives a caller another role than `callers` says. Each row holds the request and the whole answer: text that is not an ID, a
// date, an enum value or a name of this probe is masked as "redacted", and IDs are ordinals. A list keeps only the
// records of the run, and `others` counts the rest. The probe sends no invoice to anybody. Every record it makes is
// named zz-money-… and is removed before the run ends, also when the run fails.
//
// Usage: node scripts/live/money-probe.mjs <topic> --out <file>
import { existsSync, mkdirSync, rmdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

import { matchRoute } from "../../testkit/emulator-admission.mjs";
import { roleKeys } from "../sealed/live-walk.mjs";
import { DEVELOPER_WORKSPACE as ws, checkTarget, evidenceText } from "./developer-recording.mjs";
import { redactor } from "./invoice-units-probe.mjs";
import { verifyActorRole } from "./elevation.mjs";
import { topics } from "./money-topics.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const LOCK = homedir() + "/clockify-platform/mission/runs/R12/settings.lock";
const own = /^zz-money-/;
const personal = /billFrom|address|author|name|email|note|subject/i;
const plain = [/^[0-9a-f]{24}$/i, /^\d{4}-\d\d-\d\d(T[\d:.]+Z| - \d{4}-\d\d-\d\d)?$/, /^[A-Z][A-Z0-9_]*$/, /^PT[0-9HMS.]+$/, /^#[0-9A-Fa-f]{6}$/];

/** The key of each caller, and the role that the workspace must give its user. */
const callers = { owner: ["owner", "owner"], admin: ["admin", "admin"], team_manager: ["team_manager", "team_manager"], second_member: ["project_manager", "member"], member: ["member", "member"] };

/** The callers whose key is there, or an error for a user that has another role. `users` maps each caller to a user ID, `roster` is the user list with roles. */
export function confirmedCallers(users, roster) {
    for (const [name, userId] of Object.entries(users)) {
        try {
            verifyActorRole(roster, userId, callers[name][1]);
        } catch {
            throw new Error("the workspace does not give " + name + " the role " + callers[name][1]);
        }
    }
    return users;
}

/** What a row says about its caller: the role, and the user when another caller has the same role. */
export const callerOf = (name, users) => ({ role: callers[name][1], ...(callers[name][1] !== name && { user: users[name] }) });

/** The answer with every text masked that could name a person or a company. Labels and probe text stay. `names` pairs a known
 *  text with the word that takes its place. */
function mask(value, names = [], key = "") {
    if (Array.isArray(value)) return value.map((item) => mask(item, names, key));
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([k, item]) => [k, k === "labels" ? item : mask(item, names, k)]));
    }
    if (typeof value !== "string") return value;
    value = names.reduce((text, [name, token]) => text.replaceAll(name, token), value);
    if (value === "(the workspace name)") return value;
    // An invoice line describes only records of the run and their user, whose name is masked above.
    if (value === "" || ["message", "currency", "unit", "itemType", "description"].includes(key) || own.test(value) ||
        (!personal.test(key) && plain.some((form) => form.test(value)))) return value;
    return "redacted";
}

/** The path of the catalog for a request: each ID and position by its name, as `{invoiceId}`. */
function template(method, path) {
    const names = new Map(Object.entries(matchRoute({ method, path })?.params ?? {}).map(([name, value]) => [value, "{" + name + "}"]));
    return path.split("/").map((part) => names.get(part) ?? part).join("/");
}

/** A list answer cut to the records whose ID the run made. */
function ownRows(data, ids) {
    const cut = (rows) => rows.filter((row) => ids.has(row?.id));
    if (Array.isArray(data)) return { data: cut(data), others: data.length - cut(data).length };
    for (const key of ["invoices", "categories"]) {
        if (Array.isArray(data?.[key])) return { data: { ...data, [key]: cut(data[key]) }, others: data[key].length - cut(data[key]).length };
    }
    const nested = data?.expenses?.expenses;
    if (Array.isArray(nested)) {
        const rows = cut(nested);
        // The day and week totals add up the expenses of the whole workspace.
        return { data: { ...data, expenses: { ...data.expenses, expenses: rows }, ...(rows.length < nested.length && { dailyTotals: "others", weeklyTotals: "others" }) },
            others: nested.length - rows.length };
    }
    return { data, others: 0 };
}

function form(body) {
    const data = new FormData();
    for (const [key, value] of Object.entries(body)) {
        if (key === "file") data.append("file", new Blob([Buffer.from(value.base64, "base64")], { type: value.type }), value.name);
        else if (value !== undefined) for (const item of [value].flat()) data.append(key, String(item));
    }
    return data;
}

async function main() {
    const { positionals: [topic], values: { out } } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
    if (!topics[topic] || !out || existsSync(out)) throw new Error("name one topic of " + Object.keys(topics).join(", ") + " and a new --out file");
    const stored = roleKeys(), keys = Object.fromEntries(Object.entries(callers).map(([name, [key]]) => [name, stored[key]]).filter(([, key]) => key));
    const rows = [], made = new Set(), users = {}, calendars = {}, names = [];
    const redact = redactor(ws);
    redact(ws);
    const root = "/workspaces/" + ws;

    async function call(caller, name, method, path, body, { query = {}, multipart = false } = {}) {
        const search = new URLSearchParams(Object.entries(query).flatMap(([key, value]) => [value].flat().map((item) => [key, String(item)])));
        const url = BASE + root + path + (search.size ? "?" + search : "");
        checkTarget(url);
        await wait(500);
        const response = await fetch(url, { method, redirect: "error", body: body === undefined ? undefined : multipart ? form(body) : JSON.stringify(body),
            headers: { "X-Api-Key": keys[caller], ...(body !== undefined && !multipart && { "Content-Type": "application/json" }) } });
        const type = response.headers.get("Content-Type") ?? "", text = await response.text();
        if (response.status === 401 || response.status === 429) throw new Error("live_run_stopped " + response.status);
        const data = /json/.test(type) && text ? JSON.parse(text) : null;
        if (response.ok && method === "POST" && typeof data?.id === "string") made.add(data.id);
        const shown = (method === "GET" && !path.endsWith("/payments")) || path.endsWith("/info") ? ownRows(data, made) : { data, others: 0 };
        const last = response.headers.get("Last-Page");
        rows.push({ case: name, ...callerOf(caller, users), method, path: template(method, root + path), request: { path: root + path, query, ...(body !== undefined && { body }) }, status: response.status,
            response: mask(shown.data, names), ...(shown.others && { others: shown.others }), ...(last !== null && { lastPage: last === "true" }),
            ...(text && !data && { contentType: type.split(";")[0], bytes: text.slice(0, 5) }) });
        console.log(name, caller, method, path.replaceAll(/[0-9a-f]{24}/g, "…"), response.status, data?.code ?? "", String(data?.message ?? "").slice(0, 90));
        return { status: response.status, data };
    }

    const read = async (path) => (await fetch(BASE + root + path, { headers: { "X-Api-Key": keys.owner } })).json();
    const workspace = await read("");
    if (workspace.id !== ws) throw new Error("unexpected_workspace");
    for (const caller of Object.keys(keys)) {
        const { id, name, email, settings } = await (await fetch(BASE + "/user", { headers: { "X-Api-Key": keys[caller] } })).json();
        users[caller] = id;
        names.push([name, "redacted"], [email, "redacted"]);
        const { weekStart, timeZone, dateFormat } = settings;
        calendars[caller] = { weekStart, timeZone, dateFormat };
    }
    confirmedCallers(users, await read("/users?include-roles=true&page-size=200"));
    names.unshift([workspace.name, "(the workspace name)"]);
    const { workspaceSettings, currencies, featureSubscriptionType } = workspace;
    const as = (caller) => ({
        send: (name, method, path, body, options) => call(caller, name, method, path, body, options),
        form: (name, method, path, body) => call(caller, name, method, path, body, { multipart: true }),
        get: (name, path, query) => call(caller, name, "GET", path, undefined, { query }),
    });
    const undo = [];
    const tag = "zz-money-" + topic + "-" + Date.now().toString(36);
    const context = { ...as("owner"), as, users, tag, later: (step) => undo.push(step), currencies };
    const locked = topic === "settings";
    if (locked) mkdirSync(LOCK);
    else if (existsSync(LOCK)) throw new Error("the settings lock is taken");
    let failure;
    try {
        await topics[topic](context);
    } catch (error) {
        failure = error;
    }
    for (const step of undo.reverse()) {
        await step().catch((error) => { failure ??= error; });
    }
    if (locked) rmdirSync(LOCK);
    const settings = Object.fromEntries(["expensesEnabled", "invoicingEnabled", "lockTimeEntries", "automaticLock", "onlyAdminsSeeAllTimeEntries",
        "onlyAdminsSeeBillableRates", "timeRoundingInReports", "round", "decimalFormat", "forceProjects"].map((key) => [key, workspaceSettings[key] ?? null]));
    const run = redact({ description: topics[topic].description, environment: "developer", recordedAt: new Date().toISOString(),
        producer: "scripts/live/money-probe.mjs " + topic, context: { role: "owner", plan: String(featureSubscriptionType).split("_")[0], tokenType: "apiKey",
            settings, currencies: currencies.map(({ code, isDefault }) => ({ code, isDefault })), users, calendars }, rows });
    writeFileSync(out, evidenceText(run, Object.values(keys)), { flag: "wx" });
    console.log(rows.length, "rows", failure ? "FAILED " + failure.stack : "");
    if (failure) process.exitCode = 1;
}

if (process.argv[1] === import.meta.filename) await main();
