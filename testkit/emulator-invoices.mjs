import { administers, rosterAssignment } from "./emulator-controls.mjs";
import { absent, cents, dated, decimal, denied, first, heldByInvoice, invalidChoice, moment, pageRefusal, refusal, required, takeEntry, whole } from "./emulator-money.mjs";
import { find, malformedId, only, outside, stamp, unaccepted } from "./emulator-values.mjs";
import { zonedWallClock } from "./entry-shapes.mjs";
import { entriesInListWindow, reportRounder } from "./report-rows.mjs";

const recordedDueOffsetMs = 7 * 86_400_000 + 10 * 60_000;
const recordedPageSize = 5;

const header = ["clientId", "currency", "number", "issuedDate", "dueDate"];
const fields = [...header, "id", "userId", "workspaceId", "status", "amount", "paid", "items", "note",
    "containsImportedTimes", "containsImportedExpenses"];
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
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

// The answers below come from spec/evidence/recordings/money-*.json: each amount is in cents, a quantity is in hundredths,
// and a percentage is stored as hundredths of a percent.
const statuses = ["UNSENT", "SENT", "PAID", "PARTIALLY_PAID", "VOID", "OVERDUE"];
const taxTypes = ["NONE", "SIMPLE", "COMPOUND"];
const zeroFields = ["TAX", "TAX_2", "DISCOUNT"];
const viewModes = ["TIME_SENSITIVE_VIEW", "AGGREGATED_TIME_VIEW"];
const itemTaxes = ["TAX1", "TAX2", "TAX1TAX2", "NONE"];
const columns = ["ID", "CLIENT", "DUE_ON", "ISSUE_DATE", "AMOUNT", "BALANCE"];
const orders = ["ASCENDING", "DESCENDING"];
const contains = ["CONTAINS", "DOES_NOT_CONTAIN", "CONTAINS_ONLY"];
const clientStates = ["ACTIVE", "ARCHIVED", "ALL"];
const itemTypes = ["Service", "Product"];
const dayMs = 86_400_000;
const missing = refusal("Invoice doesn't belong to Workspace");
const unknownClient = clientId => refusal("CLIENT with ID '" + clientId + "' not found", 404);
const atLeastOne = refusal("must be greater than or equal to 1");
const unclear = (field, form) => outside("No recording shows body." + field + " as anything but " + form + ".", "body." + field);

/** The payments of an invoice and the status that it had before the first of them. A symbol key, so that no answer shows it. */
const ledger = Symbol("payments");
const paymentsOf = row => row[ledger]?.payments ?? (row.paid ? undefined : []);
const unknownPayments = () => outside("The twin holds only the payments that were written to it, not those of a seed invoice.", stored);

const defaultSettings = {
    labels: { issueDate: "Issue date", dueDate: "Due date", billFrom: "Bill from", billTo: "Bill to", description: "DESCRIPTION", quantity: "QUANTITY",
        unitPrice: "UNIT PRICE", amount: "AMOUNT", subtotal: "SUBTOTAL", discount: "DISCOUNT", tax: "TAX", tax2: "TAX 2", total: "TOTAL", paid: "PAID",
        totalAmount: "TOTAL AMOUNT DUE", notes: "NOTES", itemType: "ITEM TYPE" },
    defaults: { tax: 0, tax2: 0, taxPercent: 0, tax2Percent: 0, subject: "", notes: "", taxType: "SIMPLE", dueDays: 10 },
    exportFields: { quantity: true, unitPrice: true, itemType: true, tax: true, tax2: true, rtl: false },
};

/** The settings of the workspace. The IDs of the company and of the two item types are made once. */
function settingsOf({ state, nextId }) {
    return state.invoiceSettings ??= (() => {
        const service = nextId();
        return { labels: { ...defaultSettings.labels }, exportFields: { ...defaultSettings.exportFields },
            defaults: { ...defaultSettings.defaults, defaultImportExpenseItemTypeId: nextId(), defaultImportTimeItemTypeId: service,
                companyId: nextId(), itemTypeId: service } };
    })();
}

/** A sent or partly paid invoice is overdue from the UTC day after its due date. */
const shownStatus = ({ status = "UNSENT", dueDate }, now) =>
    ["SENT", "PARTIALLY_PAID"].includes(status) && Math.floor(moment(dueDate) / dayMs) < Math.floor(now / dayMs) ? "OVERDUE" : status;
const balance = row => (row.amount ?? 0) - (row.paid ?? 0);

/** The invoice as a read shows it. A seed invoice may leave fields out. */
function view(row, ctx) {
    const { state, workspace, now } = ctx;
    const { amount, subtotal, taxAmount, tax2Amount, discountAmount } = amountsOf(row), client = find(state.clients, row.clientId);
    if (roundedTax(row)) ctx.headers["X-Clockify-Emulator-Evidence"] = "inferred";
    return { id: row.id, number: row.number, status: shownStatus(row, now()), issuedDate: row.issuedDate, dueDate: row.dueDate, calculationType: "ITEM_BASED",
        subtotal, discount: row.discount ?? 0, tax: row.tax ?? 0, tax2: row.tax2 ?? 0, taxType: row.taxType ?? "SIMPLE", discountAmount,
        taxAmount, tax2Amount, amount, paid: row.paid ?? null, balance: balance(row), currency: row.currency,
        subject: row.subject === undefined ? "" : row.subject, note: row.note === undefined ? "" : row.note, clientId: row.clientId,
        clientName: client?.name ?? row.clientName, clientAddress: client?.address ?? null, userId: row.userId, items: numbered(row),
        visibleZeroFields: row.visibleZeroFields ?? [], companyId: row.companyId ?? null, containsImportedTimes: row.containsImportedTimes ?? false,
        containsImportedExpenses: row.containsImportedExpenses ?? false,
        // The company of the settings has the name of the workspace.
        billFrom: row.companyId && row.companyId === state.invoiceSettings?.defaults.companyId ? workspace.name : null };
}

/** A list row. Only the filter shows how many whole days an invoice is overdue. */
function summary(row, ctx, filtered) {
    const full = view(row, ctx);
    const keys = ["id", "number", "status", "issuedDate", "dueDate", "clientId", "clientName", "amount", "paid", "balance", "currency"];
    return { ...Object.fromEntries(keys.map(key => [key, full[key]])), ...(filtered && { visibleZeroFields: full.visibleZeroFields, billFrom: full.billFrom,
        daysOverdue: full.status === "OVERDUE" ? Math.floor((ctx.now() - moment(row.dueDate)) / dayMs) : 0 }) };
}

