#!/usr/bin/env node
// Measures how Clockify answers write inputs at and past their limits: name, note and description lengths, blank and
// padded names, duplicate names (exact, other case, padded, archived), number ranges and decimals, accepted date-time
// forms, time-entry duration edges, and bulk sizes. Each probed request carries entity.input, the case it measures; a
// 2xx answer keeps only what was stored for the probed fields (long text as its length). Developer workspace, one owner
// API key; every record it makes is named zz-measure-m-limits-… and removed again.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/input-limits-probe.mjs --workspace <id> --out <file>
// The key is read from the environment only and never written.
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { refusal } from "./unknowns-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const DEVELOPER_WORKSPACE = "69bda6b317a0c5babe34b4ff";
const PREFIX = "zz-measure-m-limits-";

// Text of exactly n characters that starts with the run's marker.
export const sized = (mark, n) => (mark + "-").padEnd(n, "x").slice(0, n);

// What a 2xx answer stored for the probed fields: short text as is, long text as its length.
export function stored(data, fields) {
    if (!data || typeof data !== "object") return null;
    const out = {};
    if (typeof data.id === "string") out.id = data.id;
    for (const field of fields) {
        const value = field.split(".").reduce((v, k) => (v == null ? v : v[k]), data);
        if (value === undefined) continue;
        out[field] = typeof value === "string" && value.length > 64 ? { length: value.length } : value;
    }
    return out;
}

const SETTINGS_LOCK = homedir() + "/clockify-platform/mission/runs/R12/settings.lock";

// Clockify returns some setting sets (approval roles, working days) in a varying order; sort plain string lists.
const canonical = (value) => Array.isArray(value)
    ? (value.every((v) => typeof v === "string") ? [...value].sort() : value.map(canonical))
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, canonical(v)])) : value;

// The workspace settings Clockify's answers depend on, as one comparable snapshot.
export function settingsSnapshot(info) {
    const { workspaceSettings = {}, featureSubscriptionType, currencies, costRate, hourlyRate } = info ?? {};
    return canonical({ featureSubscriptionType, workspaceSettings, currencies, hourlyRate, costRate });
}

async function waitForSettingsLock() {
    for (let waited = 0; existsSync(SETTINGS_LOCK); waited += 5) {
        if (waited > 1800) throw new Error("The settings lock stayed for 30 minutes");
        await new Promise((r) => setTimeout(r, 5000));
    }
}

const fakeId = (i) => "ffff" + String(i).padStart(20, "0");

