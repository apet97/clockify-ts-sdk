import { isDeepStrictEqual } from "node:util";
import { matchRoute, predictClockifyRequest, emulatorEvidence, emulatorProfile, measuredDefaultVisibility } from "./emulator-admission.mjs";
import { changedEntries, rememberEntryReceipt } from "./emulator-entry-controls.mjs";
import { expenseForm } from "./emulator-expenses.mjs";
import { inputRefusal, storedInput } from "./emulator-input-limits.mjs";
import { activeMembership, assertNever } from "./entry-shapes.mjs";
import { emulatorPlans, environmentPatch, expiredTokenBody, roleBindings } from "./emulator-environment.mjs";
import { bodyRefusal, ownerStatedRefusal, planAnswer, planFeatures, refuseUnavailableSettings } from "./emulator-plans.mjs";
import { faultControls, prepareRate, staleRates } from "./emulator-faults.mjs";
import { modelDecision, privateEntryFallback, settledDecision, stateFacts } from "./emulator-outcomes.mjs";
import { prepareRequest } from "./emulator-records.mjs";
import { rosterAssignment } from "./emulator-controls.mjs";
import { explained } from "./emulator-values.mjs";
import { createClock, limiter, measuredVisibilityMs, modeledQuota, quotaBody, replica } from "./emulator-time.mjs";
import { webhookQueue } from "./emulator-webhooks.mjs";
import { PAGING, PLAN_FIELDS } from "./emulator-behavior.generated.mjs";
import { EMPTY_BODY_REFUSALS, MISSING_ID_REFUSALS } from "./emulator-write-refusals.mjs";
import { measuredRefusal } from "./emulator-measured-refusals.generated.mjs";
import { lockProfile } from "./fixtures.mjs";
import { reportRefusal } from "./emulator-reports.mjs";
import { MOCK_ROLE_FIXTURES } from "./mock-clockify-server.mjs";
import { seedWorkspace } from "./scenarios.mjs";

export { emulatorEvidence, emulatorSettings, predictClockifyRequest, predictClockifyResponse } from "./emulator-admission.mjs";
export { parseReadAfterWrite } from "./emulator-timing.mjs";
export { parseTotalVisibility } from "./emulator-totals.mjs";

const origin = "https://api.clockify.me";
const marker = "X-Clockify-Emulator";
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
// shared-report and report refusals do. The body code still comes from the model or the measured decision.
const deniedText = { 501: "Access Denied", 403: "You don't have a permission for that action" };
const notVisible = Symbol("not visible yet");
const maxBodyBytes = 1_048_576;
const maxRequests = 10_000;
const maxId = Number.MAX_SAFE_INTEGER;
const heldTables = { timeEntryId: "entries", expenseId: "expenses", clientId: "clients", tagId: "tags",
    projectId: "projects", taskId: "tasks", invoiceId: "invoices" };
// Measured with the owner's API key: a well-formed or malformed ID that names no record answers 400, code 501,
// "<Record> doesn't belong to Workspace" (spec/evidence/recordings/unknown-ids.json, malformed-ids.json).
const absentNames = { timeEntryId: "Time entry", clientId: "Client", tagId: "Tag", projectId: "Project", invoiceId: "Invoice" };
const heldReads = new Set(["timeEntries.get", "expenses.get", "clients.get", "tags.get", "projects.get", "tasks.get",
    "tasks.list", "customFields.listForProject", "scheduling.listOnProject", "invoices.get", "invoices.export",
    "invoicePayments.list"]);

// The task list of an unknown project was answered this way four times in six, and 404 "PROJECT with ID '…' not found"
// otherwise (malformed-ids.json, unknown-ids.json#rows/2); add-on tokens saw 400 (addon-scopes.json).
function absentAnswer(missing) {
    const message = missing[0] === "taskId" ? "Task doesn't belong to Project" :
        (absentNames[missing[0]] ?? "Record") + " doesn't belong to Workspace";
    return json(400, { code: 501, message }, {}, "observed");
}

// Measured with the owner's API key (spec/evidence/recordings/replace-updates.json): a PUT that omits the field the
// replace needs answers 400, code 501, and changes nothing. A tag's empty name is refused the same way.
const replaceStart = "You entered invalid value for field : [start]. Values that represent [start] can't be null and can't be " +
    "empty. Please make sure that the [start] date is not greater than 9999-12-31 and not less than 0001-01-01. Ensure that the " +
    "[start] date is in following format: \"yyyy-MM-ddThh:mm:ssZ\" Example: 2018-11-29T13:00:46Z.";
