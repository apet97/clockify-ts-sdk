// What the invoice, expense and expense-category modules share: how Clockify reads a number, a flag and a date, the
// refusals that name them, and the round to a whole cent. The recordings are spec/evidence/recordings/money-*.json.
import { outside } from "./emulator-values.mjs";

/** A refusal of Clockify, as the twin answers it. */
export const refusal = (message, status = 400, code = 501) => ({ status, code, message });
export const denied = refusal("Access Denied", 403);
export const absent = value => value === undefined || value === null;

/** A half cent rounds up, also below zero: 0.5 to 1 and -1.5 to -1 (money-items.json, money-expenses.json). */
export const cents = value => Math.round(value) || 0;

const number = /^\s*[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?\s*$/i;
const unreadable = (type, value) => refusal("JSON parse error: Cannot deserialize value of type `" + type + "` from String \"" + value + "\": not a valid `" +
    (type === "java.lang.Double" ? "Double" : type) + "` value", 400, 3002);
/** The number that Clockify reads from a JSON value, a refusal, or undefined for a value that no recording shows. */
export function decimal(value) {
    if (typeof value === "number") return value;
    if (typeof value === "string") return number.test(value) ? Number(value) : unreadable("java.lang.Double", value);
}
/** As `decimal`, for a field that holds whole numbers: the fraction is dropped. A number in a string has no recorded fraction. */
export function whole(value) {
    if (typeof value === "number") return Math.trunc(value);
    if (typeof value === "string") return /^[+-]?\d+$/.test(value) ? Number(value) : unreadable("java.lang.Long", value);
}

const instant = /^(\d{4}-\d\d-\d\d)T\d\d:\d\d:\d\d(\.\d{3})?(Z|[+-]\d\d:\d\d)$/;
/** The time of a date field in milliseconds, or undefined for another text and for a day that no calendar has. */
export function moment(value) {
    const day = typeof value === "string" && instant.exec(value)?.[1], time = Date.parse(value);
    if (day && Number.isFinite(time) && new Date(day).toISOString().startsWith(day)) return time;
}
/** The time as Clockify writes it: UTC, with a fraction only when there is one. */
export const stamp = value => new Date(value).toISOString().replace(".000Z", "Z");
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
export const dated = (value, field, optional = false) => () => {
    if ((optional && absent(value)) || moment(value) !== undefined) return;
    return absent(value) || /^(\d{4}-\d\d-\d\d)?$/.test(value) ? invalidDate(field, optional) :
        outside("A date is recorded only as a day, which Clockify refuses, and as an instant with seconds and Z or an offset.", "body." + field);
};

/** The page check of the lists: an empty page size is refused, and page 0 is page 1. */
export function pageRefusal(size) {
    return !absent(size) && Number(size) <= 0 ? refusal("Page size must be a positive value") : undefined;
}
export const firstPage = query => String(query.page) === "0" ? { ...query, page: 1 } : query;