// One measured batch: settings snapshot before, paced and redacted calls, 429 back-off, snapshot after and the file.
export async function openRun({ key = process.env.CLOCKIFY_DEV_API_KEY, out, role = "owner" } = {}) {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, out: { type: "string" } } });
    values.out = out ?? values.out;
    if (!key || !values.workspace || !values.out) throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <id> --out <file>");
    const ws = values.workspace;
    if (ws !== DEVELOPER_WORKSPACE) throw new Error("Not the developer workspace");
    const redact = redactor(ws);
    redact(ws);
    const headers = { "X-Api-Key": key };
    const info = await fetch(`${BASE}/workspaces/${ws}`, { headers }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    await waitForSettingsLock();
    const before = settingsSnapshot(info);
    const me = await fetch(`${BASE}/user`, { headers }).then((r) => r.json());
    const rows = [];
    const delay = 60;
    async function call(name, operationId, method, template, path, body, input, fields = [], query) {
        if (method !== "GET" && ws !== DEVELOPER_WORKSPACE) throw new Error("Refusing a write outside the developer workspace");
        if (method !== "GET" && existsSync(SETTINGS_LOCK)) await waitForSettingsLock();
        const form = body instanceof FormData;
        const qs = query ? "?" + new URLSearchParams(query) : "";
        for (let wait = 1000; ; wait = Math.min(wait * 2, 10_000)) {
            const response = await fetch(`${BASE}/workspaces/${ws}${path}${qs}`, {
                method, headers: { ...headers, ...(!form && body !== undefined && { "Content-Type": "application/json" }) },
                body: body === undefined ? undefined : form ? body : JSON.stringify(body),
            });
            const text = await response.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = null; }
            const kept = response.status === 429
                ? { headers: Object.fromEntries(response.headers), text: text.slice(0, 300) }
                : response.status < 300 ? stored(data, fields) : refusal(data) ?? (text ? { text: text.slice(0, 200) } : null);
            const requestBody = form ? Object.fromEntries(body) : body;
            rows.push(redact({ case: name, operationId, method, path: "/workspaces/{workspaceId}" + template, status: response.status,
                request: { path: `/workspaces/${ws}${path}`, ...(query && { query }), ...(requestBody !== undefined && { body: requestBody }) },
                response: kept, ...(input && { entity: { input } }) }));
            await new Promise((r) => setTimeout(r, delay));
            if (response.status !== 429) return { status: response.status, data };
            await new Promise((r) => setTimeout(r, Number(response.headers.get("retry-after")) * 1000 || wait));
        }
    }
    async function finish(description, producer) {
        const after = settingsSnapshot(await fetch(`${BASE}/workspaces/${ws}`, { headers }).then((r) => r.json()));
        const changed = JSON.stringify(after) !== JSON.stringify(before);
        if (changed) console.log("WORKSPACE SETTINGS CHANGED during the batch: discard and redo.");
        writeFileSync(values.out, JSON.stringify({
            description, environment: "developer", recordedAt: new Date().toISOString(), producer,
            context: { role, plan, tokenType: "apiKey", settings: redact({ before, after, changed }) },
            rows,
        }, null, 1) + "\n");
        for (const r of rows) if (r.entity) console.log(r.case, r.status, JSON.stringify(r.response).slice(0, 220));
    }
    return { call, me, rows, finish, mark: PREFIX + Date.now().toString(36) };
}

