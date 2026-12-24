import { isDeepStrictEqual } from "node:util";
import { accountRefusal, bodyAnswer, matchRoute, predictClockifyRequest, emulatorEvidence, emulatorProfile, measuredDefaultVisibility, unmatched, untoldRefusal, presumedRefusal } from "./emulator-admission.mjs";
import { administrationDecision } from "./emulator-administration.mjs";
import { followPeriod, keepSubmissions } from "./emulator-approval-records.mjs";
import { readBody } from "./emulator-body.mjs";
import { changedEntries, rememberEntryReceipt } from "./emulator-entry-controls.mjs";
import { assumedRead, entryAdmission, entryRefusal, missingField, storedEntry } from "./emulator-entry-rules.mjs";
import { expenseForm } from "./emulator-expenses.mjs";
import { fieldAnswer } from "./emulator-fields.mjs";
import { entityAnswer, seesProject } from "./emulator-entities.mjs";
import { moneyDecision } from "./emulator-finance.mjs";
import { limitForEveryRole, statedBody, storedInput } from "./emulator-input-limits.mjs";
import { activeMembership, assertNever, projectColor, utcInstant } from "./entry-shapes.mjs";
import { emulatorPlans, environmentPatch, expiredTokenBody, roleBindings } from "./emulator-environment.mjs";
import { bodyRefusal, planFeatures, planOf, planRefusal, refuseUnavailableSettings } from "./emulator-plans.mjs";
import { faultControls, ratedProject, staleRates } from "./emulator-faults.mjs";
import { listedWorkspace, personView } from "./emulator-directory.mjs";
import { boundRefusal } from "./emulator-entry-list.mjs";
import { modelDecision, settledDecision, stateFacts } from "./emulator-outcomes.mjs";
import { answersPeople, peopleAnswer, timeOffIsOff } from "./emulator-people.mjs";
import { newRate, PROJECT_RATE, seededRates } from "./emulator-people-rules.mjs";
import { queueProbe } from "./emulator-probe-queue.mjs";
import { readQuery } from "./emulator-query.mjs";
import { prepareRequest } from "./emulator-records.mjs";
import { assigneeRefusal, estimateRefusal, isManager, ownProjectAnswer, recordConflict, unreadableEstimate } from "./emulator-projects.mjs";
import { deletedAssignment } from "./emulator-timeoff.mjs";
import { administers, creationRefused, namedOwner, rememberProject, rosterAssignment, tasksReserved } from "./emulator-controls.mjs";
import { explained, find, malformedId, misplaced, nameTaken, notInSet, unseen, weekStartOf } from "./emulator-values.mjs";
import { createClock, limiter, measuredVisibilityMs, modeledQuota, quotaBody, replica } from "./emulator-time.mjs";
import { webhookQueue } from "./emulator-webhooks.mjs";
import { PAGING } from "./emulator-behavior.generated.mjs";
import { EMPTY_BODY_REFUSALS, MISSING_ID_REFUSALS } from "./emulator-write-refusals.mjs";
import { measuredRefusal } from "./emulator-measured-refusals.generated.mjs";
import { lockProfile } from "./fixtures.mjs";
import { MOCK_ROLE_FIXTURES } from "./mock-clockify-server.mjs";
import { seedWorkspace } from "./scenarios.mjs";

export { emulatorEvidence, emulatorSettings, predictClockifyRequest, predictClockifyResponse } from "./emulator-admission.mjs";
export { parseReadAfterWrite } from "./emulator-timing.mjs";
export { parseTotalVisibility } from "./emulator-totals.mjs";

/** The address of a request that names no host: the twin itself, and none of the hosts of Clockify. */
const origin = "http://127.0.0.1";
const marker = "X-Clockify-Emulator";
/** Marks a reply that follows a rule recorded for another role or for a neighbouring request. */
const inferred = Object.freeze({ "X-Clockify-Emulator-Evidence": "inferred" });
const faultMarker = "X-Clockify-Emulator-Fault";
const decisionMarker = "X-Clockify-Emulator-Decision";
const operationMarker = "X-Clockify-Emulator-Operation";
// A refusal that is not 401, 403 or 404 names what the model matched, so a test author can see why.
const modelMessage = (status, action, role, facts) => status === 404 ? "Not found" : status === 401 ? "Unauthorized" :
    status === 403 ? "Forbidden" : `The behaviour model refuses ${action} for the ${role} role with HTTP ${status}` +
        `${Object.keys(facts).length ? ` given ${Object.entries(facts).map(([key, value]) => `${key}=${typeof value === "object" ? JSON.stringify(value) : value}`).join(", ")}` : ""}.` +
        " No recording covers this request.";
// A role refusal (HTTP 403) with body code 501 reads "Access Denied" in 4,450 of the 4,451 rows with an unredacted message
// across every file in spec/evidence/recordings/ and spec/evidence/samples/; the other one is clears-project-manager.json's
// "Action not allowed. Enable rates in your workspace settings.", a settings refusal. With body code 403 it reads as the
// shared-report and report refusals do, and with 1003 as each of the 17 rows with a text (live-settings-lock.json). The body code still
// comes from the model or the measured decision.
const deniedText = { 501: "Access Denied", 403: "You don't have a permission for that action", 1003: "Can't edit locked time entry." };
// Only the read of one task names the project that the caller does not see (live-outside-projects.json rows 41, 51 and 83, live-project-details.json
// rows 58 and 72). The project, its list of tasks and the writes read "Access Denied" (rows 38 to 40, 46 to 50, 56 and 57).
const deniedTask = ({ action, params }, code) => action === "tasks.get" && code === 403 ? `You are not allowed to see the project with ID ${params.projectId}.` : undefined;
const notVisible = Symbol("not visible yet");
const maxBodyBytes = 1_048_576;
const maxRequests = 10_000;
const maxId = Number.MAX_SAFE_INTEGER;
const heldTables = { timeEntryId: "entries", expenseId: "expenses", clientId: "clients", tagId: "tags",
    projectId: "projects", taskId: "tasks", invoiceId: "invoices" };
// Measured with the owner's API key: a well-formed or malformed ID that names no record answers 400, code 501,
// "<Record> doesn't belong to Workspace" (spec/evidence/recordings/entry-rules-2026-12-22.json row 87, admin-domain-scheduling.json
// row 54, live-invoice-parts.json row 60, malformed-ids.json).
const absentNames = { timeEntryId: "Time entry", projectId: "Project", invoiceId: "Invoice" };
const heldReads = new Set(["timeEntries.get", "expenses.get", "projects.get", "tasks.get",
    "tasks.list", "scheduling.listOnProject", "invoices.get", "invoices.export",
    "invoicePayments.list"]);

// The task list of a missing project was answered this way 14 times in 32, and 404 "PROJECT with ID '…' not found" otherwise.
// Clockify changes between the two from one request to the next, also for a deleted project and for an ID that is no ID. The
// read of one task there changes between the two sentences below (live-absent-projects.json, held out: no
// readable recording shows it). Add-on tokens saw both answers for the list, too (addon-scopes-partial.json).
function absentAnswer(missing) {
    const message = missing[0] === "taskId" ? "Task doesn't belong to Project" :
        (absentNames[missing[0]] ?? "Record") + " doesn't belong to Workspace";
    return json(400, { code: 501, message }, {}, "observed");
}

// Measured with the owner's API key (spec/evidence/recordings/replace-updates.json): a PUT that omits the field the
// replace needs answers 400, code 501, and changes nothing.
const replaceNeeds = {
    "tasks.update": { field: "name", table: "tasks", id: "taskId", message: "Task name is required" },
};

// The measured refusal of a replace update without its needed field, for a record the caller can see; else undefined.
function replaceRefusal(route, body, seed) {
    const need = replaceNeeds[route.action];
    if (!need || !body || typeof body !== "object" || Array.isArray(body)) return undefined;
    const value = body[need.field];
    if (value !== undefined) return undefined;
    if (!seed[need.table].some(row => row.id === route.params[need.id])) return undefined;
    return json(400, { code: 501, message: need.message }, {}, "observed");
}

// A module that is off refuses its list for every role: capabilities-sweep-expenses-off-20261213220216570.json rows 1089, 1111, 1133 and 1155,
// ...invoices-off-20261213234744239.json rows 1101, 1123, 1145 and 1167, ...targets-scheduling-20261214053235720.json rows 1160, 1182, 1204 and 1226,
// and for the approval list role-rows/settings-approvals-off.json rows 17, 23, 33, 42 and 62.
const moduleOff = {
    "expenses.list": s => s.expensesEnabled === false,
    "invoices.list": s => s.invoicingEnabled === false,
    "scheduling.list": s => s.schedulingEnabled === false,
    "approvals.list": s => s.timeApprovalEnabled === false,
    // capabilities-sweep-task-rates-off-20261214010011932.json rows 756 and 757, ...cost-rates-off-20261214011217437.json row 757.
    "tasks.updateBillableRate": s => s.taskRateEnabled === false,
    "tasks.updateCostRate": s => s.taskRateEnabled === false || s.isCostRateActive === false,
    // Row 762 of the same file. Row 761 stores the hourly rate.
    "projects.updateUserCostRate": s => s.isCostRateActive === false,
};
const memberRates = new Set(["projects.updateUserHourlyRate", "projects.updateUserCostRate"]);
const lockedRoles = new Map([["team_manager", 0], ["project_manager", 70], ["member", 140]]);
const futureSince = "You entered invalid value for field : [since]. Values that represent [since] can be null and can't be empty and " +
    "can't be in future. Please make sure that the [since] date is not greater than 9999-12-31 and not less than 0001-01-01. " +
    "Ensure that the [since] date is in following format: \"yyyy-MM-ddThh:mm:ssZ\" Example: 2018-11-29T13:00:46Z.";
const lockedEntry = { status: 403, code: 1003, message: deniedText[1003] };

/**
 * The writes that a lock date refuses, each with its row for a team manager in capabilities-sweep-locks-fixed-20261215210326909.json. The sweep of the
 * date that an automatic lock sets has the same rows. A project manager's request stands 70 rows later (lockedRoles), and a member's 140.
 */
const lockRows = { create: 96, createForUser: 97, update: 99, delete: 101, deleteMany: 104, startTimer: 106, duplicate: 108, updateForUser: 114 };
/** The rows of live-settings-lock.json where a new timer from before a fixed lock date is refused while another one from before it runs. */
const lockedTimers = { member: 70, team_manager: 105 };

/**
 * The refusal of a write that touches an own entry from before the lock date, or that gives an entry such a start: one of several is enough
 * (live-settings-lock.json rows 61 and 65), and a move out of the locked time is refused too (row 57). A new timer may start before the date while no
 * other one runs (rows 112, 182 and 252 of the sweep).
 */
