import { administers, rosterAssignment } from "./emulator-controls.mjs";
import { fieldRequest } from "./emulator-fields.mjs";
import { denied, membershipState, objectId, onlyQuery, refusal, refusedId, success } from "./emulator-people-rules.mjs";
import { explained, find, malformedId, outside, refused, unaccepted } from "./emulator-values.mjs";

const get = "memberProfiles.get";
const patch = "memberProfiles.update";
const put = "users.updateUserCustomFieldValue";
const methods = { [get]: "GET", [patch]: "PATCH", [put]: "PUT" };
const text = value => typeof value === "string" && value.trim() === value && value !== "" && value !== "redacted" &&
    !/[\r\n]/.test(value);
const only = (object, keys) => object !== null && typeof object === "object" && !Array.isArray(object) &&
    Object.keys(object).every(key => keys.includes(key));
function change(action, params, body, field) {
    if (action === put) {
        if (params.customFieldId !== field.id) return outside("The one custom field of the seed has another ID.", "path.customFieldId");
        if (!only(body, ["value"])) return unaccepted("body", body, ["value"]);
        if (!text(body.value)) return outside("The value is recorded only as one line of text with no space at either end.", "body.value");
        return body.value;
    }
    if (!only(body, ["userCustomFields"])) return unaccepted("body", body, ["userCustomFields"]);
    if (!Array.isArray(body.userCustomFields) || body.userCustomFields.length !== 1) {
        return outside("The write is recorded only with one item in userCustomFields.", "body.userCustomFields");
    }
    const [item] = body.userCustomFields;
    if (only(item, ["customFieldId", "value"]) && item.customFieldId === field.id && text(item.value)) return item.value;
    return outside("The recorded item has the customFieldId of the seed field, and a value that is one line of text.", "body.userCustomFields");
}

function savedValues(profiles, field, users, workspaceId) {
    if (!Array.isArray(profiles)) return;
    const saved = new Map();
    for (const row of profiles) {
        const { weekStart, workCapacity, workingDays, ...own } = row;
        if ((own.customFieldId === undefined && only(own, ["id", "workspaceId"])) || own.value === null) continue;
        if (!field || !only(own, ["id", "workspaceId", "customFieldId", "value"]) ||
            (row.workspaceId !== undefined && row.workspaceId !== workspaceId) ||
            row.customFieldId !== field.id || !text(row.value) || saved.has(row.id) ||
            !rosterAssignment(users, row.id, workspaceId)) return;
        saved.set(row.id, row.value);
    }
    return saved;
}