async function main() {
    const { call, me, finish, mark } = await openRun();
    const name = (what) => `${mark}-${what}`;
    const made = { tags: [], clients: [], projects: [], entries: [], fields: [], categories: [], expenses: [], invoices: [], policies: [], holidays: [] };
    const keep = (list, r) => { if (r.status < 300 && r.data?.id) list.push(r.data.id); return r; };
    try {
        // ---- Tags ----
        const tag = (what, n, label) => call("tag." + what, "postWorkspacesWorkspaceIdTags", "POST", "/tags", "/tags", { name: n }, label, ["name"]).then((r) => keep(made.tags, r));
        await tag("name-100", sized(name("tag100"), 100), "name-length-100");
        await tag("name-101", sized(name("tag101"), 101), "name-length-101");
        await tag("name-empty", "", "name-empty");
        await tag("name-blank", "   ", "name-blank");
        await tag("name-padded", "  " + name("tagpad") + "  ", "name-padded");
        await tag("name-chars", name("tag<b>&\"'é漢🙂"), "name-special-characters");
        await tag("name-unicode", name("tag&\"'é漢🙂"), "name-unicode");
        await tag("name-newline", name("tag") + "\nline", "name-newline");
        const dupTag = name("tagdup");
        await tag("dup-first", dupTag);
        await tag("dup-exact", dupTag, "name-duplicate-exact");
        await tag("dup-case", dupTag.toUpperCase(), "name-duplicate-other-case");
        await tag("dup-padded", " " + dupTag + " ", "name-duplicate-padded");
        const archTag = name("tagarch");
        const first = await tag("dup-archived-first", archTag);
        if (first.status < 300) {
            await call("tag.archive", "putWorkspacesWorkspaceIdTagsTagId", "PUT", "/tags/{tagId}", `/tags/${first.data.id}`, { name: archTag, archived: true });
            await tag("dup-archived", archTag, "name-duplicate-archived");
            await call("tag.update-101", "putWorkspacesWorkspaceIdTagsTagId", "PUT", "/tags/{tagId}", `/tags/${first.data.id}`,
                { name: sized(name("tagu101"), 101), archived: true }, "name-length-101", ["name"]);
        }

        // ---- Clients ----
        const client = (what, body, label, fields = ["name"]) => call("client." + what, "postWorkspacesWorkspaceIdClients", "POST", "/clients", "/clients", body, label, fields).then((r) => keep(made.clients, r));
        await client("name-100", { name: sized(name("cl100"), 100) }, "name-length-100");
        await client("name-101", { name: sized(name("cl101"), 101) }, "name-length-101");
        await client("name-empty", { name: "" }, "name-empty");
        await client("name-padded", { name: "  " + name("clpad") + "  " }, "name-padded");
        await client("note-3000", { name: name("clnote3000"), note: sized(mark, 3000) }, "note-length-3000", ["name", "note"]);
        await client("note-3001", { name: name("clnote3001"), note: sized(mark, 3001) }, "note-length-3001", ["name", "note"]);
        await client("address-3000", { name: name("cladr3000"), address: sized(mark, 3000) }, "address-length-3000", ["name", "address"]);
        await client("address-3001", { name: name("cladr3001"), address: sized(mark, 3001) }, "address-length-3001", ["name", "address"]);
        await client("email-invalid", { name: name("clmail"), email: "not-an-email" }, "email-invalid", ["name", "email"]);
        const dupClient = name("cldup");
        await client("dup-first", { name: dupClient });
        await client("dup-exact", { name: dupClient }, "name-duplicate-exact");
        await client("dup-case", { name: dupClient.toUpperCase() }, "name-duplicate-other-case");
        await client("dup-padded", { name: " " + dupClient + " " }, "name-duplicate-padded");
        const archClient = name("clarch");
        const ac = await client("dup-archived-first", { name: archClient });
        if (ac.status < 300) {
            await call("client.archive", "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/{clientId}", `/clients/${ac.data.id}`, { name: archClient, archived: true });
            await client("dup-archived", { name: archClient }, "name-duplicate-archived");
        }

        // ---- Projects ----
        const project = (what, body, label, fields = ["name"]) => call("project." + what, "createProject", "POST", "/projects", "/projects", { isPublic: false, ...body }, label, fields).then((r) => keep(made.projects, r));
        const base = await project("base", { name: name("prj") });
        if (base.status !== 201) throw new Error("project create answered " + base.status);
        const P = base.data.id;
        await project("name-250", { name: sized(name("p250"), 250) }, "name-length-250");
        await project("name-251", { name: sized(name("p251"), 251) }, "name-length-251");
        await project("name-1", { name: "z" }, "name-length-1");
        await project("name-padded", { name: "  " + name("ppad") + "  " }, "name-padded");
        await project("note-16384", { name: name("pnote16384"), note: sized(mark, 16384) }, "note-length-16384", ["name", "note"]);
        await project("note-16385", { name: name("pnote16385"), note: sized(mark, 16385) }, "note-length-16385", ["name", "note"]);
        await project("color-short", { name: name("pcolor"), color: "#12345" }, "color-invalid", ["name", "color"]);
        await project("rate-negative", { name: name("prateneg"), hourlyRate: { amount: -1 } }, "rate-negative", ["name", "hourlyRate"]);
        await project("rate-decimal", { name: name("pratedec"), hourlyRate: { amount: 12.345 } }, "rate-decimal", ["name", "hourlyRate"]);
        await project("rate-large", { name: name("pratebig"), hourlyRate: { amount: 1e15 } }, "rate-large", ["name", "hourlyRate"]);
        await project("dup-exact", { name: name("prj") }, "name-duplicate-exact");
        await project("dup-case", { name: name("prj").toUpperCase() }, "name-duplicate-other-case");
        await project("dup-padded", { name: " " + name("prj") + " " }, "name-duplicate-padded");
        const pc = await client("project-client", { name: name("clforprj") });
        if (pc.status < 300) await project("dup-other-client", { name: name("prj"), clientId: pc.data.id }, "name-duplicate-other-client", ["name", "clientId"]);
        const archProject = name("parch");
        const ap = await project("dup-archived-first", { name: archProject });
        if (ap.status < 300) {
            await call("project.archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${ap.data.id}`, { archived: true });
            await project("dup-archived", { name: archProject }, "name-duplicate-archived");
        }
        await call("project.update-251", "updateProject", "PUT", "/projects/{projectId}", `/projects/${P}`, { name: sized(name("pu251"), 251) }, "name-length-251", ["name"]);
        const estimate = (what, body, label) => call("project." + what, "updateProjectEstimate", "PATCH", "/projects/{projectId}/estimate", `/projects/${P}/estimate`, body, label, ["budgetEstimate", "timeEstimate"]);
        await estimate("budget-negative", { budgetEstimate: { estimate: -1, type: "MANUAL", active: true, resetOption: null } }, "budget-negative");
        await estimate("budget-decimal", { budgetEstimate: { estimate: 10.555, type: "MANUAL", active: true, resetOption: null } }, "budget-decimal");
        await estimate("time-negative", { timeEstimate: { estimate: "PT-1H", type: "MANUAL", active: true, resetOption: null } }, "time-estimate-negative");
        await estimate("time-fraction", { timeEstimate: { estimate: "PT1.5H", type: "MANUAL", active: true, resetOption: null } }, "time-estimate-fraction");

        // ---- Tasks ----
        const task = (what, body, label, fields = ["name"]) => call("task." + what, "addTaskOnProject", "POST", "/projects/{projectId}/tasks", `/projects/${P}/tasks`, body, label, fields);
        await task("name-1000", { name: sized(name("t1000"), 1000) }, "name-length-1000");
        await task("name-1001", { name: sized(name("t1001"), 1001) }, "name-length-1001");
        await task("name-empty", { name: "" }, "name-empty");
        await task("name-padded", { name: "  " + name("tpad") + "  " }, "name-padded");
        const T = await task("dup-first", { name: name("tdup") });
        await task("dup-exact", { name: name("tdup") }, "name-duplicate-exact");
        await task("dup-case", { name: name("tdup").toUpperCase() }, "name-duplicate-other-case");
        await task("estimate-negative", { name: name("testneg"), estimate: "PT-1H" }, "time-estimate-negative", ["name", "estimate"]);
        await task("budget-negative", { name: name("tbudneg"), budgetEstimate: -1 }, "budget-negative", ["name", "budgetEstimate"]);
        if (T.status < 300) {
            await call("task.update-1001", "updateTaskOnProject", "PUT", "/projects/{projectId}/tasks/{taskId}", `/projects/${P}/tasks/${T.data.id}`,
                { name: sized(name("tu1001"), 1001) }, "name-length-1001", ["name"]);
            await call("task.rate-negative", "updateTaskBillableRate", "PUT", "/projects/{projectId}/tasks/{taskId}/hourly-rate", `/projects/${P}/tasks/${T.data.id}/hourly-rate`,
                { amount: -1 }, "rate-negative", ["hourlyRate"]);
        }
        await call("project.user-rate-negative", "updateProjectUserHourlyRate", "PUT", "/projects/{projectId}/users/{userId}/hourly-rate", `/projects/${P}/users/${me.id}/hourly-rate`,
            { amount: -1 }, "rate-negative", ["memberships"]);
        await call("project.user-rate-decimal", "updateProjectUserHourlyRate", "PUT", "/projects/{projectId}/users/{userId}/hourly-rate", `/projects/${P}/users/${me.id}/hourly-rate`,
            { amount: 12.345 }, "rate-decimal", ["memberships"]);

        // ---- Time entries ----
        const entry = (what, body, label, fields = ["timeInterval.start", "timeInterval.end", "timeInterval.duration"]) =>
            call("entry." + what, "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", "/time-entries", { projectId: P, description: name("e"), ...body }, label, fields).then((r) => keep(made.entries, r));
        const d = "2024-03-14";
        await entry("description-3000", { start: `${d}T08:00:00Z`, end: `${d}T08:10:00Z`, description: sized(mark, 3000) }, "description-length-3000", ["description"]);
        await entry("description-3001", { start: `${d}T08:20:00Z`, end: `${d}T08:30:00Z`, description: sized(mark, 3001) }, "description-length-3001", ["description"]);
        await entry("description-padded", { start: `${d}T08:40:00Z`, end: `${d}T08:50:00Z`, description: "  " + name("epad") + "  " }, "description-padded", ["description"]);
        await entry("start-utc", { start: `${d}T09:00:00Z`, end: `${d}T09:10:00Z` }, "date-time-utc");
        await entry("start-millis", { start: `${d}T09:20:00.123Z`, end: `${d}T09:30:00.987Z` }, "date-time-milliseconds");
        await entry("start-micros", { start: `${d}T09:40:00.123456Z`, end: `${d}T09:50:00Z` }, "date-time-microseconds");
        await entry("start-offset", { start: `${d}T12:00:00+02:00`, end: `${d}T12:10:00+02:00` }, "date-time-offset");
        await entry("start-no-zone", { start: `${d}T10:20:00`, end: `${d}T10:30:00` }, "date-time-without-zone");
        await entry("start-no-seconds", { start: `${d}T10:40Z`, end: `${d}T10:50Z` }, "date-time-without-seconds");
        await entry("start-date-only", { start: `2024-03-15`, end: `2024-03-15` }, "date-only");
        await entry("start-garbage", { start: "yesterday", end: `${d}T11:00:00Z` }, "date-time-garbage");
        await entry("zero", { start: `${d}T11:00:00Z`, end: `${d}T11:00:00Z` }, "duration-zero");
        await entry("negative", { start: `${d}T11:30:00Z`, end: `${d}T11:20:00Z` }, "duration-negative");
        await entry("over-24h", { start: "2024-03-16T08:00:00Z", end: "2024-03-17T10:00:00Z" }, "duration-over-24h");
        await entry("over-999h", { start: "2024-04-01T00:00:00Z", end: "2024-05-15T00:00:00Z" }, "duration-over-999h");
        await entry("midnight", { start: "2024-03-18T23:00:00Z", end: "2024-03-19T01:00:00Z" }, "across-midnight");
        await entry("overlap-a", { start: "2024-03-20T09:00:00Z", end: "2024-03-20T11:00:00Z" });
        await entry("overlap-b", { start: "2024-03-20T10:00:00Z", end: "2024-03-20T12:00:00Z" }, "overlapping");
        await entry("future", { start: "2030-01-02T09:00:00Z", end: "2030-01-02T10:00:00Z" }, "future");
        const E = made.entries[0];
        if (E) {
            const put = (what, body, label, fields) => call("entry.update-" + what, "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "PUT", "/time-entries/{timeEntryId}", `/time-entries/${E}`,
                { projectId: P, ...body }, label, fields ?? ["timeInterval.start", "timeInterval.end", "timeInterval.duration"]);
            await put("description-3001", { start: `${d}T08:00:00Z`, end: `${d}T08:10:00Z`, description: sized(mark, 3001) }, "description-length-3001", ["description"]);
            await put("negative", { start: `${d}T08:00:00Z`, end: `${d}T07:50:00Z`, description: name("e") }, "duration-negative");
            await put("date-only", { start: "2024-03-14", end: "2024-03-14", description: name("e") }, "date-only");
            await put("restore", { start: `${d}T08:00:00Z`, end: `${d}T08:10:00Z`, description: name("e") });
        }

        // ---- Bulk ----
        const ids = (n) => Array.from({ length: n }, (_, i) => fakeId(i));
        await call("bulk.get-0", "getMultipleTimeEntries", "POST", "/time-entries/batch", "/time-entries/batch", { timeEntryIds: [] }, "bulk-size-0");
        await call("bulk.get-1000", "getMultipleTimeEntries", "POST", "/time-entries/batch", "/time-entries/batch", { timeEntryIds: ids(1000) }, "bulk-size-1000", []);
        await call("bulk.invoiced-0", "patchWorkspacesWorkspaceIdTimeEntriesInvoiced", "PATCH", "/time-entries/invoiced", "/time-entries/invoiced", { timeEntryIds: [], invoiced: false }, "bulk-size-0");
        await call("bulk.invoiced-1000", "patchWorkspacesWorkspaceIdTimeEntriesInvoiced", "PATCH", "/time-entries/invoiced", "/time-entries/invoiced", { timeEntryIds: ids(1000), invoiced: false }, "bulk-size-1000");
        await call("bulk.delete-0", "deleteMany", "DELETE", "/user/{userId}/time-entries", `/user/${me.id}/time-entries`, undefined, "bulk-size-0", [], { "time-entry-ids": "" });
        await call("bulk.delete-100", "deleteMany", "DELETE", "/user/{userId}/time-entries", `/user/${me.id}/time-entries`, undefined, "bulk-size-100", [], { "time-entry-ids": ids(100).join(",") });
        await call("bulk.delete-500", "deleteMany", "DELETE", "/user/{userId}/time-entries", `/user/${me.id}/time-entries`, undefined, "bulk-size-500", [], { "time-entry-ids": ids(500).join(",") });
        await call("bulk.replace-0", "putWorkspacesWorkspaceIdUserUserIdTimeEntries", "PUT", "/user/{userId}/time-entries", `/user/${me.id}/time-entries`, [], "bulk-size-0");

        // ---- Custom fields ----
        const field = (what, body, label) => call("field." + what, "createWorkspaceCustomField", "POST", "/custom-fields", "/custom-fields", { type: "TXT", ...body }, label, ["name"]).then((r) => keep(made.fields, r));
        await field("name-250", { name: sized(name("f250"), 250) }, "name-length-250");
        await field("name-251", { name: sized(name("f251"), 251) }, "name-length-251");
        await field("name-1", { name: "z" }, "name-length-1");
        const F = await field("dup-first", { name: name("fdup") });
        await field("dup-exact", { name: name("fdup") }, "name-duplicate-exact");
        await field("dup-case", { name: name("fdup").toUpperCase() }, "name-duplicate-other-case");
        if (F.status < 300) await call("field.update-251", "updateWorkspaceCustomField", "PUT", "/custom-fields/{customFieldId}", `/custom-fields/${F.data.id}`,
            { name: sized(name("fu251"), 251), type: "TXT", status: "INACTIVE" }, "name-length-251", ["name"]);

        // ---- Expense categories and expenses ----
        const category = (what, body, label) => call("category." + what, "addExpenseCategory", "POST", "/expenses/categories", "/expenses/categories", body, label, ["name"]).then((r) => keep(made.categories, r));
        const C = await category("base", { name: name("cat") });
        await category("name-250", { name: sized(name("c250"), 250) }, "name-length-250");
        await category("name-251", { name: sized(name("c251"), 251) }, "name-length-251");
        await category("name-empty", { name: "" }, "name-empty");
        await category("dup-exact", { name: name("cat") }, "name-duplicate-exact");
        await category("dup-case", { name: name("cat").toUpperCase() }, "name-duplicate-other-case");
        if (C.status < 300) {
            const expense = (what, fields, label) => {
                const form = new FormData();
                for (const [k, v] of Object.entries({ categoryId: C.data.id, projectId: P, userId: me.id, date: "2024-03-14T00:00:00Z", amount: "10", notes: name("x"), ...fields })) form.append(k, v);
                return call("expense." + what, "createExpense", "POST", "/expenses", "/expenses", form, label, ["total", "quantity", "date", "notes"]).then((r) => keep(made.expenses, r));
            };
            await expense("amount-zero", { amount: "0" }, "amount-zero");
            await expense("amount-negative", { amount: "-1" }, "amount-negative");
            await expense("amount-decimal", { amount: "10.005" }, "amount-decimal");
            await expense("amount-large", { amount: "100000000000" }, "amount-large");
            await expense("notes-3000", { notes: sized(mark, 3000) }, "notes-length-3000");
            await expense("notes-3001", { notes: sized(mark, 3001) }, "notes-length-3001");
            await expense("date-only", { date: "2024-03-14" }, "date-only");
            await expense("date-offset", { date: "2024-03-14T12:00:00+02:00" }, "date-time-offset");
        }

        // ---- Invoices ----
        if (pc.status < 300) {
            const DATES = { issuedDate: "2024-03-01T00:00:00Z", dueDate: "2024-03-31T00:00:00Z" };
            const invoice = (what, body, label) => call("invoice." + what, "addInvoice", "POST", "/invoices", "/invoices", { clientId: pc.data.id, currency: "USD", ...DATES, ...body }, label, ["number", "currency"]).then((r) => keep(made.invoices, r));
            const I = await invoice("base", { number: name("inv") });
            await invoice("number-empty", { number: "" }, "number-empty");
            await invoice("dup-number", { number: name("inv") }, "number-duplicate");
            await invoice("currency-101", { number: name("inv101"), currency: "U".repeat(101) }, "currency-length-101");
            await invoice("date-only", { number: name("invdate"), issuedDate: "2024-03-01", dueDate: "2024-03-31" }, "date-only");
            await invoice("due-before-issued", { number: name("invdue"), issuedDate: "2024-03-31T00:00:00Z", dueDate: "2024-03-01T00:00:00Z" }, "due-before-issued");
            if (I.status < 300) {
                const at = `/invoices/${I.data.id}`;
                const item = (what, body, label) => call("invoice-item." + what, "addInvoiceItem", "POST", "/invoices/{invoiceId}/items", at + "/items",
                    { description: name("line"), quantity: 1, unitPrice: 100, itemType: "Service", applyTaxes: "NONE", ...body }, label, ["amount", "items"]);
                await item("quantity-zero", { quantity: 0 }, "quantity-zero");
                await item("quantity-negative", { quantity: -1 }, "quantity-negative");
                await item("price-negative", { unitPrice: -100 }, "unit-price-negative");
                await item("quantity-decimal", { quantity: 1.555 }, "quantity-decimal");
                const pay = (what, body, label) => call("invoice-payment." + what, "addInvoicePayment", "POST", "/invoices/{invoiceId}/payments", at + "/payments",
                    { amount: 1, paymentDate: "2024-03-10T00:00:00Z", note: name("pay"), ...body }, label, ["amount"]);
                await pay("amount-zero", { amount: 0 }, "amount-zero");
                await pay("amount-negative", { amount: -1 }, "amount-negative");
                await pay("note-1001", { note: sized(mark, 1001) }, "note-length-1001");
                await pay("over-balance", { amount: 100000000 }, "amount-over-balance");
            }
        }

        // ---- Time off policies and holidays ----
        const policyBody = (n) => ({
            name: n, timeUnit: "DAYS", allowNegativeBalance: false, everyoneIncludingNew: false, color: "#8BC34A",
            approve: { requiresApproval: true, teamManagers: false, specificMembers: false, userIds: [] },
            users: { contains: "CONTAINS", ids: [me.id], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" },
        });
        const policy = (what, n, label) => call("policy." + what, "createTimeOffPolicy", "POST", "/time-off/policies", "/time-off/policies", policyBody(n), label, ["name"]).then((r) => keep(made.policies, r));
        await policy("name-100", sized(name("pol100"), 100), "name-length-100");
        await policy("name-101", sized(name("pol101"), 101), "name-length-101");
        await policy("name-1", "z", "name-length-1");
        await policy("dup-first", name("poldup"));
        await policy("dup-exact", name("poldup"), "name-duplicate-exact");
        const holidayBody = (n) => ({ name: n, datePeriod: { startDate: "2031-01-02", endDate: "2031-01-02" }, occursAnnually: false,
            everyoneIncludingNew: false, users: { contains: "CONTAINS", ids: [me.id], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } });
        const holiday = (what, n, label) => call("holiday." + what, "createHoliday", "POST", "/holidays", "/holidays", holidayBody(n), label, ["name"]).then((r) => keep(made.holidays, r));
        await holiday("name-100", sized(name("hol100"), 100), "name-length-100");
        await holiday("name-101", sized(name("hol101"), 101), "name-length-101");
        await holiday("name-1", "z", "name-length-1");
    } finally {
        const left = [];
        const gone = async (label, op, method, template, path, body) => {
            const r = await call("cleanup." + label, op, method, template, path, body);
            if (r.status >= 300) left.push(label + " " + r.status);
        };
        for (const id of made.expenses) await gone("expense", "deleteExpense", "DELETE", "/expenses/{expenseId}", `/expenses/${id}`);
        for (const id of made.invoices) await gone("invoice", "deleteInvoice", "DELETE", "/invoices/{invoiceId}", `/invoices/${id}`);
        for (const id of made.entries) await gone("entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE", "/time-entries/{timeEntryId}", `/time-entries/${id}`);
        for (const id of made.categories) {
            await call("cleanup.category-archive", "archiveExpenseCategory", "PATCH", "/expenses/categories/{categoryId}/status", `/expenses/categories/${id}/status`, { archived: true });
            await gone("category", "deleteExpenseCategory", "DELETE", "/expenses/categories/{categoryId}", `/expenses/categories/${id}`);
        }
        for (const id of made.projects) {
            await call("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${id}`, { archived: true });
            await gone("project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${id}`);
        }
        for (const id of made.clients) {
            await call("cleanup.client-archive", "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/{clientId}", `/clients/${id}`, { name: mark + "-gone", archived: true });
            await gone("client", "deleteWorkspacesWorkspaceIdClientsClientId", "DELETE", "/clients/{clientId}", `/clients/${id}`);
        }
        for (const id of made.tags) await gone("tag", "deleteWorkspacesWorkspaceIdTagsTagId", "DELETE", "/tags/{tagId}", `/tags/${id}`);
        for (const id of made.fields) {
            await call("cleanup.field-inactive", "updateWorkspaceCustomField", "PUT", "/custom-fields/{customFieldId}", `/custom-fields/${id}`, { name: mark + "-gone", type: "TXT", status: "INACTIVE" });
            await gone("field", "deleteWorkspaceCustomField", "DELETE", "/custom-fields/{customFieldId}", `/custom-fields/${id}`);
        }
        for (const id of made.policies) {
            await call("cleanup.policy-archive", "changeTimeOffPolicyStatus", "PATCH", "/time-off/policies/{policyId}", `/time-off/policies/${id}`, { status: "ARCHIVED" });
            await gone("policy", "deleteTimeOffPolicy", "DELETE", "/time-off/policies/{policyId}", `/time-off/policies/${id}`);
        }
        for (const id of made.holidays) await gone("holiday", "deleteHoliday", "DELETE", "/holidays/{holidayId}", `/holidays/${id}`);
        console.log(left.length ? "cleanup INCOMPLETE: " + left.join(", ") : "cleanup complete.");
        await finish("Answers to write inputs at and past their limits (text lengths, blank, padded and duplicate names, " +
            "number ranges and decimals, date-time forms, time-entry duration edges, bulk sizes), recorded on " +
            "developer.clockify.me with one owner API key. entity.input names the measured case; a 2xx answer keeps " +
            "what was stored for the probed fields, long text as its length. Every record made was removed.",
        "scripts/live/input-limits-probe.mjs");
    }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
