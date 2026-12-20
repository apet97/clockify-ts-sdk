#!/usr/bin/env node
// Read-only sweep in the developer workspace with one owner API key:
//
//   paging  The lists reads-probe.mjs does not seed: the same page requests
//           (unparameterised, page one and two of size one, sizes 5000,
//           5001, 200, 201, and page 1000), with the list's own page and
//           size parameter names, in the query or the body.
//   nulls   One answer from every GET in scope, using IDs found by the
//           lists, masked as reads-probe.mjs masks them.
//
// Its only write is one zz-measure webhook when the workspace has none,
// deleted again. POST searches (users/info, invoices/info, time-off
// requests, scheduling totals, webhook logs) only read.
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/reads-sweep.mjs --workspace <id> --paging <file> --nulls <file>
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { mask, orderedSettings, pageSummary } from "./reads-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const REPORTS = "https://developer.clockify.me/report/v1";
const PAGE_HEADERS = ["last-page", "total-count"];
const SIZES = [["largest", "5000"], ["above", "5001"], ["small", "200"], ["aboveSmall", "201"]];
const LOCK = `${homedir()}/clockify-platform/mission/runs/R12/settings.lock`;
const YEAR = { start: "2023-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" };

async function main() {
    const { values } = parseArgs({ options: { role: { type: "string", default: "owner" }, workspace: { type: "string" }, paging: { type: "string" }, nulls: { type: "string" } } });
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    const ws = values.workspace;
    if (!key || !ws || !values.paging || !values.nulls) throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <id> --paging <file> --nulls <file>");
    if (ws !== "69bda6b317a0c5babe34b4ff") throw new Error("Only the developer workspace 69bda6b317a0c5babe34b4ff is allowed");
    if (!["owner", "admin", "team_manager", "project_manager", "member"].includes(values.role)) throw new Error("--role names one of the five workspace roles");
    const redact = redactor(ws);
    redact(ws);
    const headers = { "X-Api-Key": key, "Content-Type": "application/json" };
    const refusals = [];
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
    // One recorded call. base selects the API or the reports host.
    async function call(name, operationId, method, template, path, { query, body, keep, base = BASE } = {}) {
        const target = `${base}/workspaces/${ws}${path}` + (query ? "?" + new URLSearchParams(query) : "");
        const { response, data } = await raw(method, target, body);
        const pageHeaders = Object.fromEntries(PAGE_HEADERS.filter((h) => response.headers.has(h)).map((h) => [h, response.headers.get(h)]));
        const row = redact({ case: name, operationId, method, path: "/workspaces/{workspaceId}" + template, status: response.status,
            request: { path: `/workspaces/${ws}${path}`, ...(query ? { query } : {}), ...(body === undefined ? {} : { body }) },
            headers: pageHeaders,
            response: response.status < 300 ? (keep ? keep(data) : mask(data)) : { code: data?.code ?? null, message: data?.message ?? null } });
        return { row, status: response.status, data };
    }
    // No recording while the settings agent holds its lock.
    while (existsSync(LOCK)) await sleep(5000);
    const info = await fetch(`${BASE}/workspaces/${ws}`, { headers }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const settingsBefore = info.workspaceSettings;
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const me = await fetch(`${BASE}/user`, { headers }).then((r) => r.json());
    const first = async (path, query, pick = (d) => d) => {
        const { data } = await raw("GET", `${BASE}/workspaces/${ws}${path}` + (query ? "?" + new URLSearchParams(query) : ""));
        const items = pick(data);
        return Array.isArray(items) ? items[0] : undefined;
    };
    let [project, tag, client, group, policy, invoice, expense, webhook, holiday, field, entry, category, template] = await Promise.all([
        first("/projects", { "page-size": "1" }), first("/tags", { "page-size": "1" }), first("/clients", { "page-size": "1" }),
        first("/user-groups", { "page-size": "1" }), first("/time-off/policies", { "page-size": "1" }),
        first("/invoices", { "page-size": "1" }, (d) => d?.invoices), first("/expenses", { "page-size": "1" }, (d) => d?.expenses?.expenses),
        first("/webhooks"), first("/holidays"), first("/custom-fields"),
        first(`/user/${me.id}/time-entries`, { "page-size": "1" }), first("/expenses/categories", { "page-size": "1" }, (d) => d?.categories),
        first("/templates", { "page-size": "1" })]);
    // A zz-measure webhook when the workspace has none: the only write, removed at the end.
    let made;
    if (!webhook) {
        const { response, data } = await raw("POST", `${BASE}/workspaces/${ws}/webhooks`, { name: "zz-measure-reads-webhook",
            url: "https://example.com/zz-measure-reads", webhookEvent: "NEW_TAG", triggerSource: [ws], triggerSourceType: "WORKSPACE_ID" });
        // A role without webhook rights is answered with a refusal; its webhook reads are then skipped.
        if (response.status >= 300 && values.role === "owner") throw new Error("webhook create answered " + response.status + " " + data?.message);
        if (response.status < 300) made = webhook = data;
    }
    const task = project && await first(`/projects/${project.id}/tasks`, { "page-size": "1" });
    const shared = await raw("GET", `${REPORTS}/workspaces/${ws}/shared-reports?page=1&pageSize=1`).then(({ data }) => data?.reports?.[0]);

    // Paging. in: where page and size go; size: the size parameter name.
    const lists = [
        { op: "getCreatedEntityInfo", template: "/entities/created", path: "/entities/created", base: { type: "PROJECTS", ...YEAR }, size: "limit" },
        { op: "getUpdatedEntityInfo", template: "/entities/updated", path: "/entities/updated", base: { type: "PROJECTS", ...YEAR }, size: "limit" },
        { op: "getDeletedEntityInfo", template: "/entities/deleted", path: "/entities/deleted", base: { type: "PROJECTS", ...YEAR }, size: "limit" },
        { op: "findUserTeamManagers", template: "/users/{userId}/managers", path: `/users/${me.id}/managers` },
        { op: "getProjectTotals", template: "/scheduling/assignments/projects/totals", path: "/scheduling/assignments/projects/totals", base: YEAR },
        { op: "getUserCapacityTotal", template: "/scheduling/assignments/users/{userId}/totals", path: `/scheduling/assignments/users/${me.id}/totals`, base: YEAR },
        ...policy ? [{ op: "getBalancesForPolicy", template: "/time-off/balance/policy/{policyId}", path: `/time-off/balance/policy/${policy.id}` }] : [],
        { op: "getBalanceForUser", template: "/time-off/balance/user/{userId}", path: `/time-off/balance/user/${me.id}` },
        ...invoice ? [{ op: "getInvoicePayments", template: "/invoices/{invoiceId}/payments", path: `/invoices/${invoice.id}/payments` }] : [],
        ...webhook ? [{ op: "getWebhookEventStatusesWithLatestLog", template: "/webhooks/{webhookId}/statuses", path: `/webhooks/${webhook.id}/statuses`, size: "size" },
            { op: "getWebhookLogs", template: "/webhooks/{webhookId}/logs", path: `/webhooks/${webhook.id}/logs`, size: "size", method: "POST", bodyBase: {} }] : [],
        { op: "getWorkspacesWorkspaceIdSharedReports", template: "/shared-reports", path: "/shared-reports", size: "pageSize", host: REPORTS, envelope: "reports" },
        // The lists reads-probe.mjs seeds, read here without seeding so every role is measured.
        { op: "getWorkspacesWorkspaceIdTags", template: "/tags", path: "/tags" },
        { op: "findAllGroupsOnWorkspace", template: "/user-groups", path: "/user-groups" },
        { op: "getExpenseCategories", template: "/expenses/categories", path: "/expenses/categories", envelope: "categories" },
        ...project ? [{ op: "findTasksOnProject", template: "/projects/{projectId}/tasks", path: `/projects/${project.id}/tasks` }] : [],
        { op: "getWorkspacesWorkspaceIdUserUserIdTimeEntries", template: "/user/{userId}/time-entries", path: `/user/${me.id}/time-entries` },
        { op: "getWorkspacesWorkspaceIdClients", template: "/clients", path: "/clients" },
        { op: "getWorkspaceProjects", template: "/projects", path: "/projects" },
        { op: "findWorkspaceUsers", template: "/users", path: "/users" },
        { op: "getTimeOffPolicies", template: "/time-off/policies", path: "/time-off/policies" },
        { op: "getApprovalRequests", template: "/approval-requests", path: "/approval-requests" },
        { op: "getWorkspaceInvoices", template: "/invoices", path: "/invoices", envelope: "invoices" },
        { op: "getWorkspaceExpenses", template: "/expenses", path: "/expenses", envelope: "expenses.expenses" },
        { op: "getWorkspacesWorkspaceIdTimeEntriesStatusInProgress", template: "/time-entries/status/in-progress", path: "/time-entries/status/in-progress" },
        { op: "getTemplates", template: "/templates", path: "/templates" },
        { op: "getAllSchedulingAssignments", template: "/scheduling/assignments/all", path: "/scheduling/assignments/all", base: YEAR },
        { op: "filterWorkspaceUsers", template: "/users/info", path: "/users/info", method: "POST", in: "body", size: "pageSize", bodyBase: {} },
        { op: "filterInvoices", template: "/invoices/info", path: "/invoices/info", method: "POST", in: "body", size: "pageSize", bodyBase: {}, envelope: "invoices" },
        { op: "getAllTimeOffRequestsOnWorkspace", template: "/time-off/requests", path: "/time-off/requests", method: "POST", in: "body", size: "pageSize", bodyBase: {}, envelope: "requests" },
        { op: "getScheduledAssignmentsPerProject", template: "/scheduling/assignments/projects/totals", path: "/scheduling/assignments/projects/totals", method: "POST", in: "body", size: "pageSize", bodyBase: YEAR },
        { op: "getUsersCapacityTotals", template: "/scheduling/assignments/user-filter/totals", path: "/scheduling/assignments/user-filter/totals", method: "POST", in: "body", size: "pageSize", bodyBase: YEAR },
    ];
    const pagingJobs = lists.flatMap((list) => {
        const size = list.size ?? "page-size", where = list.in ?? "query", method = list.method ?? "GET";
        const keep = (data) => pageSummary(data, list.envelope);
        const variants = [["default", {}], ["first", { page: "1", [size]: "1" }], ["second", { page: "2", [size]: "1" }],
            ...SIZES.map(([name, n]) => [name, { [size]: n }]), ["past", { page: "1000", [size]: "50" }]];
        return variants.map(([name, extra]) => () => {
            const numeric = where === "body" ? Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, Number(v)])) : extra;
            const query = where === "query" ? (list.base || Object.keys(extra).length ? { ...list.base, ...extra } : undefined) : list.base;
            const body = method === "POST" ? { ...list.bodyBase, ...(where === "body" ? numeric : {}) } : undefined;
            return call(`paging.${list.op}.${name}`, list.op, method, list.template, list.path, { query, body, keep, base: list.host });
        });
    });

    // Nullability: one masked answer per GET in scope.
    const gets = [
        ["getWorkspaceInfo", "", ""], ["getWorkspacesWorkspaceIdClients", "/clients", "/clients"], ["getWorkspaceProjects", "/projects", "/projects"],
        ["getWorkspacesWorkspaceIdTags", "/tags", "/tags"], ["findAllGroupsOnWorkspace", "/user-groups", "/user-groups"],
        ["findWorkspaceUsers", "/users", "/users"], ["getTimeOffPolicies", "/time-off/policies", "/time-off/policies"],
        ["getApprovalRequests", "/approval-requests", "/approval-requests"], ["getWorkspaceInvoices", "/invoices", "/invoices"],
        ["getWorkspaceExpenses", "/expenses", "/expenses"], ["getExpenseCategories", "/expenses/categories", "/expenses/categories"],
        ["getWebhooksOnWorkspace", "/webhooks", "/webhooks"], ["getWorkspaceHolidays", "/holidays", "/holidays"],
        ["listWorkspaceCustomFields", "/custom-fields", "/custom-fields"], ["getInvoiceSettings", "/invoices/settings", "/invoices/settings"],
        ["getWorkspacesWorkspaceIdTimeEntriesStatusInProgress", "/time-entries/status/in-progress", "/time-entries/status/in-progress"],
        ["getWorkspacesWorkspaceIdUserUserIdTimeEntries", "/user/{userId}/time-entries", `/user/${me.id}/time-entries`, { "page-size": "20" }],
        ["getMemberProfile", "/member-profile/{userId}", `/member-profile/${me.id}`],
        ["getWorkspaceHolidaysInPeriod", "/holidays/in-period", "/holidays/in-period", { "assigned-to": me.id, start: "2023-01-01T00:00:00.000Z", end: "2026-12-31T23:59:59.999Z" }],
        ["getTemplates", "/templates", "/templates"],
        ...project ? [["getProjectById", "/projects/{projectId}", `/projects/${project.id}`],
            ["findTasksOnProject", "/projects/{projectId}/tasks", `/projects/${project.id}/tasks`],
            ["listProjectCustomFields", "/projects/{projectId}/custom-fields", `/projects/${project.id}/custom-fields`]] : [],
        ...task ? [["getTaskById", "/projects/{projectId}/tasks/{taskId}", `/projects/${project.id}/tasks/${task.id}`]] : [],
        ...tag ? [["getWorkspacesWorkspaceIdTagsTagId", "/tags/{tagId}", `/tags/${tag.id}`]] : [],
        ...client ? [["getWorkspacesWorkspaceIdClientsClientId", "/clients/{clientId}", `/clients/${client.id}`]] : [],
        ...policy ? [["getTimeOffPolicy", "/time-off/policies/{policyId}", `/time-off/policies/${policy.id}`],
            ["getBalanceAssignmentsForUserAndPolicy", "/time-off/balance/assignment/user/{userId}/policy/{policyId}", `/time-off/balance/assignment/user/${me.id}/policy/${policy.id}`]] : [],
        ...invoice ? [["getInvoiceById", "/invoices/{invoiceId}", `/invoices/${invoice.id}`]] : [],
        ...expense ? [["getExpenseById", "/expenses/{expenseId}", `/expenses/${expense.id}`]] : [],
        ...webhook ? [["getWebhookById", "/webhooks/{webhookId}", `/webhooks/${webhook.id}`]] : [],
        ...entry ? [["getWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "/time-entries/{timeEntryId}", `/time-entries/${entry.id}`]] : [],
        ...template ? [["getTemplate", "/templates/{templateId}", `/templates/${template.id}`]] : [],
    ];
    // Reads whose paging rows keep only a summary, and the POST searches: one full masked answer each.
    const more = [
        ["getCreatedEntityInfo", "/entities/created", "/entities/created", { type: "PROJECTS", ...YEAR, limit: "5" }],
        ["getUpdatedEntityInfo", "/entities/updated", "/entities/updated", { type: "PROJECTS", ...YEAR, limit: "5" }],
        ["getDeletedEntityInfo", "/entities/deleted", "/entities/deleted", { type: "PROJECTS", ...YEAR, limit: "5" }],
        ["findUserTeamManagers", "/users/{userId}/managers", `/users/${me.id}/managers`],
        ["getAllSchedulingAssignments", "/scheduling/assignments/all", "/scheduling/assignments/all", YEAR],
        ["getProjectTotals", "/scheduling/assignments/projects/totals", "/scheduling/assignments/projects/totals", YEAR],
        ["getUserCapacityTotal", "/scheduling/assignments/users/{userId}/totals", `/scheduling/assignments/users/${me.id}/totals`, YEAR],
        ["getBalanceForUser", "/time-off/balance/user/{userId}", `/time-off/balance/user/${me.id}`],
        ...policy ? [["getBalancesForPolicy", "/time-off/balance/policy/{policyId}", `/time-off/balance/policy/${policy.id}`]] : [],
        ...project ? [["getScheduledAssignmentsOnProject", "/scheduling/assignments/projects/totals/{projectId}", `/scheduling/assignments/projects/totals/${project.id}`, YEAR]] : [],
        ...webhook ? [["getWebhookEventStatusesWithLatestLog", "/webhooks/{webhookId}/statuses", `/webhooks/${webhook.id}/statuses`]] : [],
    ];
    const posts = [
        ["filterInvoices", "/invoices/info", { page: 1, pageSize: 5 }],
        ["filterWorkspaceUsers", "/users/info", { page: 1, pageSize: 20 }],
        ["getAllTimeOffRequestsOnWorkspace", "/time-off/requests", { page: 1, pageSize: 20 }],
        ["getScheduledAssignmentsPerProject", "/scheduling/assignments/projects/totals", { ...YEAR, page: 1, pageSize: 20 }],
        ["getUsersCapacityTotals", "/scheduling/assignments/user-filter/totals", { ...YEAR, page: 1, pageSize: 20 }],
        ...entry ? [["getMultipleTimeEntries", "/time-entries/batch", { timeEntryIds: [entry.id] }]] : [],
        ...webhook ? [["getWebhookLogs", `/webhooks/${webhook.id}/logs`, {}, "/webhooks/{webhookId}/logs"]] : [],
    ];
    void group; void holiday; void field; void category;
    const nullJobs = [...gets, ...more].map(([op, template, path, query]) => () => call(`nulls.${op}`, op, "GET", template, path, { query }));
    for (const [op, path, body, template = path] of posts) nullJobs.push(() => call(`nulls.${op}`, op, "POST", template, path, { body }));
    if (shared) nullJobs.push(() => call("nulls.getWorkspacesWorkspaceIdSharedReports", "getWorkspacesWorkspaceIdSharedReports", "GET",
        "/shared-reports", "/shared-reports", { base: REPORTS }));

    const run = async (jobs) => {
        const out = [];
        for (let i = 0; i < jobs.length; i += 20) out.push(...await Promise.all(jobs.slice(i, i + 20).map((job) => job())));
        return out.map((r) => r.row);
    };
    let paging, nulls;
    try {
        paging = await run(pagingJobs);
        nulls = await run(nullJobs);
    } finally {
        if (made) {
            const { response } = await raw("DELETE", `${BASE}/workspaces/${ws}/webhooks/${made.id}`);
            console.log("webhook cleanup " + (response.status < 300 ? "complete" : "INCOMPLETE " + response.status));
        }
    }
    const after = await fetch(`${BASE}/workspaces/${ws}`, { headers }).then((r) => r.json());
    const changed = Object.keys({ ...settingsBefore, ...after.workspaceSettings })
        .filter((k) => JSON.stringify(orderedSettings(settingsBefore?.[k])) !== JSON.stringify(orderedSettings(after.workspaceSettings?.[k])));
    if (changed.length || existsSync(LOCK)) throw new Error("Workspace settings changed or were locked during the batch (" + changed.join(", ") + "): run again");
    const common = { environment: "developer", recordedAt: new Date().toISOString(), producer: "scripts/live/reads-sweep.mjs",
        context: { role: values.role, plan, tokenType: "apiKey", workspaceSettings: redact(settingsBefore) }, refusals };
    writeFileSync(values.paging, JSON.stringify({ description: "Read-only list paging on developer.clockify.me with one owner API key for lists " +
        "that need no seeded records: unparameterised, page one and two of size one, sizes 5000, 5001, 200 and 201, and page 1000, " +
        "with each list's own page-size parameter. Responses keep the row count and the first ID.", ...common, rows: paging }, null, 1) + "\n");
    writeFileSync(values.nulls, JSON.stringify({ description: "One masked answer from each read in scope on developer.clockify.me with one owner " +
        "API key. Text other than identifiers, zz-measure names, enums, instants and amounts is masked as redacted; nulls and missing keys are as answered.",
        ...common, rows: nulls }, null, 1) + "\n");
    console.log(JSON.stringify({ paging: paging.length, nulls: nulls.length, refusals: refusals.length,
        statuses: [...paging, ...nulls].reduce((a, r) => ({ ...a, [r.status]: (a[r.status] ?? 0) + 1 }), {}) }));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
