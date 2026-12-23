import { isDeepStrictEqual } from "node:util";
import { fixtureFieldValue, utcInstant } from "./entry-shapes.mjs";
import {
    administers, assignedTask, conflictingCaller, coversPerson, creationRefused, creationRow, emulatorRoles, holdsRole, managesProject, managesWork, rosterAssignment, timerStartAt,
} from "./emulator-controls.mjs";
import { inApprovedWeek, isApproved } from "./emulator-approval-records.mjs";
import { compactSettingsKeys, completeManualControl, completeManualPost, entrySettings, manualPostShape, ownerDeleteShape } from "./emulator-entry-controls.mjs";
import { calendarAction, calendarFacts } from "./emulator-calendar.mjs";
import { storedInput } from "./emulator-input-limits.mjs";
import { projectControlFacts } from "./emulator-project-controls.mjs";
import { assigneeRefusal, fullRequestRow, isManager, joinedAnswer, keepsAssignees, managerAnswer, onlyByGroup, partsOf, recordConflict, shownToManagers } from "./emulator-projects.mjs";
import { seesProject } from "./emulator-entities.mjs";
import { profileFacts } from "./emulator-member-profiles.mjs";
import { fieldRequest } from "./emulator-fields.mjs";
import { roleMatrix } from "./fixtures.mjs";
import { PAGING } from "./emulator-behavior.generated.mjs";
import { measuredRoleAnswer, presumesRefusal, roleOperationId, teamUnrecorded } from "./emulator-role-answers.mjs";
import { assignmentFacts } from "./emulator-assignments.mjs";
import { categoryFacts } from "./emulator-categories.mjs";
import { invoiceFacts } from "./emulator-invoices.mjs";
import { expenseFacts } from "./emulator-expenses.mjs";
import { measuredRefusal } from "./emulator-measured-refusals.generated.mjs";
import { answeredReport, reportKind, reportRefusal } from "./emulator-report-rules.mjs";
import { sharedReportRefusal } from "./emulator-shared-reports.mjs";
import { loadEmulatorModel } from "./emulator-model.mjs";
import { catalogued } from "./emulator-plans.mjs";
import { enabledWebhook, modeledWebhookInput } from "./emulator-webhooks.mjs";
import { basePaths, explained, nameTaken, only, operationPath, outside, plain, templateProjects, unaccepted, unseen } from "./emulator-values.mjs";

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
        return { method, path, parts, action, literals: parts.filter((part) => !part.startsWith("{")).length };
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

function unknown(reason, action, parameter, closest) {
    return { ...(action && { action }), status: "unknown", evidence: "none", http: null, code: null, reason,
        ...(parameter !== undefined && { parameter }), ...(closest && { closest }) };
}

/** The unknown answer for a request that gave no entity facts, with the reason that the decision recorded (`outside`). */
function unexplained(action, why) {
    // The last resort, for a part of the twin that gave up without a reason of its own.
    return unknown(why?.reason ?? "No recorded case matches this request: its body fields, its query parameters, the seed records that it " +
        "names, or the caller's role and settings differ from each recording of this operation.", action, why?.parameter, why?.closest);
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
        const measured = measuredForRole(action, role, context);
        if (measured) return measured;
    }
    // Clockify gave the same answers in a second workspace, with these settings of its own. Only the twin gets them, with
    // `twinAsks`: it then checks the values of the request and the names that are taken, and a bare prediction does not.
    const settings = context.twinAsks === true && http === null && decision.match?.blockedSettings?.length > 0 ? withoutNeutral(context.settings) : undefined;
    const other = settings && predictClockifyResponse(action, { ...context, settings });
    if (other && other.http !== null) return { ...other, evidence: "inferred" };
    return { action, ...decision, http, code, ...(httpSource && { httpSource }) };
}

/**
 * Settings that decide no request, each with its value in the workspace of the live recordings. The older recordings have only the value of the twin's own
 * settings. The live recordings hold the same requests by each role, and every answer has the status of the older ones (recorded-projects.test.mjs).
 */
const neutralSettings = { "auditLogSettings.timeEntryAuditing": false, currencyFormat: "VALUE_SPACE_CURRENCY", favoriteEntriesEnabled: false, locationsEnabled: true,
    lockTimeZone: "Europe/Belgrade", numberFormat: "PERIOD_COMMA", whitelistedForAggregateView: false };
/** The settings with the older value of each of these, or undefined when none has the value of the second workspace. */
function withoutNeutral(settings) {
    const known = model().profiles.current, changed = {};
    for (const [path, value] of Object.entries(neutralSettings)) {
        const [key, part] = path.split(".");
        if ((part ? settings?.[key]?.[part] : settings?.[key]) === value) changed[key] = part ? { ...settings[key], [part]: known?.[key]?.[part] } : known?.[key];
    }
    return Object.keys(changed).length ? { ...settings, ...changed } : undefined;
}

// An administrator has the owner's rights (capability-roles.json), and the owner sets a task's rates when the workspace has them.
const ownerTaskRates = "spec/evidence/cassettes/elevation/capabilities-entities-private-active-20261213051829832.json#rows/";
const taskRates = {
    "tasks.updateBillableRate": { row: 19, needs: ["taskRateEnabled"] },
    "tasks.updateCostRate": { row: 18, needs: ["taskRateEnabled", "isCostRateActive"] },
};

/**
 * An answer that was measured for the role when the rule model has none: a refusal from the generated role x setting
 * table (spec/model/roles.json) or a stored task rate. Otherwise the result stays unknown.
 */
function measuredForRole(action, role, { settings = {}, entity }) {
    const operationId = roleOperationId(action);
    if (operationId === action || !plain(settings)) return undefined;
    const nested = plain(settings.entityCreationPermissions) ? settings.entityCreationPermissions : {};
    const rate = administers(role) && taskRates[action];
    // The matrix does not hold taskRateEnabled in its settings, and its refusals of an administrator were measured without task rates.
    if (rate && rate.needs.every(key => settings[key] === true)) {
        return role === "owner" || entity?.archived !== false ? undefined : { action, status: "supported", evidence: "inferred",
            source: "spec/evidence/capability-roles.json#/admin", httpSource: ownerTaskRates + rate.row, http: 200, code: null,
            reason: "An administrator has the owner's rights." };
    }
    // The table does not know whose record a request names. With canManagerEditUsersTime off, a manager is refused the records of other people only
    // (repeats-team-manager-entries.json rows 13 and 15).
    const own = entity?.subject === "self" && { canManagerEditUsersTime: undefined };
    // Settings that do not say who plans work have ADMINS, as in emulator-administration.mjs.
    const schedulingSettings = { whoCanCreateAssignments: "ADMINS", ...settings.schedulingSettings };
    const answer = measuredRoleAnswer(operationId, role, { ...nested, ...settings, ...own, schedulingSettings });
    if (!answer.denial) return undefined;
    const { status: http, code = null, message, source } = answer.denial;
    // The table knows only that the workspace has a lock. It holds the refusal of an entry before the date, also where it says "varies". The date decides.
    if (code === lockedCode ? entity?.locked !== true : answer.decision !== "deny") return undefined;
    const text = ownText(message);
    return { action, status: "restricted", evidence: "observed", source, http, code, reason: text ?? untoldRefusal, ...(text && { text }) };
}

/**
 * Whether the twin concludes a refusal with this code: it refuses the role, the request is about the caller's own record or about a project that the
 * caller manages, and the recordings have the refusal only for others. The same for a person whom the seed puts into the team of a team manager,
 * where no recording has one, and for a task update by a person who can belong to the project only through a user group. A lock has another code than a role (501 or 403).
 */
