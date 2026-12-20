#!/usr/bin/env node
// Measures what Clockify does when the same write is sent twice: a create that makes a second record, refuses
// or answers with the same record; an update or delete whose repeat changes nothing; and the answer to the repeat.
// Each repeat is recorded as four rows: the first request, a read of the affected state, the identical second
// request and the same read again. A documented read sent as POST is recorded twice without state reads.
// Developer workspace only, one owner API key; every record it makes is named zz-measure-m-repeat- and removed.
// The workspace settings are read before and after each batch; a batch whose settings changed is discarded.
//
// Usage: CLOCKIFY_DEV_API_KEY=… [CLOCKIFY_PM_API_KEY=…] node scripts/live/repeat-probe.mjs --batch <name> --out <file>
//        [--allow-permanent-approval-history]
// Keys are read from the environment only and never written.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";

const API = "https://developer.clockify.me/api/v1";
const REPORTS = "https://developer.clockify.me/report/v1";
const DEVELOPER_WORKSPACE = "69bda6b317a0c5babe34b4ff";
const LOCK = homedir() + "/clockify-platform/mission/runs/R12/settings.lock";
const parity = JSON.parse(readFileSync(new URL("../../spec/surface/operation-parity.json", import.meta.url), "utf8"));
const OPS = new Map(parity.operations.map((op) => [op.operationId, op]));
const VOLATILE = new Set(["changeDate", "updatedAt", "lastModified", "modifiedAt", "lastUpdated", "dateUpdated"]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const canonical = (value) => Array.isArray(value) ? (value.every((v) => typeof v === "string") ? [...value].sort() : value.map(canonical))
    : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).filter((k) => !VOLATILE.has(k)).sort().map((k) => [k, canonical(value[k])]))
        : value;
// Order is not state: a fingerprint sorts every list.
const unordered = (value) => Array.isArray(value) ? value.map(unordered).map((v) => JSON.stringify(v)).sort().map((v) => JSON.parse(v))
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unordered(v)])) : value;
export const fingerprint = (value) => createHash("sha256").update(JSON.stringify(unordered(canonical(value)))).digest("hex").slice(0, 16);
const listOf = (data) => Array.isArray(data) ? data : Array.isArray(data?.content) ? data.content
    : data && typeof data === "object" ? Object.values(data).find(Array.isArray) ?? [] : [];

const deepItems = (value) => Array.isArray(value) ? value.flatMap((v) => (v && typeof v === "object" && v.id ? [v] : deepItems(v)))
    : value && typeof value === "object" ? Object.values(value).flatMap(deepItems) : [];

