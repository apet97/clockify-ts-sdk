// The measured rules of the time-entry operations: which request Clockify refuses, in the order it checks, and what
// a timer start keeps. Recorded with each role's API key (spec/evidence/recordings/entry-rules-2026-12-22.json and
// write-errors*.json); a rule from elsewhere names its file.
import { listInstant } from "./emulator-admission.mjs";
import { inApprovedWeek, isApproved } from "./emulator-approval-records.mjs";
import { administers, assignedTask, coversPerson, holdsRole, roleForGroup, rosterAssignment } from "./emulator-controls.mjs";
import { seesProject } from "./emulator-entities.mjs";
import { boundRefusal } from "./emulator-entry-list.mjs";
import { entryTime, hasPart } from "./entry-shapes.mjs";
import { moment } from "./emulator-money.mjs";
import { automatic, find, malformedId, notInSet, plain, stamp, unseen } from "./emulator-values.mjs";

const refusal = (message, status = 400, code = 501) => ({ status, body: { code, message } });
const denied = refusal("Access Denied", 403);
// A role below administrator reads and writes a missing entry like a path that does not exist: no body.
const nothing = { status: 404, body: null };
const timeNeeded = field => refusal(`You entered invalid value for field : [${field}]. Values that represent [${field}] can't be null and can't be ` +
    `empty. Please make sure that the [${field}] date is not greater than 9999-12-31 and not less than 0001-01-01. Ensure that the ` +
    `[${field}] date is in following format: "yyyy-MM-ddThh:mm:ssZ" Example: 2018-11-29T13:00:46Z.`);
const startNeeded = timeNeeded("start");
const missingEntry = refusal("Time entry doesn't belong to Workspace");
const noPermission = refusal("You dont have a permission for that project.");
const unusable = refusal("Can't save, required fields are missing or archived.");
const forced = what => refusal("Time entry couldn't be created. " + what + " Please change your input or update your workspace settings.");
const later = (start, end) => Date.parse(start) > Date.parse(end);
/** The times are compared and named as they were sent, with their parts of a second (live-same-second.json rows 34, 61, 74, 78 and 115). */
const backward = (start, end) => refusal(`Start datetime ${stamp(start)} is greater than end datetime ${stamp(end)}.`);
const given = value => value !== undefined && value !== null && value !== "";

/** The field a workspace asks for and the entry lacks, as a complete entry and a stop are refused for it. */
export function missingField({ projectId, taskId, tagIds, description }, settings) {
    if (settings.forceProjects === true && !given(projectId)) return forced("Project is either required field or given project is archived.");
    if (settings.forceTasks === true && !given(taskId)) return forced("Task is either required field or given task is completed.");
    if (settings.forceTags === true && !tagIds?.length) return forced("Tags are either required or one of the given tags is archived.");
    if (settings.forceDescription === true && !given(description?.trim?.())) return forced("Description is required field.");
}

/**
 * Why a role below administrator cannot put a complete entry on this project and task. The members of a group that is a member of a private
 * project may use it, until they leave the group (live-project-details.json rows 60, 68 and 74).
 */
function unusableWork({ projectId, taskId }, { state, userId, role }) {
    if (administers(role)) return;
    const project = find(state.projects, projectId);
    if (project?.public === false && !project.memberships?.some(row => row.userId === userId) && !seesProject(project, state, userId)) return noPermission;
    if (project?.archived === true || find(state.tasks, taskId)?.status === "DONE") return unusable;
}

/** The records an entry names, in the order Clockify looks them up. Only a new complete entry may not name an archived tag. */
function badReference({ projectId, taskId, tagIds, end }, { state }, created) {
    if (given(projectId) && !find(state.projects, projectId)) return refusal("Project doesn't belong to Workspace");
    if (given(taskId) && !given(projectId)) return refusal(`TASK with ID '${taskId}' has no PROJECT parent.`);
    if (given(taskId) && find(state.tasks, taskId)?.projectId !== projectId) return refusal("Task doesn't belong to Project");
    const tags = Array.isArray(tagIds) ? tagIds.map(id => find(state.tags, id)) : [];
    if (tags.some(tag => !tag)) return refusal("Tag doesn't belong to Workspace");
    if (created && given(end) && tags.some(tag => tag.archived === true)) return refusal("You can not create entities for archived tag");
}

/** A body whose tags are a list of IDs and whose field values name a field. No recording holds another form. */
const wellFormed = body => plain(body) && (body.tagIds == null || (Array.isArray(body.tagIds) && body.tagIds.every(id => typeof id === "string"))) &&
    (body.customFields == null || (Array.isArray(body.customFields) && body.customFields.every(plain)));
const wellFormedBodies = body => Array.isArray(body) ? body.every(wellFormed) : wellFormed(body);

