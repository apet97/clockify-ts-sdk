#!/usr/bin/env node
// Measures what a PUT or PATCH update does to a field its body leaves out. For each operation it makes a
// zz-measure record with every probed field set away from its default, then per field: read, send the full
// body without that field, read again, and restore the full body. Each run uses one role's API key; the
// owner makes the fixtures. Developer workspace only; every record it makes is removed again.
//
// Usage: node scripts/live/update-omission-probe.mjs --group <name> --role <role> --out <file>
// Keys come from the environment only (CLOCKIFY_OWNER_API_KEY and the role key) and are never written.
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { refusal } from "./unknowns-probe.mjs";

const API = "https://developer.clockify.me/api/v1";
const REPORTS = "https://developer.clockify.me/report/v1";
const DEVELOPER_WORKSPACE = "69bda6b317a0c5babe34b4ff";
const KEYS = { owner: "CLOCKIFY_OWNER_API_KEY", admin: "CLOCKIFY_ADMIN_API_KEY", member: "CLOCKIFY_REGULAR_MEMBER_API_KEY",
    team_manager: "CLOCKIFY_TEAM_MANAGER_API_KEY", project_manager: "CLOCKIFY_PROJECT_MANAGER_API_KEY" };
let MARK = "zz-measure-m-clears2-";
const LOCK = homedir() + "/clockify-platform/mission/runs/R12/settings.lock";
const unstable = { locked: false };
// Settings compared with every list sorted, so order alone is no change.
const canonical = (value) => JSON.stringify(value, (_k, v) => Array.isArray(v) ? [...v].map((x) => JSON.stringify(x)).sort().map((x) => JSON.parse(x))
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);

const clone = (value) => JSON.parse(JSON.stringify(value));
export function without(body, field) {
    const copy = clone(body), parts = field.split("."), last = parts.pop();
    let at = copy;
    for (const part of parts) at = at?.[part];
    if (at && typeof at === "object") delete at[last];
    return copy;
}
export function valueAt(value, path) {
    return path.split(".").reduce((at, part) => (at && typeof at === "object" ? at[part] : undefined), value);
}
// Keep the id and the read paths the run compares, nothing else.
export function projection(item, paths) {
    if (!item || typeof item !== "object") return null;
    const out = { id: item.id };
    for (const path of paths) {
        const value = valueAt(item, path);
        if (value === undefined) continue;
        const parts = path.split(".");
        let at = out;
        for (const part of parts.slice(0, -1)) at = at[part] ??= {};
        at[parts.at(-1)] = clone(value);
    }
    return out;
}

function client(ws, rows, redact) {
    const keyOf = (role) => {
        const key = process.env[KEYS[role]];
        if (!key) throw new Error("missing key for " + role);
        return key;
    };
    async function call({ role, name, method, template, path, query, body, form, host = API, pick, entity, read }) {
        if (ws !== DEVELOPER_WORKSPACE) throw new Error("Refusing a call outside the developer workspace");
        // The settings agent may change workspace settings while it holds the lock: wait, and mark the run unstable.
        while (existsSync(LOCK)) { unstable.locked = true; await new Promise((r) => setTimeout(r, 2000)); }
        const url = `${host}/workspaces/${ws}${path}${query ? "?" + new URLSearchParams(query) : ""}`;
        const headers = { "X-Api-Key": keyOf(role) };
        let payload;
        if (form) {
            payload = new FormData();
            for (const [k, v] of Object.entries(form)) for (const item of [v].flat()) payload.append(k, String(item));
        } else if (body !== undefined) {
            headers["Content-Type"] = "application/json";
            payload = JSON.stringify(body);
        }
        let response, text;
        for (let delay = 1000; ; delay *= 2) {
            response = await fetch(url, { method, headers, body: payload, redirect: "error" });
            text = await response.text();
            if (response.status !== 429 || delay > 10_000) break;
            console.error("429", JSON.stringify(Object.fromEntries(response.headers)), text.slice(0, 300));
            await new Promise((r) => setTimeout(r, (Number(response.headers.get("retry-after")) * 1000) || delay));
        }
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        const ok = response.status < 300;
        const kept = !ok ? refusal(data) ?? (text ? { text: text.slice(0, 200) } : null)
            : pick ? pick(data) : (data && typeof data === "object" && !Array.isArray(data) && data.id ? { id: data.id } : null);
        rows.push(redact({ case: name, role, method, path: "/workspaces/{workspaceId}" + template, status: response.status,
            request: { path: `/workspaces/${ws}${path}`, ...(query && { query }), ...(body !== undefined && { body }), ...(form && { body: form }) },
            response: kept, ...(entity && { entity }), ...(read && { read }) }));
        return { status: response.status, data };
    }
    return call;
}

