// Topics of whole-reply-probe.mjs about invoices, expenses and expense categories: each operation as every role, its
// refusals, and the read that shows a change.
import { mkdirSync, rmdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { ALL_ROLES, HOURS, LOCK, PAGE, UNKNOWN, emptyRange, iso, noTimers, nowPlus, oneOf, pause, span } from "./whole-reply-helpers.mjs";

const LOWER_ROLES = ["team_manager", "member"];

/** The body that writes the invoice settings back as they were read. */
function sameSettings({ labels: { totalAmount, ...labels }, exportFields, defaults }) {
    const { taxPercent, tax2Percent, subject, notes, taxType, dueDays, companyId, itemTypeId } = defaults;
    return { labels: { totalAmountDue: totalAmount, ...labels }, exportFields, defaults: { taxPercent, tax2Percent, subject, notes, taxType, dueDays, companyId, itemTypeId } };
}

/** An admin's invoice with its lines, payments and imported time, and what the lower roles are refused. The settings are written back as they are. */
async function invoiceParts({ call, make, quiet, name }) {
    const client = await make("client", "owner", "client", { name: name("client") });
    const project = await make("project", "owner", "project", { name: name("project"), clientId: client.id, isPublic: true, billable: true, hourlyRate: { amount: 6000 } });
    for (const day of ["2016-06-07", "2016-06-08"]) await make("entry", "member", "entry", { ...span(day + "T08:00:00Z", 2 * HOURS), projectId: project.id, billable: true, description: name("work") });
    const header = (label) => ({ clientId: client.id, currency: "USD", number: name(label), issuedDate: "2016-06-30T00:00:00Z", dueDate: "2016-07-30T00:00:00Z" });
    const invoice = await make("invoice", "admin", "create", header("one")), at = "/invoices/" + invoice.id, never = "/invoices/" + UNKNOWN;
    const show = (label) => call("admin", "after." + label, "GET", at);
    const line = (label, more) => ({ description: name(label), itemType: "Service", quantity: 100, unitPrice: 1000, applyTaxes: "NONE", ...more });
    const time = { from: "2016-06-01T00:00:00Z", to: "2016-06-30T23:59:59Z", importExpenses: false, roundTimeEntryDuration: false, projectFilter: { contains: "CONTAINS", ids: [project.id], status: "ALL" }, timeEntryGroupType: "SINGLE_ITEM" };
    const change = async (role, label, method, tail, body) => {
        const answer = await call(role, label, method, at + tail, { body });
        if (answer.status < 300) await show(label);
        return answer;
    };

    await show("create");
    await change("admin", "line.add", "POST", "/items", line("first"));
    await change("owner", "line.add-second", "POST", "/items", line("second", { quantity: 250, unitPrice: 333, applyTaxes: "TAX1TAX2" }));
    await change("admin", "line.import", "POST", "/items/import", time);
    await change("admin", "line.import-again", "POST", "/items/import", time);
    await change("admin", "pay", "POST", "/payments", { amount: 500, paymentDate: "2016-07-01T00:00:00Z", note: name("paid") });
    await change("admin", "pay-more", "POST", "/payments", { amount: 700, paymentDate: "2016-07-02T00:00:00Z", note: name("paid-more") });
    const { data: payments } = await call("admin", "payments", "GET", at + "/payments");
    for (const [label, query] of Object.entries({ "page-1-of-1": { page: 1, "page-size": 1 }, "page-2-of-1": { page: 2, "page-size": 1 }, "page-99": { page: 99 } })) await call("admin", "payments." + label, "GET", at + "/payments", { query });

    // What the lower roles are refused, and an invoice that never existed.
    const paid = "/payments/" + payments[0].id, requests = (root) => [["read", "GET", root], ["update", "PUT", root, { ...header("one"), note: name("note") }], ["status", "PATCH", root + "/status", { invoiceStatus: "SENT" }], ["copy", "POST", root + "/duplicate"],
        ["line.add", "POST", root + "/items", line("no")], ["line.import", "POST", root + "/items/import", time], ["line.delete", "DELETE", root + "/items/1"], ["payments", "GET", root + "/payments"],
        ["pay", "POST", root + "/payments", { amount: 1, paymentDate: "2016-07-01T00:00:00Z" }], ["payment.delete", "DELETE", root + paid]];
    for (const role of LOWER_ROLES) {
        for (const [label, method, tail, body] of requests(at)) await call(role, "refused." + label, method, tail, { body });
        await call(role, "refused.create", "POST", "/invoices", { body: header("no-" + role) });
        await call(role, "refused.list", "GET", "/invoices", { query: PAGE });
        await call(role, "refused.filter", "POST", "/invoices/info", { body: { page: 1, pageSize: 50 } });
        await call(role, "refused.delete", "DELETE", at);
    }
    for (const role of ALL_ROLES) for (const [label, method, tail, body] of requests(never)) await call(role, "never." + label, method, tail, { body });
    for (const role of ["owner", "admin"]) await call(role, "filter", "POST", "/invoices/info", { body: { page: 1, pageSize: 50, clients: { contains: "CONTAINS", ids: [client.id], status: "ALL" } } });
    for (const [label, body] of Object.entries({ "line.empty": {}, "line.tax-unknown": line("x", { applyTaxes: "ZZ" }), "line.quantity-text": line("x", { quantity: "zz" }) })) await call("admin", label, "POST", at + "/items", { body });
    for (const [label, body] of Object.entries({ "pay.empty": {}, "pay.zero": { amount: 0, paymentDate: "2016-07-01T00:00:00Z" }, "pay.below-zero": { amount: -1, paymentDate: "2016-07-01T00:00:00Z" }, "pay.too-much": { amount: 10_000_000, paymentDate: "2016-07-01T00:00:00Z" }, "pay.no-date": { amount: 1, paymentDate: "zz" } })) await change("admin", label, "POST", "/payments", body);

    for (const [label, tail] of [["payment.delete", paid], ["payment.delete-again", paid], ["line.delete", "/items/1"], ["line.delete-99", "/items/99"], ["line.delete-text", "/items/zz"]]) await change("admin", label, "DELETE", tail);
    await change("admin", "status.sent", "PATCH", "/status", { invoiceStatus: "SENT" });
    await change("admin", "status.void", "PATCH", "/status", { invoiceStatus: "VOID" });
    await change("admin", "status.unknown", "PATCH", "/status", { invoiceStatus: "ZZ" });
    await call("admin", "delete", "DELETE", at);
    for (const role of ALL_ROLES) await call(role, "gone.read", "GET", at);

    // The settings of all invoices: an admin writes back what the workspace has, under the lock of the settings.
    const { data: before } = await call("admin", "settings.read", "GET", "/invoices/settings", { all: true });
    for (const role of LOWER_ROLES) await call(role, "settings.read", "GET", "/invoices/settings");
    mkdirSync(LOCK);
    try {
        for (const role of LOWER_ROLES) await call(role, "settings.same", "PUT", "/invoices/settings", { body: sameSettings(before), holdsLock: true });
        await call("admin", "settings.same", "PUT", "/invoices/settings", { body: sameSettings(before), holdsLock: true });
        const { data: after } = await quiet("owner", "GET", "/invoices/settings");
        if (!isDeepStrictEqual(before, after)) throw new Error("the invoice settings changed");
    } finally {
        rmdirSync(LOCK);
    }
}

/** Expense categories as an admin, and expenses of each role: what an update keeps, and what is refused. */
async function expenseWrites({ call, make, claim, name, users }) {
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const plain = await make("category", "admin", "category.create", { name: name("plain") }), priced = await make("category", "admin", "category.create-priced", { name: name("priced"), hasUnitPrice: true, priceInCents: 250, unit: "zz-km" });
    const list = (role, label, query = { name: name("") }) => call(role, "categories." + label, "GET", "/expenses/categories", { query });
    for (const role of ALL_ROLES) await list(role, "read");
    const at = (id) => "/expenses/categories/" + id;
    for (const [label, id, body] of [["rename", plain.id, { name: name("renamed") }], ["price", plain.id, { name: name("renamed"), hasUnitPrice: true, priceInCents: 99, unit: "zz-page" }], ["no-price", priced.id, { name: name("priced"), hasUnitPrice: false }], ["name-in-use", plain.id, { name: name("priced") }], ["name-missing", plain.id, {}]]) {
        const { status } = await call("admin", "category." + label, "PUT", at(id), { body });
        if (status < 300) await list("admin", "after-" + label);
    }
    for (const [label, body] of Object.entries({ archive: { archived: true }, "archive-again": { archived: true }, restore: { archived: false }, text: { archived: "yes" }, empty: {} })) {
        const { status } = await call("admin", "category.status." + label, "PATCH", at(priced.id) + "/status", { body });
        if (status < 300) await list("admin", "after-status-" + label);
    }
    for (const archived of ["true", "false"]) await list("owner", "archived-" + archived, { name: name(""), archived });
    for (const role of LOWER_ROLES) {
        await call(role, "category.create", "POST", "/expenses/categories", { body: { name: name("of-" + role) } });
        await call(role, "category.rename", "PUT", at(plain.id), { body: { name: name("by-" + role) } });
        await call(role, "category.archive", "PATCH", at(plain.id) + "/status", { body: { archived: true } });
        await call(role, "category.delete", "DELETE", at(plain.id));
    }
    for (const role of ALL_ROLES) {
        await call(role, "category.rename-never", "PUT", at(UNKNOWN), { body: { name: name("x") } });
        await call(role, "category.archive-never", "PATCH", at(UNKNOWN) + "/status", { body: { archived: true } });
        await call(role, "category.delete-never", "DELETE", at(UNKNOWN));
    }
    await call("admin", "category.delete-active", "DELETE", at(priced.id));

    const spent = (role, more) => ({ amount: 10, date: "2016-07-05T00:00:00Z", notes: name("spent-" + role), userId: users[role], categoryId: plain.id, projectId: project.id, billable: true, ...more }), own = {};
    for (const role of ALL_ROLES) own[role] = await make("expense", role, "create", spent(role));
    const without = (body, field) => Object.fromEntries(Object.entries(body).filter(([key]) => key !== field));
    const create = async (role, label, body) => {
        const { status, data } = await call(role, "create." + label, "POST", "/expenses", { body });
        if (status < 300) claim("expense", data.id);
    };
    for (const role of ALL_ROLES) {
        for (const key of ["categoryId", "projectId", "date", "amount", "userId"]) await create(role, "without-" + key, without(spent(role, { notes: name("x") }), key));
        await create(role, "long-notes", spent(role, { notes: name("x".repeat(3001)) }));
        await create(role, "never-category", spent(role, { categoryId: UNKNOWN }));
        for (const who of ["owner", "member"]) await call(role, "read.of-" + who, "GET", "/expenses/" + own[who].id);
        await call(role, "read.never", "GET", "/expenses/" + UNKNOWN);
        const update = (label, body, id = own[role].id) => call(role, "update." + label, "PUT", "/expenses/" + id, { body });
        await update("amount", { ...spent(role, { amount: 15.75 }), changeFields: "AMOUNT" });
        await call(role, "read.after-update", "GET", "/expenses/" + own[role].id);
        for (const key of ["categoryId", "projectId", "date", "amount", "userId"]) await update("without-" + key, { ...without(spent(role), key), changeFields: "AMOUNT" });
        await update("long-notes", { ...spent(role, { notes: name("x".repeat(3001)) }), changeFields: "NOTES" });
        await update("of-another-person", { ...spent(role === "member" ? "owner" : "member"), changeFields: "AMOUNT" }, own[role === "member" ? "owner" : "member"].id);
        await update("never", { ...spent(role), changeFields: "AMOUNT" }, UNKNOWN);
    }
    for (const role of ["member", "team_manager"]) await call(role, "delete.of-owner", "DELETE", "/expenses/" + own.owner.id);
    for (const role of ALL_ROLES) {
        await call(role, "delete.own", "DELETE", "/expenses/" + own[role].id);
        await call(role, "delete.own-again", "DELETE", "/expenses/" + own[role].id);
        await call(role, "read.gone", "GET", "/expenses/" + own[role].id);
    }
}

/** The smallest PDF with one empty page, as base64. */
function smallPdf() {
    const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>"], places = [];
    let text = "%PDF-1.4\n";
    for (const [i, object] of objects.entries()) {
        places.push(String(text.length).padStart(10, "0") + " 00000 n \n");
        text += (i + 1) + " 0 obj\n" + object + "\nendobj\n";
    }
    return Buffer.from(text + "xref\n0 4\n0000000000 65535 f \n" + places.join("") + "trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n" + text.length + "\n%%EOF\n").toString("base64");
}

/** Receipts: an expense with a file for each role, who downloads whose file, another file in its place, and no file. */
async function receipts({ call, make, claim, name, users }) {
    const png = { name: "zz-receipt.png", type: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" };
    const pdf = { name: "zz-receipt.pdf", type: "application/pdf", base64: smallPdf() }, fileOf = (role) => (role === "member" ? pdf : png);
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const category = await make("category", "owner", "category", { name: name("category") }), own = {};
    const spent = (role, more) => ({ amount: 10, date: "2016-07-12T00:00:00Z", notes: name("receipt-" + role), userId: users[role], categoryId: category.id, projectId: project.id, billable: false, ...more });
    for (const role of ALL_ROLES) own[role] = await make("expense", role, "create", spent(role, { file: fileOf(role) }));
    const bare = await make("expense", "member", "create.without-file", spent("member"));
    /** `download` of the row says what came instead of JSON, and whether it is the file that was sent. */
    const download = async (role, label, { id, fileId }, file) => {
        const { status, bytes, headers, row } = await call(role, "download." + label, "GET", "/expenses/" + id + "/files/" + fileId, { keep: () => null });
        if (status === 200) row.download = { contentType: headers.get("content-type"), contentDisposition: headers.get("content-disposition"), bytes: bytes.length, startsWith: bytes.subarray(0, 8).toString("hex"), sent: file && Buffer.from(file.base64, "base64").length, sameAsSent: file !== undefined && bytes.equals(Buffer.from(file.base64, "base64")) };
    };
    for (const role of ALL_ROLES) {
        for (const who of ALL_ROLES) await download(role, "of-" + who, own[who], fileOf(who));
        await download(role, "never-file", { id: own[role].id, fileId: UNKNOWN });
        await download(role, "file-of-another-expense", { id: own[role].id, fileId: own[role === "owner" ? "member" : "owner"].fileId });
        await download(role, "never-expense", { id: UNKNOWN, fileId: own[role].fileId });
    }
    await download("member", "expense-without-file", { id: bare.id, fileId: UNKNOWN });
    // Files that are not what their type says, and a type that is no receipt.
    for (const [label, file] of Object.entries({ "broken-pdf": { ...pdf, base64: Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64") }, "broken-png": { ...png, base64: Buffer.from("zz-no-image").toString("base64") }, text: { name: "zz-receipt.txt", type: "text/plain", base64: Buffer.from("zz-text").toString("base64") }, empty: { ...png, base64: "" } })) {
        const { data } = await call("owner", "create." + label, "POST", "/expenses", { body: spent("owner", { file }) });
        if (!data?.id) continue;
        claim("expense", data.id);
        if (data.fileId) await download("owner", label, data, file);
    }
    const change = async (label, id, more) => {
        const { data } = await call("member", label, "PUT", "/expenses/" + id, { body: { ...spent("member", more), changeFields: "FILE" } });
        await call("member", label + ".read", "GET", "/expenses/" + id);
        return data;
    };
    const replaced = await change("replace-file", own.member.id, { file: png });
    if (replaced?.fileId) await download("member", "replace-file.new", { id: own.member.id, fileId: replaced.fileId }, png);
    await download("member", "replace-file.old", own.member, pdf);
    const added = await change("add-file", bare.id, { file: pdf });
    if (added?.fileId) await download("owner", "add-file.new", { id: bare.id, fileId: added.fileId }, pdf);
    await change("no-file", bare.id);
    if (added?.fileId) await download("owner", "no-file.old", { id: bare.id, fileId: added.fileId }, pdf);
    await call("member", "delete", "DELETE", "/expenses/" + bare.id);
    if (added?.fileId) await download("owner", "after-delete", { id: bare.id, fileId: added.fileId }, pdf);
}

/** What an invoice shows after the entry and the expense on it are changed, and then deleted. */
async function invoicedRecords({ call, make, name, users }) {
    const client = await make("client", "owner", "client", { name: name("client") }), category = await make("category", "owner", "category", { name: name("category") });
    const project = await make("project", "owner", "project", { name: name("project"), clientId: client.id, isPublic: true, billable: true, hourlyRate: { amount: 5000, since: "2016-01-01T00:00:00Z" } });
    const work = (text, more) => ({ ...span("2016-06-14T08:00:00Z", 2 * HOURS), projectId: project.id, description: name(text), billable: true, ...more });
    const spent = (text, more) => ({ amount: 20, date: "2016-06-14T00:00:00Z", notes: name(text), userId: users.owner, categoryId: category.id, projectId: project.id, billable: true, ...more });
    const entry = await make("entry", "owner", "entry", work("work")), expense = await make("expense", "owner", "expense", spent("spent"));
    const invoice = await make("invoice", "owner", "invoice", { clientId: client.id, currency: "USD", number: name("invoice"), issuedDate: "2016-06-30T00:00:00Z", dueDate: "2016-07-30T00:00:00Z" }), at = "/invoices/" + invoice.id;
    const steps = [
        ["import", "POST", at + "/items/import", { from: "2016-06-14T00:00:00Z", to: "2016-06-14T23:59:59Z", importExpenses: true, roundTimeEntryDuration: false, projectFilter: oneOf(project.id), timeEntryGroupType: "DETAILED",
            timeEntryFieldsForDetailedGroup: ["DESCRIPTION"], expensesGroupType: "DETAILED", expenseFieldsForDetailedGroup: ["NOTE"] }],
        ["expense.notes", "PUT", "/expenses/" + expense.id, { ...spent("spent-b"), changeFields: "NOTES" }], ["expense.amount", "PUT", "/expenses/" + expense.id, { ...spent("spent-b", { amount: 35 }), changeFields: "AMOUNT" }],
        ["expense.delete", "DELETE", "/expenses/" + expense.id], ["entry.description", "PUT", "/time-entries/" + entry.id, work("work-b")],
        ["entry.duration", "PUT", "/time-entries/" + entry.id, work("work-b", span("2016-06-14T08:00:00Z", 3 * HOURS))], ["entry.delete", "DELETE", "/time-entries/" + entry.id],
    ];
    for (const [label, method, tail, body] of steps) {
        await call("owner", label, method, tail, { body });
        await call("owner", label + ".invoice", "GET", at);
        await call("owner", label + ".entry", "GET", "/time-entries/" + entry.id);
        await call("owner", label + ".expense", "GET", "/expenses/" + expense.id);
    }
}

/**
 * Whether the list of updated records shows an entry that was only marked as invoiced, or unmarked. A second entry is changed in
 * the same period: when the list shows that one, it is up to date.
 */
async function invoicedChanges({ call, make, until, quiet, name, users }) {
    await emptyRange(quiet, "2018-06-04", 7, [users.owner]);
    const project = await make("project", "owner", "project", { name: name("marked"), isPublic: true, billable: true });
    const body = (text) => ({ ...span("2018-06-05T08:00:00Z", HOURS), projectId: project.id, description: name(text), billable: true });
    const marked = await make("entry", "owner", "create.marked", body("marked")), changed = await make("entry", "owner", "create.changed", body("changed"));
    for (const invoiced of [true, false]) {
        const label = invoiced ? "mark" : "unmark";
        await pause(2_500); // The list leaves a record out when the period also holds its creation.
        const start = nowPlus(0), query = () => ({ type: "TIME_ENTRY", start, end: nowPlus(60_000), limit: "200" });
        await pause(1_500);
        await call("owner", label, "PATCH", "/time-entries/invoiced", { body: { timeEntryIds: [marked.id], invoiced } });
        const { receivedMs } = await call("owner", label + ".change-the-other", "PUT", "/time-entries/" + changed.id, { body: body("changed-" + label) });
        await until("owner", label + ".updated", "GET", "/entities/updated", { query }, (list) => JSON.stringify(list).includes(changed.id), { sinceMs: receivedMs, forMs: 90_000, everyMs: 500 });
        await pause(10_000);
        await call("owner", label + ".updated-10-seconds-later", "GET", "/entities/updated", { query: query() });
        await call("owner", label + ".entry", "GET", "/time-entries/" + marked.id);
    }
}

/** An import of a project's entries and expenses into an invoice, one line for each. */
const importOf = (project, from, to) => ({ from: from + "T00:00:00Z", to: to + "T23:59:59Z", importExpenses: true, roundTimeEntryDuration: false, projectFilter: oneOf(project.id), timeEntryGroupType: "DETAILED",
    timeEntryFieldsForDetailedGroup: ["DESCRIPTION"], expensesGroupType: "DETAILED", expenseFieldsForDetailedGroup: ["NOTE"] });

/** Requests about an entry that an invoice holds: a copy, the same values once more, the mark of an invoiced entry, another project, and a delete in a list. */
async function invoicedEntry({ call, make, claim, name, users }) {
    const client = await make("client", "owner", "client", { name: name("client") }), project = await make("project", "owner", "project", { name: name("project"), clientId: client.id, isPublic: true, billable: true, hourlyRate: { amount: 5000, since: "2016-01-01T00:00:00Z" } });
    const other = await make("project", "owner", "project.other", { name: name("other"), isPublic: true, billable: true }), body = { ...span("2016-06-28T08:00:00Z", HOURS), projectId: project.id, description: name("work"), billable: true };
    const entry = await make("entry", "owner", "entry", body), invoice = await make("invoice", "owner", "invoice", { clientId: client.id, currency: "USD", number: name("invoice"), issuedDate: "2016-06-30T00:00:00Z", dueDate: "2016-07-30T00:00:00Z" });
    const at = "/invoices/" + invoice.id, many = "/user/" + users.owner + "/time-entries", one = "/time-entries/" + entry.id;
    const step = async (label, method, tail, options) => {
        const { data } = await call("owner", label, method, tail, options);
        await call("owner", label + ".invoice", "GET", at);
        await call("owner", label + ".entry", "GET", one);
        return data;
    };
    await step("import", "POST", at + "/items/import", { body: importOf(project, "2016-06-28", "2016-06-28") });
    const copy = await step("copy", "POST", many + "/" + entry.id + "/duplicate");
    if (copy?.id) {
        claim("entry", copy.id, copy.description);
        await step("copy.delete", "DELETE", "/time-entries/" + copy.id);
    }
    await step("same-values", "PUT", many, { body: [{ id: entry.id, ...body }] });
    for (const invoiced of [true, false]) await step("invoiced-" + invoiced, "PATCH", "/time-entries/invoiced", { body: { timeEntryIds: [entry.id], invoiced } });
    await step("import-after-the-mark", "POST", at + "/items/import", { body: importOf(project, "2016-06-28", "2016-06-28") });
    await step("other-project", "PUT", one, { body: { ...body, projectId: other.id } });
    await step("not-billable", "PUT", one, { body: { ...body, billable: false } });
    await step("import-again", "POST", at + "/items/import", { body: importOf(project, "2016-06-28", "2016-06-28") });
    await step("delete-in-a-list", "DELETE", many, { query: { "time-entry-ids": entry.id } });
}

/** An invoice with two imported entries and two imported expenses, while one after the other is deleted. */
async function importedExpenses({ call, make, name, users }) {
    const client = await make("client", "owner", "client", { name: name("client") }), category = await make("category", "owner", "category", { name: name("category") });
    const project = await make("project", "owner", "project", { name: name("project"), clientId: client.id, isPublic: true, billable: true, hourlyRate: { amount: 5000, since: "2016-01-01T00:00:00Z" } });
    const parts = [];
    for (const [kind, text] of [["expense", "first"], ["expense", "second"], ["entry", "first"], ["entry", "second"]]) {
        const body = kind === "entry" ? { ...span(text === "first" ? "2016-06-21T08:00:00Z" : "2016-06-22T08:00:00Z", HOURS), description: name(text) } : { amount: 20, date: "2016-06-21T00:00:00Z", notes: name(text), userId: users.owner, categoryId: category.id };
        parts.push([kind + "." + text, (kind === "entry" ? "/time-entries/" : "/expenses/") + (await make(kind, "owner", kind + "." + text, { ...body, projectId: project.id, billable: true })).id]);
    }
    const invoice = await make("invoice", "owner", "invoice", { clientId: client.id, currency: "USD", number: name("invoice"), issuedDate: "2016-06-30T00:00:00Z", dueDate: "2016-07-30T00:00:00Z" }), at = "/invoices/" + invoice.id;
    await call("owner", "import", "POST", at + "/items/import", { body: importOf(project, "2016-06-20", "2016-06-26") });
    await call("owner", "import.invoice", "GET", at);
    for (const [label, tail] of parts) {
        await call("owner", label + ".delete", "DELETE", tail);
        await call("owner", label + ".delete.invoice", "GET", at);
    }
}

/**
 * What a new rate inside one project does to entries that exist already: the rate of the project and of one member of it, for billing and for cost, with
 * and without a moment from which it holds, and taken away again. The rate of a task is refused while the workspace has the rates of tasks switched off. The entries lie in 2015, around the last midnight in UTC and in 2033. Two of
 * them are marked as invoiced, and one is not billable. After each change both lists show every entry; at four points each entry is read by ID and two
 * reports show the amounts. New entries between the changes show which rate they start with. No rate outside the project changes.
 */
async function ratesOnEntries({ call, make, quiet, name, users, undo }) {
    const early = "2015-11-16", late = "2015-11-18", between = "2015-11-17T00:00:00Z", before = "2015-11-01T00:00:00Z", future = "2033-06-01";
    const midnight = Date.parse(new Date().toISOString().slice(0, 10)), around = (minutes) => iso(midnight + minutes * 60_000);
    await emptyRange(quiet, early, 5, [users.owner, users.member]);
    const shape = { name: name("project"), isPublic: true, billable: true }, project = await make("project", "owner", "project", shape), path = "/projects/" + project.id;
    await call("owner", "project.add-member", "POST", path + "/memberships", { body: { userIds: [users.member], remove: false } });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: path + "/tasks" }), entries = {};
    const work = (label, start, more) => ({ ...span(start, 600), projectId: project.id, description: name(label), billable: true, ...more });
    const entry = async (role, label, start, more) => { entries[label] = await make("entry", role, "entry." + label, work(label, start, more)); };
    await entry("member", "early", early + "T08:00:00Z");
    await entry("member", "early-afternoon", early + "T14:00:00Z");
    await entry("member", "early-evening", early + "T18:00:00Z");
    await entry("member", "over-the-moment", early + "T23:55:00Z");
    await entry("member", "late", late + "T08:00:00Z");
    await entry("member", "late-invoiced", late + "T10:00:00Z");
    await entry("member", "late-not-billable", late + "T12:00:00Z", { billable: false });
    await entry("member", "late-with-task", late + "T14:00:00Z", { taskId: task.id });
    await entry("owner", "late-of-owner", late + "T08:00:00Z");
    // Midnight in UTC, the zone of the member, is one hour later than midnight in the zone of the owner.
    await entry("member", "before-midnight", around(-30));
    await entry("owner", "before-midnight-of-owner", around(-30));
    await entry("member", "at-midnight", around(0));
    await entry("member", "future", future + "T08:00:00Z");
    await entry("member", "future-invoiced", future + "T10:00:00Z");
    await entry("member", "future-with-task", future + "T12:00:00Z", { taskId: task.id });
    const timeEntryIds = [entries["late-invoiced"].id, entries["future-invoiced"].id], mark = (label, invoiced) => call("owner", label, "PATCH", "/time-entries/invoiced", { body: { timeEntryIds, invoiced } });
    undo.push(() => quiet("owner", "PATCH", "/time-entries/invoiced", { body: { timeEntryIds, invoiced: false } }));

    const range = { dateRangeStart: early + "T00:00:00.000Z", dateRangeEnd: future + "T23:59:59.999Z", users: oneOf(users.owner, users.member), projects: oneOf(project.id), amounts: ["EARNED", "COST", "PROFIT"] };
    const lists = async (label) => {
        for (const role of ["member", "owner"]) await call("owner", label + ".list-of-" + role, "GET", "/user/" + users[role] + "/time-entries", { query: { ...PAGE, project: project.id } });
    };
    const everything = async (label) => {
        for (const [each, { id }] of Object.entries(entries)) await call("owner", label + ".get." + each, "GET", "/time-entries/" + id);
        await lists(label);
        await call("owner", label + ".detailed", "POST", "/reports/detailed", { body: { ...range, detailedFilter: { page: 1, pageSize: 50 } }, all: true });
        await call("owner", label + ".summary", "POST", "/reports/summary", { body: { ...range, summaryFilter: { groups: ["USER", "TIMEENTRY"] } }, all: true });
    };
    const ofProject = (label, hourlyRate, costRate) => call("owner", label + ".change", "PUT", path, { body: { ...shape, hourlyRate, costRate } });
    const ofMember = (label, kind, body) => call("owner", label + ".change", "PUT", path + "/users/" + users.member + "/" + kind + "-rate", { body });
    const ofTask = (label, kind, body) => call("owner", label + ".change", "PUT", path + "/tasks/" + task.id + "/" + kind + "-rate", { body });
    const added = async (label, start) => {
        const { id } = await make("entry", "member", label, work(label, start));
        await call("owner", label + ".get", "GET", "/time-entries/" + id);
    };
    const update = async (label, id, body) => {
        await call("owner", label, "PUT", "/time-entries/" + id, { body });
        await call("owner", label + ".get", "GET", "/time-entries/" + id);
    };

    await mark("invoiced", true);
    await everything("no-rate");
    await ofProject("project-hourly", { amount: 1000 });
    await lists("project-hourly");
    await ofProject("project-cost", { amount: 1000 }, { amount: 600 });
    await lists("project-cost");
    await added("new-after-project-cost", early + "T15:00:00Z");
    await update("updated", entries["late-of-owner"].id, work("updated", late + "T08:00:00Z"));
    await ofProject("project-hourly-since", { amount: 1500, since: between }, { amount: 600 });
    await lists("project-hourly-since");
    await ofProject("project-cost-since", { amount: 1500 }, { amount: 650, since: between });
    await everything("project-cost-since");

    await ofMember("member-hourly", "hourly", { amount: 2000 });
    await lists("member-hourly");
    await ofMember("member-cost", "cost", { amount: 700 });
    await lists("member-cost");
    await ofMember("member-hourly-since", "hourly", { amount: 3000, since: between });
    await lists("member-hourly-since");
    await ofMember("member-cost-since", "cost", { amount: 900, since: between });
    await everything("member-cost-since");
    await added("new-early", early + "T16:00:00Z");
    await added("new-late", late + "T16:00:00Z");
    // Exactly the start of one entry.
    await ofMember("member-hourly-since-a-start", "hourly", { amount: 3500, since: early + "T14:00:00Z" });
    await lists("member-hourly-since-a-start");
    await ofMember("member-hourly-since-the-future", "hourly", { amount: 4000, since: future + "T09:00:00Z" });
    await lists("member-hourly-since-the-future");
    await added("new-before-the-future", late + "T17:00:00Z");
    await ofProject("project-under-member", { amount: 1700, since: before }, { amount: 850, since: before });
    await lists("project-under-member");

    await ofTask("task-hourly", "hourly", { amount: 5000 });
    await lists("task-hourly");
    await ofTask("task-hourly-since", "hourly", { amount: 5500, since: between });
    await lists("task-hourly-since");
    await ofTask("task-cost-since", "cost", { amount: 990, since: between });
    await lists("task-cost-since");

    await call("owner", "member-none.change", "PATCH", path + "/memberships", { body: { memberships: [{ userId: users.owner }, { userId: users.member, hourlyRate: null, costRate: null }] } });
    await lists("member-none");
    await added("new-after-member-none", late + "T18:00:00Z");
    await ofProject("project-none", null, null);
    await lists("project-none");
    await added("new-after-project-none", late + "T19:00:00Z");
    await mark("not-invoiced.change", false);
    await lists("not-invoiced");
    await update("made-billable", entries["late-not-billable"].id, work("late-not-billable", late + "T12:00:00Z"));
    await ofProject("project-again", { amount: 1800, since: before }, { amount: 880, since: before });
    await everything("project-again");
}

/**
 * Which updates give an entry the rate that its project has now. Each change has an entry of its own from before the new rate. Then cases about the rate of
 * a member: an older own rate, a rate in the list of members, and a rate of 0. No rate outside the two projects changes.
 */
async function ratesAfterUpdates({ call, make, claim, quiet, name, users }) {
    const day = "2015-11-23", next = "2015-11-24", before = "2015-11-01T00:00:00Z", at = (clock, date = day) => date + "T" + clock + "Z", entries = "/time-entries", own = "/user/" + users.owner + entries;
    await emptyRange(quiet, day, 5, [users.owner, users.member]);
    await noTimers(quiet, users);
    const shape = (label) => ({ name: name(label), isPublic: true, billable: true });
    const project = await make("project", "owner", "project", { ...shape("project"), hourlyRate: { amount: 1000 }, costRate: { amount: 600 } }), other = await make("project", "owner", "other", { ...shape("other"), hourlyRate: { amount: 3000 }, costRate: { amount: 1300 } });
    const task = await make("task", "owner", "task", { name: name("task") }, { tail: "/projects/" + project.id + "/tasks" }), tag = await make("tag", "owner", "tag", { name: name("tag") });
    const work = (label, more) => ({ start: at("08:00:00"), end: at("09:00:00"), projectId: project.id, description: name(label), billable: true, ...more });
    const get = (label, id) => call("owner", label + ".get", "GET", entries + "/" + id);
    const changes = {
        description: { description: name("changed") }, "start-same-day": { start: at("08:10:00") }, "start-other-day": { start: at("08:00:00", next), end: at("09:00:00", next) }, end: { end: at("09:30:00") }, "to-the-future": { start: "2033-06-01T08:00:00Z", end: "2033-06-01T09:00:00Z" },
        tag: { tagIds: [tag.id] }, task: { taskId: task.id }, "not-billable": { billable: false }, project: { projectId: other.id },
    };
    const made = {};
    for (const label of [...Object.keys(changes), "bulk-description", "bulk-start", "duplicated"]) made[label] = (await make("entry", "owner", "before." + label, work(label))).id;
    const { data: timer } = await call("owner", "timer.start", "POST", entries, { body: { start: nowPlus(-60_000), projectId: project.id, description: name("timer"), billable: true } });
    claim("entry", timer.id);
    await call("owner", "new-rate", "PUT", "/projects/" + project.id, { body: { ...shape("project"), hourlyRate: { amount: 2000 }, costRate: { amount: 900 } } });
    await get("timer.running", timer.id);
    for (const [label, change] of Object.entries(changes)) {
        await call("owner", "update." + label, "PUT", entries + "/" + made[label], { body: work(label, change) });
        await get("update." + label, made[label]);
    }
    for (const [label, change] of [["not-billable", {}], ["project", {}], ["description", { start: at("08:20:00"), end: at("09:20:00") }]]) {
        await call("owner", "update-back." + label, "PUT", entries + "/" + made[label], { body: work(label, change) });
        await get("update-back." + label, made[label]);
    }
    await call("owner", "bulk-update", "PUT", own, { body: [{ id: made["bulk-description"], ...work("bulk-changed") }, { id: made["bulk-start"], ...work("bulk-start", { start: at("08:10:00") }) }] });
    for (const label of ["bulk-description", "bulk-start"]) await get(label, made[label]);
    const { data: copy } = await call("owner", "duplicate", "POST", own + "/" + made.duplicated + "/duplicate");
    if (copy?.id) {
        claim("entry", copy.id);
        await get("duplicate", copy.id);
    }
    await call("owner", "timer.stop", "PATCH", own, { body: { end: nowPlus(0) } });
    await get("timer.stopped", timer.id);

    const second = await make("project", "owner", "second", { ...shape("second"), hourlyRate: { amount: 1000 }, costRate: { amount: 600 } }), path = "/projects/" + second.id;
    await call("owner", "second.add-member", "POST", path + "/memberships", { body: { userIds: [users.member], remove: false } });
    const show = (label) => call("owner", label + ".list", "GET", "/user/" + users.member + entries, { query: { ...PAGE, project: second.id } });
    const add = (label, clock) => make("entry", "member", label, { ...span(at(clock, next), 600), projectId: second.id, description: name(label), billable: true });
    const step = async (label, method, tail, body) => {
        await call("owner", label, method, path + tail, { body });
        await show(label);
    };
    const members = (more) => ({ memberships: [{ userId: users.owner }, { userId: users.member, ...more }] }), rates = (hourly, cost) => ({ ...shape("second"), hourlyRate: { amount: hourly, since: before }, costRate: { amount: cost, since: before } });
    await add("under-project", "08:00:00");
    await step("member-2000", "PUT", "/users/" + users.member + "/hourly-rate", { amount: 2000 });
    await add("under-2000", "09:00:00");
    await step("member-2500", "PUT", "/users/" + users.member + "/hourly-rate", { amount: 2500 });
    await step("project-with-since", "PUT", "", rates(1700, 800));
    await step("list-of-members", "PATCH", "/memberships", members({ hourlyRate: { amount: 2600 } }));
    await step("list-of-members-with-since", "PATCH", "/memberships", members({ hourlyRate: { amount: 2700, since: before } }));
    await step("member-without-rate", "PATCH", "/memberships", members({ hourlyRate: null, costRate: null }));
    await add("under-project-again", "10:00:00");
    await step("project-with-since-again", "PUT", "", rates(1800, 850));
    await step("project-zero", "PUT", "", rates(0, 0));
    await add("under-zero", "11:00:00");
    await show("new-under-zero");
}

export const topics = {
    "rates-after-updates": { description: "Which updates give an entry the rate that its project has now: another description, start, end, day, tag, task, billable flag or project, in one update and in the update of a list, a duplicate, and a timer that runs while the rate changes. Then an older own rate of a member, a rate in the list of members with and without a moment from which it holds, and a rate of 0.",
        run: ratesAfterUpdates },
    "rates-on-entries": { description: "What a new rate inside one project does to entries that exist already: the billing rate and the cost rate of the project and of one member of it, with and without a moment from which it holds, and taken away again. The entries lie in 2015, around the last midnight in UTC and in 2033; two are marked as invoiced until near the end, and one is not billable at first. Reads by ID, in the lists, and in a detailed and a summary report. Also an update without a new rate, the rate of new entries between the changes, and the rate of a task, which is refused while the workspace has the rates of tasks switched off.",
        run: ratesOnEntries },
    "invoice-entry-writes": { description: "An entry on an invoice: a copy, the same values once more, the mark of an invoiced entry, another project, and a delete in a list, each with the invoice and the entry after it.", run: invoicedEntry },
    "imported-expenses": { description: "An invoice with two imported entries and two imported expenses, read after each of the four is deleted.", run: importedExpenses },
    "expense-receipts": { description: "Receipts of expenses: a file for each role, who downloads whose file, unknown files and expenses, another file in the place of the first one, and an update without a file.", run: receipts },
    "invoiced-changes": { description: "Whether the list of updated records shows a time entry that was only marked as invoiced, and one that was unmarked. A second entry, changed in the same period, shows that the list is up to date.", run: invoicedChanges },
    "invoiced-records": { description: "An invoice with an imported entry and an imported expense, after each change of the two and after their deletion.", run: invoicedRecords },
    "invoice-parts": { description: "An admin's invoice with its lines, payments and imported time, the same requests as every other role, and the invoice settings written back as they are.", run: invoiceParts },
    "expense-writes": { description: "Expense categories changed by an admin, and expenses of each role: what an update without a field does, and what is refused.", run: expenseWrites },
};