const recordedValues = { TXT: "string", NUMBER: "number", CHECKBOX: "boolean" };
/**
 * A value that no recording sends (entry-rules-2026-12-22.json, field.*, has text, a number and a boolean, each for its
 * own type): null, which could clear the field, or a value for a list or link field. A field that the entry does not
 * take ignores its value.
 */
export const unrecordedValue = ({ customFields }, state) => (customFields ?? []).some(({ customFieldId, value }) => {
    const field = find(state.customFields, customFieldId);
    return value !== undefined && field?.entityType === "TIMEENTRY" && field.status !== "INACTIVE" && typeof value !== recordedValues[field.type];
});

const runningOf = (state, userId) => state.entries.find(row => row.userId === userId && row.timeInterval?.end === null);

/** A text field takes text; the answer for the other types is not recorded. */
function badValue({ customFields }, { state }) {
    const wrong = Array.isArray(customFields) ? customFields.find(item => item?.value != null && typeof item.value !== "string" &&
        find(state.customFields, item.customFieldId)?.type === "TXT") : undefined;
    return wrong && refusal(`${find(state.customFields, wrong.customFieldId).name} custom field expects txt`);
}

/** What a complete entry needs. Timer-only tracking refuses with its own answer (emulator.mjs, settingRefusal). */
function incomplete(input, ctx) {
    if (!given(input.end)) return;
    const missing = [undefined, "DEFAULT"].includes(ctx.settings.timeTrackingMode) ? missingField(input, ctx.settings) : undefined;
    if (missing) return missing;
    if (later(input.start, input.end)) return backward(input.start, input.end);
    // input-limits-<role>.json, entry.over-999h. A day that no calendar has gives no length: its answer is not recorded.
    if (moment(input.end) - moment(input.start) > 999 * 3_600_000) return refusal("Time entry cannot have duration more than 999 hours.");
}

const entryTypes = ["REGULAR", "BREAK", "HOLIDAY", "TIME_OFF"];
/** live-other-types.json rows 20, 28, 38 and 46. No recording has a wrong type beside another fault. */
const badType = ({ type }) => typeof type === "string" && type && !entryTypes.includes(type) ? refusal(notInSet("type", entryTypes, "can")) : undefined;

/** The checks of one entry's content, in Clockify's order. */
function badEntry(input, ctx, created) {
    return badReference(input, ctx, created) ?? (given(input.end) ? unusableWork(input, ctx) : undefined) ?? incomplete(input, ctx) ??
        badValue(input, ctx) ?? badType(input);
}

/**
 * The field a timer needs to stop. With the kiosk on, every recorded stop succeeds whatever fields the workspace asks for. A project that was archived after the
 * start counts as none here (live-open-entries-and-projects.json rows 14 and 23, held out: no readable recording stops such a timer).
 */
const badStop = (timer, { state, settings }) => settings.kioskEnabled === true ? undefined :
    missingField(find(state.projects, timer.projectId)?.archived === true ? { ...timer, projectId: null } : timer, settings);

/**
 * The refusal of a list of entry IDs: a list of one leaves out the ID in its message. Clockify names the workspace or the user at random
 * (write-errors-repeat-owner.json rows 519 to 528).
 */
function badList(ids, { state }, userId) {
    const say = (id, what) => refusal(ids.length > 1 ? `Time entry with ID ${id} doesn't belong to ${what}` : `Time entry doesn't belong to ${what}`);
    for (const id of ids) {
        const entry = find(state.entries, id);
        if (!entry) return say(id, "Workspace");
        if (userId !== undefined && entry.userId !== userId) return say(id, "User");
    }
}

/**
 * Below administrator Clockify looks up whose entries a list names, deleted ones too, before it reads anything else about them. It
 * refuses the role when it finds none, or one of a person whose entries the caller may not write, at any place of the list
 * (live-timers.json rows 70, 71, 75, 76, 163 and 165, live-mixed-entries.json rows 13, 18, 23, 28, 40, 45, 50 and 55). Own entries, also
 * deleted ones, lead to the refusal of the list (entry-rules-2026-12-22.json rows 260 and 348, live-entry-replacements.json rows 118
 * and 119). `edits` tells whose entries the caller may write.
 */
function foreignList(ids, { state, deletedEntries }, target, edits) {
    const owners = new Set(ids.map(id => find(state.entries, id)?.userId ?? deletedEntries?.get(id)).filter(Boolean));
    if (!owners.size || ![...owners].every(edits)) return denied;
    return owners.size === 1 && owners.has(target) ? undefined :
        unseen("No recording shows a manager's list with entries of another person than the one in the path.", "path.userId");
}

/**
 * Whether a manager asks for an entry of another person that Clockify made for a day off or a holiday. Administrators change, copy and
 * delete such an entry. Every other role changes and deletes its own only in a list (live-time-off-entries.json rows 23 to 40 and 53 to 82,
 * live-day-off-writes.json rows 14 to 36 and 57 to 69). No recording has a manager's request for one of another person.
 */
