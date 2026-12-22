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
    // A new invoice with an empty or a blank currency is refused with either of two texts (live-empty-names.json rows 129 to 134).
    if (action === "invoices.update" && typeof body?.currency === "string" && !body.currency.trim()) {
        return unseen("No recording updates an invoice to an empty or a blank currency.", "body.currency");
    }
    return inputLimitRefusal(action, body);
}