const lineAmount = line => cents(line.quantity * line.unitPrice / 100);
/** The two taxes: the word in visibleZeroFields, the percentage, the amount and the lines that have it. */
const taxes = [["TAX", "tax", "taxAmount", "TAX1"], ["TAX_2", "tax2", "tax2Amount", "TAX2"]];
const taxed = (line, part) => (line.applyTaxes ?? "NONE").includes(part);
/** A tax before it is rounded. Clockify charges it only while visibleZeroFields names it (live-open-tax-lines.json rows 16 to 65, live-open-money.json rows 29 to 36). */
const charged = ({ items, visibleZeroFields, ...row }, [shown, percentage, , part]) => !visibleZeroFields?.includes(shown) ? 0 :
    (items ?? []).filter(line => taxed(line, part)).reduce((sum, line) => sum + (line.amount ?? lineAmount(line)), 0) * (row[percentage] ?? 0) / 10_000;
/** Every recorded tax is a whole number of cents. */
const roundedTax = row => taxes.some(tax => !Number.isInteger(charged(row, tax)));
/** Whether a recording shows how Clockify counts the taxes of this invoice. Otherwise it says what is missing. */
function countsTaxes(row) {
    const free = taxes.every(tax => charged(row, tax) === 0);
    if (!free && row.discount) return outside("No recording charges a tax on an invoice with a discount.", "body.discountPercent");
    return free || (row.taxType ?? "SIMPLE") === "SIMPLE" || outside("A charged tax is recorded only with the tax type SIMPLE.", "body.taxType");
}
/** What an invoice comes to with its lines. A line of a seed invoice may have no amount. */
function totals(row) {
    const subtotal = (row.items ?? []).reduce((sum, line) => sum + (line.amount ?? lineAmount(line)), 0);
    const [taxAmount, tax2Amount] = taxes.map(tax => cents(charged(row, tax)));
    return { subtotal, taxAmount, tax2Amount, amount: subtotal - cents(subtotal * (row.discount ?? 0) / 10_000) + taxAmount + tax2Amount };
}

/** The lines of an invoice with their numbers. A line of a seed invoice may have none, and counts by its place then. */
const numbered = ({ items }) => (items ?? []).map((line, index) => ({ ...line, order: line.order ?? index + 1 }));

/** Whether the amount of an invoice is what its lines give. A seed invoice can have an amount and no lines. */
function counted(row) {
    const { subtotal, amount } = totals(row);
    return amount === (row.amount ?? 0) && subtotal === (row.subtotal ?? subtotal);
}

/** The amounts that a read and a delivery show. A seed invoice may have only the last one, and then its lines give the others when they agree with it. */
export function amountsOf(row) {
    const { amount = 0, subtotal = amount, taxAmount = 0, tax2Amount = 0 } = { ...(counted(row) && totals(row)), ...row };
    return { amount, subtotal, taxAmount, tax2Amount, discountAmount: subtotal + taxAmount + tax2Amount - amount };
}

function recount(row, added = []) {
    row.items = row.items.map(line => ({ ...line, amount: line.amount ?? lineAmount(line) })).sort((a, b) => a.order - b.order);
    Object.assign(row, totals(row));
    const imported = (lines, ids) => lines.some(line => line[ids]?.length > 0);
    // A line keeps the IDs of records that are gone or not on the invoice any more. Only another import turns the flag on again.
    for (const [flag, ids] of [["containsImportedTimes", "timeEntryIds"], ["containsImportedExpenses", "expenseIds"]]) {
        row[flag] = imported(added, ids) || (row[flag] !== false && imported(row.items, ids));
    }
}

/** Adds lines and numbers all lines anew. */
function append(row, lines) {
    row.items = [...row.items ?? [], ...lines].map((item, index) => ({ ...item, order: index + 1 }));
    recount(row, lines);
}
const item = (description, quantity, unitPrice, itemType, applyTaxes, rest = {}) => ({ order: 0, description, quantity, unitPrice, amount: cents(quantity * unitPrice / 100),
    itemType, importType: "NOT_IMPORTED", timeEntryIds: [], expenseIds: [], applyTaxes, ...rest });

/** A line that does not hold its records any more. */
const loose = line => ({ ...line, importType: "NOT_IMPORTED", timeEntryIds: [], expenseIds: [] });

/** The payment that a request adds. Clockify stores one without an amount too. */
const paymentOf = (body, { state, userId, nextId }) => ({ id: nextId(), amount: absent(body.amount) ? null : whole(body.amount), date: stamp(body.paymentDate),
    note: body.note ?? null, author: find(state.users, userId)?.name });
/** The payments of an invoice and its status before the first one, to write them again. */
const ledgerOf = row => ({ before: row.status ?? "UNSENT", payments: [], ...row[ledger] });

/**
 * A payment decides the status anew, and one without an amount counts nothing (money-payments.json rows 22 to 27). Without payments the invoice has the status
 * from before the first one.
 */
function settle(row, before, payments) {
    row[ledger] = { before, payments };
    row.paid = payments.length ? payments.reduce((sum, payment) => sum + (payment.amount ?? 0), 0) : null;
    row.status = !payments.length ? before : row.paid >= (row.amount ?? 0) ? "PAID" : "PARTIALLY_PAID";
}

const enumValue = (value, choices) => absent(value) || choices.includes(value);
const percent = (value, name, field) => () => {
    const read = absent(value) ? 0 : decimal(value);
    if (read === undefined) return unclear(field, "a number");
    if (read?.status) return read;
    if (Math.abs(read) > 100) return refusal(name + " must be a value between -100 and 100.");
    // Clockify shows hundredths of a percent. The recorded values have an exact product in binary; 8.2 gives 819.9999999999999.
    if (Number(read + "e2") !== read * 100) return outside("No recording shows how Clockify rounds the hundredths of this percentage.", "body." + field);
};
const count = (value, field) => () => {
    const read = whole(value);
    return read === undefined ? unclear(field, "a number") : read.status ? read : undefined;
};

/** The checks of a header, in one fixed order. Only a creation needs the client and compares the two dates. */
function headerRefusal(verb, body) {
    return first(
        verb === "create" ? required(body.clientId, "Client id is required") : () => undefined,
        required(body.currency, "Currency is required"),
        // A number of spaces only is none (live-empty-texts.json rows 198 and 203).
        required(typeof body.number === "string" ? body.number.trim() : body.number, "Invoice number is required"),
        dated(body.issuedDate, "issuedDate"), dated(body.dueDate, "dueDate"),
        () => String(body.currency).length > 100 ? refusal("Currency has to be between 1 and 100 characters long.") : undefined,
        () => String(body.number).length > 3000 ? refusal("Invoice ID has to be between 1 and 3000 characters long") : undefined,
        () => verb === "create" && moment(body.dueDate) < moment(body.issuedDate) ?
            refusal("Start datetime " + stamp(body.issuedDate) + " is greater than end datetime " + stamp(body.dueDate) + ".") : undefined);
}

const unreadable = what => refusal("JSON parse error: Cannot deserialize value of type " + what, 400, 3002);