export function presumedRefusal({ action, params }, code, { role, userId, seed, body }) {
    if (![501, 403].includes(code)) return false;
    const operationId = roleOperationId(action), members = teamUnrecorded(operationId), person = params.userId ?? (members ? body?.userId : undefined);
    const team = members && person !== undefined && person !== userId && byId(seed, "users", userId)?.roles?.some(({ role: name, entities }) =>
        name === "TEAM_MANAGER" && entities && coversPerson(entities, person, seed.groups) !== false);
    if (action === "tasks.update" && code === 403 && onlyByGroup(byId(seed, "projects", params.projectId), userId)) return true;
    return team || (person !== undefined && person === userId && presumesRefusal(operationId, role, "own")) ||
        (params.projectId !== undefined && presumesRefusal(operationId, role, "managed") && isManager(role, seed, userId, params.projectId));
}

/** Clockify's code for a write to an entry before the lock date. */
const lockedCode = 1003;
export const untoldRefusal = "unknown: Clockify's refusal text is not recorded.";
/** A recorded refusal text, unless the recorder masked it or it names a record or the workspace of the recording. */
const ownText = (message) => message && message !== "redacted" && !/\b[\da-f]{24}\b|'[^']+' workspace/i.test(message) ? message : undefined;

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
        const parts = operationPath(path).split("/").slice(1).map(decodeURIComponent);
        if (parts.every((p) => p && p !== "." && p !== ".." && !/[\/\\]/.test(p))) return parts;
    } catch {
        return;
    }
}

/** The operation with this name, given as the SDK's method (timeEntries.create) or as Clockify's operationId (createTimeEntry). */
export const operationNamed = name => model().routes.find(({ action }) => action === name || roleOperationId(action) === name)?.action;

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
        })) return { action: route.action, path: route.path, params };
    }
}

/** Why no operation matches a request: its path has one, but behind a start that is no base URL of Clockify, or it has none. */
export function unmatched({ method, path }) {
    const starts = new Set(model().routes.map(({ parts }) => parts[0])), parts = path.split("/");
    const rest = "/" + parts.slice(parts.findIndex(part => starts.has(part))).join("/"), route = matchRoute({ method, path: rest });
    return route ? `No base URL of Clockify explains the start of ${method} ${path}. The base URL of ${route.action} ends in ${basePaths(rest).join(" or ")}.` :
        `No operation of the Clockify API matches ${method} ${path}.`;
}

// Clockify refuses a request without its body in the same words each time: a list, a deletion and a role. For each, the row of every caller that is recorded.
const bodiless = {
    "balanceAssignment.deleteBalanceAssignment": { owner: "live-balances.json#/rows/157", installation: "addon-scopes-partial.json#/answers/118" },
    "timeOff.list": {
        owner: "live-time-off-details.json#/rows/89", admin: "live-time-off-details.json#/rows/95",
        team_manager: "live-time-off-details.json#/rows/101", member: "live-time-off-details.json#/rows/107",
    },
    "users.removeRole": { installation: "addon-scopes-partial.json#/answers/155" },
};
/**
 * The answer to a request whose body is missing or is no JSON object, before a rule reads a field of it: Clockify's recorded refusal, or the reason that
 * there is none. Undefined when the operation can read the body: it takes a list and got one, or the SDK's catalogue does not require a body.
 * `caller` is the role of an API key, "installation" for the token of an installation, or false. The refusal is `assumed` when no row shows that caller.
 * `modeled` is true with decisions "model".
 */
export function bodyAnswer(action, body, caller, modeled) {
    if (action === "workspaces.create" && caller === "installation" && !body?.name) {
        return { status: 400, code: 501, message: "The name must contain 1-50 characters. Links or special formatting is not allowed.",
            source: "spec/evidence/recordings/addon-scopes-partial.json#/answers/3" };
    }
    if (action === "templateDeprecated.createMany" && plain(body)) {
        return { status: 400, code: 3002, message: "JSON parse error: Cannot deserialize value of type `java.util.ArrayList<TemplateRequest>` from Object value (token `JsonToken.START_OBJECT`)",
            assumed: caller !== "installation", source: "spec/evidence/recordings/addon-scopes-partial.json#/answers/104" };
    }
    if (plain(body)) return;
    if (action === "templateDeprecated.createMany" && Array.isArray(body) && !body.length) {
        return { status: 400, code: 501, message: "Request body is incorrect", assumed: caller === "project_manager",
            source: "spec/evidence/recordings/addon-user-tokens-closed.json#/comparisons/22" };
    }
    const { properties, required = [] } = catalogued(action)?.input ?? {}, type = properties?.body?.type;
    if (!type || (Array.isArray(body) ? type === "array" : body === undefined && !required.includes("body"))) return;
    // The behaviour model reads a missing list of templates as an empty one, and its refusal is marked as synthetic.
    if (modeled && body === undefined && action === "templateDeprecated.createMany") return;
    if (body === undefined && Object.hasOwn(bodiless, action)) {
        const rows = bodiless[action], own = rows[caller];
        return { status: 400, code: 3002, message: "Required request body is missing.", assumed: !own,
            source: "spec/evidence/recordings/" + (own ?? Object.values(rows)[0]) };
    }
    const kind = body === null ? "null" : Array.isArray(body) ? "a list" : "a " + typeof body;
    return unseen(`No recording shows ${action} ${body === undefined ? "without a body" : `with ${kind} as its body`}.`, "body");
}

/** Operations that nobody records, because the call changes who is in the workspace, or because Clockify refuses it there. The reason says what to do instead. */
const neverMeasured = {
    "workspaces.addUser": "No recording invites a person, because an invitation reaches somebody. Put the person into seed.users. In a twin with an add-on, act(\"workspaces.addUser\", { emails }) adds one later.",
    "workspaces.addLimitedUsersWithInfo": "No recording adds limited users to a workspace. Put them into seed.users. In a twin with an add-on, act(\"workspaces.addLimitedUsers\", { names }) adds them later.",
    "workspaceDeprecated.removeMember": "No recording removes a person from a workspace. Leave the person out of seed.users. In a twin with an add-on, act(\"workspaces.removeMember\", { userId }) removes one later.",
    "auditLogReport.search": "Clockify refuses the audit log of the developer workspace, so no recording shows an entry of it. Give this request a reply of your own in the test.",
};

const nonempty = (text) => typeof text === "string" && text.trim().length > 0;
// Reasons for a request outside the recordings (emulator-values.mjs, `outside`).
const absent = (table, parameter = "seed." + table) => outside("The seed holds no single record in " + table + " with this ID.", parameter);
const unstated = (key) => outside("The answer depends on a permission that the roster does not show. State it in scope." + key + ".", "scope." + key);
const noKiosk = () => outside("This case is recorded only with scope.kiosk false.", "scope.kiosk");
const noIdentity = (parameter) => outside("The caller and the target user each need an ID, and the two IDs must not differ only in letter case.", parameter);
const linked = "An entry with a task or tag is recorded only ";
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
    if (!project) return absent("projects");
    if (typeof project.public !== "boolean" || typeof project.archived !== "boolean") {
        return outside("The seeded project must hold public and archived as true or false.", "seed.projects");
    }
    const facts = { visibility: project.public ? "public" : "private", archived: project.archived };
    if (management) {
        facts.managed = managesProject({ role, users: seed.users, userId }, project.id);
        if (facts.managed === undefined) return outside("The caller's PROJECT_MANAGER role in the seed must list its projects as entities with an id.", "seed.users");
    }
    // Membership changes nothing for an administrator (developer-walk-001-20261221210901542.json rows 454 to 459, 488 and 569,
    // directory-clients.json rows 84 to 87): it gets the answers of an owner who is a member.
    if (!project.public && administers(role)) facts.projectMember = true;
    else if (!project.public) {
        if (!userId || !Array.isArray(project.memberships) || project.userGroups?.length ||
            !project.memberships.every(item => nonempty(item?.userId) && item.membershipStatus === "ACTIVE")) {
            return outside("A private project is recorded only with a memberships list of ACTIVE users and no user groups.", "seed.projects");
        }
        facts.projectMember = seesProject(project, seed, userId);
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
        if (!ctx.scope.managerEntryVisibility) {
            return ctx.decisions === "model" && ctx.scope.managerEntryVisibility === undefined ? facts : unstated("managerEntryVisibility");
        }
        facts.managerEntryVisibility = ctx.scope.managerEntryVisibility;
    }
    if (writeTarget !== undefined && holdsRole(ctx.role, "team_manager") && ctx.scope.managedUser !== undefined) {
        if (!confirmedRelationship(ctx, writeTarget)) {
            return outside("scope.userId must be the user that the write is for, and scope.managedUser must agree with the caller's TEAM_MANAGER entities in the seed.", "scope.managedUser");
        }
        facts.managedUser = ctx.scope.managedUser;
    }
    return facts;
}

