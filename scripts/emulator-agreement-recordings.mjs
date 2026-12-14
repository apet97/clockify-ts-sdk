// Translate recordings into public testkit inputs. No row under test, case
// outcome, operation ID, fixture name or evidence pointer goes to the model.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { assignedTask, conflictingCaller, outsideTaskControls, rosterAssignment, timerStartAt } from "../testkit/emulator-controls.mjs";
import { changedEntries, entrySettings, manualPostShape, ownerDeleteShape, rememberEntryReceipt } from "../testkit/emulator-entry-controls.mjs";
import { expenseFacts, expenseInput } from "../testkit/emulator-expenses.mjs";
import { fieldDefaults, fieldRequest } from "../testkit/emulator-fields.mjs";
import { fieldInstant } from "../testkit/entry-shapes.mjs";
import { lockProfile } from "../testkit/fixtures.mjs";

const ok = (status) => status >= 200 && status < 300;
const record = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const id = (x) => typeof x === "string" && /^0{20}\d{4}$/.test(x);
const roles = ["owner", "team_manager", "project_manager", "member"];
const reports = new Set(["reports.summary", "reports.detailed", "reports.weekly"]);
const drafts = new Set(["invoices.create", "invoices.get", "invoices.update", "invoices.updateStatus",
    "invoices.delete", "invoices.filter", "invoicePayments.list"]);
const compactKeys = Object.keys(lockProfile);
const compact = (settings) => record(settings) && Object.keys(settings).length === compactKeys.length &&
    compactKeys.every(key => Object.hasOwn(settings, key));

// The source-only model loader and the benchmark must make the same
// decision even if a validation filename and its manifest label disagree.
export function partition({ cassette, feature }) {
    if (cassette === "spec/evidence/role-access-matrix.json") return "historical";
    if (feature.includes("validation") || /-holdout-|\/(?:capabilities-validation-|reports-measures-subjects-verify-)/.test(cassette)) {
        return "heldOut";
    }
    if (/^testkit-(?:timing|totals)(?:-incomplete)?$/.test(feature)) return "timing";
    if (feature === "capabilities-incomplete") return "interrupted";
    return ["capabilities", "testkit", "reports"].includes(feature) ? "training" : "other";
}