// One operation: fixture, then per field read / omit / read / restore.
async function measure(call, op, role) {
    const write = (name, body, extra = {}) => call({ role, name, method: op.method, template: op.template, path: op.path,
        host: op.host, ...(op.form ? { form: body } : { body }), ...extra });
    const read = (name) => op.read && call({ role, name, method: "GET", template: op.read.template, path: op.read.path, query: op.read.query,
        host: op.host, pick: (data) => projection(op.read.find(data), op.fields.map((f) => f.read)) });
    await write("prime", op.body);
    for (const field of op.fields) {
        const base = { ...op.body, ...field.base };
        if (field.base) await write("base." + field.write, base);
        await read("before." + field.write);
        await write("omit." + field.write, without(base, field.write), { entity: { omitted: field.write }, read: field.read });
        await read("after." + field.write);
        await write("restore." + field.write, op.body);
    }
}

const groups = {
    async holiday(call, ctx) {
        const { owner, admin, project, task, group } = ctx;
        const body = { name: MARK + "holiday", datePeriod: { startDate: "2099-03-08", endDate: "2099-03-09" }, occursAnnually: true,
            color: "#FF5722", everyoneIncludingNew: false, users: { contains: "CONTAINS", ids: [owner, admin], status: "ALL" },
            userGroups: { contains: "CONTAINS", ids: [group], status: "ALL" },
            automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: project, taskId: task } } };
        const made = await call({ role: "owner", name: "fixture.holiday", method: "POST", template: "/holidays", path: "/holidays", body });
        if (made.status >= 300) throw new Error("holiday create " + made.status);
        const id = made.data.id;
        ctx.cleanup.push(() => call({ role: "owner", name: "cleanup.holiday", method: "DELETE", template: "/holidays/{holidayId}", path: "/holidays/" + id }));
        return [{
            method: "PUT", template: "/holidays/{holidayId}", path: "/holidays/" + id, body,
            read: { template: "/holidays", path: "/holidays", find: (list) => list.find((h) => h.id === id) },
            fields: [
                { write: "name", read: "name" },
                { write: "datePeriod", read: "datePeriod" },
                { write: "datePeriod.endDate", read: "datePeriod" },
                { write: "occursAnnually", read: "occursAnnually" },
                { write: "everyoneIncludingNew", read: "everyoneIncludingNew", base: { everyoneIncludingNew: true } },
                { write: "users", read: "userIds" },
                { write: "userGroups", read: "userGroupIds" },
                { write: "automaticTimeEntryCreation", read: "automaticTimeEntryCreation" },
                { write: "automaticTimeEntryCreation.defaultEntities", read: "taskId" },
            ],
        }];
    },
    async timeoff(call, ctx) {
        const { owner, admin, project, task, group } = ctx;
        const body = { name: MARK + "policy", allowHalfDay: true, allowNegativeBalance: true, everyoneIncludingNew: false, archived: false,
            hasExpiration: true, approve: { requiresApproval: true, specificMembers: true, teamManagers: true, userIds: [admin] },
            users: { contains: "CONTAINS", ids: [owner, admin], status: "ACTIVE" }, userGroups: { contains: "CONTAINS", ids: [group], status: "ACTIVE" },
            color: "#8BC34A", icon: "PLANE", automaticAccrual: { amount: 3, period: "MONTH", timeUnit: "HOURS" },
            negativeBalance: { amount: 2, period: "MONTH", shouldReset: true, timeUnit: "HOURS" },
            automaticTimeEntryCreation: { enabled: true, defaultEntities: { projectId: project, taskId: task } } };
        const made = await call({ role: "owner", name: "fixture.policy", method: "POST", template: "/time-off/policies", path: "/time-off/policies",
            body: { ...body, timeUnit: "HOURS" } });
        if (made.status >= 300) throw new Error("policy create " + made.status);
        const id = made.data.id, path = "/time-off/policies/" + id, template = "/time-off/policies/{policyId}";
        ctx.cleanup.push(async () => {
            await call({ role: "owner", name: "cleanup.policy-archive", method: "PATCH", template, path, body: { status: "ARCHIVED" } });
            return call({ role: "owner", name: "cleanup.policy", method: "DELETE", template, path });
        });
        const read = { template, path, find: (data) => data };
        return [{
            method: "PUT", template, path, body, read,
            fields: ["name", "allowHalfDay", "allowNegativeBalance", "everyoneIncludingNew", "archived", "hasExpiration", "approve",
                "approve.userIds", "approve.requiresApproval", "color", "icon", "automaticAccrual", "negativeBalance",
                "negativeBalance.shouldReset", "automaticTimeEntryCreation"].map((f) => ({ write: f, read: f.split(".")[0] === "approve" ? f : f }))
                .map((f) => ({ ...f, read: { users: "userIds", userGroups: "userGroupIds", hasExpiration: "hasExpiration" }[f.write] ?? f.read }))
                .concat([{ write: "users", read: "userIds" }, { write: "userGroups", read: "userGroupIds" }])
                .map((f) => f.write === "everyoneIncludingNew" ? { ...f, base: { everyoneIncludingNew: true } } : f)
                .map((f) => f.write === "archived" ? { ...f, base: { archived: true } } : f),
        }, {
            method: "PATCH", template, path, body: { status: "ACTIVE" }, read,
            fields: [{ write: "status", read: "archived", base: { status: "ARCHIVED" } }],
        }];
    },
    async webhook(call, ctx) {
        const { project } = ctx;
        const body = { name: "zz-measure-c2-" + ctx.role.slice(0, 6), url: "https://example.com/zz-measure-m-clears2", webhookEvent: "NEW_TASK",
            triggerSourceType: "PROJECT_ID", triggerSource: [project] };
        const made = await call({ role: "owner", name: "fixture.webhook", method: "POST", template: "/webhooks", path: "/webhooks", body });
        if (made.status >= 300) throw new Error("webhook create " + made.status);
        const id = made.data.id, path = "/webhooks/" + id, template = "/webhooks/{webhookId}";
        ctx.cleanup.push(() => call({ role: "owner", name: "cleanup.webhook", method: "DELETE", template, path }));
        return [{
            method: "PUT", template, path, body, read: { template, path, find: (data) => data },
            fields: ["name", "url", "webhookEvent", "triggerSourceType", "triggerSource"].map((f) => ({ write: f, read: f })),
        }];
    },
    async expense(call, ctx) {
        const { owner, project, task } = ctx;
        const cat = { name: MARK + "category", unit: "km", priceInCents: 250, hasUnitPrice: true };
        const made = await call({ role: "owner", name: "fixture.category", method: "POST", template: "/expenses/categories", path: "/expenses/categories", body: cat });
        if (made.status >= 300) throw new Error("category create " + made.status);
        const cid = made.data.id, cpath = "/expenses/categories/" + cid, ctemplate = "/expenses/categories/{categoryId}";
        const other = await call({ role: "owner", name: "fixture.category2", method: "POST", template: "/expenses/categories", path: "/expenses/categories",
            body: { name: MARK + "category2", hasUnitPrice: false } });
        const cid2 = other.data.id;
        const userId = ctx.self;
        const expense = { amount: 12.5, billable: true, categoryId: cid2, date: "2099-01-05T00:00:00Z", notes: MARK + "notes",
            projectId: project, taskId: task, userId };
        let e = await call({ role: ctx.role, name: "fixture.expense", method: "POST", template: "/expenses", path: "/expenses", form: expense });
        // A role that may not record its own expense still gets its update attempts recorded, on an owner-made one.
        if (e.status >= 300) e = await call({ role: "owner", name: "fixture.expense-owner", method: "POST", template: "/expenses", path: "/expenses", form: expense });
        if (e.status >= 300) throw new Error("expense create " + e.status);
        const eid = e.data.id, epath = "/expenses/" + eid, etemplate = "/expenses/{expenseId}";
        ctx.cleanup.push(() => call({ role: "owner", name: "cleanup.expense", method: "DELETE", template: etemplate, path: epath }));
        for (const [id, name] of [[cid, "category"], [cid2, "category2"]]) {
            ctx.cleanup.push(async () => {
                await call({ role: "owner", name: "cleanup." + name + "-archive", method: "PATCH", template: ctemplate + "/status", path: "/expenses/categories/" + id + "/status", body: { archived: true } });
                return call({ role: "owner", name: "cleanup." + name, method: "DELETE", template: ctemplate, path: "/expenses/categories/" + id });
            });
        }
        const catRead = { template: "/expenses/categories", path: "/expenses/categories", query: { "page-size": "200" },
            find: (data) => (data?.categories ?? data).find((c) => c.id === cid) };
        const full = { ...expense, amount: 14.5, notes: MARK + "notes2", changeFields: ["AMOUNT", "BILLABLE", "CATEGORY", "DATE", "NOTES", "PROJECT", "TASK", "USER"] };
        const ops = [{
            method: "PUT", template: etemplate, path: epath, form: true, body: full,
            read: { template: etemplate, path: epath, find: (data) => data },
            fields: ["amount", "billable", "categoryId", "date", "notes", "projectId", "taskId", "userId", "changeFields"]
                .map((f) => ({ write: f, read: { amount: "total", changeFields: "notes" }[f] ?? f })),
        }];
        ops.unshift({
            method: "PUT", template: ctemplate, path: cpath, body: cat, read: catRead,
            fields: ["name", "unit", "priceInCents", "hasUnitPrice"].map((f) => ({ write: f, read: f })),
        }, {
            method: "PATCH", template: ctemplate + "/status", path: cpath + "/status", body: { archived: false }, read: catRead,
            fields: [{ write: "archived", read: "archived", base: { archived: true } }],
        });
        return ops;
    },
    async invoice(call, ctx) {
        const client = await call({ role: "owner", name: "fixture.client", method: "POST", template: "/clients", path: "/clients", body: { name: MARK + "client" } });
        const client2 = await call({ role: "owner", name: "fixture.client2", method: "POST", template: "/clients", path: "/clients", body: { name: MARK + "client2" } });
        for (const [c, name] of [[client, "client"], [client2, "client2"]]) {
            ctx.cleanup.push(async () => {
                await call({ role: "owner", name: "cleanup." + name + "-archive", method: "PUT", template: "/clients/{clientId}", path: "/clients/" + c.data.id, body: { name: MARK + name, archived: true } });
                return call({ role: "owner", name: "cleanup." + name, method: "DELETE", template: "/clients/{clientId}", path: "/clients/" + c.data.id });
            });
        }
        const created = { clientId: client.data.id, currency: "EUR", dueDate: "2099-02-01T00:00:00Z", issuedDate: "2099-01-01T00:00:00Z", number: MARK + "invoice" };
        const made = await call({ role: "owner", name: "fixture.invoice", method: "POST", template: "/invoices", path: "/invoices", body: created });
        if (made.status >= 300) throw new Error("invoice create " + made.status);
        const id = made.data.id, path = "/invoices/" + id, template = "/invoices/{invoiceId}";
        ctx.cleanup.push(() => call({ role: "owner", name: "cleanup.invoice", method: "DELETE", template, path }));
        const body = { ...created, clientId: client2.data.id, note: MARK + "note", subject: MARK + "subject", discountPercent: 5, taxPercent: 10,
            tax2Percent: 3, taxType: "COMPOUND", visibleZeroFields: ["TAX"], billFrom: MARK + "from", clientAddress: MARK + "address" };
        const read = { template, path, find: (data) => data };
        const readOf = { discountPercent: "discount", taxPercent: "tax", tax2Percent: "tax2" };
        return [{
            method: "PUT", template, path, body, read,
            fields: Object.keys(body).map((f) => ({ write: f, read: readOf[f] ?? f })),
        }, {
            method: "PATCH", template: template + "/status", path: path + "/status", body: { invoiceStatus: "SENT" }, read,
            fields: [{ write: "invoiceStatus", read: "status" }],
        }];
    },
    async scheduling(call, ctx) {
        const { owner, project, task } = ctx;
        const created = { userId: owner, projectId: project, start: "2099-03-02T00:00:00Z", end: "2099-03-04T00:00:00Z", hoursPerDay: 3,
            includeNonWorkingDays: true, billable: false, note: MARK + "note", taskId: task, startTime: "10:00" };
        const made = await call({ role: "owner", name: "fixture.assignment", method: "POST", template: "/scheduling/assignments/recurring",
            path: "/scheduling/assignments/recurring", body: created });
        if (made.status >= 300) throw new Error("assignment create " + made.status);
        const id = (Array.isArray(made.data) ? made.data[0] : made.data).id;
        const template = "/scheduling/assignments/recurring/{assignmentId}", path = "/scheduling/assignments/recurring/" + id;
        ctx.cleanup.push(() => call({ role: "owner", name: "cleanup.assignment", method: "DELETE", template, path, query: { seriesUpdateOption: "ALL" } }));
        const body = { start: "2099-03-02T00:00:00Z", end: "2099-03-05T00:00:00Z", hoursPerDay: 5, includeNonWorkingDays: true, billable: false,
            note: MARK + "note2", taskId: task, startTime: "11:00", seriesUpdateOption: "THIS_ONE" };
        return [{
            method: "PATCH", template, path, body,
            read: { template: "/scheduling/assignments/all", path: "/scheduling/assignments/all",
                query: { start: "2099-03-01T00:00:00Z", end: "2099-03-31T00:00:00Z" }, find: (list) => list.find((a) => a.id === id) },
            fields: ["start", "end", "hoursPerDay", "includeNonWorkingDays", "billable", "note", "taskId", "startTime", "seriesUpdateOption"]
                .map((f) => ({ write: f, read: { start: "period", end: "period", seriesUpdateOption: "note" }[f] ?? f })),
        }];
    },
    async balances(call, ctx) {
        const { self } = ctx;
        const policy = await call({ role: "owner", name: "fixture.policy", method: "POST", template: "/time-off/policies", path: "/time-off/policies",
            body: { name: MARK + "balance-policy", allowHalfDay: true, allowNegativeBalance: true, everyoneIncludingNew: false, timeUnit: "DAYS",
                approve: { requiresApproval: true, specificMembers: true, teamManagers: false, userIds: [ctx.owner, ctx.admin] },
                users: { contains: "CONTAINS", ids: [ctx.owner, ctx.admin, self], status: "ACTIVE" }, userGroups: { contains: "CONTAINS", ids: [], status: "ACTIVE" } } });
        if (policy.status >= 300) throw new Error("policy create " + policy.status);
        const pid = policy.data.id, ptemplate = "/time-off/policies/{policyId}", ppath = "/time-off/policies/" + pid;
        ctx.cleanup.push(async () => {
            await call({ role: "owner", name: "cleanup.policy-archive", method: "PATCH", template: ptemplate, path: ppath, body: { status: "ARCHIVED" } });
            return call({ role: "owner", name: "cleanup.policy", method: "DELETE", template: ptemplate, path: ppath });
        });
        await call({ role: "owner", name: "fixture.assignment", method: "POST", template: "/time-off/balance/assignment", path: "/time-off/balance/assignment",
            body: { balance: 4, policyId: pid, userIds: [self], note: MARK + "assign" } });
        const listPath = `/time-off/balance/assignment/user/${self}/policy/${pid}`;
        const list = await call({ role: "owner", name: "fixture.assignment-read", method: "GET", template: "/time-off/balance/assignment/user/{userId}/policy/{policyId}", path: listPath });
        const aid = (Array.isArray(list.data) ? list.data : [])[0]?.id;
        const request = await call({ role: "owner", name: "fixture.request", method: "POST", template: "/time-off/policies/{policyId}/users/{userId}/requests",
            path: `/time-off/policies/${pid}/users/${self}/requests`, body: { timeOffPeriod: { period: { start: "2099-05-04T00:00:00Z", end: "2099-05-04T23:59:59Z" } }, note: MARK + "request" } });
        const rid = request.data?.id;
        if (rid) ctx.cleanup.push(() => call({ role: "owner", name: "cleanup.request", method: "DELETE", template: "/time-off/policies/{policyId}/requests/{requestId}", path: `/time-off/policies/${pid}/requests/${rid}` }));
        const ops = [{
            method: "PATCH", template: "/time-off/balance/policy/{policyId}", path: "/time-off/balance/policy/" + pid,
            body: { userIds: [self], value: 5, note: MARK + "balance", sync: true },
            fields: ["userIds", "value", "note", "sync"].map((f) => ({ write: f, read: f })),
        }];
        if (aid) {
            const template = "/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId}", path = `/time-off/balance/assignment/${aid}/user/${self}/policy/${pid}`;
            ctx.cleanup.push(() => call({ role: "owner", name: "cleanup.assignment", method: "DELETE", template, path }));
            ops.push({
                method: "PUT", template, path, body: { balanceChange: 6, note: MARK + "assign2" },
                read: { template: "/time-off/balance/assignment/user/{userId}/policy/{policyId}", path: listPath, find: (data) => data.find((a) => a.id === aid) },
                fields: [{ write: "balanceChange", read: "balance" }, { write: "note", read: "balance" }],
            });
        }
        if (rid) ops.push({
            method: "PATCH", template: "/time-off/policies/{policyId}/requests/{requestId}", path: `/time-off/policies/${pid}/requests/${rid}`,
            body: { status: "REJECTED", note: MARK + "status" }, fields: [{ write: "status", read: "status" }, { write: "note", read: "status" }],
        });
        return ops;
    },
    async series(call, ctx) {
        const { owner, project } = ctx;
        const made = await call({ role: "owner", name: "fixture.assignment", method: "POST", template: "/scheduling/assignments/recurring",
            path: "/scheduling/assignments/recurring", body: { userId: owner, projectId: project, start: "2099-04-06T00:00:00Z", end: "2099-04-07T00:00:00Z",
                hoursPerDay: 2, includeNonWorkingDays: false, billable: true, note: MARK + "series", recurringAssignment: { repeat: true, weeks: 2 } } });
        if (made.status >= 300) throw new Error("assignment create " + made.status);
        const id = (Array.isArray(made.data) ? made.data[0] : made.data).id;
        ctx.cleanup.push(() => call({ role: "owner", name: "cleanup.assignment", method: "DELETE", template: "/scheduling/assignments/recurring/{assignmentId}",
            path: "/scheduling/assignments/recurring/" + id, query: { seriesUpdateOption: "ALL" } }));
        return [{
            method: "PUT", template: "/scheduling/assignments/series/{assignmentId}", path: "/scheduling/assignments/series/" + id,
            body: { start: "2099-04-06T00:00:00Z", end: "2099-04-08T00:00:00Z", repeat: true, weeks: 3 },
            fields: ["start", "end", "repeat", "weeks"].map((f) => ({ write: f, read: f })),
        }];
    },
    async sharedreport(call, ctx) {
        const { admin, group } = ctx;
        const filter = { exportType: "JSON_V1", dateRangeStart: "2099-06-01T00:00:00Z", dateRangeEnd: "2099-06-08T00:00:00Z", summaryFilter: { groups: ["USER"] } };
        const body = { name: MARK + "report", isPublic: true, fixedDate: true, visibleToUsers: [admin], visibleToUserGroups: [group] };
        let made = await call({ role: ctx.role, name: "fixture.report", method: "POST", template: "/shared-reports", path: "/shared-reports", host: REPORTS,
            body: { ...body, type: "SUMMARY", filter } });
        const maker = made.status < 300 ? ctx.role : "owner";
        if (made.status >= 300) made = await call({ role: "owner", name: "fixture.report-owner", method: "POST", template: "/shared-reports", path: "/shared-reports",
            host: REPORTS, body: { ...body, type: "SUMMARY", filter } });
        if (made.status >= 300) throw new Error("report create " + made.status);
        const id = made.data.id, template = "/shared-reports/{sharedReportId}", path = "/shared-reports/" + id;
        ctx.cleanup.push(() => call({ role: maker, name: "cleanup.report", method: "DELETE", template, path, host: REPORTS }));
        return [{
            method: "PUT", template, path, host: REPORTS, body,
            read: { template: "/shared-reports", path: "/shared-reports", find: (data) => (Array.isArray(data) ? data : data?.reports ?? []).find((r) => r.id === id) },
            fields: ["name", "isPublic", "fixedDate", "visibleToUsers", "visibleToUserGroups"].map((f) => ({ write: f, read: f })),
        }];
    },
};