function customFieldFacts(field, action, entry, ctx) {
    if (field.entityType !== "TIMEENTRY" || field.status !== "VISIBLE" || typeof field.required !== "boolean" ||
        field.onlyAdminCanEdit || field.workspaceDefaultValue != null || field.defaultValue != null ||
        !["TXT", "NUMBER", "LINK", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE", "CHECKBOX"].includes(field.type)) {
        return outside("An entry is recorded only with a time-entry custom field that is visible, has no default and is not admin-only, of type TXT, NUMBER, LINK, DROPDOWN or CHECKBOX.", "seed.customFields");
    }
    if (ctx.scope.kiosk !== false) return noKiosk();
    if (entry.taskId || entry.tagIds?.length || !nonempty(entry.description)) {
        return outside("With a time-entry custom field in the workspace, an entry is recorded only with a description and without a task or tag.", "seed.customFields");
    }
    const facts = { requiredCustomField: field.required, kiosk: false, task: false };
    if (field.type !== "TXT" || action === "timeEntries.createForUser") {
        facts.fieldType = field.type;
        facts.fieldTarget = field.entityType;
    }
    if (field.type === "CHECKBOX") {
        if (field.workspaceDefaultValue !== null) return outside("A checkbox field is recorded only with workspaceDefaultValue null.", "seed.customFields");
        facts.checkboxDefault = null;
    }
    const supplied = entry.customFields;
    if (action !== "timeEntries.createForUser") {
        return supplied === undefined ? facts : outside("Only timeEntries.createForUser is recorded with customFields in the body.", "body.customFields");
    }
    if (supplied === undefined) return { ...facts, customFieldSupplied: false };
    if (!Array.isArray(supplied) || supplied.length !== 1 || supplied[0]?.customFieldId !== field.id ||
        supplied[0].sourceType !== "WORKSPACE") {
        return outside("customFields is recorded as one value for the one field of the workspace, with sourceType WORKSPACE.", "body.customFields");
    }
    const { value } = supplied[0];
    if (!fixtureFieldValue(field, value)) return outside("No recording shows this value for a custom field of this type.", "body.customFields");
    if (field.type === "CHECKBOX") facts.customFieldChecked = value;
    return { ...facts, customFieldSupplied: true };
}

/** `at` names where the entry comes from: `body.` for the request, `seed.entries.` for a stored entry. */
function attachments(entry, seed, at, missingProjectControl = false) {
    if (entry.tagIds != null && (!Array.isArray(entry.tagIds) || entry.tagIds.length > 1 ||
        entry.tagIds.some((id) => byId(seed, "tags", id)?.archived !== false))) {
        return outside("An entry is recorded with at most one tag, and the seed must hold that tag as not archived.", at + "tagIds");
    }
    const facts = { task: Boolean(entry.taskId), tag: Boolean(entry.tagIds?.length) };
    if (entry.taskId) {
        const task = byId(seed, "tasks", entry.taskId);
        if (!task?.status) return outside("The seed holds no single task with a status for the entry's taskId.", at + "taskId");
        if (!entry.projectId && missingProjectControl) {
            const parent = byId(seed, "projects", task.projectId);
            if (task.status !== "ACTIVE" || !parent?.public || parent.archived !== false) {
                return outside("An entry with a task and no project is recorded only for an active task of a public project that is not archived.", at + "taskId");
            }
        } else if (!entry.projectId || task.projectId !== entry.projectId) {
            return outside("An entry with a task is recorded only with the project that the task belongs to.", at + "projectId");
        }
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
    if (entry.billable || target.billable) return outside(linked + "as not billable.", target.billable ? "body.billable" : "seed.entries");
    if (target.customFields) return outside(linked + "without customFields.", "body.customFields");
    if (base.locked) return outside(linked + "outside the locked period.", "settings.lockTimeEntries");
    if (update) {
        if (!links.task || !links.tag || links.taskStatus !== "ACTIVE" || !nonempty(entry.description) ||
            (target.projectId && target.projectId !== entry.projectId) || (target.taskId && target.taskId !== entry.taskId) ||
            (target.tagIds?.length && target.tagIds[0] !== entry.tagIds[0])) {
            return outside("An update of an entry with a task or tag is recorded only when the entry has a description, an active task and a tag, and the update keeps its project, task and tag.", "seed.entries");
        }
        const original = byId(seed, "projects", entry.projectId);
        if (!original?.public || original.archived !== false) return outside(linked + "on a public project that is not archived.", "seed.projects");
    }
    const submitted = update ? attachments(target, seed, "body.") : links;
    if (!submitted) return;
    const facts = { ...base, project, ...submitted };
    if (project) {
        const project = projectFacts(byId(seed, "projects", target.projectId), ctx, false);
        if (project?.visibility !== "public" || project.archived) return outside(linked + "on a public project that is not archived.", "seed.projects");
        Object.assign(facts, project);
    }
    const complete = submitted.tag && submitted.task && description;
    if (base.mode === "manual" && (settings.timeTrackingMode === "STOPWATCH_ONLY" ||
        (scope.kiosk === undefined && settings.kioskEnabled === undefined))) {
        if (complete && project && submitted.taskStatus === "ACTIVE" && completeManualPost(body)) return facts;
        return outside("In timer-only mode, or with neither scope.kiosk nor kioskEnabled stated, a manual entry with a task or tag is recorded only with a description, a project, an active task and a tag.", "scope.kiosk");
    }
    if (action === "timeEntries.delete" || action === "timeEntries.deleteMany" ||
        action === "timeEntries.markInvoiced" || duplicate) {
        if (!complete && duplicate) facts.description = description;
    } else if (base.subject === "other" || (complete && (facts.running || facts.mode === "timer"))) {
        if (!complete) return outside("For another user, an entry with a task or tag is recorded only with a description, a task and a tag.", "seed.entries");
        if (settings.forceDescription) facts.description = true;
    } else {
        if (scope.kiosk !== false) return noKiosk();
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
            (!Array.isArray(field.projectDefaultValues) || field.projectDefaultValues.length))))) {
        return outside("Entries are recorded only when each time-entry custom field of the workspace is VISIBLE and has no project default.", "seed.customFields");
    }
    const create = action === "timeEntries.create";
    const forUser = action === "timeEntries.createForUser";
    const stop = action === "timeEntries.updateForUser";
    const update = action === "timeEntries.update";
    const bulk = action === "timeEntries.startTimer";
    const read = action === "timeEntries.get" || action === "timeEntries.getMultipleTimeEntries";
    const interval = create || forUser ? entry : entry?.timeInterval;
    const at = create || forUser ? "body." : "seed.entries.";
    // An entry can end when it starts, with the duration PT0S: a new one (spec/evidence/recordings/input-limits.json, duration-zero), a stopped timer
    // and an updated one (live-same-second.json rows 13, 28, 66 and 70).
    if (!utcInstant(interval?.start) || (interval.end != null && (!utcInstant(interval.end) || Date.parse(interval.end) < Date.parse(interval.start)))) {
        return outside("An entry is recorded with start and end in UTC or with an offset, with no, three or nine digits after the second, and an end that is not before its start.", at + "start");
    }
    if (stop && (interval.end || !utcInstant(body.end) ||
        Math.floor(Date.parse(body.end) / 1000) * 1000 < Date.parse(interval.start))) {
        return outside("A stop is recorded for a running entry, with an end that is not before the entry's start, in UTC or with an offset, and with no, three or nine digits after the second.", "body.end");
    }
    if ((update || bulk) && (!utcInstant(body.start) || !utcInstant(body.end) || Date.parse(body.end) < Date.parse(body.start))) {
        return outside("An update is recorded with start and end in UTC or with an offset, with no, three or nine digits after the second, and an end that is not before its start.", "body.start");
    }
    if (!create && !stop && !interval.end) return outside("Only a stop is recorded for a running entry.", "seed.entries");
    if ((entry.type && entry.type !== "REGULAR") || (body.type !== undefined && body.type !== "REGULAR")) {
        return outside("Only entries of type REGULAR are recorded.", body.type !== undefined && body.type !== "REGULAR" ? "body.type" : at + "type");
    }
    const owner = create ? "self" : subject(userId, entry.userId);
    if (!owner) return noIdentity(at + "userId");
    // A new timer is not locked, whatever its start (capabilities-sweep-locks-fixed-20261215210326909.json rows 112, 182 and 252). Its stop is refused.
    const locked = !(create && !interval.end) && (entry.isLocked === true || Date.parse(interval.start) < Date.parse(settings.lockTimeEntries));
    const facts = { subject: owner, approved: isApproved(entry, seed), locked, project: Boolean(entry.projectId) };
    if (facts.approved) {
        if (update) {
            const same = body.projectId === entry.projectId && body.taskId === entry.taskId &&
                body.billable === entry.billable && body.description === entry.description &&
                Date.parse(body.start) === Date.parse(interval.start) && Date.parse(body.end) === Date.parse(interval.end) &&
                JSON.stringify(body.tagIds ?? []) === JSON.stringify(entry.tagIds ?? []) &&
                (body.type ?? "REGULAR") === (entry.type ?? "REGULAR") && !body.customFields;
            if (!same) return outside("An approved entry is recorded only with an update that changes nothing.", "seed.approvals");
            facts.unchanged = true;
        }
        return { ...facts, task: Boolean(entry.taskId), billable: entry.billable };
    }
    if (create) facts.mode = interval.end ? "manual" : "timer";
    if (stop) facts.running = true;
    if (update || bulk) {
        if ((Date.parse(body.start) < Date.parse(settings.lockTimeEntries)) !== locked ||
            inApprovedWeek({ ...body, userId: entry.userId }, seed)) {
            return outside("No recording moves an entry across the lock date, or into an approved period.", "body.start");
        }
    }
    const missingProject = create && !entry.projectId && Boolean(entry.taskId) &&
        settings.forceProjects === true && settings.forceTasks === true;
    const links = attachments(entry, seed, at, missingProject);
    if (!links) return;
    const fields = seed.customFields?.filter((f) => f.entityType === "TIMEENTRY" && f.status === "VISIBLE") ?? [];
    const fieldControl = fields.length && (create || stop || forUser);
    if (fields.length && (update || bulk || action === "timeEntries.duplicate")) {
        return outside("With a time-entry custom field in the workspace, only a create and a stop are recorded.", "seed.customFields");
    }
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
        if (fields.length !== 1) return outside("Entries are recorded with at most one time-entry custom field in the workspace.", "seed.customFields");
        const field = customFieldFacts(fields[0], action, entry, ctx);
        return field && { ...facts, ...field };
    }
    if (entry.customFields || ((create || forUser) && entry.customFieldValues)) {
        return outside("No recording holds custom field values on an entry when the workspace has no time-entry custom field.", at + "customFields");
    }
    if (update && !entry.projectId && owner === "self" && settings.timeTrackingMode === "STOPWATCH_ONLY") {
        if (!links.task && !links.tag && entry.billable === false && body.billable === false &&
            nonempty(entry.description) && nonempty(body.description) && entry.description !== body.description &&
            Date.parse(body.start) === Date.parse(interval.start) && Date.parse(body.end) === Date.parse(interval.end) &&
            only(body, ["start", "end", "description", "billable"])) return facts;
        return outside("In timer-only mode, an update of the caller's own entry without a project is recorded only when it changes just the description.", "settings.timeTrackingMode");
    }
    if (create || stop) {
        if (links.task || settings.forceTasks) facts.task = links.task;
        if (links.task) facts.taskStatus = links.taskStatus;
        if (links.tag || settings.forceTags) facts.tag = links.tag;
        if (create && (settings.forceDescription || !nonempty(entry.description))) facts.description = nonempty(entry.description);
        if (settings.forceTags || settings.forceDescription) {
            if (scope.kiosk !== false) return noKiosk();
            facts.kiosk = false;
        }
        if (entry.billable === true) {
            facts.billable = true;
            if (settings.onlyAdminsCanChangeBillableStatus && managesWork(role)) {
                if (typeof scope.managerBillableEdit !== "boolean") return unstated("managerBillableEdit");
                facts.managerBillableEdit = scope.managerBillableEdit;
            }
        }
    } else if (update && !entry.projectId && owner === "self" && typeof body.billable === "boolean") {
        if (typeof entry.billable !== "boolean") return outside("The seeded entry must hold billable as true or false.", "seed.entries.billable");
        facts.billable = entry.billable;
        facts.changesBillable = body.billable !== entry.billable;
        if (settings.onlyAdminsCanChangeBillableStatus && managesWork(role)) {
            if (typeof scope.managerBillableEdit !== "boolean") return unstated("managerBillableEdit");
            facts.managerBillableEdit = scope.managerBillableEdit;
        }
    } else if (!read && (links.task || links.tag)) {
        return outside("This write is recorded only for an entry without a task and without a tag.", at + (links.task ? "taskId" : "tagIds"));
    } else if (forUser && entry.billable === true) {
        return outside("An entry for another user is recorded only as not billable.", "body.billable");
    }
    if ((update || bulk) && ((entry.projectId ?? null) !== (body.projectId ?? null) ||
        body.taskId || body.tagIds?.length || body.customFields?.length)) {
        return outside("This prediction covers an update only when it keeps the entry's project and sends no task, tag or custom field value. The twin itself answers more updates.",
            "body." + (body.taskId ? "taskId" : body.tagIds?.length ? "tagIds" : body.customFields?.length ? "customFields" : "projectId"));
    }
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
    return outside("In timer-only mode, a timer start is recorded only with the full workspace settings, a description, a public project, an active task and one tag, and a start at the current second or 65 seconds before it.", "settings.timeTrackingMode");
}

