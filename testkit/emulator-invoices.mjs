import { rosterAssignment } from "./emulator-controls.mjs";

// elevation-finance.mjs creates a disposable client, an empty USD draft
// and a replacement with the same header and a note. The recorder drops
// the number, dates and note. A stripped request is not a valid write.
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
    // The two offsets in the training form were -10 minutes and +7 days.
    return id(body.clientId) && body.currency === "USD" && text(body.number) &&
        utcSecond(body.dueDate) - utcSecond(body.issuedDate) === 7 * 86400000 + 10 * 60000;
}

function activeClient(seed, clientId, workspaceId) {
    const client = one(seed.clients, clientId);
    return id(clientId) && clientId !== workspaceId && client?.workspaceId === workspaceId && client.archived === false &&
        text(client.name) && [client.email, client.address].every(value => value == null || value === "") &&
        (client.ccEmails == null || (Array.isArray(client.ccEmails) && !client.ccEmails.length)) &&
        (client.currencyCode === undefined || client.currencyCode === "USD");
}

function emptyDraft(row, workspaceId, { userId, role, seed }) {
    if (!only(row, fields) || !id(row.id) || !id(row.userId) || row.status !== "UNSENT" ||
        [workspaceId, row.clientId, row.userId].includes(row.id) ||
        (row.workspaceId !== undefined && row.workspaceId !== workspaceId) ||
        row.currency !== "USD" || row.amount !== 0 || row.paid !== null ||
        row.containsImportedTimes !== false || row.containsImportedExpenses !== false ||
        !Array.isArray(row.items) || row.items.length || !activeClient(seed, row.clientId, workspaceId)) return;
    // An earlier, projected GET can establish an empty draft without the
    // three omitted header fields. Never use it to construct a replacement.
    if (["number", "issuedDate", "dueDate", "note"].some(key => key in row) &&
        (!validHeader(row) || ("note" in row && !text(row.note)))) return;
    return role === "owner" ? row.userId === userId :
        row.userId !== userId && rosterAssignment(seed.users ?? [], row.userId, workspaceId)?.role === "owner";
}

export function invoiceFacts(action, { workspaceId, invoiceId }, { body, query = {} }, ctx) {
    const { seed, role, userId } = ctx;
    if (action === "invoicePayments.list") {
        if (!only(query, ["page-size"]) || query["page-size"] !== "5") return;
    } else if (Object.keys(query).length) return;
    // Ordinary list permissions are known. Their page contents were not
    // retained, so the transport cannot synthesize a successful list.
    if (action === "invoices.list" || action === "invoiceSettings.get") return body === undefined ? {} : undefined;
    if (action === "invoices.filter") {
        if (!only(body, ["page", "pageSize", "clients"]) || body.page !== 1) return;
        if (body.pageSize === 5 && !("clients" in body)) return {};
        const { clients } = body;
        if (role === "owner" && body.pageSize === 1 && only(clients, ["contains", "ids", "status"]) &&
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
    if (!emptyDraft(current, workspaceId, ctx)) return;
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

// Only the owner has a positive HTTP receipt. As with other mutations,
// allocate IDs and change state only after the caller charges the quota.
export function draftInvoice({ table, verb, params, body, page }, { state, workspace, userId, role, nextId }) {
    if (role !== "owner" || !Array.isArray(workspace.currencies) || workspace.currencies.length !== 1) return;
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
    if (verb === "updateStatus") return null;
    const index = rows.indexOf(current);
    if (verb === "update") return () => {
        rows[index] = { ...current, note: body.note };
        return rows[index];
    };
    if (verb === "delete") return () => {
        rows.splice(index, 1);
        return null;
    };
}