function updateRefusal(body) {
    const { taxType, visibleZeroFields: shown } = body;
    return first(
        percent(body.discountPercent, "Discount", "discountPercent"), percent(body.taxPercent, "Tax", "taxPercent"), percent(body.tax2Percent, "Tax", "tax2Percent"),
        () => {
            if (enumValue(taxType, taxTypes)) return;
            if (typeof taxType === "string") return unreadable("`TaxType` from String \"" + taxType + "\": not one of the values accepted for Enum class: [NONE, SIMPLE, COMPOUND]");
            // live-other-types.json row 315. Clockify's text names the numbers of the three tax types, and no recording sends one of those.
            return Number.isInteger(taxType) && taxType >= taxTypes.length ? unreadable("`TaxType` from number " + taxType + ": index value outside legal index range [0..2]") :
                unclear("taxType", "text or a whole number above 2");
        },
        () => Number.isInteger(shown) ? unreadable("`java.util.HashSet<java.lang.String>` from Integer value (token `JsonToken.VALUE_NUMBER_INT`)") : undefined, // row 316
        () => typeof shown === "string" ? refusal("JSON parse error: Cannot construct instance of `java.util.HashSet` (although at least one Creator exists): " +
            "no String-argument constructor/factory method to deserialize from String value ('" + shown + "')", 400, 3002) : undefined,
        () => !absent(shown) && !Array.isArray(shown) ? unclear("visibleZeroFields", "a list") : absent(shown) || shown.every(field => zeroFields.includes(field)) ? undefined : invalidChoice("visibleZeroFields", zeroFields, true),
        () => headerRefusal("update", body));
}

function itemRefusal(body) {
    // Of a line without any field Clockify names the description or the type (write-errors-invoices.json row 10, live-invoice-parts.json row 102).
    return first(
        () => absent(body.description) ? refusal("Description is required.") : undefined,
        required(body.itemType, "Item type is required and cannot be empty."),
        () => absent(body.itemType) || typeof body.itemType === "string" ? undefined : unclear("itemType", "text"),
        // live-null-fields.json rows 295 and 296.
        () => absent(body.quantity) ? refusal("Quantity is required.") : undefined, () => absent(body.unitPrice) ? refusal("Unit price is required.") : undefined,
        count(body.quantity, "quantity"), count(body.unitPrice, "unitPrice"),
        () => itemTaxes.includes(body.applyTaxes) ? undefined : invalidChoice("applyTaxes", itemTaxes));
}

/**
 * The answer to a payment without an amount: Clockify stores it and still answers 500. The payment is in the list afterwards, with the amount null
 * (money-payments.json rows 22 and 28), and the invoice keeps its status and what was paid (live-null-fields.json rows 310 and 313).
 */
const withoutAmount = (row, body, ctx) => ({ ...refusal("Internal server error.", 500, 500), source: "spec/evidence/recordings/money-payments.json#/rows/22", store() {
    const { before, payments } = ledgerOf(row);
    row[ledger] = { before, payments: [...payments, paymentOf(body, ctx)] };
} });

function paymentRefusal(body) {
    return first(
        dated(body.paymentDate, "paymentDate"), count(body.amount, "amount"),
        () => whole(body.amount) < 1 ? atLeastOne : undefined,
        () => body.note?.length > 1000 ? refusal("Note length should not exceed 1000 characters") : undefined);
}

const groupTypes = ["SINGLE_ITEM", "GROUPED", "DETAILED"];
/** The other choices of an import, also where its group type does not read them (live-other-types.json rows 326, 327, 336 and 337). */
const groupings = {
    timeEntryPrimaryGroupBy: ["PROJECT", "USER", "DATE"], timeEntrySecondaryGroupBy: ["PROJECT", "USER", "TASK", "DATE", "DESCRIPTION", "NONE"],
    expensesGroupType: ["GROUPED", "DETAILED"], expensesGroupBy: ["CATEGORY", "PROJECT", "USER"],
};
function importRefusal(body) {
    return first(
        required(body.projectFilter, "Project filter is required."), required(body.importExpenses, "Import expenses is required."),
        dated(body.from, "from"), dated(body.to, "to"),
        () => groupTypes.includes(body.timeEntryGroupType) ? undefined : invalidChoice("timeEntryGroupType", groupTypes),
        ...Object.entries(groupings).map(([field, choices]) => () => absent(body[field]) || choices.includes(body[field]) ? undefined : refusal(
            `You entered invalid value for field: [${field}]. This field can't be empty and can be null. Make sure that every value representing: [${field}] must be from the following set: ${choices.join(", ")}.`)));
}

function listRefusal(query) {
    const { statuses: wanted, "sort-column": column, "sort-order": order } = query;
    return first(
        () => pageRefusal(query["page-size"]),
        () => named(wanted).every(status => statuses.includes(status)) ? undefined : invalidChoice("statuses", statuses, true),
        () => absent(column) || columns.includes(column.toUpperCase()) ? undefined : invalidChoice("sort-column", columns, true),
        () => absent(order) || orders.includes(order.toUpperCase()) ? undefined : invalidChoice("sort-order", orders, true));
}

function filterRefusal(body) {
    const { clients, issueDate = {}, statuses: wanted } = body;
    return first(
        () => clients && !Array.isArray(clients.ids) ? unclear("clients.ids", "a list") : undefined,
        () => clients && !contains.includes(clients.contains) ? invalidChoice("contains", contains) : undefined,
        () => clients && !clientStates.includes(clients.status) ? invalidChoice("status", clientStates) : undefined,
        () => (wanted ?? []).every(status => statuses.includes(status)) ? undefined :
            refusal("You entered invalid value for collection field: [statuses]. This field can be empty and can be null. Make sure that each of the collection values " +
                "provided with: [statuses] must be from the following set: " + statuses.join(", ") + "."),
        () => enumValue(body.sortColumn, columns) ? undefined : invalidChoice("sortColumn", columns, true),
        () => enumValue(body.sortOrder, orders) ? undefined : invalidChoice("sortOrder", orders, true),
        ...["issue-date-end", "issue-date-start"].map(bound => dated(issueDate?.[bound], bound, { optional: true })));
}

const named = value => absent(value) || value === "" ? [] : [value].flat().flatMap(part => part.split(","));
// A read calls this label totalAmount, and an update calls it totalAmountDue. Clockify also takes the body of a read (repeats-finance.json#/rows/74).
const amountLabels = ["totalAmountDue", "totalAmount"];
const labels = Object.keys(defaultSettings.labels).filter(key => key !== "totalAmount");
const settingIds = ["companyId", "itemTypeId", "defaultImportExpenseItemTypeId", "defaultImportTimeItemTypeId"];

