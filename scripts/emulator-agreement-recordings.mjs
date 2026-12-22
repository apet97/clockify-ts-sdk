import { replayPools } from "./model/pools.mjs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { administers, conflictingCaller, emulatorRoles, holdsRole, rosterAssignment, timerStartAt } from "../testkit/emulator-controls.mjs";
import { changedEntries, entrySettings, manualPostShape, ownerDeleteShape, rememberEntryReceipt } from "../testkit/emulator-entry-controls.mjs";
import { expenseFacts, expenseInput } from "../testkit/emulator-expenses.mjs";
import { fieldDefaults, fieldRequest } from "../testkit/emulator-fields.mjs";
import { fullRequestRow } from "../testkit/emulator-projects.mjs";
import { fieldInstant } from "../testkit/entry-shapes.mjs";
import { lockProfile } from "../testkit/fixtures.mjs";
import { asRecorded, projection, unretained } from "./twin/projection.mjs";
import { sentBody } from "./twin/sent-body.mjs";

const ok = (status) => status >= 200 && status < 300;
const record = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const id = (x) => typeof x === "string" && /^0{20}\d{4}$/.test(x);
const reports = new Set(["reports.summary", "reports.detailed", "reports.weekly"]);
const drafts = new Set(["invoices.create", "invoices.get", "invoices.update", "invoices.updateStatus",
    "invoices.delete", "invoices.filter", "invoicePayments.list"]);
const copy = "invoices.duplicate";
const compactKeys = Object.keys(lockProfile);
const compact = (settings) => record(settings) && Object.keys(settings).length === compactKeys.length &&
    compactKeys.every(key => Object.hasOwn(settings, key));

export function partition({ pool }) {
    if (!replayPools.includes(pool)) throw new Error("Missing or unsupported recording pool");
    return pool === "derive" ? "training" : pool;
}

// A developer session masks the billing plan in the answer ("ENTERPRISE_YEAR_2021" is not in the recorder's
// vocabulary). The recorder then names the plan it read from that answer on the row.
const answeredPlan = ({ response, plan }) =>
    response?.featureSubscriptionType === "redacted" ? plan : response?.featureSubscriptionType;

export function recordedProfile(run, row) {
    const { response, settings: label, plan, request } = row;
    const settings = run.settings[label];
    const raw = entrySettings(response?.workspaceSettings);
    const projected = entrySettings(settings);
    if (!record(projected) || !record(raw) ||
        (response.id !== undefined && response.id !== request.path.split("/")[2]) ||
        (response.featureSubscriptionType !== undefined && answeredPlan(row) !== plan) ||
        Object.keys(raw).some(key => Object.hasOwn(projected, key) && !isDeepStrictEqual(raw[key], projected[key]))) return {};
    if (run.schemaVersion === 1 && compact(settings) &&
        label === "profile-" + createHash("sha256").update(JSON.stringify(settings)).digest("hex").slice(0, 12)) {
        return { settings, recordedSettings: "0.11" };
    }
    return { settings };
}
const entityKeys = new Set([
    "addonFilter", "approvalState", "approved", "archived", "assignedRole", "billable", "changes", "changesBillable",
    "checkboxDefault", "customFieldChecked", "customFieldSupplied", "description", "empty", "fieldOverride",
    "fieldStatus", "fieldTarget", "fieldType", "groupOnly", "invoiceStatus", "invoiced", "kiosk", "locked",
    "managed", "managedUser", "managerBillableEdit", "managerEntryVisibility", "measure", "mode", "notifyUsers",
    "onlyAdminCanEdit", "policyScope", "project", "projectMember", "published", "receipt", "recurring",
    "requiredCustomField", "running", "subject", "tag", "targetRole", "task", "taskStatus", "teamManagerCreation", "template",
    "timerStart", "unchanged", "usesProjectDefault", "visibility", "webhookEvent",
]);
const requests = new Set(["timeEntries.create", "timeEntries.createForUser", "timeEntries.update",
    "timeEntries.startTimer", "timeEntries.updateForUser"]);
const requirements = [
    ["forceDescription", "description", "description"], ["forceProjects", "project", "projectId"],
    ["forceTasks", "task", "taskId"], ["forceTags", "tag", "tagIds"],
];

export function operationIndex(operations) {
    const routes = new Map();
    for (const { sdk, operationId, method, path } of operations) {
        const key = method + " " + path;
        if (routes.has(key) || !/^client\.\w+\.\w+$/.test(sdk)) throw new Error("invalid benchmark catalog");
        routes.set(key, { action: sdk.slice(7), operationId });
    }
    return (row) => {
        const path = row.route?.split("?")[0] ?? row.path;
        const op = routes.get(row.method + " " + path);
        if (!op || !emulatorRoles.includes(row.role) || (row.operationId && row.operationId !== op.operationId)) {
            throw new Error("unrecognized benchmark operation or role");
        }
        return op.action;
    };
}

const collections = new Map([
    ["projects", "projects"], ["clients", "clients"], ["tags", "tags"], ["tasks", "tasks"],
    ["timeOffPolicies", "policies"], ["holidays", "holidays"],
    ["timeEntries", "entries"], ["users", "users"], ["memberProfiles", "memberProfiles"], ["expenses", "expenses"], ["invoices", "invoices"],
    ["customFields", "customFields"], ["webhooks", "webhooks"], ["approvals", "approvals"],
    ["scheduling", "assignments"], ["expenseCategories", "expenseCategories"], ["userGroups", "groups"], ["sharedReports", "sharedReports"],
    ["timeOff", "timeOffRequests"], ["templateDeprecated", "templates"],
]);

/**
 * The user behind each role's key and the time zone of that user, from the rows that show them. For a whole recording one key
 * belongs to one user with one zone, so a later row names the caller of an earlier one. `callers(run)(index)` leaves out what
 * the row at `index` itself shows. A new entry takes the zone of its caller. An update keeps the zone of the stored entry.
 */
function callers(run, actionFor) {
    const shown = { actor: new Map() }, zones = new Map(), rows = new Map();
    const note = (key, index) => rows.set(key, [...rows.get(key) ?? [], index]);
    for (const [index, row] of run.rows.entries()) {
        const action = actionFor(row), { userId: maker, timeInterval } = row.response ?? {};
        for (const [role, userId] of identities(action, row)) {
            if (!id(userId)) continue;
            rememberActor(shown, role, userId);
            note(role, index);
        }
        const zone = timeInterval?.timeZone;
        if (action !== "timeEntries.create" || !ok(row.status) || !zone || zone === "redacted") continue;
        zones.set(maker, zones.has(maker) && zones.get(maker) !== zone ? undefined : zone);
        note(maker, index);
    }
    const known = (map, index) => new Map([...map].filter(([key]) => rows.get(key).some(at => at !== index)));
    return (index) => ({ actor: known(shown.actor, index), zones: known(zones, index) });
}

function memory() {
    return {
        actor: new Map(), zones: new Map(), callerSettings: new Map(), entryInputs: new Map(), switches: new Map(), deleted: new Set(),
        workspace: undefined, shown: new Set(), entryReceipts: new Map(), invoiceLines: new Map(),
        seed: Object.fromEntries([...collections.values()].map((name) => [name, new Map()])),
    };
}

function rememberActor(state, role, userId) {
    if (!id(userId)) return;
    if ((state.actor.has(role) && state.actor.get(role) !== userId) ||
        [...state.actor].some(([other, user]) => other !== role && user === userId)) {
        throw new Error("conflicting actor identity in recording");
    }
    state.actor.set(role, userId);
}

/** The callers that one row shows, as pairs of role and user ID. */
function identities(action, { role, status, path, request, response, entity }) {
    const workspaceId = request?.path?.split("/")[2];
    const found = [];
    if (entity?.subject === "self") {
        const { userId } = routeParams(path, request.path);
        const { contains, ids } = request.body?.users ?? {};
        if (userId) found.push([role, userId]);
        if (action === "reports.weekly" && contains === "CONTAINS" && ids?.length === 1) found.push([role, ids[0]]);
    }
    if (!ok(status)) return found;
    if (action === "timeEntries.create") found.push([role, response?.userId]);
    if (action === "sharedReports.create" && request.body?.isPublic === false && response?.isPublic === false &&
        response.type === "SUMMARY" && response.workspaceId === workspaceId) found.push([role, response.userId]);
    if (action === "users.list" && Array.isArray(response)) {
        const owner = response.find(user => user?.status === "ACTIVE" && Array.isArray(user.roles) &&
            user.roles.some(binding => binding?.role === "WORKSPACE_OWN"));
        if (owner && rosterAssignment(response, owner.id, workspaceId)?.role === "owner") found.push(["owner", owner.id]);
    }
    return found;
}