function lockRefusal({ action, params }, { body, query }, settings, { role, userId, seed }, cutoff) {
    const [table, verb] = action.split("."), row = table === "timeEntries" ? lockRows[verb] : undefined, early = start => Date.parse(start) < cutoff;
    if (row === undefined || (verb === "createForUser" && (params.userId !== userId || body?.end == null))) return undefined;
    const running = seed.entries.filter(item => item.userId === userId && item.timeInterval?.end == null), fixed = settings.automaticLock == null;
    let source = "spec/evidence/cassettes/elevation/capabilities-sweep-locks-" + (fixed ? "fixed-20261215210326909" : "automatic-20261215210538862") + ".json#/rows/" +
        (row + lockedRoles.get(role));
    if (verb === "create" && body?.end == null) {
        const sides = new Set([body?.start, ...running.map(item => item.timeInterval?.start)].map(early));
        if (!running.length || !sides.has(true)) return undefined;
        if (sides.size > 1 || !fixed || !lockedTimers[role]) {
            return unseen("No recording starts this role's timer under this lock while another one runs and one of the two starts lies before the lock date.", "settings.lockTimeEntries");
        }
        source = "spec/evidence/recordings/live-settings-lock.json#/rows/" + lockedTimers[role];
    }
    const writes = [body].flat().filter(item => item && typeof item === "object");
    const ids = [params.timeEntryId ?? query?.["time-entry-ids"] ?? writes.map(item => item.id)].flat();
    const touched = verb === "updateForUser" ? running.filter(() => params.userId === userId) : seed.entries.filter(item => item.userId === userId && ids.includes(item.id));
    const own = verb.startsWith("create") || touched.length > 0;
    if (!own || !(touched.some(item => early(item.timeInterval?.start)) || writes.some(item => early(item.start)))) return undefined;
    // No recording says which refusal comes first for an entry that also lacks a field that the workspace asks for.
    const kept = verb.startsWith("delete") ? [] : ["duplicate", "updateForUser"].includes(verb) ? touched : writes;
    if (kept.some(item => missingField(item, settings))) return undefined;
    return { ...lockedEntry, source };
}

/**
 * Refusals a workspace setting decides on its own, as recorded: a module's list read with the module off, a manual
 * create or an end edit under timer-only tracking (403, 4030), and a non-administrator's write to its own entry before
 * a fixed lock date (403, 1003). Anything else is left to the recorded decisions.
 */
export function settingRefusal(route, { body, query }, settings, { role, userId, workspaceName, seed, now }) {
    const action = route?.action;
    // The SDK's input limits refuse the other forms of a date for a project and its members (live-more-time-forms.json rows 275 to 293).
    if (/^(?:tasks|workspaces)\.update\w*Rate$/.test(action) && typeof body?.since === "string" && !/T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(body.since)) {
        return unseen("No recording sends this request with a since without a time, seconds or a zone.", "body.since");
    }
    // A user rate whose since lies in the future is refused whatever the settings, as recorded (live-project-writes.json rows
    // 106 and 130).
    if (typeof body?.since === "string" && Date.parse(body.since) > now) {
        if (action === "workspaces.updateUserHourlyRate" || (memberRates.has(action) && administers(role))) return { status: 400, code: 501, message: futureSince };
        if (memberRates.has(action) || /^tasks\.update(Billable|Cost)Rate$/.test(action)) {
            return unseen("No recording sends this request with a since that lies in the future.", "body.since");
        }
    }
    // So is such a rate inside a project (measured 2026-12-23).
    if (/^projects\.(?:create|update)$/.test(action) && administers(role) && [body?.hourlyRate, body?.costRate].some(rate => Date.parse(rate?.since) > now)) {
        return { status: 400, code: 501, message: futureSince };
    }
    if (moduleOff[action]?.(settings)) return { status: 403, code: 501, message: "Access Denied" };
    const manual = body && typeof body === "object" && !Array.isArray(body) && body.end != null;
    if (settings.timeTrackingMode === "STOPWATCH_ONLY" && manual && typeof workspaceName === "string") {
        // As recorded: "Creating time entry with 'end' value", but "Updating time entry 'end' value".
        const verb = action === "timeEntries.create" && ["owner", "admin", "member"].includes(role) ? "Creating time entry with" :
            action === "timeEntries.update" && role === "member" ? "Updating time entry" : undefined;
        if (verb) {
            return { status: 403, code: 4030, message: "Manual time tracking disabled on '" + workspaceName + "' workspace. " + verb + " 'end' value is not allowed" };
        }
    }
    // Under timer-only tracking nobody copies an own entry, and only an administrator edits own entries in bulk with an end.
    const untold = row => ({ status: 403, code: 4030, message: untoldRefusal + " Manual time tracking is disabled in this workspace.",
        source: "spec/evidence/cassettes/elevation/capabilities-sweep-targets-timer-mode-20261214070656640.json#/rows/" + row });
    if (settings.timeTrackingMode === "STOPWATCH_ONLY" && route.params.userId === userId) {
        if (action === "timeEntries.duplicate") return untold(821);
        if (action === "timeEntries.startTimer" && !administers(role) && Array.isArray(body) && body.some(item => item?.end != null)) return untold(852);
    }
    const cutoff = Date.parse(settings.lockTimeEntries);
    if (!Number.isFinite(cutoff) || !lockedRoles.has(role)) return undefined;
    return lockRefusal(route, { body, query }, settings, { role, userId, seed }, cutoff);
}

// Measured with each role's API key (spec/evidence/recordings/write-errors*.json): writes on projects,
// tasks and time entries that name no record, leave out the name, reuse a taken name, delete an active record or name an
// archived client or tag answer 400, code 501, and change nothing. A task update of an unknown task answers 404, no body.
// Owner and admin get every answer. For every role Clockify checks a create's name and the
// records a new entry names before the role: those answers ("first") come before a recorded role refusal.
const measuredFirst = Symbol("checked before the role");
// Clockify stores the hourly rate of a project update before it refuses the archived client in the same body (developer
// walk, rows 743 and 745).
const storedRate = Symbol("stored although refused");
const refused = message => json(400, { code: 501, message }, {}, "observed");
const denied = () => json(403, { code: 501, message: deniedText[501] }, {}, "observed");
/** The refusal of a malformed ID, `{ why }` when no recording shows one, or undefined for a well-formed ID. */
const malformed = (id, parameter, text) => {
    const bad = malformedId(id, parameter, text);
    return bad?.message ? refused(bad.message) : bad;
};
// A role that may not write in every project is refused one that it names wrongly: 403 for an ID that names none, 400 for one that is no ID.
const foreignProject = id => malformed(id, "path.projectId") ?? denied();
const taskStates = ["ACTIVE", "DONE", "ALL"], projectColumns = ["ID", "NAME", "CLIENT_NAME", "DURATION", "BUDGET", "PROGRESS"];
const named = value => typeof value === "string" && value !== "";
// Templates are refused alike for every role (spec/evidence/recordings/write-errors-*.json rows 76 to 81, repeats-*-misc.json,
// omissions-gap2-*.json, probe-project-lists.json rows 73 to 75). A missing template also answered "Template doesn't belong to Workspace".
/**
 * The refusal of a request for templates (write-errors-*.json, live-templates.json rows 20 to 25, 39 to 62 and 64 to 77). For a template that
 * does not exist Clockify names the user or the workspace at random (rows 18 and 20 of repeats-member-misc.json, held out).
 * live-templates.json rows 51 and 52 have both texts for a template of another person. The twin names the user.
 */
function templateRefusal(verb, body, { templates, projects }, id, userId, role) {
    const own = templates?.filter(row => row.userId === userId);
    const taken = name => nameTaken(own, name) ? refused(`Template with name '${name}' already exists`) : undefined;
    if (verb === "createMany" && Array.isArray(body)) {
        if (!body.length) return refused("Request body is incorrect");
        const missing = [body.some(item => !named(item?.name)) && "Name is required",
            body.some(item => item?.projectsAndTasks == null) && "Project and task tuples are required"].filter(Boolean);
        if (missing.length) return refused(missing.join(","));
        if (body.some(item => item.weekStart != null && !/^\d{4}-\d{2}-\d{2}$/.test(item.weekStart))) {
            return refused("Date must be in following format: yyyy-MM-dd.");
        }
        const held = body.map(item => taken(item.name)).find(Boolean), links = body.map(item => [item.projectsAndTasks].flat());
        const empty = links.some(tuples => !tuples.length), foreign = links.flat().some(link => /^[0-9a-f]{24}$/.test(link?.projectId) && !find(projects, link.projectId));
        if ([held, empty, foreign].filter(Boolean).length > 1) return unseen("No recording has a new template with two of these faults: a taken name, no project, an unknown project.", "body");
        if (empty) return refused("You dont have any project in template");
        if (foreign) return role === "member" ? json(404, null, {}, "observed") : unseen("A new template with an unknown project is recorded only for a member.", "body.projectsAndTasks");
        return held;
    }
    const template = templates?.find(row => row.id === id);
    if (["getTemplate", "update", "delete1"].includes(verb) && template && template.userId !== userId) {
        return verb !== "update" || named(body?.name) ? refused("Template doesn't belong to User") :
            unseen("No recording updates the template of another person without a name.", "body.name");
    }
    if (!templates || !["getTemplate", "update", "delete1"].includes(verb)) return undefined;
    if (template) return verb !== "update" ? undefined : named(body?.name) ? taken(body.name) : refused("Name is required");
    return verb === "getTemplate" ? refused("Template doesn't belong to User") : json(500, { code: 500, message: "Internal server error." }, {}, "observed");
}
// The other project writes, measured with each role's API key (write-errors-*.json rows 23 to 27 and 37 to 49). A copy checks its body
// before the role.
const projectWrites = ["updateEstimate", "setMembers", "updateMemberships", "updateTemplate"];
/**
 * The refusal of a member's rate on a project (live-project-writes.json rows 107 to 118 and 131 to 142). For an unknown project the older
 * recordings also have 400 "Project doesn't belong to Workspace", and for an unknown person "User doesn't belong to Workspace", at random
 * (write-errors-repeat-owner.json rows 244 to 253 and 259 to 268).
 */