function settingsRefusal({ labels: names, defaults, exportFields }) {
    if (absent(names) || ["subject", "notes"].some(key => defaults && absent(defaults[key]))) return refusal("must not be null");
    if ([...labels, ...amountLabels.filter(key => key in names)].some(key => absent(names[key]) || names[key] === "")) return refusal("must not be blank");
    if (amountLabels.every(key => key in names) || !amountLabels.some(key => key in names)) {
        return outside("An update is recorded with one label for the total amount: totalAmountDue, or totalAmount as in a read.", "body.labels.totalAmountDue");
    }
    const long = [...labels, ...amountLabels].find(key => names[key]?.length > 20);
    // The refusal names the label in words. Only the one for the amount is recorded.
    if (long) return long === "amount" ? refusal("'Amount' custom label can't be longer than 20 characters.") : outside("Only the refusal of a long amount label is recorded.", "body.labels");
    if (!defaults !== !exportFields) return outside("An update is recorded with labels alone, or with labels, defaults and exportFields.", "body");
    return defaults && first(percent(defaults.taxPercent, "Tax", "defaults.taxPercent"), percent(defaults.tax2Percent, "Tax", "defaults.tax2Percent"));
}

/** Whether an update of the settings has only values that a recorded update has. Otherwise it says which one is not recorded. */
function recordedSettings({ labels: { totalAmount }, defaults, exportFields }, ctx) {
    const stored = settingsOf(ctx);
    const unrecorded = (field, reason) => outside(reason, "body." + field);
    if (totalAmount !== undefined && (totalAmount !== stored.labels.totalAmount || totalAmount !== defaultSettings.labels.totalAmount)) {
        return unrecorded("labels.totalAmount", "An update with the label totalAmount is recorded only with its stored first text. Send the new text as totalAmountDue.");
    }
    if (!defaults || !exportFields) return true;
    const { taxPercent, tax2Percent, taxType, dueDays, tax = taxPercent * 100, tax2 = tax2Percent * 100 } = defaults;
    if ([taxPercent, tax2Percent].some(value => typeof value !== "number")) return unrecorded("defaults.taxPercent", "An update is recorded only with both tax percentages as numbers.");
    if (tax !== taxPercent * 100 || tax2 !== tax2Percent * 100) return unrecorded("defaults.tax", "The taxes tax and tax2 are recorded only as 100 times their percentages.");
    if (!["SIMPLE", "COMPOUND"].includes(taxType)) return unrecorded("defaults.taxType", "The settings are recorded only with the tax type SIMPLE or COMPOUND.");
    if (!Number.isInteger(dueDays)) return unrecorded("defaults.dueDays", "The settings are recorded only with a whole number of due days.");
    const other = settingIds.find((key, index) => (index < 2 || !absent(defaults[key])) && defaults[key] !== stored.defaults[key]);
    if (other) return unrecorded("defaults." + other, "The settings are recorded only with the stored " + other + ".");
    const left = Object.keys(defaultSettings.exportFields).find(key => absent(exportFields[key]));
    return left ? unrecorded("exportFields." + left, "The export fields are recorded only all together.") : true;
}

const shapeOf = (keys, kind) => Object.fromEntries(keys.map(key => [key, kind]));
const headerShape = shapeOf(header, "text");
/** The JSON types of the bodies that the recordings have. `true` after a shape: the recordings have no other field. */
export const invoiceShapes = {
    "invoices.create": [headerShape],
    "invoices.update": [{ ...headerShape, ...shapeOf(["subject", "note", "companyId"], "text"), ...shapeOf(["discountPercent", "taxPercent", "tax2Percent"], "percent") }],
    "invoices.updateStatus": [{ invoiceStatus: "text" }],
    "invoices.filter": [{ page: "number", pageSize: "number", clients: { contains: "text", ids: "list", status: "text" }, companies: { contains: "text", ids: "list", status: "text" },
        statuses: "list", issueDate: { "issue-date-start": "text", "issue-date-end": "text" }, invoiceNumber: "text", strictSearch: "flag", sortColumn: "text", sortOrder: "text",
        ...shapeOf(["exactAmount", "greaterThanAmount", "lessThanAmount", "exactBalance", "greaterThanBalance", "lessThanBalance"], "number") }, true],
    "invoiceItems.create": [{ description: "text", itemType: "text", quantity: "whole", unitPrice: "whole", applyTaxes: "text" }],
    "invoiceItems.import": [{ ...shapeOf(["from", "to", "timeEntryGroupType", "timeEntryPrimaryGroupBy", "timeEntrySecondaryGroupBy", "expensesGroupType", "expensesGroupBy"], "text"),
        ...shapeOf(["importExpenses", "roundTimeEntryDuration"], "flag"), ...shapeOf(["timeEntryFieldsForDetailedGroup", "expenseFieldsForDetailedGroup"], "list"),
        projectFilter: { contains: "text", ids: "list", status: "text" } }, true],
    "invoicePayments.create": [{ amount: "whole", paymentDate: "text", note: "text" }],
    "invoiceSettings.update": [{ labels: shapeOf([...amountLabels, ...labels], "text"), exportFields: shapeOf(Object.keys(defaultSettings.exportFields), "flag"),
        defaults: { ...shapeOf(["subject", "notes", "taxType", ...settingIds], "text"), ...shapeOf(["tax", "tax2", "dueDays"], "number"), ...shapeOf(["taxPercent", "tax2Percent"], "percent") } }, true],
};

const bodyChecks = {
    "invoices.list": ({ query }) => listRefusal(query), "invoices.filter": ({ body }) => filterRefusal(body),
    "invoices.create": ({ body }) => headerRefusal("create", body), "invoices.update": ({ body }) => updateRefusal(body),
    "invoices.updateStatus": ({ body: { invoiceStatus: wanted } }) => typeof wanted === "string" && statuses.includes(wanted.toUpperCase()) ? undefined :
        invalidChoice("invoiceStatus", statuses),
    "invoices.export": ({ query }) => query.userLocale === undefined ?
        refusal("Required request parameter 'userLocale' for method parameter type String is not present", 400, 3001) : undefined,
    "invoiceSettings.update": ({ body }) => settingsRefusal(body),
    "invoiceItems.create": ({ body }) => itemRefusal(body), "invoiceItems.import": ({ body }) => importRefusal(body),
    "invoiceItems.delete": (_, { order }) => /^[+-]?\d+$/.test(order) ? Number(order) < 1 ? atLeastOne : undefined :
        refusal("Method parameter 'order': Failed to convert value of type 'java.lang.String' to required type 'int'; For input string: \"" + order + "\"", 400, 3000),
    "invoicePayments.create": ({ body }) => paymentRefusal(body), "invoicePayments.list": ({ query }) => pageRefusal(query["page-size"]),
};