function timerRead(state, row, entry) {
    const input = state.entryInputs.get(entry.id);
    const previous = state.seed.entries.get(entry.id);
    if (entry.description === "Example" && input && !Object.hasOwn(input, "description") &&
        previous?.description === null && previous.userId === entry.userId && previous.workspaceId === entry.workspaceId &&
        input.end == null && previous.timeInterval.end === null && entry.timeInterval.end === null &&
        Date.parse(input.start) === Date.parse(entry.timeInterval.start) &&
        Date.parse(previous.timeInterval.start) === Date.parse(entry.timeInterval.start) &&
        row.request.path === "/workspaces/" + entry.workspaceId + "/user/" + entry.userId + "/time-entries" &&
        row.request.query["in-progress"] === "true" && row.lastPage === true && row.response.length === 1) {
        return { ...entry, description: null };
    }
    return entry;
}

/** A recording keeps only the name of a receipt file. The emulator asks for a file part, and reads no byte of it. */
const withReceipt = (body) => typeof body?.file === "string" ? { ...body, file: { type: "", bytes: new Uint8Array(1) } } : body;

function savedExpense(state, verb, params, body, item) {
    if (item.workspaceId !== params.workspaceId || (params.expenseId && params.expenseId !== item.id)) return;
    if (verb === "create") {
        const category = state.seed.expenseCategories.get(body?.categoryId);
        if (expenseInput(verb, withReceipt(body), true) && category?.workspaceId === item.workspaceId && category.archived === false &&
            item.userId === body.userId && item.date === body.date && item.billable === body.billable &&
            (item.categoryId === undefined || item.categoryId === body.categoryId) &&
            (body.file === undefined ? item.fileId === null : typeof item.fileId === "string") && item.taskId === null && item.projectId === null && item.locked === false) {
            // The recorder drops the total. Without a unit price it is the amount in cents: money-roles.json row 8.
            const total = category.hasUnitPrice === false && { total: Math.round(body.amount * 100) };
            return { categoryId: body.categoryId, quantity: body.amount, ...total, ...item };
        }
        return item;
    }
    const prior = state.seed.expenses.get(item.id);
    if (!prior || !["workspaceId", "userId", "date", "locked", "fileId", "projectId", "taskId"]
        .every(key => item[key] === prior[key]) || !id(prior.categoryId) || prior.quantity !== 1 ||
        (item.categoryId !== undefined && item.categoryId !== prior.categoryId)) return item;
    if (item.billable !== prior.billable && (verb !== "get" || Object.hasOwn(item, "billable"))) return item;
    if (verb === "update" && (!expenseInput(verb, body, true) || body.userId !== prior.userId ||
        body.categoryId !== prior.categoryId || body.amount !== prior.quantity || body.date !== prior.date)) return item;
    // The amount did not change, so the total did not either.
    return { categoryId: prior.categoryId, quantity: prior.quantity, billable: prior.billable,
        ...(prior.total !== undefined && { total: prior.total }), ...item };
}

/**
 * The item lines of an invoice, from its creation on. Many recorded replies leave `items` out, but a new invoice has no
 * line, and each later line comes from a recorded request. Any other change makes the lines unknown.
 */
function rememberLines({ invoiceLines }, action, { path, request, response }) {
    const { invoiceId = response?.id, order } = routeParams(path, request.path);
    const lines = invoiceLines.get(invoiceId);
    const { quantity, unitPrice } = request.body ?? {};
    if (action === "invoices.create") invoiceLines.set(invoiceId, []);
    else if (Array.isArray(response?.items) && response.id === invoiceId) invoiceLines.set(invoiceId, response.items);
    else if (action === "invoiceItems.create" && lines && Number.isFinite(quantity) && Number.isFinite(unitPrice)) {
        invoiceLines.set(invoiceId, [...lines, { order: lines.length + 1, quantity, unitPrice }]);
    } else if (action === "invoiceItems.delete" && lines?.[order - 1]) {
        invoiceLines.set(invoiceId, lines.toSpliced(order - 1, 1).map((line, index) => ({ ...line, order: index + 1 })));
    } else if (action.startsWith("invoiceItems.")) invoiceLines.delete(invoiceId);
}

/**
 * The templates that the recording shows, and the roles in `listedTemplates`: the replay knows each template of such a
 * role, from an empty unfiltered list on. A reply with a template that nobody created here ends that.
 */
function rememberTemplates(state, verb, { role, path, request, response, lastPage }) {
    const { seed: { templates }, deleted, workspace } = state;
    const { templateId } = routeParams(path, request.path);
    if (verb === "delete1") {
        templates.delete(templateId);
        deleted.add("templateDeprecated/" + templateId);
        return;
    }
    const items = [response].flat(), known = items.every(item => id(item?.id));
    const foreign = known && verb !== "createMany" && items.some(item => !templates.has(item.id));
    for (const item of items) if (id(item?.id) && !deleted.has("templateDeprecated/" + item.id)) templates.set(item.id, item);
    if (foreign || (verb === "createMany" && !known)) workspace?.listedTemplates.delete(role);
    else if (verb === "getTemplates" && !Object.keys(request.query).length && lastPage !== false && Array.isArray(response) &&
        !response.length && state.actor.has(role)) workspace?.listedTemplates.add(role);
}

/**
 * The time-off requests that a reply shows. The recorder drops the state of a request. The policy decides it for a new request, and
 * an accepted change names the next one. A list alone leaves it unknown.
 */
function rememberRequests({ seed: { timeOffRequests, policies }, deleted }, verb, { request, response }) {
    for (const item of verb === "list" ? response?.requests ?? [] : [response]) {
        if (!id(item?.id) || deleted.has("timeOff/" + item.id)) continue;
        const prior = timeOffRequests.get(item.id), approval = policies.get(item.policyId)?.approve?.requiresApproval;
        const statusType = verb === "changeTimeOffRequestStatus" ? request.body?.status :
            verb.startsWith("submit") && typeof approval === "boolean" ? approval ? "PENDING" : "APPROVED" : prior?.status?.statusType;
        timeOffRequests.set(item.id, { ...prior, ...item, ...(statusType && { status: { statusType, ...item.status } }) });
    }
}

/** The entries that a list of approval requests shows. The owner of a request owns its entries. A fuller record of an entry stays. */
function rememberApproved({ seed: { entries }, deleted }, { response }) {
    for (const { approvalRequest, entries: linked } of Array.isArray(response) ? response : []) {
        const { workspaceId, owner } = approvalRequest ?? {};
        for (const item of linked ?? []) {
            if (!id(item?.id) || !item.timeInterval || !id(owner?.userId) || entries.has(item.id) || deleted.has("timeEntries/" + item.id)) continue;
            entries.set(item.id, { ...item, workspaceId, userId: owner.userId });
        }
    }
}

/** Collects the ID of each record in a reply, also of a record that the replay does not remember. */
function collectShown(shown, value) {
    if (value === null || typeof value !== "object") return;
    if (id(value.id)) shown.add(value.id);
    for (const item of Object.values(value)) collectShown(shown, item);
}

/**
 * Whether a listed report is private and names nobody. Such a report stands in the list of the person who made it and in no other, the list of the
 * workspace owner included (live-shared-reports.json rows 26 to 57, report-surface-attendance-expenses-shared.json rows 187 to 214). A recorder that
 * left out both lists of people notes that they were empty.
 */
const onlyForMaker = (item, note) => item.isPublic === false && (/\.emptyUsers-true\.emptyGroups-true(?:\.|$)/.test(note) ||
    ["visibleToUsers", "visibleToUserGroups"].every(key => Object.hasOwn(item, key) && !item[key]?.length));

