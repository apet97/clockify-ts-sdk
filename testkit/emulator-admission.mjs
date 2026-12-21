import { isDeepStrictEqual } from "node:util";
import { entrySecond, fixtureFieldValue, fieldInstant as finiteInstant, utcInstant } from "./entry-shapes.mjs";
import {
    administers, assignedTask, conflictingCaller, emulatorRoles, holdsRole, managesWork, outsideTaskControls, rosterAssignment, timerStartAt,
} from "./emulator-controls.mjs";
import { compactSettingsKeys, completeManualControl, completeManualPost, entrySettings, isApproved, manualPostShape, ownerDeleteShape } from "./emulator-entry-controls.mjs";
import { calendarAction, calendarFacts } from "./emulator-calendar.mjs";
import { projectControlFacts } from "./emulator-project-controls.mjs";
import { profileFacts } from "./emulator-member-profiles.mjs";
import { fieldRequest } from "./emulator-fields.mjs";
import { roleMatrix } from "./fixtures.mjs";
import { measuredRoleAnswer, roleOperationId } from "./emulator-roles.generated.mjs";
import { assignmentFacts } from "./emulator-assignments.mjs";
import { categoryFacts } from "./emulator-categories.mjs";
import { invoiceFacts } from "./emulator-invoices.mjs";
import { expenseFacts } from "./emulator-expenses.mjs";
import { loadEmulatorModel } from "./emulator-model.mjs";
import { enabledWebhook, modeledWebhookInput } from "./emulator-webhooks.mjs";
import { plain } from "./emulator-values.mjs";

let compiled;
function model() {
    if (compiled) return compiled;
    const { canPerform, files, data, workspaceProfiles } = loadEmulatorModel();
    const manualPosts = new Map(data.manualPosts.map(([file, index, shape, role, profile, billable]) =>
        [files[file] + "#rows/" + index, { shape, role, settings: workspaceProfiles[profile].settings, billable }]));
    const ownerDeletes = new Map();
    for (const [profile, shape, file, index, prior] of data.ownerDeletes) {
        const settings = workspaceProfiles[profile].settings;
        if (!ownerDeletes.has(settings)) ownerDeletes.set(settings, new Map());
        const source = files[file] + "#rows/";
        ownerDeletes.get(settings).set(shape, { source: source + index, entryReceiptSource: source + prior });
    }
    const fieldControls = new Map();
    for (const [profile, shape, file, index, http] of data.fieldControls) {
        if (!fieldControls.has(shape)) fieldControls.set(shape, new Map());
        fieldControls.get(shape).set(workspaceProfiles[profile].settings, { source: files[file] + "#rows/" + index, http });
    }
    const outcomes = new Map();
    for (const [i, rows] of data.outcomes.entries()) {
        for (const [offset, http, code, control] of rows) {
            outcomes.set(files[i] + "#rows/" + offset, [http, code, control]);
        }
    }
    for (const row of roleMatrix.rows) {
        if (row.status !== 403 && !(row.status >= 200 && row.status < 300)) continue;
        const source = "spec/evidence/role-access-matrix.json#" + [row.profile, row.role, row.case].join("/");
        outcomes.set(source, [row.status, row.code ?? null]);
    }
    const routes = data.routes.map(([method, path, action]) => {
        const parts = path.split("/").slice(1);
        return { method, parts, action, literals: parts.filter((part) => !part.startsWith("{")).length };
    }).sort((a, b) => b.literals - a.literals);
    compiled = { canPerform, outcomes, routes, evidence: data.evidence, entryControls: data.entryControls,
        profiles: data.profiles, projectBilling: data.projectBilling, manualPosts, ownerDeletes, fieldControls,
        runningRead: files[data.runningRead[0]] + "#rows/" + data.runningRead[1] };
    return compiled;
}

export function emulatorEvidence() {
    return structuredClone(model().evidence);
}

export function measuredProjectVisibility(source, setting) {
    const receipt = model().outcomes.get(source)?.[2];
    if (receipt && receipt.setting === setting) return receipt.public;
}

/** The visibility every measured project created without `isPublic` took under this `isProjectPublicByDefault`. */
export function measuredDefaultVisibility(setting) {
    const seen = new Set();
    for (const [, , receipt] of model().outcomes.values()) {
        if (typeof setting === "boolean" && receipt?.setting === setting && typeof receipt.public === "boolean") seen.add(receipt.public);
    }
    return seen.size === 1 ? [...seen][0] : undefined;
}

export function measuredProjectBillable(role, visibility, setting, recording) {
    if (typeof setting !== "boolean" && !(setting === undefined && recording === "0.11")) return;
    return model().projectBilling[[role === "admin" ? "owner" : role, visibility ?? "omitted", setting ?? "compact"].join("/")];
}

export function measuredReport(source) {
    return model().outcomes.get(source)?.[2]?.report;
}

export function measuredEntryBillable(source) {
    return model().manualPosts.get(source)?.billable;
}

export function emulatorProfile({ settings, recordedSettings }, lock) {
    if (recordedSettings !== undefined && recordedSettings !== "0.11") throw new TypeError("Unknown settings recording format.");
    if (settings !== undefined) return { settings: structuredClone(settings), recordedSettings };
    const { compact, current } = model().profiles;
    if (lock || recordedSettings || !current) {
        return { settings: structuredClone(lock ?? compact), recordedSettings: "0.11" };
    }
    return { settings: structuredClone(current) };
}

export function emulatorSettings({ recordedSettings } = {}) {
    return emulatorProfile({ recordedSettings }).settings;
}

function unknown(reason, action) {
    return { ...(action && { action }), status: "unknown", evidence: "none", http: null, code: null, reason };
}

const validActor = ({ role, roles }) => roles === undefined && emulatorRoles.includes(role);

/** Permission and status only. Do not manufacture an HTTP response for a documented plan rule. */
export function predictClockifyResponse(action, context) {
    if (!plain(context)) return unknown("Supply a capability context.", action);
    if (context.recordedSettings !== undefined && context.recordedSettings !== "0.11") {
        return unknown("Unknown settings recording format.", action);
    }
    const { role, ...facts } = context;
    if ((role !== undefined || context.roles !== undefined) && !validActor(context)) return unknown("Invalid emulator role.", action);
    const { canPerform, outcomes } = model();
    const decision = canPerform(action, role?.includes("+") ? { ...facts, roles: role.split("+") } : context);
    const httpSource = decision.evidence === "inferred" ? inferredReceipt(role, decision, outcomes) : undefined;
    const [http, code] = outcomes.get(decision.evidence === "observed" ? decision.source : httpSource) ?? [null, null];
    if (decision.status === "unknown" && role !== undefined) {
        const measured = measuredDenial(action, role, context.settings);
        if (measured) return measured;
    }
    return { action, ...decision, http, code, ...(httpSource && { httpSource }) };
}