/** The kept part of an answer: an id or a count on success, Clockify's code and message on a refusal. */
export function kept(status, data, text) {
    if (status < 300) {
        if (Array.isArray(data)) return { count: data.length, ...(data[0]?.id ? { ids: data.map((d) => d.id) } : {}) };
        return data?.id ? { id: data.id } : null;
    }
    if (data && typeof data === "object" && !Array.isArray(data)) {
        const message = typeof data.message === "string" ? data.message.replace(/[^\s@"'()<>,;]+@[^\s@"'()<>,;]+\.[a-z]{2,}/gi, "{email}") : null;
        return { code: data.code ?? null, message };
    }
    return text ? { text: text.slice(0, 200) } : null;
}

// Once a batch has started, a lock means the settings may change between its writes: the run is discarded.
const run = { started: false, lockSeen: false };
async function settingsLockFree() {
    if (run.started && existsSync(LOCK)) run.lockSeen = true;
    for (let waited = 0; existsSync(LOCK); waited += 5) {
        if (waited % 60 === 0) console.log("settings.lock present; waiting");
        await sleep(5000);
    }
}

export function createProbe({ key, ws, setupKey = key }) {
    if (ws !== DEVELOPER_WORKSPACE) throw new Error("Not the developer workspace");
    const redact = redactor(ws);
    redact(ws);
    const rows = [];
    const made = [];
    const skipped = [];
    async function send(operationId, params = {}, { body, query, form, host, keep, asOwner } = {}) {
        const op = OPS.get(operationId);
        if (!op) throw new Error("Unknown operation " + operationId);
        let path = op.path;
        for (const [name, value] of Object.entries({ workspaceId: ws, ...params })) path = path.replace("{" + name + "}", encodeURIComponent(value));
        if (path.includes("{")) throw new Error("Unfilled path " + path);
        if (path !== "/workspaces/" + DEVELOPER_WORKSPACE && !path.startsWith("/workspaces/" + DEVELOPER_WORKSPACE + "/")) throw new Error("Refusing a route outside the developer workspace");
        const base = host ?? (/\/(reports|shared-reports)\b/.test(op.path) ? REPORTS : API);
        const url = new URL(base + path);
        for (const [name, value] of Object.entries(query ?? {})) for (const item of [value].flat()) url.searchParams.append(name, String(item));
        const headers = { "X-Api-Key": asOwner ? setupKey : key };
        let payload;
        if (form) {
            payload = new FormData();
            for (const [name, value] of Object.entries(form)) payload.set(name, value);
        } else if (body !== undefined) {
            headers["Content-Type"] = "application/json";
            payload = JSON.stringify(body);
        }
        if (op.method !== "GET") await settingsLockFree();
        let response;
        for (let delay = 1000; ; delay = Math.min(delay * 2, 10_000)) {
            response = await fetch(url, { method: op.method, headers, body: payload, redirect: "error" });
            if (response.status !== 429) break;
            const text = await response.text();
            rows.push(redact({ case: "rate-limited", method: op.method, path: op.path, status: 429,
                request: { path, ...(query && { query }) }, response: kept(429, safeJson(text), text),
                headers: Object.fromEntries([...response.headers].filter(([k]) => /retry|rate/i.test(k))) }));
            const after = Number(response.headers.get("Retry-After"));
            await sleep(Number.isFinite(after) && after > 0 ? after * 1000 : delay);
        }
        const text = await response.text();
        const data = safeJson(text);
        return { status: response.status, data, text, path, op };
    }
    function record(name, result, { body, query, form, response }) {
        rows.push(redact({ case: name, method: result.op.method, path: result.op.path, status: result.status,
            request: { path: result.path, ...(query && { query }), ...(body !== undefined && { body }), ...(form && { form: Object.fromEntries(Object.entries(form).map(([k, v]) => [k, typeof v === "string" ? v : "{file}"])) }) },
            response: response === undefined ? kept(result.status, result.data, result.text) : response }));
    }
    // Setup and cleanup go with the owner's key, so another role's repeats run on the owner's marked records
    // and nothing that role cannot delete is left behind. Those rows name the owner as actor.
    async function call(name, operationId, params, options = {}) {
        // A setup or cleanup step for a record that was never made: nothing to send.
        if (Object.values(params ?? {}).some((value) => value === undefined)) {
            skipped.push(name);
            return { status: 0 };
        }
        const asOwner = setupKey !== key && /^(setup|cleanup)\./.test(name);
        const result = await send(operationId, params, { ...options, asOwner });
        record(name, result, options);
        if (asOwner) rows[rows.length - 1].actor = "owner";
        await sleep(60);
        return result;
    }
    /** A read whose answer becomes a state fingerprint: a count of marked list items or a record's hash. */
    async function state(name, read) {
        if (!read) return null;
        const result = await send(read.op, read.params, read);
        let response;
        if (result.status >= 300) response = { absent: true, ...kept(result.status, result.data, result.text) };
        else if (read.count) response = { count: (read.deep ? deepItems(result.data) : listOf(result.data)).filter(read.count).length };
        else response = { hash: fingerprint(read.pick ? read.pick(result.data) : result.data) };
        record(name, result, { ...read, response });
        await sleep(60);
        return response;
    }
    /** Sends the same request twice with a state read after each. Returns both answers. */
    async function twice(label, operationId, params, options, read) {
        // A record an earlier refusal never made: there is nothing to send.
        if (Object.values(params ?? {}).some((value) => value === undefined)) {
            skipped.push(label);
            console.log(label.padEnd(34), "skipped: a record it needs was not made");
            return [{ status: 0 }, { status: 0 }];
        }
        const first = await call("repeat." + label + ".first", operationId, params, options);
        await state("repeat." + label + ".after-first", read);
        const second = await call("repeat." + label + ".second", operationId, params, options);
        await state("repeat." + label + ".after-second", read);
        console.log(label.padEnd(34), first.status, second.status, JSON.stringify(kept(second.status, second.data, second.text)).slice(0, 140));
        return [first, second];
    }
    return { rows, made, skipped, call, send, twice, state };
}

function safeJson(text) {
    try { return text ? JSON.parse(text) : null; } catch { return null; }
}

export async function workspaceSettings(key, ws) {
    const info = await fetch(`${API}/workspaces/${ws}`, { headers: { "X-Api-Key": key } }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    return { plan: String(info.featureSubscriptionType).split("_")[0], settings: unordered(canonical({ workspaceSettings: info.workspaceSettings,
        hourlyRate: info.hourlyRate, costRate: info.costRate, currencies: info.currencies })), info };
}

async function main() {
    const { values } = parseArgs({ options: { batch: { type: "string" }, out: { type: "string" },
        "allow-permanent-approval-history": { type: "boolean", default: false } } });
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    // The acting role; the owner key (CLOCKIFY_OWNER_KEY) reads the workspace settings.
    const role = process.env.CLOCKIFY_ROLE ?? "owner";
    if (!["owner", "admin", "team_manager", "project_manager", "member"].includes(role)) throw new Error("Unknown role " + role);
    const settingsKey = process.env.CLOCKIFY_OWNER_KEY ?? key;
    const ws = DEVELOPER_WORKSPACE;
    if (!key || !values.batch || !values.out) throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --batch <name> --out <file>");
    const batch = (await import("./repeat-batches.mjs")).batches[values.batch];
    if (!batch) throw new Error("Unknown batch " + values.batch);
    await settingsLockFree();
    const before = await workspaceSettings(settingsKey, ws);
    run.started = true;
    const me = await fetch(`${API}/user`, { headers: { "X-Api-Key": key } }).then((r) => r.json());
    const pm = process.env.CLOCKIFY_PM_API_KEY
        ? await fetch(`${API}/user`, { headers: { "X-Api-Key": process.env.CLOCKIFY_PM_API_KEY } }).then((r) => r.json()) : null;
    const probe = createProbe({ key, ws, setupKey: settingsKey });
    const mark = "zz-measure-m-repeat-" + values.batch + "-" + Date.now().toString(36);
    let failure = null;
    try {
        await batch({ ...probe, me: me.id, pm: pm?.id, mark, info: before.info, allowApprovals: values["allow-permanent-approval-history"] });
    } catch (error) {
        failure = error;
        console.error("batch stopped:", error.message);
    } finally {
        const left = [];
        for (const undo of probe.made.reverse()) {
            try {
                const result = await undo();
                if (result && result.status >= 300 && ![400, 404].includes(result.status)) left.push(result.status);
            } catch (error) { left.push(error.message); }
        }
        console.log(left.length ? "cleanup INCOMPLETE: " + left.join(", ") : "cleanup complete.");
    }
    if (existsSync(LOCK)) run.lockSeen = true;
    const after = await workspaceSettings(settingsKey, ws);
    const unchanged = fingerprint(before.settings) === fingerprint(after.settings);
    if (!unchanged || run.lockSeen) console.error("workspace settings changed or were locked during the batch: discard and redo it");
    const redact = redactor(ws);
    redact(ws);
    writeFileSync(values.out, JSON.stringify({
        description: "The same write sent twice on developer.clockify.me with one API key (batch " + values.batch + "). " +
            "Acting role: " + role + ". Rows repeat.<label>.first and .second are identical requests; .after-first and .after-second read the affected " +
            "state after each (a count of marked records or a hash of the record). Every record made was removed.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/repeat-probe.mjs",
        context: { role, plan: before.plan, tokenType: "apiKey",
            settings: { unchanged, lockSeen: run.lockSeen, before: redact(before.settings), after: redact(after.settings) } },
        rows: probe.rows,
        skipped: probe.skipped,
    }, null, 1) + "\n");
    if (failure || !unchanged || run.lockSeen) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
