import { inputLimitRefusal } from "@apet97/clockify115-sdk/input-limits";

// Measured with the owner's API key (spec/evidence/recordings/input-limits.json, input-limits-more.json): Clockify
// trims a new name and refuses one that an existing record of the same kind already holds, archived or not, compared
// case-sensitively. A project duplicate was measured without a client only, so only that case is answered.
const duplicates = {
    "tags.create": { table: "tags", message: name => `Tag with name '${name}' already exists` },
    "clients.create": { table: "clients", message: name => `Client with name '${name}' already exists` },
    "projects.create": { table: "projects", same: (row, body) => !body.clientId && !row.clientId, applies: body => !body.clientId,
        message: name => `${name} project for client  already exists.` },
    "tasks.create": { table: "tasks", same: (row, _body, params) => row.projectId === params.projectId,
        message: name => `Task with name '${name}' already exists` },
    "customFields.createForWorkspace": { table: "customFields", message: name => `Custom field with name '${name}' already exists` },
};

// Clockify stored these names trimmed (input-limits.json: tags, clients, projects, tasks, expense categories).
const trimmed = new Set(["tags.create", "tags.update", "clients.create", "clients.update", "projects.create", "projects.update",
    "tasks.create", "tasks.update", "expenseCategories.create", "expenseCategories.update"]);

// The body as Clockify stores it: a name of these kinds without surrounding white space.
export function storedInput(action, body) {
    return trimmed.has(action) && body && typeof body === "object" && typeof body.name === "string" ? { ...body, name: body.name.trim() } : body;
}

// Clockify's measured answer to a write whose input is past a limit or a duplicate name, or undefined.
export function inputRefusal(action, body, state, params = {}) {
    const limit = inputLimitRefusal(action, body);
    if (limit) return { status: limit.status, body: { code: limit.code, message: limit.message } };
    const duplicate = duplicates[action];
    if (!duplicate || !body || typeof body !== "object" || typeof body.name !== "string") return undefined;
    if (duplicate.applies && !duplicate.applies(body)) return undefined;
    const name = body.name.trim();
    const taken = (state[duplicate.table] ?? []).some(row => row?.name?.trim() === name && (!duplicate.same || duplicate.same(row, body, params)));
    return taken ? { status: 400, body: { code: 501, message: duplicate.message(name) } } : undefined;
}