const replaceNeeds = {
    "tags.update": { field: "name", table: "tags", id: "tagId", message: "Tag name is required", empty: true },
    "clients.update": { field: "name", table: "clients", id: "clientId", message: "Client name is required" },
    "tasks.update": { field: "name", table: "tasks", id: "taskId", message: "Task name is required" },
    "timeEntries.update": { field: "start", table: "entries", id: "timeEntryId", message: replaceStart },
};

// The measured refusal of a replace update without its needed field, for a record the caller can see; else undefined.
function replaceRefusal(route, body, seed) {
    const need = replaceNeeds[route.action];
    if (!need || !body || typeof body !== "object" || Array.isArray(body)) return undefined;
    const value = body[need.field];
    if (value !== undefined && !(need.empty && value === "")) return undefined;
    if (!seed[need.table].some(row => row.id === route.params[need.id])) return undefined;
    return json(400, { code: 501, message: need.message }, {}, "observed");
}

// Measured in the developer workspace with one workspace setting changed (spec/evidence/recordings/settings-variation.json).
// A module that is off refuses its list read for every role; approvals off refuses the approval list.
const moduleReads = {
    "expenses.list": s => s.expensesEnabled === false,
    "invoices.list": s => s.invoicingEnabled === false,
    "timeOffPolicies.list": s => s.timeOff?.active === false,
    "scheduling.list": s => s.schedulingEnabled === false,
    "approvals.list": s => s.timeApprovalEnabled === false,
};
const lockedRoles = new Set(["member", "team_manager", "project_manager"]);
const futureSince = "You entered invalid value for field : [since]. Values that represent [since] can be null and can't be empty and " +
    "can't be in future. Please make sure that the [since] date is not greater than 9999-12-31 and not less than 0001-01-01. " +
    "Ensure that the [since] date is in following format: \"yyyy-MM-ddThh:mm:ssZ\" Example: 2018-11-29T13:00:46Z.";
const lockedBody = { code: 1003, message: "Can't edit locked time entry." };

/**
 * Refusals a workspace setting decides on its own, as recorded: a module's list read with the module off, a manual
 * create or an end edit under timer-only tracking (403, 4030), and a non-administrator's create, edit or delete of
 * its own entry before a fixed lock date (403, 1003). Anything else is left to the recorded decisions.
 */
export function settingRefusal(route, body, settings, { role, userId, workspaceName, seed, now }) {
    const action = route?.action;
    // A user rate whose since lies in the future is refused whatever the settings, as recorded.
    if (action === "workspaces.updateUserHourlyRate" && body && typeof body.since === "string" && Date.parse(body.since) > now) {
        return json(400, { code: 501, message: futureSince }, {}, "observed");
    }
    if (moduleReads[action]?.(settings)) return json(403, { code: 501, message: "Access Denied" }, {}, "observed");
    const manual = body && typeof body === "object" && !Array.isArray(body) && body.end != null;
    if (settings.timeTrackingMode === "STOPWATCH_ONLY" && manual && typeof workspaceName === "string") {
        // As recorded: "Creating time entry with 'end' value", but "Updating time entry 'end' value".
        const verb = action === "timeEntries.create" && ["owner", "admin", "member"].includes(role) ? "Creating time entry with" :
            action === "timeEntries.update" && role === "member" ? "Updating time entry" : undefined;
        if (verb) return json(403, { code: 4030, message: "Manual time tracking disabled on '" + workspaceName + "' workspace. " +
            verb + " 'end' value is not allowed" }, {}, "observed");
    }
    const cutoff = Date.parse(settings.lockTimeEntries);
    if (!Number.isFinite(cutoff) || settings.automaticLock != null || !lockedRoles.has(role)) return undefined;
    if (action === "timeEntries.create" && manual && Date.parse(body.start) < cutoff) {
        return json(403, lockedBody, {}, "observed");
    }
    if (role === "member" && ["timeEntries.update", "timeEntries.delete"].includes(action)) {
        const entry = seed.entries.find(row => row.id === route.params.timeEntryId);
        if (entry?.userId === userId && Date.parse(entry.timeInterval?.start) < cutoff) return json(403, lockedBody, {}, "observed");
    }
    return undefined;
}

