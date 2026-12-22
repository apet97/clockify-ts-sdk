import { inputLimitRefusal } from "@apet97/clockify115-sdk/input-limits";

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
    if (action.startsWith("timeEntries.")) return inputLimitRefusal(action, without(body, "end")) ?? inputLimitRefusal(action, without(body, "start"));
    // The update of an invoice names an empty and a blank currency as missing (live-empty-texts.json rows 205 and 206). A new invoice gets either of
    // two texts (live-empty-names.json rows 129 to 134).
    if (action === "invoices.update" && typeof body?.currency === "string" && !body.currency.trim()) {
        return { status: 400, code: 501, message: "Currency is required" };
    }
    return inputLimitRefusal(action, body);
}