const holdsAutomatic = (ids, { state, role, userId }) => !administers(role) && ids.some(id => {
    const entry = find(state.entries, id);
    return automatic(entry) && entry.userId !== userId;
}) ? unseen("No recording shows a manager's request for another person's entry that Clockify made for a day off or a holiday.", "seed.entries") : undefined;

/** The refusal of a malformed ID, or `{ why }` when no recording shows one. */
const badId = (...id) => {
    const bad = malformedId(...id);
    return bad?.message ? refusal(bad.message) : bad;
};
/** The refusal of a user in the path: a malformed ID, or an administrator's request for a user the workspace lacks. */
function badUser(id, { state, role }, recorded) {
    if (find(state.users, id)) return undefined;
    return badId(id, "path.userId", recorded ? undefined : null) ?? (administers(role) ? refusal("User doesn't belong to Workspace") : undefined);
}

/**
 * Whether a manager with canManagerEditUsersTime may write this user's entries. An answer 403 is recorded only for a user
 * that the manager does not manage (capabilities-sweep-manager-edit-20261214023458281.json#rows/2110). A roster that does
 * not name the managed users counts as one that holds the user, as in rows 400 and 402 there. Undefined when the scope
 * speaks of another user, or the user is in a group that the roster names.
 */
function manages(target, { state, userId, scope }) {
    if (typeof scope?.managedUser === "boolean") return scope.userId === target ? scope.managedUser : undefined;
    const entities = find(state.users, userId)?.roles?.find(binding => binding.role === "TEAM_MANAGER")?.entities;
    return !entities || coversPerson(entities, target, state.groups);
}

/**
 * Whether a lock may refuse the write of this entry. No recording shows whether Clockify looks at the content of such a request first, so the content
 * rules leave it to the recorded decisions.
 */
const sealed = (entry, { role, settings }) => !administers(role) && (settings.lockTimeEntries == null ? settings.automaticLock != null :
    !(Date.parse(entry.start ?? entry.timeInterval?.start) >= Date.parse(settings.lockTimeEntries)));

// The recorded writes in an approved week, with their rows in role-access-matrix.json: a member can neither change nor delete an own approved entry, the owner
// cannot change one (also capabilities-approved-entry-20261213052620101.json row 15) and cannot delete one, and a member adds a finished entry, which is judged
// like any other.
const approvedMatrix = "spec/evidence/role-access-matrix.json#/rows/", approvedRows = {
    member: { update: approvedMatrix + 347, delete: approvedMatrix + 348, create: approvedMatrix + 349 },
    owner: { update: approvedMatrix + 163, delete: "spec/evidence/recordings/live-open-approved-week.json#/rows/55" } };

/** The answer to a write of these records when one of them is approved or lies in an approved week, and undefined otherwise. */
function approvedWrite(verb, records, ctx) {
    const { state, role, userId } = ctx, record = records.find(item => item && inApprovedWeek(item, state)), row = approvedRows[role]?.[verb];
    if (!record || (row && verb === "create" && given(record.end))) return undefined;
    // The refusals are recorded for an approved entry, and not for one that a write brings into the week.
    return row && verb !== "create" && record === records[0] && isApproved(record, state) && !sealed(record, ctx) ?
        // The owner's update and delete are recorded for an entry of the member.
        { ...refusal("Can't edit approved time entry.", 403, 4005), source: row, assumed: role === "owner" && record.userId === userId } :
        unseen("No recording shows this write in an approved week. Recorded are, without a lock, a member's and the owner's update and delete of an approved " +
            "entry, and a member's new finished entry. More cannot be measured: it needs an approval, and Clockify keeps an approved request for good.", "seed.approvals");
}

/** The start of the timer that a stop ends. */
const timerStart = ({ action, params }, { state }) => action === "timeEntries.updateForUser" ? runningOf(state, params.userId)?.timeInterval.start : undefined;

/** Clockify's recorded refusal of a time-entry request, the reason why no recording answers it, or undefined. */
export function entryRefusal(route, request, ctx) {
    const start = timerStart(route, ctx), end = request.body?.end;
    return recordedRefusal(route, request, ctx) ?? (later(start, entryTime(end)) && !later(start, end) ?
        unseen("Start and end are in the same second, and the stored start has a part of a second. No recording shows such a stop. Stop the timer at least one second after its start.", "body.end") : undefined);
}

