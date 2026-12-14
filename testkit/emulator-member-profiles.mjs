import { rosterAssignment } from "./emulator-controls.mjs";
import { fieldRequest } from "./emulator-fields.mjs";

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
        if (params.customFieldId === field.id && only(body, ["value"]) && text(body.value)) return body.value;
        return;
    }
    if (!only(body, ["userCustomFields"]) || !Array.isArray(body.userCustomFields) || body.userCustomFields.length !== 1) return;
    const [item] = body.userCustomFields;
    if (only(item, ["customFieldId", "value"]) && item.customFieldId === field.id && text(item.value)) return item.value;
}

// Keep the saved field values separate from the roster. A projected users.list
// response does not establish profile contents and must not expose a later edit.
function savedValues(profiles, field, users, workspaceId) {
    if (!Array.isArray(profiles)) return;
    const saved = new Map();
    for (const row of profiles) {
        if (!field || !only(row, ["id", "workspaceId", "customFieldId", "value"]) ||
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
    if (!Object.hasOwn(methods, action) || method !== methods[action] || !only(query, []) ||
        ![workspace, userId, target].every(text) || (workspaceId !== undefined && workspace !== workspaceId) ||
        workspace === userId || workspace === target ||
        !Array.isArray(users) || !Array.isArray(customFields) || customFields.length > 1) return;
    const expected = "/workspaces/" + workspace + (action === put ?
        "/users/" + target + "/custom-field/" + params.customFieldId + "/value" : "/member-profile/" + target);
    if (path !== expected && path !== "/api/v1" + expected) return;
    const self = userId === target;
    if (!self && userId.toLowerCase() === target.toLowerCase()) return;
    const actor = rosterAssignment(users, userId, workspace);
    if (!actor || actor.role !== role) return;
    const assignment = rosterAssignment(users, target, workspace);
    if (!assignment?.named) return;
    const user = users.find(row => row.id === target);
    if (user.userCustomFieldValues !== undefined ||
        (user.customFields != null && (!Array.isArray(user.customFields) || user.customFields.length))) return;
    const [field] = customFields;
    // Reuse the same workspace definition checks as the disposable field
    // transport. No defaults, mandatory fields, multiple fields or assignments.
    if (customFields.length && (!field || field.entityType !== "USER" || !text(field.id) ||
        field.id === workspace || users.some(row => row?.id === field.id) ||
        fieldRequest("listForWorkspace", { workspaceId: workspace }, { query: { "entity-type": "USER" } }, seed)
            ?.list?.length !== 1)) return;
    const saved = savedValues(memberProfiles, field, users, workspace);
    if (!saved) return;
    const facts = { subject: self ? "self" : "other" };
    if (action === get) {
        // Only the owner's field readbacks cover a populated definition.
        // The other access probes targeted the caller or the verified owner.
        if (body !== undefined || (role !== "owner" && (field || (!self && assignment.role !== "owner")))) return;
        const name = self || role !== "owner" || assignment.role === "member" ? user.name : undefined;
        return { facts, name, field, value: saved.get(target) };
    }
    if (!field || (!self && assignment.role !== (role === "member" ? "owner" : "member"))) return;
    const value = change(action, params, body, field);
    if (value === undefined || value === saved.get(target)) return;
    // elevation-profile-field initializes with PUT, then replaces via PATCH.
    // The denied writes used the managers' empty own field or a saved value
    // on the member and owner. The probes did not repeat or clear a value.
    const populated = role === "owner" ? action === patch : role === "member" || !self;
    if (saved.has(target) !== populated) return;
    return { field, value, facts: { ...facts, fieldTarget: "USER", fieldType: "TXT",
        requiredCustomField: false, onlyAdminCanEdit: field.onlyAdminCanEdit } };
}

// The caller adds any scoped manager facts and asks the SDK for permission.
export function profileFacts(action, params, request, ctx) {
    return control(action, params, request, ctx)?.facts;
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
        if (role !== "owner") return;
        if (field) return { userCustomFieldValues: [item] };
        return { ...(name !== undefined && { name }), userCustomFieldValues: [] };
    }
    if (role !== "owner") return;
    // Admission and quota checks precede all writes. Keep the receipt detached
    // from state and never copy other attributes from a user or request.
    return () => {
        const profiles = state.memberProfiles ??= [];
        const saved = profiles.find(row => row.id === userId);
        if (saved) saved.value = value;
        else profiles.push({ id: userId, customFieldId: field.id, value });
        return action === put ? item : { userCustomFieldValues: [item] };
    };
}