/** The refusal of an invoice request. Undefined admits it, unless the check gave a reason through `outside`. The body is checked before the role. */
export function invoiceRefusal(action, params, { query = {}, body = {} }, ctx) {
    const { state, role, settings, now } = ctx;
    const invalid = bodyChecks[action]?.({ query, body }, params);
    if (invalid) return invalid;
    if (settings.invoicingEnabled === false || !administers(role)) return denied;
    // What an answer shows of a seed invoice that the twin cannot make up.
    const incomplete = (rows, keys) => {
        if (rows.some(row => !find(state.clients, row.clientId) && !row.clientName)) {
            return outside("The twin does not hold the client of a seed invoice, and the answer needs its name.", "seed.clients");
        }
        const missing = keys.find(key => rows.some(row => absent(row[key]))) ??
            (rows.some(row => ["SENT", "PARTIALLY_PAID"].includes(row.status) && absent(row.dueDate)) ? "dueDate" : undefined);
        return missing && outside("A seed invoice has no " + missing + ", and the answer needs it.", stored);
    };
    if (action === "invoices.create") {
        // live-other-types.json row 301.
        if (body.timeViewMode && !viewModes.includes(body.timeViewMode)) return invalidChoice("timeViewMode", viewModes, true);
        if (!absent(body.timeViewMode)) return outside("No recording creates an invoice with a timeViewMode other than null.", "body.timeViewMode");
        return find(state.clients, body.clientId) ? undefined : unknownClient(body.clientId);
    }
    if (action === "invoiceSettings.update") return void recordedSettings(body, ctx);
    if (params.invoiceId === undefined) {
        if (!absent(body.companies)) return outside("No recording filters on companies.", "body.companies");
        return ["invoices.list", "invoices.filter"].includes(action) ? incomplete(state.invoices, ["number"]) : undefined;
    }
    const row = find(state.invoices, params.invoiceId);
    if (!row) return action === "invoices.update" ? refusal("INVOICE with ID '" + params.invoiceId + "' not found", 404) : missing;
    if (!/^invoices\.(delete|export|update|updateStatus)$|^invoicePayments\.list$/.test(action)) {
        const gap = incomplete([row], ["userId"]);
        if (gap) return gap;
    }
    const { status = "UNSENT" } = row;
    switch (action) {
        case "invoices.update": {
            if (["PAID", "PARTIALLY_PAID", "VOID"].includes(status)) {
                return shownStatus(row, now()) === "OVERDUE" ? outside("No recording updates an overdue invoice that has a payment.", stored) :
                    refusal("Invoice with this status cannot be updated.");
            }
            // An update without clientId, or with null, keeps the client (omissions-invoice-admin.json#/rows/8, live-null-fields.json#/rows/286).
            if (!absent(body.clientId) && !find(state.clients, body.clientId)) return unknownClient(body.clientId);
            if (absent(body.companyId) || body.companyId === settingsOf(ctx).defaults.companyId) return;
            // An empty ID is refused for its length (live-empty-texts.json row 220).
            const malformed = malformedId(body.companyId, "body.companyId");
            return malformed?.why ? outside(malformed.why.reason, malformed.why.parameter) : refusal(malformed?.message ?? "Company doesn't belong to Workspace");
        }
        case "invoices.updateStatus":
            // Only an invoice with nothing to pay becomes paid without a payment.
            return ["PAID", "PARTIALLY_PAID"].includes(body.invoiceStatus.toUpperCase()) && !(body.invoiceStatus.toUpperCase() === "PAID" && !row.amount) ?
                refusal("Not explicitly possible to change to this status. Add payments to invoice to change its status to paid or partially paid.") : undefined;
        case "invoiceItems.create":
            return itemTypes.includes(body.itemType) ? undefined : itemTypes.some(type => type.toLowerCase() === body.itemType.toLowerCase()) ?
                unclear("itemType", itemTypes.join(" or ")) : refusal("Invoice item type with name " + body.itemType + " not found.", 404);
        case "invoiceItems.import":
            if (body.timeEntryGroupType === "GROUPED" && !["USER", "PROJECT", "DATE"].includes(body.timeEntryPrimaryGroupBy)) {
                return refusal("Only 'USER', 'PROJECT', 'DATE' is allowed primary grouping option!");
            }
            return status === "VOID" ? refusal("Not possible to import time and expenses on invoice with status Void") : undefined;
        case "invoicePayments.create":
            return status === "VOID" ? refusal("Payments cannot be added to Void invoice") : !paymentsOf(row) ? unknownPayments() :
                absent(body.amount) ? withoutAmount(row, body, ctx) : undefined;
        case "invoicePayments.list": return paymentsOf(row) ? undefined : unknownPayments();
        case "invoicePayments.delete":
            if (!paymentsOf(row)) return unknownPayments();
            if (!find(paymentsOf(row), params.paymentId)) return refusal("Payment id " + params.paymentId + " related to invoice id " + params.invoiceId + " not found");
            return paymentsOf(row).some(payment => payment.amount === null) ?
                outside("No recording deletes a payment of an invoice that has a payment without an amount.", "path.paymentId") : undefined;
    }
}

// The column ID orders by the number of the invoice, as text and in any letter case (money-list-orders.json).
const byText = new Intl.Collator("en", { sensitivity: "base" }).compare;
const sortKeys = { ID: row => row.number, CLIENT: (row, state) => find(state.clients, row.clientId)?.name ?? "", DUE_ON: row => moment(row.dueDate), ISSUE_DATE: row => moment(row.issuedDate),
    AMOUNT: row => row.amount ?? 0, BALANCE: balance };
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

/** The rows in the wanted order, by default of their numbers. Equal rows stay in the order of their creation, in both sort orders. */
function sorted(rows, state, column = "ID", order = "ASCENDING", tie = () => 0) {
    const direction = order === "ASCENDING" ? 1 : -1, key = sortKeys[column];
    return rows.toSorted((a, b) => ((column === "ID" ? byText : compare)(key(a, state), key(b, state)) || tie(a, b)) * direction);
}

/** A page past the last row counts no invoices. */
const listed = (rows, shown, ctx, filtered) =>
    shown && { total: shown.length ? rows.length : 0, invoices: shown.map(row => summary(row, ctx, filtered)) };

/** GET /invoices. Of two equal rows the one with the smaller amount is first, and a sort by balance ignores the order. */
function list({ query, page }, ctx) {
    const { state, now } = ctx, wanted = named(query.statuses), column = query["sort-column"]?.toUpperCase();
    const rows = sorted(state.invoices.filter(row => !wanted.length || wanted.includes(shownStatus(row, now()))), state, column,
        column === "BALANCE" ? "ASCENDING" : query["sort-order"]?.toUpperCase(), (a, b) => (a.amount ?? 0) - (b.amount ?? 0));
    return listed(rows, page(rows), ctx, false);
}

