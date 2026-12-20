#!/usr/bin/env node
// (Recordings made before the rename name their producer scripts/live/write-errors-probe.mjs.)
// Measures how Clockify refuses writes: an empty body, each required field left out, a well-formed or malformed ID that
// names no record in the path, an unknown or archived record named in the body, a duplicate name, and the same valid
// write sent with the admin, project manager, team manager and member API keys. One area per run (--area), developer
// workspace only. Every record it makes is named zz-measure-m-errors2-… and removed again; records Clockify keeps
// (approval request history) are left as the owner allowed.
//
// Usage: node scripts/live/write-refusals-probe.mjs --area <name> --out <file>
// Keys come from ~/clockify-platform/.local/env.addon (or the environment) and are never written.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";
import { MISSING, refusal } from "./unknowns-probe.mjs";

const API = "https://developer.clockify.me/api/v1";
const REPORT = "https://developer.clockify.me/report/v1";
const DEVELOPER_WORKSPACE = "69bda6b317a0c5babe34b4ff";
const MALFORMED = "not-an-id";
const LOCK = homedir() + "/clockify-platform/mission/runs/R12/settings.lock";
const ROLES = ["admin", "project_manager", "team_manager", "member"];
const KEY_NAMES = { owner: ["CLOCKIFY_OWNER_API_KEY", "CLOCKIFY_API_KEY"], admin: ["CLOCKIFY_ADMIN_API_KEY"],
    project_manager: ["CLOCKIFY_PROJECT_MANAGER_API_KEY"], team_manager: ["CLOCKIFY_TEAM_MANAGER_API_KEY"],
    member: ["CLOCKIFY_REGULAR_MEMBER_API_KEY"] };

function loadKeys() {
    const file = homedir() + "/clockify-platform/.local/env.addon";
    const env = { ...process.env };
    if (existsSync(file)) {
        for (const line of readFileSync(file, "utf8").split("\n")) {
            const m = line.replace(/^export\s+/, "").match(/^([A-Z_]+)=(.*)$/);
            if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
        }
    }
    const keys = {};
    for (const [role, names] of Object.entries(KEY_NAMES)) {
        keys[role] = names.map((n) => env[n]).find(Boolean);
        if (!keys[role]) throw new Error("Missing API key for " + role);
    }
    if (env.CLOCKIFY_WORKSPACE_ID !== DEVELOPER_WORKSPACE) throw new Error("The configured workspace is not the developer workspace");
    return keys;
}

// Key order and list order carry no meaning in the settings; compare and store them sorted.
export function sorted(value) {
    if (Array.isArray(value)) return value.map(sorted).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sorted(value[k])]));
    return value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const far = (d) => `2031-0${1 + (d % 8)}-1${d % 9}`;

// Drop a key from a body, or replace it, without touching the original.
const without = (body, field) => Object.fromEntries(Object.entries(body).filter(([k]) => k !== field));

// One call per operation: the empty body against a real record, or for a write without a body a path ID that names
// no record.
export function minimalCases(spec) {
    if (spec.minimal === false) return [];
    if (spec.body !== undefined && !spec.skip?.includes("empty-body") && spec.minimalProbe !== "missing-id") return [{ probe: "empty-body", role: "owner", body: () => ({}) }];
    const param = spec.ids?.[0];
    return param ? [{ probe: "missing-id", field: param, role: "owner", param: [param, MISSING] }] : [];
}

export function cases(spec) {
    const out = [];
    const hasBody = spec.body !== undefined;
    out.push({ probe: "valid", role: "owner" });
    if (hasBody) out.push({ probe: "empty-body", role: "owner", body: () => ({}) });
    for (const field of spec.required ?? []) out.push({ probe: "omitted-field", field, role: "owner", body: (b) => without(b, field) });
    for (const param of spec.ids ?? []) {
        out.push({ probe: "missing-id", field: param, role: "owner", param: [param, MISSING] });
        out.push({ probe: "malformed-id", field: param, role: "owner", param: [param, MALFORMED] });
    }
    for (const [field, ref] of Object.entries(spec.refs ?? {})) {
        out.push({ probe: "unknown-reference", field, role: "owner", body: (b) => ({ ...b, [field]: ref.wrap ? ref.wrap(MISSING) : MISSING }) });
        if (ref.archived) out.push({ probe: "archived-reference", field, role: "owner", body: (b, fx) => ({ ...b, [field]: ref.wrap ? ref.wrap(fx[ref.archived]) : fx[ref.archived] }) });
    }
    if (spec.duplicate) out.push({ probe: "duplicate", field: spec.duplicate, role: "owner", body: (b, fx) => ({ ...b, [spec.duplicate]: spec.duplicateValue(fx) }) });
    for (const extra of spec.extra ?? []) out.push({ role: "owner", ...extra });
    for (const role of spec.roles ?? ROLES) out.push({ probe: spec.roleProbe ?? "role", role });
    return out;
}

