import { isDeepStrictEqual } from "node:util";
import { inputLimitRefusal } from "@apet97/clockify115-sdk/input-limits";
import { administers, holdsRole } from "./emulator-controls.mjs";
import { denied, refused, seesProject, unseenProject, unseenRepeat, unseenType } from "./emulator-entities.mjs";
import { find, outside, plain, unaccepted, unseen } from "./emulator-values.mjs";

const entryTypes = new Set(["TXT", "NUMBER", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE", "CHECKBOX", "LINK"]);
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

const statuses = ["INACTIVE", "VISIBLE", "INVISIBLE"], entities = ["TIMEENTRY", "USER"];
/**
 * How many USER fields may be visible at once (live-user-field-defaults.json row 13), and how many visible time-entry fields are recorded
 * (capabilities-spot-check-sweep-checks-20261216011056865.json rows 30 to 39). No readable recording shows the limit of these.
 */
const maxVisible = 10, recordedVisible = 4;
const fits = {
    NUMBER: value => typeof value === "number", CHECKBOX: value => typeof value === "boolean", DROPDOWN_MULTIPLE: Array.isArray,
};
const wrongChoice = (name, can, values, code) => refused(`You entered invalid value for field: [${name}]. This field can${can[0]} be empty and can${can[1]} be null. ` +
    `Make sure that every value representing: [${name}] must be from the following set: ${values.join(", ")}.`, code);
const upper = value => typeof value === "string" ? value.toUpperCase() : value;
const queried = value => [value ?? []].flat().filter(Boolean).map(upper);
const allowedOf = (field, value) => value == null || !dropdown(field.type) || [value].flat().every(item => field.allowedValues.includes(item));

/** A default value of the wrong type, or one that a dropdown does not offer. A seed may hold a dropdown without its options. */
function defaultRefusal(field, value) {
    if (value == null) return undefined;
    if (!(fits[field.type] ?? (item => typeof item === "string"))(value)) {
        return refused(`${field.name} custom field expects ${field.type === "NUMBER" ? field.type : field.type.toLowerCase()}`);
    }
    if (dropdown(field.type) && !Array.isArray(field.allowedValues)) {
        return unseen("The seeded dropdown field has no allowedValues, so the twin cannot tell which default values it offers.", table);
    }
    return allowedOf(field, value) ? undefined : refused(`You entered invalid default value, value must be in [${field.allowedValues.join(", ")}]`);
}

// The JSON types that a recorded write has for each key of its body. Null does what leaving the key out does (live-null-fields.json
// rows 101 to 123, live-empty-texts.json rows 151 to 160, live-user-field-defaults.json row 18).
const writeTypes = { name: ["string", "null"], type: ["string", "null"], allowedValues: ["strings", "null"], description: ["string", "null"],
    placeholder: ["string", "null"], onlyAdminCanEdit: ["boolean", "null"], status: ["string", "null"], entityType: ["string", "null"],
    required: ["boolean", "null"], workspaceDefaultValue: ["string", "strings", "number", "boolean", "null"] };
const updateTypes = { ...writeTypes, entityType: ["string"] };
const projectTypes = { status: ["string", "null"], defaultValue: ["string", "strings", "number", "boolean", "null"] };
// The lists that are recorded with a repeated parameter (directory-custom-fields.json row 40, directory-custom-field-use.json row 22).
const repeated = { listForWorkspace: ["entity-type", "status"] };

/** A null that no recording has: for this field, leaving the key out has an effect that the recorded fields do not show. */
function unseenNull(body, type, field, setting) {
    const requires = body.required === true && upper(body.status) === visible;
    const [key, , reason] = [
        ["allowedValues", dropdown(type), "No recording writes a dropdown field with allowedValues null."],
        ["workspaceDefaultValue", !field && type === "CHECKBOX", "No recording creates a checkbox field with workspaceDefaultValue null."],
        ["required", field?.required, "No recording updates a required field with required null."],
        ["onlyAdminCanEdit", field?.onlyAdminCanEdit, "No recording updates a field that only administrators can edit with onlyAdminCanEdit null."],
        ["onlyAdminCanEdit", field && requires, "No recording makes a field required with onlyAdminCanEdit null."],
        ["status", setting, "No recording sends status null for a field that has a setting on the project."],
    ].find(([name, open]) => open && body[name] === null) ?? [];
    return key && unseen(reason, "body." + key);
}

/** An update to a required field that no recording decides. */
function unseenRequired(body, field, settings) {
    if (body.required !== true || upper(body.status) !== visible) return undefined;
    if (settings.kioskEnabled !== false) return unseen("A field is recorded as required only with the kiosk off.", "settings.kioskEnabled");
    return field.entityType === "USER" && body.onlyAdminCanEdit !== false ?
        unseen("A USER field is recorded with required only when onlyAdminCanEdit is false.", "body.onlyAdminCanEdit") : undefined;
}

// The first recorded success of each operation. The request log cites it.
const success = (http, file, row) => ({ status: http, source: `spec/evidence/recordings/directory-custom-field${file}.json#/rows/${row}` });
const successes = {
    createForWorkspace: success(201, "s", 0), listForWorkspace: success(200, "s", 33), updateForWorkspace: success(200, "s", 113), deleteForWorkspace: success(204, "s", 133),
    listForProject: success(200, "s", 64), updateForProject: success(200, "s", 75), removeFromProject: success(200, "s", 106),
};

/**
 * Clockify's measured answer to a custom-field request, in the form of `entityAnswer`. Each check has its recorded place
 * (spec/evidence/recordings/directory-custom-fields.json, directory-custom-field-use.json, directory-custom-field-required.json).
 */
export function fieldAnswer({ action, params }, { query, body }, ctx) {
    const [resource, verb] = action.split(".");
    if (resource !== "customFields") return undefined;
    const { seed, role } = ctx;
    const create = verb === "createForWorkspace", update = verb === "updateForWorkspace", set = verb === "updateForProject", writes = create || update || set;
    const project = params.projectId && find(seed.projects, params.projectId), field = find(seed.customFields, params.customFieldId);
    if (writes && !plain(body)) return undefined;
    const types = set ? projectTypes : update ? updateTypes : writeTypes;
    const unmeasured = unseenRepeat(query, repeated[verb]) ?? (writes ? unseenType(body, types) : undefined);
    if (unmeasured) return unmeasured;
    const noProject = params.projectId && !project && refused("Project doesn't belong to Workspace");
    if (verb.startsWith("list")) {
        if (noProject) return noProject;
        if (project && !administers(role) && unseenProject(project, seed, ctx.userId)) {
            return unseen("No recording shows the fields of a private project to a manager who is not a member of it.", "seed.projects");
        }
        if ([query.status].flat().length > 1 || queried(query.status).some(value => !statuses.includes(value))) return wrongChoice("status", ["", ""], statuses);
        if (queried(query["entity-type"]).some(value => !entities.includes(value))) return wrongChoice("entityType", ["", ""], entities);
        return !project || administers(role) || project.public === true || seesProject(project, seed, ctx.userId) ? successes[verb] :
            refused(`You are not allowed to see the project with ID ${project.id}.`, 403, 403);
    }
    const type = upper(body?.type);
    if (create) {
        if (type == null) return refused('Cannot invoke "String.toUpperCase()" because "type" is null', 3002);
        if (!entryTypes.has(type)) return wrongChoice("type", ["'t", "'t"], [...entryTypes], 3002);
    }
    if (create || update) {
        if (!body.name) return refused("Name can't be empty");
        const limit = inputLimitRefusal(action, body);
        if (limit) return refused(limit.message, limit.code, limit.status);
    }
    if (!administers(role)) return denied;
    if (noProject) return noProject;
    if (!create && !field) return refused("Custom field doesn't belong to Workspace");
    const setting = set && field.projectDefaultValues?.some(row => row.projectId === project.id);
    const unseenWrite = (writes ? unseenNull(body, field?.type ?? type, field, setting) : undefined) ?? (update ? unseenRequired(body, field, ctx.settings) : undefined);
    if (unseenWrite) return unseenWrite;
    if (body?.status != null && !statuses.includes(upper(body.status))) return wrongChoice("status", ["'t", ""], statuses);
    if (create && body.entityType != null && !entities.includes(upper(body.entityType))) return wrongChoice("entityType", ["'t", ""], entities);
    // Only the fields of the same entity type count, and a visible field stays visible.
    const kind = upper(field?.entityType ?? body?.entityType) === "USER" ? "USER" : "TIMEENTRY";
    if ((create || update) && upper(body.status) === visible && field?.status !== visible) {
        const shown = seed.customFields.filter(row => row.entityType === kind && row.status === visible).length;
        if (kind === "USER" && shown >= maxVisible) return refused(`You reached the limit of ${maxVisible} visible custom fields.`, 4033);
        if (kind !== "USER" && shown >= recordedVisible) {
            return unseen(`No readable recording shows how many time-entry fields may be visible at once. ${recordedVisible} are recorded.`, "body.status");
        }
    }
    // A name is taken inside one entity type (row 14). An update to a name of the other entity type passes (row 121).
    const namesakes = create || (update && field.name !== body.name) ? seed.customFields.filter(row => row !== field && row.name === body.name) : [];
    const sameType = namesakes.some(row => row.entityType === (field?.entityType ?? upper(body.entityType) ?? "TIMEENTRY"));
    if (create && sameType) return refused(`Custom field with name '${body.name}' already exists`);
    if (create ? namesakes.length : sameType) {
        return unseen(create ? "No recording creates a field under a name that only a field of the other entity type holds." :
            "No recording renames a field to the name of another field of the same entity type.", "body.name");
    }
    if (set) return projectRefusal(field, body) ?? successes[verb];
    if (verb === "removeFromProject" && field.status === visible) return refused("Can't delete workspace visible custom field");
    if (create || update) return definitionRefusal({ ...body, type: update ? field.type : type }, field) ?? successes[verb];
    return successes[verb];
}

function projectRefusal(field, { status, defaultValue }) {
    const wanted = upper(status);
    if (wanted === "INACTIVE" && field.status === visible) return refused("Workspace default is ACTIVE/VISIBLE. Can't change custom field to INACTIVE");
    if (wanted === "INVISIBLE" && field.required && defaultValue == null) return refused("Set default value for the required field to set it as Invisible", 400);
    return defaultRefusal(field, defaultValue);
}

/** `current` is the stored field of an update, and undefined for a create. */
function definitionRefusal(body, current) {
    if (dropdown(body.type)) {
        const values = body.allowedValues;
        if (!Array.isArray(values) || !values.length) {
            return current || values ? refused("Invalid value for field allowedValues") : refused("Internal server error.", 500, 500);
        }
        const twice = values.find((value, index) => values.indexOf(value) !== index);
        if (twice !== undefined) return refused(`Option with name "${twice}" already exist.`);
    }
    if (current && body.required === true && upper(body.status) === visible) {
        if (current.entityType === "USER") return refused("Required custom fields not available for this entity type.");
        if (body.onlyAdminCanEdit === true && body.workspaceDefaultValue == null) return refused("Can\u2019t require this field. Either set its default value or allow everyone to edit it.");
        if (body.onlyAdminCanEdit == null) return refused("Internal server error.", 500, 500);
    }
    const refusal = defaultRefusal({ ...body, allowedValues: body.allowedValues ?? [] }, body.workspaceDefaultValue);
    // An update drops a default that the dropdown does not offer.
    return current && dropdown(body.type) && !allowedOf(body, body.workspaceDefaultValue) ? undefined : refusal;
}

/** The fields a list shows. A project's list ignores the name filter and holds the fields without a setting of that project first. */
function listedFields(rows, { query }, projectId, role) {
    const kinds = queried(query["entity-type"]), [status] = queried(query.status), name = [query.name].flat()[0]?.toLowerCase();
    const link = field => field.projectDefaultValues?.find(row => row.projectId === projectId);
    const state = field => link(field)?.status ?? field.status;
    if (rows.some(row => row.status === undefined) && (projectId || status || !administers(role))) {
        return outside("The twin filters on status only when each seeded field holds one.", table);
    }
    // A project manager was recorded only in a workspace without fields: whether it sees a hidden one is not measured.
    const hides = row => {
        if (projectId || administers(role) || row.status === visible) return false;
        return holdsRole(role, "project_manager") ? undefined : true;
    };
    const asked = rows.filter(row => (kinds.length ? kinds : ["TIMEENTRY"]).includes(row.entityType ?? "TIMEENTRY") &&
        (!name || projectId || row.name.toLowerCase().includes(name)) && (status ? state(row) === status : !projectId || state(row) !== "INACTIVE"));
    if (asked.some(row => hides(row) === undefined)) return outside("No recording shows the list of a workspace with a hidden field to a project manager.", "role");
    const shown = asked.filter(row => !hides(row));
    if (!projectId) return shown;
    return [...shown.filter(row => !link(row)), ...shown.filter(link).map(row => ({ ...row, projectDefaultValues: [link(row)] }))];
}

/** The list or the change behind a success of `fieldAnswer`. A quota refusal must leave the state and the next ID untouched. */
export function fieldResult(verb, params, request, ctx) {
    const { state, view, role, workspaceId, nextId } = ctx, { body } = request, fields = state.customFields;
    const field = find(fields, params.customFieldId), project = params.projectId && find(state.projects, params.projectId);
    if (verb.startsWith("list")) return listedFields(fields, request, params.projectId, role);
    if (verb === "deleteForWorkspace") return () => {
        view.write("customFields", field.id, null);
        // An entry keeps the values of a field that is only inactive, and loses those of a deleted one
        // (entry-rules-2026-12-22.json, field.inactive.read and field.deleted.read).
        state.entries = state.entries.map(entry => entry.customFieldValues?.some(value => value?.customFieldId === field.id) ?
            { ...entry, customFieldValues: entry.customFieldValues.filter(value => value?.customFieldId !== field.id) } : entry);
        // A profile loses the value of the deleted field and keeps the person's working week.
        state.memberProfiles = state.memberProfiles.flatMap(profile => {
            if (profile.customFieldId !== field.id) return [profile];
            const { customFieldId, value, ...rest } = profile;
            return Object.keys(rest).length > 1 ? [rest] : [];
        });
        return null;
    };
    if (params.projectId) {
        const settings = field.projectDefaultValues ?? [], current = settings.find(row => row.projectId === project.id);
        // A write without a status keeps the one that the setting has (clears-owner.json rows 114 to 119, reads-effect-e2-admin.json
        // rows 25 and 32). A new setting is then invisible, while the answer to the request shows null (live-fields.json rows 37 and 38,
        // for a visible, an invisible and an inactive field live-project-details.json rows 31 to 52).
        const status = upper(body?.status) ?? current?.status ?? null, removed = verb === "removeFromProject" || status === "INACTIVE";
        if (!removed && status === null && field.required === true) {
            return outside("No recording shows the status of a new project setting of a required field when the write names none.", "body.status");
        }
        // An inactive status, like a removal, leaves no setting on the project.
        const links = removed ? [] : [{ projectId: project.id, value: body?.defaultValue ?? null, status }];
        return () => {
            const kept = settings.filter(row => row !== current), stored = links.map(row => ({ ...row, status: status ?? "INVISIBLE" }));
            // A value for one project is no update of the field (live-change-order.json row 50).
            view.writeUnlisted("customFields", field.id, { ...field, projectDefaultValues: [...kept, ...stored] });
            return { ...field, projectDefaultValues: links };
        };
    }
    const type = field?.type ?? upper(body.type), status = upper(body.status) ?? "INACTIVE";
    const allowedValues = dropdown(type) ? body.allowedValues : [];
    const kept = value => allowedOf({ type, allowedValues }, value) ? value ?? null : null;
    const record = { ...field, workspaceId, name: body.name, description: body.description ?? null, type, placeholder: body.placeholder ?? null, allowedValues,
        workspaceDefaultValue: kept(body.workspaceDefaultValue) ?? (!field && type === "CHECKBOX" ? false : null),
        onlyAdminCanEdit: body.onlyAdminCanEdit ?? false, required: Boolean(field) && body.required === true && status === visible, status,
        entityType: field?.entityType ?? upper(body.entityType) ?? "TIMEENTRY", projectDefaultValues: field?.projectDefaultValues ?? [] };
    return () => {
        record.id ??= nextId();
        view.write("customFields", record.id, record);
        // The answer hides a project value that the dropdown no longer offers. The stored value stays.
        return { ...record, projectDefaultValues: record.projectDefaultValues.map(row => ({ ...row, value: kept(row.value) })) };
    };
}
