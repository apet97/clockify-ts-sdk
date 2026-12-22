import { inputLimitRefusal } from "@apet97/clockify115-sdk/input-limits";

// Measured with the owner's API key (spec/evidence/recordings/input-limits.json, input-limits-more.json): Clockify
// trims a new name and refuses one that an existing record of the same kind already holds, archived or not, compared
// case-sensitively. A project name is taken only by a project of the same client (or of none), and the refusal names
// that client (the admin key's rows, input-limits-admin.json, measured one under a client).
const duplicates = {
    "projects.create": { table: "projects", same: (row, body) => (row.clientId || "") === (body.clientId || ""),
        message: (name, body, state) => `${name} project for client ${state.clients?.find(row => row.id === body.clientId)?.name ?? ""} already exists.`,
        applies: (body, state) => !body.clientId || state.clients?.some(row => row.id === body.clientId) },
    "tasks.create": { table: "tasks", same: (row, _body, params) => row.projectId === params.projectId,
        message: name => `Task with name '${name}' already exists` },
};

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
    // A stop reads its end as an update does (entries.stop-date-only in the same files).
    if (action === "timeEntries.updateForUser") return inputLimitRefusal("timeEntries.update", { end: body?.end });
    return !action.startsWith("timeEntries.") ? inputLimitRefusal(action, body) :
        inputLimitRefusal(action, without(body, "end")) ?? inputLimitRefusal(action, without(body, "start"));
}

// Clockify's measured refusal of a name that another record holds, or undefined.
export function takenNameRefusal(action, body, state, params = {}) {
    const duplicate = duplicates[action];
    if (!duplicate || !body || typeof body !== "object" || typeof body.name !== "string") return undefined;
    if (duplicate.applies && !duplicate.applies(body, state)) return undefined;
    const name = body.name.trim();
    const taken = (state[duplicate.table] ?? []).some(row => row?.name?.trim() === name && (!duplicate.same || duplicate.same(row, body, params)));
    return taken ? { status: 400, body: { code: 501, message: duplicate.message(name, body, state) } } : undefined;
}
