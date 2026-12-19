#!/usr/bin/env node
// Records the wire units of invoice money fields in the developer workspace.
//
// One owner API key, synthetic records only, everything removed again:
// a client, a billable project with a known hourly rate, one 1.5-hour entry
// in a far-past window, an invoice that imports the entry, a manual item
// sent with the imported item's wire numbers, and three replacements that
// set tax, tax2 and discount one at a time. The import fixes which side of
// amount = quantity × unitPrice / 100 carries the ×100: the entry's hours
// and the project's rate are known, so the imported quantity and unit price
// show the scale of each. The replacements show the read scale of the
// percents and, through discountAmount, the write scale of discountPercent.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/invoice-units-probe.mjs --workspace <id> --out <file>
// The key is read from the environment only and never written.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const BASE = "https://developer.clockify.me/api/v1";
const RATE = 5000;
const START = "2023-10-11T10:00:00Z";
const END = "2023-10-11T11:30:00Z";
const WINDOW = { from: "2023-10-11T00:00:00Z", to: "2023-10-12T00:00:00Z" };
const DATES = { issuedDate: "2023-10-12T00:00:00Z", dueDate: "2023-10-26T00:00:00Z" };

const ID = /(?<![a-f0-9])[a-f0-9]{24}(?![a-f0-9])/g;

// Replace every live identifier with a stable ordinal placeholder, the
// workspace first, as the elevation captures do.
export function redactor(workspaceId) {
    const seen = new Map();
    const swap = (text) => text.replace(ID, (id) => {
        if (!seen.has(id)) seen.set(id, String(seen.size + 1).padStart(24, "0"));
        return seen.get(id);
    });
    return (value) => JSON.parse(swap(JSON.stringify(value)));
}

const pick = (value, keys) => Object.fromEntries(keys.filter((k) => value && Object.hasOwn(value, k)).map((k) => [k, value[k]]));
const invoiceFields = ["id", "subtotal", "discount", "tax", "tax2", "taxType", "discountAmount", "taxAmount", "tax2Amount",
    "amount", "currency", "clientId"];
const itemFields = ["order", "quantity", "unitPrice", "amount", "importType", "applyTaxes", "timeEntryIds"];

