#!/usr/bin/env node
// Measures how Clockify's answers change with one workspace setting. One battery of calls runs for every role key at
// once (owner, admin, team manager, project manager, member): time entries with and without project, description and
// timer, an update and delete of an entry the owner seeded for the caller, detailed and summary report totals, a
// project read (rates), approval requests, entity creation (tag, client, project, task) and the feature lists
// (expenses, time off, scheduling, invoices). The settings snapshot (GET workspace) is taken before and after and
// stored with every row; a batch whose snapshot changed is refused. Developer workspace only; every record it makes is
// named zz-measure-m-settings- and removed again.
//
// Usage: node scripts/live/settings-variation-probe.mjs --label <setting=value> --out <file>
// Keys come from the environment (CLOCKIFY_OWNER_API_KEY, CLOCKIFY_ADMIN_API_KEY, CLOCKIFY_TEAM_MANAGER_API_KEY,
// CLOCKIFY_PROJECT_MANAGER_API_KEY, CLOCKIFY_REGULAR_MEMBER_API_KEY) and are never written.
import { writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { refusal } from "./unknowns-probe.mjs";

const API = "https://developer.clockify.me/api/v1";
const REPORTS = "https://developer.clockify.me/report/v1";
const DEVELOPER_WORKSPACE = "69bda6b317a0c5babe34b4ff";
const KEYS = { owner: "CLOCKIFY_OWNER_API_KEY", admin: "CLOCKIFY_ADMIN_API_KEY", team_manager: "CLOCKIFY_TEAM_MANAGER_API_KEY",
    project_manager: "CLOCKIFY_PROJECT_MANAGER_API_KEY", member: "CLOCKIFY_REGULAR_MEMBER_API_KEY" };
const DAY = "2021-03-08";
const at = (h, m) => `${DAY}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`;
const pick = (value, keys) => Object.fromEntries(keys.filter((k) => value && Object.hasOwn(value, k)).map((k) => [k, value[k]]));

// Keep only what the settings claims read.
export function projectResponse(kind, data) {
    if (data === null || typeof data !== "object") return data ?? null;
    if (kind === "report") {
        const totals = (data.totals ?? []).filter(Boolean).map((t) => pick(t, ["totalTime", "totalBillableTime", "entriesCount",
            "totalAmount", "amounts", "currency", "totalAmountByCurrency"]));
        const entries = (data.timeentries ?? []).map((e) => ({ duration: e.timeInterval?.duration, ...pick(e, ["amount", "rate", "currency",
            "hourlyRate", "costRate", "earnedRate", "approvalRequestId"]) }));
        const groups = (data.groupOne ?? []).map((g) => pick(g, ["duration", "amount", "amounts", "currency", "nameLowerCase"]));
        return { totals, ...(data.timeentries && { entries }), ...(data.groupOne && { groups }) };
    }
    if (kind === "workspace") return { currencies: (data.currencies ?? []).map((c) => pick(c, ["code", "isDefault"])) };
    if (Array.isArray(data)) return { count: data.length };
    if (Array.isArray(data.webhooks)) return { count: data.webhooks.length };
    return { ...pick(data, ["id", "projectId", "billable", "hourlyRate", "costRate", "estimate", "duration", "approvalStatus",
        "type", "count", "total"]), ...(data.timeInterval && { timeInterval: pick(data.timeInterval, ["start", "end", "duration"]) }) };
}

async function main() {
    const { values } = parseArgs({ options: { label: { type: "string" }, out: { type: "string" } } });
    if (!values.label || !values.out) throw new Error("usage: --label <setting=value> --out <file>");
    const ws = process.env.CLOCKIFY_WORKSPACE_ID;
    if (ws !== DEVELOPER_WORKSPACE) throw new Error("Not the developer workspace");
    const keys = Object.fromEntries(Object.entries(KEYS).map(([role, name]) => [role, process.env[name]]));
    if (Object.values(keys).some((k) => !k) || new Set(Object.values(keys)).size !== 5) throw new Error("missing or duplicate role key");
    const redact = redactor(ws);
    redact(ws);
    const rows = [];
    async function call(role, name, method, template, path, body, { base = API, kind } = {}) {
        if (!(base + `/workspaces/${ws}${path}`).startsWith(base + `/workspaces/${DEVELOPER_WORKSPACE}`)) throw new Error("outside workspace");
        const response = await fetch(`${base}/workspaces/${ws}${path}`, { method, redirect: "error",
            headers: { "X-Api-Key": keys[role], "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        const kept = response.status < 300 ? projectResponse(kind, data) : refusal(data) ?? (text ? { text: text.slice(0, 200) } : null);
        rows.push(redact({ case: name, role, method, path: (base === REPORTS ? "/reports" : "") + "/workspaces/{workspaceId}" + template,
            status: response.status, request: { path: `/workspaces/${ws}${path}`, ...(body && { body }) }, response: kept }));
        if (response.status === 429) console.info("429 on", name, role, response.headers.get("retry-after"));
        return { status: response.status, data };
    }
    const snapshot = async () => {
        const r = await fetch(`${API}/workspaces/${ws}`, { headers: { "X-Api-Key": keys.owner } });
        const d = await r.json();
        if (d?.id !== ws) throw new Error("unexpected workspace");
        return { plan: String(d.featureSubscriptionType).split("_")[0], settings: d.workspaceSettings, currencies: d.currencies.map((c) => pick(c, ["code", "isDefault"])) };
    };
    const before = await snapshot();
    const tag = "zz-measure-m-settings-" + Date.now().toString(36) + "-";
    const users = {};
    await Promise.all(Object.keys(keys).map(async (role) => {
        const r = await fetch(`${API}/user`, { headers: { "X-Api-Key": keys[role] } });
        users[role] = (await r.json()).id;
    }));
    const made = { entries: [], tags: [], clients: [], projects: [], tasks: [] };
    const remember = (list, r, role) => { if (r.status < 300 && r.data?.id) made[list].push({ id: r.data.id, role }); return r; };
    let projectId;
    try {
        const p = await call("owner", "setup.project", "POST", "/projects", "/projects",
            { name: tag + "project", isPublic: true, billable: true, hourlyRate: { amount: 10000 } });
        if (p.status !== 201) throw new Error("project create answered " + p.status);
        projectId = p.data.id;
        made.projects.push({ id: projectId, role: "owner" });
        const task = await call("owner", "setup.task", "POST", "/projects/{projectId}/tasks", `/projects/${projectId}/tasks`, { name: tag + "task" });
        remember("tasks", task, "owner");
        for (const [i, [s, e]] of [[[9, 0], [9, 7]], [[10, 0], [10, 22]]].entries()) {
            remember("entries", await call("owner", "setup.report-entry", "POST", "/time-entries", "/time-entries",
                { start: at(...s), end: at(...e), projectId, description: tag + "report-" + i, billable: true }), "owner");
        }
        // Each caller gets two seeded entries (update and delete) from the owner.
        const seeded = {};
        for (const role of Object.keys(keys)) {
            const body = (n) => ({ start: at(12, n), end: at(12, n + 5), projectId, description: tag + role + "-seed", billable: true });
            const a = remember("entries", await call("owner", "setup.seed", "POST", "/user/{userId}/time-entries", `/user/${users[role]}/time-entries`, body(0)), "owner");
            const b = remember("entries", await call("owner", "setup.seed", "POST", "/user/{userId}/time-entries", `/user/${users[role]}/time-entries`, body(10)), "owner");
            seeded[role] = [a.data?.id, b.data?.id];
        }
        await new Promise((r) => setTimeout(r, 2500));
        const range = { dateRangeStart: `${DAY}T00:00:00Z`, dateRangeEnd: `${DAY}T23:59:59Z`, projects: { ids: [projectId], contains: "CONTAINS" },
            exportType: "JSON" };
        const reads = new Set(["report.detailed", "report.summary", "report.summary-rounded", "report.detailed-rounded", "project.get", "workspace.get", "approvals.list",
            "feature.expenses", "feature.time-off", "feature.scheduling", "feature.invoices"]);
        const named = (name, f) => Object.assign(f, { named: name });
        for (const phase of ["reads", "writes"]) await Promise.all(Object.keys(keys).map(async (role, n) => {
            const minute = 20 + n * 5;
            const entry = (extra) => ({ start: at(14, minute), end: at(14, minute + 2), ...extra });
            const batch = [
                named("entry.no-project", () => call(role, "entry.no-project", "POST", "/time-entries", "/time-entries", entry({ description: tag + "np" })).then((r) => remember("entries", r, role))),
                named("entry.no-description", () => call(role, "entry.no-description", "POST", "/time-entries", "/time-entries", entry({ projectId })).then((r) => remember("entries", r, role))),
                named("entry.project-description", () => call(role, "entry.project-description", "POST", "/time-entries", "/time-entries", entry({ projectId, description: tag + "pd" })).then((r) => remember("entries", r, role))),
                named("entry.update-seeded", () => call(role, "entry.update-seeded", "PUT", "/time-entries/{id}", `/time-entries/${seeded[role][0]}`,
                    { start: at(12, 0), end: at(12, 6), projectId, description: tag + role + "-edited", billable: true })),
                named("entry.delete-seeded", () => call(role, "entry.delete-seeded", "DELETE", "/time-entries/{id}", `/time-entries/${seeded[role][1]}`)),
                named("report.detailed", () => call(role, "report.detailed", "POST", "/reports/detailed", "/reports/detailed",
                    { ...range, detailedFilter: { page: 1, pageSize: 50 } }, { base: REPORTS, kind: "report" })),
                named("report.summary", () => call(role, "report.summary", "POST", "/reports/summary", "/reports/summary",
                    { ...range, summaryFilter: { groups: ["PROJECT"] } }, { base: REPORTS, kind: "report" })),
                named("report.summary-rounded", () => call(role, "report.summary-rounded", "POST", "/reports/summary", "/reports/summary",
                    { ...range, rounding: true, summaryFilter: { groups: ["PROJECT"] } }, { base: REPORTS, kind: "report" })),
                named("report.detailed-rounded", () => call(role, "report.detailed-rounded", "POST", "/reports/detailed", "/reports/detailed",
                    { ...range, rounding: true, detailedFilter: { page: 1, pageSize: 50 } }, { base: REPORTS, kind: "report" })),
                named("project.get", () => call(role, "project.get", "GET", "/projects/{projectId}", `/projects/${projectId}`)),
                named("workspace.get", () => call(role, "workspace.get", "GET", "", "", undefined, { kind: "workspace" })),
                named("approvals.list", () => call(role, "approvals.list", "GET", "/approval-requests", "/approval-requests?status=PENDING&page-size=5")),
                named("create.tag", () => call(role, "create.tag", "POST", "/tags", "/tags", { name: tag + role + "-tag" }).then((r) => remember("tags", r, "owner"))),
                named("create.client", () => call(role, "create.client", "POST", "/clients", "/clients", { name: tag + role + "-client" }).then((r) => remember("clients", r, "owner"))),
                named("create.project", () => call(role, "create.project", "POST", "/projects", "/projects", { name: tag + role + "-project", isPublic: true }).then((r) => remember("projects", r, "owner"))),
                named("create.task", () => call(role, "create.task", "POST", "/projects/{projectId}/tasks", `/projects/${projectId}/tasks`, { name: tag + role + "-task" }).then((r) => remember("tasks", r, "owner"))),
                named("feature.expenses", () => call(role, "feature.expenses", "GET", "/expenses", "/expenses?page-size=1")),
                named("feature.time-off", () => call(role, "feature.time-off", "GET", "/time-off/policies", "/time-off/policies?page-size=1")),
                named("feature.scheduling", () => call(role, "feature.scheduling", "GET", "/scheduling/assignments/all", `/scheduling/assignments/all?start=${DAY}T00:00:00Z&end=${DAY}T23:59:59Z&page-size=1`)),
                named("feature.invoices", () => call(role, "feature.invoices", "GET", "/invoices", "/invoices?page-size=1")),
            ];
            if (phase === "reads") return void await Promise.all(batch.filter((f) => reads.has(f.named)).map((f) => f()));
            await Promise.all(batch.filter((f) => !reads.has(f.named)).map((f) => f()));
            // Timer: start now, then stop it.
            const t = await call(role, "timer.start", "POST", "/time-entries", "/time-entries",
                { start: new Date(Date.now() - 5000).toISOString().slice(0, 19) + "Z", projectId, description: tag + "timer" });
            remember("entries", t, role);
            if (t.status < 300) {
                await new Promise((r) => setTimeout(r, 1200));
                await call(role, "timer.stop", "PATCH", "/user/{userId}/time-entries", `/user/${users[role]}/time-entries`,
                    { end: new Date().toISOString().slice(0, 19) + "Z" });
            }
        }));
    } finally {
        const clean = async (role, path) => {
            const r = await fetch(`${API}/workspaces/${ws}${path}`, { method: "DELETE", headers: { "X-Api-Key": keys[role] } });
            if (r.status >= 300 && r.status !== 404) {
                const o = await fetch(`${API}/workspaces/${ws}${path}`, { method: "DELETE", headers: { "X-Api-Key": keys.owner } });
                if (o.status >= 300 && o.status !== 404) console.info("cleanup", path.split("/")[1], r.status, o.status);
            }
        };
        await Promise.all(made.entries.map((e) => clean(e.role, `/time-entries/${e.id}`)));
        await Promise.all(made.tags.map((e) => clean("owner", `/tags/${e.id}`)));
        for (const p of made.projects) {
            for (const t of made.tasks) if (p.id === projectId) await clean("owner", `/projects/${p.id}/tasks/${t.id}`);
            await fetch(`${API}/workspaces/${ws}/projects/${p.id}`, { method: "PUT", headers: { "X-Api-Key": keys.owner, "Content-Type": "application/json" },
                body: JSON.stringify({ archived: true }) });
            await clean("owner", `/projects/${p.id}`);
        }
        for (const c of made.clients) {
            await fetch(`${API}/workspaces/${ws}/clients/${c.id}`, { method: "PUT", headers: { "X-Api-Key": keys.owner, "Content-Type": "application/json" },
                body: JSON.stringify({ name: tag + "client", archived: true }) });
            await clean("owner", `/clients/${c.id}`);
        }
    }
    const after = await snapshot();
    // Clockify returns approvalRoles and workingDays in any order; compare them sorted.
    const sorted = (v) => JSON.parse(JSON.stringify(v), (k, x) => Array.isArray(x) && x.every((i) => typeof i === "string") ? [...x].sort() : x);
    const stable = isDeepStrictEqual(sorted(before), sorted(after));
    const run = { description: "Answers of one call battery per role with one workspace setting varied (" + values.label +
        "), recorded on developer.clockify.me with five role API keys. Every record was removed.",
    environment: "developer", recordedAt: new Date().toISOString(), producer: "scripts/live/settings-variation-probe.mjs",
    label: values.label, context: { plan: before.plan, tokenType: "apiKey" }, snapshot: { settings: before.settings, currencies: before.currencies },
    stable, rows };
    const text = JSON.stringify(redact(run), null, 2) + "\n";
    if ([ws, ...Object.values(keys)].some((s) => text.includes(s))) throw new Error("unsafe evidence");
    writeFileSync(values.out, text);
    const statuses = {};
    for (const r of rows) statuses[r.case + "/" + r.role] = r.status;
    console.info(JSON.stringify({ rows: rows.length, stable, statuses }));
    if (!stable) process.exitCode = 2;
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