function recordedRefusal({ action, params }, { body, query }, ctx) {
    const { state, userId, role, settings, ownUser, installed } = ctx;
    const [table, verb] = action.split(".");
    if (table !== "timeEntries") return;
    const elevated = administers(role);
    const entry = find(state.entries, params.timeEntryId);
    const target = params.userId ?? entry?.userId ?? userId;
    const teamManager = holdsRole(role, "team_manager");
    // Without canManagerEditUsersTime no manager writes another user's entry; a project manager and a member never do.
    const edits = person => elevated || person === userId ||
        (teamManager && settings.canManagerEditUsersTime !== false && manages(person, ctx) !== false);
    const foreign = !edits(target), writes = !/^(?:get|list)/.test(verb);
    if (writes && teamManager && !foreign && ctx.scope?.managedUser === undefined && target !== userId && manages(target, ctx) === undefined) return unseen(...roleForGroup);
    // A member who sees only its own entries is told neither what another list has nor that an entry does not exist (live-settings-entries.json).
    const hidden = role === "member" && settings.onlyAdminsSeeAllTimeEntries === true, recordedId = id => /^[0-9a-f]{24}$/.test(id);
    const keeps = row => foreign || (!elevated && automatic(row) && row.userId === userId) ? denied : holdsAutomatic([row.id], ctx);
    // Where only administrators change the billable flag, a member's entry has the flag of its project, and an update cannot change it
    // (live-settings-billable.json rows 29 to 43). A team manager sets it freely (rows 47 to 60).
    const ownFlag = role === "member" && settings.onlyAdminsCanChangeBillableStatus === true;
    const flagRefusal = (item, row) => ownFlag && typeof item.billable === "boolean" && typeof row?.billable === "boolean" && item.billable !== row.billable ?
        refusal("You don't have permission to update time entry billability.") : undefined;
    // An administrator's list is looked up as it stands, below.
    const strangers = ids => elevated ? undefined : foreignList(ids, ctx, target, edits);
    switch (verb) {
        case "listInProgress": {
            // live-timers.json rows 100 to 103, and reads-role-<role>-paging.json with each of the five role keys.
            const sent = ["page", "page-size"].filter(key => query?.[key] !== undefined), text = sent.find(key => !/^[+-]?\d+$/.test(query[key]));
            if (text) return refusal(`Method parameter '${text}': Failed to convert value of type 'java.lang.String' to required type 'int'; ` +
                `For input string: "${query[text]}"`, 400, 3000);
            if (hidden) return denied; // live-settings-entries.json row 33
            if (sent.some(key => Number(query[key]) < 1)) return refusal("must be greater than or equal to 1");
            return Number(query?.["page-size"]) > 1000 ? refusal("must be less than or equal to 1000") : undefined;
        }
        case "listForUser":
            // Rows 149 to 181: only a page that is no number is refused before the role. With the setting off, the query is read first
            // (live-other-entries.json rows 48 to 57).
            if (hidden && target !== userId) {
                const page = boundRefusal({ page: query?.page });
                return page ? refusal(page.message, 400, page.code) : recordedId(target) ? denied :
                    unseen("No recording has a malformed ID in the path from a member who sees only its own time entries.", "path.userId");
            }
            if (find(state.users, target)) return undefined;
            // live-addon-own-entries.json row 10. This user starts no timer, so its list stays empty.
            if (ownUser?.(target)) return installed && !boundRefusal(query) ? undefined :
                unseen("The list of time entries of the add-on's own user is recorded only with the installation token and a right page and bound.", "path.userId");
            if (boundRefusal(query)) return unseen("No recording lists the entries of an unknown person with a page or a bound that is wrong too.", "path.userId");
            // live-project-details.json rows 87 to 94, for each role. The owner, a team manager and a member sent an ID of another form
            // (live-small-refusals.json rows 36 to 84, live-mixed-entries.json rows 35 and 62).
            return badId(target, "path.userId", ["owner", "team_manager", "member"].includes(role) ? undefined : null) ??
                { ...refusal("User doesn't belong to Workspace"), source: "spec/evidence/recordings/live-project-details.json#/rows/87" };
        case "get": return entry ? undefined : hidden && recordedId(params.timeEntryId) ? denied : missingEntry;
        case "getMultipleTimeEntries":
        case "markInvoiced": {
            const ids = body?.timeEntryIds;
            if (plain(body) && (ids == null || (Array.isArray(ids) && !ids.length))) return refusal("At least one time entry must be provided.");
            if (!Array.isArray(ids)) return unseen("This request is recorded only with a list in timeEntryIds.", "body.timeEntryIds");
            if (verb === "markInvoiced") return elevated ? badList(ids, ctx) ?? approvedWrite(verb, ids.map(id => find(state.entries, id)), ctx) : denied;
            return ids.filter(id => !find(state.entries, id)).map(id => badId(id, "body.timeEntryIds", `Invalid ObjectId: '${id}'`)).find(Boolean) ??
                badList(ids, ctx);
        }
        case "create":
        case "createForUser": {
            // The roster lacks the add-on's own user, who is no unknown person to Clockify.
            if (verb === "createForUser" && ownUser?.(target) && (elevated || teamManager)) {
                return installed && wellFormed(body) && !given(body.end) && !automatic(body) && !badEntry(body, ctx, true) ?
                    { ...denied, source: "spec/evidence/recordings/live-addon-own-timer.json#/rows/11" } :
                    unseen("The start of a timer for the add-on's own user is recorded only with the installation token, without an end and with right values.", "path.userId");
            }
            const unknown = verb === "create" ? undefined : badUser(target, ctx, true);
            if (unknown) return unknown;
            if (foreign) return denied;
            if (!wellFormed(body)) return;
            // live-day-off-writes.json rows 37, 42, 47 and 51.
            if (automatic(body) && !elevated) return role === "member" && verb === "create" ?
                refusal("You don't have permission to create time off and holiday time entry since time off feature is not enabled.") :
                unseen("An entry of the type TIME_OFF or HOLIDAY is recorded only from an administrator and a member.", "body.type");
            if (given(body.end) && body.start === undefined) return refusal("Can't create time entry with end time only.");
            const timer = given(body.end) ? undefined : runningOf(state, target), approved = approvedWrite(verb, [{ ...body, userId: target }, timer], ctx);
            if (approved) return approved;
            if (sealed(body, ctx)) return verb === "create" ? badReference(body, ctx, true) : undefined;
            const wrong = badEntry(body, ctx, true);
            // A request for a person by ID loses the project that the caller may not use, and is then judged without it (live-outside-projects.json row 54).
            if (verb === "createForUser" && wrong === noPermission) return incomplete(usableEntry(body, ctx), ctx) ??
                unseen("An entry for a person by ID on a project that the caller may not use is recorded only where each entry needs a project.", "body.projectId");
            // A new timer first stops the running one, and is refused as that stop is (entry-rules-2026-12-22.json rows 31 to 33).
            return wrong ?? (timer && badStop(timer, ctx)) ??
                (ownFlag && body.billable === true && find(state.projects, body.projectId)?.billable === false && !given(body.taskId) ?
                    refusal("You don't have permission to create billable time entry.") : undefined);
        }
        case "update": {
            const approved = entry && approvedWrite(verb, [entry, { ...body, userId: entry.userId }], ctx);
            const shut = approved || (entry && (sealed(entry, ctx) || (body?.start && sealed(body, ctx))));
            if (plain(body) && body.start === undefined && !shut) return startNeeded;
            if (!entry) return elevated ? missingEntry : nothing;
            if (keeps(entry)) return keeps(entry);
            if (approved) return approved.why || (wellFormed(body) && body.start !== undefined && !badEntry(body, ctx)) ? approved :
                unseen("No recording shows whether Clockify looks at the approval or at the wrong value of the update first.", "seed.approvals");
            // A record that does not show its project does not show an approval either.
            if (shut || entry.projectId === undefined || !wellFormed(body)) return;
            const other = !given(body.end) && state.entries.some(row => row.id !== entry.id && row.userId === entry.userId && row.timeInterval?.end === null);
            return badEntry(body, ctx) ?? (other ? refusal("Duplicate unique key error") : flagRefusal(body, entry));
        }
        case "startTimer": {
            if (plain(body)) return refusal("JSON parse error: Cannot deserialize value of type `java.util.ArrayList<UpdateTimeEntryBulkRequest>` " +
                "from Object value (token `JsonToken.START_OBJECT`)", 400, 3002);
            if (!Array.isArray(body) || !wellFormedBodies(body)) return;
            if (!body.length) return;
            if (foreign) return denied;
            const ids = body.map(item => item.id), nameless = ids.some(id => id == null), startless = body.some(item => item.start === undefined);
            const unknown = strangers(ids) ?? badUser(target, ctx);
            if (unknown) return unknown;
            if (nameless && startless) return unseen("No recording shows a bulk edit that lacks an ID and a start.", "body");
            const list = startless ? startNeeded : nameless ? refusal("Time entry id cannot have a null value.") : badList(ids, ctx, target);
            const locks = !list && body.some(item => sealed(find(state.entries, item.id), ctx) || sealed(item, ctx));
            const rest = () => {
                const held = holdsAutomatic(ids, ctx) ?? approvedWrite(verb, body.flatMap(item => [find(state.entries, item.id), { ...item, userId: target }]), ctx);
                if (held) return held;
                if (locks) return;
                for (const item of body) {
                    if (given(item.projectId) && !find(state.projects, item.projectId)) return refusal(`PROJECT with ID '${item.projectId}' not found`, 404);
                    // live-other-types.json row 45: the text 5. A task that the twin does not hold may be one of the workspace.
                    if (given(item.projectId) && given(item.taskId) && !/^[0-9a-f]{24}$/i.test(item.taskId)) return refusal(`TASK with ID '${item.taskId}' not found`, 404);
                    const tag = item.tagIds?.find(id => find(state.tags, id)?.archived !== false);
                    const wrong = tag === undefined ? incomplete(item, ctx) ?? badType(item) : refusal(`TAG with ID '${tag}' not found`, 404);
                    if (wrong) return wrong;
                }
                return body.map(item => flagRefusal(item, find(state.entries, item.id))).find(Boolean);
            };
            const wrong = list ?? rest();
            // live-null-fields.json row 45: the owner's request, with nothing else wrong. Without a start too, Clockify asks for that one (live-timers.json row 26).
            if (startless || body.every(item => given(item.end))) return wrong;
            return wrong || locks ? unseen("No recording shows a bulk edit without an end that has another fault too.", "body") :
                { ...refusal("All time entries must have end time defined when updating multiple time entries."), assumed: role !== "owner" };
        }
        case "delete":
            if (!entry) return elevated ? missingEntry : nothing;
            return keeps(entry) ?? approvedWrite(verb, [entry], ctx);
        case "deleteMany": {
            const ids = [query?.["time-entry-ids"] ?? []].flat();
            if (!ids.length) return refusal("Required request parameter 'time-entry-ids' for method parameter type List is not present", 400, 3001);
            if (ids.every(id => id === "")) return refusal("Time entry id list cannot be empty.");
            return foreign ? denied : strangers(ids) ?? badUser(target, ctx) ?? badList(ids, ctx, target) ?? holdsAutomatic(ids, ctx) ??
                approvedWrite(verb, ids.map(id => find(state.entries, id)), ctx);
        }
        case "duplicate": {
            if (foreign) return denied;
            if (!find(state.users, target)) return badUser(target, ctx);
            if (!entry) return elevated ? missingEntry : nothing;
            if (entry.userId !== target) return elevated ? refusal(`Original time entry doesn't belong to user 'AbstractId[id=${target}]'.`) : denied;
            if (automatic(entry) && !elevated) return role === "member" ? denied : unseen("No recording shows a manager's copy of an entry for a day off or a holiday.", "seed.entries");
            const approved = approvedWrite(verb, [entry], ctx);
            if (approved || sealed(entry, ctx)) return approved;
            if (entry.timeInterval?.end === null) return refusal("Can't create time entry while another entry is running");
            // A copy needs the forced fields like a new entry (settings DEFAULT, kiosk off:
            // capabilities-sweep-targets-forcedescription-20261213234252937.json#rows/85 and its force* siblings).
            return unusableWork(entry, ctx) ?? ([undefined, "DEFAULT"].includes(settings.timeTrackingMode) && settings.kioskEnabled !== true ?
                missingField(entry, settings) : undefined);
        }
        case "updateForUser": {
            // The roster lacks the add-on's own user, who is no unknown person to Clockify.
            if (ownUser?.(target) && (elevated || teamManager)) return unseen("The twin has no rule for the stop of a timer of the add-on's own user.", "path.userId");
            const unknown = (elevated || teamManager) && badUser(target, ctx, true);
            if (unknown) return unknown;
            if (foreign) return denied;
            if (!plain(body)) return;
            if (body.end == null) return timeNeeded("end");
            const timer = runningOf(state, target);
            if (!timer) {
                return refusal(`Currently running time entry doesn't exist on workspace ${params.workspaceId} for user ${target}.`, 404, 404);
            }
            const approved = approvedWrite(verb, [timer], ctx);
            if (approved || sealed(timer, ctx)) return approved;
            const { start } = timer.timeInterval;
            return badStop(timer, ctx) ?? (later(start, body.end) ? backward(start, body.end) : undefined);
        }
    }
}