function control(action, params, request, { role, userId, workspaceId, seed }) {
    const { workspaceId: workspace, userId: target } = params;
    const { users, customFields, memberProfiles = [] } = seed ?? {};
    const { method, path, query = {}, body } = request;
    if (!Object.hasOwn(methods, action) || method !== methods[action]) return outside("The request method differs from the recorded method.");
    if (!only(query, [])) return unaccepted("query", query, []);
    if (![workspace, userId, target].every(text) || (workspaceId !== undefined && workspace !== workspaceId) ||
        workspace === userId || workspace === target) {
        return outside("The recorded request has a caller ID and a path user ID that differ from the ID of this workspace.", "path.userId");
    }
    if (!Array.isArray(users) || !Array.isArray(customFields) || customFields.length > 1) {
        return outside("A profile is recorded only when the seed lists its users and at most one custom field.", "seed.customFields");
    }
    const expected = "/workspaces/" + workspace + (action === put ?
        "/users/" + target + "/custom-field/" + params.customFieldId + "/value" : "/member-profile/" + target);
    if (path !== expected && path !== "/api/v1" + expected) return outside("The request path differs from the recorded path.");
    const self = userId === target;
    if (!self && userId.toLowerCase() === target.toLowerCase()) {
        return outside("The caller ID and the path user ID differ only in letter case.", "path.userId");
    }
    const actor = rosterAssignment(users, userId, workspace);
    if (!actor || actor.role !== role) return outside("The seed roster does not give the caller this role.", "seed.users");
    const assignment = rosterAssignment(users, target, workspace);
    if (!assignment?.named) return outside("The seed roster has no active, named member with the user ID of the path.", "path.userId");
    const user = users.find(row => row.id === target);
    if (user.userCustomFieldValues !== undefined ||
        (user.customFields != null && (!Array.isArray(user.customFields) || user.customFields.length))) {
        return outside("The recorded seed user has no custom field values of its own.", "seed.users");
    }
    const [field] = customFields;
    // The field list is a question to another module: its reason for no answer is not the reason here.
    if (customFields.length && (!field || field.entityType !== "USER" || !text(field.id) ||
        field.id === workspace || users.some(row => row?.id === field.id) ||
        explained(() => fieldRequest("listForWorkspace", { workspaceId: workspace }, { query: { "entity-type": "USER" } }, seed))[0]
            ?.list?.length !== 1)) {
        return outside("The one custom field of the seed is recorded only as a visible USER text field with an ID of its own.", "seed.customFields");
    }
    const saved = savedValues(memberProfiles, field, users, workspace);
    if (!saved) {
        return outside("The saved profile values are recorded only as one line of text for each roster member, for the custom field " +
            "of the seed.", "seed.memberProfiles");
    }
    const facts = { subject: self ? "self" : "other" };
    if (action === get) {
        if (body !== undefined) return outside("This request is recorded only without a body.", "body");
        if (!administers(role)) {
            if (field) return outside("Only an administrator has a recorded read when the seed has a custom field.", "role");
            if (!self && assignment.role !== "owner") {
                return outside("Roles other than an administrator have a recorded read only of their own profile or the owner's.", "path.userId");
            }
        }
        const name = self || !administers(role) || assignment.role === "member" ? user.name : undefined;
        return { facts, name, field, value: saved.get(target) };
    }
    if (!field) return outside("A profile write is recorded only with one custom field in the seed.", "seed.customFields");
    if (!self && assignment.role !== (role === "member" ? "owner" : "member")) {
        return outside("A write to the profile of another user is recorded only by a member on the owner's, and by other roles on a member's.",
            "path.userId");
    }
    // The helper gives its own reason.
    const value = change(action, params, body, field);
    if (value === undefined) return;
    if (value === saved.get(target)) {
        return outside("No recording writes the value that the profile has.", action === put ? "body.value" : "body.userCustomFields");
    }
    const populated = administers(role) ? action === patch : role === "member" || !self;
    if (saved.has(target) !== populated) {
        return outside("For this role and operation, the recorded profile " + (populated ? "has a saved value." : "has no saved value."),
            "seed.memberProfiles");
    }
    return { field, value, facts: { ...facts, fieldTarget: "USER", fieldType: "TXT",
        requiredCustomField: false, onlyAdminCanEdit: field.onlyAdminCanEdit } };
}

const days = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
export const workweek = days.slice(0, 5);

/** Seconds of an ISO duration such as PT8H or PT7H30M. */
export function isoSeconds(value) {
    const parts = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(value ?? "");
    return parts ? Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0) : undefined;
}

/**
 * The seconds a day and the days that a person works: what the own profile says, and `unset` for a part that it leaves out. The value of
 * `unset` belongs to the caller, because Clockify has two: the attendance report takes the capacity of the workspace, 8 hours
 * (report-surface-people.json), and the scheduling totals of the same workspace take 7. An unreadable time gives a reason as text.
 */
export function workingTime(userId, { memberProfiles }, unset) {
    const own = find(memberProfiles, userId), seconds = isoSeconds(own?.workCapacity ?? unset.workCapacity);
    const named = own?.workingDays ?? unset.workingDays ?? workweek;
    return seconds !== undefined && Array.isArray(named) ? { seconds, days: named } :
        refused("A work schedule needs workCapacity such as PT8H and a list of workingDays.", "seed.memberProfiles");
}

/** Whether these are the days from Monday to Friday, in any order. */
export const isWorkweek = named => Array.isArray(named) && named.length === workweek.length && workweek.every(name => named.includes(name));
/**
 * Where the twin reads that a person works on other days than Monday to Friday: in the own profile, else in the workspace. Undefined for a person who
 * works on these. The days without work count in time off, in assignments and in automatic time entries, and each recorded one of them belongs to a
 * person from Monday to Friday.
 */
export function otherDays(userId, { state, workspace }) {
    const own = find(state.memberProfiles, userId)?.workingDays;
    return isWorkweek(own ?? workspace.workspaceSettings.workingDays ?? workweek) ? undefined : own ? "seed.memberProfiles" : "settings.workingDays";
}
/** Whether a person works from Monday to Friday, or undefined with the reason. */
export function onWeekdays(userId, ctx, what) {
    const other = otherDays(userId, ctx);
    return other === undefined || outside(what + " recorded only for a person who works from Monday to Friday.", other);
}

const schedule = {
    weekStart: value => days.includes(value) || outside("The first day of the week is recorded only as the name of a day.", "body.weekStart", days),
    workCapacity: value => /^PT\d+H$/.test(value) || outside("The capacity of a day is recorded only in whole hours, such as PT8H.", "body.workCapacity"),
    workingDays: value => (Array.isArray(value) && value.length > 0 && value.every(day => days.includes(day))) ||
        outside("The working days are recorded only as a list of names of days.", "body.workingDays"),
};

