import { administers, rosterAssignment } from "./emulator-controls.mjs";
import { outside, unaccepted } from "./emulator-values.mjs";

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
const stored = "seed.invoices";
const noCase = "The twin holds no recorded case for this operation.";
const noBody = () => outside("This request is recorded only without a body.", "body");
const headerCase = "The recorded header has a hexadecimal clientId of 24 characters, currency USD and a number. " +
    "Its dueDate is 7 days and 10 minutes after issuedDate, in whole UTC seconds.";
const clientCase = "The recorded client is an active seed client of this workspace with no email, no address and no currency other than USD.";
const oneCurrency = "The twin holds invoice responses only in a workspace with one currency, the default USD.";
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
        row.containsImportedTimes !== false || row.containsImportedExpenses !== false || !Array.isArray(row.items)) {
        return outside("The recorded seed invoice is an unsent draft: status UNSENT, currency USD, paid null, and no imported time " +
            "or expenses.", stored);
    }
    if (lines ? row.amount !== lineTotal(row.items) : row.amount !== 0 || row.items.length) {
        return outside(lines ? "The amount of the seed invoice is not the total of its item lines." :
            "This request is recorded only for a seed invoice with no items and amount 0.", stored);
    }
    if (!activeClient(seed, row.clientId, workspaceId)) return outside(clientCase, "seed.clients");
    if (["number", "issuedDate", "dueDate", "note"].some(key => key in row)) {
        if (!validHeader(row)) return outside(headerCase, stored);
        if ("note" in row && !text(row.note)) return outside("The note of the seed invoice is recorded only as non-empty text.", stored);
    }
    const own = administers(role) ? row.userId === userId :
        row.userId !== userId && rosterAssignment(seed.users ?? [], row.userId, workspaceId)?.role === "owner";
    if (!own) outside("The recorded invoice is the caller's own for an administrator, and the owner's for other roles.", stored);
    return own;
}

export function invoiceFacts(action, { workspaceId, invoiceId }, { body, query = {} }, ctx) {
    const { seed, role, userId } = ctx;
    if (action === "invoicePayments.list") {
        if (!only(query, ["page-size"]) || query["page-size"] !== "5") {
            return outside("The payments list is recorded only with page-size 5 and no other query parameter.", "query.page-size");
        }
    } else if (Object.keys(query).length) return unaccepted("query", query, []);
    if (action === "invoices.list" || action === "invoiceSettings.get") return body === undefined ? {} : noBody();
    if (action === "invoices.filter") {
        const keys = ["page", "pageSize", "clients"];
        if (!only(body, keys)) return unaccepted("body", body, keys);
        if (body.page !== 1) return outside("The filter is recorded only with page 1.", "body.page");
        if (body.pageSize === recordedPageSize && !("clients" in body)) return {};
        const { clients } = body;
        if (administers(role) && body.pageSize === 1 && only(clients, ["contains", "ids", "status"]) &&
            clients.contains === "CONTAINS" && clients.status === "ACTIVE" &&
            Array.isArray(clients.ids) && clients.ids.length === 1 &&
            activeClient(seed, clients.ids[0], workspaceId) && seed.invoices?.length === 0) return {};
        return outside("The filter is recorded with pageSize 5 and no clients. An administrator also has pageSize 1 for one active " +
            "seed client, when the seed has an empty invoices list.", "body.pageSize");
    }
    if (!id(userId)) return outside("This request is recorded only for a caller whose user ID is 24 hexadecimal characters.");
    if (action === "invoices.create") {
        if (!only(body, header)) return unaccepted("body", body, header);
        if (!validHeader(body)) return outside(headerCase, "body");
        if (!activeClient(seed, body.clientId, workspaceId)) return outside(clientCase, "seed.clients");
        for (const row of seed.invoices ?? []) {
            // The helper gives its own reason.
            if (!emptyDraft(row, workspaceId, ctx)) return;
            if (!text(row.number)) return outside("The creation is recorded only when each seed invoice has a number.", stored);
            if (row.number.toLowerCase() === body.number.toLowerCase()) {
                return outside("No recording creates an invoice with the number of a seed invoice.", "body.number");
            }
        }
        return {};
    }
    const current = one(seed.invoices, invoiceId);
    if (!current) {
        return invoiceId === undefined ? outside(noCase) :
            outside("The seed does not hold one invoice with the ID of the path.", "path.invoiceId");
    }
    const reads = ["invoices.get", "invoices.delete", "invoicePayments.list"].includes(action);
    if (!emptyDraft(current, workspaceId, ctx, reads)) return;
    const entity = { invoiceStatus: "UNSENT" };
    if (action === "invoices.update") {
        const keys = [...header, "note"];
        if (!only(body, keys)) return unaccepted("body", body, keys);
        if (!validHeader(body)) return outside(headerCase, "body");
        if (!text(body.note)) return outside("The update is recorded only with a note that is non-empty text.", "body.note");
        if ("note" in current) return outside("The update is recorded only for a seed invoice that has no note.", stored);
        const changed = header.find(key => current[key] !== body[key]);
        if (changed) return outside("The update is recorded only with the header values of the seed invoice.", "body." + changed);
        return entity;
    }
    if (action === "invoices.updateStatus") {
        if (only(body, ["invoiceStatus"]) && body.invoiceStatus === "UNSENT") return { ...entity, empty: true, unchanged: true };
        return outside("Only the status change of an unsent draft to UNSENT is recorded.", "body.invoiceStatus");
    }
    if (reads) return body === undefined ? entity : noBody();
    return outside(noCase);
}