function remember(state, action, row, run, index) {
    const { response, role, status, entity, request } = row;
    if (holdsRole(role, "team_manager") && typeof entity?.teamManagerCreation === "boolean" &&
        ["projects.create", "tasks.create"].includes(action)) {
        state.switches.set(row.settings + "/" + action.split(".")[0], entity.teamManagerCreation);
    }
    // No reply names the right of team managers to create projects and clients. An accepted or refused client shows it.
    if (holdsRole(role, "team_manager") && action === "clients.create" && [201, 403].includes(status)) {
        state.switches.set(row.settings + "/projects", status === 201);
    }
    if (!ok(status)) return;
    collectShown(state.shown, response);
    if (action.startsWith("timeEntries.") && state.workspace?.confirmed &&
        row.settings === state.workspace.label && row.plan === state.workspace.plan &&
        request.path.split("/")[2] === state.workspace.workspaceId) {
        const params = routeParams(row.path, request.path);
        for (const key of changedEntries(action, params, request, response)) state.entryReceipts.delete(key);
        if (role === "owner") rememberEntryReceipt(state.entryReceipts, action, row.method, status, response, params, index);
    }
    if (action === "workspaces.get") {
        const workspaceId = request.path.split("/")[2];
        const current = state.workspace;
        const same = current && current.workspaceId === workspaceId && current.plan === row.plan && current.label === row.settings;
        if (role === "owner") {
            if (!same) {
                state.callerSettings.clear();
                state.switches.clear();
                state.entryReceipts.clear();
            }
            const listed = response?.id === workspaceId ? response.currencies ?? [] : [];
            const singleUsd = listed.length === 1 && listed[0].code === "USD" && listed[0].isDefault === true;
            // Some recorders left out which currency is the default one. The twin gets a list only when each row is whole.
            const currencies = listed.length && listed.every(row => id(row.id) && typeof row.isDefault === "boolean") ? listed : undefined;
            const profile = recordedProfile(run, row);
            if (!profile.settings) {
                Object.assign(state, memory());
                return;
            }
            const raw = response?.workspaceSettings;
            const confirmed = record(raw) && response.id === workspaceId && answeredPlan(row) === row.plan &&
                isDeepStrictEqual(entrySettings(profile.settings), entrySettings(raw)) &&
                (!compact(raw) || profile.recordedSettings === "0.11");
            if (!confirmed) state.entryReceipts.clear();
            state.workspace = { ...profile, plan: row.plan, label: row.settings, workspaceId, singleUsd, currencies, confirmed, createdClients: new Set(),
                createdProjects: same && confirmed ? current.createdProjects : new Set(),
                unlinked: same && confirmed ? current.unlinked : new Map(),
                listedTemplates: same && confirmed ? current.listedTemplates : new Set(),
                createdTasks: same && confirmed ? current.createdTasks : new Map() };
        } else if (same) {
            const own = response?.workspaceSettings;
            state.callerSettings.delete(role);
            if (status === 200 && response?.id === workspaceId && answeredPlan(row) === row.plan &&
                record(own) && Object.keys(current.settings).every((key) => Object.hasOwn(own, key)) &&
                !JSON.stringify(own).includes('"redacted"')) state.callerSettings.set(role, own);
        }
        return;
    }
    const [family, verb] = action.split(".");
    if (status === 201 && state.workspace?.confirmed && id(response?.id) &&
        typeof response.name === "string" && response.name && !["redacted", "Example"].includes(response.name) &&
        response.name === request.body?.name) {
        const { workspaceId, createdProjects, createdTasks } = state.workspace;
        const root = "/workspaces/" + workspaceId + "/projects";
        if (action === "projects.create" && request.path === root && response.workspaceId === workspaceId) {
            createdProjects.add(response.id);
            if (role === "owner" && request.body.isPublic === true &&
                Object.keys(request.body).every(key => ["name", "isPublic", "billable"].includes(key))) {
                state.workspace.unlinked.set(response.id, response.name);
            }
        }
        if (action === "tasks.create" && createdProjects.has(response.projectId) &&
            request.path === root + "/" + response.projectId + "/tasks") {
            createdTasks.set(response.id, response.projectId);
        }
    }
    if (action === "clients.create" && role === "owner" && status === 201 && id(response?.id) &&
        state.workspace && response.workspaceId === state.workspace.workspaceId && response.archived === false &&
        typeof response.name === "string" && response.name === request.body?.name) state.workspace.createdClients.add(response.id);
    if (family === "invoices" || family === "invoiceItems") rememberLines(state, action, row);
    if (family === "invoiceItems" || family === "invoicePayments" || action === "invoices.updateStatus") {
        const { invoiceId } = routeParams(row.path, request.path);
        const unchanged = action === "invoices.updateStatus" && request.body?.invoiceStatus === "UNSENT" &&
            state.seed.invoices.get(invoiceId)?.status === "UNSENT";
        const empty = action === "invoicePayments.list" && Array.isArray(response) && !response.length && row.lastPage === true;
        if (!unchanged && !empty && id(invoiceId) && !state.deleted.has("invoices/" + invoiceId)) {
            // An item write answers with the invoice.
            state.seed.invoices.set(invoiceId, family === "invoiceItems" && response?.id === invoiceId ? response : { id: invoiceId });
        }
        return;
    }
    if (action === "invoices.get" || action === "invoices.update") {
        const { invoiceId } = routeParams(row.path, request.path);
        if (response?.id !== invoiceId) {
            if (id(invoiceId) && !state.deleted.has("invoices/" + invoiceId)) state.seed.invoices.set(invoiceId, { id: invoiceId });
            return;
        }
    }
    if (action === "approvals.list") return rememberApproved(state, row);
    if (family === "templateDeprecated") return rememberTemplates(state, verb, row);
    if (family === "projects" && row.method !== "GET" &&
        !["create", "updateTemplate", "setMembers", "updateMemberships"].includes(verb)) {
        state.workspace?.unlinked.delete(routeParams(row.path, request.path).projectId);
    }
    if (action === "memberProfiles.get") return;
    if (action === "memberProfiles.update" || action === "users.updateUserCustomFieldValue") {
        const params = routeParams(row.path, request.path);
        const put = action === "users.updateUserCustomFieldValue";
        const expected = put ? { ...request.body, customFieldId: params.customFieldId } : request.body?.userCustomFields?.[0];
        const item = put ? response : response?.userCustomFieldValues?.[0];
        const { userId, workspaceId } = params;
        if (workspaceId !== state.workspace?.workspaceId || !id(userId)) return;
        state.seed.memberProfiles.delete(userId);
        if (id(item?.customFieldId) && item.userId === userId && expected?.customFieldId === item.customFieldId &&
            typeof item.value === "string" && item.value !== "redacted" && expected.value === item.value &&
            state.seed.customFields.get(item.customFieldId)?.entityType === "USER") {
            state.seed.memberProfiles.set(userId, { id: userId, customFieldId: item.customFieldId, value: item.value });
        }
        return;
    }
    if (action === "workspaces.updateUserStatus") {
        // The recordings hold no person in the reply. Clockify accepted the write, so the membership of the person has the status that it names.
        // The account stays active (live-inactive-members.json rows 0 to 31).
        const { userId, workspaceId: targetId } = routeParams(row.path, request.path), person = state.seed.users.get(userId);
        if (!person) return;
        const own = item => item.membershipType === "WORKSPACE" && item.targetId === targetId, memberships = person.memberships ?? [];
        const membership = { userId, targetId, membershipType: "WORKSPACE", ...memberships.find(own), membershipStatus: request.body.status };
        state.seed.users.set(userId, { ...person, memberships: [...memberships.filter(item => !own(item)), membership] });
        return;
    }
    const objects = state.seed[collections.get(family)];
    if (!objects) return;
    for (const [caller, userId] of identities(action, { ...row, entity: undefined })) rememberActor(state, caller, userId);
    function remove(key) {
        objects.delete(key);
        if (family === "customFields") {
            for (const [user, row] of state.seed.memberProfiles) {
                if (row.customFieldId === key) state.seed.memberProfiles.delete(user);
            }
        }
        state.deleted.add(family + "/" + key);
        if (family === "timeEntries") {
            state.entryInputs.delete(key);
            state.entryReceipts.delete(key);
        }
    }
    if (verb === "delete" || verb === "deleteForWorkspace" || verb === "withdraw" || action === "scheduling.deleteRecurring") {
        return remove(request.path.split("/").at(-1));
    }
    if (family === "timeOff") return rememberRequests(state, verb, row);
    if (family === "scheduling" && !["list", "createRecurring", "updateRecurring", "changeRecurringPeriod", "copy"].includes(verb)) return;
    if (action === "timeEntries.deleteMany") {
        for (const key of request.query["time-entry-ids"] ?? []) remove(key);
        return;
    }
    const data = action === "expenseCategories.list" ? response?.categories :
        action === "webhooks.list" ? response?.webhooks :
        action === "sharedReports.list" ? response?.reports : response;
    for (const shown of Array.isArray(data) ? data : [data]) {
        const item = family === "users" ? withoutMaskedStatus(shown) : shown;
        if (!id(item?.id) || state.deleted.has(family + "/" + item.id)) continue;
        if (family === "expenses") {
            if (!["create", "get", "update"].includes(verb)) continue;
            const params = routeParams(row.path, request.path);
            const saved = savedExpense(state, verb, params, request.body, item);
            if (saved) objects.set(item.id, saved);
            else if (params.expenseId) objects.delete(params.expenseId);
            continue;
        }
        if ((action === "users.filterWorkspaceUsers" || action === "users.findUserTeamManagers") &&
            !Object.hasOwn(item, "roles") && objects.has(item.id)) {
            objects.set(item.id, { ...objects.get(item.id), ...item });
            continue;
        }
        if (family === "scheduling") {
            objects.set(item.id, { ...objects.get(item.id), ...item });
            continue;
        }
        if (family === "customFields") {
            const params = routeParams(row.path, request.path);
            if (item.workspaceId !== params.workspaceId || (params.customFieldId && item.id !== params.customFieldId)) continue;
            const prior = objects.get(item.id);
            if (params.projectId && (!prior || prior.type !== item.type || prior.status !== item.status ||
                prior.name !== item.name || prior.required !== item.required)) continue;
            objects.set(item.id, { ...fieldDefaults(verb, params, request.body, item, prior), ...item });
            continue;
        }
        if (action === "sharedReports.list") {
            const prior = objects.get(item.id), workspaceId = request.path.split("/")[2];
            if (!prior) {
                // The list shows that the report exists, and not who made it.
                const { userId, ...shown } = item, maker = onlyForMaker(item, data.length === 1 && row.observed) ? { userId: state.actor.get(role) } : {};
                objects.set(item.id, { ...shown, workspaceId, ...maker });
                continue;
            }
            if (prior.workspaceId !== workspaceId ||
                !id(prior.userId) || (item.userId != null && item.userId !== prior.userId)) continue;
            objects.set(item.id, { ...prior, ...item });
            continue;
        }
        if (action === "expenseCategories.create" && request.body && !["hasUnitPrice", "priceInCents"].some(key => key in request.body)) {
            // The recorder drops the price. A category that was created with its name alone has none: money-roles.json row 2.
            objects.set(item.id, { hasUnitPrice: false, ...item });
            continue;
        }
        if (action === "timeOffPolicies.list") {
            // The recorder keeps three fields of a listed policy. The reply that created it showed the others.
            objects.set(item.id, { ...objects.get(item.id), ...item });
            continue;
        }
        if (action === "invoices.create" && state.actor.has(role)) {
            // The reply leaves out who made the invoice. Each later read names the caller of the creation.
            objects.set(item.id, { userId: state.actor.get(role), ...item });
            continue;
        }
        if (family === "timeEntries") {
            if (!item.timeInterval || !id(item.userId)) continue;
            if (["create", "createForUser", "update"].includes(verb)) {
                state.entryInputs.set(item.id, request.body);
            }
        }
        if (family === "tasks") {
            const prior = objects.get(item.id);
            if (verb === "list" && item.duration === null && prior?.duration === "PT0S" &&
                item.projectId === prior.projectId) {
                objects.set(item.id, { ...item, duration: prior.duration });
            } else objects.set(item.id, item);
            continue;
        }
        objects.set(item.id, action === "timeEntries.listForUser" ? timerRead(state, row, item) : item);
    }
}