function memberRateRefusal(projectId, userId, { projects, users, groups }, elevated) {
    const project = find(projects, projectId);
    if (!elevated) return project ? undefined : Object.assign(foreignProject(projectId), { [measuredFirst]: true });
    const notFound = text => json(404, { code: 501, message: text + " not found" }, {}, "observed");
    if (!project) return notFound(`PROJECT with ID '${projectId}'`);
    if (!Array.isArray(project.memberships) || project.memberships.some(row => row.userId === userId)) return undefined;
    if (find(users, userId)) return notFound(`User membership on project with ID '${userId}'`);
    return malformed(userId, "path.userId", null) ?? (find(groups, userId) ?
        unseen("No recording sets the rate of a user group that is no member of the project.", "path.userId") : refused("User doesn't belong to Project"));
}
function projectRefusal(verb, input, seed, { projectId: id, userId }, role, reserved) {
    const { projects, users, groups } = seed, elevated = role === "owner" || role === "admin";
    if (/^updateUser(Hourly|Cost)Rate$/.test(verb)) return memberRateRefusal(id, userId, seed, elevated);
    if (verb !== "createFromTemplate") {
        if (!projectWrites.includes(verb)) return undefined;
        if (!projects.some(row => row.id === id)) {
            if (elevated) return refused("Project doesn't belong to Workspace");
            const foreign = foreignProject(id);
            return Object.assign(verb === "updateTemplate" && !foreign.why ? denied() : foreign, { [measuredFirst]: true });
        }
        // Where only administrators create projects, only they mark a template (clears-roles-member.json row 15, live-project-writes.json rows 147, 148).
        if (verb === "updateTemplate" && reserved) return denied();
        // Refused before the role, for every role (write-errors-*.json row 44, live-project-writes.json row 85).
        if (verb === "updateMemberships" && input && input.memberships === undefined && input.userGroups === undefined) {
            return Object.assign(refused("Memberships are required"), { [measuredFirst]: true });
        }
        // These two roles change the members of no project (write-errors-*.json rows 39 to 46, live-project-writes.json rows 67, 68, 88 and 89).
        if (/^(setMembers|updateMemberships)$/.test(verb) && ["team_manager", "member"].includes(role)) return denied();
        const unread = elevated && verb === "updateEstimate" && input ? unreadableEstimate(input) : undefined;
        if (unread) return json(unread.status, { code: unread.code, message: unread.message }, {}, "observed");
        const estimate = verb === "updateEstimate" && input ? estimateRefusal(input) : undefined;
        if (estimate && elevated) return estimate.why ? estimate : refused(estimate.message);
        // An amount below zero is refused before the role. No recording shows whether these faults are too.
        if (estimate) return Object.assign(unseen("The refusal of these estimates is recorded only for administrators.", "body"), { [measuredFirst]: true });
        // write-errors-admin.json rows 40, 41 and 45.
        const set = verb === "setMembers";
        const members = set ? input?.userIds : verb === "updateMemberships" ? input?.memberships?.map?.(row => row?.userId) : undefined;
        const unknown = elevated && Array.isArray(members) && members.find(member => ![...users, ...groups ?? []].some(row => row.id === member));
        if (!unknown) return undefined;
        return malformed(unknown, set ? "body.userIds" : "body.memberships", set ? undefined : null) ??
            refused(set ? "User doesn't belong to Workspace" : "User or group not a member of workspace");
    }
    const required = input && (!named(input.templateProjectId) ? "Template project id is required." : !named(input.name) && "Project name is required");
    if (required) return Object.assign(refused(required), { [measuredFirst]: true });
    const template = input && projects.find(row => row.id === input.templateProjectId);
    if (input && template && reserved) return denied(); // live-project-writes.json rows 160 and 161, write-errors-project-manager.json row 26
    if (!input || (template && !elevated)) return undefined;
    if (!template) return elevated ? refused("Project doesn't belong to Workspace") : denied();
    if (template.template !== true) return json(403, { code: 403, message: "You don't have permission to perform this action." }, {}, "observed");
    const conflict = recordConflict("projects.createFromTemplate", {}, input, seed);
    // live-other-types.json row 88.
    return conflict ? refused(conflict) : named(input.color) && !/^#[0-9A-Fa-f]{6}$/.test(input.color) ? refused("Color not valid") : undefined;
}
// Clockify's words for a task rate without an amount.
const noAmount = { updateCostRate: "Amount is required", updateBillableRate: "must not be null" };
/**
 * The refusal of a task's rate. Clockify checks the amount for every role, then the role, then the task, and last whether the workspace has
 * task rates (write-errors-*.json rows 70 to 75 and write-errors-repeat-*.json, all with task rates switched off, clears-*.json rows 102 and 105).
 * No recording shows a project manager's write in a workspace with task rates.
 */
function taskRateRefusal(verb, input, { projects, tasks }, { projectId, taskId }, role, settings) {
    const first = response => Object.assign(response, { [measuredFirst]: true });
    if (input && input.amount == null) return first(refused(noAmount[verb]));
    if (!find(projects, projectId) || tasks.some(task => task.id === taskId && task.projectId === projectId)) return undefined;
    if (role === "owner" || role === "admin") return first(refused("Task doesn't belong to Project"));
    return role === "project_manager" && settings.taskRateEnabled !== false ? undefined : denied();
}
function writeRefusal(route, body, seed, role, { settings, userId, scope }) {
    const elevated = role === "owner" || role === "admin";
    const first = response => Object.assign(response, { [measuredFirst]: true });
    const [table, verb] = route.action.split(".");
    const { params } = route;
    const input = body && typeof body === "object" && !Array.isArray(body) ? body : undefined;
    const conflict = () => { const message = recordConflict(route.action, params, input, seed); return message && refused(message); };
    if (table === "projects" && ["create", "update", "delete"].includes(verb)) {
        const record = params.projectId === undefined ? undefined : find(seed.projects, params.projectId);
        if (verb === "create" && input && !named(input.name)) return first(refused("Project name is required"));
        if (!elevated) return verb !== "create" && !record ? foreignProject(params.projectId) : undefined;
        if (verb !== "create" && !record) return refused("Project doesn't belong to Workspace");
        if (verb === "delete") return record.archived === true ? undefined : refused("Cannot delete an active project");
        if (!input) return undefined;
        const refusal = conflict();
        return refusal && verb === "update" && find(seed.clients, input.clientId)?.archived === true ?
            Object.assign(refusal, { [storedRate]: input.hourlyRate }) : refusal;
    }
    if (table === "projects") return projectRefusal(verb, input, seed, params, role, !elevated && creationRefused(role, settings, scope, "onlyAdminsCreateProject"));
    if (table === "tasks" && noAmount[verb]) return taskRateRefusal(verb, input, seed, params, role, settings);
    // probe-project-lists.json row 72, live-other-types.json row 105.
    if (table === "tasks" && (verb === "create" || (verb === "update" && seed.tasks.some(task => task.id === params.taskId && task.projectId === params.projectId))) &&
        input && named(input.status) && !taskStates.includes(input.status) && elevated) {
        return refused(notInSet("status", taskStates, "can't"));
    }
    if (table === "tasks" && verb === "create" && input && input.name == null && find(seed.projects, params.projectId)) {
        return first(refused("Task name is required"));
    }
    if (table === "tasks" && ["create", "update", "delete"].includes(verb)) {
        const project = find(seed.projects, params.projectId);
        const tasks = seed.tasks.filter(task => task.projectId === params.projectId), task = find(tasks, params.taskId);
        if (project && verb === "update" && !task) return json(404, null, {}, "observed");
        if (!project) return verb === "update" ? undefined : elevated ? refused("Project doesn't belong to Workspace") : foreignProject(params.projectId);
        const assigned = verb !== "delete" && input && assigneeRefusal(input, project, seed, verb === "create");
        if (assigned && elevated) return assigned.why ? assigned : refused(assigned.message);
        if (assigned && verb === "update") return unseen("Only an owner and an admin have a recording of an assignee that Clockify refuses.", "role");
        if (verb === "delete") {
            // Row 22 of repeats-project-manager-r13.json: who manages the project learns that the task is gone.
            if (!elevated) return task ? undefined : isManager(role, seed, userId, params.projectId) ? refused("Task doesn't belong to Project") : denied();
            return !task ? refused("Task doesn't belong to Project") : task.status === "ACTIVE" ? refused("Cannot delete an active task") : undefined;
        }
        // A taken name is refused after the role: only a caller who may write tasks in this project sees it.
        const writes = elevated || (settings.onlyAdminsCreateTask === false && !tasksReserved(settings) && seesProject(project, seed, userId));
        return writes && input ? conflict() : undefined;
    }
    if (table === "templateDeprecated") return templateRefusal(verb, body, seed, params.templateId, userId, role);
    return undefined;
}

// A read of a project or task ID that names no record, or a deleted one: administrators read which record is missing, another
// role is refused the project. The task of a known project is missing for every role that asks.
function missingReadRefusal({ action, params }, seed, role) {
    const project = seed.projects.some(row => row.id === params.projectId);
    if (action === "tasks.get" && project) {
        return seed.tasks.some(row => row.id === params.taskId && row.projectId === params.projectId) ? undefined :
            absentAnswer(["taskId"]);
    }
    if (project || !["projects.get", "tasks.list", "tasks.get"].includes(action)) return undefined;
    if (role === "owner" || role === "admin") return absentAnswer(["projectId"]);
    // live-project-writes.json rows 229, 237 and 247 to 252, live-mixed-entries.json rows 36, 37, 63 and 64. No recording shows
    // another role one task of a missing project.
    return action === "tasks.get" ? undefined : foreignProject(params.projectId);
}

function emptyBodyRefusal(route, body, seed, role) {
    const answer = EMPTY_BODY_REFUSALS[route.action];
    if (!answer?.roles.includes(role) || !body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length) return undefined;
    const held = Object.keys(route.params).filter(key => Object.hasOwn(heldTables, key));
    if (held.some(key => !seed[heldTables[key]].some(row => row.id === route.params[key]))) return undefined;
    return json(answer.status, { code: answer.code, message: answer.message }, {}, "observed");
}

// The table that holds the record each probed path parameter names.
const missingTables = { balanceAssignmentId: "balanceAssignments", customFieldId: "customFields", projectId: "projects",
    categoryId: "expenseCategories", expenseId: "expenses", holidayId: "holidays", invoiceId: "invoices", userId: "users",
    assignmentId: "assignments", sharedReportId: "sharedReports", policyId: "policies", groupId: "groups", webhookId: "webhooks" };

// Measured with each role key (spec/evidence/recordings/write-errors-*.json, spec/evidence/samples/write-refusals-repeat-*.json):
// a write whose well-formed path ID names no record answers this way. Only for a table the twin holds.
function missingIdRefusal(route, seed, role) {
    for (const [field, answers] of Object.entries(MISSING_ID_REFUSALS[route.action] ?? {})) {
        const id = route.params[field], rows = seed[missingTables[field]];
        const answer = answers[role];
        if (!answer || !Array.isArray(rows) || !/^[0-9a-f]{24}$/.test(id ?? "") || rows.some(row => row.id === id)) continue;
        return json(answer.status, { code: answer.code, message: answer.message.replaceAll("{id}", id) }, {}, "observed");
    }
    return undefined;
}

class ConnectionClosed extends TypeError {
    code = "ECONNRESET";
}

/** The write committed, then the caller's deadline passed before any reply arrived. */
class CommittedTimeout extends DOMException {
    constructor() {
        super("The request timed out after the write was committed.", "TimeoutError");
    }
}

const fullUpdates = new Set(["projects.update", "timeEntries.update"]);
// Every query parameter of these reads is measured or refused with a 501.
const strictQueries = new Set(["projects.get", "projects.list", "tasks.list"]);
// probe-project-lists.json rows 26, 32, 35 and 61.
function listQueryRefusal(action, query) {
    if (!["projects.list", "tasks.list"].includes(action)) return undefined;
    const column = action === "projects.list" ? query?.["sort-column"] : undefined;
    if (column && !projectColumns.includes(column)) return refused(notInSet("sort-column", projectColumns, "can"));
    return Number(query?.["page-size"]) <= 0 && query["page-size"] !== "" ? refused("Page size must be a positive value") : undefined;
}
// Entry times the fallback accepts, after `storedEntry` has turned each recorded form into UTC.
const recordedTimes = body => ["start", "end"].every(key => body?.[key] === undefined || body[key] === null || utcInstant(body[key]));

/** Operations whose recordings keep the status and not the reply. The reason says which recording is missing. */
const unmeasuredReplies = {
    "workspaces.create": "No recording creates a workspace, because the API cannot delete one. This twin holds one workspace. For a second one, create a second twin.",
    "files.uploadImage": "Four uploads are recorded with the status 200, without the file that was sent and without the reply.",
};
/** The reads that name no workspace in the path, each with the recording of its reply to an API key. */
const ownReads = {
    "users.getCurrentUser": "spec/evidence/recordings/live-roles.json#/rows/0",
    "workspaces.list": "spec/evidence/recordings/live-roles.json#/rows/4",
};
/** The reason and the parameter for each other form of such a read. */
function ownReadRefusal(action, { method, query }, hasBody, token) {
    const list = action === "workspaces.list";
    const other = Object.keys(query).find(key => list || key !== "include-memberships" || !["true", "false"].includes(query[key]));
    return method === "GET" && !hasBody && !other && !(list && token !== null) ? undefined : [list ?
        "The list of workspaces is recorded only with an API key, without a body and without a filter." :
        "The current user is answered only for a GET without a body, with no query parameter or with include-memberships as true or false.",
    other && "query." + other];
}
/** The body code of each JSON reply, which names the recording row that a measured rule's refusal cites. */
const bodyCodes = new WeakMap();
function json(status, data, headers, kind) {
    if (data instanceof Blob) return new Response(data, { status, headers: { ...headers, "Content-Type": data.type, [marker]: kind } });
    const response = new Response(data == null || status === 204 ? null : JSON.stringify(data), {
        status, headers: { ...headers, "Content-Type": "application/json", [marker]: kind },
    });
    if (data && typeof data === "object") bodyCodes.set(response, data.code);
    return response;
}

