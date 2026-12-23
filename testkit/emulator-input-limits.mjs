import { inputLimitRefusal } from "@apet97/clockify115-sdk/input-limits";
import { plain, storedName } from "./emulator-values.mjs";

// A category is recorded only with white space around its name (input-limits.json).
const trimmed = name => name.trim(), names = { "projects.create": storedName, "projects.createFromTemplate": storedName, "projects.update": storedName, "tasks.create": storedName, "tasks.update": storedName,
    "expenseCategories.create": trimmed, "expenseCategories.update": trimmed };

// The body with its name as Clockify stores it.
export function storedInput(action, body) {
    return names[action] && body && typeof body === "object" && typeof body.name === "string" ? { ...body, name: names[action](body.name) } : body;
}

const entryFields = ["billable", "customFields", "description", "end", "projectId", "tagIds", "taskId", "type"];
/**
 * The fields of a write whose null counts as left out. The owner sent each of them so (live-null-fields.json rows 14 to 95, live-empty-texts.json rows 21
 * to 127). The client and the rates are missing in the update of a project, because null takes them away there.
 */
const nullFields = {
    "timeEntries.create": entryFields, "timeEntries.createForUser": entryFields,
    "timeEntries.update": ["start", ...entryFields], "timeEntries.startTimer": ["start", ...entryFields],
    "projects.create": ["billable", "clientId", "color", "costRate", "estimate", "hourlyRate", "isPublic", "memberships", "note", "tasks"],
    "projects.update": ["archived", "billable", "color", "isPublic", "name", "note"],
    "projects.createFromTemplate": ["clientId", "color", "isPublic"],
    "projects.updateMemberships": ["memberships", "userGroups"],
    "tasks.create": ["assigneeId", "assigneeIds", "billable", "budgetEstimate", "estimate", "id", "status", "userGroupIds"],
    "tasks.update": ["assigneeId", "assigneeIds", "billable", "budgetEstimate", "estimate", "name", "status", "userGroupIds"],
};
// The fields whose empty text counts as left out too (live-empty-texts.json rows 25, 27, 121 and 123, live-settings-no-project.json row 53). An update
// keeps an empty text as the project of an entry (row 63 there).
const emptyFields = {
    "timeEntries.create": ["projectId", "taskId"], "timeEntries.createForUser": ["projectId", "taskId"], "timeEntries.update": ["taskId"],
    "timeEntries.startTimer": ["taskId"], "tasks.create": ["estimate"], "tasks.update": ["estimate"],
};
// An update keeps these when they are left out. Where the owner sent null, the record had this value or no custom fields.
const plainValues = { archived: false, budgetEstimate: 0, estimate: "PT0S", status: "ACTIVE", type: "REGULAR" };

// No recording has white space other than a space at the start of a name, nor one of these characters in it.
const unknownForm = /^[^\S ]|(?![ \t\r\n\u00a0\u2003\u202f\u3000])[\s\p{Cc}\p{Cs}]/u, spaced = new Set(["clients.create", "projects.create", "tags.create", "tasks.create"]);
/**
 * The name as far as the recordings of a request go. In a rename they have several spaces (live-small-gaps.json rows 29 to 38), in a group or a category
 * only the space around the name, and in a copy of a template nothing that Clockify changes.
 */
const recordedName = (action, name) => action === "projects.createFromTemplate" ? name :
    /^(?:clients|projects|tags|tasks)\.update$/.test(action) ? name.trim().replace(/ +/gu, " ") : name.trim();
/** Whether no recording shows the stored form of this name. */
const assumedName = (action, name) => /^(?:clients|expenseCategories|projects|tags|tasks|userGroups)\.(?:create|createFromTemplate|update)$/.test(action) &&
    typeof name === "string" && (unknownForm.test(name) || (!spaced.has(action) && storedName(name) !== recordedName(action, name)));
/** Whether a task can have this name when it comes with a new project. Of what Clockify changes, only several spaces inside it are recorded (live-small-gaps.json rows 10 and 11). */
export const broughtName = name => !unknownForm.test(name) && storedName(name) === name.replace(/ +/gu, " ");

/**
 * The body of a write without the fields that count as left out, and whether an answer to it is `assumed`: another role than the owner sent
 * only the project of an entry so, and no recording has the null in an update of a record with another value than `plainValues`. Nor does one
 * show each form of a name.
 */
export function statedBody(action, body, role, recordOf) {
    let assumed = assumedName(action, body?.name);
    if (!nullFields[action]) return { body, assumed };
    const stated = item => {
        if (!plain(item)) return item;
        // A new entry without a start starts now. With null as its start, only one with an end is recorded (live-null-fields.json rows 19 and 26).
        const gone = Object.keys(item).filter(key => (item[key] === null && (nullFields[action].includes(key) || (key === "start" && item.end != null))) ||
            (item[key] === "" && emptyFields[action]?.includes(key)));
        const record = /\.(?:update|startTimer)$/.test(action) ? recordOf(item) : undefined;
        assumed ||= gone.some(key => (role !== "owner" && !(role === "member" && key === "projectId")) ||
            (record && (key === "customFields" ? record.customFieldValues?.length > 0 : key in plainValues && (record[key] ?? plainValues[key]) !== plainValues[key])));
        return gone.length ? Object.fromEntries(Object.entries(item).filter(([key]) => !gone.includes(key))) : item;
    };
    return { body: Array.isArray(body) ? body.map(stated) : stated(body), assumed };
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
    // clears-admin.json rows 95 and 98, live-project-writes.json rows 104 and 105, clears-roles-<role>.json rows 11 and 12.
    if (/^projects\.updateUser(Hourly|Cost)Rate$/.test(action) && body && body.amount == null) return { status: 400, code: 501, message: "Amount is required" };
    if (action.startsWith("timeEntries.")) return inputLimitRefusal(action, without(body, "end")) ?? inputLimitRefusal(action, without(body, "start"));
    // The update of an invoice names an empty and a blank currency as missing (live-empty-texts.json rows 205 and 206). A new invoice gets either of
    // two texts (live-empty-names.json rows 129 to 134).
    if (action === "invoices.update" && typeof body?.currency === "string" && !body.currency.trim()) {
        return { status: 400, code: 501, message: "Currency is required" };
    }
    return inputLimitRefusal(action, body);
}