function timeFacts(action, params, query, body, ctx) {
    const { userId, seed } = ctx;
    if (action === "timeEntries.listInProgress") {
        if (managesWork(ctx.role) &&
            (ctx.settings.onlyAdminsSeeAllTimeEntries || ctx.scope.managerEntryVisibility !== undefined)) {
            if (!ctx.scope.managerEntryVisibility) {
                return ctx.decisions === "model" && ctx.scope.managerEntryVisibility === undefined ? {} : unstated("managerEntryVisibility");
            }
            return { managerEntryVisibility: ctx.scope.managerEntryVisibility };
        }
        return {};
    }
    if (action === "timeEntries.listForUser") {
        const target = subject(userId, params.userId);
        if (!target) return noIdentity("path.userId");
        if (query.task && seed.tasks?.some(task => task.id === query.task && assignedTask(task))) {
            return outside("No recording filters the list on a task that has assignees or user groups.", "query.task");
        }
        const entity = { subject: target };
        if (query.project) {
            const record = byId(seed, "projects", query.project);
            if (!record) return absent("projects", "query.project");
            const project = projectFacts(record, ctx, false);
            if (!project) return;
            Object.assign(entity, project, { project: true });
        }
        return managerFacts(entity, ctx);
    }
    if (action === "timeEntries.create" || action === "timeEntries.createForUser") {
        if (action === "timeEntries.createForUser" && params.userId !== userId &&
            !rosterAssignment(seed.users ?? [], params.userId, params.workspaceId)) {
            return outside("The seed's users must hold the user in the path once, as an active user with one clear workspace role.", "path.userId");
        }
        const fields = ["start", "end", "description", "type", "billable", "projectId", "taskId", "tagIds", "customFields"];
        if (Object.keys(body).some(key => !fields.includes(key))) return unaccepted("body", body, fields);
        const mistyped = body.billable !== undefined && typeof body.billable !== "boolean" ? "billable" :
            body.description !== undefined && typeof body.description !== "string" ? "description" :
                body.projectId != null && !nonempty(body.projectId) ? "projectId" : body.taskId != null && !nonempty(body.taskId) ? "taskId" : undefined;
        if (mistyped) {
            return outside("A new entry is recorded with billable as true or false, description as text, and projectId and taskId as nonempty text.", "body." + mistyped);
        }
        if (!body.end && action === "timeEntries.createForUser" &&
            seed.entries?.some((r) => r.userId === params.userId && r.timeInterval?.end == null)) {
            return outside("No recording starts a timer for the user in the path while that user has a running entry.", "seed.entries");
        }
        const facts = entryFacts(action, { ...body, userId: params.userId ?? userId }, body, ctx);
        return action === "timeEntries.create" && body.end == null ? timerFacts(body, facts, ctx) : facts;
    }
    if (action === "timeEntries.updateForUser") {
        const timers = seed.entries?.filter((e) => e.userId === params.userId && e.timeInterval?.end === null);
        if (timers?.length !== 1) return outside("A stop is recorded when the seed holds exactly one running entry of the user in the path.", "seed.entries");
        if (Object.keys(body).some(key => key !== "end")) return unaccepted("body", body, ["end"]);
        return entryFacts(action, timers[0], body, ctx);
    }
    const bulk = action === "timeEntries.startTimer";
    const pair = action === "timeEntries.deleteMany" || action === "timeEntries.markInvoiced";
    if (bulk && (!Array.isArray(body) || body.length !== 1 || !plain(body[0]) || body[0].billable !== false ||
        Object.keys(body[0]).some((key) => !["id", "start", "end", "description", "billable", "projectId", "taskId"].includes(key)))) {
        return outside("This bulk edit is recorded for a list of one entry with billable false and only id, start, end, description, billable, projectId and taskId.", "body");
    }
    const idsAt = action === "timeEntries.deleteMany" ? "query.time-entry-ids" : bulk ? "body.id" :
        params.timeEntryId ? "path.timeEntryId" : "body.timeEntryIds";
    const ids = action === "timeEntries.deleteMany" ? query["time-entry-ids"] : bulk ? [body[0].id] :
        params.timeEntryId ? [params.timeEntryId] : body.timeEntryIds;
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) {
        return outside("The request must name a list of entry IDs, each one time. A single time-entry-ids value is not a list.", idsAt);
    }
    const targets = ids.map((id) => byId(seed, "entries", id));
    if (targets.some((r) => !r)) return absent("entries", idsAt);
    if (targets.some((r) => params.userId && params.userId !== r.userId)) {
        return outside("Each entry must belong to the user in the path.", "path.userId");
    }
    if (bulk && targets[0].billable !== false) return outside("This bulk edit is recorded only for an entry that is not billable.", "seed.entries");
    if (pair && (targets.length !== 2 || targets.some((r) => r.userId !== targets[0].userId ||
        r.projectId !== targets[0].projectId || r.taskId !== targets[0].taskId ||
        JSON.stringify(r.tagIds ?? []) !== JSON.stringify(targets[0].tagIds ?? []) || !nonempty(r.description) ||
        r.invoiceId || r.invoiced || r.billable !== false))) {
        return outside("This operation is recorded for two entries of one user with the same project, task and tags, each with a description, not billable and not invoiced.", idsAt);
    }
    if (action === "timeEntries.markInvoiced" && (typeof body.invoiced !== "boolean" ||
        Object.keys(body).some((key) => !["timeEntryIds", "invoiced"].includes(key)))) {
        return outside("The body is recorded with only timeEntryIds and invoiced, and invoiced as true or false.", "body.invoiced");
    }
    const facts = targets.map((r) => entryFacts(action, r, bulk ? body[0] : withoutEmptyFields(action, r, body, ctx.seed), ctx));
    if (!facts[0] || facts.some((r) => JSON.stringify(r) !== JSON.stringify(facts[0]))) {
        return outside("The entries of one request must agree in each fact that decides the answer.", idsAt);
    }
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
        return outside("A group list by name is recorded only when the name matches no group, or one group without members.", "query.name");
    }
    if (!["create", "update", "delete"].includes(verb)) return outside("Of the user group writes, only create, update and delete are recorded.");
    if (verb !== "delete") {
        if (!only(body, ["name"])) return unaccepted("body", body, ["name"]);
        if (!nonempty(body.name) || nameTaken(seed.groups, body.name)) {
            return outside("A user group write is recorded only with a nonempty name that no group of the seed has.", "body.name");
        }
    }
    if (verb === "create") return {};
    if (seed.projects?.some(project => Array.isArray(project.memberships) &&
        project.memberships.some(item => item?.userId === params.groupId))) {
        return outside("No recording changes a group that a project lists as a member.", "seed.projects");
    }
    if ([...seed.policies ?? [], ...seed.holidays ?? []].some(item => item.userGroupIds?.includes?.(params.groupId))) {
        return outside("No recording changes a group that a time-off policy or a holiday names.", "seed.policies");
    }
    if (emptyGroup(byId(seed, "groups", params.groupId))) return { empty: true };
    return outside("An update or delete is recorded only for a group of the seed without members and without team managers.", "path.groupId");
}