/**
 * A refusal from the generated role x setting table (spec/model/roles.json) when the rule model
 * has no answer. Only a measured denial answers; otherwise the result stays unknown.
 */
function measuredDenial(action, role, settings = {}) {
    const operationId = roleOperationId(action);
    if (operationId === action || !plain(settings)) return undefined;
    const nested = plain(settings.entityCreationPermissions) ? settings.entityCreationPermissions : {};
    const answer = measuredRoleAnswer(operationId, role, { ...nested, ...settings });
    if (answer.decision !== "deny" || !answer.denial) return undefined;
    return { action, status: "restricted", evidence: "observed", source: answer.denial.source,
        http: answer.denial.status, code: answer.denial.code ?? null, reason: "Measured role answer." };
}

function inferredReceipt(role, { status, match }, outcomes) {
    if (role === "admin" && !match.creationControls && outcomes.has(match.corroboratingCase)) return match.corroboratingCase;
    if (!match.combinedEvidence) return;
    const answers = Object.values(match.combinedEvidence);
    if (answers.some(answer => answer.evidence !== "observed" || !outcomes.has(answer.source))) return;
    const matching = answers.filter(answer => answer.status === status).map(answer => answer.source);
    const replies = new Set(matching.map(receipt => outcomes.get(receipt).slice(0, 2).join("/")));
    if (replies.size === 1) return matching[0];
}