const bounds = { exactAmount: (row, value) => row.amount === value, greaterThanAmount: (row, value) => row.amount > value, lessThanAmount: (row, value) => row.amount < value,
    exactBalance: (row, value) => balance(row) === value, greaterThanBalance: (row, value) => balance(row) > value, lessThanBalance: (row, value) => balance(row) < value };

/** A bound of the filter as Clockify reads it, without its offset and its parts of a second (live-invoiced-cases.json rows 73 to 81). */
const wallClock = bound => absent(bound) ? undefined : moment(bound.slice(0, 19) + "Z");

/** POST /invoices/info. */
function filter({ body, page }, ctx) {
    const { state, now } = ctx, { clients, statuses: wanted, issueDate, invoiceNumber, strictSearch, sortColumn, sortOrder } = body;
    if (body.pageSize === 0) return outside("The filter with a page size of 0 is recorded without its paging.", "body.pageSize");
    if (clients?.contains === "CONTAINS_ONLY") return unclear("clients.contains", "CONTAINS or DOES_NOT_CONTAIN");
    const from = wallClock(issueDate?.["issue-date-start"]), to = wallClock(issueDate?.["issue-date-end"]);
    const needle = strictSearch ? invoiceNumber : invoiceNumber?.toLowerCase();
    const rows = state.invoices.filter(row => {
        const client = find(state.clients, row.clientId);
        return (!clients || (clients.ids.includes(row.clientId) === (clients.contains === "CONTAINS") &&
            (clients.status === "ALL" || (client?.archived === true) === (clients.status === "ARCHIVED")))) &&
            (!wanted?.length || wanted.includes(shownStatus(row, now()))) &&
            // One bound alone filters nothing, and neither does a start after the end (live-invoiced-cases.json rows 82 to 88). Both bounds are included
            // (live-invoice-date-bounds.json rows 12 to 15).
            (!(from <= to) || (moment(row.issuedDate) >= from && moment(row.issuedDate) <= to)) &&
            (!needle || (strictSearch ? row.number === needle : row.number?.toLowerCase().includes(needle))) &&
            Object.entries(bounds).every(([key, holds]) => absent(body[key]) || holds(row, body[key]));
    });
    const ordered = sorted(rows, state, sortColumn ?? undefined, sortOrder ?? undefined);
    return listed(ordered, page(ordered, false, body), ctx, true);
}

/** One line for each group of records with the same text and price, in the order of the text and then of the price. */
function grouped(rows, label, price) {
    const groups = new Map();
    for (const row of rows) {
        const key = JSON.stringify([label(row), price(row)]);
        groups.set(key, [...groups.get(key) ?? [], row]);
    }
    return [...groups.values()].sort(([a], [b]) => compare(label(a), label(b)) || price(a) - price(b));
}

/**
 * What an import takes: billable time and expenses of everybody, on the client's projects that the filter names, that no
 * invoice holds yet, and no time that is marked as invoiced (live-invoiced-cases.json rows 45 to 53). Clockify reads both bounds
 * as wall-clock times of the caller (money-import-ranges.json), without their parts of a second (live-time-forms.json rows 185
 * and 188, live-more-time-forms.json row 256, live-invoiced-cases.json rows 57 to 71).
 */
function importable(body, current, { state, userId }) {
    const { projectFilter: { contains: mode, ids = [], status = "ALL" } } = body;
    if (!["CONTAINS", "DOES_NOT_CONTAIN"].includes(mode)) return unclear("projectFilter.contains", "CONTAINS or DOES_NOT_CONTAIN");
    if (!Array.isArray(ids) || !clientStates.includes(status)) return unclear("projectFilter", "a list of IDs with a status");
    const free = row => {
        const project = find(state.projects, row.projectId);
        return row.billable === true && !heldByInvoice(state, row.id) && project?.clientId === current.clientId &&
            // An empty list of IDs filters nothing.
            (!ids.length || ids.includes(project.id) === (mode === "CONTAINS")) && (status === "ALL" || (project.archived === true) === (status === "ARCHIVED"));
    };
    const second = date => stamp(Math.floor(moment(date) / 1000) * 1000), zone = find(state.users, userId)?.settings?.timeZone;
    const window = { start: second(body.from), end: second(body.to) };
    const entries = entriesInListWindow(state.entries.filter(row => row.timeInterval?.end && !row.invoiced && free(row)), window, zone);
    const expenses = entriesInListWindow(body.importExpenses ? state.expenses.filter(free).map(row => ({ row, timeInterval: { start: row.date } })) : [], window, zone);
    const refused = entries.refused ?? expenses.refused;
    if (refused) return outside(...refused);
    if (entries.rows.some(row => !Number.isFinite(row.hourlyRate?.amount))) {
        return outside("The import needs the hourly rate of each time entry, and the twin does not know one of them.", "seed.entries");
    }
    return { entries: entries.rows, expenses: expenses.rows.map(({ row }) => row) };
}

const texts = parts => parts.filter(part => !absent(part) && part !== "");
/** The parts of a line, in the order in which Clockify writes them. */
const entryParts = ["DATE", "PROJECT", "TASK", "DESCRIPTION", "USER"], expenseParts = ["CATEGORY", "USER", "NOTE", "DATE", "PROJECT"];