async function main() {
    const { values } = parseArgs({ options: { group: { type: "string" }, role: { type: "string" }, out: { type: "string" } } });
    const ws = process.env.CLOCKIFY_WORKSPACE_ID;
    MARK += ({ owner: "o", admin: "a", team_manager: "tm", project_manager: "pm", member: "m" })[values.role] + "-" + Date.now().toString(36) + "-";
    if (ws !== DEVELOPER_WORKSPACE) throw new Error("Not the developer workspace");
    if (!groups[values.group] || !KEYS[values.role] || !values.out) throw new Error("usage: --group <" + Object.keys(groups) + "> --role <role> --out <file>");
    const key = (role) => process.env[KEYS[role]];
    const me = async (role) => (await fetch(API + "/user", { headers: { "X-Api-Key": key(role) } }).then((r) => r.json())).id;
    // Only the settings agent changes workspace settings, holding this lock; wait for it before writing.
    while (existsSync(LOCK)) await new Promise((r) => setTimeout(r, 2000));
    const snapshot = async () => fetch(`${API}/workspaces/${ws}`, { headers: { "X-Api-Key": key("owner") } }).then((r) => r.json());
    const info = await snapshot();
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const redact = redactor(ws);
    redact(ws);
    const rows = [];
    const call = client(ws, rows, redact);
    const ctx = { role: values.role, owner: await me("owner"), admin: await me("admin"), self: await me(values.role), cleanup: [] };
    try {
        const project = await call({ role: "owner", name: "fixture.project", method: "POST", template: "/projects", path: "/projects",
            body: { name: MARK + values.group + "-project", isPublic: true, billable: true } });
        ctx.project = project.data.id;
        ctx.cleanup.push(async () => {
            await call({ role: "owner", name: "cleanup.project-archive", method: "PUT", template: "/projects/{projectId}", path: "/projects/" + ctx.project, body: { archived: true } });
            return call({ role: "owner", name: "cleanup.project", method: "DELETE", template: "/projects/{projectId}", path: "/projects/" + ctx.project });
        });
        const task = await call({ role: "owner", name: "fixture.task", method: "POST", template: "/projects/{projectId}/tasks", path: `/projects/${ctx.project}/tasks`, body: { name: MARK + "task" } });
        ctx.task = task.data.id;
        const group = await call({ role: "owner", name: "fixture.group", method: "POST", template: "/user-groups", path: "/user-groups", body: { name: MARK + values.group + "-" + values.role } });
        ctx.group = group.data.id;
        ctx.cleanup.push(() => call({ role: "owner", name: "cleanup.group", method: "DELETE", template: "/user-groups/{groupId}", path: "/user-groups/" + ctx.group }));
        for (const op of await groups[values.group](call, ctx)) await measure(call, op, values.role);
    } finally {
        const left = [];
        for (const undo of ctx.cleanup.reverse()) {
            const r = await undo();
            if (r.status >= 300) left.push(r.status);
        }
        console.log(left.length ? "cleanup INCOMPLETE: " + left.join(", ") : "cleanup complete.");
    }
    const after = await snapshot();
    const changed = Object.keys({ ...info.workspaceSettings, ...after.workspaceSettings })
        .filter((k) => canonical(info.workspaceSettings?.[k]) !== canonical(after.workspaceSettings?.[k]));
    if (unstable.locked) changed.push("settings.lock");
    if (changed.length || after.featureSubscriptionType !== info.featureSubscriptionType) {
        console.error("settings-changed " + changed.join(","));
        process.exitCode = 75;
        values.out = values.out.replace(/\.json$/, ".unstable.json");
    }
    const text = JSON.stringify({
        description: "What a PUT or PATCH update does to a field its body leaves out (" + values.group + ", " + values.role + " API key): per field a read, the " +
            "update without that field, a read and a restore, on developer.clockify.me. The owner made every fixture. Every record made was removed.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/update-omission-probe.mjs",
        context: { role: values.role, plan, tokenType: "apiKey", workspaceSettings: redact(info.workspaceSettings) },
        rows,
    }, null, 1) + "\n";
    if ([ws, ...Object.values(KEYS).map((k) => process.env[k]).filter(Boolean)].some((s) => text.includes(s))) throw new Error("unsafe_evidence");
    writeFileSync(values.out, text);
    for (const r of rows) if (r.case.startsWith("omit.") || r.status >= 300) console.log(r.case, r.status, JSON.stringify(r.response).slice(0, 160));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