// Measured with each role's API key (spec/evidence/recordings/write-errors*.json): writes on clients, tags, projects,
// tasks and time entries that name no record, leave out the name, reuse a taken name, delete an active record or name an
// archived client or tag answer 400, code 501, and change nothing. A task update of an unknown task answers 404, no body.
// Owner and admin get every answer. For every role Clockify checks a create's name, a tag name already taken and the
// records a new entry names before the role: those answers ("first") come before a recorded role refusal.
const kinds = { clients: "Client", tags: "Tag", projects: "Project" };
const measuredFirst = Symbol("checked before the role");
const refused = message => json(400, { code: 501, message }, {}, "observed");
const named = value => typeof value === "string" && value !== "";
const sameName = (rows, name, self, keep = () => true) => rows.some(row => row.id !== self && row.name === name && keep(row));
function writeRefusal(route, body, seed, role) {
    const elevated = role === "owner" || role === "admin";
    const first = response => Object.assign(response, { [measuredFirst]: true });
    const [table, verb] = route.action.split(".");
    const { params } = route;
    const input = body && typeof body === "object" && !Array.isArray(body) ? body : undefined;
    const find = (rows, id) => rows.find(row => row.id === id);
    if (["clients", "tags", "projects"].includes(table) && ["create", "update", "delete"].includes(verb)) {
        const kind = kinds[table], self = params[table.slice(0, -1) + "Id"];
        const record = self === undefined ? undefined : find(seed[table], self);
        if (verb === "create" && input && !named(input.name)) return first(refused(`${kind} name is required`));
        if (verb === "create" && table === "tags" && input && sameName(seed.tags, input.name)) {
            return first(refused(`Tag with name '${input.name}' already exists`));
        }
        if (!elevated) return undefined;
        if (verb !== "create" && !record) return refused(`${kind} doesn't belong to Workspace`);
        if (verb === "delete") return record.archived === true || table === "tags" ? undefined : refused(`Cannot delete an active ${kind.toLowerCase()}`);
        if (!input) return undefined;
        if (table === "projects" && named(input.clientId)) {
            const client = find(seed.clients, input.clientId);
            if (!client) return refused("Client doesn't belong to Workspace");
            if (client.archived === true) return refused(verb === "create" ? "You can not create entities for archived client." : "Can't set archived client.");
        }
        if (named(input.name) && table !== "projects" && sameName(seed[table], input.name, self)) {
            return refused(`${kind} with name '${input.name}' already exists`);
        }
        // Only a project without a client was measured.
        if (named(input.name) && table === "projects" && !named(input.clientId) && !named(record?.clientId) &&
            sameName(seed.projects, input.name, self, row => !named(row.clientId))) {
            return refused(`${input.name} project for client  already exists.`);
        }
        return undefined;
    }
    // Measured with the owner's and the admin's API keys (spec/evidence/recordings/repeats-entries.json,
    // repeats-admin-entries.json): deleting a time entry that is already gone is refused. The other roles' repeated
    // delete answered 404 with no body (repeats-member-entries.json); the twin does not model it.
    if (route.action === "timeEntries.delete" && elevated && !find(seed.entries ?? [], params.timeEntryId)) {
        return refused("Time entry doesn't belong to Workspace");
    }
    // Measured with the owner's and the admin's API keys (spec/evidence/recordings/repeats-core.json,
    // repeats-admin-core.json): a group create whose name another group holds, and a rename of a group to the name it
    // already has (the repeated update), are refused. A rename to another group's name is not measured here.
    if (table === "userGroups" && elevated && input && named(input.name) && (verb === "create" ?
        (seed.groups ?? []).some(group => group.name === input.name) :
        verb === "update" && find(seed.groups ?? [], params.groupId)?.name === input.name)) {
        return refused(`User group with name '${input.name}' already exists`);
    }
    if (table === "tasks" && verb === "create" && input && !named(input.name) && find(seed.projects, params.projectId)) {
        return first(refused("Task name is required"));
    }
    if (table === "tasks" && ["create", "update", "delete"].includes(verb) && elevated) {
        if (!find(seed.projects, params.projectId)) return verb === "update" ? undefined : refused("Project doesn't belong to Workspace");
        const tasks = seed.tasks.filter(task => task.projectId === params.projectId);
        if (verb !== "create" && !find(tasks, params.taskId)) return verb === "update" ? json(404, null, {}, "observed") : refused("Task doesn't belong to Project");
        if (verb === "delete" || !input) return undefined;
        if (named(input.name) && sameName(tasks, input.name, params.taskId)) return refused(`Task with name '${input.name}' already exists`);
        return undefined;
    }
    if (route.action === "timeEntries.create" && input) {
        if (named(input.projectId) && !find(seed.projects, input.projectId)) return first(refused("Project doesn't belong to Workspace"));
        if (named(input.taskId) && named(input.projectId) &&
            !seed.tasks.some(task => task.id === input.taskId && task.projectId === input.projectId)) return first(refused("Task doesn't belong to Project"));
        const tags = Array.isArray(input.tagIds) ? input.tagIds.map(id => find(seed.tags, id)) : [];
        if (tags.some(tag => !tag)) return first(refused("Tag doesn't belong to Workspace"));
        if (tags.some(tag => tag.archived === true)) return first(refused("You can not create entities for archived tag"));
    }
    return undefined;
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
const entryFieldWrites = new Set(["timeEntries.create", "timeEntries.createForUser", "timeEntries.update"]);
// Entry times the fallback accepts: whole-second UTC instants, as every recorded update sends.
const wholeSeconds = body => ["start", "end"].every(key => body?.[key] === undefined || body[key] === null ||
    (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.0+)?Z$/.test(body[key]) && Number.isFinite(Date.parse(body[key]))));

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
            response = failed(req.method, new URL(req.url, origin));
        }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
    };
}