// Keep only the fields the unit claims read, so nothing else enters the evidence.
export function project(operationId, response) {
    if (!response || typeof response !== "object") return response ?? null;
    if (operationId === "createProject") return pick(response, ["id", "clientId", "billable", "hourlyRate"]);
    if (operationId === "postWorkspacesWorkspaceIdTimeEntries") {
        return { ...pick(response, ["id", "projectId", "billable"]), timeInterval: pick(response.timeInterval, ["start", "end", "duration"]) };
    }
    if (operationId === "postWorkspacesWorkspaceIdClients") return pick(response, ["id"]);
    if (["addInvoice", "getInvoiceById", "updateInvoice", "importInvoiceItems", "addInvoiceItem"].includes(operationId)) {
        const out = pick(response, invoiceFields);
        if (Array.isArray(response.items)) out.items = response.items.map((item) => pick(item, itemFields));
        return out;
    }
    return null;
}

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, out: { type: "string" } } });
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    if (!key || !values.workspace || !values.out) throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <id> --out <file>");
    const ws = values.workspace;
    const redact = redactor(ws);
    redact(ws);
    const rows = [];
    const pause = () => new Promise((resolve) => setTimeout(resolve, 400));
    async function call(name, operationId, method, template, path, body) {
        const response = await fetch(`${BASE}/workspaces/${ws}${path}`, {
            method, headers: { "X-Api-Key": key, "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        rows.push(redact({ case: name, operationId, method, path: "/workspaces/{workspaceId}" + template, status: response.status,
            request: { path: `/workspaces/${ws}${path}`, ...(body === undefined ? {} : { body }) },
            response: response.status < 300 ? project(operationId, data) : pick(data, ["code"]) }));
        await pause();
        if (response.status >= 300 && !name.startsWith("cleanup.")) throw new Error(`${name} answered ${response.status}`);
        return data;
    }
    const info = await fetch(`${BASE}/workspaces/${ws}`, { headers: { "X-Api-Key": key } }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    // ENTERPRISE_YEAR_2021 and the like: the model names the plan, not the billing period.
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const tag = "zz-sdk-units-" + Date.now();
    const made = {};
    try {
        const client = await call("client", "postWorkspacesWorkspaceIdClients", "POST", "/clients", "/clients", { name: tag });
        made.client = client.id;
        const project_ = await call("project", "createProject", "POST", "/projects", "/projects",
            { name: tag, clientId: client.id, billable: true, isPublic: false, hourlyRate: { amount: RATE } });
        made.project = project_.id;
        const entry = await call("entry", "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", "/time-entries",
            { start: START, end: END, projectId: project_.id, billable: true, description: tag });
        made.entry = entry.id;
        const invoice = await call("invoice", "addInvoice", "POST", "/invoices", "/invoices",
            { clientId: client.id, currency: "USD", number: tag, ...DATES });
        made.invoice = invoice.id;
        const at = `/invoices/${invoice.id}`;
        await call("import", "importInvoiceItems", "POST", "/invoices/{invoiceId}/items/import", at + "/items/import", {
            ...WINDOW, importExpenses: false, roundTimeEntryDuration: false, timeEntryGroupType: "DETAILED",
            timeEntryFieldsForDetailedGroup: ["DESCRIPTION"],
            projectFilter: { contains: "CONTAINS", ids: [project_.id], status: "ACTIVE" },
        });
        await call("manual-item", "addInvoiceItem", "POST", "/invoices/{invoiceId}/items", at + "/items",
            { description: tag + "-line", quantity: 150, unitPrice: RATE, itemType: "Service", applyTaxes: "TAX1TAX2" });
        const replace = (name, percents) => call(name, "updateInvoice", "PUT", "/invoices/{invoiceId}", at, {
            clientId: client.id, currency: "USD", number: tag, ...DATES, taxPercent: 0, tax2Percent: 0, discountPercent: 0, ...percents,
        });
        await replace("tax", { taxPercent: 10 });
        await replace("tax2", { tax2Percent: 3 });
        await replace("discount", { discountPercent: 5 });
        await call("read-back", "getInvoiceById", "GET", "/invoices/{invoiceId}", at);
    } finally {
        if (made.invoice) await call("cleanup.invoice", "deleteInvoice", "DELETE", "/invoices/{invoiceId}", `/invoices/${made.invoice}`);
        if (made.entry) await call("cleanup.entry", "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE",
            "/time-entries/{timeEntryId}", `/time-entries/${made.entry}`);
        if (made.project) {
            await call("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${made.project}`, { archived: true });
            await call("cleanup.project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${made.project}`);
        }
        if (made.client) {
            await call("cleanup.client-archive", "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/{clientId}",
                `/clients/${made.client}`, { archived: true, name: tag });
            await call("cleanup.client", "deleteWorkspacesWorkspaceIdClientsClientId", "DELETE", "/clients/{clientId}", `/clients/${made.client}`);
        }
    }
    const recording = {
        description: "Wire units of invoice money fields, recorded on developer.clockify.me with one owner API key. " +
            "A 1.5-hour billable entry on a project with hourly rate 5000 is imported into an invoice; a manual item is sent " +
            "with the imported item's wire numbers; then tax, tax2 and discount are set one at a time. Every record was removed.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/invoice-units-probe.mjs",
        context: { role: "owner", plan, tokenType: "apiKey" },
        rows,
    };
    writeFileSync(values.out, JSON.stringify(recording, null, 1) + "\n");
    console.log(`Recorded ${rows.length} calls; cleanup ${rows.filter((r) => r.case.startsWith("cleanup.")).every((r) => r.status < 300) ? "complete" : "INCOMPLETE"}.`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
