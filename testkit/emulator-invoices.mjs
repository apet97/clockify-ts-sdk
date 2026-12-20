import { administers, rosterAssignment } from "./emulator-controls.mjs";

const recordedDueOffsetMs = 7 * 86_400_000 + 10 * 60_000;
const recordedPageSize = 5;

const header = ["clientId", "currency", "number", "issuedDate", "dueDate"];
const fields = [...header, "id", "userId", "workspaceId", "status", "amount", "paid", "items", "note",
    "containsImportedTimes", "containsImportedExpenses"];
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const only = (object, keys) => record(object) && Object.keys(object).every(key => keys.includes(key));
const id = value => typeof value === "string" && /^[0-9a-f]{24}$/i.test(value);
const text = value => typeof value === "string" && value.trim() !== "";
const one = (rows, key) => {
    const matches = rows?.filter(row => row.id === key);
    return matches?.length === 1 ? matches[0] : undefined;
};

function utcSecond(value) {
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return;
    const iso = new Date(value).toISOString();
    if (iso.endsWith(".000Z") && (value === iso || value === iso.replace(".000Z", "Z"))) return Date.parse(value);
}

function validHeader(body) {
    return id(body.clientId) && body.currency === "USD" && text(body.number) &&
        utcSecond(body.dueDate) - utcSecond(body.issuedDate) === recordedDueOffsetMs;
}

function activeClient(seed, clientId, workspaceId) {
    const client = one(seed.clients, clientId);
    return id(clientId) && clientId !== workspaceId && client?.workspaceId === workspaceId && client.archived === false &&
        text(client.name) && [client.email, client.address].every(value => value == null || value === "") &&
        (client.ccEmails == null || (Array.isArray(client.ccEmails) && !client.ccEmails.length)) &&
        (client.currencyCode === undefined || client.currencyCode === "USD");
}

// The amount of item lines the twin wrote: each line is quantity hundredths of its unit price, rounded.
function lineTotal(items) {
    let total = 0;
    for (const item of items) {
        if (!record(item) || !Number.isFinite(item.quantity) || !Number.isFinite(item.unitPrice)) return;
        total += Math.round(item.unitPrice * item.quantity / 100);
    }
    return total;
}

// An unsent draft. Item writes may give it lines; otherwise it is empty with a zero amount.
function emptyDraft(row, workspaceId, { userId, role, seed }, lines = false) {
    if (!only(row, fields) || !id(row.id) || !id(row.userId) || row.status !== "UNSENT" ||
        [workspaceId, row.clientId, row.userId].includes(row.id) ||
        (row.workspaceId !== undefined && row.workspaceId !== workspaceId) ||
        row.currency !== "USD" || row.paid !== null ||
        row.containsImportedTimes !== false || row.containsImportedExpenses !== false || !Array.isArray(row.items) ||
        (lines ? row.amount !== lineTotal(row.items) : row.amount !== 0 || row.items.length) ||
        !activeClient(seed, row.clientId, workspaceId)) return;
    if (["number", "issuedDate", "dueDate", "note"].some(key => key in row) &&
        (!validHeader(row) || ("note" in row && !text(row.note)))) return;
    return administers(role) ? row.userId === userId :
        row.userId !== userId && rosterAssignment(seed.users ?? [], row.userId, workspaceId)?.role === "owner";
}