/** The recorder masks the status of a person in some replies. The status is unknown then, and the emulator takes no person with one that no account has. */
function withoutMaskedStatus(person) {
    if (person?.status !== "redacted") return person;
    const { status, ...shown } = person;
    return shown;
}

function entryInput(state, action, request) {
    const { body, path } = request;
    if (action === "timeEntries.startTimer") return Array.isArray(body) && body.length === 1 ? body[0] : undefined;
    if (action !== "timeEntries.updateForUser") return body;
    const user = path.split("/").at(-2);
    const running = [...state.seed.entries.values()].filter((r) => r.userId === user && r.timeInterval.end === null);
    if (running.length === 1) return state.entryInputs.get(running[0].id);
}

function supplied(key, value) {
    if (value == null) return false;
    if (key === "description") {
        if (typeof value === "string" && value !== "Example") return value.trim().length > 0;
    } else if (key === "tag") {
        if (Array.isArray(value) && value.every(id)) return value.length > 0;
    } else if (id(value)) return true;
}

function dispatchClock(action, { method, body }, entity, offset, recordedAt, settings) {
    const label = entity?.timerStart;
    const start = action === "timeEntries.create" && method === "POST" && body?.start && body.end == null;
    if (label === undefined && offset === undefined) {
        if (start && settings.timeTrackingMode === "STOPWATCH_ONLY") return false;
        return;
    }
    if (!start || !label || !fieldInstant(body.start) || !fieldInstant(recordedAt) ||
        !Number.isSafeInteger(offset) || offset < 0) return false;
    const dispatch = Date.parse(body.start) + offset;
    if (dispatch < Date.parse(recordedAt) || !Number.isFinite(new Date(dispatch).getTime())) return false;
    const now = new Date(dispatch).toISOString();
    return timerStartAt(body, entity, now) === label ? now : false;
}

function routeParams(template, path) {
    const parts = path.split("/");
    return Object.fromEntries(template.split("/").flatMap((key, index) =>
        key.startsWith("{") ? [[key.slice(1, -1), parts[index]]] : []));
}

function snapshot({ seed, invoiceLines, zones }) {
    const rows = Object.fromEntries(Object.entries(seed).map(([key, values]) => [key, [...values.values()]]));
    rows.users = rows.users.map(row => zones.get(row.id) ? { ...row, settings: { ...row.settings, timeZone: zones.get(row.id) } } : row);
    rows.invoices = rows.invoices.map(row => invoiceLines.has(row.id) ? { ...row, items: invoiceLines.get(row.id) } : row);
    return rows;
}

function confirmedPost({ body }, reply, context) {
    if (!id(reply?.id) || !id(reply.userId) || reply.workspaceId !== context.workspaceId ||
        (context.userId && reply.userId !== context.userId)) return false;
    const actor = rosterAssignment(context.seed.users, reply.userId, context.workspaceId);
    return actor?.role === context.role && reply.type === "REGULAR" && reply.isLocked === false &&
        typeof reply.billable === "boolean" && reply.description === body.description &&
        reply.projectId === body.projectId && reply.taskId === body.taskId &&
        isDeepStrictEqual(reply.tagIds, body.tagIds) &&
        (isDeepStrictEqual(reply.customFieldValues, []) ||
            (context.recordedSettings === "0.11" && reply.customFieldValues === undefined)) &&
        Date.parse(reply.timeInterval?.start) === Date.parse(body.start) &&
        Date.parse(reply.timeInterval?.end) === Date.parse(body.end);
}

function entryControl(state, action, row, index) {
    const workspace = state.workspace;
    if (action !== "timeEntries.create" && !(action === "timeEntries.delete" && row.role === "owner")) return;
    if (row.tokenType !== "apiKey" || row.plan !== "TRIAL" || !workspace?.confirmed ||
        workspace.plan !== row.plan || workspace.label !== row.settings) return;
    const params = routeParams(row.path, row.request.path);
    if (params.workspaceId !== workspace.workspaceId) return;
    const entryReceipt = state.entryReceipts.get(params.timeEntryId);
    if (action === "timeEntries.delete" && !entryReceipt) return;
    const request = { ...row.request, method: row.method };
    const seed = snapshot(state);
    const { role, status } = row;
    const settings = state.callerSettings.get(role) ?? workspace.settings;
    const context = { ...workspace, role, settings, userId: state.actor.get(role), entryReceipt, seed };
    if (conflictingCaller(seed.users, context.userId, role, workspace.workspaceId)) return;
    if (action === "timeEntries.create") {
        const shape = manualPostShape(request, context);
        if (shape) {
            const billable = confirmedPost(request, row.response, context) ? row.response.billable : undefined;
            return { action, settings, index, status, role, shape, billable };
        }
    } else {
        const shape = ownerDeleteShape(params.timeEntryId, request, context);
        if (shape) return { action, settings, index, status, shape, prior: entryReceipt.index };
    }
}

export function* entryReceipts(run, actionFor) {
    const state = memory();
    for (const [index, row] of run.rows.entries()) {
        const action = actionFor(row);
        const receipt = entryControl(state, action, row, index);
        if (receipt) yield receipt;
        remember(state, action, row, run, index);
    }
}

function fieldReceipt(state, action, row, index) {
    const { workspace } = state;
    if (row.role !== "owner" || row.tokenType !== "apiKey" || row.plan !== "TRIAL" || !workspace?.confirmed ||
        workspace.plan !== row.plan || workspace.label !== row.settings) return;
    const params = routeParams(row.path, row.request.path);
    const seed = snapshot(state);
    const actor = state.actor.get(row.role);
    if (params.workspaceId !== workspace.workspaceId || !actor ||
        conflictingCaller(seed.users, actor, row.role, workspace.workspaceId)) return;
    let project;
    if (params.projectId) {
        const target = state.seed.projects.get(params.projectId);
        if (target?.workspaceId !== workspace.workspaceId || target.public !== true || target.archived !== false) return;
        project = { visibility: "public", managed: true, archived: false };
    }
    const verb = action.split(".")[1];
    const control = fieldRequest(verb, params, row.request, seed, project, true);
    if (!control?.shape || (control.needsKioskOff && workspace.settings.kioskEnabled !== false)) return;
    const { body } = row.request;
    const [field] = seed.customFields;
    const valid = (expected, actual) => actual?.workspaceId === workspace.workspaceId && id(actual.id) &&
        (expected.id === undefined || expected.id === actual.id) && actual.name === expected.name &&
        actual.type === expected.type && actual.entityType === expected.entityType && actual.status === expected.status &&
        actual.required === expected.required && actual.description == null &&
        (actual.onlyAdminCanEdit ?? false) === (expected.onlyAdminCanEdit ?? false);
    let verified;
    if (control.list) {
        verified = row.status === 200 && Array.isArray(row.response) && row.response.length === control.list.length &&
            control.list.every((field, i) => valid(field, row.response[i]));
    } else if (verb === "deleteForWorkspace") {
        verified = row.status === 204 && row.response == null;
    } else if (verb === "createForWorkspace") {
        verified = row.status === 201 && valid({ ...body, required: false }, row.response);
    } else {
        const expected = verb === "updateForWorkspace" ? { ...field, ...body } : field;
        verified = row.status === 200 && valid(expected, row.response);
    }
    return { shape: control.shape, index, settings: workspace.settings, status: verified ? row.status : null };
}

