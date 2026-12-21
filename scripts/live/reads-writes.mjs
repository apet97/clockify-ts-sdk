#!/usr/bin/env node
// Write answers for nullability, in the developer workspace with one owner
// API key: one lifecycle per record kind (entries, tasks, projects, groups,
// holidays, webhooks, custom fields, expense categories, invoices with items
// and payments), each answer masked as reads-probe.mjs masks it. Every
// zz-measure-reads- record is removed again. Writes wait while the settings
// agent holds its lock; the settings are compared (lists sorted) before and
// after, and a change or a lock during the batch discards it.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/reads-writes.mjs --workspace <id> --out <file>
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { mask, orderedSettings } from "./reads-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const LOCK = `${homedir()}/clockify-platform/mission/runs/R12/settings.lock`;
const DAY = "2023-10-18";
const catalog = JSON.parse(readFileSync(new URL("../../spec/surface/operation-parity.json", import.meta.url))).operations;

// The catalog operation whose route matches a concrete path.
export function resolve(method, path) {
    const parts = path.split("/");
    const op = catalog.find((o) => o.method === method && o.path.split("/").length === parts.length &&
        o.path.split("/").every((seg, i) => seg.startsWith("{") || seg === parts[i]) &&
        // Prefer literal segments over parameters.
        !catalog.some((other) => other !== o && other.method === method && other.path.split("/").length === parts.length &&
            other.path.split("/").every((seg, i) => seg.startsWith("{") || seg === parts[i]) &&
            other.path.split("/").filter((s) => !s.startsWith("{")).length > o.path.split("/").filter((s) => !s.startsWith("{")).length));
    return op && { operationId: op.operationId, template: op.path };
}