/** The structured part of each refusal, by reply, for the request log. */
const refusals = new WeakMap();
/**
 * The twin's one refusal: HTTP 501 for a request that it has no measured answer for. `operation` is the action ID, or null
 * when the request matched no operation. `parameter` names what decided the refusal, when one thing did, and `closest`
 * what the twin answers instead (emulator-values.mjs, `outside`). The message repeats all of them for a caller that
 * prints only the message.
 */
function unknown(operation, { reason, parameter = null, closest }) {
    const refusal = { operation, parameter, reason, ...(closest && { closest }) };
    const message = (operation ? operation + (parameter ? " (" + parameter + ")" : "") + ": " : "") + reason +
        (closest ? " The twin answers: " + closest.join(", ") + "." : "");
    const reply = json(501, { code: "emulator_unknown", message, ...refusal }, operation ? { [operationMarker]: operation } : {}, "unknown");
    refusals.set(reply, refusal);
    return reply;
}

/** Why a prediction without an HTTP status is one: the reason of the admission or of the capability model, with what it names. */
function unmeasured({ status, reason, parameter, closest, match, entity, requiredPlan }, role) {
    if (requiredPlan) {
        return { reason: "The plan matrix says that this operation needs the " + requiredPlan +
            " plan. With planGates abstain, the twin gives no answer for a plan gate.", parameter: "plan" };
    }
    if (status !== "unknown") {
        return { reason: "The behaviour model says that this request is " + status + " for role " + role + (reason ? " (" + reason + ")" : "") +
            ". No recording shows the HTTP status of Clockify's answer, and the twin does not invent one." };
    }
    if (parameter !== undefined || closest || !entity) return { reason, parameter, closest };
    const blocked = match?.blockedSettings ?? [];
    if (blocked.length) {
        return { reason: reason + " No recording of this operation has these workspace settings: " + blocked.join(", ") + ".",
            parameter: "settings." + blocked[0] };
    }
    return { reason: reason + " The caller is " + role + ". The request facts are " + JSON.stringify(entity) + "." };
}

function withoutRates(rows) {
    if (Array.isArray(rows)) return rows.map(withoutRates);
    if (!rows || typeof rows !== "object") return rows;
    return Object.fromEntries(Object.entries(rows).filter(([key]) => key !== "hourlyRate" && key !== "costRate"));
}

function queryObject(params) {
    return Object.fromEntries([...new Set(params.keys())].map((key) => {
        const list = params.getAll(key);
        return [key, list.length === 1 ? list[0] : list];
    }));
}

function listener(dispatch, held, failed) {
    return async (req, res) => {
        let response;
        try {
            const chunks = [];
            let size = 0;
            for await (const chunk of req.iterator({ destroyOnReturn: false })) {
                size += chunk.length;
                if (size > maxBodyBytes) {
                    req.resume();
                    break;
                }
                chunks.push(chunk);
            }
            response = await dispatch(req.method, new URL(req.url, origin), size > maxBodyBytes ? null : Buffer.concat(chunks),
                new Headers(req.headers));
        } catch (error) {
            if (error instanceof ConnectionClosed) return res.destroy();
            if (error instanceof CommittedTimeout) {
                // Hold the reply until the client gives up or the server closes.
                held.add(res);
                res.once("close", () => held.delete(res));
                return;
            }
            response = failed(req.method, new URL(req.url, origin), error);
        }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
    };
}

function dataTables(mock, seed, scenarios) {
    const { state, tasks, expenses, fixtures, workspaceId } = mock;
    state.tasks = tasks;
    state.memberProfiles = [];
    state.balanceAssignments = [];
    state.expenses = expenses;
    if (!scenarios.includes("required-custom-fields")) {
        state.customFields = state.customFields.filter((f) => f.id !== fixtures.customField.id);
    }
    for (const entry of state.entries) {
        // Each reply works the lock out from the lock date, which can move.
        if (mock.workspace.workspaceSettings.lockTimeEntries != null || scenarios.includes("locked")) entry.isLocked = false;
        if ([fixtures.entries.own.id, fixtures.entries.other.id].includes(entry.id)) {
            entry.taskId = null;
            entry.projectId = null;
        }
    }
    if (scenarios.includes("approved")) {
        const target = state.entries.find((entry) => entry.id === fixtures.entries.other.id);
        target.projectId = fixtures.projects.public.id;
        target.taskId = fixtures.tasks.public.id;
        target.billable = true;
        const approval = state.approvals.find((row) => row.status?.state === "APPROVED");
        approval.owner.userId = target.userId;
        approval.owner.userName = state.users.find((user) => user.id === target.userId)?.name;
    }
    for (const [key, list] of Object.entries(seed)) {
        if (key === "templates") state.templates ??= [];
        if (!["users", "approvals", "assignments", "expenses", "expenseCategories", "invoices", "webhooks", "groups", "sharedReports", "memberProfiles", "holidays", "policies",
            "templates", "timeOffRequests", "balanceAssignments"].includes(key) ||
            !Array.isArray(list)) {
            throw new TypeError("Unknown or invalid emulator seed " + key);
        }
        const ids = new Set();
        for (const row of structuredClone(list)) {
            if (typeof row.id !== "string" || !row.id || ids.has(row.id) ||
                (row.workspaceId !== undefined && row.workspaceId !== workspaceId)) {
                throw new TypeError("Invalid local " + key + " record.");
            }
            const wrong = key === "users" && row.status !== undefined && accountRefusal(row, workspaceId);
            if (wrong) throw new TypeError("seed.users: " + wrong);
            ids.add(row.id);
            // A seeded group or webhook is one of this workspace. A webhook delivers like a registered one, unless the seed switches that off.
            if (key === "groups" || key === "webhooks") row.workspaceId ??= workspaceId;
            if (key === "webhooks") {
                row.deliveryEnabled ??= true;
                row.planEnabled ??= true;
            }
            const index = state[key].findIndex((item) => item.id === row.id);
            if (index < 0) state[key].push(row);
            else state[key][index] = row;
        }
    }
    return state;
}

function uniqueIds(state) {
    const taken = new Set(Object.values(state).filter(Array.isArray).flatMap((list) => list.map((r) => r.id)));
    let counter = 0;
    return () => {
        while (counter < maxId) {
            const id = "e9" + (++counter).toString(16).padStart(22, "0");
            if (!taken.has(id)) return id;
        }
        throw new RangeError("No emulator IDs remain.");
    };
}

/** Make code the workspace default currency and relabel the seeded amounts in the previous default. Amounts keep their values. */
function defaultCurrency(workspace, state, code) {
    if (typeof code !== "string" || !/^[A-Z]{3}$/.test(code)) throw new TypeError("Use a three-letter ISO currency code such as EUR.");
    const current = workspace.currencies.find(item => item.isDefault) ?? workspace.currencies[0];
    const previous = current.code;
    if (previous === code) return;
    if (workspace.currencies.some(item => item !== current && item.code === code)) {
        throw new TypeError("The workspace already has this currency as a non-default currency.");
    }
    current.code = code;
    const relabel = (value) => {
        if (Array.isArray(value)) value.forEach(relabel);
        else if (value && typeof value === "object") {
            for (const [key, item] of Object.entries(value)) {
                if (key === "currency" && item === previous) value[key] = code;
                else relabel(item);
            }
        }
    };
    relabel(workspace.hourlyRate);
    relabel(workspace.costRate);
    relabel(state);
}

const scenarioNames = ["locked", "approved", "archived", "required-custom-fields"];

function checkScenarios(scenarios) {
    if (!Array.isArray(scenarios)) throw new TypeError("Supply scenarios as an array of names.");
    const at = scenarios.findIndex(name => !scenarioNames.includes(name));
    if (at < 0) return;
    throw new TypeError(`The emulator has no scenario ${JSON.stringify(scenarios[at])}. ` + (["dst", "multiple-currencies"].includes(scenarios[at]) ?
        "Only seedWorkspace has it." : `Use ${scenarioNames.slice(0, -1).join(", ")} or ${scenarioNames.at(-1)}.`));
}

