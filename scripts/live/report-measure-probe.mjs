#!/usr/bin/env node
// Measures how Clockify's report API answers known entries, in the developer
// workspace, with the owner key and the four role keys. Synthetic records
// only (prefix zz-measure-reports-), everything removed again.
//
// Seed (2022-03-15, a Tuesday; UTC offsets: Belgrade +01:00, New York -04:00):
//   project A billable, hourly rate 3333, cost rate 1111; project B not billable;
//   tags T1, T2; one entry per role key on A or B, owner entries crossing both
//   UTC day bounds, a two-tag entry, a 20 s entry and a 7.5 min entry (a half
//   of the workspace's 15-minute rounding step), one entry marked invoiced.
// Reads: summary (each amount mode, tag grouping, rounding, time zones,
// bounds), detailed (pages, page-size limits, sort, filters), weekly,
// attendance, expense detailed, each role's view, shared reports, and the
// delay before a create, edit and delete shows in the detailed and summary
// reports.
//
// Usage: node scripts/live/report-measure-probe.mjs --workspace <id> --out <file>
// Keys come from the environment only (CLOCKIFY_OWNER_API_KEY, CLOCKIFY_ADMIN_API_KEY,
// CLOCKIFY_TEAM_MANAGER_API_KEY, CLOCKIFY_REGULAR_MEMBER_API_KEY,
// CLOCKIFY_PROJECT_MANAGER_API_KEY) and are never written.
import { writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const REPORTS = "https://developer.clockify.me/report/v1";
export const PINNED = "69bda6b317a0c5babe34b4ff";
export const RATE = 3333;
export const COST = 1111;
export const DAY = { start: "2022-03-15T00:00:00.000Z", end: "2022-03-15T23:59:59.999Z" };
export const WEEK = { start: "2022-03-14T00:00:00.000Z", end: "2022-03-20T23:59:59.999Z" };
const LOCK = homedir() + "/clockify-platform/mission/runs/R12/settings.lock";
// The workspace settings report answers depend on; compared before and after the batch.
export function settingsSnapshot(info) {
    const { workspaceSettings: s = {}, hourlyRate, costRate, currencies } = info ?? {};
    return { hourlyRate, costRate, currencies: (currencies ?? []).map(({ code, isDefault }) => ({ code, isDefault })),
        ...Object.fromEntries(["timeRoundingInReports", "round", "onlyAdminsSeeBillableRates", "isCostRateActive", "forceProjects", "forceTags",
            "forceTasks", "forceDescription", "lockTimeEntries", "lockTimeZone", "timeApprovalEnabled", "weekStart", "trackTimeDownToSecond",
            "onlyAdminsSeeAllTimeEntries", "onlyAdminsSeePublicProjectsEntries", "expensesEnabled", "invoicingEnabled", "activeBillableHours",
            "decimalFormat", "currencyFormat", "numberFormat"].map((k) => [k, s[k] ?? null])) };
}
// A 1×1 transparent PNG: the expense endpoint refuses text files.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PERSONAL = /name|email|image|picture|avatar|phone/i;

// Entries: role, project (A|B), tags, start, end.
export const ENTRIES = [
    ["e1", "owner", "A", ["T1", "T2"], "2022-03-15T10:00:00Z", "2022-03-15T11:20:20Z"],
    ["e2", "owner", "A", ["T1"], "2022-03-15T23:30:00Z", "2022-03-16T00:30:00Z"],
    ["e3", "admin", "B", [], "2022-03-15T05:00:00Z", "2022-03-15T05:07:30Z"],
    ["e4", "member", "A", ["T2"], "2022-03-15T12:00:00Z", "2022-03-15T12:10:00Z"],
    ["e5", "team_manager", "A", [], "2022-03-15T13:00:00Z", "2022-03-15T13:01:00Z"],
    ["e6", "project_manager", "B", [], "2022-03-15T14:00:00Z", "2022-03-15T14:30:00Z"],
    ["e7", "owner", "A", [], "2022-03-14T23:50:00Z", "2022-03-15T00:10:00Z"],
    ["e8", "owner", "A", [], "2022-03-15T15:00:00Z", "2022-03-15T15:00:20Z"],
    ["e9", "owner", "A", [], "2022-03-15T15:10:00Z", "2022-03-15T15:17:30Z"],
];

// Drop personal fields (names, emails, pictures) unless they are our own zz- labels.
export function sanitize(value) {
    if (Array.isArray(value)) return value.map(sanitize);
    if (!value || typeof value !== "object") return value;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (PERSONAL.test(k) && !(typeof v === "string" && v.startsWith("zz-measure-"))) continue;
        if (k === "description" && typeof v === "string" && v && !v.startsWith("zz-measure-")) continue;
        out[k] = sanitize(v);
    }
    return out;
}