async function main() {
    const { values } = parseArgs({ options: { area: { type: "string" }, out: { type: "string" }, minimal: { type: "boolean" },
        "all-roles": { type: "boolean" }, "skip-owner": { type: "boolean" }, repeat: { type: "string" } } });
    if (!values.area || !values.out) throw new Error("usage: --area <name> --out <file>");
    const keys = loadKeys();
    const ws = DEVELOPER_WORKSPACE;
    const redact = redactor(ws);
    redact(ws);
    const rows = [];
    const raw = async (role, method, host, path, body, form) => {
        if (method !== "GET") {
            if (ws !== DEVELOPER_WORKSPACE) throw new Error("Refusing a write outside the developer workspace");
            while (existsSync(LOCK)) await sleep(5000);
        }
        const headers = { "X-Api-Key": keys[role] };
        let payload;
        if (form && body) {
            payload = new FormData();
            for (const [k, v] of Object.entries(body)) {
                if (Array.isArray(v)) for (const item of v) payload.append(k, String(item));
                else payload.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
            }
        } else if (body !== undefined) {
            headers["Content-Type"] = "application/json";
            payload = JSON.stringify(body);
        }
        for (let wait = 1000; ; wait = Math.min(wait * 2, 10_000)) {
            const response = await fetch(`${host}/workspaces/${ws}${path}`, { method, headers, body: payload });
            const text = await response.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = null; }
            if (response.status === 429) {
                const retry = Number(response.headers.get("retry-after"));
                rows.push(redact({ case: "rate-limited", method, path: "/workspaces/{workspaceId}" + "(throttled)", status: 429,
                    request: { path: `/workspaces/${ws}${path}` }, response: { text: text.slice(0, 200) },
                    headers: Object.fromEntries(response.headers) }));
                await sleep(Number.isFinite(retry) && retry > 0 ? retry * 1000 : wait);
                continue;
            }
            return { status: response.status, data, text };
        }
    };
    const record = async (name, op, role, method, template, path, body, entity, host = API, form = false) => {
        const { status, data, text } = await raw(role, method, host, path, body, form);
        rows.push(redact({ case: name, operationId: op, method, path: "/workspaces/{workspaceId}" + template, status,
            ...(role !== "owner" && { role }),
            request: { path: `/workspaces/${ws}${path}`, ...(body !== undefined && { body }) },
            response: status < 300 ? (data?.id ? { id: data.id } : null) : refusal(data) ?? (text ? { text: text.slice(0, 200) } : null),
            ...(entity && { entity }) }));
        return { status, data };
    };
    const fixture = async (method, path, body, host = API, form = false) => {
        const r = await raw("owner", method, host, path, body, form);
        if (r.status >= 300) throw new Error(`fixture ${method} ${path} answered ${r.status}: ${r.text.slice(0, 300)}`);
        return r.data;
    };
    const snapshot = async () => {
        const r = await raw("owner", "GET", API, "", undefined);
        if (r.data?.id !== ws) throw new Error("The owner key does not open the developer workspace");
        const settings = sorted(r.data.workspaceSettings ?? {});
        return { plan: String(r.data.featureSubscriptionType).split("_")[0], settings,
            digest: createHash("sha256").update(JSON.stringify(settings)).digest("hex") };
    };
    while (existsSync(LOCK)) await sleep(5000);
    const before = await snapshot();
    const mark = "zz-measure-m-errors2-" + Date.now().toString(36);
    const fx = { mark, owner: "69bda6b317a0c5babe34b4fe", plain: "69bda6b317a0c5babe34b50d" };
    const cleanup = [];
    const area = AREAS[values.area];
    if (!area) throw new Error("Unknown area " + values.area);
    try {
        await area.setup?.(fx, fixture, cleanup);
        for (const spec of area.specs(fx)) {
            // With --all-roles each minimal call is also sent with the admin, project manager, team manager and member keys.
            const sent = (values.minimal ? minimalCases : cases)(spec).flatMap((c) => !values["all-roles"] ? [c] :
                [...(values["skip-owner"] ? [] : [c]), ...ROLES.map((role) => ({ ...c, role }))])
                // Clockify picks one violation at random when a body breaks several rules: --repeat sends each call N times.
                .flatMap((c) => Array.from({ length: Number(values.repeat ?? 1) }, (_, n) => ({ ...c, sample: n + 1 })));
            for (const c of sent) {
                if (spec.skip?.includes(c.probe)) continue;
                // A write that may consume its target gets a fresh one per call.
                if (spec.enabled && !spec.enabled(fx)) continue;
                let params;
                try {
                    params = spec.fresh && (c.probe === "valid" || c.probe === "role") ? await spec.fresh(fx, fixture) : spec.params?.(fx) ?? {};
                } catch (error) {
                    console.log("SKIPPED", spec.op, c.probe, c.role, error.message.slice(0, 200));
                    continue;
                }
                if (c.param) params[c.param[0]] = c.param[1];
                if (c.params) Object.assign(params, c.params(fx));
                const path = spec.template.replace(/\{(\w+)\}/g, (_, k) => params[k] ?? fx[k]);
                const valid = spec.body === undefined ? undefined : spec.body(fx);
                const body = c.body ? c.body(valid, fx) : valid;
                const entity = c.probe === "valid" ? undefined :
                    c.probe === "missing-id" ? { missingId: true, probe: "missing-id", field: c.field } :
                    c.probe === "malformed-id" ? { malformedId: true, probe: "malformed-id", field: c.field } :
                    { probe: c.probe, ...(c.field && { field: c.field }) };
                const name = [c.probe, c.field, c.role !== "owner" ? c.role : undefined, spec.op, c.sample > 1 ? "sample" + c.sample : undefined].filter(Boolean).join(".");
                const r = await record(name, spec.op, c.role, spec.method, spec.template, path, body, entity, spec.host ?? API, spec.form);
                if (r.status < 300) await spec.after?.(r.data, fx, fixture, params);
            }
        }
    } finally {
        const left = [];
        for (const step of cleanup.reverse()) {
            try { await step(); } catch (error) { left.push(error.message); }
        }
        console.log(left.length ? "cleanup INCOMPLETE: " + left.join("; ") : "cleanup complete.");
    }
    const after = await snapshot();
    const settings = { before: before.digest, after: after.digest, unchanged: before.digest === after.digest,
        changed: Object.keys({ ...before.settings, ...after.settings })
            .filter((k) => JSON.stringify(before.settings[k]) !== JSON.stringify(after.settings[k])) };
    writeFileSync(values.out, JSON.stringify({
        description: `Answers to refused and allowed writes (${values.area}): an empty body, each required field left out, a well-formed ` +
            "ID that names no record and a malformed ID in the path, an unknown or archived record named in the body, a duplicate " +
            "name, and the valid write sent with the admin, project manager, team manager and member API keys (rows marked role), " +
            "recorded on developer.clockify.me. Every record made was removed again, except approval request history.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/write-errors-probe.mjs",
        context: { role: "owner", plan: before.plan, tokenType: "apiKey", workspaceSettings: redact(before.settings) },
        workspaceSettings: settings,
        rows,
    }, null, 1) + "\n");
    for (const r of rows) console.log(r.case, r.status, JSON.stringify(r.response));
    if (!settings.unchanged) {
        console.log("WORKSPACE SETTINGS CHANGED DURING THE BATCH: discard and redo. Changed: " + settings.changed.join(", "));
        process.exitCode = 3;
    }
}

const del = (fixture, path, host) => () => fixture("DELETE", path, undefined, host);
const idOf = (d) => d?.id;