/** An entry without the project or task that a role below administrator cannot use. Clockify drops them without a word. */
function usableEntry(input, ctx) {
    if (!unusableWork(input, ctx)) return input;
    const { projectId, taskId: _, ...rest } = input;
    return unusableWork({ projectId }, ctx) ? rest : { ...rest, projectId };
}

/**
 * The times that keep their parts of a second. An update keeps those of the start unless it sends an end that has some, and never those of the end
 * (live-same-second.json rows 66 to 109, live-update-part-of-a-second.json rows 12 to 26, live-time-forms.json rows 34 to 37). A bulk edit keeps both
 * (live-same-second.json rows 70, 86, 100 and 106). A new entry, also one for another person, keeps none (rows 11 to 64 and 112 to 117), and a stop
 * takes them from the stored start too (live-update-part-of-a-second.json row 27).
 */
const keptParts = { "timeEntries.update": ({ end }) => hasPart(end) ? [] : ["start"], "timeEntries.startTimer": () => ["start", "end"] };

/** The entry of a write with its times as Clockify stores them. A start after its end stays as it was sent, because the refusal names both so. */
function withTimes(action, item, timer) {
    if (!plain(item) || later(item.start ?? timer, item.end)) return item;
    const kept = keptParts[action]?.(item) ?? [], [start, end] = ["start", "end"].map(key => entryTime(item[key], kept.includes(key)));
    return later(start ?? timer, end) ? item : { ...item, ...(start && { start }), ...(end && { end }) };
}

