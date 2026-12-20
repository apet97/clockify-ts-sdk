import { administers, rosterAssignment } from "./emulator-controls.mjs";

const nonempty = value => typeof value === "string" && value.trim() !== "";
const only = (record, keys) => Object.keys(record).every(key => keys.includes(key));
const maxNotesLength = 3000;
const validNotes = value => nonempty(value) && value.length <= maxNotesLength;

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

export async function expenseForm(bytes, contentType) {
    if (!/^multipart\/form-data\s*;/i.test(contentType)) return;
    const data = await new Response(bytes, { headers: { "content-type": contentType } }).formData();
    const fields = Object.create(null);
    for (const [key, value] of data) {
        if (Object.hasOwn(fields, key)) return;
        // A receipt arrives as one file part named "file"; every other part is text.
        if (key === "file" ? typeof value === "string" || value.size === 0 : typeof value !== "string") return;
        fields[key] = key === "file" ? { type: value.type, bytes: new Uint8Array(await value.arrayBuffer()) } : value;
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

export function expenseInput(verb, body, redacted = false) {
    const fields = ["amount", "billable", "categoryId", "userId", "date"];
    if (verb === "update") fields.push("changeFields");
    if (!redacted) fields.push("notes");
    return body != null && fields.every(key => Object.hasOwn(body, key)) &&
        only(body, verb === "create" ? [...fields, "file"] : fields) && (body.file === undefined || body.file?.bytes instanceof Uint8Array) &&
        body.amount === 1 && body.billable === false && date(body.date) && nonempty(body.categoryId) &&
        nonempty(body.userId) && (redacted || validNotes(body.notes)) &&
        (verb !== "update" || body.changeFields === "NOTES");
}

// A read also shows an expense with a receipt; no recording edits or deletes one.
function simpleTarget(item, verb) {
    return only(item, ["id", "workspaceId", "userId", "categoryId", "date", "notes", "quantity", "billable",
        "projectId", "taskId", "fileId", "locked"]) && date(item.date) && item.quantity === 1 &&
        (item.fileId === null || (verb === "get" && nonempty(item.fileId))) && (item.notes === undefined || validNotes(item.notes));
}

export function expenseFacts(verb, params, request, { seed, settings, role }, redacted = false) {
    const { query = {}, body = {} } = request;
    const active = id => rosterAssignment(seed.users ?? [], id, params.workspaceId);
    if (verb === "list") {
        if (request.body !== undefined) return;
        if ((only(query, ["page-size"]) && query["page-size"] === "5") ||
            (administers(role) && settings.expensesEnabled === true && only(query, ["page-size", "user-id"]) &&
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
        if (!simpleTarget(target, verb)) return;
        facts.locked = false;
    }
    if (!noUnitPrice(one(seed.expenseCategories, target.categoryId), params.workspaceId)) return;
    if (verb === "update" && (body.userId !== target.userId || body.categoryId !== target.categoryId ||
        body.date !== target.date || !validNotes(target.notes) || body.notes === target.notes)) return;
    return { userId: target.userId, facts };
}

export function expense({ verb, params, body }, { state, workspaceId, nextId }) {
    const rows = state.expenses;
    if (verb === "create") return () => {
        const { userId, categoryId, date, notes, amount, billable, file } = body;
        const item = { id: nextId(), workspaceId, userId, categoryId, date, notes, quantity: amount, billable,
            projectId: null, taskId: null, fileId: file ? nextId() : null, locked: false };
        if (file) (state.receipts ??= new Map()).set(item.fileId, file);
        rows.push(item);
        return item;
    };
    const index = rows.findIndex(item => item.id === params.expenseId);
    if (index < 0) return;
    if (verb === "get") return rows[index];
    // A receipt download returns the uploaded file itself.
    if (verb === "downloadReceipt") {
        const receipt = rows[index].fileId === params.fileId ? state.receipts?.get(params.fileId) : undefined;
        return receipt && new Blob([receipt.bytes], { type: receipt.type || "application/octet-stream" });
    }
    if (verb === "update") return () => {
        rows[index] = { ...rows[index], notes: body.notes };
        return rows[index];
    };
    if (verb === "delete") return () => {
        rows.splice(index, 1);
        return null;
    };
}
