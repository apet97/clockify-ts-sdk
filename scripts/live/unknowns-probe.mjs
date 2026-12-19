#!/usr/bin/env node
// Measures three behaviours add-ons depend on that the model left unknown,
// in the developer workspace with one owner API key. Synthetic records only,
// everything removed again.
//
//   unknown-id  How a read or write naming an ID that does not exist is
//               answered (status, code, message), for the records add-ons use.
//   report-lag  How long after an entry is created, changed and deleted the
//               detailed report shows it (three rounds, polled every 250 ms).
//   rate        What one burst of concurrent reads above the documented
//               per-second limit is answered: status, code, message and the
//               retry headers. Run last and once, so the burst is short.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/unknowns-probe.mjs --workspace <id> --out <file> [--burst 120]
// The key is read from the environment only and never written.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const REPORTS = "https://developer.clockify.me/report/v1";
// Well-formed IDs that name no record: 24 hexadecimal characters.
export const MISSING = "ffffffffffffffffffffffff";
const DAY = "2023-10-12";
const RETRY_HEADERS = ["retry-after", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset", "ratelimit", "ratelimit-policy"];

export function refusal(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return { code: data.code ?? null, message: typeof data.message === "string" ? data.message : null };
}

// Report lag: the first poll at which the report agreed with the write.
export function firstAgreement(polls, agree) {
    const hit = polls.find((p) => agree(p));
    return hit ? hit.afterMs : null;
}

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, out: { type: "string" }, burst: { type: "string", default: "120" } } });
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    if (!key || !values.workspace || !values.out) throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <id> --out <file>");
    const ws = values.workspace;
    const redact = redactor(ws);
    redact(ws);
    const rows = [];
    const headers = { "X-Api-Key": key, "Content-Type": "application/json" };
    async function raw(method, url, body) {
        const response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        return { response, data };
    }
    async function call(name, operationId, method, template, path, body, keep = () => null) {
        const { response, data } = await raw(method, `${BASE}/workspaces/${ws}${path}`, body);
        rows.push(redact({ case: name, operationId, method, path: "/workspaces/{workspaceId}" + template, status: response.status,
            request: { path: `/workspaces/${ws}${path}`, ...(body === undefined ? {} : { body }) },
            response: response.status < 300 ? keep(data) : refusal(data) }));
        await new Promise((r) => setTimeout(r, 150));
        return { status: response.status, data };
    }
    const must = async (...args) => {
        const result = await call(...args);
        if (result.status >= 300) throw new Error(`${args[0]} answered ${result.status}`);
        return result.data;
    };
    const info = await fetch(`${BASE}/workspaces/${ws}`, { headers: { "X-Api-Key": key } }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const tag = "zz-unknowns-" + Date.now().toString(36);
    const made = { entries: [] };
    const lag = [];
    let rate = null;
    try {
        const project = await must("project", "createProject", "POST", "/projects", "/projects", { name: tag, isPublic: false },
            (d) => ({ id: d.id }));
        made.project = project.id;
        const P = project.id;
        // Unknown IDs, one per record kind add-ons commonly read or reference.
        await call("missing.project", "getProjectById", "GET", "/projects/{projectId}", `/projects/${MISSING}`);
        await call("missing.project-tasks", "findTasksOnProject", "GET", "/projects/{projectId}/tasks", `/projects/${MISSING}/tasks`);
        await call("missing.task", "getTaskById", "GET", "/projects/{projectId}/tasks/{taskId}", `/projects/${P}/tasks/${MISSING}`);
        await call("missing.client", "getWorkspacesWorkspaceIdClientsClientId", "GET", "/clients/{clientId}", `/clients/${MISSING}`);
        await call("missing.tag", "getWorkspacesWorkspaceIdTagsTagId", "GET", "/tags/{tagId}", `/tags/${MISSING}`);
        await call("missing.entry", "getWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "GET", "/time-entries/{timeEntryId}", `/time-entries/${MISSING}`);
        await call("missing.webhook", "getWebhookById", "GET", "/webhooks/{webhookId}", `/webhooks/${MISSING}`);
        await call("missing.invoice", "getInvoiceById", "GET", "/invoices/{invoiceId}", `/invoices/${MISSING}`);
        await call("missing.entry-project", "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", "/time-entries",
            { start: `${DAY}T08:00:00Z`, end: `${DAY}T08:10:00Z`, description: tag, projectId: MISSING });
        await call("missing.entry-update", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "PUT", "/time-entries/{timeEntryId}", `/time-entries/${MISSING}`,
            { start: `${DAY}T08:00:00Z`, end: `${DAY}T08:10:00Z`, description: tag, projectId: P });
        await call("missing.entry-delete", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE", "/time-entries/{timeEntryId}", `/time-entries/${MISSING}`);
        // Report lag after create, update and delete.
        const report = async (id) => {
            const { response, data } = await raw("POST", `${REPORTS}/workspaces/${ws}/reports/detailed`, {
                dateRangeStart: `${DAY}T00:00:00Z`, dateRangeEnd: `${DAY}T23:59:59Z`,
                detailedFilter: { page: 1, pageSize: 200 }, description: tag,
            });
            if (response.status !== 200) return { status: response.status };
            const row = (data?.timeentries ?? []).find((e) => e._id === id || e.id === id);
            return { status: 200, present: !!row, description: row?.description ?? null };
        };
        const poll = async (id, agree) => {
            const t0 = Date.now();
            const polls = [];
            while (Date.now() - t0 < 60_000) {
                const r = await report(id);
                polls.push({ afterMs: Date.now() - t0, ...r });
                if (agree(r)) break;
                await new Promise((res) => setTimeout(res, 250));
            }
            return { agreedAfterMs: firstAgreement(polls, agree), polls: polls.length };
        };
        for (let round = 0; round < 3; round++) {
            const hour = String(9 + round).padStart(2, "0");
            const entry = await must(`lag.${round}.create`, "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", "/time-entries",
                { start: `${DAY}T${hour}:00:00Z`, end: `${DAY}T${hour}:20:00Z`, description: tag, projectId: P }, (d) => ({ id: d.id }));
            made.entries.push(entry.id);
            const created = await poll(entry.id, (r) => r.present);
            await must(`lag.${round}.update`, "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "PUT", "/time-entries/{timeEntryId}", `/time-entries/${entry.id}`,
                { start: `${DAY}T${hour}:00:00Z`, end: `${DAY}T${hour}:20:00Z`, description: tag + "-changed", projectId: P }, (d) => ({ id: d.id }));
            const updated = await poll(entry.id, (r) => r.description === tag + "-changed");
            await must(`lag.${round}.delete`, "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE", "/time-entries/{timeEntryId}", `/time-entries/${entry.id}`);
            made.entries = made.entries.filter((x) => x !== entry.id);
            const deleted = await poll(entry.id, (r) => r.status === 200 && !r.present);
            lag.push({ round, created, updated, deleted });
        }
        // One short burst of concurrent reads above the documented limit.
        const n = Number(values.burst);
        const started = Date.now();
        const answers = await Promise.all(Array.from({ length: n }, () =>
            fetch(`${BASE}/workspaces/${ws}/tags?page-size=1`, { headers: { "X-Api-Key": key } }).then(async (r) => {
                const text = await r.text();
                let data = null;
                try { data = JSON.parse(text); } catch { data = null; }
                return { status: r.status, at: Date.now() - started, headers: Object.fromEntries(RETRY_HEADERS
                    .filter((h) => r.headers.has(h)).map((h) => [h, r.headers.get(h)])), body: r.status === 429 ? refusal(data) ?? text.slice(0, 200) : null };
            }, () => ({ status: 0, at: Date.now() - started }))));
        const refused = answers.filter((a) => a.status === 429);
        const statuses = {};
        for (const a of answers) statuses[a.status] = (statuses[a.status] ?? 0) + 1;
        rate = { sent: n, spanMs: Math.max(...answers.map((a) => a.at)), statuses,
            refusals: refused.slice(0, 3), headerNamesOnRefusal: [...new Set(refused.flatMap((a) => Object.keys(a.headers)))].sort(),
            headerNamesOnSuccess: [...new Set(answers.filter((a) => a.status === 200).flatMap((a) => Object.keys(a.headers)))].sort() };
    } finally {
        for (const id of made.entries) await call("cleanup.entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE", "/time-entries/{timeEntryId}", `/time-entries/${id}`);
        if (made.project) {
            await call("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${made.project}`, { archived: true });
            await call("cleanup.project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${made.project}`);
        }
    }
    const recording = {
        description: "Answers to unknown IDs, detailed-report lag after entry writes and one concurrent read burst, recorded on " +
            "developer.clockify.me with one owner API key. The unknown ID is a well-formed 24-character hexadecimal ID that names " +
            "no record. Report lag was polled every 250 ms for three create/update/delete rounds. Every record was removed.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/unknowns-probe.mjs",
        context: { role: "owner", plan, tokenType: "apiKey" },
        reportLag: lag,
        rateBurst: rate,
        rows,
    };
    writeFileSync(values.out, JSON.stringify(recording, null, 1) + "\n");
    console.log(JSON.stringify({ rows: rows.length, lag, rate: rate && { ...rate, refusals: rate.refusals.length } }));
    console.log(`cleanup ${rows.filter((r) => r.case.startsWith("cleanup.")).every((r) => r.status < 300) ? "complete" : "INCOMPLETE"}.`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
