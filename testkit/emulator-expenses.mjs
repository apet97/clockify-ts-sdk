import { rosterAssignment } from "./emulator-controls.mjs";

const nonempty = value => typeof value === "string" && value.trim() !== "";
const only = (record, keys) => Object.keys(record).every(key => keys.includes(key));
const validNotes = value => nonempty(value) && value.length <= 3000;

function date(value) {
    if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return false;
    const ms = Date.parse(value);
    return Number.isFinite(ms) && new Date(ms).toISOString() === value.slice(0, -1) + ".000Z";
}

function one(rows, id) {
    if (!nonempty(id)) return;
    const matches = rows?.filter(item => item.id === id);
    if (matches?.length === 1) return matches[0];
}

// Both the SDK and the loopback server send actual multipart bodies. Only
// normalize the two scalars whose wire encodings the finance probes exercised.
export async function expenseForm(bytes, contentType) {
    if (!/^multipart\/form-data\s*;/i.test(contentType)) return;
    const data = await new Response(bytes, { headers: { "content-type": contentType } }).formData();
    const fields = Object.create(null);
    for (const [key, value] of data) {
        if (typeof value !== "string" || Object.hasOwn(fields, key)) return;
        fields[key] = value;
    }
    if (fields.amount !== "1" || fields.billable !== "false" || !validNotes(fields.notes)) return;
    return { ...fields, amount: 1, billable: false };
}

function noUnitPrice(category, workspaceId) {
    return nonempty(category?.name) && category.archived === false &&
        (category.workspaceId === undefined || category.workspaceId === workspaceId) &&
        only(category, ["id", "workspaceId", "name", "archived", "hasUnitPrice", "priceInCents", "unit"]) &&
        [undefined, false].includes(category.hasUnitPrice) && [undefined, 0].includes(category.priceInCents) &&
        [undefined, ""].includes(category.unit);
}

// Redacted request metadata can establish the category and quantity on a
// successful earlier write. It cannot stand in for a form on the transport.
export function expenseInput(verb, body, redacted = false) {
    const fields = ["amount", "billable", "categoryId", "userId", "date"];
    if (verb === "update") fields.push("changeFields");
    if (!redacted) fields.push("notes");
    return body != null && fields.every(key => Object.hasOwn(body, key)) && only(body, fields) &&
        body.amount === 1 && body.billable === false && date(body.date) && nonempty(body.categoryId) &&
        nonempty(body.userId) && (redacted || validNotes(body.notes)) &&
        (verb !== "update" || body.changeFields === "NOTES");
}

function simpleTarget(item) {
    return only(item, ["id", "workspaceId", "userId", "categoryId", "date", "notes", "quantity", "billable",
        "projectId", "taskId", "fileId", "locked"]) && date(item.date) && item.quantity === 1 &&
        item.fileId === null && (item.notes === undefined || validNotes(item.notes));
}

// The recorded workflow used an active category without unit pricing,
// an unlocked expense and a notes-only update with all other inputs intact.
export function expenseFacts(verb, params, request, { seed, settings, role }, redacted = false) {
    const { query = {}, body = {} } = request;
    const active = id => rosterAssignment(seed.users ?? [], id, params.workspaceId);
    if (verb === "list") {
        if (request.body !== undefined) return;
        if ((only(query, ["page-size"]) && query["page-size"] === "5") ||
            (role === "owner" && settings.expensesEnabled === true && only(query, ["page-size", "user-id"]) &&
                query["page-size"] === "200" && active(query["user-id"]))) {
            return { facts: {} };
        }
        return;
    }
    if (Object.keys(query).length || settings.lockTimeEntries !== null || settings.automaticLock !== null) return;
    if (verb === "create" || verb === "update") {
        if (!expenseInput(verb, body, redacted)) return;
    } else if (request.body !== undefined || !["get", "delete", "downloadReceipt"].includes(verb)) return;
    const target = verb === "create" ? body : one(seed.expenses, params.expenseId);
    if (!target || !active(target.userId) || target.billable !== false) return;
    const facts = { billable: false, project: false };
    if (verb !== "create") {
        if (target.workspaceId !== params.workspaceId || target.projectId !== null || target.taskId !== null ||
            target.locked !== false) return;
        if (verb === "downloadReceipt") {
            if (nonempty(target.fileId) && target.fileId === params.fileId) {
                return { userId: target.userId, facts: { ...facts, receipt: true } };
            }
            return;
        }
        if (!simpleTarget(target)) return;
        facts.locked = false;
    }
    if (!noUnitPrice(one(seed.expenseCategories, target.categoryId), params.workspaceId)) return;
    if (verb === "update" && (body.userId !== target.userId || body.categoryId !== target.categoryId ||
        body.date !== target.date || !validNotes(target.notes) || body.notes === target.notes)) return;
    return { userId: target.userId, facts };
}

// Commit only after quota and permission checks. Successful reads return a
// projection. No measured total, receipt bytes or list body is available.
export function expense({ verb, params, body }, { state, workspaceId, nextId }) {
    const rows = state.expenses;
    if (verb === "create") return () => {
        const { userId, categoryId, date, notes, amount, billable } = body;
        const item = { id: nextId(), workspaceId, userId, categoryId, date, notes, quantity: amount, billable,
            projectId: null, taskId: null, fileId: null, locked: false };
        rows.push(item);
        return item;
    };
    const index = rows.findIndex(item => item.id === params.expenseId);
    if (index < 0) return;
    if (verb === "get") return rows[index];
    if (verb === "update") return () => {
        rows[index] = { ...rows[index], notes: body.notes };
        return rows[index];
    };
    if (verb === "delete") return () => {
        rows.splice(index, 1);
        return null;
    };
}
