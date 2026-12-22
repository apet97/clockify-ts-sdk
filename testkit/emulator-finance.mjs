// The operations with money: invoices, expenses and their categories. One table names the check of each, the status of its
// success and the recording row that shows it. The answers themselves are built where the state is.
import { categoryRefusal, categoryShapes } from "./emulator-categories.mjs";
import { expenseRefusal, unreadForm } from "./emulator-expenses.mjs";
import { invoiceRefusal, invoiceShapes } from "./emulator-invoices.mjs";
import { misshapen } from "./emulator-money.mjs";
import { explained, outside, plain, unaccepted } from "./emulator-values.mjs";

const recordings = "spec/evidence/recordings/";
/** The status of each success, and a row of a recording that shows it. */
export const moneyAnswers = {
    "invoices.list": [200, "money-lists.json#/rows/61"],
    "invoices.create": [201, "money-invoices.json#/rows/4"],
    "invoices.filter": [200, "money-lists.json#/rows/14"],
    "invoices.get": [200, "money-invoices.json#/rows/5"],
    "invoices.update": [200, "money-invoices.json#/rows/16"],
    "invoices.delete": [200, "money-invoices.json#/rows/39"],
    "invoices.duplicate": [201, "money-items.json#/rows/55"],
    "invoices.export": [200, "money-invoices.json#/rows/35"],
    "invoices.updateStatus": [200, "money-payments.json#/rows/34"],
    "invoiceSettings.get": [200, "money-settings.json#/rows/0"],
    "invoiceSettings.update": [200, "money-settings.json#/rows/2"],
    "invoiceItems.create": [200, "money-items.json#/rows/2"],
    "invoiceItems.import": [200, "money-imports.json#/rows/17"],
    "invoiceItems.delete": [200, "money-items.json#/rows/12"],
    "invoicePayments.list": [200, "money-payments.json#/rows/7"],
    "invoicePayments.create": [201, "money-payments.json#/rows/3"],
    "invoicePayments.delete": [200, "money-payments.json#/rows/10"],
    "expenses.list": [200, "live-manager-expenses.json#/rows/30"],
    "expenses.create": [201, "money-imports.json#/rows/13"],
    "expenses.get": [200, "money-imports.json#/rows/69"],
    "expenses.update": [200, "money-expenses.json#/rows/43"],
    "expenses.delete": [200, "money-imports.json#/rows/145"],
    "expenses.downloadReceipt": [200, "money-expenses.json#/rows/36"],
    "expenseCategories.list": [200, "live-category-forms.json#/rows/14"],
    "expenseCategories.create": [201, "money-imports.json#/rows/11"],
    "expenseCategories.update": [200, "live-category-forms.json#/rows/11"],
    "expenseCategories.delete": [204, "money-imports.json#/rows/149"],
    "expenseCategories.archive": [200, "money-imports.json#/rows/148"],
};

// The query parameters that the answers know. A recording shows that a read of an expense ignores `page`.
const queryKeys = { "invoices.list": ["page", "page-size", "statuses", "sort-column", "sort-order"], "invoices.export": ["userLocale"],
    "invoicePayments.list": ["page", "page-size"], "expenses.list": ["page", "page-size", "user-id"], "expenses.get": ["page"],
    "expenseCategories.list": ["page", "page-size", "sort-column", "sort-order", "archived", "name"] };
const withBody = /\.(create|update|filter|import|updateStatus|archive)$/;

function unknownInput(action, { query = {}, body }) {
    const keys = queryKeys[action] ?? [];
    if (Object.keys(query).some(key => !keys.includes(key))) unaccepted("query", query, keys);
    else if (body !== undefined && !withBody.test(action)) outside("This request is recorded only without a body.", "body");
}

const shapes = { ...invoiceShapes, ...categoryShapes };
/** Whether the request holds a value that no recording lets the twin read. Clockify reads the whole request before any other check. */
function unread(action, { query = {}, body }) {
    // Only the statuses of the invoice list are recorded more than once.
    const twice = Object.keys(query).find(key => Array.isArray(query[key]) && !(action === "invoices.list" && key === "statuses"));
    if (twice) {
        outside("No recording gives the query parameter " + twice + " more than once.", "query." + twice);
        return true;
    }
    if (body === undefined) return false;
    if (/^expenses\.(create|update)$/.test(action)) return unreadForm(body);
    const [shape, closed] = shapes[action] ?? [{}];
    return misshapen(body, shape, closed);
}

/**
 * What Clockify answers to a request of these operations, from the state of the twin: a refusal, the status and source of a
 * success, or the reason (`why`) that no recording decides it. Undefined for every other operation.
 */
export function moneyDecision({ action, params }, request, ctx) {
    const answer = moneyAnswers[action];
    if (!answer) return;
    if (request.body !== undefined && !plain(request.body)) return { why: { reason: "The twin answers only a body that is a JSON object.", parameter: "body" } };
    const [unknown, unreadWhy] = explained(() => unread(action, request));
    if (unknown) return { why: unreadWhy };
    const [table, verb] = action.split(".");
    const [refusal, why] = explained(() => (table === "expenses" ? expenseRefusal(verb, params, request, ctx) :
        table === "expenseCategories" ? categoryRefusal(verb, params, request, ctx) : invoiceRefusal(action, params, request, ctx)) ?? unknownInput(action, request));
    if (refusal || why) return { refusal, why };
    const [status, source] = answer;
    return { status, source: recordings + source };
}