/**
 * The body of a write as Clockify stores it: each time in UTC. Where people may only use the timer, Clockify compares the start of a new one with
 * its clock, and no recording sends another form of a time there: that start stays as it is. A new entry without a start starts now. A timer start and a bulk edit by a
 * role below administrator drop the project and the task that role cannot use, and its update drops archived tags.
 */
export function storedEntry(route, sent, ctx) {
    const { action } = route;
    if (!action?.startsWith("timeEntries.")) return sent;
    const starts = ["timeEntries.create", "timeEntries.createForUser"].includes(action) && !given(sent?.end);
    const clocked = starts && ![undefined, "DEFAULT"].includes(ctx.settings.timeTrackingMode);
    const body = clocked ? sent : Array.isArray(sent) ? sent.map(item => withTimes(action, item)) : withTimes(action, sent, timerStart(route, ctx));
    if (action === "timeEntries.startTimer" && Array.isArray(body) && body.every(plain)) return body.map(item => usableEntry(item, ctx));
    if (!plain(body)) return body;
    if (starts) {
        return usableEntry(body.start === undefined ? { ...body, start: entryTime(stamp(ctx.now)) } : body, ctx);
    }
    if (action === "timeEntries.update" && !administers(ctx.role) && Array.isArray(body.tagIds)) {
        return { ...body, tagIds: body.tagIds.filter(id => find(ctx.state.tags, id)?.archived !== true) };
    }
    return body;
}