export function* fieldReceipts(run, actionFor) {
    if (!run.rows.some(row => row.path.includes("/custom-fields"))) return;
    const state = memory();
    for (const [index, row] of run.rows.entries()) {
        const action = actionFor(row);
        if (action.startsWith("customFields.")) {
            const receipt = fieldReceipt(state, action, row, index);
            if (receipt) yield receipt;
        }
        remember(state, action, row, run, index);
    }
}

function entityFor(state, action, row, settings, request) {
    const { entity, role, settings: label } = row;
    if (!record(entity)) return;
    if (Object.keys(entity).some(key => !entityKeys.has(key))) return;
    if (entity.assignedRole !== undefined && (!["users.giveRole", "users.removeRole"].includes(action) ||
        request.body?.role !== entity.assignedRole)) return;
    const result = { ...entity };
    function complete(key, value) {
        if (Object.hasOwn(result, key) && result[key] !== value) return false;
        result[key] = value;
        return true;
    }
    const { body, path, query } = request;
    const target = path.split("/").at(-1);
    if (role === "admin" && ["users.removeRole", "workspaces.updateUserStatus"].includes(action)) {
        const { userId, workspaceId } = routeParams(row.path, path);
        const target = rosterAssignment([...state.seed.users.values()], userId, workspaceId)?.role;
        if (target && !complete("targetRole", administers(target) ? target : "other")) return;
    }
    if (action === "projects.create" && body?.name) {
        if (body.isPublic === undefined && !complete("usesProjectDefault", true)) return;
        if (body.isPublic === false && !complete("visibility", "private")) return;
        if (body.isPublic !== undefined && result.usesProjectDefault === true) return;
        if (body.isPublic === true && result.visibility === "private") return;
    }
    if (["tasks.update", "tasks.updateCostRate", "tasks.updateBillableRate"].includes(action)) {
        const task = state.seed.tasks.get(path.split("/")[6]);
        if (task && task.projectId === path.split("/")[4] && task.status && !complete("taskStatus", task.status)) return;
    }
    if (action === "customFields.removeFromProject") {
        const field = state.seed.customFields.get(target);
        if (field?.status && !complete("fieldStatus", field.status)) return;
    }
    if (reports.has(action) && body?.amountShown) {
        if (!complete("measure", body.amountShown)) return;
    }
    if (action === "approvals.list" && query.status && !complete("approvalState", query.status)) return;
    if (holdsRole(role, "team_manager")) {
        const family = { "clients.get": "projects", "projects.updateTemplate": "projects", "tasks.update": "tasks" }[action];
        const key = label + "/" + family;
        if (state.switches.has(key)) result.teamManagerCreation ??= state.switches.get(key);
    }
    if (action === "timeEntries.create" && body) {
        if (!complete("mode", body.end ? "manual" : "timer")) return;
        if (entity.project !== undefined && !complete("project", Boolean(body.projectId))) return;
        if ((body.taskId || entity.requiredCustomField !== undefined || entity.task !== undefined) &&
            !complete("task", Boolean(body.taskId))) return;
        const project = state.seed.projects.get(body.projectId);
        if (typeof project?.archived === "boolean" && !complete("archived", project.archived)) return;
        if (typeof project?.public === "boolean" && !complete("visibility", project.public ? "public" : "private")) return;
    }
    if (requests.has(action)) {
        const input = entryInput(state, action, request);
        for (const [force, field, key] of requirements) {
            if (settings[force] !== true) continue;
            const value = record(input) ? supplied(field, input[key]) : undefined;
            if (value === undefined ? result[field] === undefined : !complete(field, value)) return;
        }
    }
    return result;
}

const mutationFields = {
    expenseCategories: ["name", "workspaceId", "archived"],
    expenses: ["workspaceId", "userId", "categoryId", "date", "quantity", "billable", "locked", "projectId", "taskId", "fileId"],
    projects: ["name", "archived", "public", "billable", "clientId", "template", "duration"],
    clients: ["name", "archived"], tags: ["name", "archived"], tasks: ["name", "status", "projectId", "billable", "duration"],
    timeEntries: ["userId", "description", "type", "billable", "projectId", "taskId", "tagIds", "isLocked",
        "timeInterval.start", "timeInterval.end", "timeInterval.duration", "customFieldValues"],
    webhooks: ["webhookEvent", "triggerSourceType", "enabled", "deliveryEnabled", "planEnabled"],
    customFields: ["workspaceId", "type", "entityType", "name", "status", "required", "onlyAdminCanEdit", "description"],
    userGroups: ["name", "workspaceId", "userIds"],
    timeOffPolicies: ["workspaceId", "name", "userIds", "userGroupIds", "everyoneIncludingNew", "allowHalfDay",
        "allowNegativeBalance", "archived", "timeUnit", "approve", "projectId", "automaticTimeEntryCreation"],
    holidays: ["workspaceId", "name", "userIds", "userGroupIds", "everyoneIncludingNew", "datePeriod", "occursAnnually",
        "automaticTimeEntryCreation", "users", "userGroups"],
    sharedReports: ["name", "type", "workspaceId", "userId", "isPublic", "visibleToUsers", "visibleToUserGroups"],
};

/** The table that holds the record of a path parameter. The recorder keeps no reply that shows the records of the last two. */
const pathTables = { timeEntryId: "entries", projectId: "projects", taskId: "tasks", clientId: "clients", tagId: "tags", invoiceId: "invoices",
    policyId: "policies", customFieldId: "customFields", balanceAssignmentId: undefined, paymentId: undefined };

/**
 * Whether Clockify gave a record that no earlier row shows. Its 2xx proves that the record exists, and the emulator cannot know it. A
 * refused read stays compared. So does one of a record that the recording deleted, and one of a record that an earlier reply shows but
 * the replay does not remember.
 */
function unshown({ seed, shown, deleted }, { method, status }, params) {
    return ok(status) && Object.entries(params).some(([name, key]) => {
        if (!Object.hasOwn(pathTables, name)) return false;
        const table = pathTables[name];
        return !table || (method === "GET" && !seed[table].has(key) && !shown.has(key) && ![...deleted].some(item => item.endsWith("/" + key)));
    });
}

/**
 * What the twin needs for an answer and no recording has: the numbers of the invoices, and the files of the receipts. A comparison never
 * sees them, because the recorders left both out of the replies. An invoice without a number stays so where another one has its recorded number.
 * Returns whether the invoices got such numbers: a filtered list, which stands in the order of the numbers, is then compared without its order.
 */
function addStandIns(state) {
    const unnumbered = !state.invoices.some(row => row.number !== undefined);
    if (unnumbered) state.invoices.forEach((row, index) => { row.number = "stand-in-" + (index + 1); });
    state.receipts = new Map(state.expenses.filter(row => row.fileId).map(row => [row.fileId, { name: "stand-in.png", bytes: new Uint8Array(1) }]));
    return unnumbered;
}