/** Offline transport and optional loopback server backed by one isolated workspace. */
export function createClockifyEmulator(options = {}, addon) {
    const { role = "owner", plan: planName = "TRIAL", region = "global", tokenType = "apiKey",
        now = "2026-12-16T12:00:00Z", seed = {}, scenarios = [], lockSchedule, customFieldType, timeZone, currency } = options, plan = planOf(planName);
    checkScenarios(scenarios);
    const { clients, tags, projects, tasks, entries, customFields, ...extra } = seed;
    const base = Object.fromEntries(Object.entries({ clients, tags, projects, tasks, entries, customFields })
        .filter(([, list]) => list !== undefined));
    const combined = role === "team_manager+project_manager";
    const held = new Set();
    const mock = seedWorkspace({
        role: role === "admin" ? "owner" : combined ? "team_manager" : role, now, workspaceId: options.workspaceId, userId: options.userId, seed: base,
        scenarios, lockSchedule, customFieldType, timeZone,
    }, listener(dispatch, held, failed));
    const { workspaceId, userId, workspace, requests } = mock;
    const caller = mock.state.users.find(user => user.id === userId);
    if (role === "admin") caller.roles = [{ role: "WORKSPACE_ADMIN" }];
    if (combined) {
        const { id, name } = MOCK_ROLE_FIXTURES.projects.joined;
        caller.roles.push({ role: "PROJECT_MANAGER", entities: [{ id, name }] });
    }
    const lock = scenarios.includes("locked") ? (lockSchedule ? workspace.workspaceSettings : lockProfile) : undefined;
    const { settings, recordedSettings } = emulatorProfile(options, lock);
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new TypeError("Expected workspace settings.");
    workspace.workspaceSettings = settings;
    workspace.featureSubscriptionType = planName;
    const features = planFeatures(plan);
    if (features) workspace.features = features;
    // A seeded project without `public` takes the visibility Clockify gave a project created without `isPublic`
    // under this workspace's isProjectPublicByDefault. Without such a measurement it stays unknown.
    const visibility = measuredDefaultVisibility(settings.isProjectPublicByDefault);
    if (visibility !== undefined) for (const row of mock.state.projects) row.public ??= visibility;
    for (const row of mock.state.projects) row.color = projectColor(row);
    const state = dataTables(mock, extra, scenarios);
    if (currency !== undefined) defaultCurrency(workspace, state, currency);
    seededRates({ state, workspace });
    const blank = new Set(entries?.filter(entry => entry.id && entry.description === null).map(entry => entry.id));
    for (const entry of state.entries) if (blank.has(entry.id)) entry.description = null;
    const entryReceipts = new Map();
    /** The IDs of deleted records, with the person of a deleted entry. */
    const removedIds = new Map();
    /** The projects that somebody without administrator rights made here, with that person. */
    const makers = new Map();
    if (options.entryReceipt?.entry?.id) {
        entryReceipts.set(options.entryReceipt.entry.id, structuredClone(options.entryReceipt));
    }
    const nextId = uniqueIds(state);
    const clock = createClock(now);
    const credential = addon ? "addonToken" : tokenType;
    const budget = limiter(clock, plan, credential, options.rateLimit);
    const modeledBudget = options.rateLimit === undefined || options.rateLimit === true;
    const environment = { tokenExpired: false, planGates: "refuse", decisions: "recorded" };
    if (options.decisions !== undefined) environment.decisions = environmentPatch({ decisions: options.decisions }).decisions;
    if (options.planGates !== undefined) environment.planGates = environmentPatch({ planGates: options.planGates }).planGates;
    const faults = faultControls(options.faults);
    const actors = options.readAfterWrite === "actor-upper-bound";
    const measured = actors || options.readAfterWrite === "upper-bound";
    const samples = measured ? emulatorEvidence().timing.flatMap((capture) => capture.samples).filter(sample =>
        sample.resource !== "timeEntries" || Boolean(sample.writer) === actors) : [];
    if (options.readAfterWrite !== undefined && (!measured || !samples.length ||
        (actors && !samples.some(sample => sample.writer)))) {
        throw new TypeError("Use upper-bound or actor-upper-bound with a testkit that includes the requested completed visibility measurement.");
    }
    const totals = options.totalVisibility === "upper-bound" ?
        emulatorEvidence().totals.flatMap(capture => capture.samples) : [];
    if (options.totalVisibility !== undefined && (!totals.length || options.visibilityDelayMs?.timeEntries !== undefined)) {
        throw new TypeError("Total visibility needs upper-bound, completed samples and no explicit timeEntries delay.");
    }
    // Without a recorded replay or explicit delays, reads follow the measured default lag.
    const view = replica(clock, state, options.visibilityDelayMs ?? (measured ? {} : measuredVisibilityMs), samples, totals);
    // A change journal of record writes, read by the entity change lists.
    const journal = [];
    journal.since = clock.now();
    const replicaWrite = view.write;
    view.write = (table, id, next, ...rest) => {
        const last = state[table]?.find(row => row.id === id);
        replicaWrite(table, id, next, ...rest);
        journal.push({ table, id, at: clock.now(), ...(next === null ? { kind: "deleted", last } : { kind: last ? "updated" : "created" }) });
    };
    // A write that Clockify does not count as an update of the record: a mark as invoiced (live-invoiced-changes.json rows 3 to 6
    // and 8 to 11), and what the change of one record does to another (live-change-links.json rows 22 to 43).
    view.writeUnlisted = replicaWrite;
    const hooks = webhookQueue({ clock, state, workspaceId, userId, nextId, addon,
        onWebhook: options.onWebhook, webhookRetryMs: options.webhookRetryMs });
    // An add-on emulator writes the changes that it makes outside the REST API, and delivers their webhooks.
    addon?.connect?.(hooks.committed, holder, { view, journal, nextId });
    const local = { state, view, workspace, workspaceId, userId, role, hooks, nextId, notVisible, recordedSettings, environment, journal, now: clock.now, schedule: clock.schedule,
        addonInstalled: Boolean(addon), ownUser: addon?.ownUser };
    const scope = { kiosk: false, ...options.scope };
    const identity = { role, userId, workspaceId, plan, tokenType, region, settings, recordedSettings, scope };
    local.scope = scope;
    const assignment = id => rosterAssignment(state.users, id, workspaceId);
    const original = assignment(userId);
    if (original?.role !== role) throw new TypeError("The primary caller conflicts with the local roster.");
    followPeriod(state, workspace);
    const primary = { key: userId, identity, local, budget, entryReceipts, roles: structuredClone(original.roles),
        receiptSettings: entryReceipts.size ? structuredClone(settings) : undefined };
    const users = new Map([[userId, primary]]);

    function valid(actor, current) {
        return current?.role === actor.identity.role && (actor === primary || current.named) &&
            isDeepStrictEqual(current.roles, actor.roles);
    }

    /**
     * Changes the projects that a person manages, as Clockify itself does it: the callers bound to the person keep their role, unlike after a change
     * that the test makes. A role without a list of projects says nothing about them and stays so; the twin remembers the project that this person made.
     */
    function manage(userId, change, made) {
        const binding = find(state.users, userId)?.roles?.find(held => held?.role === "PROJECT_MANAGER");
        if (binding && binding.entities === undefined && made) rememberProject(binding, made);
        if (!Array.isArray(binding?.entities)) return;
        const bound = [...users.values()].filter(actor => actor.identity.userId === userId && valid(actor, assignment(userId)));
        binding.entities = change(binding.entities);
        for (const actor of bound) actor.roles = structuredClone(assignment(userId).roles);
    }

    /** The actor of a local user. An add-on token's actor has its own key, so that it does not replace one made with asUser. */
    function bind(id, options, key = id) {
        const current = assignment(id);
        if (!current?.named || (current.role === "owner" && identity.role === "owner" && id !== identity.userId)) {
            throw new TypeError("Expected an active local user with one known workspace role.");
        }
        const { role } = current;
        if (!options?.settings || typeof options.settings !== "object" || Array.isArray(options.settings)) {
            throw new TypeError("Supply the workspace settings visible to the local user.");
        }
        const { settings, recordedSettings } = emulatorProfile(options);
        const scope = { kiosk: false, ...options.scope };
        const previous = users.get(key);
        if (id === identity.userId) {
            if (!valid(primary, current) || recordedSettings !== identity.recordedSettings || !isDeepStrictEqual(settings, identity.settings) ||
                !isDeepStrictEqual(scope, identity.scope)) throw new TypeError("Conflicting primary caller. " +
                "The emulator's own user has the settings and the scope that createClockifyEmulator got. Give them there.");
            return primary;
        }
        if (previous && valid(previous, current) && previous.identity.recordedSettings === recordedSettings &&
            isDeepStrictEqual(previous.identity.settings, settings) &&
            isDeepStrictEqual(previous.identity.scope, scope)) return previous;
        const context = { ...identity, settings, recordedSettings, scope: structuredClone(scope), userId: id, role };
        const actor = {
            key, identity: context, roles: structuredClone(current.roles), entryReceipts: new Map(),
            budget: previous?.budget ?? limiter(clock, plan, tokenType, budget.policy),
            // The one workspace with the settings that this caller sees: a later change of it, such as a member's rate, counts for each caller.
            local: { ...local, userId: id, role, recordedSettings, scope: context.scope,
                workspace: new Proxy(workspace, { get: (target, key) => key === "workspaceSettings" ? settings : target[key] }) },
        };
        users.set(key, actor);
        return actor;
    }

    function asUser(id, options) {
        const actor = bind(id, options);
        return { role: actor.identity.role, userId: id, fetch: (input, init) => localFetch(input, init, actor) };
    }

    /**
     * The actor of a request with an add-on token: the person that a user token names, the workspace owner for the
     * installation token. A reason instead, when the roster no longer lets that person act in the role of the token.
     */
    function tokenActor({ user, role }) {
        if (user === undefined && role !== identity.role && !usable(role) && ownerNamed()) {
            return { reason: "The installation token acts as the workspace owner, and the owner in the roster cannot act. " +
                "Give the seeded owner a name and the status ACTIVE.", parameter: "seed.users" };
        }
        const id = user ?? holder(role);
        const current = assignment(id);
        if (current?.role !== role || (id !== userId && !current.named)) {
            return { reason: "The person that this token acts as no longer holds the role that it was signed with. " +
                "No recording shows what such a token may still do.", parameter: "role" };
        }
        if (id === userId) {
            return valid(primary, current) ? { actor: primary } : { reason: "The roster gives the emulator's own user another role than " +
                identity.role + ". Create the emulator with that role.", parameter: "role" };
        }
        return { actor: bind(id, { settings, scope, ...(recordedSettings && { recordedSettings }) }, "token " + id) };
    }

    /** Adds one reply to the request log. A refusal keeps its operation, parameter, reason and closest answer there, and joins the probe queue. */
    function logged(reply, { method, path, role, userId, route, query, body, question }, evidence) {
        const refusal = refusals.get(reply), action = route?.action;
        if (refusal) queueProbe({ method, path, route, query, body, role, refusal: { ...refusal, ...question } });
        if (requests.length >= maxRequests) requests.shift();
        requests.push({ method, role, userId, path, status: reply.status, action: action ?? "unknown",
            at: clock.now(), kind: reply.headers.get(marker) ?? "synthetic", ...(evidence?.source && { source: evidence.source }),
            ...(evidence?.httpSource && { httpSource: evidence.httpSource }),
            ...(evidence?.entryReceiptSource && { entryReceiptSource: evidence.entryReceiptSource }), ...(refusal && { refusal }),
            ...(reply.headers.has("Retry-After") && { retryAfter: Number(reply.headers.get("Retry-After")) }) });
        return reply;
    }

    /** The refusal for a request that made the twin throw. The HTTP listener has no caller of its own, so the log names the primary one. */
    function failed(method, url, error, actor = primary) {
        const path = addon ? addon.operationPath(url) : url.pathname;
        const route = matchRoute({ method, path }), raised = "The twin raised an error while it answered " + method + " " + path;
        const cause = ". An invalid seed record or a defect of the twin causes this. It is not an answer of Clockify.";
        const reply = unknown(route?.action ?? null, { reason: raised + ": " + String(error).split("\n")[0].replace(/\.$/, "") + cause });
        // An error can quote a value of the request, and the probe queue holds none.
        return logged(reply, { ...actor.identity, method, path, route, query: queryObject(url.searchParams), question: { reason: raised + cause } });
    }

    async function dispatch(method, url, bytes, incoming, bound = primary, signal) {
        const path = addon ? addon.operationPath(url) : url.pathname;
        const discovery = method === "GET" && addon?.discovery(path);
        if (discovery) return discovery;
        followPeriod(state, workspace);
        const named = matchRoute({ method, path }), elsewhere = named && misplaced(url, named.action);
        const route = elsewhere ? undefined : named, sent = readQuery(route?.action, queryObject(url.searchParams));
        const request = { method, path, query: sent.query };
        // Clockify reads one value with commas as a list (input-limits.json row 97, whose refusal names one of 100 IDs).
        const joined = request.query["time-entry-ids"];
        if (typeof joined === "string" && joined.includes(",")) request.query["time-entry-ids"] = joined.split(",");
        const token = incoming.get("X-Addon-Token");
        const bearer = token === null ? undefined : addon?.bearer(token);
        const { actor = bound, reason: unable, parameter: cause } = bearer ? tokenActor(bearer) : {};
        const { entryReceipts } = actor;
        const refusal = addon?.refusal(token, route?.action, request);
        const closed = refusal?.closed ? json(refusal.status, refusal.body, {}, "synthetic") : undefined;
        // Clockify checks the body, then the right of the person, then the add-on (addon-user-tokens-closed.json, `comparisons`). So an administrator gets the
        // answer of a person without the right, with `closed` in place of its 403.
        const identity = closed && administers(actor.identity.role) ? { ...actor.identity, role: "member" } : actor.identity;
        // All tokens of one add-on share one request budget.
        const budget = token === null ? actor.budget : primary.budget;
        const local = token === null ? actor.local : { ...actor.local, addonToken: true, role: identity.role };
        const { role, userId, settings } = identity, asOwner = !closed && addon?.installation(token);
        const finish = (answered, evidence) => {
            const reply = closed && answered.status === 403 && administers(actor.identity.role) ? closed : answered;
            // A plan gate names its evidence itself.
            if (reply.status === 403 && route && !reply.headers.has("X-Clockify-Emulator-Evidence") &&
                presumedRefusal(route, bodyCodes.get(reply), { role, userId, seed: state, body: request.body })) {
                reply.headers.set(marker, "synthetic");
                reply.headers.set("X-Clockify-Emulator-Evidence", "inferred");
            }
            return logged(reply, { ...request, role: actor.identity.role, userId, route }, reply === answered ? evidence : undefined);
        };
        const refuse = (reason, parameter, closest) => unknown(route?.action ?? null, { reason, parameter, closest });
        const sentMark = sent.inferredFor(token === null ? role : undefined) ? { "X-Clockify-Emulator-Evidence": "inferred" } : {};
        if (!bytes) return finish(refuse("The request body is larger than " + maxBodyBytes + " bytes, the most that the twin reads.", "body"));
        // A refusal that a measured rule of the twin decides, not a recorded decision: it cites the first recording row
        // that shows Clockify answering this operation with the same status and body code. The prediction's own source
        // belongs to another answer. Past the request budget the answer is the quota refusal, as everywhere.
        const cited = reply => ({ source: measuredRefusal(route.action, reply.status, bodyCodes.get(reply)) });
        // A project manager manages the project that it makes (role-access-matrix.json rows 456, 462 and 467). Whether a member or a team manager does so
        // too is not recorded, and a 403 would deny it.
        const unproven = () => ["member", "team_manager"].includes(role) && route.params.projectId && makers.get(route.params.projectId) === userId ?
            finish(refuse("No recording shows what a " + role.replace("_", " ") + " may do with a project that it made itself. A project manager manages such a " +
                "project. Name one that an administrator made, or put the project into the seed.", "path.projectId")) : undefined;
        // A rule can name its own row. Without any row, the refusal is a guess, and the twin does not guess. `store` changes
        // the state for a refusal that Clockify gives after it stored a part of the request: only an answered refusal runs it.
        const rule = (reply, source = cited(reply).source, store = () => {}) => {
            if (source === undefined) {
                return finish(refuse("The twin has a rule that refuses this request with HTTP " + reply.status + ", and no recording shows that refusal."));
            }
            const own = reply.status === 403 && unproven();
            if (own) return own;
            if (!budget.allow()) return finish(quota());
            store();
            // The refusal of an empty query value or of a body value of another type is recorded for the owner only. A 403 does not rest on that value.
            if (reply.status === 400) for (const [name, value] of Object.entries(sentMark)) reply.headers.set(name, value);
            return finish(reply, { source });
        };
        /**
         * The answer of a module that decides from the measured rules: its refusal, which may name its own row, or the 501 with
         * its reason. Undefined for a success.
         */
        const measured = ({ status, code, message, source, why }) => why ? finish(unknown(route.action, why)) :
            message === undefined ? undefined : rule(json(status, { code, message }, {}, "observed"), source);
        const caller = token === null ? "user" : "addon";
        const exchange = addon?.exchange(request, incoming);
        if ((route || exchange) && (environment.tokenExpired || (route && faults.expired(route.action, caller)))) {
            return finish(json(401, expiredTokenBody(credential), { [faultMarker]: "expired-token" }, "synthetic"));
        }
        if (unable) return finish(refuse(unable, cause));
        if (exchange) {
            const { status, body, text, reason, parameter = "path.userId" } = exchange;
            const reply = reason ? refuse(reason, parameter) : text === undefined ? json(status, body, {}, "observed") :
                new Response(text, { status, headers: { "Content-Type": "text/plain;charset=UTF-8", [marker]: "observed" } });
            return logged(reply, { method, path, role, userId, route: { action: "addon.exchangeToken" } });
        }
        if (refusal && !closed) return finish(refusal.reason ? refuse(refusal.reason, refusal.parameter) : json(refusal.status, refusal.body, {}, "synthetic"));
        if (!route) return finish(refuse(elsewhere ?? unmatched(request)));
        const self = Object.hasOwn(ownReads, route.action);
        const otherRead = self && ownReadRefusal(route.action, request, bytes.length > 0, token);
        if (otherRead) return finish(refuse(...otherRead));
        const link = route.action === "sharedReports.view";
        const fresh = closed && route.action === "workspaces.create";
        if (!self && !link && !fresh && route.params.workspaceId === undefined) {
            return finish(refuse(unmeasuredReplies[route.action] ??
                "The twin answers only the operations that name its workspace in the path, the link of a shared report, the caller and the list of workspaces."));
        }
        if (!self && !link && !fresh && route.params.workspaceId !== workspaceId) {
            return finish(refuse("The path names another workspace. This twin holds workspace " + workspaceId + ".", "path.workspaceId"));
        }
        const quota = (retryAfter, kind) => json(429, quotaBody(identity.plan, credential), {
            ...(retryAfter !== undefined && { "Retry-After": String(retryAfter) }), ...(kind && { [faultMarker]: kind }),
        }, "synthetic");
        /** The answer of a plan gate that the request meets. `invalid` is the inferred refusal of the body, which goes before the gate. */
        const planReply = (invalid, prediction) => {
            const gate = planRefusal(route.action, identity.plan, { ...request, path: route.params, state, userId, role,
                tokenType: token === null ? tokenType : "addonToken" });
            if (!gate) return;
            const { requiredPlan, features, kept } = gate;
            if (environment.planGates === "abstain") return finish(unknown(route.action, unmeasured({ requiredPlan }, role)), prediction);
            const { status, body, label, source } = invalid ?? gate.answer ?? {};
            if (!status) {
                return finish(refuse("The " + identity.plan + " plan has no " + features.join(" and no ") + " feature (it needs " + requiredPlan +
                    "), and " + (kept ? "the record already has this value: no recording shows whether Clockify accepts an update that keeps it." :
                    "no recording shows how Clockify refuses this operation."), "plan"), prediction);
            }
            const headers = { ...(!invalid && { "X-Clockify-Emulator-Plan": requiredPlan }), "X-Clockify-Emulator-Evidence": label };
            return finish(budget.allow() ? json(status, body, headers, label === "recorded" ? "observed" : "synthetic") : quota(),
                source ? { source } : prediction);
        };
        const contentType = incoming.get("Content-Type");
        try {
            if (route.action === "expenses.create" || route.action === "expenses.update") {
                request.body = await expenseForm(bytes, contentType);
                if (!request.body) {
                    return planReply() ?? finish(refuse("An expense write is recorded only as a multipart form with the measured text fields.", "body"));
                }
            } else if (bytes.length) {
                if (/^multipart\//i.test(contentType)) {
                    return finish(refuse("Only the two expense writes take a multipart body. Send JSON here.", "header.Content-Type"));
                }
                request.body = JSON.parse(new TextDecoder().decode(bytes));
            }
        } catch {
            return finish(refuse("The request body could not be decoded" +
                (/^multipart\//i.test(contentType) ? " as a multipart form." : " as JSON."), "body"));
        }
        signal?.throwIfAborted();
        if (users.get(actor.key) !== actor || !valid(actor, assignment(userId))) {
            return finish(refuse("The roster no longer gives this caller the role that it was bound with. Bind the caller again with asUser or asRole.", "role"));
        }
        const installed = token === null ? tokenType === "addonToken" : addon?.installation(token);
        const unread = method !== "GET" && bodyAnswer(route.action, request.body, installed ? "installation" : token === null && role,
            environment.decisions === "model");
        if (unread?.why) return measured(unread);
        if (unread) {
            const { status, code, message, assumed, source } = unread, body = { code, message };
            const headers = assumed ? { "X-Clockify-Emulator-Evidence": "inferred" } : {};
            return planReply({ status, body, label: "inferred" }) ?? rule(json(status, body, headers, "observed"), source);
        }
        // Everybody may make a template or a workspace, so only the check of the body comes before the add-on check.
        if (fresh || (closed && route.action === "templateDeprecated.createMany")) return finish(closed);
        if (closed && planRefusal(route.action, identity.plan, { ...request, path: route.params, state, userId, role, tokenType: "addonToken" })) {
            return finish(refuse("Clockify closes this operation to add-ons, and the " + identity.plan + " plan does not have it. No recording shows which refusal comes first.", "plan"));
        }
        const { body, answer: misread, ownerOnly } = readBody(route.action, request.body);
        if (body !== request.body) request.body = body;
        if (ownerOnly && (role !== "owner" || token !== null)) sentMark["X-Clockify-Emulator-Evidence"] = "inferred";
        // Clockify reads the JSON before it looks at the role (input-limits-member.json rows 16, 40 and 50, live-timers.json rows 84, 85 and 90).
        if (misread) return (misread.why ? undefined : planReply({ status: misread.status, body: { code: misread.code, message: misread.message }, label: "inferred" })) ?? measured(misread);
        // Every other closed operation answers a body without a fault so. No recording sends a whole one for limited users, and below, the role that stands in
        // for this caller does not agree with the roster.
        if (closed && administers(actor.identity.role) && route.action === "workspaces.addLimitedUsersWithInfo" && request.body?.users?.length) {
            const named = Array.isArray(request.body.users) && request.body.users.every(user => typeof user?.name === "string" && user.name.trim());
            return finish(named ? closed : refuse(unmeasuredReplies[route.action] ?? "No recording sends such a list of limited users.", "body.users"));
        }
        const seed = { ...state };
        if (!self && method === "GET") {
            for (const table of ["clients", "tags", "projects", "tasks", "entries"]) {
                const visible = view.read(table);
                if (visible === state[table]) continue;
                const ids = new Set(visible.map((r) => r.id));
                seed[table] = visible.concat(state[table].filter((r) => !ids.has(r.id)));
            }
        }
        if (actor.receiptSettings && !isDeepStrictEqual(actor.receiptSettings, settings)) {
            entryReceipts.clear();
            actor.receiptSettings = undefined;
        }
        const entryRules = { ...local, state: seed, settings, now: clock.now(), deletedEntries: removedIds,
            role: role === "owner" || asOwner ? "owner" : role, installed };
        const stated = statedBody(route.action, request.body, role, ({ id }) => {
            const { taskId, projectId, timeEntryId = id } = route.params;
            return taskId ? find(seed.tasks, taskId) : projectId ? find(seed.projects, projectId) : find(seed.entries, timeEntryId);
        });
        request.body = storedEntry(route, stated.body, entryRules);
        const entryReceipt = entryReceipts.get(route.params.timeEntryId);
        // In a twin with an add-on, or with this fault, the owner may also write a rate under settings that no recording has. The write is that of every
        // other twin, and it still answers 501 where no recording shows the result.
        const rated = (addon || faults.rateWrites) && ratedProject(route, request, local);
        // The reply to an add-on token and the memberships of the caller are not recorded.
        const ownSource = token === null && !request.query["include-memberships"] ? ownReads[route.action] : undefined;
        let prediction = self || rated ? { status: "supported", http: 200, ...(ownSource && { source: ownSource }) } :
            predictClockifyRequest(request, { ...identity, seed, entryReceipt, now: new Date(clock.now()).toISOString(),
                decisions: environment.decisions, madeProject: makers.get(route.params.projectId) === userId, twinAsks: true });
        const owner = role === "owner" || asOwner;
        // User, workspace, webhook, scheduling and change-list requests follow their recorded rules. A plan gate still
        // comes first.
        const administration = !prediction.requiredPlan ? administrationDecision(route, request,
            { seed, role: owner ? "owner" : role, userId, workspaceId, workspace, settings, entity: prediction.entity }) : undefined;
        const refusedAdministration = administration && measured(administration);
        if (refusedAdministration) return refusedAdministration;
        // A rule that admits the request does not undo a recorded refusal of it.
        if (administration && (administration.shared || !(prediction.status === "restricted" && prediction.http !== null))) {
            prediction = { ...prediction, status: "supported", http: administration.http, code: null,
                source: prediction.http === administration.http ? prediction.source : administration.source };
        }
        const entity = prediction.requiredPlan ? undefined : (fieldAnswer(route, request, { seed, settings, ...local }) ??
            entityAnswer(route, request, { seed, settings, ...local }, prediction.http) ?? ownProjectAnswer(route, { seed, ...local }));
        const refusedEntity = entity && measured(entity);
        if (refusedEntity) return refusedEntity;
        if (entity && prediction.http !== entity.status) {
            prediction = { action: route.action, status: "supported", http: entity.status, code: null, source: entity.source };
        }
        // Clockify reads the values of a body before the role and before any record. Whether it also does so before the plan
        // gate is not recorded, so on a plan without the feature the same refusal is inferred.
        const limit = method !== "GET" && limitForEveryRole(route.action, request.body);
        if (limit) return (limit.why ? undefined : planReply({ status: limit.status, body: { code: limit.code, message: limit.message }, label: "inferred" }, prediction)) ?? measured(limit);
        // Whoever writes it, Clockify stores a name without the space around it, and compares it so with the names that exist.
        request.body = storedInput(route.action, request.body);
        // The operations with money are decided from the state of the twin. A recorded refusal with another status still comes first.
        const money = prediction.requiredPlan ? undefined :
            moneyDecision(route, request, { ...local, role: owner ? "owner" : role, settings, recorded: prediction.http });
        if (money && (prediction.http === null || prediction.http < 400 || money.refusal?.status === prediction.http)) {
            if (money.refusal) {
                const { status, code, message, source, store } = money.refusal, reply = json(status, { code, message }, {}, "observed");
                return status === prediction.http && !store ? finish(budget.allow() ? reply : quota(), prediction) : rule(reply, source, store);
            }
            if (money.why) return finish(unknown(route.action, money.why), prediction);
            prediction = { ...prediction, status: "supported", http: money.status, source: prediction.http === null ? money.source : prediction.source };
        }
        const askPeople = () => explained(() =>
            peopleAnswer(route.action, { ...request, params: route.params }, { ...local, now: clock.now(), shown: prediction.http }));
        // With the time-off module off, Clockify refuses before it looks for a record.
        if (timeOffIsOff(route.action, settings) && !prediction.requiredPlan && !(prediction.http >= 400)) {
            const [off, why] = askPeople();
            if (off) return rule(json(off.status, off.body, {}, "observed"), off.source);
            if (prediction.status !== "restricted") return finish(unknown(route.action, why), prediction);
        }
        // Only an owner's refusal was measured; a recorded refusal of the request still comes first.
        const refusedMissing = !prediction.requiredPlan && !deletedAssignment(state, route.params.balanceAssignmentId) &&
            missingIdRefusal(route, seed, owner ? "owner" : role);
        if (refusedMissing) return rule(refusedMissing);
        const refusedEntry = prediction.requiredPlan ? undefined : entryRefusal(route, request, entryRules);
        if (refusedEntry?.why) return measured(refusedEntry);
        if (refusedEntry) return rule(json(refusedEntry.status, refusedEntry.body, refusedEntry.assumed ? inferred : {}, "observed"), refusedEntry.source);
        const missingRead = missingReadRefusal(route, seed, owner ? "owner" : role);
        if (missingRead) return missingRead.why ? measured(missingRead) : rule(missingRead);
        // Under model decisions a seed without templates is a workspace without templates.
        const known = environment.decisions === "model" ? { ...seed, templates: seed.templates ?? [] } : seed;
        const measuredWrite = writeRefusal(route, request.body, known, owner ? "owner" : role, { settings, userId, scope: local.scope });
        // A recorded refusal with the same status answers with the measured body instead of a summary; a check Clockify
        // makes before the role answers first.
        const refusedReplace = (prediction.http === null || prediction.http < 400) ?
            (owner ? replaceRefusal(route, request.body, seed) : undefined) ?? measuredWrite :
            measuredWrite?.status === prediction.http || measuredWrite?.[measuredFirst] ? measuredWrite : undefined;
        if (refusedReplace?.why) return measured(refusedReplace);
        if (refusedReplace) {
            return rule(refusedReplace, undefined, () => {
                const { amount, since } = refusedReplace[storedRate] ?? {}, project = state.projects.find(row => row.id === route.params.projectId);
                if (Number.isFinite(amount) && amount >= 0 && project?.hourlyRate) {
                    view.write("projects", project.id, { ...project, hourlyRate: { ...project.hourlyRate, amount: Math.trunc(amount) } });
                    // The entries get it too (developer-walk-001-20261221210901542.json rows 743 and 778).
                    newRate(PROJECT_RATE, "hourlyRate", since, local, entry => entry.projectId === project.id);
                }
            });
        }
        // Measured with each role key (spec/evidence/recordings/write-errors-*.json, spec/evidence/samples/write-refusals-repeat-*.json):
        // a write whose body is an empty object is refused this way, for a record the caller can see, by every role that got the
        // owner's answer, unless a recorded decision refuses the request first.
        const refusedEmpty = (prediction.http === null || prediction.http < 400) &&
            emptyBodyRefusal(route, request.body, seed, role);
        if (refusedEmpty) return rule(refusedEmpty);
        // Time off, holidays and approval requests: every check and every state change is measured, or the twin has no answer.
        const [answer, noAnswer] = !answersPeople(route.action) || prediction.requiredPlan ? [] : askPeople();
        // `inferred`: the recording shows the status of this answer, and not all of its body.
        const inferredBody = answer?.inferred ? { "X-Clockify-Emulator-Evidence": "inferred" } : {};
        if (answer?.status >= 400) return rule(json(answer.status, answer.body, inferredBody, "observed"), answer.source);
        if (answer) prediction = { status: "supported", http: answer.status, source: answer.source, entity: prediction.entity };
        const gated = (prediction.http === null || prediction.http < 400) && planReply(bodyRefusal(route.action, method, request.body), prediction);
        if (gated) return gated;
        const refusedBySetting = !self && settingRefusal(route, request, settings,
            { role, userId, workspaceName: workspace.name, seed, now: clock.now() });
        if (refusedBySetting) return measured(refusedBySetting);
        // `modeled`: a decision outside the recorded controls. `recorded`: the row that shows it, when a measured rule made it.
        let modeled = false, recorded;
        // Project and time-entry updates change fields no recording isolates (billable, client, color, note,
        // custom fields, project, tags). Recorded decisions fall back to the model for them instead of abstaining,
        // outside timer-only tracking, whose edit refusals the model does not hold. A time-entry request that the measured
        // entry rules admit is answered too, on the two plans that they were measured on.
        // An open question about the roster is none about these fields: a seeded project manager without a list of projects may manage this one.
        const modelUpdate = environment.decisions !== "model" && prediction.http === null && prediction.parameter !== "seed.users" &&
            ((fullUpdates.has(route.action) && recordedTimes(request.body) && [undefined, "DEFAULT"].includes(settings.timeTrackingMode)) ||
                (["TRIAL", "ENTERPRISE"].includes(identity.plan) && entryAdmission(route, request, entryRules)));
        const refusedQuery = sent.refusal ? json(400, { code: sent.refusal.code, message: sent.refusal.message }, {}, "observed") :
            listQueryRefusal(route.action, request.query);
        // The rules of the reports and the shared reports say what no recording answers. The model knows roles and plans only, so it answers no open
        // question about the body of a report, and none but the role about a shared report.
        const ignored = (strictQueries.has(route.action) && prediction.parameter?.startsWith("query.") && !refusedQuery) ||
            (/^(reports|expenseReport)\./.test(route.action) && prediction.parameter?.startsWith("body")) ||
            (route.action?.startsWith("sharedReports.") && prediction.parameter !== "role");
        if ((environment.decisions === "model" || modelUpdate) && prediction.http === null && !ignored &&
            !(prediction.status === "restricted" && prediction.requiredPlan)) {
            const facts = { ...stateFacts(route, request, local), ...prediction.entity };
            const decided = settledDecision(route, request, local, settings) ?? modelDecision(route.action, { role, plan: identity.plan, facts });
            if (decided) {
                modeled = true;
                recorded = decided.source;
                prediction = decided.status < 400 ?
                    { ...prediction, status: "supported", http: decided.status, entity: facts, ...(recorded && { source: recorded, httpSource: undefined }) } :
                    { ...prediction, status: "restricted", http: decided.status, code: decided.code ?? decided.status,
                        reason: modelMessage(decided.status, route.action, role, facts) };
            }
        }
        const { http, status, reason, code } = prediction;
        const held = heldReads.has(route.action) ? Object.keys(route.params).filter(key => key !== "workspaceId") : [];
        // What the caller can see: a record created under a read-lag delay is not missing, only not visible yet.
        const missing = held.filter(key => !seed[heldTables[key]].some(row => row.id === route.params[key]));
        // An unknown task of a known project is measured too ("Task doesn't belong to Project"). For the owner's own
        // reads this only fills in where no recorded decision answers.
        const absent = held.length > 0 && (addon?.installation(token) || (role === "owner" && http === null)) &&
            (missing.length === held.length || (route.action === "tasks.get" && missing.join() === "taskId"));
        const deleted = absent && held.find(key => removedIds.has(route.params[key]));
        if (deleted) return finish(refuse("No recording shows a read of a deleted record.", "path." + deleted), prediction);
        // Above the measured largest page-size, the list's recorded refusal, verbatim.
        const paging = PAGING.operations[route.action];
        const size = Number(request.query?.[paging?.sizeParam ?? "page-size"] ?? request.body?.[paging?.sizeParam]);
        const tooLarge = paging?.aboveMax === "refused" && paging.refusal && Number.isFinite(size) && size > paging.maxPageSize;
        // The task list of a project that the caller cannot see is refused before its query (developer walk, rows 1585, 2085 and 2211).
        const listed = route.action === "tasks.list" && !owner && !administers(role) && seed.projects.find(row => row.id === route.params.projectId);
        if (status !== "restricted" && (refusedQuery || tooLarge) && listed && !seesProject(listed, seed, userId)) return rule(denied());
        if (status !== "restricted" && refusedQuery) return rule(refusedQuery, sent.refusal?.source);
        if (status !== "restricted" && tooLarge) {
            const { status: refused, code: refusedCode, message } = paging.refusal;
            const reply = json(refused, { code: refusedCode, message }, {}, "observed");
            return finish(reply, cited(reply));
        }
        const malformed = status !== "restricted" && route.action === "timeEntries.listForUser" && boundRefusal(request.query);
        if (malformed) {
            const reply = json(400, malformed, {}, "observed");
            return finish(reply, cited(reply));
        }
        if (noAnswer && status !== "restricted") return finish(unknown(route.action, noAnswer), prediction);
        if (http === null && !absent) return finish(unknown(route.action, unmeasured(prediction, role)), prediction);
        const headers = { ...sentMark, ...((answer?.inferred || stated.assumed || assumedRead(route, request, entryRules)) && inferred) };
        let prepared;
        if (route.action === "workspaces.list") {
            prepared = [listedWorkspace(workspace, state)];
        } else if (self) {
            const user = state.users.find(row => row.id === userId);
            const shown = personView(user, workspaceId), settings = { ...shown.settings, weekStart: weekStartOf(userId, state) };
            prepared = { ...shown, settings, ...(request.query["include-memberships"] === "true" && { memberships: user.memberships }) };
        } else if (answer && answer.body !== undefined) {
            prepared = answer.body;
        } else if (status === "supported") {
            let why;
            try {
                [prepared, why] = explained(() => prepareRequest(route, request, prediction,
                    modeled && modelUpdate ? { ...local, environment: { ...environment, decisions: "model" } } : local, headers));
            } catch (error) {
                // A model decision can admit input the strict admission never let through.
                if (!modeled) throw error;
                why = { reason: "A model decision admits this request, and the twin holds no response or state change for its input." };
            }
            if (typeof prepared === "string") return finish(unknown(route.action, why?.reason === prepared ? why : { reason: prepared }), prediction);
            // The last resort, for a part of the twin that gave up without a reason of its own.
            if (prepared === undefined) {
                return finish(unknown(route.action, why ?? { reason: "A recording admits this request (" + (prediction.source ?? "a model decision") +
                    "), and the twin cannot build the answer: the request or a seed record differs from that recording in a field that the answer needs." }), prediction);
            }
        }
        if (closed && status !== "restricted") {
            return finish(refuse("Clockify closes this operation to add-ons. The twin has no rule for its answer to this request with a user token."));
        }
        if (!budget.allow()) return finish(quota(), prediction);
        if (absent) {
            const reply = absentAnswer(missing);
            return finish(reply, cited(reply));
        }
        if (status === "restricted") {
            const own = http === 403 && unproven();
            if (own) return own;
            // Only a recorded text goes out as Clockify's (`text`). A model decision, which its header marks, explains itself. So does the mark of a
            // recorded text for a request that no recording has.
            const message = prediction.text ?? (http === 403 ? deniedTask(route, code) ?? deniedText[code] : undefined) ?? (modeled ? reason : untoldRefusal);
            const supposed = prediction.text !== undefined && prediction.evidence === "inferred";
            return finish(json(http, { code, message }, { ...(modeled && { [decisionMarker]: "model" }), ...(supposed && { "X-Clockify-Emulator-Evidence": "inferred" }) },
                modeled || supposed ? "synthetic" : "observed"), prediction);
        }
        const page = headers["Last-Page"] ? Number(request.query.page ?? request.body?.detailedFilter?.page ?? request.body?.page ?? 1) : 0;
        const fault = faults.take(route.action, prepared, page, role, caller);
        const marked = fault.kind === "none" ? {} : { [faultMarker]: fault.kind };
        const failure = () => json(fault.status, { code: fault.status, message: "Service unavailable." }, marked, "synthetic");
        const invisible = () => json(400, { code: 501, message: ({ clients: "Client", tags: "Tag" }[route.action.split(".")[0]] ?? "Record") +
            " doesn't belong to Workspace" }, marked, "synthetic");
        switch (fault.kind) {
            case "clockify-429": return finish(quota(fault.retryAfter, fault.kind));
            case "proxy-429": return finish(json(429, { message: "Rate exceeded" }, marked, "synthetic"));
            case "server-error":
            case "before-write": return finish(failure());
            case "not-visible": return finish(fault.status === 400 ? invisible() : json(404, null, marked, "synthetic"));
            case "stale-rates": return finish(json(http, staleRates(prepared, fault.target.previous), { ...headers, ...marked }, "synthetic"));
            case "skip-page":
            case "repeat-page":
            case "partial-page": {
                const rows = prepareRequest(route, request, prediction, local, headers, fault.kind === "partial-page" ? fault : fault.kind);
                return finish(json(http, rows, { "Last-Page": "false", ...marked }, "synthetic"));
            }
            case "none":
            case "after-write":
            case "disconnect-after-write":
            case "timeout-after-write": break;
            default: return assertNever(fault.kind);
        }
        const write = typeof prepared === "function";
        const before = write && addon ? addon.snapshot(route, changedEntries(route.action, route.params, request)) : undefined;
        if (write) keepSubmissions(state);
        const entryOwner = find(state.entries, route.params.timeEntryId)?.userId;
        let response;
        try {
            response = write ? prepared() : prepared;
        } catch (error) {
            if (!modeled) throw error;
            return finish(refuse("A model decision admits this request, and the twin holds no state change for its input."), prediction);
        }
        if (write) keepSubmissions(state);
        if (response === notVisible) return finish(invisible());
        if (write && /^projects\.create/.test(route.action) && !administers(role)) {
            // The walk of role-access-matrix.json deletes a task, replaces the members and deletes the project of a project manager who made it (rows 456, 462 and 467).
            makers.set(response.id, userId);
            manage(userId, managed => [...managed, { id: response.id, name: response.name, source: null }], response.id);
        }
        if (write && route.action === "projects.delete") {
            for (const { id } of state.users) manage(id, managed => managed.filter(project => project.id !== route.params.projectId));
        }
        if (method !== "GET" && route.action.startsWith("timeEntries.")) {
            const touched = changedEntries(route.action, route.params, request, response);
            for (const other of users.values()) {
                for (const id of touched) if (id) other.entryReceipts.delete(id);
            }
            if (route.action === "timeEntries.deleteMany") for (const id of touched) removedIds.set(id, route.params.userId);
        }
        const target = Object.keys(route.params).at(-1);
        if (write && method === "DELETE" && Object.hasOwn(heldTables, target)) removedIds.set(route.params[target], entryOwner);
        if (fault.kind === "none") {
            rememberEntryReceipt(entryReceipts, route.action, method, http, response, route.params);
            if (entryReceipts.size && !actor.receiptSettings) actor.receiptSettings = structuredClone(settings);
        }
        // Entry writes omit rates. The POST batch read keeps them, as every recorded reply shows.
        const reply = method !== "GET" && route.action.startsWith("timeEntries.") &&
            route.action !== "timeEntries.getMultipleTimeEntries" ? withoutRates(response) : response;
        // The state change can take a value from a model decision, although a recording admits the request.
        const byModel = (modeled && !recorded) || headers[decisionMarker] === "model";
        const result = fault.kind === "disconnect-after-write" || fault.kind === "timeout-after-write" ? Response.error() :
            fault.kind === "after-write" ? failure() : json(http, reply, { ...headers, ...(byModel && { [decisionMarker]: "model" }) },
                (self && !ownSource) || rated || byModel ? "synthetic" : "observed");
        finish(result, prediction);
        if (write) {
            if (method !== "DELETE") faults.stored(route.action, response, rated);
            if (addon) await hooks.committed(route, response ?? before.removed, request.body, before);
        }
        if (fault.kind === "timeout-after-write") throw new CommittedTimeout();
        if (result.status === 0) throw new ConnectionClosed("Connection closed after the write.");
        return result;
    }

    async function localFetch(input, init, actor = primary) {
        const request = new Request(typeof input === "string" ? new URL(input, origin) : input, init);
        request.signal.throwIfAborted();
        const bytes = Buffer.from(await request.arrayBuffer());
        request.signal.throwIfAborted();
        const url = new URL(request.url);
        try {
            return await dispatch(request.method, url, bytes.length > maxBodyBytes ? null : bytes, request.headers, actor, request.signal);
        } catch (error) {
            // A rejected fetch means a lost connection to the add-on under test. An error of the twin is none.
            if (request.signal.aborted || error instanceof ConnectionClosed || error instanceof CommittedTimeout) throw error;
            return failed(request.method, url, error, actor);
        }
    }

    const usable = wanted => state.users.find(user => user.id !== userId && assignment(user.id)?.role === wanted && assignment(user.id).named);
    const ownerNamed = () => state.users.some(namedOwner);

    /** The ID of a roster member that holds one role, adding one when the roster has none. */
    function holder(wanted) {
        if (wanted === identity.role) return userId;
        const found = usable(wanted);
        if (found) return found.id;
        const roles = roleBindings(wanted);
        if (wanted === "owner" && ownerNamed()) {
            throw new TypeError("The roster already has an owner. Create the emulator with role owner.");
        }
        const id = nextId();
        state.users.push({ id, name: "Local " + wanted.replaceAll("_", " "), email: id + "@example.invalid", status: "ACTIVE",
            roles, settings: { timeZone: "UTC" }, memberships: [activeMembership(workspaceId, id, "WORKSPACE")] });
        return id;
    }

    /** Bind a local roster member that holds one role, adding one when the roster has none. */
    function asRole(wanted, options = {}) {
        const id = holder(wanted), own = id === userId;
        if (own && Object.values(options).every(value => value === undefined)) return { role: wanted, userId, fetch: (input, init) => localFetch(input, init) };
        const { settings: current = settings, scope: localScope = own ? scope : undefined, recordedSettings: recorded = recordedSettings } = options;
        return asUser(id, { settings: current, ...(localScope && { scope: localScope }), ...(recorded && { recordedSettings: recorded }) });
    }

    /** Switch the live environment. The patch is validated in full before anything changes. */
    function configure(patch) {
        const next = environmentPatch(patch);
        if (next.settings) refuseUnavailableSettings(next.plan ?? workspace.featureSubscriptionType, next.settings);
        if (next.plan !== undefined) {
            const decides = planOf(next.plan), features = planFeatures(decides);
            workspace.featureSubscriptionType = next.plan;
            if (features) workspace.features = features;
            else delete workspace.features;
            for (const actor of users.values()) actor.identity.plan = decides;
            if (modeledBudget) for (const actor of users.values()) actor.budget.reset(modeledQuota(decides, credential));
        }
        if (next.settings) Object.assign(settings, next.settings);
        if (next.currencies) {
            const previous = new Map((workspace.currencies ?? []).map(row => [row.code, row.id]));
            workspace.currencies = next.currencies.map(row => ({ id: previous.get(row.code) ?? nextId(), ...row }));
        }
        if (next.timeZone) {
            const caller = state.users.find(user => user.id === userId);
            caller.settings = { ...caller.settings, timeZone: next.timeZone };
        }
        if (next.lag) for (const [resource, delay] of Object.entries(next.lag)) view.delay(resource, delay);
        if (next.token) environment.tokenExpired = next.token === "expired";
        if (next.planGates) environment.planGates = next.planGates;
        if (next.decisions) environment.decisions = next.decisions;
        return environmentView();
    }

    const environmentView = () => structuredClone({
        role: identity.role, plan: identity.plan, tokenType: credential, region, timeZone: state.users.find(user => user.id === userId)?.settings?.timeZone ?? null,
        currencies: workspace.currencies ?? [], rateLimit: budget.policy, token: environment.tokenExpired ? "expired" : "valid",
        planGates: environment.planGates, decisions: environment.decisions, settings,
    });

    async function close() {
        for (const res of held) res.destroy();
        await mock.close();
    }

    return {
        ...mock, close, role, settings, ...(recordedSettings && { recordedSettings }), scope, events: hooks.events,
        get rateLimit() { return budget.policy; },
        now: clock.now, advance: clock.advance, fetch: (input, init) => localFetch(input, init), asUser, asRole, inject: faults.inject,
        clearFaults: faults.clear, configure, environment: environmentView, plans: emulatorPlans,
    };
}