/**
 * Whether neither the seed nor a change says what a part of the own schedule is. The profile then shows what a person without own values has. That is a
 * guess, because recorded people have WEDNESDAY, MONDAY and null there (live-member-profiles.json rows 1 to 4), so the reply has the label "inferred".
 */
const undescribed = own => Object.keys(schedule).some(part => own?.[part] === undefined);

/**
 * One field of a person, with the whole field in it (live-member-profiles.json row 1). Without an own value, the person has the default of
 * the workspace, and Clockify names the workspace as its source (reads-sweep-nulls.json row 17). No recording shows the source of an own value.
 */
const personField = (field, userId, own) => ({ customFieldId: field.id, userId,
    ...(own ? { value: own.value } : { value: field.workspaceDefaultValue ?? null, sourceType: "WORKSPACE" }),
    name: field.name, type: field.type, customField: field });

/** The value of a person for each field of the kind USER. */
function personFields(userId, state) {
    const { customFieldId, value } = find(state.memberProfiles, userId) ?? {};
    return state.customFields.filter(field => field.entityType === "USER").map(field => personField(field, userId, field.id === customFieldId && { value }));
}

/**
 * The same values in the form of a list of people, for every role, also of a field that is hidden or inactive (live-user-field-defaults.json rows 15,
 * 21 and 26, live-roles.json rows 8 to 15). Clockify gives the fields of a person in an order that changes with each request.
 */
export const listedFields = (userId, state) => personFields(userId, state)
    .map(({ customFieldId, value, name, type }) => ({ customFieldId, userId, value, customFieldName: name, customFieldType: type }));

/** The whole profile (reads-r13-admin.json row 0, reads-role-owner-nulls.json row 17). */
function profile(user, state) {
    const { weekStart = null, workCapacity = null, workingDays = workweek } = find(state.memberProfiles, user.id) ?? {};
    return { name: user.name ?? "", email: user.email ?? "", weekStart, workCapacity, workingDays, workspaceNumber: 1, imageUrl: user.profilePicture ?? "",
        hasPassword: false, hasPendingApprovalRequest: state.approvals.some(row => row.owner?.userId === user.id && row.status?.state === "PENDING"),
        userCustomFieldValues: personFields(user.id, state) };
}

/**
 * An administrator reads and changes a whole profile, and Clockify keeps each field that a change leaves out (clears-admin.json rows 41 to 52).
 * It refuses the change of another role before it reads the body (clears-roles-<role>.json, reads-effect-e3-<role>.json row 13), and each
 * read of a member and a team manager, also of the own profile and of an unknown person (live-member-profiles.json rows 11 to 20). A team
 * manager who also manages a project comes here as a team manager and reads what `shown`, the recorded decision, admits.
 * Undefined without a reason leaves the request to the recorded decisions.
 */
export function profileAnswer(action, { params, query, body }, ctx) {
    const { state, role, shown, workspace } = ctx;
    if (!administers(role)) return action === patch || (role !== "project_manager" && shown !== 200) ? denied : undefined;
    const user = find(state.users, params.userId);
    if (!user && action === get && onlyQuery(query)) {
        // live-member-profiles.json rows 5, 10 and 21.
        const malformed = malformedId(params.userId, "path.userId");
        return malformed ? refusedId(malformed) : refusal(400, 501, "User doesn't belong to Workspace");
    }
    // write-errors-people.json rows 55 and 56. Whether this check comes before the checks of the body is not recorded.
    if (!user && action === patch && objectId(params.userId) && !Object.keys(body).length) {
        return refusal(400, 501, "User doesn't belong to Workspace");
    }
    if (!user || user.status !== "ACTIVE" || !onlyQuery(query)) return;
    // The profile of a deactivated person is read as any other (report-surface-people.json rows 2 and 5).
    if (!(action === get ? ["ACTIVE", "INACTIVE"] : ["ACTIVE"]).includes(membershipState(user.id, ctx))) {
        return outside(`No recording ${action === get ? "reads" : "changes"} the profile of a person who is not active in the workspace.`, "path.userId");
    }
    if (!(body?.workingDays ?? find(state.memberProfiles, user.id)?.workingDays) && !isWorkweek(workspace.workspaceSettings.workingDays ?? workweek)) {
        return outside("No recording reads the profile of a person without own working days in a workspace that works on other days than Monday to Friday.", "settings.workingDays");
    }
    if (action === get) return { ...success(200, "reads-r13-admin.json#/rows/0", profile(user, state)), inferred: undescribed(find(state.memberProfiles, user.id)) };
    const unknown = Object.keys(body).find(key => !Object.hasOwn(schedule, key) && key !== "userCustomFields");
    if (unknown) return outside("No recording changes a profile with " + unknown + ".", "body." + unknown);
    for (const [key, valid] of Object.entries(schedule)) if (body[key] !== undefined && valid(body[key]) !== true) return;
    const { userCustomFields, ...changes } = body, saved = find(state.memberProfiles, user.id);
    if (userCustomFields !== undefined) {
        const field = state.customFields.find(({ id, entityType }) => entityType === "USER" && id === userCustomFields?.[0]?.customFieldId);
        if (field?.type !== "TXT" || field.required) return outside("A profile write is recorded only for a USER text field of the workspace that is not required.", "body.userCustomFields");
        const value = change(patch, params, { userCustomFields }, field);
        if (value === undefined) return;
        if (saved?.customFieldId !== undefined && saved.customFieldId !== field.id) {
            return outside("The twin keeps one custom field value for each member.", "body.userCustomFields");
        }
        Object.assign(changes, { customFieldId: field.id, value });
    }
    return { ...success(200, "reads-r13-admin.json#/rows/1", () => {
        if (saved) Object.assign(saved, changes);
        else state.memberProfiles.push({ id: user.id, ...changes });
        return profile(user, state);
    }), inferred: undescribed({ ...saved, ...changes }) };
}

