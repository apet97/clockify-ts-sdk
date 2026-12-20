#!/usr/bin/env node
// Measures how developer.clockify.me treats calls made with an add-on installation token (X-Addon-Token):
//   claims  the installation token's claims, IDs replaced by placeholders, no signature
//   scopes  every official operation once with a token whose manifest declares only some scopes
//   rate    a read ramp up to 200 requests a second, then a burst of marked tag creates read back with the
//           owner API key; every tag that landed is deleted again
//
// Usage: CLOCKIFY_ADDON_TOKEN_FILE=<file> CLOCKIFY_DEV_API_KEY=… node scripts/live/addon-token-probe.mjs
//          <claims|scopes|rate> --workspace <id> --out <file> [--scopes A,B,…] [--official <openapi.json>]
// Tokens and keys are read from the file and the environment only and never written.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import catalog from "../../spec/surface/operation-parity.json" with { type: "json" };

const DEVELOPER_WORKSPACE = "69bda6b317a0c5babe34b4ff";
const DUMMY = "5f0000000000000000000001";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Wait until the i-th request of a stage is due, so timer overhead does not lower the rate.
const due = (start, i, rate) => sleep(Math.max(0, start + (i * 1000) / rate - Date.now()));
const LOCK = homedir() + "/clockify-platform/mission/runs/R12/settings.lock";

// Writes wait while the settings agent holds its lock.
async function unlocked() {
    while (existsSync(LOCK)) await sleep(5000);
}

// The workspace settings and plan that every answer of a batch depends on.
// Clockify returns some lists (working days, approval roles) in varying order; order is not a setting.
function canonical(value) {
    if (Array.isArray(value)) {
        const items = value.map(canonical);
        return items.every((v) => typeof v !== "object" || v === null) ? items.toSorted() : items;
    }
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, canonical(v)]));
    return value;
}

export function settingsOf(info) {
    return canonical({ plan: info.featureSubscriptionType, settings: info.workspaceSettings });
}

export function claimsOf(token) {
    const part = String(token).split(".")[1];
    if (!part) throw new Error("Not a JWT");
    return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
}

// Keep the claim names, URLs, roles and times; IDs become placeholders through the redactor.
export function describeClaims(claims) {
    const out = {};
    for (const [k, v] of Object.entries(claims).sort(([a], [b]) => a.localeCompare(b))) out[k] = v;
    if (typeof out.jti === "string") out.jti = "<" + out.jti.length + " characters>";
    if (Number.isInteger(claims.exp) && Number.isInteger(claims.iat)) out.lifetimeSeconds = claims.exp - claims.iat;
    return out;
}

// The add-on ID in a scope refusal is replaced as addon-scopes.json does.
export function scrub(message) {
    return typeof message === "string" ? message.replace(/Addon with id [a-f0-9]{24}/g, "Addon with id <id>") : message;
}

async function parse(response) {
    const text = await response.text();
    try { return { text, data: text ? JSON.parse(text) : null }; } catch { return { text, data: null }; }
}

function answerOf(status, data, text) {
    if (status < 300) return null;
    if (data && typeof data === "object" && !Array.isArray(data))
        return { code: data.code ?? null, message: scrub(typeof data.message === "string" ? data.message : null) };
    return text ? { text: scrub(text.slice(0, 300)) } : null;
}

const services = { "https://api.clockify.me/api": "backendUrl", "https://reports.api.clockify.me": "reportsUrl" };

export function officialOperations(official) {
    const out = [];
    for (const [path, item] of Object.entries(official.paths)) {
        for (const method of ["get", "post", "put", "patch", "delete"]) {
            const op = item[method];
            if (!op?.operationId) continue;
            const server = (op.servers ?? item.servers ?? official.servers)?.[0]?.url;
            out.push({ operationId: op.operationId, method: method.toUpperCase(), officialPath: path, server });
        }
    }
    return out;
}