const flag = value => value === "true" || value === "false";
const positive = value => typeof value === "string" && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
/** A page size up to the largest one that the list accepted. */
const size = (value, action) => positive(value) && Number(value) <= (PAGING.operations[action]?.maxPageSize ?? 200);
const page = { page: positive, "page-size": size };
const named = { ...page, name: nonempty };
const searchable = { ...named, "strict-name-search": flag };
const singleId = value => nonempty(value) && !value.includes(",");
const oneOf = (...values) => value => values.includes(value);
const direction = oneOf("ASCENDING", "DESCENDING");
/** Page 0 is the first page of these lists, as page 1 is. */
const fromMinusOne = value => ["0", "-1"].includes(value) || positive(value);
export const listInstant = utcInstant;
/** A list bound: nothing, a UTC instant, or one written with a numeric offset (measured with +02:00 and -05:00). */
const listBound = value => value === "" || utcInstant(value) || (typeof value === "string" && /[+-]\d{2}:\d{2}$/.test(value) &&
    utcInstant(value.slice(0, -6) + "Z") && Number.isFinite(Date.parse(value)));
export const membershipStates = ["PENDING", "ACTIVE", "DECLINED", "INACTIVE"];
export const defaultAccounts = ["ACTIVE", "PENDING_EMAIL_VERIFICATION", "NOT_REGISTERED"];
/** What the lists of people join and sort by, as recorded (live-people-filters.json rows 10 to 29 and 59 to 76). */
export const joinedKinds = ["ALL", "NONE", "WORKSPACE", "PROJECT", "USERGROUP"];
export const peopleColumns = ["ID", "EMAIL", "NAME", "ACCESS", "HOURLYRATE", "COSTRATE"];
/** The account statuses that the list and the filter of people take. A person in the seed can also have that of a deleted account. */
export const listedAccounts = [...defaultAccounts, "LIMITED"];
const accountStates = [...listedAccounts, "DELETED", "LIMITED_DELETED"];
/** Why the status of a person in the seed is none, or undefined. A deactivated member is the usual mistake, so the text shows that form. */
export const accountRefusal = ({ id, status }, workspaceId) => accountStates.includes(status) ? undefined :
    `The user ${id} has the status ${JSON.stringify(status)}. The status of a user is the one of the account: ${accountStates.join(", ")}. ` +
    `A workspace deactivates the membership and not the account: give the user the status "ACTIVE" and ` +
    `memberships: [{ membershipType: "WORKSPACE", targetId: "${workspaceId}", membershipStatus: "INACTIVE" }].`;