// Only the registered recorder may identify a legacy snapshot. Check the
// exact projection and the recorder's profile digest, never just a key count.
export function recordedProfile(run, row) {
    const { response, settings: label, plan, request } = row;
    const settings = run.settings[label];
    const raw = entrySettings(response?.workspaceSettings);
    const projected = entrySettings(settings);
    // Some legacy responses kept only a subset. A retained value cannot
    // contradict the named profile, even on a second read of the same label.
    if (!record(projected) || !record(raw) ||
        (response.id !== undefined && response.id !== request.path.split("/")[2]) ||
        (response.featureSubscriptionType !== undefined && response.featureSubscriptionType !== plan) ||
        Object.keys(raw).some(key => Object.hasOwn(projected, key) && !isDeepStrictEqual(raw[key], projected[key]))) return {};
    if (run.schemaVersion === 1 && compact(settings) &&
        label === "profile-" + createHash("sha256").update(JSON.stringify(settings)).digest("hex").slice(0, 12)) {
        return { settings, recordedSettings: "0.11" };
    }
    return { settings };
}
const entityKeys = new Set([
    "addonFilter", "approvalState", "approved", "archived", "billable", "changes", "changesBillable",
    "checkboxDefault", "customFieldChecked", "customFieldSupplied", "description", "empty", "fieldOverride",
    "fieldStatus", "fieldTarget", "fieldType", "groupOnly", "invoiceStatus", "invoiced", "kiosk", "locked",
    "managed", "managedUser", "managerBillableEdit", "managerEntryVisibility", "measure", "mode", "notifyUsers",
    "onlyAdminCanEdit", "policyScope", "project", "projectMember", "published", "receipt", "recurring",
    "requiredCustomField", "running", "subject", "tag", "task", "taskStatus", "teamManagerCreation", "template",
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
        if (!op || !roles.includes(row.role) || (row.operationId && row.operationId !== op.operationId)) {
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
]);

// The recorder assigns new placeholders in each file. Never carry an identity,
// setting, manager override or seed across a file boundary.
function memory() {
    return {
        actor: new Map(), callerSettings: new Map(), entryInputs: new Map(), switches: new Map(), deleted: new Set(),
        workspace: undefined, unverifiedTasks: new Set(), entryReceipts: new Map(),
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

// Clockify can return a blank description on an in-progress GET after a
// POST with no description. The recorder masks blanks and arbitrary text
// alike as "Example". Recover only a verified omission on that exact timer.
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

// The recorder omits notes, quantity and category from expense DTOs. A
// successful no-file POST retains the category and submitted amount. Carry
// those two inputs forward only while the target and its other facts agree.
function savedExpense(state, verb, params, body, item) {
    if (item.workspaceId !== params.workspaceId || (params.expenseId && params.expenseId !== item.id)) return;
    if (verb === "create") {
        const category = state.seed.expenseCategories.get(body?.categoryId);
        if (expenseInput(verb, body, true) && category?.workspaceId === item.workspaceId && category.archived === false &&
            item.userId === body.userId && item.date === body.date && item.billable === body.billable &&
            (item.categoryId === undefined || item.categoryId === body.categoryId) &&
            item.fileId === null && item.taskId === null && item.projectId === null && item.locked === false) {
            return { categoryId: body.categoryId, quantity: body.amount, ...item };
        }
        return item;
    }
    const prior = state.seed.expenses.get(item.id);
    if (!prior || !["workspaceId", "userId", "date", "locked", "fileId", "projectId", "taskId"]
        .every(key => item[key] === prior[key]) || !id(prior.categoryId) || prior.quantity !== 1 ||
        (item.categoryId !== undefined && item.categoryId !== prior.categoryId)) return item;
    // Some GET projections omit billability. Reads cannot mutate the earlier
    // explicit false value. A changed value or a partial PUT invalidates it.
    if (item.billable !== prior.billable && (verb !== "get" || Object.hasOwn(item, "billable"))) return item;
    if (verb === "update" && (!expenseInput(verb, body, true) || body.userId !== prior.userId ||
        body.categoryId !== prior.categoryId || body.amount !== prior.quantity || body.date !== prior.date)) return item;
    return { categoryId: prior.categoryId, quantity: prior.quantity, billable: prior.billable, ...item };
}

function remember(state, action, row, run, index) {
    const { response, role, status, entity, request } = row;
    if (role === "team_manager" && typeof entity?.teamManagerCreation === "boolean" &&
        ["projects.create", "tasks.create"].includes(action)) {
        state.switches.set(row.settings + "/" + action.split(".")[0], entity.teamManagerCreation);
    }
    if (!ok(status)) return;
    if (action.startsWith("timeEntries.") && state.workspace?.confirmed &&
        row.settings === state.workspace.label && row.plan === state.workspace.plan &&
        request.path.split("/")[2] === state.workspace.workspaceId) {
        const params = routeParams(row.path, request.path);
        // Only the owner's DELETE uses a prior confirmation. Another user's
        // read cannot supply it, but their successful edit invalidates it.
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
            const singleUsd = response?.id === workspaceId && response.currencies?.length === 1 &&
                response.currencies[0].code === "USD" && response.currencies[0].isDefault === true;
            const profile = recordedProfile(run, row);
            if (!profile.settings) {
                Object.assign(state, memory());
                return;
            }
            const raw = response?.workspaceSettings;
            const confirmed = record(raw) && response.id === workspaceId && response.featureSubscriptionType === row.plan &&
                isDeepStrictEqual(entrySettings(profile.settings), entrySettings(raw)) &&
                (!compact(raw) || profile.recordedSettings === "0.11");
            if (!confirmed) state.entryReceipts.clear();
            state.workspace = { ...profile, plan: row.plan, label: row.settings, workspaceId, singleUsd, confirmed,
                currencyId: singleUsd ? response.currencies[0].id : undefined, createdClients: new Set(),
                createdProjects: same && confirmed ? current.createdProjects : new Set(),
                unlinked: same && confirmed ? current.unlinked : new Map(),
                emptyTemplates: same && confirmed ? current.emptyTemplates : new Set(),
                createdTasks: same && confirmed ? current.createdTasks : new Map() };
        } else if (same) {
            // The owner and this actor can receive different values for
            // the same workspace flag. Use a complete, prior response by
            // this caller only, never a later verification or another role.
            const own = response?.workspaceSettings;
            state.callerSettings.delete(role);
            if (status === 200 && response?.id === workspaceId && response.featureSubscriptionType === row.plan &&
                record(own) && Object.keys(current.settings).every((key) => Object.hasOwn(own, key)) &&
                !JSON.stringify(own).includes('"redacted"')) state.callerSettings.set(role, own);
        }
        return;
    }
    const [family, verb] = action.split(".");
    // A prior GET of an existing project cannot establish a complete
    // time history. Start comparing totals only for new local targets.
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
    // A line, payment or status change can invalidate a previous empty
    // draft even when the response omitted the affected fields. Keep its
    // identity so an incomplete snapshot cannot be read as an empty list.
    if (family === "invoiceItems" || family === "invoicePayments" || action === "invoices.updateStatus") {
        const { invoiceId } = routeParams(row.path, request.path);
        const unchanged = action === "invoices.updateStatus" && request.body?.invoiceStatus === "UNSENT" &&
            state.seed.invoices.get(invoiceId)?.status === "UNSENT";
        const empty = action === "invoicePayments.list" && Array.isArray(response) && !response.length && row.lastPage === true;
        if (!unchanged && !empty && id(invoiceId) && !state.deleted.has("invoices/" + invoiceId)) {
            state.seed.invoices.set(invoiceId, { id: invoiceId });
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
    if (family === "templateDeprecated") {
        // A filtered empty page cannot prove that a caller has no templates.
        const prior = state.workspace?.emptyTemplates;
        if (prior && role && state.actor.has(role)) {
            if (verb === "getTemplates" && !Object.keys(request.query).length && row.lastPage !== false &&
                Array.isArray(response) && !response.length) prior.add(role);
            else if (verb !== "getTemplates" || response?.length) prior.delete(role);
        }
        return;
    }
    if (family === "projects" && row.method !== "GET" &&
        !["create", "updateTemplate", "setMembers", "updateMemberships"].includes(verb)) {
        state.workspace?.unlinked.delete(routeParams(row.path, request.path).projectId);
    }
    if (action === "memberProfiles.get") return;
    if (action === "memberProfiles.update" || action === "users.updateUserCustomFieldValue") {
        // Only a successful earlier write for this exact target can seed a
        // value. GETs are independent comparisons, never an answer key.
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
    const objects = state.seed[collections.get(family)];
    if (!objects) return;
    if (action === "timeEntries.create") rememberActor(state, role, response?.userId);
    if (action === "sharedReports.create" && request.body?.isPublic === false && response?.isPublic === false &&
        response.type === "SUMMARY" && response.workspaceId === request.path.split("/")[2]) {
        rememberActor(state, role, response.userId);
    }
    if (action === "users.list" && Array.isArray(response)) {
        const owner = response.find(user => user?.status === "ACTIVE" && Array.isArray(user.roles) &&
            user.roles.some(binding => binding?.role === "WORKSPACE_OWN"));
        if (owner && rosterAssignment(response, owner.id, request.path.split("/")[2])?.role === "owner") {
            rememberActor(state, "owner", owner.id);
        }
    }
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
    if (verb === "delete" || verb === "deleteForWorkspace" || action === "scheduling.deleteRecurring") {
        return remove(request.path.split("/").at(-1));
    }
    if (family === "scheduling" && !["list", "createRecurring", "updateRecurring", "changeRecurringPeriod", "copy"].includes(verb)) return;
    if (action === "timeEntries.deleteMany") {
        for (const key of request.query["time-entry-ids"] ?? []) remove(key);
        return;
    }
    const data = action === "expenseCategories.list" ? response?.categories :
        action === "webhooks.list" ? response?.webhooks :
        action === "sharedReports.list" ? response?.reports : response;
    for (const item of Array.isArray(data) ? data : [data]) {
        // A lagging list response must not reintroduce a confirmed deletion
        // into the authoritative local state for a later write.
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
            // These projections do not include assignments. Keep a complete
            // earlier roster. Missing roles never establish member access.
            objects.set(item.id, { ...objects.get(item.id), ...item });
            continue;
        }
        if (family === "scheduling") {
            // A list omits the recurrence and publication flags. Preserve earlier
            // confirmations. A partial view on its own cannot establish a draft.
            objects.set(item.id, { ...objects.get(item.id), ...item });
            continue;
        }
        if (family === "customFields") {
            const params = routeParams(row.path, request.path);
            if (item.workspaceId !== params.workspaceId || (params.customFieldId && item.id !== params.customFieldId)) continue;
            const prior = objects.get(item.id);
            // A project lookup alone cannot establish a workspace definition.
            if (params.projectId && (!prior || prior.type !== item.type || prior.status !== item.status ||
                prior.name !== item.name || prior.required !== item.required)) continue;
            objects.set(item.id, { ...fieldDefaults(verb, params, request.body, item, prior), ...item });
            continue;
        }
        if (action === "sharedReports.list") {
            // The list omits creator and workspace. A prior matching
            // receipt is the only proof of ownership for later writes.
            const prior = objects.get(item.id);
            if (!prior || prior.workspaceId !== request.path.split("/")[2] ||
                !id(prior.userId) || (item.userId != null && item.userId !== prior.userId)) continue;
            objects.set(item.id, { ...prior, ...item });
            continue;
        }
        if (family === "timeEntries") {
            if (!item.timeInterval || !id(item.userId)) continue;
            if (["create", "createForUser", "update"].includes(verb)) {
                state.entryInputs.set(item.id, request.body);
            }
        }
        if (family === "tasks") {
            // Null in a list is a projection of an untimed task. It does not
            // overwrite the last detail duration from the same project.
            const prior = objects.get(item.id);
            if (verb === "list" && item.duration === null && prior?.duration === "PT0S" &&
                item.projectId === prior.projectId) {
                objects.set(item.id, { ...item, duration: prior.duration });
            } else objects.set(item.id, item);
            // Redaction can omit assignees. After an assignment request,
            // absence from a later DTO cannot prove the task is open again.
            if (assignedTask(request.body) || assignedTask(item)) state.unverifiedTasks.add(item.id);
            else if (item.assigneeId === null && [item.assigneeIds, item.userGroupIds].every(ids =>
                Array.isArray(ids) && !ids.length)) state.unverifiedTasks.delete(item.id);
            continue;
        }
        objects.set(item.id, action === "timeEntries.listForUser" ? timerRead(state, row, item) : item);
    }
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
        // The recorder replaces arbitrary text (including blanks) with Example.
        if (typeof value === "string" && value !== "Example") return value.trim().length > 0;
    } else if (key === "tag") {
        if (Array.isArray(value) && value.every(id)) return value.length > 0;
    } else if (id(value)) return true;
}

// The timer recorder measured startOffsetMs on the client immediately
// before dispatch. Reconstruct that instant only for the two verified
// inputs. No response fields, server dates or later rows enter this clock.
function dispatchClock(action, { method, body }, entity, offset, recordedAt, settings) {
    const label = entity?.timerStart;
    const start = action === "timeEntries.create" && method === "POST" && body?.start && body.end == null;
    if (label === undefined && offset === undefined) {
        // Never substitute the emulator's default clock for a missing measurement.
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

function snapshot(state) {
    return Object.fromEntries(Object.entries(state.seed).map(([key, values]) => [key, [...values.values()]]));
}

// A self POST has no actor ID in the request. Confirm its saved user
// against the earlier roster for training. This never establishes an
// actor for prediction or fetch before the POST actually succeeds.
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
    if (outsideTaskControls(action, params, request, seed, state.unverifiedTasks)) return;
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

// Build-only adapter for registered training files. Match the target to
// prior reads or writes before looking at the current operation's outcome.
export function* entryReceipts(run, actionFor) {
    const state = memory();
    for (const [index, row] of run.rows.entries()) {
        const action = actionFor(row);
        const receipt = entryControl(state, action, row, index);
        if (receipt) yield receipt;
        remember(state, action, row, run, index);
    }
}

// A successful setup request can support an exact emulator operation even
// when it was not one of the SDK's permission comparisons. Only compare the
// reply after deriving the control from the request and preceding snapshots.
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

// Early recordings omitted some target facts. Fill them only from this input
// or a strictly earlier read/write, never by searching for a matching decision.
function entityFor(state, action, { entity, role, settings: label }, settings, request) {
    if (!record(entity) || Object.keys(entity).some(key => !entityKeys.has(key))) return;
    const result = { ...entity };
    function complete(key, value) {
        if (Object.hasOwn(result, key) && result[key] !== value) return false;
        result[key] = value;
        return true;
    }
    const { body, path, query } = request;
    const target = path.split("/").at(-1);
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
    if (role === "team_manager") {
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
// Re-execute independent, single-request trials on the public in-memory
// transport. No preloaded response, request index, case, or target outcome.
async function transport(model, action, request, context, workspace, pathParams) {
    // Expense forms omit the submitted notes and any file bytes. Do not
    // turn a projected JSON object into a synthetic multipart request.
    if (action === "expenses.create" || action === "expenses.update") return { reason: "expense-form-redacted" };
    // The built-in user and category fixtures cannot establish a target.
    if (pathParams.expenseId && action.startsWith("expenses.")) {
        const target = context.seed.expenses.find(item => item.id === pathParams.expenseId);
        if (!target || !context.seed.users.some(user => user.id === target.userId) ||
            (action !== "expenses.downloadReceipt" && !context.seed.expenseCategories.some(item => item.id === target.categoryId))) {
            return { reason: "transport-abstained" };
        }
    }
    if (!context.userId || conflictingCaller(context.seed.users, context.userId, context.role, context.workspaceId)) {
        return { reason: "actor-not-established" };
    }
    if (drafts.has(action) && (!workspace.confirmed || !workspace.singleUsd || !id(workspace.currencyId))) {
        return { reason: "transport-abstained" };
    }
    // The local client's empty invoice collection establishes absence
    // only if the recording created the client here too.
    if (action === "invoices.filter" && request.body?.clients &&
        !workspace.createdClients.has(request.body.clients.ids?.[0])) return { reason: "transport-abstained" };
    const emulator = model.createClockifyEmulator({ ...context, rateLimit: false });
    if (drafts.has(action)) {
        // Keep the recorded client's currency reference intact. Use only
        // the owner's earlier currency ID, never the current invoice.
        emulator.workspace.currencies[0].id = workspace.currencyId;
    }
    const params = new URLSearchParams();
    for (const [key, values] of Object.entries(request.query)) {
        for (const value of Array.isArray(values) ? values : [values]) params.append(key, value);
    }
    const response = await emulator.fetch(request.path + (params.size ? "?" + params : ""), {
        method: request.method,
        ...(request.body !== undefined && {
            headers: { "content-type": "application/json" }, body: JSON.stringify(request.body),
        }),
    });
    const kind = response.headers.get("X-Clockify-Emulator");
    if (kind === "unknown") return { reason: "transport-abstained" };
    if (kind !== "observed") return { reason: "synthetic-transport" };
    const requestLog = emulator.requests.at(-1);
    if (requestLog?.action !== action) throw new Error("transport matched a different operation");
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
    const text = ok(response.status) && compareBody ? await response.text() : "";
    return { http: response.status, source: requestLog.source, totalTarget, body: text ? JSON.parse(text) : null,
        entryReceiptSource: requestLog.entryReceiptSource,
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

function invoiceDifferences(action, trial, row) {
    if (!ok(trial.http)) return;
    const { response } = row;
    if (action === "invoicePayments.list" || action === "invoices.filter") {
        const filtered = action === "invoices.filter";
        const items = filtered ? response?.invoices : response;
        if (!Array.isArray(items)) return;
        const predicted = filtered ? trial.body?.invoices : trial.body;
        const differences = [];
        if (!isDeepStrictEqual(items, predicted)) differences.push(filtered ? "invoices" : "payments");
        if (filtered && response.total !== trial.body?.total) differences.push("total");
        if (row.lastPage !== undefined && String(row.lastPage) !== trial.lastPage) differences.push("Last-Page");
        return differences;
    }
    if (!record(response)) return;
    // New IDs belong to the emulator. All existing references must match.
    const keys = ["clientId", "currency", "userId", "status", "amount", "paid", "items",
        "containsImportedTimes", "containsImportedExpenses"];
    if (action !== "invoices.create") keys.push("id");
    const retained = keys.filter(key => Object.hasOwn(response, key) && response[key] !== "redacted");
    if (retained.length) return retained.filter(key => !isDeepStrictEqual(response[key], trial.body?.[key]));
}

// Compare every retained value in the report sections, including absent
// amounts, per-day currency visibility and nested groups. Masked IDs and
// names carry no comparable value and are never part of the published log.
function reportDifferences(action, trial, row) {
    if (!ok(trial.http) || !Array.isArray(row.response?.totals)) return;
    const keys = action === "reports.detailed" ? ["totals", "timeentries"] :
        action === "reports.weekly" ? ["totals", "groupOne", "totalsByDay"] : ["totals", "groupOne"];
    const retained = (items) => items === undefined ? undefined :
        JSON.parse(JSON.stringify(items, (key, value) =>
            value === "redacted" || (key === "name" && value === "Example") ? undefined : value));
    const differences = keys.filter((key) => !isDeepStrictEqual(retained(row.response?.[key]), retained(trial.body?.[key])));
    if (row.lastPage !== undefined && String(row.lastPage) !== trial.lastPage) differences.push("Last-Page");
    return differences;
}

// Pair retained target IDs once each. Reordering is harmless, but a
// repeated result must not stand in for a missing target in either list.
function alignTargets(predicted, observed) {
    const byId = Map.groupBy(predicted, row => row?.id);
    const aligned = observed.map(row => byId.get(row.id)?.shift());
    if (aligned.every(Boolean)) return aligned;
}

function assignmentDifferences(action, predicted, observed) {
    if (!Array.isArray(observed) || observed.some(row => !id(row?.id))) return;
    if (!Array.isArray(predicted) || predicted.length !== observed.length) return ["length"];
    const generated = action === "scheduling.copy" || action === "scheduling.createRecurring";
    if (generated && observed.length !== 1) return;
    const items = generated ? predicted : alignTargets(predicted, observed);
    if (!items) return ["id"];
    const differences = new Set();
    for (const [index, row] of observed.entries()) {
        const result = items[index];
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

function fieldDifferences(action, predicted, observed) {
    if (action === "balanceAssignment.getBalanceAssignmentsForUserAndPolicy" && Array.isArray(observed)) {
        return isDeepStrictEqual(predicted, observed) ? [] : ["assignments"];
    }
    if (action === "balances.listForPolicy" && Number.isInteger(observed?.count)) {
        return predicted?.count === observed.count ? [] : ["count"];
    }
    if (action.startsWith("memberProfiles.")) {
        // The name is a placeholder. Score only the retained field array.
        if (!Array.isArray(observed?.userCustomFieldValues)) return;
        return isDeepStrictEqual(predicted?.userCustomFieldValues, observed.userCustomFieldValues) ? [] : ["userCustomFieldValues"];
    }
    if (action === "users.updateUserCustomFieldValue") {
        if (id(observed?.customFieldId) && id(observed.userId) && typeof observed.value === "string" && observed.value !== "redacted") {
            return ["customFieldId", "userId", "value"].filter(key => predicted?.[key] !== observed[key]);
        }
        return;
    }
    if (action.startsWith("scheduling.")) return assignmentDifferences(action, predicted, observed);
    const categories = action === "expenseCategories.list";
    if (categories || action === "customFields.listForWorkspace" || action === "customFields.listForProject") {
        if (categories) {
            // A page count by itself doesn't identify the initial local categories.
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
                items[index], item) ?? []);
        return [...new Set(differences)];
    }
    if (action === "timeEntries.startTimer" || action === "timeEntries.deleteMany") {
        if (!Array.isArray(observed) || !observed.length || observed.some(r => !id(r.id))) return;
        if (!Array.isArray(predicted) || predicted.length !== observed.length) return ["id"];
        const items = alignTargets(predicted, observed);
        if (!items) return ["id"];
        const differences = observed.flatMap((item, index) =>
            fieldDifferences("timeEntries.update", items[index], item) ?? []);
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
    if (fields.length) return fields.filter((key) => !isDeepStrictEqual(read(predicted, key), read(observed, key)));
}

// A raw 400, 401, 404 or 500 alone gives no support verdict. Retain its
// HTTP comparison even when the separate capability comparison must abstain.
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

function outcomes(action, row, previous, prediction, trial, permission, unmodeled) {
    const actual = observedSupport(action, row, previous);
    const fields = trial.differences;
    const numeric = Number.isSafeInteger;
    return {
        http: numeric(prediction.http) ? prediction.http === row.status : unmodeled ?? "no-http-prediction",
        support: !actual ? "ambiguous-observation" : (permission ?? prediction).status === "unknown" ?
            "no-support-prediction" : (permission ?? prediction).status === actual,
        code: !numeric(row.code) ? "no-observed-code" : !numeric(prediction.code) ? "no-code-prediction" :
            prediction.code === row.code,
        transport: trial.reason ?? (trial.http === row.status),
        fields: fields ? fields.length === 0 : trial.reason ?? "no-comparable-write-fields",
    };
}

export const metrics = ["http", "support", "code", "transport", "fields"];

export async function* compareRecording({ run, historical = false, actionFor, model }) {
    const state = memory();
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
        let prediction, permission, unmodeled;
        let trial = { reason: "historical-no-wire-request" };
        if (historical) {
            prediction = model.predictClockifyResponse(action, { role, plan: row.plan, region: "global",
                tokenType: "apiKey", historical: { profile: row.profile, case: row.case } });
        } else {
            // The recorder writes the result of the owner's workspace GET back
            // onto that same row. Use only the preceding workspace snapshot.
            const workspace = state.workspace;
            if (!workspace || !workspace.settings || !Object.keys(workspace.settings).length) {
                yield skip("no-prior-workspace-snapshot");
                remember(state, action, row, run);
                continue;
            }
            const { plan } = workspace;
            const settings = state.callerSettings.get(role) ?? workspace.settings;
            if ((action !== "workspaces.get" || role !== "owner") &&
                (plan !== row.plan || workspace.label !== row.settings || workspace.workspaceId !== row.request.path.split("/")[2])) {
                yield skip("unverified-workspace-change");
                continue;
            }
            const { region, tokenType } = row;
            const { method, request: { path, query, body } } = row;
            const request = { method, path, query, ...(body !== undefined && { body }) };
            const workspaceId = path.split("/")[2];
            const params = routeParams(row.path, path);
            if (row.entity?.subject === "self" && params.userId) {
                rememberActor(state, role, params.userId);
            }
            if (action === "reports.weekly" && row.entity?.subject === "self" &&
                body?.users?.contains === "CONTAINS" && body.users.ids?.length === 1) {
                rememberActor(state, role, body.users.ids[0]);
            }
            const userId = state.actor.get(role);
            const seed = snapshot(state);
            if (workspace.emptyTemplates.has(role)) seed.templates = [];
            if (["projects.updateTemplate", "projects.setMembers", "projects.updateMemberships"].includes(action)) {
                // Only this recording's earlier client-free creation establishes
                // the omitted link. A masked ID is not itself evidence of absence.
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
            if (now === false || outsideTaskControls(action, params, request, seed, state.unverifiedTasks)) {
                yield skip("missing-or-conflicting-request-facts");
                remember(state, action, row, run);
                continue;
            }
            const context = { role, plan, settings, region, tokenType,
                ...(workspace.recordedSettings && compact(settings) && { recordedSettings: workspace.recordedSettings }) };
            const wire = { ...context, workspaceId, userId, seed, ...(now && { now }), scope: { kiosk: settings.kioskEnabled } };
            if (role === "owner" && action === "timeEntries.delete" && state.entryReceipts.has(params.timeEntryId)) {
                wire.entryReceipt = state.entryReceipts.get(params.timeEntryId);
            }
            if (kind === "entity") {
                const entity = entityFor(state, action, row, settings, request);
                if (!entity) {
                    yield skip("missing-or-conflicting-request-facts");
                    remember(state, action, row, run);
                    continue;
                }
                prediction = model.predictClockifyResponse(action, { ...context, entity });
                const switches = ["kiosk", "teamManagerCreation", "managerEntryVisibility", "managerBillableEdit", "managedUser"];
                for (const key of switches) if (Object.hasOwn(entity, key)) wire.scope[key] = entity[key];
                if (typeof entity.managedUser === "boolean") {
                    // Bind the relationship to this request's known user.
                    // For edits and deletes only an earlier row can supply it.
                    wire.scope.userId = params.userId ?? (action === "expenses.create" ? body?.userId :
                        params.timeEntryId ? state.seed.entries.get(params.timeEntryId)?.userId :
                            state.seed.expenses.get(params.expenseId)?.userId);
                }
                // The permission context has no date range. Score the wire
                // status of every dated weekly request via its actual input.
                if (action === "reports.weekly" && (body?.dateRangeStart || body?.dateRangeEnd)) {
                    permission = { status: prediction.status, source: prediction.source };
                    prediction = model.predictClockifyRequest(request, wire);
                    if (!userId) unmodeled = "weekly-actor-not-established";
                    else if (permission.status !== "unknown") unmodeled = "weekly-request-not-modeled";
                }
            } else if (action === "expenses.create" && role === "owner" && id(userId) && id(body?.userId) &&
                rosterAssignment(seed.users, userId, workspaceId)?.role === role &&
                expenseFacts("create", params, request, wire, true)) {
                // Unlabelled setups retain the permission inputs even when
                // redaction prevents us from exercising the multipart form.
                const subject = userId === body.userId ? "self" : "other";
                prediction = model.predictClockifyResponse(action, { ...context, entity: { subject, project: false, billable: false } });
            } else {
                prediction = model.predictClockifyRequest(request, wire);
                // Diagnose a gap using only the history available at dispatch.
                // A confirmation alone would not guarantee a match.
                if (prediction.status === "unknown" && action === "timeEntries.delete" && role === "owner" &&
                    !wire.entryReceipt && seed.entries.some(entry => entry.id === params.timeEntryId)) {
                    unmodeled = "unconfirmed-owner-delete";
                }
            }
            // Never let the emulator's built-in USD workspace or role fixtures
            // supply facts missing from the earlier calls in this recording.
            if (reports.has(action) && userId && prediction.status !== "restricted" && (!workspace.singleUsd ||
                ![userId, body?.users?.ids?.[0]].every(target => seed.users.some(user =>
                    user.id === target && user.status === "ACTIVE" && Array.isArray(user.roles))))) {
                trial = { reason: "transport-abstained" };
            } else trial = await transport(model, action, request, wire, workspace, params);
            remember(state, action, row, run);
        }
        if (!["supported", "restricted", "unknown"].includes(prediction.status) ||
            (prediction.action && prediction.action !== action)) throw new Error("invalid benchmark prediction");
        if (prediction.status === "unknown" && !unmodeled) {
            if (historical) unmodeled = "no-historical-rule";
            else if (kind === "request" && !prediction.entity) unmodeled = "unmodeled-request-or-target";
            else unmodeled = "no-matching-context";
        }
        if (trial.totalTarget && ok(row.status) && ok(trial.http)) trial.differences = durationDifferences(trial, row);
        else if (ok(row.status) && trial.http) trial.differences = reports.has(action) ?
            reportDifferences(action, trial, row) : drafts.has(action) ?
                invoiceDifferences(action, trial, row) : fieldDifferences(action, trial.body, row.response);
        yield {
            index, kind, action, role,
            http: row.status, code: row.code ?? null,
            support: observedSupport(action, row, run.rows[index - 1]) ?? null,
            predicted: { status: prediction.status, http: prediction.http, code: prediction.code, source: prediction.source,
                ...(prediction.entryReceiptSource && { entryReceiptSource: prediction.entryReceiptSource }) },
            permission,
            transport: trial.http ?? null, transportSource: trial.source,
            ...(trial.entryReceiptSource && { transportEntryReceiptSource: trial.entryReceiptSource }),
            differingFields: trial.differences,
            results: outcomes(action, row, run.rows[index - 1], prediction, trial, permission, unmodeled),
        };
    }
}
