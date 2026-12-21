import { administers, rosterAssignment } from "./emulator-controls.mjs";
import { outside } from "./emulator-values.mjs";

const nonempty = value => typeof value === "string" && value.trim() !== "";
const only = (record, keys) => Object.keys(record).every(key => keys.includes(key));
const maxNotesLength = 3000;
const validNotes = value => nonempty(value) && value.length <= maxNotesLength;
const table = "seed.expenses";
const noBody = () => outside("This request is recorded only without a body.", "body");
const unlocked = "This request is recorded only when lockTimeEntries and automaticLock are null in the settings.";
const noAnswer = "The twin holds no response for this operation.";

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
        if (request.body !== undefined) return noBody();
        if ((only(query, ["page-size"]) && query["page-size"] === "5") ||
            (administers(role) && settings.expensesEnabled === true && only(query, ["page-size", "user-id"]) &&
                query["page-size"] === "200" && active(query["user-id"]))) {
            return { facts: {} };
        }
        return outside("The list is recorded with page-size 5 alone. An administrator with expenses on also has page-size 200 " +
            "with the user-id of a roster member.", "query.page-size");
    }
    if (Object.keys(query).length) return outside("No recording of this request has a query parameter.", "query." + Object.keys(query)[0]);
    if (settings.lockTimeEntries !== null) return outside(unlocked, "settings.lockTimeEntries");
    if (settings.automaticLock !== null) return outside(unlocked, "settings.automaticLock");
    if (verb === "create" || verb === "update") {
        if (!expenseInput(verb, body, redacted)) {
            return outside("The recorded write has amount 1, billable false, a date in whole UTC seconds, notes, categoryId and userId. " +
                "An update also has changeFields NOTES.", "body");
        }
    } else if (request.body !== undefined) return noBody();
    else if (!["get", "delete", "downloadReceipt"].includes(verb)) return outside("The twin holds no recorded case for this operation.");
    const target = verb === "create" ? body : one(seed.expenses, params.expenseId);
    if (!target) return outside("The seed does not hold one expense with the ID of the path.", "path.expenseId");
    if (!active(target.userId)) {
        return outside("The seed roster has no active member with the user ID of the expense.", verb === "create" ? "body.userId" : table);
    }
    if (target.billable !== false) return outside("Only an expense with billable false is recorded.", table);
    const facts = { billable: false, project: false };
    if (verb !== "create") {
        if (target.workspaceId !== params.workspaceId || target.projectId !== null || target.taskId !== null ||
            target.locked !== false) {
            return outside("The seed expense is recorded only with this workspace's ID, projectId null, taskId null and locked false.", table);
        }
        if (verb === "downloadReceipt") {
            if (nonempty(target.fileId) && target.fileId === params.fileId) {
                return { userId: target.userId, facts: { ...facts, receipt: true } };
            }
            return outside("The seed expense has no receipt with the file ID of the path.", "path.fileId");
        }
        if (!simpleTarget(target, verb)) {
            return outside("The seed expense is recorded only with the measured fields, quantity 1, a date in whole UTC seconds and " +
                "valid notes. Only a read shows one with a receipt.", table);
        }
        facts.locked = false;
    }
    if (!noUnitPrice(one(seed.expenseCategories, target.categoryId), params.workspaceId)) {
        return outside("The expense is recorded only with an active seed category that has no unit price.", "seed.expenseCategories");
    }
    if (verb === "update") {
        for (const key of ["userId", "categoryId", "date"]) {
            if (body[key] !== target[key]) return outside("The update is recorded only with the " + key + " of the seed expense.", "body." + key);
        }
        if (!validNotes(target.notes)) return outside("The update is recorded only for a seed expense that has notes.", table);
        if (body.notes === target.notes) return outside("The update is recorded only with notes that differ from the seed expense.", "body.notes");
    }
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
    if (index < 0) {
        return params.expenseId === undefined ? outside(noAnswer) :
            outside("The twin holds no expense with the ID of the path.", "path.expenseId");
    }
    if (verb === "get") return rows[index];
    // A receipt download returns the uploaded file itself.
    if (verb === "downloadReceipt") {
        const receipt = rows[index].fileId === params.fileId ? state.receipts?.get(params.fileId) : undefined;
        if (!receipt) outside("The twin holds no receipt file with the file ID of the path for this expense.", "path.fileId");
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
    return outside(noAnswer);
}