/** One ID, or a list of them when the request sends the parameter more than once. */
const singleIds = value => [].concat(value).every(singleId);
const listQueries = {
    "projects.get": { hydrated: flag, "custom-field-entity-type": oneOf("TIMEENTRY", "USER"), "expense-limit": value => /^\d+$/.test(value) },
    // Measured (admin-domain-reads.json, reads-role-*-paging.json): page 0 and a negative page answer the first page, and a page holds up to 5,000 users.
    "users.list": { ...named, page: value => /^-?\d+$/.test(value) && Number.isSafeInteger(Number(value)),
        "page-size": value => positive(value) && Number(value) <= PAGING.operations["users.list"].maxPageSize, email: nonempty, "include-roles": flag,
        status: value => value === "ALL" || membershipStates.includes(value),
        memberships: oneOf(...joinedKinds), "sort-column": oneOf(...peopleColumns), "sort-order": direction,
        "account-statuses": value => listedAccounts.includes(value) },
    "tasks.list": { ...searchable, page: fromMinusOne, "page-size": positive, "is-active": flag, "sort-column": oneOf("ID", "NAME"), "sort-order": direction },
    "projects.list": { ...searchable, page: fromMinusOne, "page-size": positive, archived: value => value === "" || flag(value), "is-template": flag, billable: flag,
        access: oneOf("PUBLIC", "PRIVATE"), hydrated: flag, "sort-column": oneOf("ID", "NAME", "CLIENT_NAME", "DURATION", "BUDGET", "PROGRESS"), "sort-order": direction,
        clients: singleIds, "contains-client": flag, users: value => [].concat(value).every(id => /^[0-9a-f]{24}$/.test(id)), "contains-user": flag,
        "client-status": oneOf("ACTIVE", "ARCHIVED", "ALL"), "user-status": oneOf("ACTIVE", "INACTIVE"), userGroups: singleIds, "user-groups": singleIds, "contains-group": flag },
    "clients.list": { ...named, archived: flag },
    "tags.list": { ...searchable, archived: flag, "excluded-ids": singleId },
    "userGroups.list": { ...named, includeTeamManagers: flag },
    "timeEntries.listInProgress": page,
    "timeEntries.listForUser": { ...page, page: fromMinusOne, description: nonempty, start: listBound, end: listBound,
        "get-week-before": listBound, project: singleId, task: singleId, tags: singleIds, "project-required": flag, "task-required": flag,
        "in-progress": flag, hydrated: flag,
        timeViewMode: value => value === "TIME_SENSITIVE_VIEW" },
    "timeOffPolicies.list": { ...named, status: value => ["ACTIVE", "ARCHIVED", "ALL"].includes(value) },
    "holidays.list": page,
};