/** The lines that an import adds, or undefined with a reason. */
function importedLines(body, current, ctx) {
    const { state, workspace, userId } = ctx, found = importable(body, current, ctx);
    if (!found) return;
    const { entries, expenses } = found, { dateFormat = "DD/MM/YYYY", timeZone = "UTC" } = find(state.users, userId)?.settings ?? {};
    const { timeEntryGroupType: type, timeEntryPrimaryGroupBy: primary, expensesGroupBy } = body;
    const secondary = body.timeEntrySecondaryGroupBy ?? "NONE", fields = body.timeEntryFieldsForDetailedGroup ?? [], expenseFields = body.expenseFieldsForDetailedGroup ?? ["NOTE"];
    if (dateFormat !== "DD/MM/YYYY" && [primary, secondary, ...fields, ...expenseFields].includes("DATE")) {
        return outside("The dates of the lines are recorded only for a caller with the date format DD/MM/YYYY.", "seed.users");
    }
    if (type === "DETAILED" && fields.some(field => ![...entryParts, "TAGS"].includes(field))) return unclear("timeEntryFieldsForDetailedGroup", [...entryParts, "TAGS"].join(", "));
    if (body.importExpenses && (body.expensesGroupType === "GROUPED" ? !["CATEGORY", "PROJECT", "USER"].includes(expensesGroupBy) :
        ![undefined, "DETAILED"].includes(body.expensesGroupType) || expenseFields.some(field => ![...expenseParts, "TASK"].includes(field)))) {
        return outside("No recording shows this grouping of the expenses.", "body.expensesGroupType");
    }
    const { currency } = current, home = workspace.currencies?.find(item => item.isDefault)?.code;
    // A rate in the currency of the workspace keeps its number in an invoice of another currency: nothing is converted (live-open-money.json rows 42 to 56).
    const rates = new Set(entries.map(({ hourlyRate }) => hourlyRate.currency ?? home));
    if (rates.size > 1 || [...rates].some(code => ![currency, home].includes(code)) || (expenses.length && home !== currency)) {
        return outside("An import is recorded only with rates of one currency, which is that of the invoice or of the workspace, and with expenses in the currency of the invoice.",
            expenses.length && home !== currency ? "seed.expenses" : "seed.entries");
    }
    if (expenses.some(({ categoryId, quantity = 1, total }) => {
        const category = find(state.expenseCategories, categoryId);
        return !category || (category.hasUnitPrice ? total !== cents(quantity * category.priceInCents) : quantity !== 1);
    })) return outside("No recording imports an expense whose category is gone or has another unit price now.", "seed.expenseCategories");
    // A record that is gone has no name for the line. An entry without a task has no ID.
    let gone;
    const name = (table, id) => {
        const row = find(state[table], id);
        if (id && !row) gone = table;
        return row?.name;
    };
    const value = { PROJECT: row => name("projects", row.projectId), TASK: row => name("tasks", row.taskId), USER: row => name("users", row.userId),
        DESCRIPTION: row => row.description, NOTE: row => row.notes, CATEGORY: row => name("expenseCategories", row.categoryId),
        TAGS: row => row.tagIds?.map(id => name("tags", id)).join(","),
        DATE: row => zonedWallClock(row.date ?? row.timeInterval.start, timeZone).slice(0, 10).split("-").reverse().join("/") };
    const tagged = type === "DETAILED" && fields.includes("TAGS") && entries.some(row => row.tagIds?.length);
    if (tagged && fields.some(field => !["PROJECT", "TAGS"].includes(field))) {
        return outside("The place of the tags in a line is recorded only alone and after the project.", "body.timeEntryFieldsForDetailedGroup");
    }
    const label = {
        SINGLE_ITEM: () => "Hours worked",
        GROUPED: row => value[primary](row) + (secondary === "NONE" ? "" : " - " + (value[secondary](row) ?? (secondary === "TASK" ? "(Without task)" : ""))),
        // A line with a text ends in two spaces.
        DETAILED: row => texts([...entryParts, "TAGS"].filter(field => fields.includes(field)).map(field => value[field](row))).join(" - ").replace(/.$/s, "$&  "),
    }[type];
    let length = row => (moment(row.timeInterval.end) - moment(row.timeInterval.start)) / 1000;
    if (body.roundTimeEntryDuration) {
        const { round } = workspace.workspaceSettings, rounded = round?.round === "Round to nearest" && reportRounder(round), whole = length;
        if (!rounded) return outside("An import that rounds is recorded only with the workspace rounding \"Round to nearest\".", "settings.round");
        length = row => rounded(whole(row));
    }
    const rate = row => row.hourlyRate.amount;
    const groups = type === "DETAILED" ? entries.map(row => [row]).sort(([a], [b]) => compare(label(a), label(b))) : grouped(entries, label, rate);
    // Clockify keeps no order of the entries in a line: money-imports.json rows 72 and 75 import the same two with the same grouping, and list
    // them in opposite orders. In 15 of 20 recorded imports with several entries in a line the later one comes first (held-out ones not counted).
    const laterFirst = (a, b) => moment(b.timeInterval.start) - moment(a.timeInterval.start);
    const lines = groups.map(rows => item(label(rows[0]), Math.round(rows.reduce((sum, row) => sum + length(row), 0) / 36), rate(rows[0]), "Service", "TAX1TAX2",
        { importType: "TIME_ENTRY_IMPORT", timeEntryIds: rows.toSorted(laterFirst).map(row => row.id) }));
    const spent = (description, quantity, price, rows) => item(description, quantity, price, "Product", "TAX1TAX2", { importType: "EXPENSE_IMPORT", expenseIds: rows.map(row => row.id) });
    const nameless = () => outside("A line of the import needs the name of a record that the twin does not hold.", "seed." + gone);
    if (body.expensesGroupType === "GROUPED") {
        const added = [...lines, ...grouped(expenses, value[expensesGroupBy], () => 0)
            .map(rows => spent(value[expensesGroupBy](rows[0]), 100, rows.reduce((sum, row) => sum + row.total, 0), rows))];
        return gone ? nameless() : added;
    }
    if (expenses.some(row => (row.taskId && expenseFields.includes("TASK")) || !row.notes)) {
        return outside("Expense lines are recorded only for expenses with a note and without a task.", "seed.expenses");
    }
    const added = [...lines, ...expenses.map(row => {
        const text = expenseParts.filter(field => expenseFields.includes(field)).map(field => value[field](row)).join(" - ");
        const category = find(state.expenseCategories, row.categoryId);
        return category?.hasUnitPrice ? spent(text, cents(row.quantity * 100), category.priceInCents, [row]) : spent(text, 100, row.total, [row]);
    }).sort((a, b) => compare(a.description, b.description))];
    return gone ? nameless() : added;
}

/**
 * The number of a copy. It follows the newest invoice of the workspace, not the invoice that is copied: digits at the end
 * count up and keep their leading zeros, and another number takes "-1" (money-items.json, money-owners.json).
 */
function nextNumber(rows) {
    const { number } = rows.at(-1);
    if (typeof number !== "string") return outside("The newest invoice of the seed has no number, and the number of a copy follows it.", stored);
    // Recorded with up to three digits. After twenty digits Clockify writes "Invoice1" in their place.
    const digits = /\d*$/.exec(number)[0];
    if (digits.length > 3) return outside("A copy is recorded only after a number that ends in at most three digits.", stored);
    return digits ? number.slice(0, -digits.length) + String(Number(digits) + 1).padStart(digits.length, "0") : number + "-1";
}

