import { inputLimitRefusal } from "@apet97/clockify115-sdk/input-limits";
import { unseen } from "./emulator-values.mjs";

// Clockify stored these names trimmed (input-limits.json: projects, tasks, expense categories).
const trimmed = new Set(["projects.create", "projects.update",
    "tasks.create", "tasks.update", "expenseCategories.create", "expenseCategories.update"]);

// The body as Clockify stores it: a name of these kinds without surrounding white space.
export function storedInput(action, body) {
    return trimmed.has(action) && body && typeof body === "object" && typeof body.name === "string" ? { ...body, name: body.name.trim() } : body;
}

// Clockify compares the two times of an entry only after it has found the records that the entry names (emulator-entry-rules.mjs), so
// each time is read alone here.
const without = (body, key) => Array.isArray(body) ? body.map(entry => ({ ...entry, [key]: undefined })) : { ...body, [key]: undefined };

// The requests that are recorded with the text about the length for an empty text: a new task (input-limits.json row 58) and a new invoice (row 122).
const recordedEmpty = new Set(["tasks.create body.name", "invoices.create body.number"]);
/**
 * The refusal of a field with a length range, or the reason why the twin has none. An empty text breaks two rules of Clockify at once, that there is a
 * value and that it is long enough, and Clockify names either one: the same new invoice with an empty number got both texts (input-limits-repeats.json
 * rows 3 and 6). So an empty or a blank text is refused only as recorded.
 */
function lengthRefusal(action, body, refusal) {
    const field = refusal.at.slice("body.".length), value = body[field];
    if (!/\bbetween \d+ and \d+\b/.test(refusal.message) || typeof value !== "string" || value.trim() || (value === "" && recordedEmpty.has(action + " " + refusal.at))) return refusal;
    return unseen(`No recording shows whether Clockify calls ${value ? "a blank" : "an empty"} ${field} in this request missing or too short.`, refusal.at);
}

// Clockify checks the limits before it looks at the role: each of the four other roles got the owner's answer (input-limits-<role>.json).
export function limitForEveryRole(action, body) {
    if (action === "projects.updateTemplate" && typeof body?.isTemplate === "string" && !/^(true|True|TRUE|false|False|FALSE)$/.test(body.isTemplate)) {
        return { status: 400, code: 3002, message: `JSON parse error: Cannot deserialize value of type \`boolean\` from String "${body.isTemplate}": ` +
            'only "true"/"True"/"TRUE" or "false"/"False"/"FALSE" recognized' };
    }
    // clears-owner.json rows 95 and 98, clears-roles-<role>.json rows 11 and 12.
    if (/^projects\.updateUser(Hourly|Cost)Rate$/.test(action) && body && body.amount == null) return { status: 400, code: 501, message: "Amount is required" };
    // A stop reads its end as an update does (entries.stop-date-only in the same files).
    if (action === "timeEntries.updateForUser") return inputLimitRefusal("timeEntries.update", { end: body?.end });
    if (action.startsWith("timeEntries.")) return inputLimitRefusal(action, without(body, "end")) ?? inputLimitRefusal(action, without(body, "start"));
    const refusal = inputLimitRefusal(action, body);
    return refusal && lengthRefusal(action, body, refusal);
}