export function draftInvoice({ table, verb, params, body, page }, { state, workspace, userId, role, nextId }) {
    if (!administers(role)) return outside("The twin holds invoice responses only for an administrator.", "role");
    if (!Array.isArray(workspace.currencies) || workspace.currencies.length !== 1) return outside(oneCurrency);
    const [currency] = workspace.currencies;
    if (currency?.code !== "USD" || currency.isDefault !== true || !id(currency.id)) return outside(oneCurrency);
    const rows = state.invoices;
    const current = one(rows, params.invoiceId);
    const clientId = current?.clientId ?? body.clientId ?? body.clients?.ids?.[0];
    const client = one(state.clients, clientId);
    if (!client) {
        return clientId === undefined ? outside("The twin holds no response for a request that names no invoice of the twin and no client.") :
            outside("The twin does not hold one client with the ID that this request or its invoice gives.", "seed.clients");
    }
    if (client.currencyId != null && client.currencyId !== currency.id) {
        return outside("The client has a currency other than the one currency of the workspace.", "seed.clients");
    }
    if (table === "invoicePayments") return verb === "list" ? page([]) : outside("For payments, the twin holds a response only for the list.");
    if (verb === "filter") return { total: 0, invoices: page([]) };
    if (verb === "create") return () => {
        const invoiceId = nextId();
        rows.push({ ...body, id: invoiceId, userId, status: "UNSENT", amount: 0, paid: null, items: [],
            containsImportedTimes: false, containsImportedExpenses: false });
        return { id: invoiceId, clientId, currency: body.currency };
    };
    if (!current) return outside("The twin does not hold one invoice with the ID of the path.", "path.invoiceId");
    if (verb === "get") return current;
    // The export is the invoice as a PDF document. Its bytes are not recorded; this stands in for them.
    if (verb === "export") return new Blob(["%PDF-1.4\n% Clockify testkit invoice " + current.id + "\n%%EOF\n"],
        { type: "application/pdf" });
    if (table === "invoiceItems" && verb === "import") {
        // Importing time from a range and projects that hold no entries (and no expenses) leaves the draft as it
        // was, as recorded. Imports that would add items are not modeled.
        const from = Date.parse(body?.from), to = Date.parse(body?.to);
        const filter = body?.projectFilter;
        if (!(from <= to)) return outside("The import is recorded only with a from date and a to date, and from not after to.", "body.from");
        if (filter?.contains !== "CONTAINS" || !Array.isArray(filter.ids)) {
            return outside("The import is recorded only with a projectFilter that CONTAINS a list of project IDs.", "body.projectFilter");
        }
        if (body.importExpenses !== false) return outside("The import is recorded only with importExpenses false.", "body.importExpenses");
        const covered = state.entries.some(entry => {
            const at = Date.parse(entry.timeInterval?.start);
            return filter.ids.includes(entry.projectId) && at >= from && at <= to;
        });
        return covered ? outside("No recording shows an import that adds items. An entry of these projects starts in the range.",
            "seed.entries") : current;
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
    return outside("The twin holds no response for this operation.");
}