export function invoice({ table, verb, params, query, body, page }, ctx) {
    const { state, workspace, userId, nextId } = ctx;
    const rows = state.invoices, index = rows.findIndex(row => row.id === params.invoiceId), current = rows[index];
    if (table === "invoiceSettings") {
        const settings = settingsOf(ctx);
        if (verb === "get") return settings;
        return () => {
            const { labels: { totalAmount = settings.labels.totalAmount, totalAmountDue = totalAmount, ...names }, defaults = {}, exportFields } = body;
            const { taxPercent = 0, tax2Percent = 0 } = defaults;
            // Defaults and export fields that the body leaves out go back to the values of a new workspace.
            state.invoiceSettings = { labels: { ...settings.labels, ...names, totalAmount: totalAmountDue },
                defaults: { ...settings.defaults, ...defaultSettings.defaults, ...defaults, taxPercent, tax2Percent, tax: taxPercent * 100, tax2: tax2Percent * 100 },
                exportFields: { ...defaultSettings.exportFields, ...exportFields } };
            return null;
        };
    }
    if (verb === "list" && table === "invoices") return list({ query, page }, ctx);
    if (verb === "filter") return filter({ body, page }, ctx);
    if (verb === "create" && table === "invoices") return () => {
        const { defaults } = settingsOf(ctx), { clientId, currency, number } = body;
        const header = { id: nextId(), clientId, currency, issuedDate: stamp(body.issuedDate), dueDate: stamp(body.dueDate), number };
        // The taxes, the subject and the note come from the settings of the workspace; other fields of the body are ignored.
        rows.push({ ...header, userId, status: "UNSENT", amount: 0, subtotal: 0, paid: null, items: [], tax: defaults.tax, tax2: defaults.tax2, taxType: defaults.taxType,
            subject: defaults.subject, note: defaults.notes, companyId: defaults.companyId,
            visibleZeroFields: [...defaults.tax ? ["TAX"] : [], ...defaults.tax2 ? ["TAX_2"] : []], containsImportedTimes: false, containsImportedExpenses: false });
        return { ...header, billFrom: workspace.name };
    };
    if (table === "invoicePayments" && verb === "list") {
        // By the text of the date: 08:00:00Z, 08:00:00.750Z, 08:00:00.123456789Z (live-time-forms.json row 173). Payments of one date stand by their ID,
        // the greatest first (live-page-sizes.json rows 111 to 115).
        return page(paymentsOf(current).toSorted((a, b) => compare(b.date, a.date) || compare(b.id, a.id)));
    }
    if (table === "invoices" && verb === "get") return view(current, ctx);
    // The export is the invoice as a PDF document. Its bytes are not recorded; this stands in for them.
    if (verb === "export") return new Blob(["%PDF-1.4\n% Clockify testkit invoice " + current.id + "\n%%EOF\n"], { type: "application/octet-stream" });
    if (table === "invoices" && verb === "delete") return () => {
        rows.splice(index, 1);
        return null;
    };
    // Every write below but a payment and a status change counts the amount again from the lines.
    if (table !== "invoicePayments" && verb !== "updateStatus" && !counted(current)) {
        return outside("The amount of a seed invoice is not what its lines, its discount and its taxes give, and this write counts it again.", stored);
    }
    if (verb === "duplicate") {
        const number = nextNumber(rows);
        return number && countsTaxes(current) && (() => {
            const { [ledger]: _payments, ...copy } = structuredClone(current);
            // A copy is unsent and unpaid, and its imported lines no longer hold their entries.
            Object.assign(copy, { id: nextId(), number, userId, status: "UNSENT", paid: null });
            append(copy, (copy.items ?? []).splice(0).map(loose));
            rows.push(copy);
            return view(copy, ctx);
        });
    }
    // Every other write changes the invoice and answers with the whole of it; a status change answers with nothing.
    const change = apply => () => {
        apply();
        return verb === "updateStatus" ? null : view(current, ctx);
    };
    if (table === "invoicePayments") {
        const { before, payments } = ledgerOf(current);
        return change(() => settle(current, before, verb === "delete" ? payments.filter(payment => payment.id !== params.paymentId) : [...payments, paymentOf(body, ctx)]));
    }
    if (verb === "updateStatus") return change(() => {
        const wanted = body.invoiceStatus.toUpperCase();
        // A status that somebody sets drops the payments. An overdue invoice is a sent one whose due date has passed.
        delete current[ledger];
        current.status = wanted === "OVERDUE" ? "SENT" : wanted;
        current.paid = wanted === "PAID" ? 0 : null;
        // A void invoice keeps its lines and lets go of its time and its expenses (live-invoice-parts.json row 122, live-invoiced-cases.json rows 29 to 37).
        if (wanted === "VOID") Object.assign(current, { items: (current.items ?? []).map(loose), containsImportedTimes: false, containsImportedExpenses: false });
    });
    // A write that counts the amount again changes a copy first, because the twin does not know the taxes of every invoice.
    const recounted = (apply, answer = () => view(current, ctx)) => {
        const next = { ...current };
        apply(next);
        return countsTaxes(next) && (() => {
            Object.assign(current, next);
            return answer();
        });
    };
    if (table === "invoices") return recounted(next => {
        // An update replaces the whole header: a field that the body leaves out goes back to its default, except the tax type.
        const { currency, number, issuedDate, dueDate, taxType, companyId } = body, clientId = body.clientId ?? current.clientId, visibleZeroFields = [...new Set(body.visibleZeroFields)];
        const hundredths = value => absent(value) ? 0 : decimal(value) * 100;
        Object.assign(next, { clientId, currency, number, issuedDate: stamp(issuedDate), dueDate: stamp(dueDate),
            subject: body.subject ?? null, note: body.note ?? null, companyId: companyId ?? null, taxType: taxType ?? current.taxType,
            discount: hundredths(body.discountPercent), tax: hundredths(body.taxPercent), tax2: hundredths(body.tax2Percent), visibleZeroFields });
        // A tax that the update begins to show goes on every line, also on one with NONE. Later lines keep their own taxes, also after the same update
        // again, and no update takes a tax off a line (live-open-tax-lines.json rows 16 to 20, 27 to 31 and 38 to 42).
        const begun = taxes.filter(([shown]) => visibleZeroFields.includes(shown) && !current.visibleZeroFields?.includes(shown));
        // Taxes of 0 percent are recorded only on lines that had them already (live-open-money.json row 35).
        if (next.items?.some(line => begun.some(([, percentage, , part]) => !next[percentage] && !taxed(line, part)))) ctx.headers["X-Clockify-Emulator-Evidence"] = "inferred";
        if (begun.length) next.items = (current.items ?? []).map(line => ({ ...line,
            applyTaxes: taxes.filter(tax => begun.includes(tax) || taxed(line, tax[3])).map(([, , , part]) => part).join("") }));
        append(next, []);
    });
    if (verb === "delete") return recounted(next => {
        next.items = numbered(current).filter(line => line.order !== Number(params.order));
        recount(next);
    }, () => {
        // Only this answer shows the gap of the deleted line. Later ones count the lines from 1 again (live-invoice-parts.json rows 114 to 117).
        const answer = view(current, ctx);
        append(current, []);
        return answer;
    });
    if (verb === "create") return recounted(next => append(next, [item(body.description, whole(body.quantity), whole(body.unitPrice), body.itemType, body.applyTaxes)]));
    const lines = importedLines(body, current, ctx);
    return lines && recounted(next => append(next, lines), () => {
        lines.flatMap(line => line.timeEntryIds).forEach(entry => takeEntry(current, entry));
        // The answer to an import names no client.
        return { ...view(current, ctx), clientName: null };
    });
}