/**
 * Whether a project manager reads another person's running entry. The twin answers as for a member, a team manager and an administrator
 * (live-settings-entries.json rows 34, 67 and 100, live-settings-lock.json rows 43, 74 and 109). A project manager is recorded only with finished ones.
 */
export function assumedRead({ action, params }, { body }, { state, userId, role }) {
    if (role !== "project_manager" || !["timeEntries.get", "timeEntries.getMultipleTimeEntries"].includes(action)) return false;
    return [params.timeEntryId ?? body?.timeEntryIds].flat().map(id => find(state.entries, id)).some(row => row && row.userId !== userId && row.timeInterval?.end === null);
}

// The status of each accepted request, with a row of entry-rules-2026-12-22.json that shows it.
const accepted = { create: [201, 0], createForUser: [201, 76], update: [200, 25], startTimer: [200, 53], updateForUser: [200, 28],
    delete: [204, 83], deleteMany: [200, 85], duplicate: [201, 64], markInvoiced: [200, 71], get: [200, 24],
    getMultipleTimeEntries: [200, 63], listInProgress: [200, 82] };

/**
 * The status of a request that entryRefusal lets through, where no other rule can refuse it, with the recorded row that
 * shows it: the caller's own entry, that of a user whom a team manager may edit, or an administrator's request, without
 * timer-only tracking, a lock for the caller or a required entry field.
 */
export function entryAdmission(route, request, ctx) {
    const [table, verb] = route.action.split(".");
    // An empty bulk edit changes nothing, and nobody is refused it, whoever is in the path.
    if (route.action === "timeEntries.startTimer" && Array.isArray(request.body) && !request.body.length && find(ctx.state.users, route.params.userId)) {
        return { status: 200, source: "spec/evidence/recordings/live-mixed-entries.json#/rows/32" };
    }
    // live-settings-billable.json rows 29 to 61: the setting for the billable flag keeps a member and a team manager from no entry without a
    // task but the ones that `entryRefusal` refuses. The flag that a member gets comes from the project (emulator-records.mjs).
    const settled = ["member", "team_manager"].includes(ctx.role) && [request.body ?? []].flat()
        .every(item => !item?.taskId && (item?.billable !== true || find(ctx.state.projects, item?.projectId)));
    const rules = settled ? { ...ctx, settings: { ...ctx.settings, onlyAdminsCanChangeBillableStatus: false } } : ctx;
    if (table !== "timeEntries" || !accepted[verb] || !admits(verb, route.params, request, rules)) return;
    const [status, row] = accepted[verb];
    return { status, source: "spec/evidence/recordings/entry-rules-2026-12-22.json#/rows/" + row };
}

