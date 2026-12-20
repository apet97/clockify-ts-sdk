#!/usr/bin/env node
// Measures list paging and response nullability in the developer workspace
// with one owner API key. Synthetic zz-measure-reads- records only, every one
// removed again.
//
//   paging  For each list: the size of an unparameterised page, pages of one
//           row (first page and next page), the largest accepted size, the
//           first refused size and a page past the end, with the Last-Page
//           and Total-Count headers. Enough records are seeded that the
//           default page cannot hold all of them.
//   nulls   Create, read, list and update answers for records written with
//           their optional fields set and with them omitted. Text other than
//           identifiers, zz-measure names, enums, instants and amounts is
//           masked as "redacted"; null and missing keys are kept as sent.
//
// The workspace settings are read before and after the batch and stored in
// both recordings; a change in between discards the batch. Writes wait while
// the settings agent holds its lock file.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/reads-probe.mjs --workspace <id> --out <paging.json> --nulls <nulls.json>
// The key is read from the environment only and never written.
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const PREFIX = "zz-measure-reads-";
export const ABOVE = 5001;
export const LARGEST = 5000;
const SEED = 55;
const DAY = "2023-10-17";
const PAGE_HEADERS = ["last-page", "total-count"];
// Only the settings agent changes workspace settings, and it holds this file while it does.
const LOCK = `${homedir()}/clockify-platform/mission/runs/R12/settings.lock`;

const ID = /^[a-f0-9]{24}$/;
const KEEP = [/^zz-measure-reads-/, /^[A-Z][A-Z0-9_]*$/, /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/, /^-?P(T?\d|\dD)/,
    /^#[0-9a-fA-F]{6}$/, /^[A-Z]{3}$/, /^(true|false)$/];
// Keep nulls, key presence, numbers, booleans and structural text; mask any other text.
export function mask(value) {
    if (Array.isArray(value)) return value.map(mask);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mask(v)]));
    if (typeof value !== "string" || value === "" || ID.test(value) || KEEP.some((re) => re.test(value))) return value;
    return "redacted";
}

// Clockify returns some settings lists (approvalRoles, workingDays) in varying order.
export function orderedSettings(value) {
    if (Array.isArray(value)) return value.map(orderedSettings).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
    if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((k) => [k, orderedSettings(value[k])]));
    return value;
}
// The rows of one list answer: a bare array or the array inside the named envelope key.
export function listItems(data, envelope) {
    const items = envelope ? envelope.split(".").reduce((v, k) => v?.[k], data) : data;
    return Array.isArray(items) ? items : null;
}