const pick = (value, keys) => value && typeof value === "object" ?
    Object.fromEntries(keys.filter((k) => Object.hasOwn(value, k)).map((k) => [k, value[k]])) : value;
const totalsOf = (list) => Array.isArray(list) ? list.map((t) => t && { ...pick(t, ["totalTime", "totalBillableTime", "entriesCount", "totalAmount", "numOfCurrencies"]),
    ...(Array.isArray(t.amounts) && { amounts: t.amounts.map((a) => pick(a, ["type", "value", "amountByCurrency"])) }) }) : list;
const groupOf = (g) => ({ ...pick(g, ["_id", "duration", "amount", "amounts", "date"]),
    ...(Array.isArray(g.days) && { days: g.days.map((d) => pick(d, ["date", "duration", "amount"])) }),
    ...(Array.isArray(g.children) && { children: g.children.map(groupOf) }) });
const entryOf = (e) => ({ ...pick(e, ["_id", "id", "description", "userId", "projectId", "billable", "currency", "amount", "rate", "earnedAmount",
    "earnedRate", "costAmount", "costRate", "profitAmount", "approvalStatus", "invoicingInfo", "tagIds"]),
    ...(Array.isArray(e.tags) && { tags: e.tags.map((t) => pick(t, ["_id", "id"])) }),
    ...(e.timeInterval && { timeInterval: pick(e.timeInterval, ["start", "end", "duration", "timeZone", "zonedStart", "zonedEnd"]) }) });

// A recorded request: the path without its query, the query as an object.
export function requestOf(full, body) {
    const [path, query] = full.split("?");
    return { path, ...(query ? { query: Object.fromEntries(new URLSearchParams(query)) } : {}), ...(body === undefined ? {} : { body }) };
}

// Keep only what the report claims read, so nothing else enters the evidence.
export function compact(operationId, data) {
    if (!data || typeof data !== "object") return data ?? null;
    switch (operationId) {
    case "generateSummaryReport": case "getSharedReportsSharedReportId":
        return { keys: Object.keys(data).sort(), totals: totalsOf(data.totals), groupOne: (data.groupOne ?? []).map(groupOf) };
    case "generateDetailedReport":
        return { keys: Object.keys(data).sort(), totals: totalsOf(data.totals), timeentries: (data.timeentries ?? []).map(entryOf) };
    case "generateWeeklyReport":
        return { keys: Object.keys(data).sort(), totals: totalsOf(data.totals),
            totalsByDay: (data.totalsByDay ?? []).map((d) => pick(d, ["date", "duration", "amount"])), groupOne: (data.groupOne ?? []).map(groupOf) };
    case "generateAttendanceReport":
        return { keys: Object.keys(data).sort(), totals: data.totals,
            entities: (data.entities ?? []).map((e) => pick(e, ["userId", "date", "totalDuration", "capacity", "break", "overtime"])) };
    case "generateDetailedReportV1":
        return { keys: Object.keys(data).sort(), totals: data.totals, expenses: (data.expenses ?? []).map((e) => pick(e, ["id", "amount", "billable", "userId", "projectId", "date"])) };
    case "postWorkspacesWorkspaceIdSharedReports": case "putWorkspacesWorkspaceIdSharedReportsSharedReportId":
        return pick(data, ["id", "name", "isPublic", "fixedDate", "type"]);
    case "getWorkspacesWorkspaceIdSharedReports": {
        const list = Array.isArray(data) ? data : data.reports ?? [];
        return { count: data.count ?? null, reports: list.map((r) => pick(r, ["id", "name", "type"])) };
    }
    case "postWorkspacesWorkspaceIdTimeEntries": case "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId": return entryOf(data);
    case "createProject": return pick(data, ["id", "clientId", "billable", "hourlyRate", "costRate"]);
    default: return pick(data, ["id"]);
    }
}