export function invoiceFacts(action, { workspaceId, invoiceId }, { body, query = {} }, ctx) {
    const { seed, role, userId } = ctx;
    if (action === "invoicePayments.list") {
        if (!only(query, ["page-size"]) || query["page-size"] !== "5") return;
    } else if (Object.keys(query).length) return;
    if (action === "invoices.list" || action === "invoiceSettings.get") return body === undefined ? {} : undefined;
    if (action === "invoices.filter") {
        if (!only(body, ["page", "pageSize", "clients"]) || body.page !== 1) return;
        if (body.pageSize === recordedPageSize && !("clients" in body)) return {};
        const { clients } = body;
        if (administers(role) && body.pageSize === 1 && only(clients, ["contains", "ids", "status"]) &&
            clients.contains === "CONTAINS" && clients.status === "ACTIVE" &&
            Array.isArray(clients.ids) && clients.ids.length === 1 &&
            activeClient(seed, clients.ids[0], workspaceId) && seed.invoices?.length === 0) return {};
        return;
    }
    if (!id(userId)) return;
    if (action === "invoices.create") {
        if (!only(body, header) || !validHeader(body) || !activeClient(seed, body.clientId, workspaceId) ||
            seed.invoices?.some(row => !emptyDraft(row, workspaceId, ctx) || !text(row.number) ||
                row.number.toLowerCase() === body.number.toLowerCase())) return;
        return {};
    }
    const current = one(seed.invoices, invoiceId);
    const reads = ["invoices.get", "invoices.delete", "invoicePayments.list"].includes(action);
    if (!emptyDraft(current, workspaceId, ctx, reads)) return;
    const entity = { invoiceStatus: "UNSENT" };
    if (action === "invoices.update") {
        if (!only(body, [...header, "note"]) || !validHeader(body) || !text(body.note) || "note" in current ||
            !header.every(key => current[key] === body[key])) return;
        return entity;
    }
    if (action === "invoices.updateStatus" && only(body, ["invoiceStatus"]) && body.invoiceStatus === "UNSENT") {
        return { ...entity, empty: true, unchanged: true };
    }
    if (["invoices.get", "invoices.delete", "invoicePayments.list"].includes(action) && body === undefined) return entity;
}

export function draftInvoice({ table, verb, params, body, page }, { state, workspace, userId, role, nextId }) {
    if (!administers(role) || !Array.isArray(workspace.currencies) || workspace.currencies.length !== 1) return;
    const [currency] = workspace.currencies;
    if (currency?.code !== "USD" || currency.isDefault !== true || !id(currency.id)) return;
    const rows = state.invoices;
    const current = one(rows, params.invoiceId);
    const clientId = current?.clientId ?? body.clientId ?? body.clients?.ids?.[0];
    const client = one(state.clients, clientId);
    if (!client || (client.currencyId != null && client.currencyId !== currency.id)) return;
    if (table === "invoicePayments") return verb === "list" ? page([]) : undefined;
    if (verb === "filter") return { total: 0, invoices: page([]) };
    if (verb === "create") return () => {
        const invoiceId = nextId();
        rows.push({ ...body, id: invoiceId, userId, status: "UNSENT", amount: 0, paid: null, items: [],
            containsImportedTimes: false, containsImportedExpenses: false });
        return { id: invoiceId, clientId, currency: body.currency };
    };
    if (!current) return;
    if (verb === "get") return current;
    // The export is the invoice as a PDF document. Its bytes are not recorded; this stands in for them.
    if (verb === "export") return new Blob(["%PDF-1.4\n% Clockify testkit invoice " + current.id + "\n%%EOF\n"],
        { type: "application/pdf" });
    if (table === "invoiceItems" && verb === "import") {
        // Importing time from a range and projects that hold no entries (and no expenses) leaves the draft as it
        // was, as recorded. Imports that would add items are not modeled.
        const from = Date.parse(body?.from), to = Date.parse(body?.to);
        const filter = body?.projectFilter;
        if (!(from <= to) || filter?.contains !== "CONTAINS" || !Array.isArray(filter.ids) || body.importExpenses !== false) return;
        const covered = state.entries.some(entry => {
            const at = Date.parse(entry.timeInterval?.start);
            return filter.ids.includes(entry.projectId) && at >= from && at <= to;
        });
        return covered ? undefined : current;
    }
    if (verb === "updateStatus") return null;
    const index = rows.indexOf(current);
    if (verb === "update") return () => {
        // Only the header fields and note the request sends change.
        const changes = Object.fromEntries(Object.entries(body ?? {})
            .filter(([key, value]) => [...header, "note"].includes(key) && value !== undefined));
        rows[index] = { ...current, ...changes };
        return rows[index];
    };
    // A duplicate is a new empty draft for the same client and currency, owned by the caller. Its reply,
    // as recorded, carries no items list. The copy keeps no number or dates: no recording shows them.
    if (verb === "duplicate") return () => {
        const { number, issuedDate, dueDate, note, ...rest } = current;
        const copy = { ...rest, id: nextId(), userId };
        rows.push(copy);
        const { items, ...reply } = copy;
        return reply;
    };
    if (verb === "delete") return () => {
        rows.splice(index, 1);
        return null;
    };
}
