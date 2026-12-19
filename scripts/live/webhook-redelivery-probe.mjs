#!/usr/bin/env node
// Records how Clockify redelivers a workspace webhook that the receiver refuses.
//
// One owner API key, synthetic records only, everything removed again. The
// probe starts a local receiver, which the caller exposes through the
// mission's named tunnel. It registers one NEW_TIME_ENTRY workspace webhook
// per trial, each with its own receiver path, then creates synthetic time
// entries in a far-past window. Every webhook sees the same events, and each
// trial answers every attempt the same way: 500, 429, 404, or no answer at
// all (timeout). Each attempt is logged with its arrival time. After the
// observation window the probe reads Clockify's own delivery status and log
// for each webhook, then deletes the webhooks and entries.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/webhook-redelivery-probe.mjs \
//   --workspace <id> --out <file> --public https://<tunnel host> --port <local port> [--minutes 40]
// The key is read from the environment only and never written. Signature,
// Idempotency-Key and body values are not recorded: only their presence,
// a short distinctness label and the redacted entry identifier.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
export const TRIALS = Object.freeze({ s500: 500, s429: 429, s404: 404, timeout: null });
// Hold an unanswered attempt at most this long; Clockify or the tunnel closes it first.
const HOLD_MS = 10 * 60_000;

// The receiver: each trial path answers with its fixed status, other paths 200.
export function receiver({ nonce, now = Date.now, log }) {
    const prefix = `/zz-redelivery/${nonce}/`;
    return createServer((req, res) => {
        const at = now();
        const chunks = [];
        req.on("data", (c) => { if (chunks.length < 64) chunks.push(c); });
        req.on("end", () => {
            const url = new URL(req.url, "http://receiver.invalid");
            if (!url.pathname.startsWith(prefix)) {
                log({ kind: "other", at, method: req.method });
                res.writeHead(200).end();
                return;
            }
            const trial = url.pathname.slice(prefix.length);
            if (trial === "ping") { res.writeHead(200, { "content-type": "text/plain" }).end("ok"); return; }
            if (!Object.hasOwn(TRIALS, trial)) { res.writeHead(200).end(); return; }
            let body = null;
            try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { body = null; }
            const key = req.headers["idempotency-key"];
            const attempt = {
                kind: "attempt", trial, at, method: req.method,
                eventType: req.headers["clockify-webhook-event-type"] ?? null,
                signature: typeof req.headers["clockify-signature"] === "string",
                idempotencyKey: typeof key === "string" ? createHash("sha256").update(key).digest("hex").slice(0, 12) : null,
                entryId: typeof body?.id === "string" ? body.id : null,
                userAgent: req.headers["user-agent"] ?? null,
            };
            const status = TRIALS[trial];
            if (status !== null) {
                res.writeHead(status, { "content-type": "application/json" }).end("{}");
                log({ ...attempt, answered: status });
                return;
            }
            // No answer: note when the sender gives up and closes the connection.
            const timer = setTimeout(() => res.destroy(), HOLD_MS);
            res.on("close", () => {
                clearTimeout(timer);
                log({ ...attempt, answered: null, closedAfterMs: now() - at });
            });
        });
    });
}

// Attempts per (trial, entry), with the gap before each attempt in seconds.
export function schedule(attempts) {
    const groups = new Map();
    for (const a of attempts) {
        const id = `${a.trial}|${a.entryId}`;
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(a);
    }
    return [...groups.entries()].map(([id, list]) => {
        list.sort((x, y) => x.at - y.at);
        const [trial, entryId] = id.split("|");
        return {
            trial, entryId, attempts: list.length,
            gapsSeconds: list.slice(1).map((a, i) => Math.round((a.at - list[i].at) / 1000)),
            distinctKeys: new Set(list.map((a) => a.idempotencyKey)).size,
            closedAfterMs: list.map((a) => a.closedAfterMs).filter((v) => v !== undefined),
        };
    });
}