const keyNames = {
    owner: "CLOCKIFY_OWNER_API_KEY", admin: "CLOCKIFY_ADMIN_API_KEY", team_manager: "CLOCKIFY_TEAM_MANAGER_API_KEY",
    member: "CLOCKIFY_REGULAR_MEMBER_API_KEY", project_manager: "CLOCKIFY_PROJECT_MANAGER_API_KEY",
};

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, out: { type: "string" } } });
    const ws = values.workspace;
    if (ws !== PINNED || !values.out) throw new Error("usage: --workspace " + PINNED + " --out <file>");
    const keys = Object.fromEntries(Object.entries(keyNames).map(([role, name]) => [role, process.env[name] ?? (role === "owner" ? process.env.CLOCKIFY_API_KEY : undefined)]));
    if (Object.values(keys).some((k) => !k)) throw new Error("missing a role key");
    const redact = redactor(ws);
    redact(ws);
    const rows = [];
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    async function raw(role, method, url, body, form) {
        if (method !== "GET" && !url.includes(`/workspaces/${PINNED}/`)) throw new Error("write outside the pinned workspace");
        while (method !== "GET" && existsSync(LOCK)) await sleep(2000);
        const headers = { "X-Api-Key": keys[role] };
        if (!form) headers["Content-Type"] = "application/json";
        const response = await fetch(url, { method, headers, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) });
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        return { response, data };
    }
    // base: "api" or "report"; path relative to the workspace unless absolute.
    let call = async function call(name, role, operationId, method, template, path, body, { base = "api", form, extra } = {}) {
        const root = base === "api" ? BASE : REPORTS;
        const prefix = operationId === "getSharedReportsSharedReportId" ? "" : `/workspaces/${ws}`;
        const started = Date.now();
        const { response, data } = await raw(role, method, `${root}${prefix}${path}`, body, form);
        const status = response.status;
        const row = { case: name, role, operationId, method, path: (prefix ? "/workspaces/{workspaceId}" : "") + template, status,
            request: requestOf(`${prefix}${path}`, body),
            response: status < 300 ? compact(operationId, sanitize(data)) : { code: data?.code ?? null, message: typeof data?.message === "string" ? data.message : null },
            ...(extra ?? {}) };
        if (status === 429) row.headers = Object.fromEntries([...response.headers].filter(([k]) => /retry|rate/i.test(k)));
        rows.push(redact(row));
        await sleep(25);
        if (status === 429) await sleep(Number(response.headers.get("retry-after") ?? 1) * 1000);
        return { status, data, ms: Date.now() - started };
    }
    const must = async (...args) => {
        const r = await call(...args);
        if (r.status >= 300) throw new Error(`${args[0]} answered ${r.status}`);
        return r.data;
    };
    const info = await fetch(`${BASE}/workspaces/${ws}`, { headers: { "X-Api-Key": keys.owner } }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const before = settingsSnapshot(info);
    const tag = "zz-measure-reports-" + Date.now().toString(36);
    const made = { entries: [], tags: [], projects: [], shared: [] };
    const ids = {};
    try {
        const client = await must("seed.client", "owner", "postWorkspacesWorkspaceIdClients", "POST", "/clients", "/clients", { name: tag + "-client" });
        made.client = client.id;
        const A = await must("seed.project-a", "owner", "createProject", "POST", "/projects", "/projects",
            { name: tag + "-A", clientId: client.id, billable: true, isPublic: true, hourlyRate: { amount: RATE }, costRate: { amount: COST } });
        made.projects.push(A.id); ids.A = A.id;
        const B = await must("seed.project-b", "owner", "createProject", "POST", "/projects", "/projects",
            { name: tag + "-B", billable: false, isPublic: true });
        made.projects.push(B.id); ids.B = B.id;
        for (const t of ["T1", "T2"]) {
            const created = await must("seed.tag-" + t, "owner", "postWorkspacesWorkspaceIdTags", "POST", "/tags", "/tags", { name: `${tag}-${t}` });
            made.tags.push(created.id); ids[t] = created.id;
        }
        const users = {};
        for (const [name, role, project, tags, start, end] of ENTRIES) {
            const entry = await must("seed." + name, role, "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", "/time-entries",
                { start, end, projectId: ids[project], tagIds: tags.map((t) => ids[t]), description: `${tag}-${name}`, billable: project === "A" });
            made.entries.push({ id: entry.id, role }); ids[name] = entry.id; users[role] = entry.userId;
        }
        await call("seed.invoiced-e4", "owner", "patchWorkspacesWorkspaceIdTimeEntriesInvoiced", "PATCH", "/time-entries/invoiced",
            "/time-entries/invoiced", { timeEntryIds: [ids.e4], invoiced: true });

        const projects = { ids: [ids.A, ids.B], contains: "CONTAINS", status: "ALL" };
        const filter = (over = {}) => ({ dateRangeStart: DAY.start, dateRangeEnd: DAY.end, timeZone: "UTC", exportType: "JSON",
            amountShown: "EARNED", projects, ...over });
        const summary = (name, over = {}, groups = ["USER", "PROJECT"], role = "owner") =>
            call("summary." + name, role, "generateSummaryReport", "POST", "/reports/summary", "/reports/summary",
                filter({ summaryFilter: { groups }, ...over }), { base: "report" });
        const detailed = (name, over = {}, detail = {}, role = "owner") =>
            call("detailed." + name, role, "generateDetailedReport", "POST", "/reports/detailed", "/reports/detailed",
                filter({ detailedFilter: { page: 1, pageSize: 50, ...detail }, ...over }), { base: "report" });

        // Amount modes, grouping, rounding.
        for (const mode of ["EARNED", "COST", "PROFIT", "HIDE_AMOUNT"]) await summary("mode-" + mode, { amountShown: mode });
        await summary("group-tag", {}, ["TAG"]);
        await summary("group-project-tag", {}, ["PROJECT", "TAG"]);
        await summary("rounding", { rounding: true }, ["PROJECT"]);
        await summary("sort-duration-desc", { sortOrder: "DESCENDING", summaryFilter: { groups: ["USER"], sortColumn: "DURATION" } });
        await summary("sort-duration-asc", { sortOrder: "ASCENDING", summaryFilter: { groups: ["USER"], sortColumn: "DURATION" } });
        // Time zones and bounds (wall-clock bounds of the same digits in each zone).
        for (const zone of ["Europe/Belgrade", "America/New_York"]) await summary("zone-" + zone, { timeZone: zone }, ["PROJECT"]);
        await summary("bound-end-at-start", { dateRangeEnd: "2022-03-15T10:00:00.000Z" }, ["PROJECT"]);
        await summary("bound-start-at-end", { dateRangeStart: "2022-03-15T11:20:20.000Z" }, ["PROJECT"]);
        await summary("bound-inside", { dateRangeStart: "2022-03-15T10:00:00.000Z", dateRangeEnd: "2022-03-15T10:30:00.000Z" }, ["PROJECT"]);
        await summary("bound-offset", { dateRangeStart: "2022-03-15T00:00:00.000+05:00", dateRangeEnd: "2022-03-15T23:59:59.999+05:00" }, ["PROJECT"]);
        for (const mode of ["COST", "PROFIT", "EARNED"]) {
            await summary("empty-" + mode, { amountShown: mode, dateRangeStart: "2021-01-05T00:00:00.000Z", dateRangeEnd: "2021-01-05T23:59:59.999Z" }, ["PROJECT"]);
        }

        // Detailed: full page, pages, limits, sort, filters.
        await detailed("full");
        await detailed("rounding", { rounding: true });
        for (const page of [1, 2, 3]) await detailed("page-size-4-page-" + page, {}, { page, pageSize: 4 });
        for (const pageSize of [0, 1, 1000, 1001, 5000]) await detailed("page-size-" + pageSize, {}, { page: 1, pageSize });
        for (const page of [0, -1]) await detailed("page-" + page, {}, { page, pageSize: 4 });
        await detailed("no-detailed-filter", { detailedFilter: undefined });
        for (const column of ["DATE", "DURATION", "USER", "DESCRIPTION"]) {
            for (const order of ["ASCENDING", "DESCENDING"]) await detailed(`sort-${column}-${order}`, { sortOrder: order }, { sortColumn: column });
        }
        const tagsFilter = (contains, list) => ({ tags: { ids: list.map((t) => ids[t]), contains, status: "ALL" } });
        await detailed("tags-contains-T1", tagsFilter("CONTAINS", ["T1"]));
        await detailed("tags-contains-T1-T2", tagsFilter("CONTAINS", ["T1", "T2"]));
        await detailed("tags-not-T1", tagsFilter("DOES_NOT_CONTAIN", ["T1"]));
        await detailed("tags-only-T1", tagsFilter("CONTAINS_ONLY", ["T1"]));
        await detailed("billable-true", { billable: true });
        await detailed("billable-false", { billable: false });
        await detailed("users-member", { users: { ids: [users.member], contains: "CONTAINS", status: "ALL" } });
        await detailed("users-not-member", { users: { ids: [users.member], contains: "DOES_NOT_CONTAIN", status: "ALL" } });
        for (const state of ["INVOICED", "UNINVOICED"]) await detailed("invoicing-" + state, { invoicingState: state });
        for (const state of ["APPROVED", "UNAPPROVED"]) await detailed("approval-" + state, { approvalState: state });
        await detailed("description-e1", { description: `${tag}-e1` });
        await detailed("description-prefix", { description: tag });
        await detailed("zone-belgrade", { timeZone: "Europe/Belgrade" });

        // Other report kinds.
        await call("weekly.user-time", "owner", "generateWeeklyReport", "POST", "/reports/weekly", "/reports/weekly",
            filter({ dateRangeStart: WEEK.start, dateRangeEnd: WEEK.end, weeklyFilter: { group: "USER", subgroup: "TIME" } }), { base: "report" });
        await call("weekly.project-earned", "owner", "generateWeeklyReport", "POST", "/reports/weekly", "/reports/weekly",
            filter({ dateRangeStart: WEEK.start, dateRangeEnd: WEEK.end, weeklyFilter: { group: "PROJECT", subgroup: "EARNED" } }), { base: "report" });
        await call("attendance.day", "owner", "generateAttendanceReport", "POST", "/reports/attendance", "/reports/attendance",
            filter({ attendanceFilter: { page: 1, pageSize: 50 } }), { base: "report" });
        for (const pageSize of [200, 201, 202]) await call("attendance.page-size-" + pageSize, "owner", "generateAttendanceReport", "POST", "/reports/attendance", "/reports/attendance",
            filter({ attendanceFilter: { page: 1, pageSize } }), { base: "report" });
        await call("attendance.page-size-1001", "owner", "generateAttendanceReport", "POST", "/reports/attendance", "/reports/attendance",
            filter({ attendanceFilter: { page: 1, pageSize: 1001 } }), { base: "report" });

        // Roles: the same detailed and summary reads with each key.
        for (const role of ["admin", "team_manager", "project_manager", "member"]) {
            await detailed("role-" + role, {}, {}, role);
            await summary("role-" + role, {}, ["USER"], role);
            await summary("role-hide-" + role, { amountShown: "HIDE_AMOUNT" }, ["USER"], role);
        }

        // Expense report.
        const category = await call("seed.expense-category", "owner", "addExpenseCategory", "POST", "/expenses/categories",
            "/expenses/categories", { name: tag + "-cat", hasUnitPrice: false });
        if (category.status < 300) {
            made.category = category.data.id;
            const form = new FormData();
            form.set("amount", "12.345"); form.set("categoryId", category.data.id); form.set("date", "2022-03-15T12:00:00Z");
            form.set("projectId", ids.A); form.set("userId", users.owner); form.set("billable", "true"); form.set("notes", tag + "-x");
            form.set("file", new Blob([Buffer.from(PNG, "base64")], { type: "image/png" }), "zz.png");
            const expense = await call("seed.expense", "owner", "createExpense", "POST", "/expenses", "/expenses",
                { amount: 12.345, categoryId: "(multipart)", date: "2022-03-15T12:00:00Z", billable: true }, { form });
            if (expense.status < 300) made.expense = expense.data.id;
            await call("expense.detailed", "owner", "generateDetailedReportV1", "POST", "/reports/expenses/detailed", "/reports/expenses/detailed",
                filter({ detailedFilter: { page: 1, pageSize: 50 } }), { base: "report" });
        }

        // The same limits, refusals and views with each role key (HIDE_AMOUNT: these roles may not see rates).
        const hide = { amountShown: "HIDE_AMOUNT" };
        for (const role of ["admin", "team_manager", "project_manager", "member"]) {
            const at = `role.${role}.`;
            for (const pageSize of [1000, 1001]) await detailed(`${at}page-size-${pageSize}`.replace("detailed.", ""), hide, { page: 1, pageSize }, role);
            await detailed(at + "no-detailed-filter", { ...hide, detailedFilter: undefined }, {}, role);
            await detailed(at + "view", hide, {}, role);
            await summary(at + "bound-offset", { ...hide, dateRangeStart: "2022-03-15T00:00:00.000+05:00", dateRangeEnd: "2022-03-15T23:59:59.999+05:00" }, ["PROJECT"], role);
            for (const [name, weeklyFilter] of [["user-time", { group: "USER", subgroup: "TIME" }], ["project-earned", { group: "PROJECT", subgroup: "EARNED" }]]) {
                await call(`weekly.${at}${name}`, role, "generateWeeklyReport", "POST", "/reports/weekly", "/reports/weekly",
                    filter({ ...hide, dateRangeStart: WEEK.start, dateRangeEnd: WEEK.end, weeklyFilter }), { base: "report" });
            }
            for (const pageSize of [201, 202]) await call(`attendance.${at}page-size-${pageSize}`, role, "generateAttendanceReport", "POST",
                "/reports/attendance", "/reports/attendance", filter({ ...hide, attendanceFilter: { page: 1, pageSize } }), { base: "report" });
            await call(`expense.${at}detailed`, role, "generateDetailedReportV1", "POST", "/reports/expenses/detailed", "/reports/expenses/detailed",
                filter({ ...hide, detailedFilter: { page: 1, pageSize: 50 } }), { base: "report" });
            await call(`shared.${at}list`, role, "getWorkspacesWorkspaceIdSharedReports", "GET", "/shared-reports", "/shared-reports?page=1&pageSize=50", undefined, { base: "report" });
        }

        // Shared reports.
        const sharedBody = { name: tag + "-shared", type: "SUMMARY", isPublic: true, fixedDate: true, visibleToUsers: [], visibleToUserGroups: [],
            filter: filter({ summaryFilter: { groups: ["PROJECT"] } }) };
        const shared = await call("shared.create", "owner", "postWorkspacesWorkspaceIdSharedReports", "POST", "/shared-reports", "/shared-reports",
            sharedBody, { base: "report" });
        if (shared.status < 300) {
            made.shared.push(shared.data.id);
            const sid = shared.data.id;
            await call("shared.list", "owner", "getWorkspacesWorkspaceIdSharedReports", "GET", "/shared-reports", "/shared-reports?page=1&pageSize=50", undefined, { base: "report" });
            await call("shared.view", "owner", "getSharedReportsSharedReportId", "GET", "/shared-reports/{sharedReportId}", `/shared-reports/${sid}?exportType=JSON`, undefined, { base: "report" });
            await call("shared.view-member", "member", "getSharedReportsSharedReportId", "GET", "/shared-reports/{sharedReportId}", `/shared-reports/${sid}?exportType=JSON`, undefined, { base: "report" });
            await call("shared.update", "owner", "putWorkspacesWorkspaceIdSharedReportsSharedReportId", "PUT", "/shared-reports/{sharedReportId}",
                `/shared-reports/${sid}`, { name: tag + "-shared2", isPublic: false, fixedDate: true }, { base: "report" });
            await call("shared.view-after-update", "owner", "getSharedReportsSharedReportId", "GET", "/shared-reports/{sharedReportId}", `/shared-reports/${sid}?exportType=JSON`, undefined, { base: "report" });
            await call("shared.member-update", "member", "putWorkspacesWorkspaceIdSharedReportsSharedReportId", "PUT", "/shared-reports/{sharedReportId}",
                `/shared-reports/${sid}`, { name: tag + "-shared3", isPublic: false, fixedDate: true }, { base: "report" });
            const del = await call("shared.delete", "owner", "deleteWorkspacesWorkspaceIdSharedReportsSharedReportId", "DELETE", "/shared-reports/{sharedReportId}",
                `/shared-reports/${sid}`, undefined, { base: "report" });
            if (del.status < 300) made.shared.pop();
            await call("shared.view-after-delete", "owner", "getSharedReportsSharedReportId", "GET", "/shared-reports/{sharedReportId}", `/shared-reports/${sid}?exportType=JSON`, undefined, { base: "report" });
        }

        // Lag: write, then poll the detailed and summary reports until they agree.
        const lagFilter = (d) => filter({ description: `${tag}-lag`, ...d });
        async function poll(round, agree) {
            const t0 = Date.now();
            let seen = { detailed: false, summary: false };
            while (Date.now() - t0 < 30_000 && !(seen.detailed && seen.summary)) {
                const afterMs = Date.now() - t0;
                if (!seen.detailed) {
                    const r = await call(`lag.${round}.detailed`, "owner", "generateDetailedReport", "POST", "/reports/detailed", "/reports/detailed",
                        lagFilter({ detailedFilter: { page: 1, pageSize: 50 } }), { base: "report", extra: { afterMs } });
                    seen.detailed = r.status === 200 && agree((r.data?.timeentries ?? []).reduce((s, e) => s + (e.timeInterval?.duration ?? 0), 0), r.data?.timeentries?.length ?? 0);
                }
                if (!seen.summary) {
                    const r = await call(`lag.${round}.summary`, "owner", "generateSummaryReport", "POST", "/reports/summary", "/reports/summary",
                        lagFilter({ summaryFilter: { groups: ["PROJECT"] } }), { base: "report", extra: { afterMs: Date.now() - t0 } });
                    seen.summary = r.status === 200 && agree(r.data?.totals?.[0]?.totalTime ?? 0, r.data?.totals?.[0]?.entriesCount ?? 0);
                }
                await sleep(100);
            }
        }
        const lagEntry = await must("lag.create", "owner", "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", "/time-entries",
            { start: "2022-03-15T16:00:00Z", end: "2022-03-15T16:05:00Z", projectId: ids.A, description: `${tag}-lag` });
        made.entries.push({ id: lagEntry.id, role: "owner" });
        await poll("create", (seconds, n) => n === 1 && seconds === 300);
        await must("lag.edit", "owner", "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "PUT", "/time-entries/{timeEntryId}", `/time-entries/${lagEntry.id}`,
            { start: "2022-03-15T16:00:00Z", end: "2022-03-15T16:10:00Z", projectId: ids.A, description: `${tag}-lag`, billable: true });
        await poll("edit", (seconds, n) => n === 1 && seconds === 600);
        const gone = await call("lag.delete", "owner", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE", "/time-entries/{timeEntryId}", `/time-entries/${lagEntry.id}`);
        if (gone.status < 300) made.entries.pop();
        await poll("delete", (seconds, n) => n === 0 && seconds === 0);
    } catch (error) {
        console.log("Stopped early: " + String(error?.message ?? error).replace(/[a-f0-9]{24}/g, "<id>"));
    } finally {
        const quiet = call;
        // A failed cleanup call is recorded and the next one still runs.
        call = async (...args) => { try { return await quiet(...args); } catch { return { status: 0 }; } };
        for (const sid of made.shared) await call("cleanup.shared", "owner", "deleteWorkspacesWorkspaceIdSharedReportsSharedReportId", "DELETE", "/shared-reports/{sharedReportId}", `/shared-reports/${sid}`, undefined, { base: "report" });
        if (made.expense) await call("cleanup.expense", "owner", "deleteExpense", "DELETE", "/expenses/{expenseId}", `/expenses/${made.expense}`);
        if (made.category) {
            await call("cleanup.category-archive", "owner", "archiveExpenseCategory", "PATCH", "/expenses/categories/{categoryId}/status", `/expenses/categories/${made.category}/status`, { archived: true });
            await call("cleanup.category", "owner", "deleteExpenseCategory", "DELETE", "/expenses/categories/{categoryId}", `/expenses/categories/${made.category}`);
        }
        for (const { id, role } of made.entries) {
            const r = await call("cleanup.entry", role, "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE", "/time-entries/{timeEntryId}", `/time-entries/${id}`);
            if (r.status >= 300) await call("cleanup.entry-owner", "owner", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE", "/time-entries/{timeEntryId}", `/time-entries/${id}`);
        }
        for (const id of made.tags) await call("cleanup.tag", "owner", "deleteWorkspacesWorkspaceIdTagsTagId", "DELETE", "/tags/{tagId}", `/tags/${id}`);
        for (const id of made.projects) {
            await call("cleanup.project-archive", "owner", "updateProject", "PUT", "/projects/{projectId}", `/projects/${id}`, { archived: true });
            await call("cleanup.project", "owner", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${id}`);
        }
        if (made.client) {
            await call("cleanup.client-archive", "owner", "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/{clientId}", `/clients/${made.client}`, { archived: true, name: tag + "-client" });
            await call("cleanup.client", "owner", "deleteWorkspacesWorkspaceIdClientsClientId", "DELETE", "/clients/{clientId}", `/clients/${made.client}`);
        }
        const afterInfo = await fetch(`${BASE}/workspaces/${ws}`, { headers: { "X-Api-Key": keys.owner } }).then((r) => r.json());
        const after = settingsSnapshot(afterInfo);
        const unchanged = JSON.stringify(before) === JSON.stringify(after);
        const recording = {
            description: "Report answers for known entries, recorded on developer.clockify.me with the owner key and the admin, team manager, " +
                "project manager and member keys (row.role). Nine entries on 2022-03-15 across two zz-measure projects (one billable, hourly rate " +
                RATE + ", cost rate " + COST + "), two tags and five users; then summary, detailed, weekly, attendance, expense and shared reports, " +
                "and polls after a create, edit and delete. Names, emails and other users' descriptions are removed. Every record was removed.",
            environment: "developer",
            recordedAt: new Date().toISOString(),
            producer: "scripts/live/report-measure-probe.mjs",
            context: { plan, tokenType: "apiKey" },
            settings: { before, ...(unchanged ? {} : { after }), unchanged },
            rows,
        };
        writeFileSync(values.out, JSON.stringify(recording, null, 1) + "\n");
        const failed = rows.filter((r) => r.case.startsWith("cleanup.") && r.status >= 300 && r.case !== "cleanup.entry");
        if (!unchanged) console.log("WORKSPACE SETTINGS CHANGED DURING THE BATCH: discard and redo.");
        console.log(`Recorded ${rows.length} calls; cleanup ${failed.length ? "INCOMPLETE: " + failed.map((r) => r.case).join(",") : "complete"}.`);
    }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
