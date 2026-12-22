import { isDeepStrictEqual } from "node:util";
import { outside, unaccepted } from "./emulator-values.mjs";

const entryTypes = new Set(["TXT", "NUMBER", "LINK", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE", "CHECKBOX"]);
const text = value => typeof value === "string" && Boolean(value.trim()) && value !== "redacted";
const only = (row, names) => row && typeof row === "object" && !Array.isArray(row) &&
    Object.keys(row).every(key => names.includes(key));
const dropdown = type => type === "DROPDOWN_SINGLE" || type === "DROPDOWN_MULTIPLE";
const choices = list => Array.isArray(list) && list.length === 2 && text(list[0]) && text(list[1]) &&
    list[0].trim().toLowerCase() !== list[1].trim().toLowerCase();
const visible = "VISIBLE";
const table = "seed.customFields";
const noBody = () => outside("This request is recorded only without a body.", "body");
const pageOne = () => outside("The list is recorded only with page 1.", "query.page");
const pageSizes = () => outside("The list is recorded only with page-size 50 or 200.", "query.page-size");
const nameText = () => outside("The name filter is recorded only as non-empty text.", "query.name");
const anyCase = () => outside("No recording shows if the name filter matches a name in another letter case.", "query.name");
const onProject = "A field is recorded on a project only as an optional TIMEENTRY text field, on a public, active project.";
function definition(field, workspaceId) {
    if (!text(field.id) || !text(field.name) || field.workspaceId !== workspaceId ||
        !entryTypes.has(field.type) || typeof field.required !== "boolean" ||
        (field.onlyAdminCanEdit !== undefined && typeof field.onlyAdminCanEdit !== "boolean") ||
        field.description || field.placeholder || field.defaultValue != null ||
        (field.workspaceDefaultValue != null && !(field.type === "CHECKBOX" && field.required === false &&
            field.workspaceDefaultValue === false))) return false;
    if (["userIds", "userGroupIds", "projectIds", "memberships"].some(key =>
        field[key] != null && (!Array.isArray(field[key]) || field[key].length))) return false;
    if (field.allowedValues != null && (dropdown(field.type) ? !choices(field.allowedValues) :
        !Array.isArray(field.allowedValues) || field.allowedValues.length)) return false;
    const assignments = field.projectDefaultValues ?? [];
    if (!Array.isArray(assignments) || assignments.length > 1) return false;
    if (field.entityType === "USER") return field.type === "TXT" && field.status === visible &&
        !field.required && !assignments.length && typeof field.onlyAdminCanEdit === "boolean";
    if (field.entityType !== "TIMEENTRY" || field.onlyAdminCanEdit) return false;
    if (![visible, "INACTIVE"].includes(field.status)) return false;
    if ((field.status === "INACTIVE" || assignments.length) && (field.type !== "TXT" || field.required)) return false;
    return !assignments.length || (text(assignments[0]?.projectId) && assignments[0].status === visible &&
        text(assignments[0].value));
}

const fieldFacts = field => ({ fieldTarget: field.entityType, fieldType: field.type, requiredCustomField: field.required });
const original = field => field.entityType === "TIMEENTRY" && field.type === "TXT" &&
    !field.required && field.status === visible;

function extra(verb, entity, field, mode) {
    return { entity, shape: [verb, field.entityType, field.type, field.status,
        field.required, Boolean(field.onlyAdminCanEdit), mode].join("/") };
}

function configured(body, field, recording) {
    if (body.onlyAdminCanEdit !== false || body.status !== visible || !entryTypes.has(body.type)) return false;
    if (!dropdown(body.type)) return body.allowedValues === undefined;
    if (recording && body.allowedValues === undefined && field?.allowedValues === undefined) return true;
    return choices(body.allowedValues) && (!field || isDeepStrictEqual(field.allowedValues, body.allowedValues));
}

function writeWorkspace(verb, body, field, recording) {
    const create = verb === "createForWorkspace";
    const keys = ["type", "name", "required", "status", "onlyAdminCanEdit", "allowedValues"];
    if (create) keys.push("entityType");
    if (!only(body, keys)) return unaccepted("body", body, keys);
    if (!text(body.name)) return outside("The field name is recorded only as non-empty text.", "body.name");
    if (typeof body.required !== "boolean") return outside("The write is recorded only with required true or false.", "body.required");
    const candidate = create ? body : field;
    const facts = fieldFacts(candidate);
    if (candidate.entityType === "USER") {
        if (create && body.status === visible && body.type === "TXT" && !body.required &&
            typeof body.onlyAdminCanEdit === "boolean" && body.allowedValues === undefined) {
            return extra(verb, { ...facts, onlyAdminCanEdit: body.onlyAdminCanEdit }, candidate, "profile");
        }
        return outside("A USER field is recorded only in a creation: a visible, optional text field with onlyAdminCanEdit true or false.",
            create ? "body" : table);
    }
    if (candidate.entityType !== "TIMEENTRY") {
        return outside("Only fields with entityType TIMEENTRY or USER are recorded.", create ? "body.entityType" : table);
    }
    if (!create) {
        const steady = "An update is recorded only on a visible field that no project has assigned.";
        if (candidate.status !== visible) return outside(steady, table);
        if (body.type !== candidate.type) return outside("No recording changes the type of a field.", "body.type");
        if (candidate.projectDefaultValues?.length) return outside(steady, table);
    }
    if (body.type === "TXT" && body.required === false && body.onlyAdminCanEdit === undefined &&
        body.allowedValues === undefined && (create || (!field.required && field.name !== body.name))) {
        if (body.status === visible) return { entity: facts };
        if (create && body.status === "INACTIVE") return extra(verb, facts, candidate, "scoped");
        return outside("The status is recorded only as VISIBLE, or as INACTIVE in a creation.", "body.status");
    }
    if (!configured(body, field, recording)) {
        return outside("A write that is not plain optional text is recorded only with onlyAdminCanEdit false, status VISIBLE and " +
            "a recorded type. Only a dropdown has allowedValues: two different ones.", "body");
    }
    if (create ? !body.required : body.name !== field.name || body.required === field.required) {
        return create ? outside("A creation that is not plain optional text is recorded only with required true.", "body.required") :
            outside("An update that is no rename of optional text is recorded only as a change of required alone.", "body");
    }
    return { ...extra(verb, { ...facts, requiredCustomField: body.required }, candidate, "toggle"), needsKioskOff: true };
}

function listing(verb, query, field, project, linked) {
    const local = verb === "listForProject";
    const keys = ["name", "status", "entity-type", "page", "page-size"];
    if (!only(query, keys)) return unaccepted("query", query, keys);
    if (query.page !== undefined && query.page !== "1") return pageOne();
    if (query["page-size"] !== undefined && !["50", "200"].includes(query["page-size"])) return pageSizes();
    if (query.name !== undefined) {
        if (local) return outside("No recording filters the field list of a project by name.", "query.name");
        if (!text(query.name)) return nameText();
    }
    if (query.status !== undefined && ![visible, "INACTIVE"].includes(query.status)) {
        return outside("The status filter is recorded only as VISIBLE or INACTIVE.", "query.status");
    }
    const type = query["entity-type"];
    if (type !== undefined && (local ? type !== "TIMEENTRY" : !["TIMEENTRY", "USER"].includes(type))) {
        return outside("The entity-type filter is recorded only as TIMEENTRY" + (local ? "." : " or USER."), "query.entity-type");
    }
    if (!field) return { entity: project ?? {}, list: [] };
    if (local) {
        if (field.entityType !== "TIMEENTRY") return outside(onProject, table);
        if (project.visibility !== "public" || project.archived) return outside(onProject, "seed.projects");
        if (linked && query.status === "INACTIVE") {
            return outside("No recording filters by INACTIVE the list of a project that has the field assigned.", "query.status");
        }
    }
    const shown = !local || field.status === visible || linked;
    const status = local && linked ? visible : field.status;
    const matches = shown && (!type || type === field.entityType) && (!query.status || status === query.status);
    if (matches && query.name && !field.name.includes(query.name) &&
        field.name.toLowerCase().includes(query.name.toLowerCase())) return anyCase();
    const list = matches && (!query.name || field.name.includes(query.name)) ? [field] : [];
    if (!local) return { entity: {}, list };
    const entity = { ...project, ...fieldFacts(field) };
    if (original(field) && !linked) return { entity, list };
    return { ...extra(verb, entity, field, linked ? "assigned" : "workspace"), list };
}

/**
 * Uses only the submitted wire input and earlier state. The caller resolves
 * project membership separately from this shared workspace definition.
 */
export function fieldRequest(verb, params, { query = {}, body }, seed, project, recording = false) {
    const fields = seed.customFields ?? [];
    const [field] = fields;
    // A workspace list of several fields lists each the way a list of that one field does, or abstains if any would.
    // A field created without entityType or status keeps them unknown (no recording shows Clockify's defaults); a list
    // that filters on neither shows it by name alone, as the recorded unfiltered and name-searched lists did.
    const partial = item => !definition(item, params.workspaceId) && text(item.id) && text(item.name) &&
        item.workspaceId === params.workspaceId && item.entityType === undefined && item.status === undefined;
    if (verb === "listForWorkspace" && (fields.length > 1 || (field && partial(field)))) {
        const keys = ["name", "page", "page-size"];
        if (body !== undefined) return noBody();
        if (!only(query, keys)) {
            return unaccepted("query", query, keys,
                "A list of several fields, or of a field with no entityType and no status, is recorded only with these filters.");
        }
        if (query.page !== undefined && query.page !== "1") return pageOne();
        if (query["page-size"] !== undefined && !["50", "200"].includes(query["page-size"])) return pageSizes();
        if (query.name !== undefined && !text(query.name)) return nameText();
        const parts = fields.map(item => {
            if (!partial(item)) return fieldRequest(verb, params, { query }, { ...seed, customFields: [item] }, project, recording);
            if (query.name && !item.name.includes(query.name) && item.name.toLowerCase().includes(query.name.toLowerCase())) return anyCase();
            return { list: !query.name || item.name.includes(query.name) ? [item] : [] };
        });
        // The part that gave no answer gave the reason.
        return parts.every(Boolean) ? { entity: {}, list: parts.flatMap(part => part.list) } : undefined;
    }
    if (fields.length > 1) return outside("This request is recorded only with at most one custom field in the seed.", table);
    if (field && !definition(field, params.workspaceId)) {
        return outside("The seed custom field has a type, status, default value or restriction that no recorded field has.", table);
    }
    const local = verb.endsWith("Project");
    if (local && !project) {
        return outside("The project of the path is absent from the seed, or it is outside the recorded projects.", "path.projectId");
    }
    const link = field?.projectDefaultValues?.[0];
    if (local && link && link.projectId !== params.projectId) {
        return outside("The seed field is assigned to another project. No recording shows it on this one.", table);
    }
    if (link && !seed.projects?.some(row => row.id === link.projectId && row.public === true && row.archived === false)) {
        return outside("The project that the seed field is assigned to is recorded only as public and active.", "seed.projects");
    }
    if (verb.startsWith("list")) return body === undefined ? listing(verb, query, field, project, Boolean(link)) : noBody();
    if (!only(query, [])) return unaccepted("query", query, []);
    if (verb === "createForWorkspace" ? fields.length !== 0 : !field || params.customFieldId !== field.id) {
        return verb === "createForWorkspace" ? outside("A creation is recorded only in a workspace with no custom field.", table) :
            outside("The seed has no custom field with the ID of the path.", "path.customFieldId");
    }
    if (seed.entries?.some(entry => entry.timeInterval?.end === null)) {
        return outside("A field write is recorded only when no seed entry runs.", "seed.entries");
    }
    if (!local) {
        if (verb === "deleteForWorkspace") {
            if (body !== undefined) return noBody();
            if (original(field) && !link) return { entity: fieldFacts(field) };
            return extra(verb, fieldFacts(field), field, link ? "assigned" : "workspace");
        }
        return writeWorkspace(verb, body, field, recording);
    }
    if (field.entityType !== "TIMEENTRY" || field.type !== "TXT" || field.required) return outside(onProject, table);
    if (project.visibility !== "public" || project.archived) return outside(onProject, "seed.projects");
    const entity = { ...project, ...fieldFacts(field) };
    if (verb === "removeFromProject") {
        if (body !== undefined) return noBody();
        if (field.status === "INACTIVE" && !link) {
            return outside("No recording removes an inactive field that the project does not have assigned.", table);
        }
        return { entity: { ...entity, fieldStatus: field.status, ...(link && { fieldOverride: true }) } };
    }
    if (verb !== "updateForProject") return outside("The twin holds no recorded case for this operation.");
    if (link) return outside("No recording changes a field that a project has assigned.", table);
    const keys = ["status", "defaultValue"];
    if (!only(body, keys)) return unaccepted("body", body, keys);
    if (body.status !== visible) return outside("The change on a project is recorded only with status VISIBLE.", "body.status");
    if (body.defaultValue !== undefined) {
        if (!text(body.defaultValue)) return outside("The default value is recorded only as non-empty text.", "body.defaultValue");
        entity.fieldOverride = true;
    }
    if (original(field)) return { entity };
    if (entity.fieldOverride) return extra(verb, entity, field, "assign");
    return outside("An inactive field is recorded on a project only with a default value.", "body.defaultValue");
}

/**
 * The recorder strips defaults. Retain a known earlier assignment across
 * narrow projections, and apply only the successful patch's supplied value.
 */
export function fieldDefaults(verb, params, body, field, prior) {
    if (verb === "removeFromProject") return { projectDefaultValues: [] };
    if (verb === "updateForProject" && body?.status === visible && text(body.defaultValue)) {
        return { projectDefaultValues: [{ projectId: params.projectId, status: visible, value: body.defaultValue }] };
    }
    if (field.type === "CHECKBOX") {
        if (verb === "createForWorkspace" && field.required === false && body?.required === true) {
            return { workspaceDefaultValue: false };
        }
        if (verb === "updateForWorkspace" && field.required === body?.required && prior?.required === !field.required) {
            return { workspaceDefaultValue: null };
        }
        if (prior?.required === field.required && prior?.workspaceDefaultValue !== undefined) {
            return { workspaceDefaultValue: prior.workspaceDefaultValue };
        }
    }
    if (prior?.projectDefaultValues) return { projectDefaultValues: prior.projectDefaultValues };
    return {};
}

/**
 * Keep mutations inside the closure returned to the caller. A quota refusal
 * must leave both the workspace and its next synthetic ID untouched.
 */
export function prepareField(verb, params, request, ctx, entity) {
    if (verb.startsWith("list")) return fieldRequest(verb, params, request, ctx.state, entity)?.list;
    const { body } = request;
    const fields = ctx.state.customFields;
    if (verb === "deleteForWorkspace") return () => {
        const removed = fields.pop();
        // An entry keeps the values of a field that is only inactive, and loses those of a deleted one
        // (entry-rules-2026-12-22.json, field.inactive.read and field.deleted.read).
        ctx.state.entries = ctx.state.entries.map(entry => entry.customFieldValues?.some(value => value?.customFieldId === removed.id) ?
            { ...entry, customFieldValues: entry.customFieldValues.filter(value => value?.customFieldId !== removed.id) } : entry);
        // A profile loses the value of the deleted field and keeps the person's working week.
        if (removed.entityType === "USER") ctx.state.memberProfiles = ctx.state.memberProfiles.flatMap(profile => {
            if (profile.customFieldId !== removed.id) return [profile];
            const { customFieldId, value, ...rest } = profile;
            return Object.keys(rest).length > 1 ? [rest] : [];
        });
        return null;
    };
    if (verb === "createForWorkspace") return () => {
        const field = { ...body, id: ctx.nextId(), workspaceId: ctx.workspaceId,
            description: null, onlyAdminCanEdit: body.onlyAdminCanEdit ?? false, required: false };
        Object.assign(field, fieldDefaults(verb, params, body, field));
        fields.push(field);
        return field;
    };
    if (verb === "updateForWorkspace") {
        const updated = { ...fields[0], ...body };
        return () => Object.assign(fields[0], updated, fieldDefaults(verb, params, body, updated, fields[0]));
    }
    if (verb === "updateForProject" || verb === "removeFromProject") {
        return () => Object.assign(fields[0], fieldDefaults(verb, params, body, fields[0]));
    }
}