export function pageSummary(data, envelope) {
    const items = listItems(data, envelope);
    if (!items) return null;
    const first = items[0];
    return { count: items.length, firstId: first?.id ?? first?._id ?? first?.approvalRequest?.id ?? null };
}

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, out: { type: "string" }, nulls: { type: "string" } } });
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    if (!key || !values.workspace || !values.out || !values.nulls) throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <id> --out <file> --nulls <file>");
    const ws = values.workspace;
    if (ws !== "69bda6b317a0c5babe34b4ff") throw new Error("Only the developer workspace 69bda6b317a0c5babe34b4ff is allowed");
    const redact = redactor(ws);
    redact(ws);
    const paging = [], nulls = [], refusals = [];
    const headers = { "X-Api-Key": key, "Content-Type": "application/json" };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    async function raw(method, url, body) {
        for (let wait = 1000; ; wait = Math.min(wait * 2, 10_000)) {
            const response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
            const text = await response.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = null; }
            if (response.status !== 429) return { response, data };
            refusals.push({ method, path: new URL(url).pathname.replace(ws, "{workspaceId}"), status: 429, body: text.slice(0, 500),
                headers: Object.fromEntries(response.headers) });
            const after = Number(response.headers.get("retry-after"));
            await sleep(Number.isFinite(after) && after > 0 ? after * 1000 : wait);
        }
    }
    const url = (path, query) => `${BASE}/workspaces/${ws}${path}` + (query ? "?" + new URLSearchParams(query) : "");
    async function call(into, name, operationId, method, template, path, { query, body, keep, entity } = {}) {
        const { response, data } = await raw(method, url(path, query), body);
        const pageHeaders = Object.fromEntries(PAGE_HEADERS.filter((h) => response.headers.has(h)).map((h) => [h, response.headers.get(h)]));
        into.push(redact({ case: name, operationId, method, path: "/workspaces/{workspaceId}" + template, status: response.status,
            request: { path: `/workspaces/${ws}${path}`, ...(query ? { query } : {}), ...(body === undefined ? {} : { body: mask(body) }) },
            headers: pageHeaders,
            response: response.status < 300 ? (keep ? keep(data) : mask(data)) : { code: data?.code ?? null, message: data?.message ?? null },
            ...(entity ? { entity } : {}) }));
        return { status: response.status, data };
    }
    const must = async (into, ...args) => {
        const result = await call(into, ...args);
        if (result.status >= 300) throw new Error(`${args[0]} answered ${result.status}`);
        return result.data;
    };
    // Unrecorded seeding and cleanup calls: only names and IDs pass through.
    const quiet = async (method, path, body) => {
        const { response, data } = await raw(method, url(path), body);
        if (response.status >= 300) throw new Error(`${method} ${path.replace(/[a-f0-9]{24}/g, "{id}")} answered ${response.status}`);
        return data;
    };
    const parallel = async (n, make) => {
        const out = [];
        for (let i = 0; i < n; i += 10) out.push(...await Promise.all(Array.from({ length: Math.min(10, n - i) }, (_, j) => make(i + j))));
        return out;
    };

    const unlocked = async () => { while (existsSync(LOCK)) await sleep(5000); };
    const snapshot = async () => {
        const data = await fetch(`${BASE}/workspaces/${ws}`, { headers: { "X-Api-Key": key } }).then((r) => r.json());
        if (data?.id !== ws) throw new Error("The key does not open the named workspace");
        return data;
    };
    await unlocked();
    const info = await snapshot();
    const settingsBefore = info.workspaceSettings;
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const me = await fetch(`${BASE}/user`, { headers: { "X-Api-Key": key } }).then((r) => r.json());
    const run = PREFIX + Date.now().toString(36) + "-";
    const made = { tags: [], groups: [], categories: [], entries: [], clients: [], projects: [], holidays: [] };
    try {
        await unlocked();
        // Seed more rows than one default page.
        made.tags = (await parallel(SEED, (i) => quiet("POST", "/tags", { name: `${run}t${i}` }))).map((d) => d.id);
        made.groups = (await parallel(SEED, (i) => quiet("POST", "/user-groups", { name: `${run}g${i}` }))).map((d) => d.id);
        made.categories = (await parallel(SEED, (i) => quiet("POST", "/expenses/categories", { name: `${run}c${i}` }))).map((d) => d.id);
        const seedProject = await quiet("POST", "/projects", { name: `${run}paging`, isPublic: false });
        made.projects.push(seedProject.id);
        await parallel(SEED, (i) => quiet("POST", `/projects/${seedProject.id}/tasks`, { name: `${run}k${i}` }));
        made.entries = (await parallel(SEED, (i) => quiet("POST", "/time-entries", {
            start: `${DAY}T${String(Math.floor(i / 6)).padStart(2, "0")}:${String((i % 6) * 10).padStart(2, "0")}:00Z`,
            end: `${DAY}T${String(Math.floor(i / 6)).padStart(2, "0")}:${String((i % 6) * 10 + 5).padStart(2, "0")}:00Z`,
            description: `${run}e${i}`, projectId: seedProject.id }))).map((d) => d.id);

        // Paging: the same six requests for every list reachable with these records.
        const window = { start: `${DAY}T00:00:00Z`, end: `${DAY}T23:59:59Z` };
        const lists = [
            { op: "getWorkspacesWorkspaceIdTags", template: "/tags", path: "/tags", base: { name: run } },
            { op: "findAllGroupsOnWorkspace", template: "/user-groups", path: "/user-groups", base: { name: run } },
            { op: "getExpenseCategories", template: "/expenses/categories", path: "/expenses/categories", base: { name: run }, envelope: "categories" },
            { op: "findTasksOnProject", template: "/projects/{projectId}/tasks", path: `/projects/${seedProject.id}/tasks` },
            { op: "getWorkspacesWorkspaceIdUserUserIdTimeEntries", template: "/user/{userId}/time-entries", path: `/user/${me.id}/time-entries`, base: window },
            { op: "getWorkspacesWorkspaceIdClients", template: "/clients", path: "/clients" },
            { op: "getWorkspaceProjects", template: "/projects", path: "/projects" },
            { op: "findWorkspaceUsers", template: "/users", path: "/users" },
            { op: "getTimeOffPolicies", template: "/time-off/policies", path: "/time-off/policies" },
            { op: "getApprovalRequests", template: "/approval-requests", path: "/approval-requests" },
            { op: "getWorkspaceInvoices", template: "/invoices", path: "/invoices", envelope: "invoices" },
            { op: "getWorkspaceExpenses", template: "/expenses", path: "/expenses", envelope: "expenses.expenses" },
            { op: "getWorkspacesWorkspaceIdTimeEntriesStatusInProgress", template: "/time-entries/status/in-progress", path: "/time-entries/status/in-progress" },
            { op: "getTemplates", template: "/templates", path: "/templates" },
            { op: "getAllSchedulingAssignments", template: "/scheduling/assignments/all", path: "/scheduling/assignments/all", base: window },
        ];
        for (const list of lists) {
            const keep = (data) => pageSummary(data, list.envelope);
            const q = (extra) => (list.base || extra ? { ...list.base, ...extra } : undefined);
            const get = (name, extra) => call(paging, `paging.${list.op}.${name}`, list.op, "GET", list.template, list.path, { query: q(extra), keep });
            await get("default");
            await get("first", { page: "1", "page-size": "1" });
            await get("second", { page: "2", "page-size": "1" });
            await get("largest", { "page-size": String(LARGEST) });
            await get("above", { "page-size": String(ABOVE) });
            // Some lists stop at 200.
            await get("small", { "page-size": "200" });
            await get("aboveSmall", { "page-size": "201" });
            await get("past", { page: "1000", "page-size": "50" });
        }

        await unlocked();
        // Nullability: optional fields omitted and set, on create, read, list and update.
        const N = (...args) => must(nulls, ...args);
        const unsetClient = await N("client.create.unset", "postWorkspacesWorkspaceIdClients", "POST", "/clients", "/clients", { body: { name: `${run}client-bare` }, entity: { empty: true } });
        made.clients.push(unsetClient.id);
        const setClient = await N("client.create.set", "postWorkspacesWorkspaceIdClients", "POST", "/clients", "/clients",
            { body: { name: `${run}client-full`, address: "1 Example Street", email: "client@example.com", note: "measured note", currencyCode: "USD" }, entity: { empty: false } });
        made.clients.push(setClient.id);
        for (const [label, c] of [["unset", unsetClient], ["set", setClient]]) {
            await N(`client.get.${label}`, "getWorkspacesWorkspaceIdClientsClientId", "GET", "/clients/{clientId}", `/clients/${c.id}`, { entity: { empty: label === "unset" } });
        }
        await N("client.list", "getWorkspacesWorkspaceIdClients", "GET", "/clients", "/clients", { query: { name: run + "client" } });
        await N("client.update.unset", "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/{clientId}", `/clients/${unsetClient.id}`,
            { body: { name: `${run}client-bare` }, entity: { empty: true } });

        const unsetProject = await N("project.create.unset", "createProject", "POST", "/projects", "/projects", { body: { name: `${run}project-bare` }, entity: { empty: true } });
        made.projects.push(unsetProject.id);
        const setProject = await N("project.create.set", "createProject", "POST", "/projects", "/projects", { body: {
            name: `${run}project-full`, clientId: setClient.id, color: "#03A9F4", note: "measured note", billable: true, isPublic: false,
            hourlyRate: { amount: 5000 }, costRate: { amount: 2000 } }, entity: { empty: false } });
        made.projects.push(setProject.id);
        for (const [label, p] of [["unset", unsetProject], ["set", setProject]]) {
            await N(`project.get.${label}`, "getProjectById", "GET", "/projects/{projectId}", `/projects/${p.id}`, { entity: { empty: label === "unset" } });
        }
        await N("project.list", "getWorkspaceProjects", "GET", "/projects", "/projects", { query: { name: run + "project" } });
        await N("project.update.unset", "updateProject", "PUT", "/projects/{projectId}", `/projects/${unsetProject.id}`,
            { body: { name: `${run}project-bare` }, entity: { empty: true } });

        const unsetTask = await N("task.create.unset", "addTaskOnProject", "POST", "/projects/{projectId}/tasks", `/projects/${setProject.id}/tasks`,
            { body: { name: `${run}task-bare` }, entity: { empty: true } });
        const setTask = await N("task.create.set", "addTaskOnProject", "POST", "/projects/{projectId}/tasks", `/projects/${setProject.id}/tasks`,
            { body: { name: `${run}task-full`, assigneeIds: [me.id], estimate: "PT1H", billable: true, status: "ACTIVE" }, entity: { empty: false } });
        for (const [label, t] of [["unset", unsetTask], ["set", setTask]]) {
            await N(`task.get.${label}`, "getTaskById", "GET", "/projects/{projectId}/tasks/{taskId}", `/projects/${setProject.id}/tasks/${t.id}`, { entity: { empty: label === "unset" } });
        }
        await N("task.list", "findTasksOnProject", "GET", "/projects/{projectId}/tasks", `/projects/${setProject.id}/tasks`);
        await N("task.update.unset", "updateTaskOnProject", "PUT", "/projects/{projectId}/tasks/{taskId}", `/projects/${setProject.id}/tasks/${unsetTask.id}`,
            { body: { name: `${run}task-bare` }, entity: { empty: true } });

        const tag = await N("tag.create", "postWorkspacesWorkspaceIdTags", "POST", "/tags", "/tags", { body: { name: `${run}tag` } });
        made.tags.push(tag.id);
        await N("tag.get", "getWorkspacesWorkspaceIdTagsTagId", "GET", "/tags/{tagId}", `/tags/${tag.id}`);
        await N("tag.update", "putWorkspacesWorkspaceIdTagsTagId", "PUT", "/tags/{tagId}", `/tags/${tag.id}`, { body: { name: `${run}tag` } });

        const unsetEntry = await N("entry.create.unset", "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", "/time-entries",
            { body: { start: `${DAY}T20:00:00Z`, end: `${DAY}T20:30:00Z`, projectId: unsetProject.id }, entity: { empty: true } });
        made.entries.push(unsetEntry.id);
        const setEntry = await N("entry.create.set", "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", "/time-entries",
            { body: { start: `${DAY}T21:00:00Z`, end: `${DAY}T21:30:00Z`, description: `${run}entry-full`, projectId: setProject.id,
                taskId: setTask.id, tagIds: [tag.id], billable: true }, entity: { empty: false } });
        made.entries.push(setEntry.id);
        for (const [label, e] of [["unset", unsetEntry], ["set", setEntry]]) {
            await N(`entry.get.${label}`, "getWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "GET", "/time-entries/{timeEntryId}", `/time-entries/${e.id}`, { entity: { empty: label === "unset" } });
        }
        await N("entry.list", "getWorkspacesWorkspaceIdUserUserIdTimeEntries", "GET", "/user/{userId}/time-entries", `/user/${me.id}/time-entries`,
            { query: { start: `${DAY}T20:00:00Z`, end: `${DAY}T22:00:00Z` } });
        await N("entry.update.unset", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "PUT", "/time-entries/{timeEntryId}", `/time-entries/${unsetEntry.id}`,
            { body: { start: `${DAY}T20:00:00Z`, end: `${DAY}T20:30:00Z`, projectId: unsetProject.id }, entity: { empty: true } });

        const group = await N("group.create", "addNewGroup", "POST", "/user-groups", "/user-groups", { body: { name: `${run}group` } });
        made.groups.push(group.id);
        await N("group.list", "findAllGroupsOnWorkspace", "GET", "/user-groups", "/user-groups", { query: { name: `${run}group` } });
        await N("group.update", "updateGroup", "PUT", "/user-groups/{groupId}", `/user-groups/${group.id}`, { body: { name: `${run}group-renamed` } });

        const bareCategory = await N("category.create.unset", "addExpenseCategory", "POST", "/expenses/categories", "/expenses/categories",
            { body: { name: `${run}category-bare` }, entity: { empty: true } });
        made.categories.push(bareCategory.id);
        const fullCategory = await N("category.create.set", "addExpenseCategory", "POST", "/expenses/categories", "/expenses/categories",
            { body: { name: `${run}category-full`, hasUnitPrice: true, priceInCents: 1250, unit: "km" }, entity: { empty: false } });
        made.categories.push(fullCategory.id);
        await N("category.list", "getExpenseCategories", "GET", "/expenses/categories", "/expenses/categories", { query: { name: `${run}category` } });
    } finally {
        const gone = async (path) => { try { await quiet("DELETE", path); return true; } catch { return false; } };
        const results = [];
        for (const id of made.entries) results.push(await gone(`/time-entries/${id}`));
        for (const id of made.tags) results.push(await gone(`/tags/${id}`));
        for (const id of made.groups) results.push(await gone(`/user-groups/${id}`));
        // A category must be archived before it can be deleted.
        for (const id of made.categories) {
            try { await quiet("PATCH", `/expenses/categories/${id}/status`, { archived: true }); } catch { /* deletion reports it */ }
            results.push(await gone(`/expenses/categories/${id}`));
        }
        for (const id of made.projects) {
            try { await quiet("PUT", `/projects/${id}`, { archived: true }); } catch { /* deletion reports it */ }
            results.push(await gone(`/projects/${id}`));
        }
        for (const id of made.clients) {
            try { await quiet("PUT", `/clients/${id}`, { archived: true, name: "archived" }); } catch { /* deletion reports it */ }
            results.push(await gone(`/clients/${id}`));
        }
        console.log(`cleanup ${results.every(Boolean) ? "complete" : "INCOMPLETE " + results.filter((x) => !x).length}.`);
        const settingsAfter = (await snapshot()).workspaceSettings;
        if (existsSync(LOCK) || !isDeepStrictEqual(orderedSettings(settingsBefore), orderedSettings(settingsAfter))) throw new Error("Workspace settings changed during the batch: discard it and run again");
        write();
    }
    function write() {
    const context = { role: "owner", plan, tokenType: "apiKey", workspaceSettings: redact(settingsBefore) };
    const common = { environment: "developer", recordedAt: new Date().toISOString(), producer: "scripts/live/reads-probe.mjs", context };
    writeFileSync(values.out, JSON.stringify({ description: "List paging on developer.clockify.me with one owner API key: for each list an " +
        "unparameterised page, page one and two of size one, sizes " + LARGEST + ", " + ABOVE + ", 200 and 201 and page 1000, with the Last-Page and " +
        "Total-Count headers. " + SEED + " zz-measure records per seeded list. Responses keep the row count and the first ID. Every record was removed.",
        ...common, refusals, rows: paging }, null, 1) + "\n");
    writeFileSync(values.nulls, JSON.stringify({ description: "Create, read, list and update answers on developer.clockify.me with one owner API " +
        "key, for records written with their optional fields omitted (state.empty true) and set (state.empty false). Text other than " +
        "identifiers, zz-measure names, enums, instants and amounts is masked as redacted; nulls and missing keys are as answered. Every record was removed.",
        ...common, refusals, rows: nulls }, null, 1) + "\n");
    console.log(JSON.stringify({ paging: paging.length, nulls: nulls.length, refusals: refusals.length }));
    }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
