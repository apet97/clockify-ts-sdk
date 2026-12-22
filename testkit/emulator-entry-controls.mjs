import { isDeepStrictEqual } from "node:util";
import { entryReply, entrySecond } from "./entry-shapes.mjs";
import { assignedTask } from "./emulator-controls.mjs";

export const compactSettingsKeys = 30;

/**
 * A confirmed mutation invalidates the old snapshot for every caller, even
 * if its response omits the changed field or returns the previous values.
 * A POST that merely reads several entries never invalidates a confirmation.
 */
export function changedEntries(action, params, { body, query }, response) {
    if (action === "timeEntries.delete" || action === "timeEntries.update") return [params.timeEntryId];
    if (action === "timeEntries.updateForUser") return [response?.id];
    if (action === "timeEntries.startTimer") return Array.isArray(body) ? body.map(entry => entry?.id) : [];
    if (action === "timeEntries.markInvoiced") return Array.isArray(body?.timeEntryIds) ? body.timeEntryIds : [];
    if (action === "timeEntries.deleteMany") return [query?.["time-entry-ids"]].flat();
    return [];
}

/**
 * A POST confirms creation, not visibility. Keep a snapshot rather than
 * just an ID so an old list or a subsequent edit cannot vouch for a delete.
 */
export function rememberEntryReceipt(receipts, action, method, status, response, params, index) {
    if (status !== 200 || !action.startsWith("timeEntries.") || !["GET", "PUT", "PATCH"].includes(method) ||
        (!params.timeEntryId && !params.userId)) return;
    for (const entry of Array.isArray(response) ? response : [response]) {
        if (entry?.id && entry.timeInterval && entry.workspaceId === params.workspaceId &&
            (!params.timeEntryId || params.timeEntryId === entry.id) && (!params.userId || params.userId === entry.userId)) {
            receipts.set(entry.id, { method, status, entry: structuredClone(entry), ...(index !== undefined && { index }) });
        }
    }
}

/**
 * The approval request that decides about a user's time at an instant, or about his expenses (held "EXPENSE"): an approved one, else
 * the last one. A week can have a request for each of the two (spec/evidence/recordings/live-submissions.json rows 21 and 22).
 */
export function approvalRequest(userId, at, seed, held = "TIMESHEET") {
    const requests = (seed.approvals ?? []).filter(({ type, owner, dateRange }) => type !== (held === "EXPENSE" ? "TIMESHEET" : "EXPENSE") &&
        owner?.userId === userId && Date.parse(dateRange?.start) <= at && at <= Date.parse(dateRange?.end));
    return requests.find(row => row.status?.state === "APPROVED") ?? requests.at(-1);
}

export const isApproved = (entry, seed) => entry.approved === true || entry.approvalStatus === "APPROVED" ||
    approvalRequest(entry.userId, Date.parse(entry.start ?? entry.timeInterval?.start), seed)?.status?.state === "APPROVED";

const text = value => typeof value === "string" && value.trim().length > 0;
/** Match the workspace collector's ordering for this unordered list only. */
export function entrySettings(settings) {
    const approval = settings?.approvalSettings;
    if (!Array.isArray(approval?.approvalRoles) || !approval.approvalRoles.every(text)) return settings;
    return { ...settings, approvalSettings: { ...approval, approvalRoles: [...approval.approvalRoles].sort() } };
}

function target(rows, id) {
    if (!text(id)) return;
    const list = rows?.filter(row => row.id === id);
    if (list?.length === 1) return list[0];
}

const completeManualEntry = {
    subject: "self", mode: "manual", approved: false, locked: false, project: true,
    visibility: "public", archived: false, task: true, taskStatus: "ACTIVE", tag: true,
};

export function completeManualControl(entity) {
    if (entity?.mode !== "manual") return false;
    const { description, kiosk, ...facts } = entity;
    return (description === undefined || description === true) && (kiosk === undefined || kiosk === false) &&
        isDeepStrictEqual(facts, completeManualEntry);
}

export function completeManualPost(body) {
    if (!entrySecond(body?.start) || !entrySecond(body.end) || Date.parse(body.end) <= Date.parse(body.start) ||
        !text(body.description) || !text(body.projectId) || !text(body.taskId) ||
        !Array.isArray(body.tagIds) || body.tagIds.length !== 1 || !text(body.tagIds[0]) ||
        Object.keys(body).some(key => !["start", "end", "projectId", "taskId", "tagIds", "description", "billable"].includes(key))) return;
    if (!Object.hasOwn(body, "billable")) return "omitted";
    if (body.billable === false) return "nonbillable";
}

