// What the invoice, expense and expense-category modules share: how Clockify reads a number, a flag and a date, the
// refusals that name them, the round to a whole cent, and which records an invoice holds. The recordings are
// spec/evidence/recordings/money-*.json.
import { outside, plain, unaccepted } from "./emulator-values.mjs";

/** A refusal of Clockify, as the twin answers it. */
export const refusal = (message, status = 400, code = 501) => ({ status, code, message });
export const denied = refusal("Access Denied", 403);
export const absent = value => value === undefined || value === null;

/** The time entries that `invoiced: false` took off an invoice. The line keeps their IDs (live-invoice-entry-writes.json row 31). */
const released = Symbol("released");
/** The invoice with a line that holds this time entry or expense: an import puts its ID there. */
export const heldByInvoice = ({ invoices = [] }, id) =>
    invoices.find(row => !row[released]?.has(id) && row.items?.some(line => line.timeEntryIds?.includes(id) || line.expenseIds?.includes(id)));
/** The invoice does not hold the entry any more, and another import takes the entry again (row 33). */
export function releaseEntry(invoice, id) {
    invoice[released] = new Set(invoice[released]).add(id);
    invoice.containsImportedTimes = false;
}
export const takeEntry = (invoice, id) => invoice[released]?.delete(id);
/** What a time report says about the invoice of an entry, or undefined for an entry that is not invoiced (live-invoiced.json). */
export function invoicing(entry, state) {
    const invoice = heldByInvoice(state, entry.id);
    return invoice ? { invoiceId: invoice.id, invoiceNumber: invoice.number, manuallyInvoiced: false } :
        entry.invoiced ? { manuallyInvoiced: true } : undefined;
}

/** A half cent rounds up, also below zero: 0.5 to 1 and -1.5 to -1 (money-items.json, money-expenses.json). */
export const cents = value => Math.round(value) || 0;

// The recordings have a plain number and a word as text. Java also reads some words as numbers.
const number = /^-?\d{1,15}(\.\d+)?$/, word = /^(?!nan$|infinity$)[a-z]+$/i;
const unreadable = (type, value) => refusal("JSON parse error: Cannot deserialize value of type `" + type + "` from String \"" + value + "\": not a valid `" +
    (type === "java.lang.Double" ? "Double" : type) + "` value", 400, 3002);
/** The number that Clockify reads from a JSON value, a refusal, or undefined for a value that no recording shows. */
export function decimal(value) {
    if (typeof value === "number") return value;
    if (typeof value === "string") return number.test(value) ? Number(value) : word.test(value) ? unreadable("java.lang.Double", value) : undefined;
}
/** As `decimal`, for a field that holds whole numbers: the fraction is dropped. A number in a string is recorded only as digits. */
export function whole(value) {
    if (typeof value === "number") return Number.isSafeInteger(Math.trunc(value)) ? Math.trunc(value) : undefined;
    if (typeof value === "string") return /^\d{1,15}$/.test(value) ? Number(value) : word.test(value) ? unreadable("java.lang.Long", value) : undefined;
}

const read = parse => value => { const result = parse(value); return Boolean(result?.status) || Number.isFinite(result); };
/** The JSON types that the recordings have for a field. `whole` and `percent` also take the text that Clockify refuses. */
const kinds = {
    text: ["text", value => typeof value === "string"], number: ["a number", Number.isFinite], flag: ["true or false", value => typeof value === "boolean"],
    list: ["a list of texts", value => Array.isArray(value) && value.every(item => typeof item === "string")],
    whole: ["a number", read(whole)], percent: ["a number", value => Number.isFinite(value) || Boolean(decimal(value)?.status)],
};

/**
 * Whether a value of the body has a type that no recording shows, and says so. A field without a value counts as left out.
 * `shape` names the kind of each field, or the shape of an object. With `closed` it names every field that the body can have.
 */