function dataTables(mock, seed, scenarios) {
    const { state, tasks, expenses, fixtures, workspaceId } = mock;
    state.tasks = tasks;
    state.memberProfiles = [];
    state.expenses = expenses;
    if (!scenarios.includes("required-custom-fields")) {
        state.customFields = state.customFields.filter((f) => f.id !== fixtures.customField.id);
    }
    const cutoff = Date.parse(mock.workspace.workspaceSettings.lockTimeEntries);
    for (const entry of state.entries) {
        if (Number.isFinite(cutoff) || scenarios.includes("locked")) {
            entry.isLocked = entry.timeInterval.end !== null && Date.parse(entry.timeInterval.start) < cutoff;
        }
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
        if (key === "templates" && Array.isArray(list) && list.length === 0) {
            state.templates = [];
            continue;
        }
        if (!["users", "approvals", "assignments", "expenses", "expenseCategories", "invoices", "webhooks", "groups", "sharedReports", "memberProfiles", "holidays", "policies"].includes(key) ||
            !Array.isArray(list)) {
            throw new TypeError("Unknown or invalid emulator seed " + key);
        }
        const ids = new Set();
        for (const row of structuredClone(list)) {
            if (typeof row.id !== "string" || !row.id || ids.has(row.id) ||
                (row.workspaceId !== undefined && row.workspaceId !== workspaceId)) {
                throw new TypeError("Invalid local " + key + " record.");
            }
            ids.add(row.id);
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

/** Offline transport and optional loopback server backed by one isolated workspace. */
export function createClockifyEmulator(options = {}, addon) {
    const { role = "owner", plan = "TRIAL", region = "global", tokenType = "apiKey",
        now = "2026-12-16T12:00:00Z", seed = {}, scenarios = [], lockSchedule, customFieldType, timeZone, currency } = options;
    if (!Array.isArray(scenarios) || scenarios.some((item) => !["locked", "approved", "archived", "required-custom-fields"].includes(item))) {
        throw new TypeError("Choose an emulator scenario or use seedWorkspace for historical fixtures.");
    }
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
    workspace.featureSubscriptionType = plan;
    const features = planFeatures(plan);
    if (features) workspace.features = features;
    // A seeded project without `public` takes the visibility Clockify gave a project created without `isPublic`
    // under this workspace's isProjectPublicByDefault. Without such a measurement it stays unknown.
    const visibility = measuredDefaultVisibility(settings.isProjectPublicByDefault);
    if (visibility !== undefined) for (const row of mock.state.projects) row.public ??= visibility;
    const state = dataTables(mock, extra, scenarios);
    if (currency !== undefined) defaultCurrency(workspace, state, currency);
    const blank = new Set(entries?.filter(entry => entry.id && entry.description === null).map(entry => entry.id));
    for (const entry of state.entries) if (blank.has(entry.id)) entry.description = null;
    const entryReceipts = new Map();
    const removedIds = new Set();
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
        const previous = state[table]?.find(row => row.id === id);
        replicaWrite(table, id, next, ...rest);
        journal.push({ table, id, at: clock.now(), kind: next === null ? "deleted" : previous ? "updated" : "created",
            document: structuredClone(next ?? previous ?? null) });
    };
    const hooks = webhookQueue({ clock, state, workspaceId, userId, nextId, addon,
        onWebhook: options.onWebhook, webhookRetryMs: options.webhookRetryMs });
    // An add-on emulator delivers the webhooks of the changes it makes outside the REST API.
    addon?.connect?.(hooks.committed, holder);
    const local = { state, view, workspace, workspaceId, userId, role, hooks, nextId, notVisible, recordedSettings, environment, journal,
        addonInstalled: Boolean(addon) };
    const scope = { kiosk: false, ...options.scope };
    const identity = { role, userId, workspaceId, plan, tokenType, region, settings, recordedSettings, scope };
    local.scope = scope;
    const assignment = id => rosterAssignment(state.users, id, workspaceId);
    const original = assignment(userId);
    if (original?.role !== role) throw new TypeError("The primary caller conflicts with the local roster.");
    const primary = { key: userId, identity, local, budget, entryReceipts, roles: structuredClone(original.roles),
        receiptSettings: entryReceipts.size ? structuredClone(settings) : undefined };
    const users = new Map([[userId, primary]]);

    function valid(actor, current) {
        return current?.role === actor.identity.role && (actor === primary || current.named) &&
            isDeepStrictEqual(current.roles, actor.roles);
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
                !isDeepStrictEqual(scope, identity.scope)) throw new TypeError("Conflicting primary caller.");
            return primary;
        }
        if (previous && valid(previous, current) && previous.identity.recordedSettings === recordedSettings &&
            isDeepStrictEqual(previous.identity.settings, settings) &&
            isDeepStrictEqual(previous.identity.scope, scope)) {
            // configure() replaces the currencies and features of the workspace that this copy was made from.
            previous.local.workspace = { ...workspace, workspaceSettings: previous.identity.settings };
            return previous;
        }
        const context = { ...identity, settings, recordedSettings, scope: structuredClone(scope), userId: id, role };
        const actor = {
            key, identity: context, roles: structuredClone(current.roles), entryReceipts: new Map(),
            budget: previous?.budget ?? limiter(clock, plan, tokenType, budget.policy),
            local: { ...local, userId: id, role, recordedSettings, scope: context.scope,
                workspace: { ...workspace, workspaceSettings: settings } },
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

    /** Adds one reply to the request log. A refusal keeps its operation, parameter, reason and closest answer there. */
    function logged(reply, { method, path, role, userId, action }, evidence) {
        const refusal = refusals.get(reply);
        if (requests.length >= maxRequests) requests.shift();
        requests.push({ method, role, userId, path, status: reply.status, action: action ?? "unknown",
            at: clock.now(), kind: reply.headers.get(marker) ?? "synthetic", ...(evidence?.source && { source: evidence.source }),
            ...(evidence?.httpSource && { httpSource: evidence.httpSource }),
            ...(evidence?.entryReceiptSource && { entryReceiptSource: evidence.entryReceiptSource }), ...(refusal && { refusal }) });
        return reply;
    }

    /** The refusal for a request that made the twin throw. The HTTP listener has no caller of its own, so the log names the primary one. */
    function failed(method, url) {
        const path = addon ? addon.operationPath(url) : url.pathname;
        const action = matchRoute({ method, path })?.action;
        return logged(unknown(action ?? null, { reason: "The twin raised an error while it answered " + method + " " + path +
            ". An invalid seed record or a defect of the twin causes this. It is not an answer of Clockify." }), { method, path, action, ...identity });
    }

    async function dispatch(method, url, bytes, incoming, bound = primary, signal) {
        const path = addon ? addon.operationPath(url) : url.pathname;
        const discovery = method === "GET" && addon?.discovery(path);
        if (discovery) return discovery;
        const request = { method, path, query: queryObject(url.searchParams) };
        const route = matchRoute(request);
        const token = incoming.get("X-Addon-Token");
        const bearer = token === null ? undefined : addon?.bearer(token);
        const { actor = bound, reason: unable, parameter: cause } = bearer ? tokenActor(bearer) : {};
        const { identity, entryReceipts } = actor;
        // All tokens of one add-on share one request budget.
        const budget = token === null ? actor.budget : primary.budget;
        const local = token === null ? actor.local : { ...actor.local, addonToken: true };
        const { role, userId, settings } = identity;
        const finish = (reply, evidence) => logged(reply, { method, path, role, userId, action: route?.action }, evidence);
        const refuse = (reason, parameter, closest) => unknown(route?.action ?? null, { reason, parameter, closest });
        if (!bytes) return finish(refuse("The request body is larger than " + maxBodyBytes + " bytes, the most that the twin reads.", "body"));
        // A refusal that a measured rule of the twin decides, not a recorded decision: it cites the first recording row
        // that shows Clockify answering this operation with the same status and body code. The prediction's own source
        // belongs to another answer. Past the request budget the answer is the quota refusal, as everywhere.
        const cited = reply => ({ source: measuredRefusal(route.action, reply.status, bodyCodes.get(reply)) });
        const rule = reply => budget.allow() ? finish(reply, cited(reply)) : finish(quota());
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
            return logged(reply, { method, path, role, userId, action: "addon.exchangeToken" });
        }
        const refusal = addon?.refusal(token, route?.action, request);
        if (refusal) return finish(refusal.reason ? refuse(refusal.reason, refusal.parameter) : json(refusal.status, refusal.body, {}, "synthetic"));
        const self = route?.action === "users.getCurrentUser" && method === "GET" &&
            !bytes.length && Object.keys(request.query).every(key => key === "include-memberships" &&
                ["true", "false"].includes(request.query[key]));
        if (!route) return finish(refuse("No operation of the Clockify API matches " + method + " " + path + "."));
        if (!self && route.params.workspaceId === undefined) {
            return finish(route.action === "users.getCurrentUser" ?
                refuse("The current user is answered only for a GET without a body, with no query parameter or with include-memberships as true or false.",
                    "query." + (Object.keys(request.query).find(key => key !== "include-memberships") ?? "include-memberships")) :
                refuse("The twin answers only the operations that name its workspace in the path."));
        }
        if (!self && route.params.workspaceId !== workspaceId) {
            return finish(refuse("The path names another workspace. This twin holds workspace " + workspaceId + ".", "path.workspaceId"));
        }
        const contentType = incoming.get("Content-Type");
        try {
            if (route.action === "expenses.create" || route.action === "expenses.update") {
                request.body = await expenseForm(bytes, contentType);
                if (!request.body) {
                    return finish(refuse("An expense write is recorded only as a multipart form with the measured text fields.", "body"));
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
        const quota = (retryAfter, kind) => json(429, quotaBody(identity.plan, credential), {
            ...(retryAfter !== undefined && { "Retry-After": String(retryAfter) }), ...(kind && { [faultMarker]: kind }),
        }, "synthetic");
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
        const entryReceipt = entryReceipts.get(route.params.timeEntryId);
        const rate = (addon || faults.rateWrites) && prepareRate(route, request, local);
        let prediction = self || rate ? { status: "supported", http: 200 } :
            predictClockifyRequest(request, { ...identity, seed, entryReceipt, now: new Date(clock.now()).toISOString(),
                decisions: environment.decisions });
        // No recording shows Clockify's answer to a time-entry write that sets a value for a custom field the workspace
        // does not have, so the twin never admits one: it abstains unless a recording already refuses the request.
        if (entryFieldWrites.has(route.action) && (prediction.http === null || prediction.http < 400) &&
            Array.isArray(request.body?.customFields) && request.body.customFields.some(item =>
                !state.customFields.some(field => field.id === item?.customFieldId && field.entityType === "TIMEENTRY"))) {
            return finish(refuse("No recording shows a time-entry value for a custom field the workspace does not have.",
                "body.customFields"), prediction);
        }
        // Only an owner's refusal was measured; a recorded refusal of the request still comes first.
        const owner = role === "owner" || addon?.installation(token);
        const refusedMissing = !prediction.requiredPlan && missingIdRefusal(route, seed, owner ? "owner" : role);
        if (refusedMissing) return rule(refusedMissing);
        const refusedInstallation = !prediction.requiredPlan && addon?.installationRefusal(token, route, request.body);
        if (refusedInstallation) return rule(json(refusedInstallation.status, refusedInstallation.body, {}, "observed"));
        const measuredWrite = writeRefusal(route, request.body, seed, owner ? "owner" : role);
        // A recorded refusal with the same status answers with the measured body instead of a summary; a check Clockify
        // makes before the role answers first.
        const refusedReplace = (prediction.http === null || prediction.http < 400) ?
            (owner ? replaceRefusal(route, request.body, seed) : undefined) ?? measuredWrite :
            measuredWrite?.status === prediction.http || measuredWrite?.[measuredFirst] ? measuredWrite : undefined;
        if (refusedReplace) return rule(refusedReplace);
        // Measured with each role key (spec/evidence/recordings/write-errors-*.json, spec/evidence/samples/write-refusals-repeat-*.json):
        // a write whose body is an empty object is refused this way, for a record the caller can see, by every role that got the
        // owner's answer, unless a recorded decision refuses the request first.
        const refusedEmpty = (prediction.http === null || prediction.http < 400) &&
            emptyBodyRefusal(route, request.body, seed, role);
        if (refusedEmpty) return rule(refusedEmpty);
        const planField = PLAN_FIELDS.find(rule => rule.action === route.action && rule.plan === identity.plan &&
            request.body?.[rule.field] !== rule.equals);
        // Owner-stated, not measured: the refusal stands, its status and text are unknown (rule.refusal).
        if (planField) {
            return finish(budget.allow() ? json(400, { code: 400, message: `unknown: Clockify's refusal text is not recorded. ${planField.field} must be ${JSON.stringify(planField.equals)} on the ${planField.plan} plan (${planField.claim}, ${planField.label}).` },
                { "X-Clockify-Emulator-Evidence": planField.label }, "synthetic") : quota(), prediction);
        }
        // Measured input limits and duplicate names (owner API key); a recorded refusal of the request still comes first.
        const limited = (prediction.http === null || prediction.http < 400) && (role === "owner" || addon?.installation(token)) &&
            method !== "GET" && inputRefusal(route.action, request.body, state, route.params);
        if (limited) return rule(json(limited.status, limited.body, {}, "observed"));
        if (role === "owner" || addon?.installation(token)) request.body = storedInput(route.action, request.body);
        const refusedReport = (prediction.http === null || prediction.http < 400) && route.action.startsWith("reports.") &&
            reportRefusal(route.action, request.body, role, settings);
        if (refusedReport) {
            const { status, code, message } = refusedReport;
            return rule(json(status, { code, message }, {}, "observed"));
        }
        const refusedBySetting = !self && settingRefusal(route, request.body, settings,
            { role, userId, workspaceName: workspace.name, seed, now: clock.now() });
        if (refusedBySetting) return rule(refusedBySetting);
        let modeled = false;
        // Project and time-entry updates change fields no recording isolates (billable, client, color, note,
        // custom fields, project, tags). Recorded decisions fall back to the model for them instead of abstaining,
        // outside timer-only tracking, whose edit refusals the model does not hold.
        const modelUpdate = environment.decisions !== "model" && prediction.http === null &&
            ((fullUpdates.has(route.action) && wholeSeconds(request.body) && [undefined, "DEFAULT"].includes(settings.timeTrackingMode)) ||
                privateEntryFallback(route, request, local));
        if ((environment.decisions === "model" || modelUpdate) && prediction.http === null &&
            !(prediction.status === "restricted" && prediction.requiredPlan)) {
            const facts = { ...stateFacts(route, request, local), ...prediction.entity };
            const decided = settledDecision(route, request, local, settings) ?? modelDecision(route.action, { role, plan: identity.plan, facts });
            if (decided) {
                modeled = true;
                prediction = decided.status < 400 ?
                    { ...prediction, status: "supported", http: decided.status, entity: facts } :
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
        const gated = http === null && status === "restricted" && prediction.requiredPlan;
        const stated = environment.planGates === "refuse" && ownerStatedRefusal(route.action, identity.plan, request.body);
        if ((gated || stated) && environment.planGates === "refuse") {
            // Clockify validates the body before the plan or feature gate.
            const invalid = bodyRefusal(route.action, method, request.body);
            if (invalid) {
                return finish(json(invalid.status, invalid.body, { "X-Clockify-Emulator-Evidence": invalid.label }, "synthetic"), prediction);
            }
        }
        if (stated && !gated) {
            return finish(json(stated.answer.status, stated.answer.body, { "X-Clockify-Emulator-Plan": stated.requiredPlan,
                "X-Clockify-Emulator-Evidence": stated.answer.label }, "synthetic"), prediction);
        }
        if (gated && environment.planGates === "refuse") {
            const answer = planAnswer(prediction.requiredFeatures);
            return finish(json(answer.status, answer.body, { "X-Clockify-Emulator-Plan": prediction.requiredPlan,
                "X-Clockify-Emulator-Evidence": answer.label }, "synthetic"), prediction);
        }
        // Above the measured largest page-size, the list's recorded refusal, verbatim.
        const paging = PAGING.operations[route.action];
        const size = Number(request.query?.[paging?.sizeParam ?? "page-size"] ?? request.body?.[paging?.sizeParam]);
        if (status !== "restricted" && paging?.aboveMax === "refused" && paging.refusal && Number.isFinite(size) && size > paging.maxPageSize) {
            const { status: refused, code: refusedCode, message } = paging.refusal;
            const reply = json(refused, { code: refusedCode, message }, {}, "observed");
            return finish(reply, cited(reply));
        }
        if (http === null && !absent) return finish(unknown(route.action, unmeasured(prediction, role)), prediction);
        const headers = {};
        let prepared;
        if (self) {
            const { id, name, email, settings, memberships } = state.users.find(row => row.id === userId);
            prepared = { id, name, email, settings, ...(request.query["include-memberships"] === "true" && { memberships }) };
        } else if (status === "supported") {
            let why;
            try {
                [prepared, why] = rate?.commit ? [rate.commit] : explained(() => prepareRequest(route, request, prediction,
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
        if (!budget.allow()) return finish(quota(), prediction);
        if (absent) {
            const reply = absentAnswer(missing);
            return finish(reply, cited(reply));
        }
        if (status === "restricted") {
            const message = http === 403 ? deniedText[code] ?? reason : reason;
            return finish(json(http, { code, message }, modeled ? { [decisionMarker]: "model" } : {},
                modeled ? "synthetic" : "observed"), prediction);
        }
        const page = headers["Last-Page"] ? Number(request.query.page ?? request.body?.detailedFilter?.page ?? 1) : 0;
        const fault = faults.take(route.action, prepared, page, role, caller);
        const marked = fault.kind === "none" ? {} : { [faultMarker]: fault.kind };
        const failure = () => json(fault.status, { code: fault.status, message: "Service unavailable." }, marked, "synthetic");
        const invisible = () => json(400, { code: 501, message: (fault.resource === "clients" ? "Client" : "Record") +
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
        const removed = addon && method === "DELETE" && addon.snapshot(route);
        let response;
        try {
            response = write ? prepared() : prepared;
        } catch (error) {
            if (!modeled) throw error;
            return finish(refuse("A model decision admits this request, and the twin holds no state change for its input."), prediction);
        }
        if (response === notVisible) return finish(invisible());
        if (method !== "GET" && route.action.startsWith("timeEntries.")) {
            const touched = changedEntries(route.action, route.params, request, response);
            for (const other of users.values()) {
                for (const id of touched) if (id) other.entryReceipts.delete(id);
            }
            if (route.action === "timeEntries.deleteMany") {
                for (const id of touched) removedIds.add(id);
            }
        }
        const target = Object.keys(route.params).at(-1);
        if (write && method === "DELETE" && Object.hasOwn(heldTables, target)) removedIds.add(route.params[target]);
        if (fault.kind === "none") {
            rememberEntryReceipt(entryReceipts, route.action, method, http, response, route.params);
            if (entryReceipts.size && !actor.receiptSettings) actor.receiptSettings = structuredClone(settings);
        }
        // Entry writes omit rates. The POST batch read keeps them, as every recorded reply shows.
        const reply = method !== "GET" && route.action.startsWith("timeEntries.") &&
            route.action !== "timeEntries.getMultipleTimeEntries" ? withoutRates(response) : response;
        const result = fault.kind === "disconnect-after-write" || fault.kind === "timeout-after-write" ? Response.error() :
            fault.kind === "after-write" ? failure() : json(http, reply, { ...headers, ...(modeled && { [decisionMarker]: "model" }) },
                self || rate || modeled ? "synthetic" : "observed");
        finish(result, prediction);
        if (write) {
            if (method !== "DELETE") faults.stored(route.action, response, rate?.previous);
            if (addon) await hooks.committed(route, response ?? removed, request.body);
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
        return dispatch(request.method, new URL(request.url), bytes.length > maxBodyBytes ? null : bytes, request.headers, actor, request.signal);
    }

    const usable = wanted => state.users.find(user => user.id !== userId && assignment(user.id)?.role === wanted && assignment(user.id).named);
    const ownerNamed = () => state.users.some(user => user.roles?.some(binding => ["OWNER", "WORKSPACE_OWN"].includes(binding?.role)));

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
        if (wanted === identity.role) return { role: wanted, userId, fetch: (input, init) => localFetch(input, init) };
        const id = holder(wanted);
        const { settings: current = settings, scope: localScope, recordedSettings: recorded = recordedSettings } = options;
        return asUser(id, { settings: current, ...(localScope && { scope: localScope }), ...(recorded && { recordedSettings: recorded }) });
    }

    /** Switch the live environment. The patch is validated in full before anything changes. */
    function configure(patch) {
        const next = environmentPatch(patch);
        if (next.settings) refuseUnavailableSettings(next.plan ?? workspace.featureSubscriptionType, next.settings);
        if (next.plan !== undefined) {
            workspace.featureSubscriptionType = next.plan;
            const features = planFeatures(next.plan);
            if (features) workspace.features = features;
            else delete workspace.features;
            for (const actor of users.values()) actor.identity.plan = next.plan;
            if (modeledBudget) for (const actor of users.values()) actor.budget.reset(modeledQuota(next.plan, credential));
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