export const AREAS = {
    expenses: {
        async setup(fx, fixture, cleanup) {
            const client = await fixture("POST", "/clients", { name: fx.mark + "-client" });
            cleanup.push(async () => { await fixture("PUT", `/clients/${client.id}`, { name: fx.mark + "-client", archived: true }); await fixture("DELETE", `/clients/${client.id}`); });
            fx.client = client.id;
            const project = await fixture("POST", "/projects", { name: fx.mark + "-project", isPublic: true, clientId: client.id });
            cleanup.push(async () => { await fixture("PUT", `/projects/${project.id}`, { archived: true }); await fixture("DELETE", `/projects/${project.id}`); });
            fx.projectId = project.id;
            const archived = await fixture("POST", "/projects", { name: fx.mark + "-project-archived", isPublic: true });
            cleanup.push(async () => fixture("DELETE", `/projects/${archived.id}`));
            await fixture("PUT", `/projects/${archived.id}`, { archived: true });
            fx.archivedProject = archived.id;
            const category = await fixture("POST", "/expenses/categories", { name: fx.mark + "-category", hasUnitPrice: false });
            cleanup.push(async () => { await fixture("PATCH", `/expenses/categories/${category.id}/status`, { archived: true }); await fixture("DELETE", `/expenses/categories/${category.id}`); });
            fx.categoryId = category.id;
            fx.categoryName = category.name;
            const old = await fixture("POST", "/expenses/categories", { name: fx.mark + "-category-archived", hasUnitPrice: false });
            cleanup.push(async () => fixture("DELETE", `/expenses/categories/${old.id}`));
            await fixture("PATCH", `/expenses/categories/${old.id}/status`, { archived: true });
            fx.archivedCategory = old.id;
            fx.expenses = [];
            cleanup.push(async () => { for (const id of fx.expenses) await fixture("DELETE", `/expenses/${id}`).catch(() => {}); });
            fx.categories = [];
            cleanup.push(async () => {
                for (const id of fx.categories) {
                    await fixture("PATCH", `/expenses/categories/${id}/status`, { archived: true }).catch(() => {});
                    await fixture("DELETE", `/expenses/categories/${id}`).catch(() => {});
                }
            });
            const expense = await fixture("POST", "/expenses", expenseBody(fx), API, true);
            fx.expenseId = expense.id;
            fx.expenses.push(expense.id);
        },
        specs: (fx) => [
            { op: "createExpense", method: "POST", template: "/expenses", form: true, body: expenseBody,
                required: ["amount", "categoryId", "date", "projectId", "userId"],
                refs: { categoryId: { archived: "archivedCategory" }, projectId: { archived: "archivedProject" }, userId: {} },
                after: (d) => { if (d?.id) fx.expenses.push(d.id); } },
            { op: "updateExpense", method: "PUT", template: "/expenses/{expenseId}", form: true,
                body: (f) => ({ ...expenseBody(f), changeFields: ["AMOUNT"] }), ids: ["expenseId"],
                required: ["amount", "categoryId", "date", "userId", "changeFields"],
                refs: { categoryId: { archived: "archivedCategory" }, projectId: { archived: "archivedProject" } } },
            { op: "deleteExpense", method: "DELETE", template: "/expenses/{expenseId}", ids: ["expenseId"],
                fresh: async (f, fixture) => { const e = await fixture("POST", "/expenses", expenseBody(f), API, true); f.expenses.push(e.id); return { expenseId: e.id }; } },
            { op: "addExpenseCategory", method: "POST", template: "/expenses/categories",
                body: (f) => ({ name: f.mark + "-cat-" + Math.random().toString(36).slice(2, 7), hasUnitPrice: false }),
                required: ["name"], duplicate: "name", duplicateValue: (f) => f.categoryName,
                after: (d) => { if (d?.id) fx.categories.push(d.id); } },
            { op: "updateExpenseCategory", method: "PUT", template: "/expenses/categories/{categoryId}",
                body: (f) => ({ name: f.categoryName, hasUnitPrice: false }), ids: ["categoryId"], required: ["name"],
                duplicate: "name", duplicateValue: (f) => f.mark + "-category-archived" },
            { op: "archiveExpenseCategory", method: "PATCH", template: "/expenses/categories/{categoryId}/status",
                body: () => ({ archived: false }), ids: ["categoryId"] },
            { op: "deleteExpenseCategory", method: "DELETE", template: "/expenses/categories/{categoryId}", ids: ["categoryId"],
                params: (f) => ({ categoryId: f.categoryId }),
                fresh: async (f, fixture) => {
                    const c = await fixture("POST", "/expenses/categories", { name: f.mark + "-del-" + Math.random().toString(36).slice(2, 7) });
                    f.categories.push(c.id);
                    await fixture("PATCH", `/expenses/categories/${c.id}/status`, { archived: true });
                    return { categoryId: c.id };
                } },
        ],
    },
    invoices: {
        async setup(fx, fixture, cleanup) {
            const client = await fixture("POST", "/clients", { name: fx.mark + "-client" });
            cleanup.push(async () => { await fixture("PUT", `/clients/${client.id}`, { name: fx.mark + "-client", archived: true }); await fixture("DELETE", `/clients/${client.id}`); });
            fx.clientId = client.id;
            const old = await fixture("POST", "/clients", { name: fx.mark + "-client-archived" });
            cleanup.push(async () => fixture("DELETE", `/clients/${old.id}`));
            await fixture("PUT", `/clients/${old.id}`, { name: fx.mark + "-client-archived", archived: true });
            fx.archivedClient = old.id;
            const project = await fixture("POST", "/projects", { name: fx.mark + "-project", isPublic: true, clientId: client.id });
            cleanup.push(async () => { await fixture("PUT", `/projects/${project.id}`, { archived: true }); await fixture("DELETE", `/projects/${project.id}`); });
            fx.projectId = project.id;
            fx.invoices = [];
            cleanup.push(async () => { for (const id of fx.invoices) await fixture("DELETE", `/invoices/${id}`).catch(() => {}); });
            const inv = await fixture("POST", "/invoices", invoiceBody(fx));
            fx.invoices.push(inv.id);
            fx.invoiceId = inv.id;
            fx.invoiceNumber = invoiceBody(fx).number;
            await fixture("POST", `/invoices/${inv.id}/items`, { description: fx.mark + "-line", quantity: 100, unitPrice: 1000, itemType: "Service", applyTaxes: "NONE" });
            fx.lastPayment = firstId(await fixture("POST", `/invoices/${inv.id}/payments`, { amount: 1, paymentDate: "2030-01-15T00:00:00Z", note: "zz-measure" }));
        },
        specs: (fx) => [
            { op: "addInvoice", method: "POST", template: "/invoices", body: (f) => ({ ...invoiceBody(f), number: f.mark + "-" + Math.random().toString(36).slice(2, 7) }),
                required: ["clientId", "currency", "dueDate", "issuedDate", "number"],
                refs: { clientId: { archived: "archivedClient" } }, duplicate: "number", duplicateValue: (f) => f.invoiceNumber,
                after: (d) => { if (d?.id) fx.invoices.push(d.id); } },
            { op: "updateInvoice", method: "PUT", template: "/invoices/{invoiceId}", ids: ["invoiceId"],
                body: (f) => ({ ...invoiceBody(f), taxPercent: 0, tax2Percent: 0, discountPercent: 0 }),
                required: ["currency", "discountPercent", "dueDate", "issuedDate", "number", "tax2Percent", "taxPercent"],
                refs: { clientId: { archived: "archivedClient" } } },
            { op: "addInvoiceItem", method: "POST", template: "/invoices/{invoiceId}/items", ids: ["invoiceId"],
                body: (f) => ({ description: f.mark + "-line", quantity: 100, unitPrice: 1000, itemType: "Service", applyTaxes: "NONE" }),
                required: ["applyTaxes", "description", "itemType", "quantity", "unitPrice"] },
            { op: "importInvoiceItems", method: "POST", template: "/invoices/{invoiceId}/items/import", ids: ["invoiceId"],
                body: (f) => ({ from: "2030-01-01T00:00:00Z", to: "2030-01-31T23:59:59Z", importExpenses: false, timeEntryGroupType: "DETAILED",
                    timeEntryFieldsForDetailedGroup: ["DESCRIPTION"], projectFilter: { contains: "CONTAINS", ids: [f.projectId], status: "ACTIVE" } }),
                required: ["from", "importExpenses", "projectFilter", "timeEntryGroupType", "to"] },
            { op: "deleteInvoiceItem", method: "DELETE", template: "/invoices/{invoiceId}/items/{order}", ids: ["invoiceId"],
                params: () => ({ order: "1" }), skip: ["valid", "role"] },
            { op: "addInvoicePayment", method: "POST", template: "/invoices/{invoiceId}/payments", ids: ["invoiceId"],
                body: () => ({ amount: 1, paymentDate: "2030-01-15T00:00:00Z", note: "zz-measure" }), required: ["amount", "paymentDate"],
                after: (d) => { fx.lastPayment = d?.id ?? fx.lastPayment; } },
            { op: "deleteInvoicePayment", method: "DELETE", template: "/invoices/{invoiceId}/payments/{paymentId}", ids: ["invoiceId", "paymentId"],
                params: (f) => ({ invoiceId: f.invoiceId, paymentId: f.lastPayment }),
                fresh: async (f, fixture) => { const p = await fixture("POST", `/invoices/${f.invoiceId}/payments`, { amount: 1, paymentDate: "2030-01-15T00:00:00Z" }); return { invoiceId: f.invoiceId, paymentId: p?.id ?? f.lastPayment }; } },
            { op: "changeInvoiceStatus", method: "PATCH", template: "/invoices/{invoiceId}/status", ids: ["invoiceId"],
                body: () => ({ invoiceStatus: "SENT" }), required: ["invoiceStatus"] },
            { op: "duplicateInvoice", method: "POST", template: "/invoices/{invoiceId}/duplicate", ids: ["invoiceId"],
                after: (d) => { if (d?.id) fx.invoices.push(d.id); } },
            { op: "deleteInvoice", method: "DELETE", template: "/invoices/{invoiceId}", ids: ["invoiceId"],
                fresh: async (f, fixture) => { const i = await fixture("POST", "/invoices", { ...invoiceBody(f), number: f.mark + "-d" + Math.random().toString(36).slice(2, 6) }); f.invoices.push(i.id); return { invoiceId: i.id }; } },
        ],
    },
};