export function misshapen(body, shape, closed, path = "body") {
    if (closed && Object.keys(body).some(key => !Object.hasOwn(shape, key))) {
        unaccepted(path, body, Object.keys(shape));
        return true;
    }
    return Object.entries(shape).some(([key, kind]) => {
        const value = body[key], at = path + "." + key;
        if (absent(value)) return false;
        if (typeof kind === "object" && plain(value)) return misshapen(value, kind, true, at);
        const [form, holds] = kinds[kind] ?? ["an object", () => false];
        if (holds(value)) return false;
        outside("No recording shows " + at + " as anything but " + form + ".", at);
        return true;
    });
}

const instant = /^(\d{4}-\d\d-\d\d)T\d\d:\d\d:\d\d(\.\d{3}(?:\d{6})?)?(Z|[+-]\d\d:\d\d)$/;
/** The time of a date field in milliseconds, or undefined for another text and for a day that no calendar has. */
export function moment(value) {
    const day = typeof value === "string" && instant.exec(value)?.[1], time = Date.parse(value);
    if (day && Number.isFinite(time) && new Date(day).toISOString().startsWith(day)) return time;
}
const example = "\"yyyy-MM-ddThh:mm:ssZ\" Example: 2018-11-29T13:00:46Z.";
export const invalidDate = (field, optional = false) => refusal(`You entered invalid value for field : [${field}]. Values that represent [${field}] ${
    optional ? "can" : "can't"} be null and can't be empty. Please make sure that the [${field}] date is not greater than 9999-12-31 and not less than 0001-01-01. ` +
    `Ensure that the [${field}] date is in following format: ` + example);
export const invalidChoice = (field, choices, optional = false) => refusal(`You entered invalid value for field: [${field}]. This field can${optional ? "" : "'t"} be empty and can${
    optional ? "" : "'t"} be null. Make sure that every value representing: [${field}] must be from the following set: ${choices.join(", ")}.`);

/** The first problem of a body, by field. Clockify names any one of several problems, and not always the same one. */
export function first(...checks) {
    for (const check of checks) {
        const problem = check();
        if (problem?.status) return problem;
    }
}
export const required = (value, message) => () => absent(value) || value === "" ? refusal(message) : undefined;
/** Clockify refuses a day and a text without digits, and a time without seconds, without a zone or without the colon in its offset (live-more-time-forms.json rows 189 to 271). */
const refusedDay = /^(\d{4}-\d\d-\d\d|\D*)$/, refusedTime = /^\d{4}-\d\d-\d\dT\d\d:\d\d(Z|:\d\d([+-]\d{4})?)$/;
/** It also refuses a number in place of a date of an invoice, a payment or an import (live-other-types.json rows 299, 300, 309, 310, 328, 338 and 342). */
const refusedNumber = /^(issuedDate|dueDate|paymentDate|from|to) \d+$/;
/**
 * The check of a date. `optional` is for the bounds of a filter, where only a day is recorded as refused (money-lists.json row 53), and `nanoseconds: false`
 * for a date that no recording has with nanoseconds.
 */
export const dated = (value, field, { optional = false, nanoseconds = true } = {}) => () => {
    if (moment(value) !== undefined) return nanoseconds || !/\.\d{9}/.test(value) ? undefined : outside("No recording shows this date with nanoseconds.", "body." + field);
    if (optional && absent(value)) return;
    return absent(value) || refusedDay.test(value) || (!optional && refusedTime.test(value)) || refusedNumber.test(field + " " + value) ? invalidDate(field, optional) :
        outside("A date is recorded only as an instant with seconds and Z or an offset, with 3 or 9 digits for the parts of a second, and in five forms that Clockify refuses.", "body." + field);
};

/** The page check of the lists: an empty page size is refused. */
export function pageRefusal(size) {
    return !absent(size) && Number(size) <= 0 ? refusal("Page size must be a positive value") : undefined;
}