async function transport({ model, claims }, action, request, context, workspace, pathParams, unknownTarget) {
    if (action === "expenses.create" || action === "expenses.update") return { reason: "expense-form-redacted" };
    if (pathParams.expenseId && action.startsWith("expenses.")) {
        const target = context.seed.expenses.find(item => item.id === pathParams.expenseId);
        if (!target || !context.seed.users.some(user => user.id === target.userId) ||
            (action !== "expenses.downloadReceipt" && !context.seed.expenseCategories.some(item => item.id === target.categoryId))) {
            return { reason: "unrecorded-state" };
        }
    }
    if (!context.userId || conflictingCaller(context.seed.users, context.userId, context.role, context.workspaceId)) {
        return { reason: "actor-not-established" };
    }
    if (unknownTarget) return { reason: "unrecorded-state" };
    if (drafts.has(action) && (!workspace.confirmed || !workspace.singleUsd || !workspace.currencies)) {
        return { reason: "unrecorded-state" };
    }
    if (action === "invoices.filter" && request.body?.clients &&
        !workspace.createdClients.has(request.body.clients.ids?.[0])) return { reason: "unrecorded-state" };
    const emulator = model.createClockifyEmulator({ ...context, rateLimit: false });
    const unnumbered = addStandIns(emulator.state);
    if (workspace.currencies && (drafts.has(action) || request.body?.currencyId)) {
        emulator.workspace.currencies.splice(0, Infinity, ...workspace.currencies);
    }
    const params = new URLSearchParams();
    for (const [key, values] of Object.entries(request.query)) {
        for (const value of Array.isArray(values) ? values : [values]) params.append(key, value);
    }
    const send = () => emulator.fetch(request.path + (params.size ? "?" + params : ""), {
        method: request.method,
        ...(request.body !== undefined && {
            headers: { "content-type": "application/json" }, body: JSON.stringify(request.body),
        }),
    });
    const kindOf = reply => reply.headers.get("X-Clockify-Emulator");
    let response = await send();
    if (kindOf(response) === "unknown") {
        // No recorded decision covers the request. The behaviour model may still decide it from the replayed state.
        emulator.configure({ decisions: "model" });
        response = await send();
    }
    if (kindOf(response) === "unknown") return { reason: "transport-abstained" };
    const modeled = response.headers.get("X-Clockify-Emulator-Decision") === "model";
    if (kindOf(response) !== "observed" && !modeled) return { reason: "synthetic-transport" };
    const requestLog = emulator.requests.at(-1);
    if (requestLog?.action !== action) throw new Error("transport matched a different operation");
    const source = modeled ? claims.cite(action, context.role, response.status) : requestLog.source;
    if (!source && !modeled) return { reason: "uncited-answer" };
    const { projectId, taskId } = pathParams;
    const totalTarget = action === "projects.get" && workspace.createdProjects.has(projectId) &&
        context.seed.projects.some(item => item.id === projectId) ? projectId :
        action === "tasks.get" && workspace.createdTasks.get(taskId) === projectId &&
        context.seed.tasks.some(item => item.id === taskId && item.projectId === projectId) ? taskId : undefined;
    const compareBody = totalTarget || ["POST", "PATCH", "PUT"].includes(request.method) || action === "timeEntries.deleteMany" ||
        action === "expenseCategories.list" || action.startsWith("customFields.") ||
        action === "timeOffPolicies.get" || action === "holidays.delete" || action === "balances.listForPolicy" ||
        action === "balanceAssignment.getBalanceAssignmentsForUserAndPolicy" ||
        action === "expenses.get" || action === "memberProfiles.get" || action.startsWith("scheduling.") || drafts.has(action);
    const text = !ok(response.status) || compareBody ? await response.text() : "";
    const body = text ? JSON.parse(text) : null;
    return { http: response.status, source, modeled, totalTarget, unnumbered, body, code: ok(response.status) ? null : body?.code ?? null,
        httpSource: requestLog.httpSource, entryReceiptSource: requestLog.entryReceiptSource,
        lastPage: response.headers.get("Last-Page") };
}

function durationDifferences({ totalTarget, body }, { response }) {
    if (!id(response?.id) || (response.duration !== null &&
        (typeof response.duration !== "string" || !/^PT[0-9HMS.]+$/.test(response.duration)))) return;
    const differences = [];
    if (response.id !== totalTarget || body?.id !== totalTarget) differences.push("id");
    if (body?.duration !== response.duration) differences.push("duration");
    return differences;
}

function invoiceDifferences(action, trial, row, kept) {
    if (!ok(trial.http)) return;
    const { response } = row;
    if (action === "invoicePayments.list" || action === "invoices.filter") {
        const filtered = action === "invoices.filter";
        const items = filtered ? response?.invoices : response;
        if (!Array.isArray(items)) return;
        const predicted = filtered ? kept(trial.body)?.invoices : kept(trial.body);
        // The inventory of a probe has only the ID of each invoice (capabilities-sweep-targets-invoicing-20261213235709808.json row 100).
        const bare = filtered && items.every(item => record(item) && Object.keys(item).join() === "id");
        const comparable = list => {
            if (!filtered || !Array.isArray(list)) return list;
            const shown = bare ? list.map(({ id }) => ({ id })) : list;
            return trial.unnumbered ? shown.toSorted((a, b) => a.id < b.id ? -1 : 1) : shown;
        };
        const differences = [];
        if (!isDeepStrictEqual(comparable(items), comparable(predicted))) differences.push(filtered ? "invoices" : "payments");
        if (filtered && response.total !== trial.body?.total) differences.push("total");
        if (row.lastPage !== undefined && String(row.lastPage) !== trial.lastPage) differences.push("Last-Page");
        return differences;
    }
    if (!record(response)) return;
    const keys = ["clientId", "currency", "userId", "status", "amount", "paid", "items",
        "containsImportedTimes", "containsImportedExpenses"];
    // A new invoice has an ID that no twin can repeat.
    if (action !== "invoices.create" && action !== copy) keys.push("id");
    const retained = keys.filter(key => Object.hasOwn(response, key) && response[key] !== "redacted");
    const body = kept(trial.body);
    if (retained.length) return retained.filter(key => !isDeepStrictEqual(response[key], body?.[key]));
}

/** Drops each value that the recording masks, from the recording and from the prediction. It is no evidence. */
function unmasked(predicted, recorded) {
    if (Array.isArray(predicted) && Array.isArray(recorded)) {
        const items = recorded.map((item, index) => unmasked(predicted[index], item));
        return [[...items.map(([item]) => item), ...predicted.slice(recorded.length)], items.map(([, item]) => item)];
    }
    if (!record(predicted) || !record(recorded)) return [predicted, recorded];
    const masked = (key) => recorded[key] === "redacted" || (key === "name" && recorded[key] === "Example");
    const left = { ...predicted }, right = { ...recorded };
    for (const key of Object.keys(recorded)) {
        if (masked(key)) {
            delete left[key];
            delete right[key];
        } else if (Object.hasOwn(predicted, key)) [left[key], right[key]] = unmasked(predicted[key], recorded[key]);
    }
    return [left, right];
}

function reportDifferences(action, trial, row, kept) {
    if (!ok(trial.http) || !Array.isArray(row.response?.totals)) return;
    const keys = action === "reports.detailed" ? ["totals", "timeentries"] :
        action === "reports.weekly" ? ["totals", "groupOne", "totalsByDay"] : ["totals", "groupOne"];
    const body = kept(trial.body);
    const differences = keys.filter((key) => !isDeepStrictEqual(...unmasked(body?.[key], row.response[key])));
    if (row.lastPage !== undefined && String(row.lastPage) !== trial.lastPage) differences.push("Last-Page");
    return differences;
}

function alignTargets(predicted, observed) {
    const byId = Map.groupBy(predicted, row => row?.id);
    const aligned = observed.map(row => byId.get(row.id)?.shift());
    if (aligned.every(Boolean)) return aligned;
}

function assignmentDifferences(action, predicted, observed, kept) {
    if (!Array.isArray(observed) || observed.some(row => !id(row?.id))) return;
    if (!Array.isArray(predicted) || predicted.length !== observed.length) return ["length"];
    const generated = action === "scheduling.copy" || action === "scheduling.createRecurring";
    if (generated && observed.length !== 1) return;
    const items = generated ? predicted : alignTargets(predicted, observed);
    if (!items) return ["id"];
    const differences = new Set();
    for (const [index, row] of observed.entries()) {
        const result = kept(items[index]);
        if (!result) return ["id"];
        for (const field of ["workspaceId", "userId", "projectId", "taskId", "hoursPerDay", "period",
            "published", "recurring", "billable"]) {
            if (row[field] !== undefined && row[field] !== "redacted" && !isDeepStrictEqual(result[field], row[field])) {
                differences.add(field);
            }
        }
    }
    return [...differences];
}

/** What the recorder keeps of a custom field value in a member profile (scripts/live/elevation-profile-field.mjs, projectedValue). */
const profileValue = ({ customFieldId, userId, value }) => ({ customFieldId, ...(userId && { userId }), ...(value != null && value !== "" && { value }) });