function expenseBody(fx) {
    return { amount: 12.5, categoryId: fx.categoryId, date: "2030-01-10T00:00:00Z", projectId: fx.projectId, userId: fx.owner, notes: fx.mark };
}
function invoiceBody(fx) {
    return { clientId: fx.clientId, currency: "USD", number: fx.mark + "-inv", issuedDate: "2030-01-01T00:00:00Z", dueDate: "2030-02-01T00:00:00Z" };
}


const PLAIN_TARGET = "69bda6b317a0c5babe34b50d";
const rand = () => Math.random().toString(36).slice(2, 8);
const arr = (id) => [id];
let counter = 0;
const day = (n) => new Date(Date.UTC(2031, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
const week = (n) => new Date(Date.UTC(2018, 0, 1) + n * 7 * 86_400_000).toISOString().slice(0, 10) + "T00:00:00Z";
const policyBody = (name) => ({ name, timeUnit: "DAYS", allowHalfDay: false, allowNegativeBalance: true, archived: false,
    everyoneIncludingNew: true, hasExpiration: false, color: "#8BC34A",
    approve: { requiresApproval: true, teamManagers: true, specificMembers: false, userIds: [] },
    users: { contains: "CONTAINS", ids: [], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } });
// One Monday per request, from 2027-03-01, so no two requests overlap.
const offPeriod = () => { const d = new Date(Date.UTC(2027, 2, 1) + (counter++) * 7 * 86_400_000).toISOString().slice(0, 10);
    return { timeOffPeriod: { period: { start: d, days: 1 } }, note: "zz-measure" }; };
async function project(fx, fixture, cleanup, suffix = "") {
    const p = await fixture("POST", "/projects", { name: fx.mark + "-project" + suffix, isPublic: true });
    cleanup.push(async () => { await fixture("PUT", `/projects/${p.id}`, { archived: true }); await fixture("DELETE", `/projects/${p.id}`); });
    return p.id;
}
const firstId = (d) => d?.id ?? (Array.isArray(d) ? d[0]?.id : undefined);

Object.assign(AREAS, {
    timeoff: {
        async setup(fx, fixture, cleanup) {
            fx.policies = [];
            cleanup.push(async () => {
                for (const id of fx.policies) {
                    await fixture("PATCH", `/time-off/policies/${id}`, { status: "ARCHIVED" }).catch(() => {});
                    await fixture("DELETE", `/time-off/policies/${id}`).catch(() => {});
                }
            });
            const make = async (suffix) => { const p = await fixture("POST", "/time-off/policies", policyBody(fx.mark + suffix)); fx.policies.push(p.id); return p.id; };
            fx.policyId = await make("-policy");
            fx.policyName = fx.mark + "-policy";
            fx.policy2Name = fx.mark + "-policy2";
            await make("-policy2");
            fx.archivedPolicy = await make("-policy-archived");
            await fixture("PATCH", `/time-off/policies/${fx.archivedPolicy}`, { status: "ARCHIVED" });
            fx.requests = [];
            cleanup.push(async () => { for (const [p, r] of fx.requests) await fixture("DELETE", `/time-off/policies/${p}/requests/${r}`).catch(() => {}); });
            // The first workspace user who is not one of the four role users and can take time off.
            let req;
            for (const candidate of [PLAIN_TARGET, "69bda6b317a0c5babe34b509", "69bda6b317a0c5babe34b50b", "6aa347f72c1d464d0a0a0c33"]) {
                req = await fixture("POST", `/time-off/policies/${fx.policyId}/users/${candidate}/requests`, offPeriod()).catch(() => undefined);
                if (req) { fx.target = candidate; break; }
            }
            if (!req) throw new Error("No user can take time off");
            fx.requestId = firstId(req);
            fx.requests.push([fx.policyId, fx.requestId]);
            try {
                const ba = await fixture("POST", "/time-off/balance/assignment", { policyId: fx.policyId, userIds: [fx.target], balance: 1, note: "zz-measure" });
                fx.baId = firstId(ba);
                console.log("balance assignment answer keys", JSON.stringify(ba).slice(0, 200));
            } catch (error) { console.log("balance assignment fixture failed", error.message.slice(0, 200)); }
        },
        specs: (fx) => [
            { op: "createTimeOffPolicy", method: "POST", template: "/time-off/policies", body: (f) => policyBody(f.mark + "-p-" + rand()),
                required: ["approve", "name"], duplicate: "name", duplicateValue: (f) => f.policyName,
                after: (d) => { if (d?.id) fx.policies.push(d.id); } },
            { op: "updateTimeOffPolicy", method: "PUT", template: "/time-off/policies/{policyId}", ids: ["policyId"], body: (f) => policyBody(f.policyName),
                required: ["allowHalfDay", "allowNegativeBalance", "approve", "archived", "everyoneIncludingNew", "hasExpiration", "name"],
                duplicate: "name", duplicateValue: (f) => f.policy2Name },
            { op: "changeTimeOffPolicyStatus", method: "PATCH", template: "/time-off/policies/{policyId}", ids: ["policyId"],
                body: () => ({ status: "ACTIVE" }), required: ["status"] },
            { op: "createTimeOffRequest", method: "POST", template: "/time-off/policies/{policyId}/requests", ids: ["policyId"], body: offPeriod,
                required: ["timeOffPeriod"], extra: [{ probe: "archived-reference", field: "policyId", params: (f) => ({ policyId: f.archivedPolicy }) }],
                after: (d, f, x, params) => { const id = firstId(d); if (id) fx.requests.push([params.policyId ?? f.policyId, id]); } },
            { op: "createTimeOffRequestForUser", method: "POST", template: "/time-off/policies/{policyId}/users/{userId}/requests", ids: ["policyId", "userId"],
                params: (f) => ({ userId: f.target }), body: offPeriod, required: ["timeOffPeriod"],
                extra: [{ probe: "archived-reference", field: "policyId", params: (f) => ({ policyId: f.archivedPolicy }) }],
                after: (d, f, x, params) => { const id = firstId(d); if (id) fx.requests.push([params.policyId ?? f.policyId, id]); } },
            { op: "changeTimeOffRequestStatus", method: "PATCH", template: "/time-off/policies/{policyId}/requests/{requestId}", ids: ["policyId", "requestId"],
                params: (f) => ({ requestId: f.requestId }), body: () => ({ status: "APPROVED", note: "zz-measure" }), required: ["status"],
                fresh: async (f, fixture) => { const r = firstId(await fixture("POST", `/time-off/policies/${f.policyId}/users/${f.target}/requests`, offPeriod())); f.requests.push([f.policyId, r]); return { requestId: r }; } },
            { op: "deleteTimeOffRequest", method: "DELETE", template: "/time-off/policies/{policyId}/requests/{requestId}", ids: ["policyId", "requestId"],
                params: (f) => ({ requestId: f.requestId }),
                fresh: async (f, fixture) => { const r = firstId(await fixture("POST", `/time-off/policies/${f.policyId}/users/${f.target}/requests`, offPeriod())); f.requests.push([f.policyId, r]); return { requestId: r }; } },
            { op: "createBalanceAssignment", method: "POST", template: "/time-off/balance/assignment",
                body: (f) => ({ policyId: f.policyId, userIds: [f.target], balance: 1, note: "zz-measure" }), required: ["balance", "policyId", "userIds"],
                refs: { policyId: { archived: "archivedPolicy" }, userIds: { wrap: arr } } },
            { op: "updateBalanceAssignment", method: "PUT", template: "/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId}",
                minimalProbe: "missing-id", ids: ["balanceAssignmentId", "userId", "policyId"],
                params: (f) => ({ balanceAssignmentId: f.baId ?? MISSING, userId: f.target }), body: () => ({ balanceChange: 1, note: "zz-measure" }), required: ["balanceChange"] },
            { op: "deleteBalanceAssignment", method: "DELETE", template: "/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId}",
                minimalProbe: "missing-id", ids: ["balanceAssignmentId", "userId", "policyId"],
                params: (f) => ({ balanceAssignmentId: f.baId ?? MISSING, userId: f.target }), body: () => ({ note: "zz-measure" }), required: ["note"],
                fresh: async (f, fixture) => ({ balanceAssignmentId: firstId(await fixture("POST", "/time-off/balance/assignment", { policyId: f.policyId, userIds: [f.target], balance: 1, note: "zz-measure" })), userId: f.target }) },
            { op: "updateBalance", method: "PATCH", template: "/time-off/balance/policy/{policyId}", ids: ["policyId"],
                body: (f) => ({ userIds: [f.target], value: 2, note: "zz-measure" }), required: ["userIds", "value"], refs: { userIds: { wrap: arr } },
                extra: [{ probe: "archived-reference", field: "policyId", params: (f) => ({ policyId: f.archivedPolicy }) }] },
            { op: "deleteTimeOffPolicy", method: "DELETE", template: "/time-off/policies/{policyId}", ids: ["policyId"],
                extra: [{ probe: "active-record", params: (f) => ({ policyId: f.policyId }) }],
                fresh: async (f, fixture) => { const p = await fixture("POST", "/time-off/policies", policyBody(f.mark + "-pd-" + rand())); f.policies.push(p.id); await fixture("PATCH", `/time-off/policies/${p.id}`, { status: "ARCHIVED" }); return { policyId: p.id }; } },
        ],
    },
    calendar: {
        async setup(fx, fixture, cleanup) {
            fx.projectId = await project(fx, fixture, cleanup);
            const archived = await project(fx, fixture, cleanup, "-archived");
            await fixture("PUT", `/projects/${archived}`, { archived: true });
            fx.archivedProject = archived;
            fx.holidays = [];
            cleanup.push(async () => { for (const id of fx.holidays) await fixture("DELETE", `/holidays/${id}`).catch(() => {}); });
            for (const suffix of ["-holiday", "-holiday2"]) {
                const h = await fixture("POST", "/holidays", holidayBody(fx.mark + suffix));
                fx.holidays.push(h.id);
                fx[suffix === "-holiday" ? "holidayId" : "holiday2"] = h.id;
            }
            fx.assignments = [];
            cleanup.push(async () => { for (const id of fx.assignments) await fixture("DELETE", `/scheduling/assignments/recurring/${id}`).catch(() => {}); });
            const a = await fixture("POST", "/scheduling/assignments/recurring", assignmentBody(fx));
            fx.assignmentId = firstId(a);
            console.log("assignment answer", JSON.stringify(a).slice(0, 160));
            fx.assignments.push(fx.assignmentId);
        },
        specs: (fx) => [
            { op: "createHoliday", method: "POST", template: "/holidays", body: (f) => holidayBody(f.mark + "-h-" + rand()), required: ["datePeriod", "name"],
                duplicate: "name", duplicateValue: (f) => f.mark + "-holiday", after: (d) => { if (d?.id) fx.holidays.push(d.id); } },
            { op: "updateHoliday", method: "PUT", template: "/holidays/{holidayId}", ids: ["holidayId"], body: (f) => holidayBody(f.mark + "-holiday"),
                required: ["datePeriod", "name", "occursAnnually"], duplicate: "name", duplicateValue: (f) => f.mark + "-holiday2" },
            { op: "deleteHoliday", method: "DELETE", template: "/holidays/{holidayId}", ids: ["holidayId"],
                fresh: async (f, fixture) => { const h = await fixture("POST", "/holidays", holidayBody(f.mark + "-hd-" + rand())); f.holidays.push(h.id); return { holidayId: h.id }; } },
            { op: "createRecurringAssignment", method: "POST", template: "/scheduling/assignments/recurring", body: assignmentBody,
                required: ["end", "hoursPerDay", "projectId", "start", "userId"], refs: { projectId: { archived: "archivedProject" }, userId: {} },
                after: (d) => { const id = firstId(d); if (id) fx.assignments.push(id); } },
            { op: "updateRecurringAssignment", method: "PATCH", template: "/scheduling/assignments/recurring/{assignmentId}", ids: ["assignmentId"],
                body: () => ({ start: "2031-06-02T00:00:00Z", end: "2031-06-04T23:59:59Z", hoursPerDay: 2, seriesUpdateOption: "THIS_ONE" }), required: ["end", "start"] },
            { op: "changeRecurringPeriod", method: "PUT", template: "/scheduling/assignments/series/{assignmentId}", ids: ["assignmentId"],
                body: () => ({ repeat: true, weeks: 1 }) },
            { op: "copyScheduledAssignment", method: "POST", template: "/scheduling/assignments/{assignmentId}/copy", ids: ["assignmentId"],
                body: () => ({ userId: PLAIN_TARGET, seriesUpdateOption: "THIS_ONE" }), required: ["userId"], refs: { userId: {} },
                after: (d) => { const list = Array.isArray(d) ? d : [d]; for (const x of list) if (x?.id) fx.assignments.push(x.id); } },
            { op: "publishAssignments", method: "PUT", template: "/scheduling/assignments/publish",
                body: () => ({ start: "2031-06-01T00:00:00Z", end: "2031-06-30T23:59:59Z", notifyUsers: false, userFilter: { contains: "CONTAINS", ids: [PLAIN_TARGET], status: "ACTIVE" } }),
                required: ["end", "start"] },
            { op: "deleteRecurringAssignment", method: "DELETE", template: "/scheduling/assignments/recurring/{assignmentId}", ids: ["assignmentId"],
                fresh: async (f, fixture) => { const id = firstId(await fixture("POST", "/scheduling/assignments/recurring", assignmentBody(f))); f.assignments.push(id); return { assignmentId: id }; } },
        ],
    },
    approvals: {
        async setup(fx, fixture, cleanup) {
            fx.weekN = 0;
            fx.projectId = await project(fx, fixture, cleanup);
            fx.entries = [];
            fx.approvals = [];
            cleanup.push(async () => {
                for (const id of fx.approvals) await fixture("PATCH", `/approval-requests/${id}`, { state: "WITHDRAWN_SUBMISSION" }).catch(() => {});
                for (const id of fx.entries) await fixture("DELETE", `/time-entries/${id}`).catch(() => {});
            });
            // Each submitted week needs time in it: one hour for the owner and one for the plain user, weeks 0 to 39 of 2018.
            await Promise.all(Array.from({ length: 40 }, async (_, n) => {
                const start = week(n).replace("T00:00:00Z", "T09:00:00Z").replace(/-(\d\d)T/, (m, d) => `-${d}T`);
                const at = new Date(Date.parse(start) + 86_400_000).toISOString().replace(".000Z", "Z");
                const end = new Date(Date.parse(at) + 3_600_000).toISOString().replace(".000Z", "Z");
                const body = { start: at, end, projectId: fx.projectId, description: fx.mark };
                for (const path of ["/time-entries", `/user/${PLAIN_TARGET}/time-entries`]) {
                    const e = await fixture("POST", path, body);
                    fx.entries.push(e.id);
                }
            }));
            const r = await fixture("POST", `/approval-requests/users/${PLAIN_TARGET}`, { period: "WEEKLY", periodStart: week(fx.weekN++) });
            fx.approvalRequestId = firstId(r);
            fx.approvals.push(fx.approvalRequestId);
            fx.dupWeek = week(0);
            const own = await fixture("POST", "/approval-requests", { period: "WEEKLY", periodStart: week(fx.weekN) });
            fx.approvals.push(firstId(own));
            fx.ownDupWeek = week(fx.weekN++);
        },
        specs: (fx) => {
            const body = (f) => ({ period: "WEEKLY", periodStart: week(f.weekN++) });
            const dup = { duplicate: "periodStart", duplicateValue: (f) => f.dupWeek };
            const track = (spec) => ({ after: (d) => { const id = firstId(d); if (id) fx.approvals.push(id); }, ...spec });
            return [
                track({ op: "submitApprovalRequest", method: "POST", template: "/approval-requests", body, required: ["periodStart"], duplicate: "periodStart", duplicateValue: (f) => f.ownDupWeek }),
                track({ op: "createApprrovalRequest_1", method: "POST", template: "/approval-requests/{approvalRequestId}", params: () => ({ approvalRequestId: "TIMESHEET" }), body, required: ["periodStart"] }),
                track({ op: "resubmitEntriesForApproval", method: "POST", template: "/approval-requests/resubmit-entries-for-approval", body: (f) => ({ ...body(f), type: "TIMESHEET" }), required: ["periodStart"] }),
                track({ op: "submitApprovalRequestForUser", method: "POST", template: "/approval-requests/users/{userId}", ids: ["userId"], params: () => ({ userId: PLAIN_TARGET }), body, required: ["periodStart"], ...dup }),
                track({ op: "resubmitEntriesForApprovalForUser", method: "POST", template: "/approval-requests/users/{userId}/resubmit-entries-for-approval", ids: ["userId"], params: () => ({ userId: PLAIN_TARGET }), body: (f) => ({ ...body(f), type: "TIMESHEET" }), required: ["periodStart"] }),
                track({ op: "createApprovalForOtherWithType", method: "POST", template: "/approval-requests/users/{userId}/{type}", ids: ["userId"], params: () => ({ userId: PLAIN_TARGET, type: "TIMESHEET" }), body, required: ["periodStart"] }),
                track({ op: "updateApprovalRequest", method: "PATCH", template: "/approval-requests/{approvalRequestId}", ids: ["approvalRequestId"],
                    params: (f) => ({ approvalRequestId: f.approvalRequestId }), body: () => ({ state: "APPROVED", note: "zz-measure" }), required: ["state"],
                    fresh: async (f, fixture) => ({ approvalRequestId: firstId(await fixture("POST", `/approval-requests/users/${PLAIN_TARGET}`, { period: "WEEKLY", periodStart: week(f.weekN++) })) }) }),
            ];
        },
    },
    people: {
        async setup(fx, fixture, cleanup) {
            fx.projectId = await project(fx, fixture, cleanup);
            fx.groups = [];
            cleanup.push(async () => { for (const id of fx.groups) await fixture("DELETE", `/user-groups/${id}`).catch(() => {}); });
            for (const suffix of ["-group", "-group2"]) {
                const g = await fixture("POST", "/user-groups", { name: fx.mark + suffix });
                fx.groups.push(g.id);
                fx[suffix === "-group" ? "groupId" : "group2"] = g.id;
            }
            await fixture("POST", `/user-groups/${fx.groupId}/users`, { userId: PLAIN_TARGET });
            const cf = await fixture("POST", "/custom-fields", { name: fx.mark + "-ucf", type: "TXT", entityType: "USER", status: "INVISIBLE" });
            fx.customFieldId = cf.id;
            cleanup.push(async () => { await fixture("PUT", `/custom-fields/${cf.id}`, { name: fx.mark + "-ucf", type: "TXT", status: "INACTIVE" }).catch(() => {}); await fixture("DELETE", `/custom-fields/${cf.id}`); });
            cleanup.push(async () => fixture("DELETE", `/users/${PLAIN_TARGET}/roles`, { role: "PROJECT_MANAGER", entityId: fx.projectId }).catch(() => {}));
        },
        specs: (fx) => [
            { op: "addNewGroup", method: "POST", template: "/user-groups", body: (f) => ({ name: f.mark + "-g-" + rand() }), required: ["name"],
                duplicate: "name", duplicateValue: (f) => f.mark + "-group", after: (d) => { if (d?.id) fx.groups.push(d.id); } },
            { op: "updateGroup", method: "PUT", template: "/user-groups/{groupId}", ids: ["groupId"], body: (f) => ({ name: f.mark + "-group" }), required: ["name"],
                duplicate: "name", duplicateValue: (f) => f.mark + "-group2" },
            { op: "addUsersToGroup", method: "POST", template: "/user-groups/{groupId}/users", ids: ["groupId"], params: (f) => ({ groupId: f.group2 }),
                body: () => ({ userId: PLAIN_TARGET }), required: ["userId"], refs: { userId: {} } },
            { op: "removeUserFromGroup", method: "DELETE", template: "/user-groups/{groupId}/users/{userId}", ids: ["groupId", "userId"], params: () => ({ userId: PLAIN_TARGET }),
                fresh: async (f, fixture) => { await fixture("POST", `/user-groups/${f.groupId}/users`, { userId: PLAIN_TARGET }).catch(() => {}); return { userId: PLAIN_TARGET }; } },
            { op: "deleteGroup", method: "DELETE", template: "/user-groups/{groupId}", ids: ["groupId"],
                fresh: async (f, fixture) => { const g = await fixture("POST", "/user-groups", { name: f.mark + "-gd-" + rand() }); f.groups.push(g.id); return { groupId: g.id }; } },
            { op: "updateUserStatus", method: "PUT", template: "/users/{userId}", ids: ["userId"], params: () => ({ userId: PLAIN_TARGET }),
                body: () => ({ status: "ACTIVE" }), required: ["status"] },
            { op: "removeMember", method: "DELETE", template: "/users/{userId}", ids: ["userId"], params: () => ({ userId: MISSING }),
                skip: ["valid"], roleProbe: "role-missing-id" },
            { op: "updateUserCostRate", method: "PUT", template: "/users/{userId}/cost-rate", ids: ["userId"], params: () => ({ userId: MISSING }),
                body: () => ({ amount: 100 }), required: ["amount"], skip: ["valid"], roleProbe: "role-missing-id" },
            { op: "updateUserHourlyRate", method: "PUT", template: "/users/{userId}/hourly-rate", ids: ["userId"], params: () => ({ userId: MISSING }),
                body: () => ({ amount: 100 }), required: ["amount"], skip: ["valid"], roleProbe: "role-missing-id" },
            { op: "giveUserManagerRole", method: "POST", template: "/users/{userId}/roles", ids: ["userId"], params: () => ({ userId: PLAIN_TARGET }),
                body: (f) => ({ role: "PROJECT_MANAGER", entityId: f.projectId }), required: ["entityId", "role"], refs: { entityId: {} },
                after: async (d, f, fixture) => { await fixture("DELETE", `/users/${PLAIN_TARGET}/roles`, { role: "PROJECT_MANAGER", entityId: f.projectId }).catch(() => {}); } },
            { op: "removeUserManagerRole", method: "DELETE", template: "/users/{userId}/roles", ids: ["userId"], params: () => ({ userId: PLAIN_TARGET }),
                body: (f) => ({ role: "PROJECT_MANAGER", entityId: f.projectId }), required: ["entityId", "role"],
                fresh: async (f, fixture) => { await fixture("POST", `/users/${PLAIN_TARGET}/roles`, { role: "PROJECT_MANAGER", entityId: f.projectId }); return { userId: PLAIN_TARGET }; } },
            { op: "updateMemberProfile", method: "PATCH", template: "/member-profile/{userId}", ids: ["userId"], params: (f) => ({ userId: f.owner }),
                body: () => ({}), skip: ["empty-body"] },
            { op: "addLimitedUsersWithInfo", method: "POST", template: "/limited-users", body: (f) => ({ users: [{ name: f.mark + "-limited" }] }),
                required: ["users"], skip: ["valid"], roles: ["project_manager", "team_manager", "member"] },
            { op: "updateUserCustomFieldValue", method: "PUT", template: "/users/{userId}/custom-field/{customFieldId}/value", ids: ["userId", "customFieldId"],
                params: (f) => ({ userId: f.owner }), body: () => ({ value: "zz-measure" }) },
        ],
    },
    config: {
        async setup(fx, fixture, cleanup) {
            fx.projectId = await project(fx, fixture, cleanup);
            fx.fields = [];
            cleanup.push(async () => {
                for (const [id, name] of fx.fields) {
                    await fixture("PUT", `/custom-fields/${id}`, { name, type: "TXT", status: "INACTIVE" }).catch(() => {});
                    await fixture("DELETE", `/custom-fields/${id}`).catch(() => {});
                }
            });
            for (const suffix of ["-cf", "-cf2"]) {
                const name = fx.mark + suffix;
                const cf = await fixture("POST", "/custom-fields", { name, type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE" });
                fx.fields.push([cf.id, name]);
                fx[suffix === "-cf" ? "customFieldId" : "cf2"] = cf.id;
            }
            fx.hooks = [];
            cleanup.push(async () => { for (const id of fx.hooks) await fixture("DELETE", `/webhooks/${id}`).catch(() => {}); });
            fx.webhookUrl = "https://example.com/zz-measure-m-errors2/" + rand();
            const hook = await fixture("POST", "/webhooks", webhookBody(fx, fx.webhookUrl));
            fx.webhookId = hook.id;
            fx.hooks.push(hook.id);
            fx.reports = [];
            cleanup.push(async () => { for (const id of fx.reports) await fixture("DELETE", `/shared-reports/${id}`, undefined, REPORT).catch(() => {}); });
            const sr = await fixture("POST", "/shared-reports", sharedReportBody(fx.mark + "-report"), REPORT);
            fx.sharedReportId = sr.id;
            fx.reports.push(sr.id);
        },
        specs: (fx) => [
            { op: "createWorkspaceCustomField", method: "POST", template: "/custom-fields",
                body: (f) => ({ name: f.mark + "-cf-" + rand(), type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE" }), required: ["name", "type"],
                duplicate: "name", duplicateValue: (f) => f.mark + "-cf", after: (d, f, x, p) => { if (d?.id) fx.fields.push([d.id, d.name]); } },
            { op: "updateWorkspaceCustomField", method: "PUT", template: "/custom-fields/{customFieldId}", ids: ["customFieldId"],
                body: (f) => ({ name: f.mark + "-cf", type: "TXT", status: "INVISIBLE" }), required: ["name"], duplicate: "name", duplicateValue: (f) => f.mark + "-cf2" },
            { op: "updateProjectCustomField", method: "PATCH", template: "/projects/{projectId}/custom-fields/{customFieldId}", ids: ["projectId", "customFieldId"],
                body: () => ({ defaultValue: "zz-measure", status: "INVISIBLE" }) },
            { op: "removeProjectCustomField", method: "DELETE", template: "/projects/{projectId}/custom-fields/{customFieldId}", ids: ["projectId", "customFieldId"] },
            { op: "deleteWorkspaceCustomField", method: "DELETE", template: "/custom-fields/{customFieldId}", ids: ["customFieldId"],
                extra: [{ probe: "active-record", params: (f) => ({ customFieldId: f.cf2 }) }],
                fresh: async (f, fixture) => { const name = f.mark + "-cfd-" + rand(); const cf = await fixture("POST", "/custom-fields", { name, type: "TXT", entityType: "TIMEENTRY", status: "INACTIVE" }); f.fields.push([cf.id, name]); return { customFieldId: cf.id }; } },
            { op: "createWebhook", method: "POST", template: "/webhooks", body: (f) => webhookBody(f, "https://example.com/zz-measure-m-errors2/" + rand()),
                required: ["triggerSource", "triggerSourceType", "url", "webhookEvent"], refs: { triggerSource: { wrap: arr } },
                duplicate: "url", duplicateValue: (f) => f.webhookUrl,
                after: async (d, f, fixture) => { if (d?.id) await fixture("DELETE", `/webhooks/${d.id}`).catch(() => fx.hooks.push(d.id)); } },
            { op: "updateWebhook", method: "PUT", template: "/webhooks/{webhookId}", ids: ["webhookId"], body: (f) => webhookBody(f, f.webhookUrl),
                required: ["triggerSource", "triggerSourceType", "url", "webhookEvent"], refs: { triggerSource: { wrap: arr } } },
            { op: "patchWorkspacesWorkspaceIdWebhooksWebhookIdToken", method: "PATCH", template: "/webhooks/{webhookId}/token", ids: ["webhookId"] },
            { op: "deleteWebhook", method: "DELETE", template: "/webhooks/{webhookId}", ids: ["webhookId"],
                fresh: async (f, fixture) => { const h = await fixture("POST", "/webhooks", webhookBody(f, "https://example.com/zz-measure-m-errors2/" + rand())); f.hooks.push(h.id); return { webhookId: h.id }; } },
            { op: "postWorkspacesWorkspaceIdSharedReports", method: "POST", template: "/shared-reports", host: REPORT, body: (f) => sharedReportBody(f.mark + "-sr-" + rand()),
                required: ["name", "type", "filter"], duplicate: "name", duplicateValue: (f) => f.mark + "-report",
                after: async (d, f, fixture) => { if (d?.id) await fixture("DELETE", `/shared-reports/${d.id}`, undefined, REPORT).catch(() => fx.reports.push(d.id)); } },
            { op: "putWorkspacesWorkspaceIdSharedReportsSharedReportId", method: "PUT", template: "/shared-reports/{sharedReportId}", host: REPORT, ids: ["sharedReportId"],
                body: (f) => ({ name: f.mark + "-report", isPublic: false, fixedDate: false }), required: ["name"] },
            { op: "deleteWorkspacesWorkspaceIdSharedReportsSharedReportId", method: "DELETE", template: "/shared-reports/{sharedReportId}", host: REPORT, ids: ["sharedReportId"],
                fresh: async (f, fixture) => { const r = await fixture("POST", "/shared-reports", sharedReportBody(f.mark + "-srd-" + rand()), REPORT); f.reports.push(r.id); return { sharedReportId: r.id }; } },
        ],
    },
});

function holidayBody(name) {
    const n = 40 + (counter += 2);
    return { name, datePeriod: { startDate: day(n), endDate: day(n) }, occursAnnually: false, everyoneIncludingNew: false,
        users: { contains: "CONTAINS", ids: [PLAIN_TARGET], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } };
}
function assignmentBody(fx) {
    return { userId: PLAIN_TARGET, projectId: fx.projectId, start: "2031-06-02T00:00:00Z", end: "2031-06-06T23:59:59Z", hoursPerDay: 1,
        includeNonWorkingDays: false, billable: true, note: "zz-measure" };
}
function webhookBody(fx, url) {
    return { name: "zz-measure-me2-hook", url, webhookEvent: "NEW_TIME_ENTRY", triggerSource: [fx.projectId], triggerSourceType: "PROJECT_ID" };
}
function sharedReportBody(name) {
    return { name, type: "SUMMARY", isPublic: false,
        filter: { exportType: "JSON_V1", dateRangeStart: "2099-06-01T00:00:00Z", dateRangeEnd: "2099-06-08T00:00:00Z", summaryFilter: { groups: ["USER"] } } };
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
