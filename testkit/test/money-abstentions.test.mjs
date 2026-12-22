// The edges of the operations with money. The first table holds older recordings that the money recordings do not repeat.
// The others hold requests that no recording answers: the twin must say so with a 501 that names the reason.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { matchRoute } from "../emulator-admission.mjs";
import { createClockifyEmulator } from "../emulator.mjs";

const recorded = file => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + file, import.meta.url), "utf8"));
const ids = { invoice: "6".repeat(24), other: "7".repeat(24), user: "4".repeat(24), manager: "5".repeat(24), project: "a1".repeat(12), task: "a2".repeat(12),
    category: "a3".repeat(12), entry: "a4".repeat(12), expense: "a5".repeat(12), unknown: "9".repeat(24) };
const { userId, state: { clients: [{ id: clientId }] } } = createClockifyEmulator();
const dates = { issuedDate: "2026-12-16T00:00:00Z", dueDate: "2099-12-31T00:00:00Z" };
const header = { clientId, currency: "USD", number: "A-1", ...dates };
const invoice = { ...header, id: ids.invoice, userId };

const twin = (seed = {}, options = {}) => createClockifyEmulator({ rateLimit: false, seed, ...options });
async function send(local, actor, method, path, body) {
    const response = await actor.fetch("/workspaces/" + local.workspaceId + path, { method,
        ...(body !== undefined && { body: body instanceof globalThis.FormData ? body : JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, body: /json/.test(response.headers.get("Content-Type")) && text ? JSON.parse(text) : text };
}
function form(fields) {
    const data = new globalThis.FormData();
    for (const [key, value] of Object.entries(fields)) for (const item of [value].flat()) data.append(key, item);
    return data;
}
/** The parameter that a refusal of the twin names. */
async function parameter(local, actor, ...request) {
    const { status, body } = await send(local, actor, ...request);
    assert.equal(status, 501, JSON.stringify([request, body]));
    return body.parameter;
}

const settingsPath = "/invoices/settings", item = "/invoices/" + ids.invoice;

test("the settings take back the body of a read, and refuse the callers that Clockify refuses", async () => {
    const files = { owner: "repeats-finance.json", admin: "repeats-admin-finance.json", team_manager: "repeats-team-manager-finance.json",
        project_manager: "repeats-project-manager-finance.json", member: "repeats-member-finance.json" };
    const roles = { admin: "WORKSPACE_ADMIN", team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER" };
    let compared = 0;
    for (const [role, file] of Object.entries(files)) {
        const local = twin({ users: [{ id: ids.user, name: "Caller", status: "ACTIVE", roles: roles[role] ? [{ role: roles[role] }] : [] }] });
        const actor = role === "owner" ? local : local.asUser(ids.user, { settings: local.settings });
        const { body: before } = await send(local, local, "GET", settingsPath);
        for (const row of recorded(file).rows.filter(({ method, path }) => method === "PUT" && path.endsWith(settingsPath))) {
            const { labels, exportFields, defaults } = row.request.body;
            // The recorded body, with the IDs that the twin has for the company and the item types.
            const own = Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, /Id$/.test(key) ? before.defaults[key] : value]));
            const got = await send(local, actor, "PUT", settingsPath, { labels, exportFields, defaults: own });
            assert.equal(got.status, row.status, file);
            if (row.response) assert.deepEqual(got.body, row.response);
            compared += 1;
        }
        assert.deepEqual((await send(local, local, "GET", settingsPath)).body, before);
    }
    assert.equal(compared, 10);
});

test("a category list with an empty archived filter holds active and archived categories", async () => {
    // The list of repeats-finance.json#/rows/22 still holds the archived category: the hash of an empty list is another one (row 26).
    const { rows } = recorded("repeats-finance.json");
    assert.notEqual(rows[22].response.hash, rows[26].response.hash);
    const local = twin({ expenseCategories: [] }), list = "/expenses/categories?page-size=200&archived=";
    local.state.expenseCategories = [];
    const names = async () => (await send(local, local, "GET", list)).body.categories.map(({ name, archived }) => [name, archived]);
    let id;
    for (const [index, row] of rows.slice(0, 29).entries()) {
        const { action } = matchRoute({ method: row.method, path: row.request.path });
        if (!action.startsWith("expenseCategories.")) continue;
        const query = new URLSearchParams(row.request.query).toString();
        const path = row.request.path.replace(/^\/workspaces\/[^/]+/, "").replace(/categories\/[^/]+/, "categories/" + id) + (query && "?" + query);
        const got = await send(local, local, row.method, path, row.request.body);
        assert.equal(got.status, row.status, "repeats-finance.json#/rows/" + index);
        if (row.response?.count !== undefined) assert.equal(got.body.count, row.response.count);
        id ??= got.body.id;
        if (index === 22) assert.deepEqual(await names(), [[rows[4].request.body.name, true]]);
    }
    assert.deepEqual(await names(), []);
    // A name in another letter case is another name (input-limits.json#/rows/112).
    for (const [name, status] of [["Hotels", 201], ["HOTELS", 201], ["Hotels", 400]]) assert.equal((await send(local, local, "POST", "/expenses/categories", { name })).status, status);
});

test("a value of a type that no recording has is not answered", async () => {
    const local = twin({ invoices: [invoice] }), read = (await send(local, local, "GET", settingsPath)).body;
    const { totalAmount, ...labels } = read.labels, { taxPercent, tax2Percent, subject, notes, taxType, dueDays, companyId, itemTypeId } = read.defaults;
    const settings = (defaults, exportFields) => ({ labels: { totalAmountDue: totalAmount, ...labels }, exportFields: { ...read.exportFields, ...exportFields },
        defaults: { taxPercent, tax2Percent, subject, notes, taxType, dueDays, companyId, itemTypeId, ...defaults } });
    assert.equal((await send(local, local, "PUT", settingsPath, settings())).status, 200);
    const line = { description: "Work", itemType: "Service", quantity: 100, unitPrice: 100, applyTaxes: "NONE" };
    const payment = { amount: 1, paymentDate: dates.issuedDate };
    const range = { from: "2099-01-01T00:00:00Z", to: "2099-01-02T00:00:00Z", importExpenses: false, projectFilter: { contains: "CONTAINS", ids: [] }, timeEntryGroupType: "DETAILED" };
    const expense = { amount: "1", billable: "false", userId, categoryId: local.state.expenseCategories[0].id, date: "2026-12-16T00:00:00Z" };
    const filter = "/invoices/info", categories = "/expenses/categories";
    const cases = [
        ...[["taxType", "FLAT"], ["taxType", "NONE"], ["companyId", ids.unknown], ["itemTypeId", "nope"], ["dueDays", "soon"], ["dueDays", 1.5], ["taxPercent", "5"], ["colour", "red"], ["tax", 5]]
            .map(([key, value]) => ["PUT", settingsPath, settings({ [key]: value }), "body.defaults." + key]),
        ["PUT", settingsPath, settings({}, { quantity: "no" }), "body.exportFields.quantity"],
        ["PUT", settingsPath, settings({}, { rtl: undefined }), "body.exportFields.rtl"],
        ["PUT", settingsPath, { ...settings(), labels: { ...labels, totalAmountDue: totalAmount, footer: "x" } }, "body.labels.footer"],
        ["PUT", settingsPath, { ...settings(), labels: { ...labels, totalAmount: "Total" } }, "body.labels.totalAmount"],
        ["PUT", settingsPath, { ...settings(), labels: { ...labels, totalAmount, totalAmountDue: "Total" } }, "body.labels.totalAmountDue"],
        ["PUT", settingsPath, { ...settings(), labels }, "body.labels.totalAmountDue"],
        ["PUT", settingsPath, { ...settings(), exportFields: undefined }, "body"],
        ...[["statuses", "SENT"], ["invoiceNumber", 7], ["strictSearch", "true"], ["exactAmount", "0"], ["greaterThanBalance", "1"], ["issueDate", 5], ["clients", "x"], ["page", "1"], ["colour", "red"]]
            .map(([key, value]) => ["POST", filter, { page: 1, pageSize: 5, [key]: value }, "body." + key]),
        ["POST", filter, { issueDate: { "issue-date-end": dates.dueDate } }, "body.issueDate"],
        ["POST", filter, { issueDate: { start: dates.dueDate } }, "body.issueDate.start"],
        ["POST", filter, { clients: { contains: "CONTAINS_ONLY", ids: [clientId], status: "ALL" } }, "body.clients.contains"],
        ["GET", "/invoices?sort-column=ID&sort-column=ID", undefined, "query.sort-column"],
        ["GET", categories + "?name=a&name=b", undefined, "query.name"],
        ["POST", "/invoices", { ...header, number: 5 }, "body.number"], ["POST", "/invoices", { ...header, currency: 5 }, "body.currency"],
        ["PUT", item, { ...header, note: 5 }, "body.note"], ["PUT", item, { ...header, clientId: null }, "body.clientId"],
        // 8.2 * 100 has no exact value in binary. No recording shows the digits that Clockify gives.
        ["PUT", item, { ...header, discountPercent: 8.2 }, "body.discountPercent"], ["PUT", item, { ...header, taxPercent: "5" }, "body.taxPercent"],
        ...["1.5", "", " 100 ", "+5", "NaN"].flatMap(value => [["POST", item + "/items", { ...line, quantity: value }, "body.quantity"], ["POST", item + "/payments", { ...payment, amount: value }, "body.amount"]]),
        ["POST", item + "/items", { ...line, description: 5 }, "body.description"], ["POST", item + "/payments", { ...payment, note: 5 }, "body.note"],
        ["PATCH", item + "/status", { invoiceStatus: 5 }, "body.invoiceStatus"],
        ["POST", item + "/items/import", { ...range, roundTimeEntryDuration: "false" }, "body.roundTimeEntryDuration"],
        ["POST", item + "/items/import", { ...range, importExpenses: "false" }, "body.importExpenses"],
        ["POST", item + "/items/import", { ...range, timeEntryFieldsForDetailedGroup: "DATE" }, "body.timeEntryFieldsForDetailedGroup"],
        ["POST", item + "/items/import", { ...range, expenseFieldsForDetailedGroup: "NOTE" }, "body.expenseFieldsForDetailedGroup"],
        ["POST", item + "/items/import", { ...range, currency: "USD" }, "body.currency"],
        ...[["name", 5], ["unit", 5], ["hasUnitPrice", "yes"], ["priceInCents", "75"]].map(([key, value]) => ["POST", categories, { name: "Meals", [key]: value }, "body." + key]),
        ["PATCH", categories + "/" + expense.categoryId + "/status", { archived: "true" }, "body.archived"], ["PATCH", categories + "/" + expense.categoryId + "/status", { archived: 1 }, "body.archived"],
        ...["NaN", "5d", "1e3", " 5 ", "1e400", "9".repeat(400)].map(amount => ["POST", "/expenses", form({ ...expense, amount }), "body.amount"]),
        ...["yes", "1", "TRUE"].map(billable => ["POST", "/expenses", form({ ...expense, billable }), "body.billable"]),
    ];
    const state = structuredClone({ invoices: local.state.invoices, expenses: local.state.expenses, categories: local.state.expenseCategories });
    for (const [method, path, body, expected] of cases) assert.equal(await parameter(local, local, method, path, body), expected, method + " " + path + " " + JSON.stringify(body));
    assert.deepEqual({ invoices: local.state.invoices, expenses: local.state.expenses, categories: local.state.expenseCategories }, state);
    // The forms that a recording has: money-items.json#/rows/22 to 24, money-expenses.json#/rows/16 and 17.
    assert.equal((await send(local, local, "POST", item + "/items", { ...line, quantity: "100" })).status, 200);
    assert.equal((await send(local, local, "POST", item + "/items", { ...line, quantity: "abc" })).status, 400);
    assert.equal((await send(local, local, "POST", "/expenses", form({ ...expense, amount: "-12.345" }))).status, 201);
    assert.equal((await send(local, local, "POST", "/expenses", form({ ...expense, amount: "abc" }))).status, 400);
});

test("the body of an invoice is checked before the role of the caller, for every role", async () => {
    const local = twin({ invoices: [invoice], users: [["WORKSPACE_ADMIN", ids.user], ["TEAM_MANAGER", ids.manager], [undefined, ids.other]]
        .map(([role, id]) => ({ id, name: "Caller", status: "ACTIVE", roles: role ? [{ role }] : [] })) });
    for (const actor of [local, ...[ids.user, ids.manager, ids.other].map(id => local.asUser(id, { settings: local.settings }))]) {
        for (const [method, path, body, message] of [
            ["POST", "/invoices", { ...header, currency: "x".repeat(101) }, "Currency has to be between 1 and 100 characters long."],
            ["PUT", item, { ...header, currency: "x".repeat(101) }, "Currency has to be between 1 and 100 characters long."],
            ["POST", "/invoices", { ...header, number: "x".repeat(3001) }, "Invoice ID has to be between 1 and 3000 characters long"],
            ["PUT", item, { ...header, number: "x".repeat(3001) }, "Invoice ID has to be between 1 and 3000 characters long"],
            ["POST", "/invoices", { ...header, dueDate: "2026-12-01T00:00:00Z" }, "Start datetime 2026-12-16T00:00:00Z is greater than end datetime 2026-12-01T00:00:00Z."],
            ["POST", item + "/payments", { amount: 1, paymentDate: dates.issuedDate, note: "x".repeat(1001) }, "Note length should not exceed 1000 characters"],
        ]) assert.deepEqual(await send(local, actor, method, path, body), { status: 400, body: { code: 501, message } });
    }
});

test("a seed invoice whose amount or number the twin cannot continue is not written", async () => {
    const line = { description: "Work", itemType: "Service", quantity: 100, unitPrice: 100, applyTaxes: "NONE" };
    const flat = twin({ invoices: [{ ...invoice, amount: 5000 }] });
    for (const [method, path, body] of [["PUT", item, header], ["POST", item + "/items", line], ["POST", item + "/duplicate"], ["DELETE", item + "/items/1"]]) {
        assert.equal(await parameter(flat, flat, method, path, body), "seed.invoices");
    }
    assert.equal((await send(flat, flat, "GET", item)).body.amount, 5000);
    // A payment does not count the lines.
    assert.equal((await send(flat, flat, "POST", item + "/payments", { amount: 5000, paymentDate: dates.issuedDate })).body.status, "PAID");
    // A discount that the amount already holds: 10 % of 100.00 (discount is in hundredths of a percent).
    const cut = twin({ invoices: [{ ...invoice, amount: 9000, subtotal: 10_000, discount: 1000, items: [{ ...line, order: 1, unitPrice: 10_000, amount: 10_000 }] }] });
    assert.equal((await send(cut, cut, "POST", item + "/duplicate")).body.amount, 9000);
    for (const number of [undefined, 7, "INV-2026", "INV-202612220000000123", "9007199254740993"]) {
        const local = twin({ invoices: [invoice, { ...invoice, id: ids.other, number }] });
        assert.equal(await parameter(local, local, "POST", item + "/duplicate"), "seed.invoices", String(number));
        assert.equal(local.state.invoices.length, 2);
    }
    const overdue = twin({ invoices: [{ ...invoice, dueDate: "2026-12-17T00:00:00Z", items: [{ ...line, order: 1 }], amount: 100, status: "SENT" }] }, { now: "2026-12-20T00:00:00Z" });
    assert.equal((await send(overdue, overdue, "POST", item + "/payments", { amount: 1, paymentDate: dates.issuedDate })).body.status, "OVERDUE");
    assert.equal(await parameter(overdue, overdue, "PUT", item, header), "seed.invoices");
});

const workday = { start: "2026-12-10T09:00:00Z", end: "2026-12-10T09:20:00Z", duration: "PT20M" };
const importBody = { from: "2026-12-01T00:00:00Z", to: "2026-12-31T00:00:00Z", importExpenses: false, projectFilter: { contains: "CONTAINS", ids: [ids.project], status: "ALL" },
    timeEntryGroupType: "DETAILED", timeEntryFieldsForDetailedGroup: ["DESCRIPTION"] };
const withExpenses = { importExpenses: true, expensesGroupType: "DETAILED", expenseFieldsForDetailedGroup: ["NOTE"] };

/** A workspace with one entry of 20 minutes at 33.33 and one expense of 3 km at 0.73, on the project of one invoice. */
function importable({ entry, expense, category, user, currency = "USD", settings, ...rest } = {}) {
    const local = twin({ projects: [{ id: ids.project, name: "Bridge", clientId, archived: false, public: true }], tasks: [{ id: ids.task, name: "Pier", projectId: ids.project }],
        invoices: [{ ...invoice, currency }], expenseCategories: [{ id: ids.category, name: "Trips", archived: false, hasUnitPrice: true, unit: "km", priceInCents: 73, ...category }],
        entries: [{ id: ids.entry, userId, projectId: ids.project, description: "Work", billable: true, timeInterval: workday, hourlyRate: { amount: 3333, currency: "USD" }, ...entry }],
        expenses: [{ id: ids.expense, userId, projectId: ids.project, categoryId: ids.category, date: "2026-12-10T00:00:00Z", notes: "Site", billable: true, quantity: 3, total: 219, ...expense }], ...rest },
    settings && { settings: { ...createClockifyEmulator().settings, ...settings } });
    if (user) Object.assign(local.state.users.find(row => row.id === userId), user);
    return local;
}

test("an import that no recording decides is not answered and adds no line", async () => {
    const path = item + "/items/import", grouped = { ...withExpenses, expensesGroupType: "GROUPED", expensesGroupBy: "CATEGORY" };
    const plain = await send(importable(), importable(), "POST", path, { ...importBody, ...withExpenses });
    assert.deepEqual(plain.body.items.map(({ quantity, unitPrice, amount }) => [quantity, unitPrice, amount]), [[33, 3333, 1100], [300, 73, 219]]);
    for (const [name, state, body, expected] of [
        ["a rate in another currency", { entry: { hourlyRate: { amount: 3333, currency: "EUR" } } }, {}, "seed.entries"],
        ["an invoice in another currency", { currency: "GBP" }, {}, "seed.entries"],
        ["an expense for an invoice in another currency", { currency: "GBP", entries: [] }, withExpenses, "seed.expenses"],
        ["a category with a new price", { category: { priceInCents: 100 } }, withExpenses, "seed.expenseCategories"],
        ["a category with a new price, grouped", { category: { priceInCents: 100 } }, grouped, "seed.expenseCategories"],
        ["a category that lost its price", { category: { hasUnitPrice: false, priceInCents: 0 } }, withExpenses, "seed.expenseCategories"],
        ["a category that is gone", { expense: { categoryId: ids.unknown } }, withExpenses, "seed.expenseCategories"],
        ["a category that is gone, grouped", { expense: { categoryId: ids.unknown } }, grouped, "seed.expenseCategories"],
        ["a task that is gone", { entry: { taskId: ids.unknown } }, { timeEntryFieldsForDetailedGroup: ["TASK"] }, "seed.tasks"],
        ["invoiced time", { entry: { invoiced: true } }, {}, "seed.entries"],
        ["time without a rate", { entry: { hourlyRate: null } }, {}, "seed.entries"],
        ["another date format", { user: { settings: { dateFormat: "MM/DD/YYYY", timeZone: "Etc/UTC" } } }, { timeEntryFieldsForDetailedGroup: ["DATE"] }, "seed.users"],
        ["another rounding", { settings: { round: { round: "Round up to", minutes: "15" } } }, { roundTimeEntryDuration: true }, "settings.round"],
        ["tags beside a description", { entry: { tagIds: [ids.unknown] } }, { timeEntryFieldsForDetailedGroup: ["DESCRIPTION", "TAGS"] }, "body.timeEntryFieldsForDetailedGroup"],
        ["an expense with a task", { expense: { taskId: ids.task } }, { ...withExpenses, expenseFieldsForDetailedGroup: ["TASK"] }, "seed.expenses"],
        ["an expense without a note", { expense: { notes: null } }, withExpenses, "seed.expenses"],
    ]) {
        const local = importable(state);
        assert.equal(await parameter(local, local, "POST", path, { ...importBody, ...body }), expected, name);
        assert.equal(local.state.invoices[0].items?.length ?? 0, 0, name);
    }
});

test("only the recorded writes to a time entry or an expense are answered while an invoice line holds it", async () => {
    const work = { start: workday.start, end: workday.end, projectId: ids.project, description: "Other", billable: true };
    const spent = { amount: "3", billable: "true", userId, categoryId: ids.category, date: "2026-12-10T00:00:00Z", notes: "Other", changeFields: "NOTES" };
    const entry = "/time-entries/" + ids.entry, own = "/user/" + userId + "/time-entries", expense = "/expenses/" + ids.expense;
    // live-invoiced.json has the updates (rows 96 to 99) and `invoiced: false` (row 100), live-invoiced-records.json the deletion of the entry.
    const mark = invoiced => ["PATCH", "/time-entries/invoiced", { timeEntryIds: [ids.entry], invoiced }], held = importable();
    assert.equal((await send(held, held, "POST", item + "/items/import", { ...importBody, ...withExpenses })).body.items.length, 2);
    for (const write of [["PUT", expense, form(spent)], ["PUT", entry, work], mark(false)]) assert.equal((await send(held, held, ...write)).status, 200, write[1]);
    // An entry that was taken off an invoice, or marked by hand, is neither imported again nor copied.
    assert.equal(await parameter(held, held, "POST", item + "/items/import", { ...importBody, ...withExpenses }), "seed.entries");
    const marked = importable();
    assert.equal((await send(marked, marked, ...mark(true))).status, 200);
    assert.equal(await parameter(marked, marked, "POST", item + "/items/import", { ...importBody, ...withExpenses }), "seed.entries");
    assert.equal(await parameter(marked, marked, "POST", own + "/" + ids.entry + "/duplicate"), "seed.entries");
    // The delete of the only imported expense is recorded (live-invoiced-records.json row 18). With a second one, the invoice may say something else.
    const withTwo = () => {
        const local = importable();
        local.state.expenses.push({ ...local.state.expenses.find(row => row.id === ids.expense), id: "e".repeat(24) });
        return local;
    };
    for (const [make, lines, ...write] of [[withTwo, 3, "DELETE", expense], ...[
        ["PUT", own, [{ ...work, id: ids.entry }]], ["DELETE", own + "?time-entry-ids=" + ids.entry], mark(true),
    ].map(write => [importable, 2, ...write])]) {
        const name = write.slice(0, 2).join(" "), free = make(), local = make();
        assert.ok((await send(free, free, ...write)).status < 300, name);
        assert.equal((await send(local, local, "POST", item + "/items/import", { ...importBody, ...withExpenses })).body.items.length, lines);
        const before = structuredClone([local.state.entries, local.state.expenses, local.state.invoices]);
        assert.equal(await parameter(local, local, ...write), "seed.invoices", name);
        assert.deepEqual([local.state.entries, local.state.expenses, local.state.invoices], before, name);
        assert.equal((await send(local, local, "DELETE", item)).status, 200);
        assert.ok((await send(local, local, ...write)).status < 300, name);
    }
});

test("an expense request that no recording decides for the caller is not answered", async () => {
    const category = { id: ids.category, name: "Trips", archived: false };
    const fields = { amount: "1", billable: "false", userId: ids.user, categoryId: ids.category, date: "2026-12-16T00:00:00Z", notes: "Bus" };
    const saved = { ...fields, id: ids.expense, amount: undefined, quantity: 1, total: 100, billable: false, fileId: ids.entry, projectId: ids.project, taskId: null, locked: false };
    const as = (id, { project = {}, expense = {}, status = "ACTIVE", role, entities } = {}) => {
        const local = twin({ expenseCategories: [category], projects: [{ id: ids.project, name: "Bridge", clientId: "", archived: false, public: true, ...project }], expenses: [{ ...saved, ...expense }],
            users: [{ id: ids.user, name: "Member", status, roles: role ? [{ role, entities: [] }] : [] }, { id: ids.manager, name: "Manager", status: "ACTIVE", roles: [{ role: "TEAM_MANAGER", entities }] }] });
        // A new twin gives each seeded project a visibility.
        if ("public" in project) Object.assign(local.state.projects.find(row => row.id === ids.project), { public: project.public });
        return [local, id === userId ? local : local.asUser(id, { settings: local.settings })];
    };
    const own = "/expenses/" + ids.expense, managed = { entities: [{ type: "USER", id: ids.user }] }, secret = { public: false, memberships: [] };
    const lead = { role: "PROJECT_MANAGER" };
    const create = { ...fields, projectId: ids.project };
    for (const [name, [local, actor], method, path, body, expected] of [
        ["the list of a managed user", as(ids.manager, managed), "GET", "/expenses?user-id=" + ids.user, undefined, "scope.managedUser"],
        ["the list for a manager whose role names nobody", as(ids.manager), "GET", "/expenses?user-id=" + ids.user, undefined, "scope.managedUser"],
        ["the receipt of a managed user", as(ids.manager, managed), "GET", own + "/files/" + ids.entry, undefined, "scope.managedUser"],
        ["the list of an inactive user", as(userId, { status: "INACTIVE" }), "GET", "/expenses?user-id=" + ids.user, undefined, "seed.users"],
        ["a project that does not say who sees it", as(ids.user, { project: { public: undefined } }), "POST", "/expenses", form(create), "seed.projects"],
        ["a private project with user groups", as(ids.user, { project: { ...secret, userGroups: [{ id: ids.unknown }] } }), "POST", "/expenses", form(create), "seed.projects"],
        ["an update with another user", as(ids.user), "PUT", own, form({ ...fields, userId, changeFields: "NOTES" }), "body.userId"],
        ["an update on a project that the caller does not see", as(ids.user, { project: secret }), "PUT", own, form({ ...fields, changeFields: "NOTES" }), "body.projectId"],
        ["the list of another user, for a project manager", as(ids.user, lead), "GET", "/expenses?user-id=" + userId, undefined, "role"],
        ["the own receipt of a project manager", as(ids.user, lead), "GET", own + "/files/" + ids.entry, undefined, "role"],
        ["an expense that a project manager gives away", as(ids.user, lead), "PUT", own, form({ ...fields, userId, changeFields: "USER" }), "role"],
        ["a private project that a project manager does not see", as(ids.user, { ...lead, project: secret }), "POST", "/expenses", form(create), "role"],
        ["a list with an expense without a total", as(userId, { expense: { total: undefined } }), "GET", "/expenses?user-id=" + ids.user, undefined, "seed.expenses"],
    ]) assert.equal(await parameter(local, actor, method, path, body), expected, name);
    // A manager of nobody is refused (money-expense-lists.json#/rows/23 and 24), and so is a project that is not shown (money-roles.json#/rows/92).
    const [local, nobody] = as(ids.manager, { entities: [] });
    assert.equal((await send(local, nobody, "GET", "/expenses?user-id=" + ids.user)).status, 403);
    const [hidden, member] = as(ids.user, { project: secret });
    assert.equal((await send(hidden, member, "POST", "/expenses", form(create))).status, 403);
    const [bare, leader] = as(ids.user, lead);
    assert.equal((await send(bare, leader, "POST", "/expenses", form(fields))).status, 403);
    // The refusal asks only if the user sees the project, and a member of a private project does.
    const [shared, joined] = as(ids.user, { project: { ...secret, memberships: [{ userId: ids.user }] } });
    assert.equal((await send(shared, joined, "POST", "/expenses", form(create))).status, 201);
});