function admits(verb, params, { body, query }, ctx) {
    const { state, userId, role, settings } = ctx;
    if (![undefined, "DEFAULT"].includes(settings.timeTrackingMode)) return;
    const ids = params.timeEntryId ?? body?.timeEntryIds ?? query?.["time-entry-ids"] ?? (Array.isArray(body) ? body.map(item => item?.id) : []);
    const entries = [ids].flat().map(id => find(state.entries, id));
    if (!entries.length && ["getMultipleTimeEntries", "markInvoiced"].includes(verb)) return;
    if (entries.some(row => !row) || new Set(entries).size !== entries.length) return;
    const owners = new Set([...entries.map(row => row.userId), ...(params.userId ? [params.userId] : [])]);
    if (!owners.size) owners.add(userId);
    // These are not recorded: a request for a person who left, a task with assignees, a tag sent twice, a fraction of a
    // second, and an inactive field with a default for the project.
    if (params.userId && !rosterAssignment(state.users, params.userId, params.workspaceId)) return;
    // Every role reads another person's entry on a public project by its ID, and a member and a team manager also read a running one so. The setting
    // onlyAdminsSeeAllTimeEntries hides only the lists (live-settings-entries.json rows 25, 34, 35, 62, 67 and 68).
    const shared = entry => typeof settings.onlyAdminsSeeAllTimeEntries === "boolean" && settings.onlyAdminsSeePublicProjectsEntries === false &&
        find(state.projects, entry.projectId)?.public === true;
    if (verb.startsWith("get")) return administers(role) || entries.every(row => row.userId === userId || shared(row));
    const edits = target => target === userId ||
        (holdsRole(role, "team_manager") && settings.canManagerEditUsersTime === true && manages(target, ctx) === true);
    if (!administers(role) && (owners.size > 1 || !edits([...owners][0]))) return;
    const writes = body === undefined ? [] : [body].flat();
    if (!wellFormedBodies(writes)) return;
    if (verb === "listInProgress") {
        const plainPage = Object.entries(query ?? {}).every(([key, value]) => ["page", "page-size"].includes(key) && /^[1-9]\d*$/.test(value));
        return plainPage && (administers(role) || settings.onlyAdminsSeeAllTimeEntries === false);
    }
    if (writes.some(item => assignedTask(find(state.tasks, item.taskId)) ||
        (item.tagIds && new Set(item.tagIds).size !== item.tagIds.length) ||
        [item.start, item.end].some(time => given(time) && !listInstant(time)))) return;
    const projects = new Set([...entries, ...writes].map(item => item.projectId));
    if ((state.customFields ?? []).some(row => row.status === "INACTIVE" && row.projectDefaultValues?.some(item => projects.has(item.projectId)))) return;
    // Where only administrators change the billable flag, a new entry without it is recorded for a member (emulator-records.mjs).
    if (!administers(role) && settings.onlyAdminsCanChangeBillableStatus === true &&
        !(role === "member" && verb === "create" && body.billable === undefined) &&
        (verb.startsWith("create") || writes.some(item => item.billable !== undefined))) return;
    // A lock never refuses an administrator (capabilities-sweep-locks-fixed-20261215210326909.json), who also moves an entry across the date
    // (live-settings-lock.json rows 125, 126 and 129). Below administrator it refuses what touches an entry before a fixed date (settingRefusal in
    // emulator.mjs), and nothing after it (rows 51, 54, 56, 82, 85, 89, 225 and 229).
    const cutoff = Date.parse(settings.lockTimeEntries), touched = verb === "updateForUser" ? [runningOf(state, [...owners][0])] : entries;
    const early = row => Date.parse(row?.start ?? row?.timeInterval?.start) < cutoff;
    if ((settings.lockTimeEntries != null || settings.automaticLock != null) && (!Number.isFinite(cutoff) ||
        (!administers(role) && (settings.automaticLock != null || [...touched, ...writes].some(early))))) return;
    // A bulk edit without the billable flag is recorded for a billable entry only where the project and the task are billable too, and it stays
    // so (live-time-off-entries.json rows 25, 37 and 80). An empty one changes nothing (live-timers.json row 69).
    const paid = item => find(state.projects, item.projectId)?.billable === true && (!given(item.taskId) || find(state.tasks, item.taskId)?.billable === true);
    if (verb === "startTimer" && (!Array.isArray(body) || writes.some((item, at) => item.billable === undefined && entries[at].billable === true && !paid(item)))) return;
    // A timer starts without its required fields, and stops when it holds a value for each of them
    // (capabilities-spot-check-sweep-checks-20261216081730910.json#rows/37 to 40).
    const running = runningOf(state, [...owners][0]);
    const starts = verb.startsWith("create") && !given(body.end) && !running;
    const filled = ({ id }) => verb === "updateForUser" &&
        running?.customFieldValues?.some(item => item.customFieldId === id && given(item.value) && item.value !== false);
    if (["create", "createForUser", "update", "startTimer", "updateForUser"].includes(verb) && !starts &&
        (state.customFields ?? []).some(row => row.entityType === "TIMEENTRY" && row.status === "VISIBLE" && row.required && !filled(row))) return;
    // No recording copies an entry that lacks a forced field with the kiosk on. The recorder writes "Example" for a
    // description that it hides, also for an empty one.
    if (verb === "duplicate" && (missingField(entries[0], settings) ||
        (settings.forceDescription === true && ["Example", "redacted"].includes(entries[0].description)))) return;
    return true;
}