/** `kept` reduces an item of the prediction to what the recorder keeps, for each value that is compared whole. */
function fieldDifferences(action, predicted, observed, kept) {
    if (action === "balanceAssignment.getBalanceAssignmentsForUserAndPolicy" && Array.isArray(observed)) {
        return isDeepStrictEqual(kept(predicted), observed) ? [] : ["assignments"];
    }
    if (action === "balances.listForPolicy" && Number.isInteger(observed?.count)) {
        return predicted?.count === observed.count ? [] : ["count"];
    }
    if (action.startsWith("memberProfiles.")) {
        if (!Array.isArray(observed?.userCustomFieldValues)) return;
        return isDeepStrictEqual(kept(predicted)?.userCustomFieldValues?.map(profileValue), observed.userCustomFieldValues) ? [] : ["userCustomFieldValues"];
    }
    if (action === "users.updateUserCustomFieldValue") {
        if (id(observed?.customFieldId) && id(observed.userId) && typeof observed.value === "string" && observed.value !== "redacted") {
            return ["customFieldId", "userId", "value"].filter(key => predicted?.[key] !== observed[key]);
        }
        return;
    }
    if (action.startsWith("scheduling.")) return assignmentDifferences(action, predicted, observed, kept);
    const categories = action === "expenseCategories.list";
    if (categories || action === "customFields.listForWorkspace" || action === "customFields.listForProject") {
        if (categories) {
            if (!Array.isArray(observed?.categories)) return;
            if (Number.isInteger(observed.count) && predicted?.count !== observed.count) return ["count"];
            observed = observed.categories;
            predicted = predicted?.categories;
        }
        if (!Array.isArray(observed) || observed.some(row => !id(row?.id))) return;
        if (!Array.isArray(predicted) || predicted.length !== observed.length) return ["length"];
        if (!observed.length) return categories ? [] : undefined;
        const items = alignTargets(predicted, observed);
        if (!items) return ["id"];
        const differences = observed.flatMap((item, index) =>
            fieldDifferences(categories ? "expenseCategories.update" : "customFields.updateForWorkspace",
                items[index], item, kept) ?? []);
        return [...new Set(differences)];
    }
    if (action === "timeEntries.startTimer" || action === "timeEntries.deleteMany") {
        if (!Array.isArray(observed) || !observed.length || observed.some(r => !id(r.id))) return;
        if (!Array.isArray(predicted) || predicted.length !== observed.length) return ["id"];
        const items = alignTargets(predicted, observed);
        if (!items) return ["id"];
        const differences = observed.flatMap((item, index) =>
            fieldDifferences("timeEntries.update", items[index], item, kept) ?? []);
        return [...new Set(differences)];
    }
    const [family, verb] = action.split(".");
    if (!record(observed) || (family !== "customFields" && action !== "holidays.delete" &&
        !["projects.setMembers", "projects.updateMemberships", "projects.updateTemplate"].includes(action) &&
        action !== "timeOffPolicies.get" && action !== "timeOffPolicies.updateStatus" && action !== "expenseCategories.archive" && action !== "expenses.get" &&
        !["create", "createForUser", "duplicate", "update", "updateForUser", "updateToken"].includes(verb))) return;
    if (!mutationFields[family]) return;
    const names = [...mutationFields[family]];
    if (action === "projects.create") names.push("memberships");
    if (["projects.setMembers", "projects.updateMemberships", "projects.updateTemplate"].includes(action)) {
        names.push("workspaceId", "memberships", "hourlyRate", "costRate");
    }
    if (!["create", "createForUser", "createForWorkspace", "duplicate"].includes(verb)) names.push("id");
    const read = (item, key) => {
        const value = key.split(".").reduce((parent, part) => parent?.[part], item);
        if (["timeInterval.start", "timeInterval.end"].includes(key) && value != null) return Date.parse(value);
        if (key === "customFieldValues" && Array.isArray(value)) return value.map(field => field?.customFieldId);
        if (key === "memberships" && Array.isArray(value)) return value.map(m => [m.userId, m.membershipStatus]);
        return value;
    };
    const fields = names.filter((key) => {
        const value = read(observed, key);
        return value !== undefined && value !== "redacted" && value !== "Example" && !Number.isNaN(value);
    });
    const whole = fields.some(key => typeof read(observed, key) === "object") ? kept(predicted) : predicted;
    if (fields.length) return fields.filter((key) => {
        const value = read(observed, key);
        return !isDeepStrictEqual(read(typeof value === "object" ? whole : predicted, key), value);
    });
}

export function observedSupport(action, row, previous) {
    if (ok(row.status)) {
        if (/(?:^|-)(?:attempt|unconfirmed|unverified)(?:$|-)/.test(row.case) ||
            /unconfirmed|unverified/.test(row.observed)) return;
        return "supported";
    }
    if (row.status === 403) return "restricted";
    if (row.status === 400 && row.code === 501 && requests.has(action) &&
        ["required-field", "required-task", "required-tag", "required-description", "archived", "locked",
            "omission-refused", "refused-unchanged", "billable-refused-unchanged", "billable-create-refused"]
            .includes(row.observed)) return "restricted";
    if (row.status === 401 && action === "auditLogReport.search" && row.plan === "TRIAL" &&
        row.observed === "plan-feature-unavailable" && previous?.case === "audit-credential-control" &&
        previous.status === 200 && previous.method === "GET" && previous.path === "/workspaces/{workspaceId}" &&
        previous.request.path === row.request.path.split("/").slice(0, 3).join("/") &&
        ["settings", "role", "region", "tokenType", "plan"].every(key => previous[key] === row[key])) return "restricted";
}

function outcomes(action, row, previous, prediction, trial, permission, historical) {
    const actual = observedSupport(action, row, previous);
    const fields = trial.differences;
    const numeric = Number.isSafeInteger;
    return {
        http: numeric(prediction.http) ? prediction.http === row.status :
            historical ? "no-historical-rule" : trial.reason ?? "no-http-prediction",
        support: !actual ? "ambiguous-observation" : (permission ?? prediction).status === "unknown" ?
            (!historical && trial.reason) || "no-support-prediction" : (permission ?? prediction).status === actual,
        code: !numeric(row.code) ? "no-observed-code" : !numeric(prediction.code) ? "no-code-prediction" :
            prediction.code === row.code,
        transport: trial.reason ?? (trial.http === row.status),
        fields: fields ? fields.length === 0 : trial.reason ?? "no-comparable-write-fields",
    };
}

const ids = (value) => [value].flat().filter(id);
function writtenTo({ path, query = {}, body }, response) {
    const inputs = [body].flat();
    return new Set([...path.split("/").slice(3).filter(id), ...ids(query["time-entry-ids"]),
        ...inputs.flatMap(item => [...ids(item?.id), ...ids(item?.timeEntryIds)]),
        ...[response].flat().flatMap(item => ids(item?.id))]);
}

export function transientReply(rows, index) {
    const row = rows[index];
    // A row of the historical role matrix has no retained request, so no later row can be matched with it.
    if (!row.request) return { kind: "unexplained" };
    const { path } = row.request;
    const object = path.split("/").slice(3).findLast(id);
    const collection = !id(path.split("/").at(-1));
    function touches(other) {
        if (other.method === "GET" || (other.status >= 400 && other.status < 500)) return false;
        const { path: target } = other.request;
        return (collection && (target === path || target.startsWith(path + "/"))) ||
            Boolean(object && writtenTo(other.request, other.response).has(object));
    }
    for (let next = index + 1; next < rows.length; next++) {
        const other = rows[next];
        const same = other.method === row.method && other.role === row.role && other.settings === row.settings &&
            other.tokenType === row.tokenType && other.region === row.region && other.plan === row.plan && isDeepStrictEqual(other.request, row.request);
        if (same && ok(other.status)) {
            const created = object && rows.slice(0, index).some(prior => prior.method === "POST" && prior.status === 201 &&
                [prior.response].flat().some(item => item?.id === object));
            const hidden = row.status === 404 || (row.status === 400 && row.code === 501);
            if (hidden && created) return { kind: "transient-visibility", retry: next };
            if (row.status >= 500 || (row.status === 404 && collection)) return { kind: "transient-service", retry: next };
            return { kind: "other-retry", retry: next };
        }
        if (touches(other)) break;
    }
    return { kind: "unexplained" };
}

/** Without the behaviour model's claims, no answer has a citation beyond the emulator's own. */
const noClaims = { cite: () => undefined };

export const metrics = ["http", "support", "code", "transport", "fields"];

function provenance({ status, source, evidence, rule, derivedFrom }) {
    return { status, source, ...(evidence === "derived" && { evidence, rule, derivedFrom }) };
}

const unanswered = (reason) => ({ prediction: { status: "unknown", http: null, code: null }, trial: { reason } });

/** A row whose workspace, plan or settings no earlier read confirmed. It gets no answer, and the replay learns nothing from it. */
function elsewhere({ workspace }, action, { role, plan, settings, request }) {
    return Object.keys(workspace?.settings ?? {}).length > 0 && (action !== "workspaces.get" || role !== "owner") &&
        (workspace.plan !== plan || workspace.label !== settings || workspace.workspaceId !== request.path.split("/")[2]);
}

