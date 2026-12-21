import { isDeepStrictEqual } from "node:util";

const entryTypes = new Set(["TXT", "NUMBER", "LINK", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE", "CHECKBOX"]);
const text = value => typeof value === "string" && Boolean(value.trim()) && value !== "redacted";
const only = (row, names) => row && typeof row === "object" && !Array.isArray(row) &&
    Object.keys(row).every(key => names.includes(key));
const dropdown = type => type === "DROPDOWN_SINGLE" || type === "DROPDOWN_MULTIPLE";
const choices = list => Array.isArray(list) && list.length === 2 && text(list[0]) && text(list[1]) &&
    list[0].trim().toLowerCase() !== list[1].trim().toLowerCase();
const visible = "VISIBLE";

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
    if (!only(body, keys) || !text(body.name) || typeof body.required !== "boolean") return;
    const candidate = create ? body : field;
    const facts = fieldFacts(candidate);
    if (candidate.entityType === "USER") {
        if (create && body.status === visible && body.type === "TXT" && !body.required &&
            typeof body.onlyAdminCanEdit === "boolean" && body.allowedValues === undefined) {
            return extra(verb, { ...facts, onlyAdminCanEdit: body.onlyAdminCanEdit }, candidate, "profile");
        }
        return;
    }
    if (candidate.entityType !== "TIMEENTRY") return;
    if (!create && (candidate.status !== visible || body.type !== candidate.type || candidate.projectDefaultValues?.length)) return;
    if (body.type === "TXT" && body.required === false && body.onlyAdminCanEdit === undefined &&
        body.allowedValues === undefined && (create || (!field.required && field.name !== body.name))) {
        if (body.status === visible) return { entity: facts };
        if (create && body.status === "INACTIVE") return extra(verb, facts, candidate, "scoped");
        return;
    }
    if (!configured(body, field, recording) || (create ? !body.required :
        body.name !== field.name || body.required === field.required)) return;
    return { ...extra(verb, { ...facts, requiredCustomField: body.required }, candidate, "toggle"), needsKioskOff: true };
}

function listing(verb, query, field, project, linked) {
    const local = verb === "listForProject";
    if (!only(query, ["name", "status", "entity-type", "page", "page-size"]) ||
        (query.page !== undefined && query.page !== "1") ||
        (query["page-size"] !== undefined && !["50", "200"].includes(query["page-size"])) ||
        (query.name !== undefined && (local || !text(query.name))) ||
        (query.status !== undefined && ![visible, "INACTIVE"].includes(query.status))) return;
    const type = query["entity-type"];
    if (type !== undefined && (local ? type !== "TIMEENTRY" : !["TIMEENTRY", "USER"].includes(type))) return;
    if (!field) return { entity: project ?? {}, list: [] };
    if (local && (field.entityType !== "TIMEENTRY" || project.visibility !== "public" || project.archived)) return;
    if (local && linked && query.status === "INACTIVE") return;
    const shown = !local || field.status === visible || linked;
    const status = local && linked ? visible : field.status;
    const matches = shown && (!type || type === field.entityType) && (!query.status || status === query.status);
    if (matches && query.name && !field.name.includes(query.name) &&
        field.name.toLowerCase().includes(query.name.toLowerCase())) return;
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
        if (body !== undefined || !only(query, ["name", "page", "page-size"]) || (query.page !== undefined && query.page !== "1") ||
            (query["page-size"] !== undefined && !["50", "200"].includes(query["page-size"])) ||
            (query.name !== undefined && !text(query.name))) return;
        const parts = fields.map(item => {
            if (!partial(item)) return fieldRequest(verb, params, { query }, { ...seed, customFields: [item] }, project, recording);
            if (query.name && !item.name.includes(query.name) && item.name.toLowerCase().includes(query.name.toLowerCase())) return;
            return { list: !query.name || item.name.includes(query.name) ? [item] : [] };
        });
        return parts.every(Boolean) ? { entity: {}, list: parts.flatMap(part => part.list) } : undefined;
    }
    if (fields.length > 1 || (field && !definition(field, params.workspaceId))) return;
    const local = verb.endsWith("Project");
    if (local && !project) return;
    const link = field?.projectDefaultValues?.[0];
    if (local && link && link.projectId !== params.projectId) return;
    if (link && !seed.projects?.some(row => row.id === link.projectId && row.public === true && row.archived === false)) return;
    if (verb.startsWith("list")) return body === undefined ? listing(verb, query, field, project, Boolean(link)) : undefined;
    if (!only(query, [])) return;
    if (verb === "createForWorkspace" ? fields.length !== 0 : !field || params.customFieldId !== field.id) return;
    if (seed.entries?.some(entry => entry.timeInterval?.end === null ||
        (field && entry.customFieldValues != null && (!Array.isArray(entry.customFieldValues) ||
            entry.customFieldValues.some(item => item?.customFieldId === field.id))))) return;
    if (!local) {
        if (verb === "deleteForWorkspace") {
            if (body !== undefined) return;
            if (original(field) && !link) return { entity: fieldFacts(field) };
            return extra(verb, fieldFacts(field), field, link ? "assigned" : "workspace");
        }
        return writeWorkspace(verb, body, field, recording);
    }
    if (field.entityType !== "TIMEENTRY" || field.type !== "TXT" || field.required ||
        project.visibility !== "public" || project.archived) return;
    const entity = { ...project, ...fieldFacts(field) };
    if (verb === "removeFromProject") {
        if (body !== undefined || (field.status === "INACTIVE" && !link)) return;
        return { entity: { ...entity, fieldStatus: field.status, ...(link && { fieldOverride: true }) } };
    }
    if (verb !== "updateForProject" || link || !only(body, ["status", "defaultValue"]) || body.status !== visible) return;
    if (body.defaultValue !== undefined) {
        if (!text(body.defaultValue)) return;
        entity.fieldOverride = true;
    }
    if (original(field)) return { entity };
    if (entity.fieldOverride) return extra(verb, entity, field, "assign");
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
        if (removed.entityType === "USER") {
            ctx.state.memberProfiles = ctx.state.memberProfiles.filter(value => value.customFieldId !== removed.id);
        }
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