async function main() {
    const { values } = parseArgs({ options: {
        workspace: { type: "string" }, out: { type: "string" }, public: { type: "string" },
        port: { type: "string" }, minutes: { type: "string", default: "40" },
        // Finish a run whose process stopped: read and remove the records named <tag>-*,
        // merging the receiver logs (JSONL files, comma-separated) it kept.
        adopt: { type: "string" }, attempts: { type: "string" },
    } });
    if (values.adopt) return adopt(values);
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    if (!key || !values.workspace || !values.out || !values.public || !values.port) {
        throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <id> --out <file> --public <https url> --port <n>");
    }
    const ws = values.workspace;
    const redact = redactor(ws);
    redact(ws);
    const nonce = randomBytes(8).toString("hex");
    const events = [];
    const log = (e) => { events.push(e); writeFileSync(values.out + ".attempts.jsonl", events.map((x) => JSON.stringify(x)).join("\n") + "\n"); };
    const server = receiver({ nonce, log });
    await new Promise((resolve) => server.listen(Number(values.port), "127.0.0.1", resolve));
    const publicBase = values.public.replace(/\/$/, "") + `/zz-redelivery/${nonce}/`;
    for (let i = 0; ; i++) {
        const ok = await fetch(publicBase + "ping").then((r) => r.ok, () => false);
        if (ok) break;
        if (i > 40) throw new Error("The public receiver URL does not reach this receiver");
        await new Promise((r) => setTimeout(r, 3000));
    }
    const rows = [];
    async function call(name, operationId, method, template, path, body, query) {
        const qs = query ? "?" + new URLSearchParams(query) : "";
        const response = await fetch(`${BASE}/workspaces/${ws}${path}${qs}`, {
            method, headers: { "X-Api-Key": key, "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        const clean = (value) => {
            if (Array.isArray(value)) return value.map(clean);
            if (!value || typeof value !== "object") return value;
            const out = {};
            for (const [k, v] of Object.entries(value)) {
                if (k === "authToken" || k === "requestBody" || k === "url") out[k] = v == null ? v : "redacted";
                else out[k] = clean(v);
            }
            return out;
        };
        const sentBody = body?.url ? { ...body, url: "redacted" } : body;
        rows.push(redact({ case: name, operationId, method, path: "/workspaces/{workspaceId}" + template, status: response.status,
            at: new Date().toISOString(),
            request: { path: `/workspaces/${ws}${path}`, ...(query ? { query } : {}), ...(body === undefined ? {} : { body: sentBody }) },
            response: response.status < 300 ? clean(data) : (data && typeof data === "object" ? { code: data.code ?? null } : null) }));
        if (response.status >= 300 && !name.startsWith("cleanup.")) throw new Error(`${name} answered ${response.status}`);
        return data;
    }
    const info = await fetch(`${BASE}/workspaces/${ws}`, { headers: { "X-Api-Key": key } }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const tag = "zz-redeliv-" + Date.now().toString(36);
    const hooks = {};
    const entries = [];
    let project;
    const started = Date.now();
    try {
        // The workspace requires a project on every entry.
        project = (await call("project", "createProject", "POST", "/projects", "/projects", { name: tag, isPublic: false })).id;
        for (const trial of Object.keys(TRIALS)) {
            const hook = await call(`webhook.${trial}`, "createWebhook", "POST", "/webhooks", "/webhooks", {
                name: `${tag}-${trial}`.slice(0, 30), url: publicBase + trial,
                triggerSourceType: "WORKSPACE_ID", triggerSource: [ws], webhookEvent: "NEW_TIME_ENTRY",
            });
            hooks[trial] = hook.id;
        }
        for (const [n, hour] of [[0, 10], [1, 12]]) {
            if (n) await new Promise((r) => setTimeout(r, 120_000));
            const entry = await call(`entry.${n}`, "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", "/time-entries",
                { start: `2023-10-11T${hour}:00:00Z`, end: `2023-10-11T${hour}:30:00Z`, description: tag, projectId: project });
            entries.push(entry.id);
        }
        const until = started + Number(values.minutes) * 60_000;
        while (Date.now() < until) {
            await new Promise((r) => setTimeout(r, 30_000));
            const s = schedule(events.filter((e) => e.kind === "attempt"));
            console.log(new Date().toISOString(), s.map((x) => `${x.trial}:${x.attempts}[${x.gapsSeconds.join(",")}]`).join(" "));
        }
        for (const trial of Object.keys(TRIALS)) {
            const at = `/webhooks/${hooks[trial]}`;
            await call(`status.${trial}`, "getWebhookEventStatusesWithLatestLog", "GET", "/webhooks/{webhookId}/statuses",
                at + "/statuses", undefined, { page: "0", size: "50" });
            await call(`logs.${trial}`, "getWebhookLogs", "POST", "/webhooks/{webhookId}/logs", at + "/logs",
                { sortByNewest: false, status: "ALL" }, { page: "0", size: "100" });
            await call(`hook.${trial}`, "getWebhookById", "GET", "/webhooks/{webhookId}", at);
        }
    } finally {
        for (const trial of Object.keys(hooks)) {
            await call(`cleanup.webhook.${trial}`, "deleteWebhook", "DELETE", "/webhooks/{webhookId}", `/webhooks/${hooks[trial]}`);
        }
        for (const id of entries) {
            await call("cleanup.entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE",
                "/time-entries/{timeEntryId}", `/time-entries/${id}`);
        }
        if (project) {
            await call("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${project}`, { archived: true });
            await call("cleanup.project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${project}`);
        }
        server.closeAllConnections?.();
        server.close();
    }
    const attempts = events.filter((e) => e.kind === "attempt").map((e) => redact({ ...e, at: new Date(e.at).toISOString(),
        sinceStartSeconds: Math.round((e.at - started) / 1000) }));
    const recording = {
        description: "Redelivery of refused workspace webhooks, recorded on developer.clockify.me with one owner API key. " +
            "Four NEW_TIME_ENTRY webhooks, one per trial, each pointed at a receiver path that answers every attempt with " +
            "500, 429 or 404, or never answers (timeout). Two synthetic entries on a synthetic project, 2 minutes apart, fired each webhook; attempts " +
            `were observed for ${values.minutes} minutes from the first call. Every record was removed.`,
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/webhook-redelivery-probe.mjs",
        context: { role: "owner", plan, tokenType: "apiKey" },
        observedMinutes: Number(values.minutes),
        trials: Object.fromEntries(Object.entries(TRIALS).map(([k, v]) => [k, v === null ? "no answer" : v])),
        attempts,
        schedule: schedule(attempts.map((a) => ({ ...a, at: Date.parse(a.at) }))),
        rows,
    };
    writeFileSync(values.out, JSON.stringify(recording, null, 1) + "\n");
    console.log(`Recorded ${attempts.length} attempts and ${rows.length} calls; cleanup ${rows.filter((r) => r.case.startsWith("cleanup.")).every((r) => r.status < 300) ? "complete" : "INCOMPLETE"}.`);
}

function caller(ws, key, redact, rows) {
    const clean = (value) => {
        if (Array.isArray(value)) return value.map(clean);
        if (!value || typeof value !== "object") return value;
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (k === "authToken" || k === "requestBody" || k === "url" || k === "responseBody") out[k] = v == null ? v : "redacted";
            else out[k] = clean(v);
        }
        return out;
    };
    return async function call(name, operationId, method, template, path, body, query) {
        const qs = query ? "?" + new URLSearchParams(query) : "";
        const response = await fetch(`${BASE}/workspaces/${ws}${path}${qs}`, {
            method, headers: { "X-Api-Key": key, "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        rows.push(redact({ case: name, operationId, method, path: "/workspaces/{workspaceId}" + template, status: response.status,
            at: new Date().toISOString(),
            request: { path: `/workspaces/${ws}${path}`, ...(query ? { query } : {}), ...(body === undefined ? {} : { body }) },
            response: response.status < 300 ? clean(data) : (data && typeof data === "object" ? { code: data.code ?? null } : null) }));
        if (response.status >= 300 && !name.startsWith("cleanup.")) throw new Error(`${name} answered ${response.status}`);
        return data;
    };
}

async function adopt(values) {
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    const ws = values.workspace, tag = values.adopt;
    if (!key || !ws || !values.out || !/^zz-redeliv-[a-z0-9]+$/.test(tag)) throw new Error("usage: --adopt zz-redeliv-<id> --workspace <id> --out <file>");
    const info = await fetch(`${BASE}/workspaces/${ws}`, { headers: { "X-Api-Key": key } }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const redact = redactor(ws);
    redact(ws);
    const rows = [];
    const call = caller(ws, key, redact, rows);
    const list = await call("hooks", "getWebhooksOnWorkspace", "GET", "/webhooks", "/webhooks");
    const hooks = Object.fromEntries(list.webhooks.filter((h) => h.name.startsWith(tag + "-")).map((h) => [h.name.slice(tag.length + 1), h.id]));
    const projects = await call("projects", "getWorkspaceProjects", "GET", "/projects", "/projects", undefined, { name: tag, "page-size": "50" });
    const project = projects.find((p) => p.name === tag)?.id;
    const user = await fetch(`${BASE}/user`, { headers: { "X-Api-Key": key } }).then((r) => r.json());
    const entries = (await fetch(`${BASE}/workspaces/${ws}/user/${user.id}/time-entries?start=2023-10-11T00:00:00Z&end=2023-10-12T00:00:00Z&description=${tag}`,
        { headers: { "X-Api-Key": key } }).then((r) => r.json())).filter((e) => e.description === tag).map((e) => e.id);
    const logs = {};
    try {
        for (const trial of Object.keys(hooks)) {
            const at = `/webhooks/${hooks[trial]}`;
            await call(`status.${trial}`, "getWebhookEventStatusesWithLatestLog", "GET", "/webhooks/{webhookId}/statuses",
                at + "/statuses", undefined, { page: "0", size: "50" });
            logs[trial] = await call(`logs.${trial}`, "getWebhookLogs", "POST", "/webhooks/{webhookId}/logs", at + "/logs",
                { sortByNewest: false, status: "ALL" }, { page: "0", size: "100" });
            await call(`hook.${trial}`, "getWebhookById", "GET", "/webhooks/{webhookId}", at);
        }
    } finally {
        for (const trial of Object.keys(hooks)) {
            await call(`cleanup.webhook.${trial}`, "deleteWebhook", "DELETE", "/webhooks/{webhookId}", `/webhooks/${hooks[trial]}`);
        }
        for (const id of entries) {
            await call("cleanup.entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE", "/time-entries/{timeEntryId}", `/time-entries/${id}`);
        }
        if (project) {
            await call("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${project}`, { archived: true, name: tag });
            await call("cleanup.project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${project}`);
        }
    }
    const received = (values.attempts ?? "").split(",").filter(Boolean).flatMap((file) =>
        readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))).filter((e) => e.kind === "attempt");
    // Clockify's own log: one row per attempt, grouped by event.
    const serverSchedule = Object.entries(logs).flatMap(([trial, items]) => {
        const byEvent = new Map();
        for (const item of items ?? []) {
            if (!byEvent.has(item.webhookEventStatusId)) byEvent.set(item.webhookEventStatusId, []);
            byEvent.get(item.webhookEventStatusId).push(item);
        }
        return [...byEvent.values()].map((list) => {
            list.sort((a, b) => Date.parse(a.respondedAt) - Date.parse(b.respondedAt));
            return { trial, attempts: list.length, statusCodes: [...new Set(list.map((x) => x.statusCode))],
                gapsSeconds: list.slice(1).map((x, i) => Math.round((Date.parse(x.respondedAt) - Date.parse(list[i].respondedAt)) / 1000)),
                firstAt: list[0].respondedAt, lastAt: list.at(-1).respondedAt };
        });
    });
    const recording = {
        description: "Redelivery of refused workspace webhooks, recorded on developer.clockify.me with one owner API key. " +
            "Four NEW_TIME_ENTRY webhooks, one per trial, each pointed at a receiver path that answers every attempt with " +
            "500, 429 or 404, or never answers (timeout). Synthetic entries on a synthetic project fired each webhook. The " +
            "receiver process stopped once and was restarted on the same paths; while it was down the tunnel answered 502. " +
            "Clockify's own delivery log (logs.* rows) is the complete attempt record. Every record was removed.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/webhook-redelivery-probe.mjs",
        context: { role: "owner", plan, tokenType: "apiKey" },
        trials: Object.fromEntries(Object.entries(TRIALS).map(([k, v]) => [k, v === null ? "no answer" : v])),
        receiverSchedule: schedule(received).map((s) => redact(s)),
        serverSchedule,
        rows,
    };
    writeFileSync(values.out, JSON.stringify(recording, null, 1) + "\n");
    console.log(JSON.stringify(serverSchedule));
    console.log(`cleanup ${rows.filter((r) => r.case.startsWith("cleanup.")).every((r) => r.status < 300) ? "complete" : "INCOMPLETE"}.`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