async function main() {
    const { values } = parseArgs({ options: { role: { type: "string", default: "owner" }, workspace: { type: "string" }, out: { type: "string" } } });
    const key = process.env.CLOCKIFY_DEV_API_KEY, ws = values.workspace;
    if (!key || !ws || !values.out) throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <id> --out <file>");
    if (ws !== "69bda6b317a0c5babe34b4ff") throw new Error("Only the developer workspace 69bda6b317a0c5babe34b4ff is allowed");
    if (!["owner", "admin", "team_manager", "project_manager", "member"].includes(values.role)) throw new Error("--role names one of the five workspace roles");
    const redact = redactor(ws);
    redact(ws);
    const headers = { "X-Api-Key": key, "Content-Type": "application/json" };
    // Records another role created are removed with the owner key when one is given.
    const cleanupHeaders = { ...headers, "X-Api-Key": process.env.CLOCKIFY_CLEANUP_API_KEY || key };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const rows = [], refusals = [];
    async function raw(method, url, body, as = headers) {
        for (let wait = 1000; ; wait = Math.min(wait * 2, 10_000)) {
            const response = await fetch(url, { method, headers: as, body: body === undefined ? undefined : JSON.stringify(body) });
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
    async function call(name, method, path, { query, body, entity } = {}) {
        // A step whose record an earlier refusal never created is skipped, not sent.
        if (path.includes("undefined") || JSON.stringify(body ?? null).includes("undefined")) return { status: 0, data: null };
        const target = `${BASE}/workspaces/${ws}${path}` + (query ? "?" + new URLSearchParams(query) : "");
        const { response, data } = await raw(method, target, body);
        const found = resolve(method, `/workspaces/{workspaceId}${path}`);
        if (!found) throw new Error("No catalog route for " + method + " " + path.replace(/[a-f0-9]{24}/g, "{id}"));
        rows.push(redact({ case: name, operationId: found.operationId, method, path: found.template, status: response.status,
            request: { path: `/workspaces/${ws}${path}`, ...(query ? { query } : {}), ...(body === undefined ? {} : { body: mask(body) }) },
            response: response.status < 300 ? mask(data) : { code: data?.code ?? null, message: data?.message ?? null },
            ...(entity ? { entity } : {}) }));
        return { status: response.status, data };
    }
    const snapshot = async () => {
        const data = await fetch(`${BASE}/workspaces/${ws}`, { headers }).then((r) => r.json());
        if (data?.id !== ws) throw new Error("The key does not open the named workspace");
        return data;
    };
    while (existsSync(LOCK)) await sleep(5000);
    const info = await snapshot();
    const settingsBefore = info.workspaceSettings;
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const me = await fetch(`${BASE}/user`, { headers }).then((r) => r.json());
    const run = "zz-measure-reads-" + Date.now().toString(36) + "-";
    const made = [];
    const keep = (kind, id, extra) => { if (id) made.push({ kind, id, ...extra }); return id; };
    const ok = (r) => r.status < 300 ? r.data : null;
    try {
        const client = ok(await call("setup.client", "POST", "/clients", { body: { name: run + "client" } }));
        keep("client", client?.id);
        const project = ok(await call("setup.project", "POST", "/projects", { body: { name: run + "project", clientId: client?.id, billable: true, isPublic: false } }));
        // A role refused the project (forceProjects needs one for every entry) logs time on a public
        // project the owner key makes; that setup call is not a measured row.
        const fallback = !project && headers !== cleanupHeaders && cleanupHeaders["X-Api-Key"] !== key
            ? (await raw("POST", `${BASE}/workspaces/${ws}/projects`, { name: run + "project", billable: true, isPublic: true }, cleanupHeaders)).data : null;
        const P = keep("project", project?.id ?? fallback?.id);
        const task = ok(await call("setup.task", "POST", `/projects/${P}/tasks`, { body: { name: run + "task" } }));
        const tag = ok(await call("setup.tag", "POST", "/tags", { body: { name: run + "tag" } }));
        keep("tag", tag?.id);
        const entry = ok(await call("setup.entry", "POST", "/time-entries", { body: { start: `${DAY}T08:00:00Z`, end: `${DAY}T09:00:00Z`, projectId: P, description: run + "entry" } }));
        keep("entry", entry?.id);

        // Entries.
        const dup = ok(await call("entry.duplicate", "POST", `/user/${me.id}/time-entries/${entry?.id}/duplicate`));
        keep("entry", dup?.id);
        const forUser = ok(await call("entry.createForUser", "POST", `/user/${me.id}/time-entries`, { body: { start: `${DAY}T10:00:00Z`, end: `${DAY}T10:30:00Z`, projectId: P } }));
        keep("entry", forUser?.id);
        await call("entry.updateMany", "PUT", `/user/${me.id}/time-entries`, { body: [{ id: entry?.id, start: `${DAY}T08:00:00Z`, end: `${DAY}T09:00:00Z`, projectId: P, description: run + "entry", billable: true, tagIds: [tag?.id], taskId: task?.id }] });
        await call("entry.invoiced", "PATCH", "/time-entries/invoiced", { body: { timeEntryIds: [entry?.id], invoiced: false } });
        const many = [dup?.id, forUser?.id].filter(Boolean);
        const removed = await call("entry.deleteMany", "DELETE", `/user/${me.id}/time-entries`, { query: { "time-entry-ids": many.join(",") } });
        if (removed.status < 300) for (const id of many) made.splice(made.findIndex((m) => m.id === id), 1);

        // Task and project rates, estimate, memberships, template flag.
        await call("task.hourlyRate", "PUT", `/projects/${P}/tasks/${task?.id}/hourly-rate`, { body: { amount: 1000 } });
        await call("task.costRate", "PUT", `/projects/${P}/tasks/${task?.id}/cost-rate`, { body: { amount: 500 } });
        await call("project.estimate", "PATCH", `/projects/${P}/estimate`, { body: { timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true, resetOption: null, includeNonBillable: true } } });
        await call("project.addMembers", "POST", `/projects/${P}/memberships`, { body: { userIds: [me.id], remove: false } });
        await call("project.memberships", "PATCH", `/projects/${P}/memberships`, { body: { memberships: [{ userId: me.id, hourlyRate: { amount: 100 } }] } });
        await call("project.userHourlyRate", "PUT", `/projects/${P}/users/${me.id}/hourly-rate`, { body: { amount: 100 } });
        await call("project.userCostRate", "PUT", `/projects/${P}/users/${me.id}/cost-rate`, { body: { amount: 50 } });
        await call("project.template", "PATCH", `/projects/${P}/template`, { body: { isTemplate: true } });
        await call("project.untemplate", "PATCH", `/projects/${P}/template`, { body: { isTemplate: false } });

        // Group membership.
        const group = ok(await call("group.create", "POST", "/user-groups", { body: { name: run + "group" } }));
        keep("group", group?.id);
        await call("group.addUser", "POST", `/user-groups/${group?.id}/users`, { body: { userId: me.id } });
        await call("group.removeUser", "DELETE", `/user-groups/${group?.id}/users/${me.id}`);

        // Holiday.
        const period = { startDate: "2030-01-01", endDate: "2030-01-01" };
        const holiday = ok(await call("holiday.create", "POST", "/holidays", { body: { name: run + "holiday", datePeriod: period, occursAnnually: false,
            everyoneIncludingNew: false, users: { contains: "CONTAINS", ids: [me.id], status: "ALL" } }, entity: { empty: true } }));
        keep("holiday", holiday?.id);
        if (holiday) await call("holiday.update", "PUT", `/holidays/${holiday?.id}`, { body: { name: run + "holiday", datePeriod: period, occursAnnually: false,
            everyoneIncludingNew: false, color: "#8BC34A", users: { contains: "CONTAINS", ids: [me.id], status: "ALL" } } });

        // Webhook.
        const hook = ok(await call("webhook.create", "POST", "/webhooks", { body: { name: "zz-measure-reads-hook", url: "https://example.com/zz-measure-reads",
            webhookEvent: "NEW_TAG", triggerSource: [ws], triggerSourceType: "WORKSPACE_ID" } }));
        keep("webhook", hook?.id);
        if (hook) {
            await call("webhook.get", "GET", `/webhooks/${hook?.id}`);
            await call("webhook.update", "PUT", `/webhooks/${hook?.id}`, { body: { name: "zz-measure-reads-hook", url: "https://example.com/zz-measure-reads-2",
                webhookEvent: "NEW_TAG", triggerSource: [ws], triggerSourceType: "WORKSPACE_ID" } });
            await call("webhook.token", "PATCH", `/webhooks/${hook?.id}/token`);
        }

        // Custom field, workspace and project.
        const field = ok(await call("field.create", "POST", "/custom-fields", { body: { name: run + "field", type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" } }));
        keep("field", field?.id);
        if (field) {
            await call("field.update", "PUT", `/custom-fields/${field?.id}`, { body: { name: run + "field", type: "TXT", status: "VISIBLE" } });
            await call("field.project", "PATCH", `/projects/${P}/custom-fields/${field?.id}`, { body: { defaultValue: "measured", status: "VISIBLE" } });
            await call("field.projectRemove", "DELETE", `/projects/${P}/custom-fields/${field?.id}`);
        }

        // Expense category.
        const category = ok(await call("category.create", "POST", "/expenses/categories", { body: { name: run + "category" } }));
        keep("category", category?.id);
        if (category) {
            await call("category.update", "PUT", `/expenses/categories/${category?.id}`, { body: { name: run + "category-2", hasUnitPrice: false } });
            await call("category.archive", "PATCH", `/expenses/categories/${category?.id}/status`, { body: { archived: true } });
        }

        // Invoice with an item and a payment.
        const invoice = ok(await call("invoice.create", "POST", "/invoices", { body: { clientId: client?.id, currency: "USD", number: run + "inv",
            issuedDate: "2023-10-19T00:00:00Z", dueDate: "2023-11-02T00:00:00Z" } }));
        keep("invoice", invoice?.id);
        if (invoice) {
            await call("invoice.get", "GET", `/invoices/${invoice?.id}`);
            await call("invoice.update", "PUT", `/invoices/${invoice?.id}`, { body: { currency: "USD", number: run + "inv", issuedDate: "2023-10-19T00:00:00Z",
                dueDate: "2023-11-02T00:00:00Z", discountPercent: 0, taxPercent: 0, tax2Percent: 0, clientId: client?.id } });
            await call("invoice.addItem", "POST", `/invoices/${invoice?.id}/items`, { body: { description: "measured item", itemType: "Service",
                quantity: 100, unitPrice: 1000, applyTaxes: "NONE" } });
            await call("invoice.addPayment", "POST", `/invoices/${invoice?.id}/payments`, { body: { amount: 500, paymentDate: "2023-10-20T00:00:00Z", note: "measured" } });
            // The payment answer is the invoice; the payment ID comes from the payment list.
            const payments = ok(await call("invoice.payments", "GET", `/invoices/${invoice?.id}/payments`));
            const payment = Array.isArray(payments) ? payments[0] : undefined;
            if (payment?.id) await call("invoice.deletePayment", "DELETE", `/invoices/${invoice?.id}/payments/${payment.id}`);
            await call("invoice.deleteItem", "DELETE", `/invoices/${invoice?.id}/items/1`);
            await call("invoice.status", "PATCH", `/invoices/${invoice?.id}/status`, { body: { invoiceStatus: "SENT" } });
            const copy = ok(await call("invoice.duplicate", "POST", `/invoices/${invoice?.id}/duplicate`));
            keep("invoice", copy?.id);
        }

        // Deletes that answer with the record.
        const drop = async (name, kind, path) => {
            const r = await call(name, "DELETE", path);
            if (r.status < 300) { const i = made.findIndex((m) => m.kind === kind && path.endsWith(m.id)); if (i >= 0) made.splice(i, 1); }
        };
        for (const m of made.filter((x) => x.kind === "invoice")) await drop("invoice.delete", "invoice", `/invoices/${m.id}`);
        if (category) await drop("category.delete", "category", `/expenses/categories/${category?.id}`);
        if (field) {
            await call("field.deactivate", "PUT", `/custom-fields/${field?.id}`, { body: { name: run + "field", type: "TXT", status: "INACTIVE" } });
            await drop("field.delete", "field", `/custom-fields/${field?.id}`);
        }
        if (hook) await drop("webhook.delete", "webhook", `/webhooks/${hook?.id}`);
        if (holiday) await drop("holiday.delete", "holiday", `/holidays/${holiday?.id}`);
        await drop("group.delete", "group", `/user-groups/${group?.id}`);
        await drop("entry.delete", "entry", `/time-entries/${entry?.id}`);
        await call("task.delete.refused", "DELETE", `/projects/${P}/tasks/${task?.id}`);
        await call("task.done", "PUT", `/projects/${P}/tasks/${task?.id}`, { body: { name: run + "task", status: "DONE" } });
        await call("task.delete", "DELETE", `/projects/${P}/tasks/${task?.id}`);
        await drop("tag.delete", "tag", `/tags/${tag?.id}`);
        await call("project.archive", "PUT", `/projects/${P}`, { body: { name: run + "project", archived: true } });
        await drop("project.delete", "project", `/projects/${P}`);
        await call("client.archive", "PUT", `/clients/${client?.id}`, { body: { name: run + "client", archived: true } });
        await drop("client.delete", "client", `/clients/${client?.id}`);
    } finally {
        // Anything a failed step left behind.
        const paths = { entry: "/time-entries/", tag: "/tags/", group: "/user-groups/", holiday: "/holidays/", webhook: "/webhooks/",
            field: "/custom-fields/", category: "/expenses/categories/", invoice: "/invoices/", project: "/projects/", client: "/clients/" };
        for (const m of made.reverse()) {
            if (m.kind === "category") await raw("PATCH", `${BASE}/workspaces/${ws}/expenses/categories/${m.id}/status`, { archived: true }, cleanupHeaders);
            if (m.kind === "project" || m.kind === "client") await raw("PUT", `${BASE}/workspaces/${ws}${paths[m.kind]}${m.id}`, { name: "archived " + m.id, archived: true }, cleanupHeaders);
            if (m.kind === "field") await raw("PUT", `${BASE}/workspaces/${ws}/custom-fields/${m.id}`, { name: run + "field", type: "TXT", status: "INACTIVE" }, cleanupHeaders);
            const { response } = await raw("DELETE", `${BASE}/workspaces/${ws}${paths[m.kind]}${m.id}`, undefined, cleanupHeaders);
            console.log("cleanup", m.kind, response.status);
        }
    }
    const settingsAfter = (await snapshot()).workspaceSettings;
    if (existsSync(LOCK) || !isDeepStrictEqual(orderedSettings(settingsBefore), orderedSettings(settingsAfter))) {
        throw new Error("Workspace settings changed or were locked during the batch: discard it and run again");
    }
    writeFileSync(values.out, JSON.stringify({ description: "Write answers on developer.clockify.me with one owner API key: one lifecycle per " +
        "record kind, masked as reads-probe.mjs masks them (text other than identifiers, zz-measure names, enums, instants and amounts is " +
        "redacted; nulls and missing keys are as answered). Every record was removed.", environment: "developer",
        recordedAt: new Date().toISOString(), producer: "scripts/live/reads-writes.mjs",
        context: { role: values.role, plan, tokenType: "apiKey", workspaceSettings: redact(settingsBefore) }, refusals, rows }, null, 1) + "\n");
    console.log(JSON.stringify({ rows: rows.length, statuses: rows.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] ?? 0) + 1 }), {}),
        refused: rows.filter((r) => r.status >= 400).map((r) => r.case + ":" + r.status + ":" + r.response.message?.slice(0, 80)) }, null, 1));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
