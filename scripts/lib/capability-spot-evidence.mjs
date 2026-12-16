import { isDeepStrictEqual as equal } from "node:util";

const id = value => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const links = [["project", "projectId"], ["task", "taskId"], ["tag", "tagIds"]];

export function matchesEntryFacts(entity, body) {
    if (!body || (body.description != null && typeof body.description !== "string") ||
        (entity.description !== undefined && entity.description !== Boolean(body.description?.trim()))) return false;
    return links.every(([fact, key]) => {
        const value = body[key];
        if (value != null && !(fact === "tag" ? Array.isArray(value) && value.every(id) : id(value))) return false;
        return entity[fact] === undefined || entity[fact] === Boolean(fact === "tag" ? value?.length : value);
    });
}

export function matchesSavedEntry(entity, body, entry, actor) {
    const running = entity.running === true;
    return id(actor) && id(entry?.userId) && id(entry.id) && entity.subject === (entry.userId === actor ? "self" : "other") &&
        matchesEntryFacts(entity, body) && entry.description === body.description && !entry.approvalRequestId &&
        (entity.locked !== false || entry.isLocked === false) &&
        links.every(([, key]) => equal(body[key] ?? null, entry[key] ?? null) || (key === "tagIds" && body[key] == null && entry[key]?.length === 0)) &&
        Date.parse(entry.timeInterval?.start) === Date.parse(body.start) && (running
            ? body.end == null && entry.timeInterval.end === null
            : Date.parse(body.end) > Date.parse(body.start) && Date.parse(entry.timeInterval.end) === Date.parse(body.end));
}

export function spotEntry(rows, row, action) {
    const timer = action === "timeEntries.updateForUser";
    if (row.method !== (timer ? "PATCH" : "POST") || timer !== (row.entity.running === true)) return;
    const prior = rows.slice(0, rows.indexOf(row));
    const actor = prior.find(item => item.case === "identity-entry" && item.role === row.role && item.status === 201)?.response?.userId;
    const seed = prior.findLast(item => {
        const entry = item.response;
        if (item.case !== "spot-setup" || item.method !== "POST" || item.status !== 201 || !id(entry?.workspaceId)) return false;
        const path = "/workspaces/" + entry.workspaceId + "/user/" + entry.userId + "/time-entries";
        return row.request?.path === (timer ? path : path + "/" + entry.id + "/duplicate");
    });
    if (!seed || seed.request?.path !== "/workspaces/" + seed.response.workspaceId + "/time-entries" ||
        (seed.role === row.role) !== (row.entity.subject === "self") ||
        !matchesSavedEntry(row.entity, seed.request.body, seed.response, actor)) return;
    return seed.response;
}

function corrected(field, body, saved) {
    const value = body?.[field];
    return equal(value, saved?.[field]) && (field === "description" ? typeof value === "string" && value.trim() !== "" :
        field === "tagIds" ? Array.isArray(value) && value.length > 0 && value.every(id) : id(value));
}

function timerControl(rows, row, control, entry, input) {
    const repair = rows[rows.indexOf(control) - 1];
    if (!equal(control.request, row.request) || control.response?.id !== entry.id || control.response.userId !== entry.userId ||
        Date.parse(control.response.timeInterval?.end) !== Date.parse(row.request.body?.end) ||
        repair.case !== "spot-setup" || repair.method !== "PUT" || repair.status !== 200 || repair.settings !== row.settings ||
        repair.request?.path !== "/workspaces/" + entry.workspaceId + "/time-entries/" + entry.id || repair.response?.id !== entry.id) return false;
    const body = repair.request.body;
    if (!row.entity.requiredCustomField) return corrected(input, body, control.response);
    const field = body?.customFields?.[0]?.customFieldId;
    const required = rows.slice(0, rows.indexOf(row)).findLast(item => item.case === "spot-setup" && item.settings === row.settings &&
        item.status >= 200 && item.status < 300 && item.response?.required === true && item.response.entityType === "TIMEENTRY")?.response;
    return input === "customFields" && id(field) && body.customFields.length === 1 && body.customFields[0].sourceType === "WORKSPACE" &&
        required?.id === field && required.type === (row.entity.fieldType ?? "TXT") &&
        [entry, repair.response, control.response].every(saved => Array.isArray(saved.customFieldValues) &&
            saved.customFieldValues.some(value => value?.customFieldId === field));
}

export function matchesSpotControl(rows, row, tag, entry, field) {
    const following = rows.slice(rows.indexOf(row) + 1);
    const control = following.find(item => item.case === "spot-control" && item.observed === tag) ??
        following.find(item => item.case === "spot-control" || item.case === "probe");
    if (row.observed !== tag || control?.case !== "spot-control" || !(control.status >= 200 && control.status < 300) ||
        (control.observed !== undefined && control.observed !== tag) ||
        ["role", "operationId", "settings", "method", "region", "plan", "tokenType"].some(key => row[key] !== control[key])) return false;
    if (entry) return timerControl(rows, row, control, entry, field);
    if (row.method !== "PUT") return control.observed === tag;
    const single = value => Array.isArray(value) ? value.length === 1 && value[0] : value;
    const before = single(row.request?.body), after = single(control.request?.body), saved = single(control.response);
    const target = before?.id ?? row.request?.path?.split("/").at(-1);
    return id(target) && control.request?.path === row.request.path && saved?.id === target && matchesEntryFacts(row.entity, before) &&
        Object.entries(before).every(([key, value]) => equal(after?.[key], value)) && !before[field] && corrected(field, after, saved);
}