function parsePath(path) {
    if (typeof path !== "string" || !path.startsWith("/") || /[?#\\]/.test(path)) return;
    try {
        const parts = path.replace(/^\/api\/v1\//, "/").split("/").slice(1).map(decodeURIComponent);
        if (parts.every((p) => p && p !== "." && p !== ".." && !/[\/\\]/.test(p))) return parts;
    } catch {
        return;
    }
}

export function matchRoute(request) {
    const parts = parsePath(request?.path);
    if (!parts) return;
    for (const route of model().routes) {
        if (route.method !== request.method || route.parts.length !== parts.length) continue;
        const params = {};
        if (route.parts.every((part, i) => {
            if (!part.startsWith("{")) return parts[i] === part;
            params[part.slice(1, -1)] = parts[i];
            return true;
        })) return { action: route.action, params };
    }
}

const nonempty = (text) => typeof text === "string" && text.trim().length > 0;
const only = (value, keys) => plain(value) && Object.keys(value).every((key) => keys.includes(key));
const missing = "The request or seed lacks a verified target or falls outside a recorded control.";
function byId(seed, table, id) {
    if (!nonempty(id)) return;
    const candidates = seed[table]?.filter((row) => row.id === id);
    if (candidates?.length === 1) return candidates[0];
}
function subject(actor, target) {
    if (!nonempty(actor) || !nonempty(target)) return;
    if (actor === target) return "self";
    if (actor.toLowerCase() !== target.toLowerCase()) return "other";
}

function projectFacts(project, { userId, role, seed }, management = true) {
    if (typeof project?.public !== "boolean" || typeof project.archived !== "boolean") return;
    const facts = { visibility: project.public ? "public" : "private", archived: project.archived };
    if (management) {
        if (administers(role)) facts.managed = true;
        else if (holdsRole(role, "project_manager")) {
            const roles = byId(seed, "users", userId)?.roles;
            const manager = Array.isArray(roles) && roles.find((r) => r?.role === "PROJECT_MANAGER");
            if (!Array.isArray(manager?.entities) || !manager.entities.every(item => nonempty(item?.id) &&
                (item.type === undefined || item.type === "PROJECT") &&
                (item.entityType === undefined || item.entityType === "PROJECT"))) return;
            facts.managed = manager.entities.some(item => item.id === project.id);
        } else facts.managed = false;
    }
    if (!project.public) {
        if (!userId || !Array.isArray(project.memberships) || project.userGroups?.length ||
            !project.memberships.every(item => nonempty(item?.userId) && item.membershipStatus === "ACTIVE")) return;
        facts.projectMember = project.memberships.some(item => item.userId === userId);
    }
    return facts;
}

function creationGrant(action, settings, scope) {
    const key = action === "tasks.create" ? "onlyAdminsCreateTask" :
        action === "tags.create" ? "onlyAdminsCreateTag" : "onlyAdminsCreateProject";
    if (settings?.[key] && typeof scope.teamManagerCreation === "boolean") {
        return { teamManagerCreation: scope.teamManagerCreation };
    }
    return {};
}

function confirmedRelationship({ scope, seed, userId, workspaceId }, targetId) {
    if (typeof scope.managedUser !== "boolean" || !nonempty(targetId) || scope.userId !== targetId) return false;
    if (seed.groups?.some(group => group.id === targetId) ||
        (seed.users?.some(user => user.id === targetId) && !rosterAssignment(seed.users, targetId, workspaceId))) return false;
    const manager = byId(seed, "users", userId)?.roles?.find(binding => binding.role === "TEAM_MANAGER");
    if (manager?.entities === undefined) return true;
    const direct = manager.entities;
    if (!Array.isArray(direct) || !direct.every(item => nonempty(item?.id) &&
        (item.type === undefined || item.type === "USER") && (item.entityType === undefined || item.entityType === "USER") &&
        rosterAssignment(seed.users ?? [], item.id, workspaceId) && !seed.groups?.some(group => group.id === item.id))) return false;
    return direct.some(item => item.id === targetId) === scope.managedUser;
}

function managerFacts(facts, ctx, writeTarget) {
    if (facts.subject !== "other" || !managesWork(ctx.role)) return facts;
    if (ctx.settings.onlyAdminsSeeAllTimeEntries || ctx.scope.managerEntryVisibility !== undefined) {
        // Model decisions may answer without the manager's unrecorded permission when the observed outcomes agree.
        if (!ctx.scope.managerEntryVisibility) return ctx.decisions === "model" && ctx.scope.managerEntryVisibility === undefined ? facts : undefined;
        facts.managerEntryVisibility = ctx.scope.managerEntryVisibility;
    }
    if (writeTarget !== undefined && holdsRole(ctx.role, "team_manager") && ctx.scope.managedUser !== undefined) {
        if (!confirmedRelationship(ctx, writeTarget)) return;
        facts.managedUser = ctx.scope.managedUser;
    }
    return facts;
}

function customFieldFacts(field, action, entry, ctx) {
    if (field.entityType !== "TIMEENTRY" || field.status !== "VISIBLE" || typeof field.required !== "boolean" ||
        field.onlyAdminCanEdit || field.workspaceDefaultValue != null || field.defaultValue != null ||
        ctx.scope.kiosk !== false || entry.taskId || entry.tagIds?.length || !nonempty(entry.description) ||
        !["TXT", "NUMBER", "LINK", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE", "CHECKBOX"].includes(field.type)) return;
    const facts = { requiredCustomField: field.required, kiosk: false, task: false };
    if (field.type !== "TXT" || action === "timeEntries.createForUser") {
        facts.fieldType = field.type;
        facts.fieldTarget = field.entityType;
    }
    if (field.type === "CHECKBOX") {
        if (field.workspaceDefaultValue !== null) return;
        facts.checkboxDefault = null;
    }
    const supplied = entry.customFields;
    if (action !== "timeEntries.createForUser") return supplied === undefined ? facts : undefined;
    if (supplied === undefined) return { ...facts, customFieldSupplied: false };
    if (!Array.isArray(supplied) || supplied.length !== 1 || supplied[0]?.customFieldId !== field.id ||
        supplied[0].sourceType !== "WORKSPACE") return;
    const { value } = supplied[0];
    if (!fixtureFieldValue(field, value)) return;
    if (field.type === "CHECKBOX") facts.customFieldChecked = value;
    return { ...facts, customFieldSupplied: true };
}

function attachments(entry, seed, missingProjectControl = false) {
    if (entry.tagIds != null && (!Array.isArray(entry.tagIds) || entry.tagIds.length > 1 ||
        entry.tagIds.some((id) => byId(seed, "tags", id)?.archived !== false))) return;
    const facts = { task: Boolean(entry.taskId), tag: Boolean(entry.tagIds?.length) };
    if (entry.taskId) {
        const task = byId(seed, "tasks", entry.taskId);
        if (!task?.status) return;
        if (!entry.projectId && missingProjectControl) {
            const parent = byId(seed, "projects", task.projectId);
            if (task.status !== "ACTIVE" || !parent?.public || parent.archived !== false) return;
        } else if (!entry.projectId || task.projectId !== entry.projectId) return;
        facts.taskStatus = task.status;
    }
    return facts;
}

function controlledEntry(action, entry, body, ctx, base, links) {
    const { seed, settings, scope } = ctx;
    const update = action === "timeEntries.update" || action === "timeEntries.startTimer";
    const duplicate = action === "timeEntries.duplicate";
    const target = update ? body : entry;
    const description = nonempty(target.description);
    const project = Boolean(target.projectId);
    if (entry.billable || target.billable || target.customFields || base.locked) return;
    if (update) {
        if (!links.task || !links.tag || links.taskStatus !== "ACTIVE" || !nonempty(entry.description) ||
            (target.projectId && target.projectId !== entry.projectId) || (target.taskId && target.taskId !== entry.taskId) ||
            (target.tagIds?.length && target.tagIds[0] !== entry.tagIds[0])) return;
        const original = byId(seed, "projects", entry.projectId);
        if (!original?.public || original.archived !== false) return;
    }
    const submitted = update ? attachments(target, seed) : links;
    if (!submitted) return;
    const facts = { ...base, project, ...submitted };
    if (project) {
        const project = projectFacts(byId(seed, "projects", target.projectId), ctx, false);
        if (project?.visibility !== "public" || project.archived) return;
        Object.assign(facts, project);
    }
    const complete = submitted.tag && submitted.task && description;
    if (base.mode === "manual" && (settings.timeTrackingMode === "STOPWATCH_ONLY" ||
        (scope.kiosk === undefined && settings.kioskEnabled === undefined))) {
        if (complete && project && submitted.taskStatus === "ACTIVE" && completeManualPost(body)) return facts;
        return;
    }
    if (action === "timeEntries.delete" || action === "timeEntries.deleteMany" ||
        action === "timeEntries.markInvoiced" || duplicate) {
        if (!complete && duplicate) facts.description = description;
    } else if (base.subject === "other" || (complete && (facts.running || facts.mode === "timer"))) {
        if (!complete) return;
        if (settings.forceDescription) facts.description = true;
    } else {
        if (scope.kiosk !== false) return;
        Object.assign(facts, { description, kiosk: false });
    }
    return managerFacts(facts, ctx, entry.userId);
}

/**
 * A full-body update, as the SDK's `timeEntryUpdate.body` writes it, carries `customFields: []` for an entry with no
 * custom-field values. In a workspace without time-entry custom fields that list writes nothing, so it is decided as the
 * same update without it. Any non-empty list, or any time-entry custom field in the workspace, stays undecided.
 */
function withoutEmptyFields(action, entry, body, seed) {
    if (action !== "timeEntries.update" || !plain(body) || !Array.isArray(body.customFields) || body.customFields.length ||
        entry.customFieldValues?.length || seed.customFields?.some((field) => field.entityType === "TIMEENTRY")) return body;
    const rest = { ...body };
    delete rest.customFields;
    return rest;
}

function entryFacts(action, entry, body, ctx) {
    const { seed, settings, userId, scope, role } = ctx;
    if (seed.customFields?.some(field => field.entityType === "TIMEENTRY" &&
        (field.status !== "VISIBLE" || (field.projectDefaultValues != null &&
            (!Array.isArray(field.projectDefaultValues) || field.projectDefaultValues.length))))) return;
    const create = action === "timeEntries.create";
    const forUser = action === "timeEntries.createForUser";
    const stop = action === "timeEntries.updateForUser";
    const update = action === "timeEntries.update";
    const bulk = action === "timeEntries.startTimer";
    const read = action === "timeEntries.get" || action === "timeEntries.getMultipleTimeEntries";
    const interval = create || forUser ? entry : entry?.timeInterval;
    // Clockify accepted a new entry whose end equals its start, with duration PT0S (spec/evidence/recordings/input-limits.json,
    // duration-zero); other collapsed intervals stay unmeasured.
    if (!entrySecond(interval?.start) || (interval.end != null && (!entrySecond(interval.end) ||
        Date.parse(interval.end) < Date.parse(interval.start) || (!create && Date.parse(interval.end) === Date.parse(interval.start))))) return;
    if (stop && (interval.end || !utcInstant(body.end) ||
        Math.floor(Date.parse(body.end) / 1000) * 1000 <= Date.parse(interval.start))) return;
    if ((update || bulk) && (!entrySecond(body.start) || !entrySecond(body.end) ||
        Date.parse(body.end) <= Date.parse(body.start))) return;
    if (!create && !stop && !interval.end) return;
    if ((entry.type && entry.type !== "REGULAR") || (body.type !== undefined && body.type !== "REGULAR")) return;
    const owner = create ? "self" : subject(userId, entry.userId);
    if (!owner) return;
    const locked = entry.isLocked === true || Date.parse(interval.start) < Date.parse(settings.lockTimeEntries);
    const facts = { subject: owner, approved: isApproved(entry, seed), locked, project: Boolean(entry.projectId) };
    if (facts.approved) {
        if (update) {
            const same = body.projectId === entry.projectId && body.taskId === entry.taskId &&
                body.billable === entry.billable && body.description === entry.description &&
                Date.parse(body.start) === Date.parse(interval.start) && Date.parse(body.end) === Date.parse(interval.end) &&
                JSON.stringify(body.tagIds ?? []) === JSON.stringify(entry.tagIds ?? []) &&
                (body.type ?? "REGULAR") === (entry.type ?? "REGULAR") && !body.customFields;
            if (!same) return;
            facts.unchanged = true;
        }
        return { ...facts, task: Boolean(entry.taskId), billable: entry.billable };
    }
    if (create) facts.mode = interval.end ? "manual" : "timer";
    if (stop) facts.running = true;
    if (update || bulk) {
        if ((Date.parse(body.start) < Date.parse(settings.lockTimeEntries)) !== locked ||
            isApproved({ ...body, userId: entry.userId }, seed)) return;
    }
    const missingProject = create && !entry.projectId && Boolean(entry.taskId) &&
        settings.forceProjects === true && settings.forceTasks === true;
    const links = attachments(entry, seed, missingProject);
    if (!links) return;
    const fields = seed.customFields?.filter((f) => f.entityType === "TIMEENTRY" && f.status === "VISIBLE") ?? [];
    const fieldControl = fields.length && (create || stop || forUser);
    if (fields.length && (update || bulk || action === "timeEntries.duplicate")) return;
    if (model().entryControls && !fields.length && !missingProject && (
        ((forUser || update || bulk || action === "timeEntries.delete" || action === "timeEntries.deleteMany" ||
            action === "timeEntries.markInvoiced") && (links.task || links.tag)) ||
        ((create || stop) && (links.tag || (settings.forceTags && links.task)) && !locked) ||
        (action === "timeEntries.duplicate" && (links.task || links.tag || settings.forceTags || settings.forceTasks ||
            settings.forceProjects || settings.forceDescription))
    )) return controlledEntry(action, entry, body, ctx, facts, links);
    if (entry.projectId) {
        const managed = !create && !stop && !read && !fieldControl;
        const project = projectFacts(byId(seed, "projects", entry.projectId), ctx, managed);
        if (!project) return;
        Object.assign(facts, project);
        if (managed) delete facts.project;
    }
    if (fieldControl) {
        if (fields.length !== 1) return;
        const field = customFieldFacts(fields[0], action, entry, ctx);
        return field && { ...facts, ...field };
    }
    if (entry.customFields || ((create || forUser) && entry.customFieldValues)) return;
    if (update && !entry.projectId && owner === "self" && settings.timeTrackingMode === "STOPWATCH_ONLY") {
        if (!links.task && !links.tag && entry.billable === false && body.billable === false &&
            nonempty(entry.description) && nonempty(body.description) && entry.description !== body.description &&
            Date.parse(body.start) === Date.parse(interval.start) && Date.parse(body.end) === Date.parse(interval.end) &&
            only(body, ["start", "end", "description", "billable"])) return facts;
        return;
    }
    if (create || stop) {
        if (links.task || settings.forceTasks) facts.task = links.task;
        if (links.task) facts.taskStatus = links.taskStatus;
        if (links.tag || settings.forceTags) facts.tag = links.tag;
        if (create && (settings.forceDescription || !nonempty(entry.description))) facts.description = nonempty(entry.description);
        if (settings.forceTags || settings.forceDescription) {
            if (scope.kiosk !== false) return;
            facts.kiosk = false;
        }
        if (entry.billable === true) {
            facts.billable = true;
            if (settings.onlyAdminsCanChangeBillableStatus && managesWork(role)) {
                if (typeof scope.managerBillableEdit !== "boolean") return;
                facts.managerBillableEdit = scope.managerBillableEdit;
            }
        }
    } else if (update && !entry.projectId && owner === "self" && typeof body.billable === "boolean") {
        if (typeof entry.billable !== "boolean") return;
        facts.billable = entry.billable;
        facts.changesBillable = body.billable !== entry.billable;
        if (settings.onlyAdminsCanChangeBillableStatus && managesWork(role)) {
            if (typeof scope.managerBillableEdit !== "boolean") return;
            facts.managerBillableEdit = scope.managerBillableEdit;
        }
    } else if ((!read && (links.task || links.tag)) || (forUser && entry.billable === true)) return;
    if ((update || bulk) && ((entry.projectId ?? null) !== (body.projectId ?? null) ||
        body.taskId || body.tagIds?.length || body.customFields?.length)) return;
    return managerFacts(facts, ctx, read ? undefined : entry.userId);
}

function timerFacts(body, facts, ctx) {
    const mode = ctx.settings.timeTrackingMode;
    const timerStart = timerStartAt(body, facts, ctx.now);
    const { current, compact } = model().profiles;
    const timed = current && (ctx.recordedSettings !== "0.11" ||
        Object.keys(current).some(key => !Object.hasOwn(compact, key) && Object.hasOwn(ctx.settings, key)));
    if (timed && timerStart && (mode === "DEFAULT" || mode === "STOPWATCH_ONLY")) {
        return { ...facts, timerStart };
    }
    if (mode !== "STOPWATCH_ONLY") return facts;
}

function timeFacts(action, params, query, body, ctx) {
    const { userId, seed } = ctx;
    if (action === "timeEntries.listInProgress") {
        if (managesWork(ctx.role) &&
            (ctx.settings.onlyAdminsSeeAllTimeEntries || ctx.scope.managerEntryVisibility !== undefined)) {
            if (!ctx.scope.managerEntryVisibility) return ctx.decisions === "model" && ctx.scope.managerEntryVisibility === undefined ? {} : undefined;
            return { managerEntryVisibility: ctx.scope.managerEntryVisibility };
        }
        return {};
    }
    if (action === "timeEntries.listForUser") {
        const target = subject(userId, params.userId);
        if (!target) return;
        if (query.task && seed.tasks?.some(task => task.id === query.task && assignedTask(task))) return;
        const entity = { subject: target };
        if (query.project) {
            const project = projectFacts(byId(seed, "projects", query.project), ctx, false);
            if (!project) return;
            Object.assign(entity, project, { project: true });
        }
        return managerFacts(entity, ctx);
    }
    if (action === "timeEntries.create" || action === "timeEntries.createForUser") {
        if (action === "timeEntries.createForUser" && params.userId !== userId &&
            !rosterAssignment(seed.users ?? [], params.userId, params.workspaceId)) return;
        if (Object.keys(body).some((key) => !["start", "end", "description", "type", "billable", "projectId",
            "taskId", "tagIds", "customFields"].includes(key))) return;
        if ((body.billable !== undefined && typeof body.billable !== "boolean") ||
            (body.description !== undefined && typeof body.description !== "string") ||
            (body.projectId != null && !nonempty(body.projectId)) || (body.taskId != null && !nonempty(body.taskId))) return;
        if (!body.end && seed.entries?.some((r) => r.userId === userId && r.timeInterval?.end == null)) return;
        const facts = entryFacts(action, { ...body, userId: params.userId ?? userId }, body, ctx);
        return action === "timeEntries.create" && body.end == null ? timerFacts(body, facts, ctx) : facts;
    }
    if (action === "timeEntries.updateForUser") {
        const timers = seed.entries?.filter((e) => e.userId === params.userId && e.timeInterval?.end === null);
        if (timers?.length !== 1 || Object.keys(body).some((k) => k !== "end")) return;
        return entryFacts(action, timers[0], body, ctx);
    }
    const bulk = action === "timeEntries.startTimer";
    const pair = action === "timeEntries.deleteMany" || action === "timeEntries.markInvoiced";
    if (bulk && (!Array.isArray(body) || body.length !== 1 || !plain(body[0]) || body[0].billable !== false ||
        Object.keys(body[0]).some((key) => !["id", "start", "end", "description", "billable", "projectId", "taskId"].includes(key)))) return;
    const ids = action === "timeEntries.deleteMany" ? query["time-entry-ids"] : bulk ? [body[0].id] :
        params.timeEntryId ? [params.timeEntryId] : body.timeEntryIds;
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) return;
    const targets = ids.map((id) => byId(seed, "entries", id));
    if (targets.some((r) => !r || (params.userId && params.userId !== r.userId))) return;
    if (bulk && targets[0].billable !== false) return;
    if (pair && (targets.length !== 2 || targets.some((r) => r.userId !== targets[0].userId ||
        r.projectId !== targets[0].projectId || r.taskId !== targets[0].taskId ||
        JSON.stringify(r.tagIds ?? []) !== JSON.stringify(targets[0].tagIds ?? []) || !nonempty(r.description) ||
        r.invoiceId || r.invoiced || r.billable !== false))) return;
    if (action === "timeEntries.markInvoiced" && (typeof body.invoiced !== "boolean" ||
        Object.keys(body).some((key) => !["timeEntryIds", "invoiced"].includes(key)))) return;
    const facts = targets.map((r) => entryFacts(action, r, bulk ? body[0] : withoutEmptyFields(action, r, body, ctx.seed), ctx));
    if (!facts[0] || facts.some((r) => JSON.stringify(r) !== JSON.stringify(facts[0]))) return;
    if (action === "timeEntries.markInvoiced") return { ...facts[0], invoiced: body.invoiced };
    return facts[0];
}

function emptyGroup(group) {
    return Array.isArray(group?.userIds) && group.userIds.length === 0 &&
        (group.teamManagers == null || (Array.isArray(group.teamManagers) && !group.teamManagers.length));
}

function groupFacts(verb, params, query, body, seed) {
    if (verb === "list") {
        if (query.name === undefined) return {};
        if (!nonempty(query.name)) return;
        const targets = seed.groups?.filter((group) => group.name === query.name) ?? [];
        if (!targets.length) return {};
        if (targets.length === 1 && emptyGroup(targets[0])) return { empty: true };
        return;
    }
    if (!["create", "update", "delete"].includes(verb)) return;
    if (verb !== "delete" && (!only(body, ["name"]) || !nonempty(body.name) ||
        seed.groups?.some((group) => group.name === body.name))) return;
    if (verb === "create") return {};
    if (seed.projects?.some(project => Array.isArray(project.memberships) &&
        project.memberships.some(item => item?.userId === params.groupId))) return;
    if ([...seed.policies ?? [], ...seed.holidays ?? []].some(item => item.userGroupIds?.includes?.(params.groupId))) return;
    if (emptyGroup(byId(seed, "groups", params.groupId))) return { empty: true };
}

export function privateSummary(report) {
    return only(report, ["id", "name", "userId", "workspaceId", "isPublic", "type", "visibleToUsers", "visibleToUserGroups"]) &&
        report.type === "SUMMARY" && report.isPublic === false && nonempty(report.userId) &&
        [report.visibleToUsers, report.visibleToUserGroups].every((value) =>
            value === null || (Array.isArray(value) && value.length === 0));
}

function summaryInput(body) {
    const { filter } = body;
    return only(body, ["name", "isPublic", "type", "filter"]) &&
        nonempty(body.name) && body.type === "SUMMARY" && body.isPublic === false &&
        only(filter, ["exportType", "dateRangeStart", "dateRangeEnd", "summaryFilter"]) &&
        filter.exportType === "JSON_V1" && finiteInstant(filter.dateRangeStart) && finiteInstant(filter.dateRangeEnd) &&
        Date.parse(filter.dateRangeEnd) - Date.parse(filter.dateRangeStart) === 7 * 86400000 &&
        only(filter.summaryFilter, ["groups"]) && Array.isArray(filter.summaryFilter.groups) &&
        filter.summaryFilter.groups.length === 1 && filter.summaryFilter.groups[0] === "USER";
}

const flag = value => value === "true" || value === "false";
const positive = value => typeof value === "string" && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
const size = value => positive(value) && Number(value) <= 200;
const page = { page: positive, "page-size": size };
const named = { ...page, name: nonempty };
const searchable = { ...named, "strict-name-search": flag };
const singleId = value => nonempty(value) && !value.includes(",");
export const listInstant = utcInstant;
/** A list bound: a UTC instant, or one written with a numeric offset (measured with +02:00 and -05:00). */
const listBound = value => utcInstant(value) || (typeof value === "string" && /[+-]\d{2}:\d{2}$/.test(value) &&
    utcInstant(value.slice(0, -6) + "Z") && Number.isFinite(Date.parse(value)));
export const membershipStates = ["PENDING", "ACTIVE", "DECLINED", "INACTIVE"];
export const defaultAccounts = ["ACTIVE", "PENDING_EMAIL_VERIFICATION", "NOT_REGISTERED"];
export const accountStates = [...defaultAccounts, "LIMITED", "DELETED", "LIMITED_DELETED"];
const listQueries = {
    "users.list": { ...named, email: nonempty, "include-roles": flag,
        status: value => value === "ALL" || membershipStates.includes(value),
        memberships: value => value === "NONE" || value === "WORKSPACE",
        "account-statuses": value => accountStates.includes(value) },
    "tasks.list": { ...searchable, "is-active": flag },
    "projects.list": { ...searchable, archived: flag, "is-template": flag, billable: value => value === "true",
        access: value => ["PUBLIC", "PRIVATE"].includes(value), hydrated: value => value === "false" },
    "clients.list": { ...named, archived: flag },
    "tags.list": { ...searchable, archived: flag, "excluded-ids": singleId },
    "userGroups.list": { ...named, includeTeamManagers: flag },
    "sharedReports.list": { page: positive, pageSize: size, sharedReportsFilter: value => value === "ALL" },
    "timeEntries.listInProgress": page,
    "timeEntries.listForUser": { ...page, description: nonempty, start: listBound, end: listBound,
        project: singleId, task: singleId, tags: singleId, "project-required": flag, "task-required": flag,
        "in-progress": value => value === "true", hydrated: value => value === "false",
        timeViewMode: value => value === "TIME_SENSITIVE_VIEW" },
    "timeOffPolicies.list": { ...named, status: value => ["ACTIVE", "ARCHIVED", "ALL"].includes(value) },
    "holidays.list": page,
};

const simpleReads = new Set([
    "workspaces.get", "users.list", "users.filterWorkspaceUsers", "projects.list", "clients.list", "tags.list",
    "timeOff.list", "timeOffPolicies.list", "holidays.list",
    "sharedReports.list", "reports.attendance", "expenseReport.generateDetailedReportV1",
    "scheduling.list", "scheduling.listPerProject", "schedulingDeprecated.getProjectTotals", "scheduling.getUsersCapacityFiltered",
]);

/** Who a stored or requested time-off policy covers, in the model's vocabulary. */
function policyScope(policy, seed) {
    const users = policy.userIds ?? policy.users?.ids ?? [];
    const groups = policy.userGroupIds ?? policy.userGroups?.ids ?? [];
    if (policy.everyoneIncludingNew || users.length) return "members";
    if (!groups.length) return "none";
    if (groups.every(id => byId(seed, "groups", id)?.userIds?.length === 0)) return "emptyGroup";
    return "members";
}

// Policies outside the recorded empty-group controls: facts from the request or the stored policy.
function policyFacts(action, params, { body = {} }, { seed }) {
    if (!action.startsWith("timeOffPolicies.") && action !== "balances.listForPolicy") return;
    const policy = action === "timeOffPolicies.create" ? body : byId(seed, "policies", params.policyId);
    if (!plain(policy) || (action === "timeOffPolicies.create" && !nonempty(body.name))) return;
    const scope = policyScope(policy, seed);
    return { policyScope: scope, archived: policy.archived === true };
}

const timeOffActions = new Set(["timeOff.submit", "timeOff.submitForUser", "timeOff.withdraw", "timeOff.changeTimeOffRequestStatus",
    "balances.update", "balanceAssignment.createBalanceAssignment", "balanceAssignment.updateBalanceAssignment",
    "balanceAssignment.deleteBalanceAssignment"]);

function timeOffFacts(action, params, request, ctx) {
    const { seed, userId } = ctx;
    if (action.startsWith("timeOff.") && !byId(seed, "policies", params.policyId)) return;
    if (action === "timeOff.withdraw" || action === "timeOff.changeTimeOffRequestStatus") {
        const row = byId(seed, "timeOffRequests", params.requestId);
        const actor = row && subject(userId, row.userId);
        return actor ? { subject: actor, approvalState: row.status?.statusType } : undefined;
    }
    if (action === "timeOff.submitForUser") {
        const actor = subject(userId, params.userId);
        return actor ? { subject: actor } : undefined;
    }
    return {};
}

function templateFacts(verb, params, { body, query = {} }, { seed }) {
    if (verb === "getTemplates") return Object.keys(query).every(key => ["name", "page", "page-size"].includes(key)) ? {} : undefined;
    if (verb === "createMany") {
        if (!Array.isArray(body) || !body.length) return { empty: true };
        const project = byId(seed, "projects", body[0]?.projectsAndTasks?.[0]?.projectId);
        if (!project || !nonempty(body[0].name)) return;
        return { empty: false, project: true, visibility: project.public ? "public" : "private", archived: project.archived === true };
    }
    const row = byId(seed, "templates", params.templateId);
    const project = row && byId(seed, "projects", row.projectsAndTasks?.[0]?.projectId);
    if (!row) return;
    return { empty: false, project: Boolean(project), ...(project && { visibility: project.public ? "public" : "private",
        archived: project.archived === true }) };
}

function requestFacts({ action, params }, request, ctx) {
    const { seed, settings, scope, userId } = ctx;
    const { query = {}, body = {} } = request;
    if (!plain(query) || (!plain(body) && !(["timeEntries.startTimer", "templateDeprecated.createMany"].includes(action) && Array.isArray(body)))) return;
    if (outsideTaskControls(action, params, request, seed)) return;
    const filters = listQueries[action];
    if (filters && (!Object.entries(query).every(([key, value]) => Object.hasOwn(filters, key) && filters[key](value)) ||
        (query.start && query.end && Date.parse(query.start) > Date.parse(query.end)))) return;
    if (simpleReads.has(action)) return {};
    if (action === "templateDeprecated.getTemplates") {
        return projectControlFacts(action, params, request, ctx) ??
            (ctx.decisions === "model" ? templateFacts("getTemplates", params, request, ctx) : undefined);
    }
    if (action.startsWith("timeEntries.")) return timeFacts(action, params, query, body, ctx);
    const [resource, verb] = action.split(".");
    if (["invoices", "invoicePayments", "invoiceItems", "invoiceSettings"].includes(resource)) {
        return invoiceFacts(action, params, request, ctx);
    }
    if (calendarAction(action)) {
        const facts = calendarFacts(action, params, request, ctx) ?? (ctx.decisions === "model" ? policyFacts(action, params, request, ctx) : undefined);
        return facts && managerFacts(facts, ctx);
    }
    // Answered from state only when the caller asked for model decisions.
    if (ctx.decisions === "model" && timeOffActions.has(action)) return timeOffFacts(action, params, request, ctx);
    if (ctx.decisions === "model" && resource === "templateDeprecated") return templateFacts(verb, params, request, ctx);
    if (resource === "userGroups") return groupFacts(verb, params, query, body, seed);
    if (resource === "sharedReports") {
        if (verb !== "delete" && !summaryInput(body)) return;
        if (verb === "create") return { visibility: "private" };
        const target = byId(seed, "sharedReports", params.sharedReportId);
        if (!privateSummary(target)) return;
        const actor = subject(userId, target.userId);
        if (actor) return managerFacts({ visibility: "private", subject: actor }, ctx);
        return;
    }
    if (resource === "entityChangesExperimental") return query.type ? { changes: query.type } : undefined;
    if (action === "users.removeRole" || action === "workspaces.updateUserStatus") return adminTarget(action, params, query, body, ctx);
    if (action === "approvals.list") return { approvalState: query.status };
    if (resource === "memberProfiles" || action === "users.updateUserCustomFieldValue") {
        const facts = profileFacts(action, params, request, ctx);
        return facts && managerFacts(facts, ctx, verb === "get" ? undefined : params.userId);
    }
    if (["users.findUserTeamManagers", "balances.getForUser", "scheduling.getUserCapacity",
        "holidays.listInPeriod"].includes(action)) {
        const target = subject(userId, params.userId ?? query["assigned-to"] ?? userId);
        return target ? managerFacts({ subject: target }, ctx) : undefined;
    }
    if (["tags.create", "clients.create", "projects.create"].includes(action)) {
        if (!nonempty(body.name) || body.hourlyRate || body.costRate || body.memberships || body.userGroups ||
            body.currencyId || body.tasks) return;
        const grant = creationGrant(action, settings, scope);
        if (action !== "projects.create") return grant;
        if (body.billable !== undefined && (!administers(ctx.role) || body.isPublic !== true ||
            typeof body.billable !== "boolean")) return;
        if (body.isPublic === undefined) return { ...grant, usesProjectDefault: true };
        if (body.isPublic === false) return { ...grant, visibility: "private" };
        if (body.isPublic === true) return grant;
        return;
    }
    if (resource === "scheduling" && ["createRecurring", "updateRecurring", "copy", "deleteRecurring", "changeRecurringPeriod"].includes(verb)) {
        return assignmentFacts(verb, params, query, body, ctx, projectFacts);
    }
    if (resource === "expenseCategories") return categoryFacts(verb, params.categoryId, query, body, seed);
    if (["clients", "tags"].includes(resource)) {
        const id = params.tagId ?? params.clientId;
        const record = byId(seed, resource, id);
        if (verb === "update" && !nonempty(body.name)) return;
        return typeof record?.archived === "boolean" ? { archived: record.archived } : undefined;
    }
    if (params.projectId && ["projects", "tasks", "scheduling"].includes(resource)) {
        const project = byId(seed, "projects", params.projectId);
        const facts = projectFacts(project, ctx);
        if (!facts) return;
        if (resource === "tasks") {
            if (verb === "create") {
                const grant = creationGrant(action, settings, scope);
                if (!nonempty(body.name) || !grant) return;
                return { ...facts, ...grant };
            }
            if (verb === "list") return facts;
            const task = byId(seed, "tasks", params.taskId);
            if (!task?.status || task.projectId !== project.id) return;
            return { ...facts, taskStatus: task.status };
        }
        if (resource === "projects") {
            if (verb === "update" && (!nonempty(body.name) || body.hourlyRate || body.costRate ||
                body.memberships || (body.isPublic != null && body.isPublic !== project.public))) return;
            if (["updateTemplate", "setMembers", "updateMemberships"].includes(verb)) {
                return projectControlFacts(action, params, request, ctx, facts);
            }
            if (params.userId) return { ...facts, subject: subject(userId, params.userId) };
            if (!["get", "update", "delete", "updateEstimate"].includes(verb)) return;
        }
        return facts;
    }
    if (resource === "reports") {
        if (verb === "weekly" && (!finiteInstant(body.dateRangeStart) || !finiteInstant(body.dateRangeEnd) ||
            Date.parse(body.dateRangeEnd) - Date.parse(body.dateRangeStart) !== 7 * 86400000 - 1)) return;
        const general = ["detailed", "summary"].includes(verb) && body.description === undefined;
        const ids = body.users?.ids ?? (general ? [] : undefined);
        if (!Array.isArray(ids) || (!general && ids.length !== 1) || (body.users && !ids.length) ||
            (body.users?.contains && body.users.contains !== "CONTAINS")) return;
        const targets = ids.map((id) => subject(userId, id));
        const measure = body.amountShown ?? (general ? "EARNED" : undefined);
        if (targets.includes(undefined) || !measure) return;
        const facts = { subject: targets.length === 1 ? targets[0] : "other", measure };
        if (body.projects && !(general && administers(ctx.role))) {
            if (body.projects?.ids?.length !== 1 || body.projects.contains !== "CONTAINS") return;
            const project = projectFacts(byId(seed, "projects", body.projects.ids[0]), ctx, false);
            if (!project) return;
            if (body.description) Object.assign(facts, project, { project: true });
            else if (project.visibility === "public" && !project.archived) facts.visibility = "public";
            else return;
        }
        return managerFacts(facts, ctx);
    }
    if (resource === "webhooks") {
        if (!modeledWebhookInput(verb, request)) return;
        if (verb === "list") return {};
        if (verb === "create") return { webhookEvent: body.webhookEvent };
        const hook = byId(seed, "webhooks", params.webhookId);
        if (!hook?.webhookEvent || !subject(userId, hook.userId) || (verb === "update" && !enabledWebhook(hook))) return;
        return { webhookEvent: hook.webhookEvent, subject: subject(userId, hook.userId) };
    }
    if (resource === "expenses") {
        const control = expenseFacts(verb, params, request, ctx);
        if (!control || verb === "list") return control?.facts;
        const actor = subject(userId, control.userId);
        if (!actor) return;
        const writeTarget = ["create", "update", "delete"].includes(verb) ? control.userId : undefined;
        return managerFacts({ ...control.facts, subject: actor }, ctx, writeTarget);
    }
}

function recordedReply(role, source, recordedBy = "owner") {
    return role === recordedBy ? { source, evidence: "observed" } :
        { source: "spec/evidence/capability-roles.json#/admin", evidence: "inferred", httpSource: source };
}

function adminTarget(action, params, query, body, { role, seed, workspaceId }) {
    if (role !== "admin" || Object.keys(query).length) return;
    const target = rosterAssignment(seed.users ?? [], params.userId, workspaceId)?.role;
    if (action === "users.removeRole") {
        if (target === "admin" && only(body, ["role"]) && body.role === "WORKSPACE_ADMIN") return { targetRole: target };
    } else if (administers(target) && only(body, ["status"]) && body.status === "INACTIVE") return { targetRole: target };
}

/** Derive entity facts from an HTTP-shaped request and already-known local records. */
export function predictClockifyRequest(request, options) {
    const route = matchRoute(request);
    if (!route) return unknown("No matching operation in the catalog.");
    const { action, params } = route;
    if (!plain(options)) return unknown("Supply a workspace context.", action);
    const { role, plan = "TRIAL", settings, recordedSettings, userId, workspaceId, region = "global", tokenType = "apiKey",
        seed = {}, scope = {} } = options;
    if (!workspaceId || workspaceId !== params.workspaceId || !validActor(options) || !plain(settings) || !plain(seed) || !plain(scope)) {
        return unknown("The workspace, role or settings are missing or inconsistent.", action);
    }
    for (const [key, rows] of Object.entries(seed)) {
        if (!["users", "entries", "projects", "tasks", "tags", "clients", "invoices", "expenses", "approvals",
            "webhooks", "customFields", "assignments", "expenseCategories", "sharedReports", "groups", "memberProfiles", "holidays", "policies", "templates", "timeOffRequests"].includes(key)) continue;
        if (!Array.isArray(rows) || rows.some((row) => !plain(row) ||
            (row.workspaceId != null && row.workspaceId !== workspaceId))) {
            return unknown("A seed record is invalid or belongs to another workspace.", action);
        }
    }
    if (conflictingCaller(seed.users, userId, role, workspaceId)) {
        return unknown("The caller conflicts with the local roster.", action);
    }
    const running = action === "timeEntries.get" && byId(seed, "entries", params.timeEntryId);
    if (running?.timeInterval?.end === null) {
        if (!administers(role) || plan !== "TRIAL" || tokenType !== "apiKey") {
            return unknown("Only the owner's read of a running entry is recorded.", action);
        }
        const entity = { subject: subject(userId, running.userId), running: true };
        return { action, entity, ...recordedReply(role, model().runningRead), status: "supported", http: 200, code: null };
    }
    if (action.startsWith("customFields.")) {
        const gate = predictClockifyResponse(action, { plan });
        if (gate.evidence === "documented" && gate.status === "restricted") return gate;
        const project = params.projectId && projectFacts(byId(seed, "projects", params.projectId), { userId, role, seed });
        const control = fieldRequest(action.split(".")[1], params, request, seed, project);
        if (!control) return unknown(missing, action);
        if (action === "customFields.listForWorkspace" && !administers(role) && seed.customFields?.length) {
            return unknown("This roster role has no recorded workspace list with a field present.", action);
        }
        const { shape, entity } = control;
        if (!shape) {
            const decision = predictClockifyResponse(action, { role, plan, settings, recordedSettings, userId, region, tokenType, entity });
            return { ...decision, entity };
        }
        if (administers(role) && plan === "TRIAL" && tokenType === "apiKey" &&
            (recordedSettings === undefined || recordedSettings === "0.11") &&
            (!control.needsKioskOff || (scope.kiosk === false && settings.kioskEnabled === false))) {
            const workspace = entrySettings(settings);
            for (const [profile, receipt] of model().fieldControls.get(shape) ?? []) {
                if (Object.keys(profile).length === compactSettingsKeys && recordedSettings !== "0.11") continue;
                if (isDeepStrictEqual(profile, workspace)) {
                    return { action, entity, ...recordedReply(role, receipt.source), http: receipt.http, status: "supported", code: null };
                }
            }
        }
        return unknown("No matching owner control for this field, operation and workspace.", action);
    }
    const entity = requestFacts(route, request, { role, userId, workspaceId, settings, recordedSettings, seed, scope, now: options.now,
        decisions: options.decisions });
    if (!entity) {
        const gate = predictClockifyResponse(action, { plan });
        return gate.evidence === "documented" && gate.status === "restricted" ? gate : unknown(missing, action);
    }
    const linked = { "tasks.update": "onlyAdminsCreateTask", "clients.get": "onlyAdminsCreateProject",
        "projects.updateTemplate": "onlyAdminsCreateProject" }[action];
    if (holdsRole(role, "team_manager") && linked && settings[linked] && typeof scope.teamManagerCreation === "boolean") {
        entity.teamManagerCreation = scope.teamManagerCreation;
    }
    if (managesWork(role) && action === "timeEntries.update" &&
        settings.onlyAdminsCanChangeBillableStatus && typeof scope.managerBillableEdit === "boolean") {
        entity.managerBillableEdit = scope.managerBillableEdit;
    }
    const decision = predictClockifyResponse(action, { role, plan, settings, recordedSettings, userId, region, tokenType, entity });
    if (action === "timeEntries.create" && decision.http !== null && completeManualControl(entity)) {
        const shape = manualPostShape(request, { seed, settings, workspaceId, userId });
        const { manualPosts } = model();
        const direct = manualPosts.get(decision.httpSource ?? decision.source);
        const workspace = entrySettings(settings);
        if (!shape || direct?.shape !== shape || !isDeepStrictEqual(workspace, direct.settings)) {
            for (const [source, candidate] of manualPosts) {
                if ((candidate.role === role || (role === "admin" && candidate.role === "owner")) && candidate.shape === shape && decision.http === 201 &&
                    typeof candidate.billable === "boolean" && isDeepStrictEqual(workspace, candidate.settings)) {
                    return { action, entity, ...recordedReply(role, source, candidate.role),
                        status: "supported", http: 201, code: null };
                }
            }
            return unknown("No matching POST confirms this entry and its billing flags.", action);
        }
    }
    if (action === "timeEntries.delete" && plan === "TRIAL" && tokenType === "apiKey" &&
        decision.status === "unknown" && decision.match?.blockedSettings.length === 0 &&
        decision.match.matchedSettings.length === 0 && (recordedSettings === undefined || recordedSettings === "0.11")) {
        const shape = ownerDeleteShape(params.timeEntryId, request, { ...options, seed });
        if (shape) {
            const workspace = entrySettings(settings);
            for (const [profile, controls] of model().ownerDeletes) {
                if (Object.keys(profile).length === compactSettingsKeys && recordedSettings !== "0.11") continue;
                const receipt = controls.get(shape);
                if (receipt && isDeepStrictEqual(profile, workspace)) {
                    return { action, entity, ...receipt, status: "supported", evidence: "observed", http: 204, code: null };
                }
            }
        }
    }
    return { ...decision, entity };
}