const simpleReads = new Set([
    "workspaces.get", "users.list", "users.filterWorkspaceUsers", "projects.list", "clients.list", "tags.list",
    "timeOff.list", "timeOffPolicies.list", "holidays.list",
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
    if (!plain(policy)) return absent("policies", "path.policyId");
    if (action === "timeOffPolicies.create" && !nonempty(body.name)) return outside("A new policy needs a nonempty name.", "body.name");
    const scope = policyScope(policy, seed);
    return { policyScope: scope, archived: policy.archived === true };
}

const timeOffActions = new Set(["timeOff.submit", "timeOff.submitForUser", "timeOff.withdraw", "timeOff.changeTimeOffRequestStatus",
    "balances.update", "balanceAssignment.createBalanceAssignment", "balanceAssignment.updateBalanceAssignment",
    "balanceAssignment.deleteBalanceAssignment"]);

function timeOffFacts(action, params, request, ctx) {
    const { seed, userId } = ctx;
    if (action.startsWith("timeOff.") && !byId(seed, "policies", params.policyId)) return absent("policies", "path.policyId");
    if (action === "timeOff.withdraw" || action === "timeOff.changeTimeOffRequestStatus") {
        const row = byId(seed, "timeOffRequests", params.requestId);
        if (!row) return absent("timeOffRequests", "path.requestId");
        const actor = subject(userId, row.userId);
        return actor ? { subject: actor, approvalState: row.status?.statusType } : noIdentity("seed.timeOffRequests");
    }
    if (action === "timeOff.submitForUser") {
        const actor = subject(userId, params.userId);
        return actor ? { subject: actor } : noIdentity("path.userId");
    }
    return {};
}

function templateFacts(verb, params, { body, query = {} }, { seed }) {
    if (verb === "getTemplates") {
        const accepted = ["name", "page", "page-size"], extra = Object.keys(query).find(key => !accepted.includes(key));
        return extra === undefined ? {} : outside("The twin does not answer the template list with the query parameter " + extra + ".",
            "query." + extra, accepted.map(key => "query." + key));
    }
    if (verb === "createMany") {
        if (!Array.isArray(body) || !body.length) return { empty: true };
        const projects = templateProjects(body, seed.projects), unnamed = body.some(item => !nonempty(item?.name));
        if (!projects || unnamed) {
            return outside("Each new template needs a name and tuples that name projects of the seed.", projects ? "body.name" : "body.projectsAndTasks");
        }
        return { empty: false, project: true, visibility: projects.every(project => project.public) ? "public" : "private",
            archived: projects.some(project => project.archived === true) };
    }
    const row = byId(seed, "templates", params.templateId);
    const project = row && byId(seed, "projects", row.projectsAndTasks?.[0]?.projectId);
    if (!row) return absent("templates", "path.templateId");
    return { empty: false, project: Boolean(project), ...(project && { visibility: project.public ? "public" : "private",
        archived: project.archived === true }) };
}

function requestFacts({ action, params }, request, ctx) {
    const { seed, settings, scope, userId } = ctx;
    const { query = {}, body = {} } = request;
    if (!plain(query) || (!plain(body) && !(["timeEntries.startTimer", "templateDeprecated.createMany"].includes(action) && Array.isArray(body)))) {
        return outside("The twin reads the body of this operation as a JSON object.", "body");
    }
    // A caller who may create no such record is refused whatever else the body holds (write-errors-member.json rows 62 and 63).
    const reserved = { "tasks.create": "onlyAdminsCreateTask", "projects.create": "onlyAdminsCreateProject" }[action];
    const manages = managesProject({ role: ctx.role, users: seed.users, userId }, params.projectId);
    // A member and a team manager who delete a task are refused whatever the task holds: also in a project without this task, where an administrator reads
    // "Task doesn't belong to Project" (live-project-writes.json rows 219, 227 and 235).
    const refused = reserved ? creationRefused(ctx.role, settings, scope, reserved, manages) : action === "tasks.delete" && ["member", "team_manager"].includes(ctx.role) && !manages;
    if (!refused && fullRequestRow(action, params, request, ctx) === undefined) return;
    const filters = listQueries[action];
    if (filters) {
        for (const [key, value] of Object.entries(query)) {
            if (!Object.hasOwn(filters, key)) {
                return outside("The twin does not answer this list with the query parameter " + key + ".", "query." + key,
                    Object.keys(filters).map(name => "query." + name));
            }
            if (!filters[key](value, action)) return outside("No recording shows this list with " + key + "=" + value + ".", "query." + key);
        }
        if (query.start && query.end && Date.parse(query.start) > Date.parse(query.end)) {
            return outside("No recording shows a list whose start is after its end.", "query.start");
        }
    }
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
    if (resource === "entityChangesExperimental") {
        return query.type ? { changes: query.type } : outside("The list of changes is recorded only with the query parameter type.", "query.type");
    }
    if (action === "users.removeRole" || action === "workspaces.updateUserStatus") return adminTarget(action, params, query, body, ctx);
    if (action === "approvals.list") return { approvalState: query.status };
    if (resource === "memberProfiles" || action === "users.updateUserCustomFieldValue") {
        const facts = profileFacts(action, params, request, ctx);
        return facts && managerFacts(facts, ctx, verb === "get" ? undefined : params.userId);
    }
    if (["users.findUserTeamManagers", "balances.getForUser", "scheduling.getUserCapacity",
        "holidays.listInPeriod"].includes(action)) {
        const target = subject(userId, params.userId ?? query["assigned-to"] ?? userId);
        return target ? managerFacts({ subject: target }, ctx) : noIdentity(params.userId ? "path.userId" : "query.assigned-to");
    }
    if (["tags.create", "clients.create", "projects.create"].includes(action)) {
        if (!nonempty(body.name)) return outside("A create is recorded only with a nonempty name.", "body.name");
        const grant = creationGrant(action, settings, scope);
        const project = action === "projects.create";
        if (refused) return grant;
        const unrecorded = ["hourlyRate", "costRate", "memberships", "userGroups", "currencyId", "tasks"].find(key => body[key] &&
            !(project && (partsOf(action).includes(key) || (administers(ctx.role) && ["hourlyRate", "costRate"].includes(key)))));
        if (unrecorded) return outside("No recording creates this record with " + unrecorded + " in the body.", "body." + unrecorded);
        if (!project) return grant;
        if (body.billable !== undefined && (!administers(ctx.role) || typeof body.billable !== "boolean")) {
            return outside("billable is recorded only as true or false in an owner's or admin's create of a project.", "body.billable");
        }
        if (body.isPublic === undefined) return { ...grant, usesProjectDefault: true };
        if (body.isPublic === false) return { ...grant, visibility: "private" };
        if (body.isPublic === true) return grant;
        return outside("A project is recorded with isPublic as true or false, or without it.", "body.isPublic");
    }
    if (resource === "scheduling" && ["createRecurring", "updateRecurring", "copy", "deleteRecurring", "changeRecurringPeriod"].includes(verb)) {
        return assignmentFacts(verb, params, query, body, ctx, projectFacts);
    }
    if (resource === "expenseCategories") return categoryFacts(verb, params.categoryId, query, body, seed);
    if (["clients", "tags"].includes(resource)) {
        const id = params.tagId ?? params.clientId;
        const record = byId(seed, resource, id);
        if (verb === "update" && !nonempty(body.name)) return outside("An update is recorded only with a nonempty name.", "body.name");
        if (!record) return absent(resource, params.tagId ? "path.tagId" : "path.clientId");
        return typeof record.archived === "boolean" ? { archived: record.archived } :
            outside("The seeded record must hold archived as true or false.", "seed." + resource);
    }
    if (params.projectId && ["projects", "tasks", "scheduling"].includes(resource)) {
        const project = byId(seed, "projects", params.projectId);
        if (!project) return absent("projects", "path.projectId");
        const facts = projectFacts(project, ctx);
        if (!facts) return;
        if (resource === "tasks") {
            if (verb === "create") {
                const grant = creationGrant(action, settings, scope);
                if (!nonempty(body.name) || !grant) return outside("A task is recorded only with a nonempty name.", "body.name");
                return { ...facts, ...grant };
            }
            if (verb === "list") return facts;
            const task = byId(seed, "tasks", params.taskId);
            if (!task?.status || task.projectId !== project.id) {
                return outside("The seed holds no single task with this ID and a status in the project of the path.", "path.taskId");
            }
            return { ...facts, taskStatus: task.status };
        }
        if (resource === "projects") {
            if (verb === "update") {
                if (body.name !== undefined && !nonempty(body.name)) return outside("An update is recorded only without a name or with a nonempty one.", "body.name");
                if (body.memberships) return outside("No recording updates a project with memberships in the body.", "body.memberships");
            }
            const recorded = shownToManagers(action) && isManager(ctx.role, seed, userId, project.id);
            if (["updateTemplate", "setMembers", "updateMemberships"].includes(verb) && !recorded) {
                return projectControlFacts(action, params, request, ctx, facts);
            }
            if (params.userId) return { ...facts, subject: subject(userId, params.userId) };
            if (!["get", "update", "delete", "updateEstimate"].includes(verb) && !recorded) {
                return outside("Of the project operations, the twin holds recorded cases of get, update, delete, updateEstimate, updateTemplate, setMembers and updateMemberships.");
            }
        }
        return facts;
    }
    if (resource === "webhooks") {
        if (!modeledWebhookInput(verb, request)) return outside("No recording covers a webhook request with this body and query.", "body");
        if (verb === "list") return {};
        if (verb === "create") return { webhookEvent: body.webhookEvent };
        const hook = byId(seed, "webhooks", params.webhookId);
        if (!hook) return absent("webhooks", "path.webhookId");
        if (!hook.webhookEvent || !subject(userId, hook.userId) || (verb === "update" && !enabledWebhook(hook))) {
            return outside("The seeded webhook needs a webhookEvent and a user, and an update is recorded only for an enabled webhook.", "seed.webhooks");
        }
        return { webhookEvent: hook.webhookEvent, subject: subject(userId, hook.userId) };
    }
    if (resource === "expenses") {
        const control = expenseFacts(verb, params, request, ctx);
        if (!control || verb === "list") return control?.facts;
        const actor = subject(userId, control.userId);
        if (!actor) return noIdentity("seed.expenses");
        const writeTarget = ["create", "update", "delete"].includes(verb) ? control.userId : undefined;
        return managerFacts({ ...control.facts, subject: actor }, ctx, writeTarget);
    }
    if (Object.hasOwn(neverMeasured, action)) return outside(neverMeasured[action]);
    return outside("The twin holds no recorded case of this operation." + (timeOffActions.has(action) || resource === "templateDeprecated" ?
        " It answers this operation from its state with configure({ decisions: \"model\" })." : ""));
}

function recordedReply(role, source, recordedBy = "owner") {
    return role === recordedBy ? { source, evidence: "observed" } :
        { source: "spec/evidence/capability-roles.json#/admin", evidence: "inferred", httpSource: source };
}

/**
 * A report is decided by its request: the measured checks of emulator-report-rules.mjs, then 200. The evidence of a 200
 * is a recorded 200 of the same report for the same role, and that of a refusal the first row with the same status and code.
 */
function reportDecision(action, body, { role, plan, settings }) {
    const gate = predictClockifyResponse(action, { plan });
    if (gate.evidence === "documented" && gate.status === "restricted") return gate;
    const kind = reportKind(action), [refusal, why] = explained(() => reportRefusal(kind, body, { role, settings }));
    if (refusal === null) return unexplained(action, why);
    if (refusal) {
        const { status: http, code, message: reason, source = measuredRefusal(action, http, code), inferred } = refusal;
        if (!source) return unknown("Clockify refuses this request in another report, and no recording shows it for this one: " + reason, action, "body");
        return { action, status: "restricted", evidence: inferred ? "inferred" : "observed", source, http, code, reason, text: reason };
    }
    const { decision } = measuredRoleAnswer(roleOperationId(action), role, settings), source = answeredReport(kind, role, body, settings);
    if (["deny", "unknown"].includes(decision) || !source) return unknown("No recording shows this report for this role in these settings.", action, "role");
    return { action, status: "supported", evidence: "observed", source, http: 200, code: null };
}

/** The answer to a shared-report request. sharedReportRefusal holds the rule; an accepted request cites the model, or the role's own row. */
function sharedReportDecision(action, params, request, options) {
    const { role, plan, settings, userId, seed } = options, gate = predictClockifyResponse(action, { plan });
    if (gate.evidence === "documented" && gate.status === "restricted") return gate;
    const [refusal, why] = explained(() => sharedReportRefusal(action.split(".")[1], params, request, options));
    if (refusal === null) return unexplained(action, why);
    if (refusal) {
        const { http, code, message: reason, inferred } = refusal;
        return { action, status: "restricted", evidence: inferred ? "inferred" : "observed", source: measuredRefusal(action, http, code), http, code, reason, text: reason };
    }
    const target = byId(seed, "sharedReports", params.sharedReportId);
    const { isPublic = false } = target ?? (action === "sharedReports.create" ? request.body : { isPublic: true });
    const entity = { ...(!isPublic && { visibility: "private" }), ...(target && { subject: subject(userId, target.userId) }) };
    const modeled = predictClockifyResponse(action, { ...options, entity });
    if (modeled.status === "supported") return { ...modeled, entity };
    const { source } = measuredRoleAnswer(roleOperationId(action), role, settings);
    if (!source) return unknown("No recording shows this shared-report request for this role in these settings.", action, "role");
    return { action, entity, status: "supported", evidence: "observed", source, http: action === "sharedReports.delete" ? 204 : 200, code: null };
}

function adminTarget(action, params, query, body, { role, seed, workspaceId }) {
    if (role !== "admin") return outside("This operation is recorded only for an admin who acts on another admin or on the owner.", "role");
    if (Object.keys(query).length) return outside("This operation is recorded without query parameters.", "query." + Object.keys(query)[0]);
    const target = rosterAssignment(seed.users ?? [], params.userId, workspaceId)?.role;
    if (action === "users.removeRole") {
        if (target === "admin" && only(body, ["role"]) && body.role === "WORKSPACE_ADMIN") return { targetRole: target };
        return outside("An admin's role removal is recorded only for another admin of the seed, with only role WORKSPACE_ADMIN in the body.", "path.userId");
    }
    if (administers(target) && only(body, ["status"]) && body.status === "INACTIVE") return { targetRole: target };
    return outside("An admin's status change is recorded only for an admin or the owner of the seed, with only status INACTIVE in the body.", "path.userId");
}

/** Derive entity facts from an HTTP-shaped request and already-known local records. */
export function predictClockifyRequest(request, options) {
    const route = matchRoute(request);
    if (!route) return unknown("No matching operation in the catalog.");
    const { action, params } = route;
    if (!plain(options)) return unknown("Supply a workspace context.", action);
    const { role, plan = "TRIAL", settings, recordedSettings, userId, workspaceId, region = "global", tokenType = "apiKey",
        seed = {}, scope = {} } = options;
    // The link of a shared report is the only answered path without a workspace.
    if (!workspaceId || workspaceId !== (action === "sharedReports.view" ? workspaceId : params.workspaceId) || !validActor(options) || !plain(settings) || !plain(seed) || !plain(scope)) {
        return unknown("The workspace, role or settings are missing or inconsistent.", action);
    }
    for (const [key, rows] of Object.entries(seed)) {
        if (!["users", "entries", "projects", "tasks", "tags", "clients", "invoices", "expenses", "approvals",
            "webhooks", "customFields", "assignments", "expenseCategories", "sharedReports", "groups", "memberProfiles", "holidays", "policies", "templates", "timeOffRequests"].includes(key)) continue;
        if (!Array.isArray(rows) || rows.some((row) => !plain(row) ||
            (row.workspaceId != null && row.workspaceId !== workspaceId))) {
            return unknown("A seed record is invalid or belongs to another workspace.", action, "seed." + key);
        }
    }
    if (conflictingCaller(seed.users, userId, role, workspaceId)) {
        return unknown("The caller conflicts with the local roster.", action, "seed.users");
    }
    if (reportKind(action)) return reportDecision(action, request.body, { role, plan, settings });
    if (action.startsWith("sharedReports.")) {
        return sharedReportDecision(action, params, request, { role, plan, settings, recordedSettings, userId, region, tokenType, seed, twinAsks: options.twinAsks });
    }
    const running = action === "timeEntries.get" && byId(seed, "entries", params.timeEntryId);
    if (running?.timeInterval?.end === null) {
        if (!administers(role) || plan !== "TRIAL" || tokenType !== "apiKey") {
            return unknown("The read of a running entry is recorded on the plans TRIAL and ENTERPRISE, and for a role below administrator with an entry of its own or of a public project " +
                "whose entries the workspace does not hide.", action, administers(role) ? undefined : "role");
        }
        const entity = { subject: subject(userId, running.userId), running: true };
        return { action, entity, ...recordedReply(role, model().runningRead), status: "supported", http: 200, code: null };
    }
    if (action.startsWith("customFields.")) {
        const gate = predictClockifyResponse(action, { plan });
        if (gate.evidence === "documented" && gate.status === "restricted") return gate;
        const project = params.projectId && projectFacts(byId(seed, "projects", params.projectId), { userId, role, seed });
        const [control, why] = explained(() => fieldRequest(action.split(".")[1], params, request, seed, project));
        if (!control) return unexplained(action, why);
        if (action === "customFields.listForWorkspace" && !administers(role) && seed.customFields?.length) {
            return unknown("This roster role has no recorded workspace list with a field present.", action, "role");
        }
        const { shape, entity } = control;
        if (!shape) {
            const decision = predictClockifyResponse(action, { role, plan, settings, recordedSettings, userId, region, tokenType, entity, twinAsks: options.twinAsks });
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
    if (action === "tasks.update" && plain(request.body) && explained(() => keepsAssignees(params, request.body, { role, userId, settings, seed }))[0]) {
        const reason = "You don't have permission to perform this action.";
        return { action, status: "restricted", evidence: onlyByGroup(byId(seed, "projects", params.projectId), userId) ? "inferred" : "observed", source: measuredRefusal(action, 403, 403), http: 403, code: 403, reason, text: reason };
    }
    const [entity, why] = explained(() => requestFacts(route, request, { role, userId, workspaceId, settings, recordedSettings, seed, scope,
        now: options.now, decisions: options.decisions }));
    if (!entity) {
        const gate = predictClockifyResponse(action, { plan });
        return gate.evidence === "documented" && gate.status === "restricted" ? gate : unexplained(action, why);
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
    const decide = entity => predictClockifyResponse(action, { role, plan, settings, recordedSettings, userId, region, tokenType, entity, twinAsks: options.twinAsks });
    let decision = decide(entity);
    if (decision.status !== "supported" && !decision.requiredPlan && shownToManagers(action) && isManager(role, seed, userId, params.projectId)) {
        const [answer, unshown] = explained(() => managerAnswer(action, entity, { params, body: request.body }, { settings, seed, made: options.madeProject === true }, decide({ ...entity, managed: false }).status === "supported"));
        if (!answer) return unexplained(action, unshown);
        decision = { action, ...answer };
    }
    const joined = decision.status === "unknown" && joinedAnswer(action, entity, request.body, { role, settings, scope });
    if (joined) decision = { action, ...joined };
    // Only where the twin asks: it refuses a name that is taken after this (developer-walk-001-20261221210901542.json row 942).
    const creation = options.twinAsks === true && decision.http === null && !decision.requiredPlan && creationRow(action, role, settings, scope, entity);
    if (creation) {
        const [http, code] = model().outcomes.get(creation);
        decision = { action, status: http < 400 ? "supported" : "restricted", evidence: "inferred", source: creation, http, code };
    }
    // The recorded success is that of a free name, an open client and known assignees.
    const writes = decision.status === "supported" && plain(request.body);
    const stranger = writes && ["tasks.create", "tasks.update"].includes(action) &&
        assigneeRefusal(request.body, byId(seed, "projects", params.projectId) ?? {}, seed, action === "tasks.create");
    if (stranger?.why) return unexplained(action, stranger.why);
    const conflict = stranger?.message ?? (writes && recordConflict(action, params, storedInput(action, request.body), seed));
    if (conflict) {
        if ((stranger || action.startsWith("projects.")) && !administers(role)) return unknown("Only administrators have a recording of this refusal: " + conflict, action, "role");
        return { action, entity, status: "restricted", evidence: "observed", source: measuredRefusal(action, 400, 501), http: 400, code: 501, reason: conflict, text: conflict };
    }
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
    // The decision says that the role may do this, and this row shows it for a request with assignees, an estimate or another part of its own.
    const source = decision.status === "supported" && !joined && fullRequestRow(action, params, request, { role, userId, seed });
    return { ...decision, entity, ...(source && { source, evidence: "observed", httpSource: undefined }) };
}