export function profileFacts(action, params, request, ctx) {
    return control(action, params, request, ctx)?.facts;
}

/**
 * The value that one person has for a field of the workspace (reads-effect-e1-admin.json rows 63 and 64). An administrator writes it, also the value
 * that is there (repeats-projects.json rows 73 and 75), and a body without a value clears it (clears-admin.json rows 37 to 40, with a dropdown field).
 * Clockify refuses each other role before it reads the body, also for the own value (effects-w-e1.json rows 188 to 190, 192 and 193).
 */
export function fieldValueAnswer(action, { params, query, body }, ctx) {
    const { state, role } = ctx;
    if (!administers(role)) return denied;
    if (!onlyQuery(query)) return;
    const user = find(state.users, params.userId), field = find(state.customFields, params.customFieldId), { value = null } = body;
    if (user?.status !== "ACTIVE" || membershipState(params.userId, ctx) !== "ACTIVE") return outside("No recording writes a field of a person who is not active in the workspace.", "path.userId");
    if (field?.entityType !== "USER" || !["TXT", "DROPDOWN_SINGLE"].includes(field.type) || field.status !== "VISIBLE" || field.required) {
        return outside("The value of a person is recorded only for a visible field of the kind USER with the type TXT or DROPDOWN_SINGLE that is not required.", "path.customFieldId");
    }
    if (!only(body, ["value"])) return unaccepted("body", body, ["value"]);
    if (value !== null && (field.type === "TXT" ? !text(value) : !field.allowedValues?.includes(value))) {
        return outside("The value is recorded only as " + (field.type === "TXT" ? "one line of text with no space at either end" : "a choice of the field") + ", or absent.", "body.value");
    }
    const saved = find(state.memberProfiles, user.id);
    if (saved?.customFieldId !== undefined && saved.customFieldId !== field.id) return outside("The twin keeps one custom field value for each member.", "seed.memberProfiles");
    return success(201, "reads-effect-e1-admin.json#/rows/63", () => {
        const own = { customFieldId: field.id, value };
        if (saved) Object.assign(saved, own);
        else (state.memberProfiles ??= []).push({ id: user.id, ...own });
        return { ...own, userId: user.id, customFieldName: field.name, customFieldType: field.type };
    });
}

export function memberProfile(action, params, request, ctx) {
    const { role, state } = ctx;
    const result = control(action, params, request, { ...ctx, seed: state });
    if (!result) return;
    const { field, value, name } = result;
    const { userId } = params;
    const item = field && { customFieldId: field.id, userId, ...(value !== undefined && { value }) };
    if (action === get) {
        if (role === "project_manager") return { name };
        if (!administers(role)) return outside("The twin holds this read only for an administrator or a project manager.", "role");
        if (field) return { userCustomFieldValues: [item] };
        return { ...(name !== undefined && { name }), userCustomFieldValues: [] };
    }
    if (!administers(role)) return outside("The twin holds this write only for an administrator.", "role");
    return () => {
        const profiles = state.memberProfiles ??= [];
        const saved = profiles.find(row => row.id === userId);
        if (saved) saved.value = value;
        else profiles.push({ id: userId, customFieldId: field.id, value });
        return action === put ? item : { userCustomFieldValues: [item] };
    };
}