/** What the emulator says about one request, from the state that the earlier rows left. */
async function answered({ model, claims }, state, action, row, run, { body, withheld }) {
    const { role, entity: labeled } = row;
    const { workspace } = state;
    if (!workspace?.settings || !Object.keys(workspace.settings).length) return unanswered("no-prior-workspace-snapshot");
    let prediction, permission;
    const { plan } = workspace;
    const settings = state.callerSettings.get(role) ?? workspace.settings;
    const { region, tokenType } = row;
    const { method, request: { path, query } } = row;
    const request = { method, path, query, ...(body !== undefined && { body }) };
    const workspaceId = path.split("/")[2];
    const params = routeParams(row.path, path);
    const userId = state.actor.get(role);
    const seed = snapshot(state);
    const listed = workspace.listedTemplates.has(role);
    if (!listed && !seed.templates.length) delete seed.templates;
    if (["projects.updateTemplate", "projects.setMembers", "projects.updateMemberships"].includes(action)) {
        seed.projects = seed.projects.map(project => {
            if (project.id !== params.projectId || project.clientId !== "redacted" ||
                project.workspaceId !== workspaceId || !workspace.unlinked.has(project.id) ||
                workspace.unlinked.get(project.id) !== project.name) return project;
            const fresh = { ...project };
            delete fresh.clientId;
            return fresh;
        });
    }
    const now = dispatchClock(action, request, row.entity, row.observed?.startOffsetMs, run.recordedAt, settings);
    if (now === false) return unanswered("missing-or-conflicting-request-facts");
    const context = { role, plan, settings, region, tokenType,
        ...(workspace.recordedSettings && compact(settings) && { recordedSettings: workspace.recordedSettings }) };
    const creation = holdsRole(role, "team_manager") && /^(?:clients|projects)\./.test(action) ?
        state.switches.get(workspace.label + "/projects") : undefined;
    const wire = { ...context, workspaceId, userId, seed, ...(now && { now }),
        scope: { kiosk: settings.kioskEnabled, ...(creation !== undefined && { teamManagerCreation: creation }) } };
    if (role === "owner" && action === "timeEntries.delete" && state.entryReceipts.has(params.timeEntryId)) {
        wire.entryReceipt = state.entryReceipts.get(params.timeEntryId);
    }
    // An annotation names the facts of a plain request. Whether a task has assignees, or a new project has tasks, only the request says.
    if (labeled !== undefined && fullRequestRow(action, params, request, { role, userId, seed }) === false) {
        const entity = entityFor(state, action, row, settings, request);
        if (!entity) {
            return unanswered("missing-or-conflicting-request-facts");
        }
        prediction = model.predictClockifyResponse(action, { ...context, entity });
        const switches = ["kiosk", "teamManagerCreation", "managerEntryVisibility", "managerBillableEdit", "managedUser"];
        for (const key of switches) if (Object.hasOwn(entity, key)) wire.scope[key] = entity[key];
        if (typeof entity.managedUser === "boolean") {
            wire.scope.userId = params.userId ?? (action === "expenses.create" ? body?.userId :
                params.timeEntryId ? state.seed.entries.get(params.timeEntryId)?.userId :
                    state.seed.expenses.get(params.expenseId)?.userId);
        }
        if (action === "reports.weekly" && (body?.dateRangeStart || body?.dateRangeEnd)) {
            permission = { ...provenance(prediction), http: prediction.http, ...(prediction.httpSource && { httpSource: prediction.httpSource }) };
            prediction = model.predictClockifyRequest(request, wire);
        }
    } else if (action === "expenses.create" && role === "owner" && id(userId) && id(body?.userId) &&
        rosterAssignment(seed.users, userId, workspaceId)?.role === role &&
        expenseFacts("create", params, { ...request, body: withReceipt(body) }, wire, true)) {
        const subject = userId === body.userId ? "self" : "other";
        prediction = model.predictClockifyResponse(action, { ...context, entity: { subject, project: false, billable: false } });
    } else prediction = model.predictClockifyRequest(request, wire);
    let trial;
    if (reports.has(action) && userId && prediction.status !== "restricted" &&
        ![userId, ...(body?.users?.ids ?? [])].every(target => seed.users.some(user =>
            user.id === target && user.status === "ACTIVE" && Array.isArray(user.roles)))) {
        trial = { reason: "unrecorded-state" };
    } else if (withheld.length) {
        // The kept body is not the request that Clockify answered.
        trial = { reason: "request-body-withheld" };
    } else if (params.templateId && !listed && !state.seed.templates.has(params.templateId)) {
        // The emulator takes a template that its seed lacks as one that does not exist.
        trial = { reason: "unrecorded-state" };
    } else trial = await transport({ model, claims }, action, request, wire, workspace, params, unshown(state, row, params));
    // The amounts of a report depend on the currencies of the workspace.
    if (reports.has(action) && !workspace.singleUsd) trial.uncompared = true;
    return { prediction, permission, trial };
}

/**
 * The strict admission may have no HTTP status for a request. Then the emulator's own reply is the prediction. A request
 * that the emulator was not asked, or did not answer, has none: the recordings may agree about it, but that says nothing
 * about the emulator.
 */
function completed({ prediction, permission, trial }) {
    // The admission can know the answer to a request and not know the permission alone. The answer then decides both.
    if (prediction.http !== null) return { prediction, permission: permission?.status === "unknown" ? undefined : permission, decision: "recorded" };
    if (trial.http === undefined) return { prediction, permission };
    return {
        prediction: { status: ok(trial.http) ? "supported" : "restricted", http: trial.http, code: trial.code, source: trial.source,
            ...(trial.httpSource && { httpSource: trial.httpSource }),
            ...(trial.entryReceiptSource && { entryReceiptSource: trial.entryReceiptSource }) },
        // The admission's own answer about the permission stays scored.
        permission: [permission, provenance(prediction)].find(own => own && own.status !== "unknown"),
        decision: trial.modeled ? "model" : "recorded",
    };
}

/**
 * With `wanted`, a row of another operation only changes what the replay remembers. It gets no prediction. `source` is the
 * registered entry of the recording. It tells which keys the recorder kept.
 */
export async function* compareRecording({ run, source, historical = false, actionFor, model, claims = noClaims, wanted = () => true }) {
    const state = memory();
    const actors = historical ? undefined : callers(run, actionFor);
    for (const [index, row] of run.rows.entries()) {
        const action = actionFor(row);
        if ((row.status !== null && (!Number.isInteger(row.status) || row.status < 100 || row.status > 599)) ||
            (row.code != null && !Number.isSafeInteger(row.code)) ||
            (!historical && !/^\/workspaces\/0{20}\d{4}(?:\/|$)/.test(row.request?.path))) {
            throw new Error("invalid or unredacted recording row");
        }
        const role = row.role;
        const kind = historical ? "historical" : row.entity === undefined ? "request" : "entity";
        const skip = (reason) => ({ index, kind, action, role, http: row.status,
            results: Object.fromEntries(metrics.map((key) => [key, reason])) });
        if (row.status === null) {
            yield skip(historical ? "prerequisite-missing" : "no-response");
            continue;
        }
        const ignored = historical || elsewhere(state, action, row);
        if (!historical) Object.assign(state, actors(index));
        if (!wanted(action)) {
            if (!ignored) remember(state, action, row, run);
            yield skip("not-selected");
            continue;
        }
        let reply, withheld = [];
        if (historical) {
            reply = { trial: { reason: "historical-no-wire-request" }, prediction: model.predictClockifyResponse(action,
                { role, plan: row.plan, region: "global", tokenType: "apiKey", historical: { profile: row.profile, case: row.case } }) };
        } else {
            const mode = source ? projection(source, row, run.settings) : {};
            if (source) mode.unretained = unretained(run.recordedAt, mode.reports);
            const sent = sentBody(row, mode, index);
            ({ withheld } = sent);
            reply = ignored ? unanswered("unverified-workspace-change") : await answered({ model, claims }, state, action, row, run, sent);
            if (!ignored) remember(state, action, row, run);
        }
        // The row itself disproves another status. Only an answer that equals the recorded one needs a second row that shows it.
        if (reply.trial.modeled && !reply.trial.source && reply.trial.http === row.status) reply.trial = { reason: "uncited-answer" };
        const { trial } = reply;
        if (!["supported", "restricted", "unknown"].includes(reply.prediction.status) ||
            (reply.prediction.action && reply.prediction.action !== action)) throw new Error("invalid benchmark prediction");
        const { prediction, permission, decision } = historical ? { ...reply, decision: "recorded" } : completed(reply);
        const kept = source && !historical ? asRecorded(source, row, run) : data => data;
        if (trial.totalTarget && ok(row.status) && ok(trial.http)) trial.differences = durationDifferences(trial, row);
        else if (ok(row.status) && trial.http && !trial.uncompared) trial.differences = reports.has(action) ?
            reportDifferences(action, trial, row, kept) : drafts.has(action) || action === copy ?
                invoiceDifferences(action, trial, row, kept) : fieldDifferences(action, trial.body, row.response, kept);
        const results = outcomes(action, row, run.rows[index - 1], prediction, trial, permission, historical);
        yield {
            index, kind, action, role,
            ...(results.http === false && { transient: transientReply(run.rows, index) }),
            http: row.status, code: row.code ?? null,
            support: observedSupport(action, row, run.rows[index - 1]) ?? null,
            predicted: { ...provenance(prediction), http: prediction.http, code: prediction.code,
                ...(prediction.httpSource && { httpSource: prediction.httpSource }),
                ...(prediction.entryReceiptSource && { entryReceiptSource: prediction.entryReceiptSource }) },
            permission, ...(results.http === true || results.http === false ? { decision } : {}),
            transport: trial.http ?? null, transportSource: trial.source, ...(trial.modeled && { transportModeled: true }),
            ...(trial.httpSource && { transportHttpSource: trial.httpSource }),
            ...(trial.entryReceiptSource && { transportEntryReceiptSource: trial.entryReceiptSource }),
            differingFields: trial.differences, ...(withheld.length && { withheld }),
            results,
        };
    }
}