/**
 * Verify all of the request's foreign keys from earlier responses. A self
 * POST needs no actor ID on the wire. An existing approval needs one.
 */
export function manualPostShape(request, context) {
    const { seed, settings, userId, workspaceId } = context;
    const { body } = request;
    const variant = completeManualPost(body);
    if (!variant || settings.kioskEnabled === true || settings.automaticLock !== null ||
        settings.lockTimeEntries !== null || Object.keys(request.query ?? {}).length ||
        ["Example", "redacted"].includes(body.description) ||
        (!text(userId) && seed.approvals?.length) || isApproved({ start: body.start, userId }, seed) ||
        seed.customFields?.some(field => field.status === "VISIBLE" && field.entityType === "TIMEENTRY")) return;
    const project = target(seed.projects, body.projectId);
    const task = target(seed.tasks, body.taskId);
    const tag = target(seed.tags, body.tagIds[0]);
    if (project?.public !== true || project.archived !== false || task?.projectId !== project.id ||
        task.status !== "ACTIVE" || assignedTask(task) || tag?.archived !== false ||
        [project, task, tag].some(item => item.workspaceId != null && item.workspaceId !== workspaceId) ||
        typeof project.billable !== "boolean" || typeof task.billable !== "boolean") return;
    return [variant, project.billable, task.billable].join("/");
}

/**
 * Scope the extra DELETE controls to the previously verified entry, not
 * to every operation an owner might be able to perform on the workspace.
 */
export function ownerDeleteShape(id, request, context) {
    const { workspaceId, role, userId, settings, seed, entryReceipt } = context;
    if (role !== "owner" || !text(userId) || request.method !== "DELETE" || request.body !== undefined ||
        Object.keys(request.query ?? {}).length || settings.automaticLock !== null || settings.lockTimeEntries !== null ||
        entryReceipt?.status !== 200 || !["GET", "PUT", "PATCH"].includes(entryReceipt.method)) return;
    const entry = target(seed.entries, id);
    // The receipt is a read reply: the stored entry plus the fields every reply carries.
    if (!entry || ![entry, entryReply(entry)].some(form => isDeepStrictEqual(form, entryReceipt.entry)) || entry.workspaceId !== workspaceId ||
        !text(entry.userId) || entry.type !== "REGULAR" || entry.billable !== false || entry.isLocked !== false ||
        isApproved(entry, seed) || entry.approvalRequestId != null || entry.approvalStatus != null || entry.invoiced ||
        entry.kioskId != null || entry.customFields != null || entry.invoiceId != null || entry.isAutoTracked ||
        !Array.isArray(entry.customFieldValues) || entry.customFieldValues.length ||
        seed.customFields?.some(field => field.status === "VISIBLE" && field.entityType === "TIMEENTRY")) return;
    const interval = entry.timeInterval;
    if (!entrySecond(interval?.start) || !entrySecond(interval.end) || Date.parse(interval.end) <= Date.parse(interval.start)) return;
    if (entry.description !== null && (!text(entry.description) || ["Example", "redacted"].includes(entry.description))) return;
    const project = target(seed.projects, entry.projectId);
    const task = target(seed.tasks, entry.taskId);
    if (entry.projectId !== null && (project?.public !== true || project.archived !== false ||
        typeof project.billable !== "boolean")) return;
    if (entry.taskId !== null && (!entry.projectId || task?.projectId !== entry.projectId ||
        task.status !== "ACTIVE" || assignedTask(task) || typeof task.billable !== "boolean")) return;
    const tags = entry.tagIds;
    if (tags !== null && (!Array.isArray(tags) || tags.length > 1 ||
        (tags.length && target(seed.tags, tags[0])?.archived !== false))) return;
    const self = entry.userId === userId;
    if (!self && entry.userId.toLowerCase() === userId.toLowerCase()) return;
    return JSON.stringify([entryReceipt.method, self, project?.billable ?? null, task?.billable ?? null,
        tags === null ? null : tags.length, entry.description !== null]);
}