async function main() {
    const [mode, ...rest] = process.argv.slice(2);
    const { values } = parseArgs({ args: rest, options: {
        workspace: { type: "string" }, out: { type: "string" }, scopes: { type: "string" }, official: { type: "string" },
        top: { type: "string", default: "300" }, part: { type: "string", default: "both" } } });
    const ws = values.workspace;
    if (ws !== DEVELOPER_WORKSPACE) throw new Error("Not the developer workspace");
    const token = readFileSync(process.env.CLOCKIFY_ADDON_TOKEN_FILE, "utf8").trim();
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    if (!token || !key || !values.out) throw new Error("usage: see the header");
    const claims = claimsOf(token);
    if (claims.workspaceId !== ws) throw new Error("The token is not for the developer workspace");
    const redact = redactor(ws);
    redact(ws);
    const owner = { "X-Api-Key": key, "Content-Type": "application/json" };
    await unlocked();
    const info = await fetch(`https://developer.clockify.me/api/v1/workspaces/${ws}`, { headers: owner }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const before = settingsOf(info);
    // After the batch: the same settings, or the recording is discarded and the batch run again.
    let afterSnapshot;
    async function unchanged() {
        const now = await fetch(`https://developer.clockify.me/api/v1/workspaces/${ws}`, { headers: owner }).then((r) => r.json());
        const after = settingsOf(now);
        afterSnapshot = after;
        if (!isDeepStrictEqual(after, before)) {
            const keys = Object.keys({ ...before.settings, ...after.settings })
                .filter((k) => !isDeepStrictEqual(before.settings?.[k], after.settings?.[k]));
            throw new Error("Workspace settings changed during the batch (" + keys.join(", ") + "); discard and redo it");
        }
    }
    const addon = { "X-Addon-Token": token, "Content-Type": "application/json" };
    const base = { backendUrl: claims.backendUrl, reportsUrl: claims.reportsUrl };
    const header = (description) => ({ description, environment: "developer", recordedAt: new Date().toISOString(),
        producer: "scripts/live/addon-token-probe.mjs " + mode,
        // An installation token acts as the add-on's own user and has no workspace role.
        context: { role: null, installedBy: "owner", plan, tokenType: "addon", workspaceSettings: { before: redact(before), after: redact(afterSnapshot) } } });

    if (mode === "claims") {
        const read = await fetch(`${base.backendUrl}/v1/workspaces/${ws}`, { headers: addon });
        const body = await parse(read);
        const me = await fetch("https://developer.clockify.me/api/v1/user", { headers: owner }).then((r) => r.json());
        const members = await fetch(`https://developer.clockify.me/api/v1/workspaces/${ws}/users?page-size=200`, { headers: owner }).then((r) => r.json());
        const holder = Array.isArray(members) ? members.find((m) => m.id === claims.user) : undefined;
        const identity = { userIsInstallingOwner: claims.user === me.id, userIsWorkspaceMember: Boolean(holder),
            ...(holder && { userStatus: holder.status }) };
        await unchanged();
        writeFileSync(values.out, JSON.stringify({ ...header("Claims of an add-on installation token on developer.clockify.me, " +
            "IDs replaced by placeholders, and the answer of workspaces.get to that token."),
        claims: redact(describeClaims(claims)), identity, check: redact({ status: read.status, answer: answerOf(read.status, body.data, body.text) }) }, null, 1) + "\n");
        console.log(JSON.stringify(redact(describeClaims(claims))), read.status);
        return;
    }

    if (mode === "scopes") {
        const official = JSON.parse(readFileSync(values.official, "utf8"));
        const declared = (values.scopes ?? "").split(",").filter(Boolean).sort();
        // The official operationIds differ from the catalog's for some routes; match by method and path shape.
        const shape = (method, path) => method + " " + path.replace(/^\/v1/, "").replace(/\{[^}]+\}/g, "{}");
        const byRoute = new Map(catalog.operations.map((op) => [shape(op.method, op.path), op]));
        const answers = [];
        const created = [];
        await unlocked();
        for (const op of officialOperations(official)) {
            const entry = byRoute.get(shape(op.method, op.officialPath));
            const service = services[op.server];
            if (!entry || !service) {
                answers.push({ operationId: op.operationId, method: op.method, path: entry?.path ?? op.officialPath, skipped: "no " +
                    (entry ? "add-on base URL for " + op.server : "catalog entry") });
                continue;
            }
            const filled = op.officialPath.replace(/\{([^}]+)\}/g, (_, name) => name === "workspaceId" ? ws : DUMMY);
            const body = ["POST", "PUT", "PATCH"].includes(op.method) ? "{}" : undefined;
            if (op.method !== "GET" && ws !== DEVELOPER_WORKSPACE) throw new Error("Refusing a write outside the developer workspace");
            let response, text, data;
            try {
                response = await fetch(base[service] + filled, { method: op.method, headers: addon, body, signal: AbortSignal.timeout(30_000) });
                ({ text, data } = await parse(response));
            } catch (error) {
                answers.push({ operation: entry.sdk.slice(7), operationId: entry.operationId, method: op.method, path: entry.path,
                    skipped: "no answer within 30 s: " + String(error.name) });
                continue;
            }
            if (op.method === "POST" && response.status < 300 && typeof data?.id === "string") created.push({ op: op.operationId, id: data.id });
            answers.push(redact({ operation: entry.sdk.slice(7), operationId: entry.operationId, officialOperationId: op.operationId, method: op.method, path: entry.path,
                service: service === "backendUrl" ? "regular" : "reports",
                partial: { status: response.status, ...(answerOf(response.status, data, text) ?? {}) } }));
            await sleep(120);
        }
        for (const item of created) console.log("CREATED", item.op, "(clean up)");
        await unchanged();
        writeFileSync(values.out, JSON.stringify({ ...header("Answers of developer.clockify.me to one add-on installation token " +
            "whose manifest declares only the listed scopes. Each official operation was called once with placeholder IDs " +
            "and an empty JSON body for writes."), scopes: declared, answers, created: created.length }, null, 1) + "\n");
        const tally = {};
        for (const a of answers) { const k = a.skipped ? "skipped" : String(a.partial.status); tally[k] = (tally[k] ?? 0) + 1; }
        console.log(JSON.stringify(tally));
        return;
    }

    if (mode === "rate") {
        const rows = [];
        const t0 = Date.now();
        const keep = (response) => Object.fromEntries([...response.headers].filter(([k]) =>
            !["set-cookie", "cf-ray", "date", "report-to", "nel"].includes(k)));
        async function send(kind, method, url, body, stage) {
            const sent = Date.now() - t0;
            let response;
            try { response = await fetch(url, { method, headers: addon, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000) }); }
            catch (error) { rows.push({ kind, stage, sentMs: sent, error: String(error.message).slice(0, 120) }); return; }
            const { text, data } = await parse(response);
            const row = { kind, stage, sentMs: sent, doneMs: Date.now() - t0, method, status: response.status };
            if (response.status === 429) Object.assign(row, { headers: keep(response), body: scrub(text) });
            else if (response.status >= 300) row.answer = answerOf(response.status, data, text);
            if (kind === "write") { row.name = body.name; if (data?.id) row.id = data.id; }
            rows.push(row);
            return response.status;
        }
        // Reads: projects.list (PROJECT_READ), evenly spaced in each stage, one second per stage.
        const readUrl = `${base.backendUrl}/v1/workspaces/${ws}/projects?page-size=1`;
        const top = Number(values.top);
        const stages = [10, 25, 40, 50, 60, 75, 100, 150, 200, 250, 300].filter((r) => r <= top);
        let backoff = 0;
        for (const rate of values.part === "writes" ? [] : stages) {
            const pending = [];
            const start = Date.now();
            for (let i = 0; i < rate; i++) {
                await due(start, i, rate);
                pending.push(send("read", "GET", readUrl, undefined, rate));
            }
            const statuses = await Promise.all(pending);
            const limited = statuses.filter((s) => s === 429).length;
            console.log("read stage", rate, "429s:", limited);
            if (limited) {
                const retry = rows.findLast((r) => r.status === 429)?.headers?.["retry-after"];
                backoff = retry && Number(retry) > 0 ? Math.min(Number(retry) * 1000, 10_000) : Math.min((backoff || 500) * 2, 10_000);
            } else backoff = 0;
            await sleep(Math.max(backoff, 1500));
        }
        // Writes: one burst of marked tag creates at the top rate, then a read-back of every name with the owner key.
        if (values.part === "reads") {
            await unchanged();
            writeFileSync(values.out, JSON.stringify({ ...header("X-Addon-Token request rate on developer.clockify.me: " +
                "projects.list reads in one-second stages up to the top rate."), readUrl: "/workspaces/{workspaceId}/projects?page-size=1",
            stages, rows: redact(rows) }, null, 1) + "\n");
            const tally = {};
            for (const r of rows) { const k = r.stage + ":" + (r.status ?? "error"); tally[k] = (tally[k] ?? 0) + 1; }
            console.log(JSON.stringify(tally));
            return;
        }
        await unlocked();
        const mark = "zz-measure-addon-token-" + Date.now().toString(36) + "-";
        const writes = [];
        const count = top;
        const start = Date.now();
        for (let i = 0; i < count; i++) {
            await due(start, i, top);
            writes.push(send("write", "POST", `${base.backendUrl}/v1/workspaces/${ws}/tags`, { name: mark + i }, top));
        }
        await Promise.all(writes);
        await sleep(3000);
        const landed = new Map();
        for (let page = 1; page < 20; page++) {
            const list = await fetch(`https://developer.clockify.me/api/v1/workspaces/${ws}/tags?name=${encodeURIComponent(mark)}&page-size=200&page=${page}`,
                { headers: owner }).then((r) => r.json());
            for (const tag of list) if (tag.name.startsWith(mark)) landed.set(tag.name, tag.id);
            if (list.length < 200) break;
        }
        for (const row of rows) if (row.kind === "write") row.landed = landed.has(row.name);
        let left = 0;
        for (const id of landed.values()) {
            if (ws !== DEVELOPER_WORKSPACE) throw new Error("Refusing a write outside the developer workspace");
            const del = await fetch(`https://developer.clockify.me/api/v1/workspaces/${ws}/tags/${id}`, { method: "DELETE", headers: owner });
            if (del.status >= 300) left++;
            await sleep(60);
        }
        console.log("tags landed", landed.size, "cleanup failures", left);
        await unchanged();
        writeFileSync(values.out, JSON.stringify({ ...header("X-Addon-Token request rate on developer.clockify.me: projects.list " +
            "reads in one-second stages up to the top rate, then one burst of marked tag creates read back by name with the " +
            "owner API key. Every tag that landed was deleted."), readUrl: "/workspaces/{workspaceId}/projects?page-size=1",
        stages, rows: redact(rows), landed: landed.size, cleanupFailures: left }, null, 1) + "\n");
        const tally = {};
        for (const r of rows) { const k = r.kind + ":" + r.stage + ":" + (r.status ?? "error"); tally[k] = (tally[k] ?? 0) + 1; }
        console.log(JSON.stringify(tally));
        return;
    }
    throw new Error("mode must be claims, scopes or rate");
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
