// Answer a request the strict admission cannot place, from the observed
// outcomes in the behaviour model and facts read from local state.
import { OUTCOMES } from "./emulator-behavior.generated.mjs";
import { administers, holdsRole } from "./emulator-controls.mjs";
import { find, outside } from "./emulator-values.mjs";

const fallbackRoles = { admin: ["admin", "owner"], "team_manager+project_manager": ["team_manager+project_manager", "team_manager"] };

/** Compatible claims agree on every fact both sides know. The most specific set must agree on its status. */
export function modelDecision(action, { role, plan, facts = {} }) {
    const rows = OUTCOMES[action];
    if (!rows) return;
    for (const actor of fallbackRoles[role] ?? [role]) {
        let mine = rows.filter(row => row[0] === actor && (row[1] === null || row[1] === plan));
        if (!mine.length) mine = rows.filter(row => row[0] === actor);
        if (!mine.length) continue;
        let best = -1, chosen = [];
        for (const row of mine) {
            let shared = 0, clash = false;
            for (const [key, value] of Object.entries(row[2])) {
                if (facts[key] === undefined) continue;
                if (facts[key] !== value) { clash = true; break; }
                shared++;
            }
            if (clash) continue;
            if (shared > best) { best = shared; chosen = [row]; } else if (shared === best) chosen.push(row);
        }
        if (!chosen.length) return;
        const statuses = new Set(chosen.map(row => row[3]));
        if (statuses.size !== 1) return;
        const codes = new Map();
        for (const row of chosen) codes.set(row[4], (codes.get(row[4]) ?? 0) + 1);
        const code = [...codes].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0][0];
        return { status: chosen[0][3], code, claims: chosen.length, matched: best };
    }
}

const has = value => value !== undefined && value !== null && value !== "";

/**
 * Entry requests on private projects that recorded decisions hand to the model: the caller's own entries (and,
 * for an administrator, anyone's) read back as recorded for every other project state, and a new entry of the
 * caller's own on a private project, which the recordings admit for project members (201) and refuse for others
 * (400).
 */
export function privateEntryFallback({ action, params }, { body }, { state, userId, role }) {
    const privateProject = id => find(state.projects, id)?.public === false;
    if (["timeEntries.get", "timeEntries.getMultipleTimeEntries"].includes(action)) {
        const ids = action === "timeEntries.get" ? [params.timeEntryId] : body?.timeEntryIds;
        const entries = Array.isArray(ids) ? ids.map(id => find(state.entries, id)) : [];
        return entries.length > 0 && entries.every(Boolean) && entries.some(entry => privateProject(entry.projectId)) &&
            entries.every(entry => entry.userId === userId || administers(role));
    }
    if (action === "timeEntries.create" || (action === "timeEntries.createForUser" && params.userId === userId)) {
        return Boolean(body && typeof body === "object" && privateProject(body.projectId));
    }
    return false;
}

/**
 * Outcomes the recorded writes settle where the model's claims overlap or lack a row. Undefined defers to the model,
 * unless a rule gave a reason through `outside`: then the twin refuses the request.
 */
export function settledDecision(route, request, local, settings) {
    return entryDecision(route, request, local, settings) ?? holidayDecision(route, request, local) ??
        invoiceDecision(route, local, settings) ?? timeOffDecision(route, settings) ?? policyReadDecision(route, local) ?? kioskStopDecision(route, request, local, settings) ??
        memberCreationDecision(route, local, settings) ?? memberRosterDecision(route, local, settings);
}

const creationSettings = { "projects.create": "onlyAdminsCreateProject", "clients.create": "onlyAdminsCreateProject",
    "tasks.create": "onlyAdminsCreateTask", "tags.create": "onlyAdminsCreateTag" };

/** A plain member creates no project, client, task or tag the workspace reserves for admins: 403, as recorded. */
function memberCreationDecision({ action }, { role }, settings) {
    const setting = creationSettings[action];
    if (role === "member" && setting && settings[setting] === true) return { status: 403, code: 501 };
}

/**
 * A plain member reads the roster (probe-reads-by-id.json), also with the project or the report pages hidden. With the
 * Team page hidden it gets 403, as each recorded member row with that setting shows (capabilities-sweep-member-team-off-*.json).
 */
function memberRosterDecision({ action }, { role }, settings) {
    if (action !== "users.list" || role !== "member") return;
    return settings.adminOnlyPages?.includes("TEAM") ? { status: 403, code: 501 } : { status: 200 };
}

/**
 * With Kiosk on, a caller stops its own running timer whatever fields the workspace forces, as every recorded
 * stop in a Kiosk workspace shows: the end must be a whole-second instant after the start, with no lock set.
 */
function kioskStopDecision({ action, params }, { body }, { state, userId }, settings) {
    if (action !== "timeEntries.updateForUser" || params.userId !== userId || settings.kioskEnabled !== true ||
        settings.lockTimeEntries != null || settings.automaticLock != null) return;
    if (!body || typeof body !== "object" || Object.keys(body).join() !== "end" || typeof body.end !== "string") return;
    const running = state.entries.filter(entry => entry.userId === userId && entry.timeInterval?.end == null);
    const end = Date.parse(body.end);
    if (running.length !== 1 || !Number.isFinite(end) || end % 1000 ||
        end <= Date.parse(running[0].timeInterval.start)) return;
    return { status: 200 };
}

/**
 * With invoicing off, every invoice, item, payment and invoice-settings request by an administrator is refused,
 * as recorded. With it on, an administrator reads or exports an invoice or imports into it.
 */
function invoiceDecision({ action, params }, { state, role }, settings) {
    if (!/^(invoices|invoiceItems|invoicePayments|invoiceSettings)\./.test(action) || !administers(role)) return;
    if (settings.invoicingEnabled === false) return { status: 403, code: 501 };
    if (!["invoices.get", "invoices.export", "invoiceItems.import"].includes(action)) return;
    return find(state.invoices ?? [], params.invoiceId) ? { status: 200, code: null } : undefined;
}

const timeOffModule = new Set(["timeOffPolicies.get", "timeOffPolicies.create", "timeOffPolicies.update", "timeOffPolicies.updateStatus",
    "timeOffPolicies.delete", "timeOff.list", "balances.getForUser", "balances.listForPolicy",
    "balanceAssignment.getBalanceAssignmentsForUserAndPolicy"]);

/** With time off switched off, these operations are refused for every role, as recorded (capabilities-sweep-targets-time-off-*.json). */
function timeOffDecision({ action }, settings) {
    if (settings.timeOff?.active === false && timeOffModule.has(action)) return { status: 403, code: 501 };
}

/**
 * A policy read by a caller who is no administrator (probe-reads-by-id.json): it succeeds when the policy holds the
 * caller, directly or through a group, or when the caller approves its requests. A policy for everyone stays open,
 * because no recording reads one as such a caller.
 */
function policyReadDecision({ action, params }, { state, role, userId }) {
    const policy = action === "timeOffPolicies.get" && !administers(role) ? find(state.policies, params.policyId) : undefined;
    if (!policy) return;
    const held = policy.userIds?.includes(userId) ||
        state.groups.some(group => policy.userGroupIds?.includes(group.id) && group.userIds?.includes(userId));
    const approves = policy.approve?.userIds?.includes(userId) || (policy.approve?.teamManagers === true && holdsRole(role, "team_manager"));
    if (held || approves) return { status: 200 };
    if (policy.everyoneIncludingNew) return outside("No recording shows this caller's read of a policy that holds everyone.", "seed.policies");
    return { status: 403, code: 501 };
}

/** An administrator's holiday that names no user, no group and not everyone is refused, as recorded. */
function holidayDecision({ action }, { body }, { role }) {
    if (action !== "holidays.create" || !administers(role) || !body || typeof body !== "object") return;
    const empty = target => target === undefined || (Array.isArray(target?.ids) && target.ids.length === 0);
    return body.everyoneIncludingNew === false && empty(body.users) && empty(body.userGroups) ?
        { status: 400, code: 501 } : undefined;
}

/**
 * A new entry the caller records for themselves, with a usable project, task and tags. The model's outcome claims
 * carry no workspace settings, so its required-project, task, tag and description claims from different settings
 * overlap. Recorded writes settle them: a timer start never needs those fields, and a manual entry is refused
 * with 400 when a forced one is missing, and saved when none is and nothing else could refuse it. Anything else
 * is left to the model.
 */
function entryDecision({ action, params }, { body }, { state, userId, role }, settings) {
    if (!["timeEntries.create", "timeEntries.createForUser"].includes(action) || !body || typeof body !== "object") return;
    if (action === "timeEntries.createForUser" && params.userId !== userId) return;
    if (body.type !== undefined && body.type !== "REGULAR") return;
    const project = has(body.projectId) ? find(state.projects, body.projectId) : undefined;
    // A private project refuses a new entry from a non-administrator who is not its member, as recorded for
    // members and both manager roles.
    if (project && project.public === false && project.archived === false && !administers(role) &&
        !project.memberships?.some(row => row.userId === userId)) return { status: 400, code: 501 };
    if (has(body.projectId) && (!project || project.archived !== false)) return;
    if (has(body.taskId) && (!project || find(state.tasks, body.taskId)?.projectId !== project.id ||
        find(state.tasks, body.taskId)?.status !== "ACTIVE")) return;
    const tags = body.tagIds ?? [];
    if (!Array.isArray(tags) || tags.some(id => find(state.tags, id)?.archived !== false)) return;
    // Timer-only tracking refuses manual and backdated entries; leave that mode to the model.
    if (![undefined, "DEFAULT"].includes(settings.timeTrackingMode)) return;
    if (!has(body.end)) return has(body.start) ? { status: 201, code: null } : undefined;
    const missing = (settings.forceProjects === true && !project) || (settings.forceTasks === true && !has(body.taskId)) ||
        (settings.forceTags === true && !tags.length) || (settings.forceDescription === true && !has(body.description?.trim?.()));
    if (missing) return { status: 400, code: 501 };
    // A complete manual entry is saved unless a lock, an approved period or a required entry field could refuse it.
    const start = Date.parse(body.start), end = Date.parse(body.end);
    if (!(start < end) || settings.lockTimeEntries != null || settings.automaticLock != null) return;
    if ((state.customFields ?? []).some(field => field.entityType === "TIMEENTRY" && field.status === "VISIBLE" && field.required)) return;
    if ((state.approvals ?? []).some(row => row.owner?.userId === userId && row.status?.state === "APPROVED" &&
        Date.parse(row.dateRange?.start) <= end && Date.parse(row.dateRange?.end) >= start)) return;
    return { status: 201, code: null };
}

// Visibility, archive state and, for a private project, whether the caller is a member.
function projectFacts(facts, project, userId) {
    facts.visibility = project.public ? "public" : "private";
    facts.archived = project.archived === true;
    if (!project.public) facts.projectMember = project.memberships?.some(m => m.userId === userId) ?? false;
}

// Whether the caller manages the project: administrators always, a project manager only for the projects
// its role binding names (a binding that names none manages none), anyone else never.
function managedFact(facts, project, role, state, userId) {
    if (administers(role)) facts.managed = true;
    else if (holdsRole(role, "project_manager")) {
        const binding = find(state.users, userId)?.roles?.find(item => item?.role === "PROJECT_MANAGER");
        facts.managed = Array.isArray(binding?.entities) && binding.entities.some(item => item?.id === project.id);
    } else facts.managed = false;
}

/** Facts in the vocabulary of the model's outcome contexts, read from state only. */
export function stateFacts({ action, params }, { body, query }, { state, userId, role, workspace }) {
    const facts = {};
    const entity = action.split(".")[0];
    const self = target => target === undefined ? undefined : target === userId ? "self" : "other";
    if (entity === "timeEntries") {
        const entry = find(state.entries, params.timeEntryId);
        const subject = self(entry?.userId ?? params.userId ?? (action.endsWith("create") ? userId : undefined));
        if (subject) facts.subject = subject;
        const source = entry ?? (body && !Array.isArray(body) ? body : undefined);
        if (entry) {
            facts.approved = entry.approved === true || entry.approvalStatus === "APPROVED";
            facts.locked = entry.isLocked === true;
            if (entry.timeInterval?.end === null) facts.running = true;
        } else if (action.endsWith("create") || action === "timeEntries.createForUser") {
            facts.approved = false;
            facts.locked = false;
            if (body && typeof body === "object") facts.mode = has(body.end) ? "manual" : "timer";
        }
        if (source && typeof source === "object") {
            const projectId = body?.projectId ?? entry?.projectId;
            facts.project = has(projectId);
            const project = find(state.projects, projectId);
            if (project) projectFacts(facts, project, userId);
            const taskId = body?.taskId ?? entry?.taskId;
            facts.task = has(taskId);
            const task = find(state.tasks, taskId);
            if (task?.status) facts.taskStatus = task.status;
            const tags = body?.tagIds ?? entry?.tagIds;
            facts.tag = Array.isArray(tags) && tags.length > 0;
            facts.description = has(body?.description ?? entry?.description);
        }
        // One visible entry field: whether it is required, its type and, for another user's entry, whether the
        // request names it. The recorder keeps a supplied field's ID and drops its value.
        const fields = (state.customFields ?? []).filter(field => field.entityType === "TIMEENTRY" && field.status === "VISIBLE");
        const writes = ["timeEntries.create", "timeEntries.createForUser", "timeEntries.updateForUser"].includes(action);
        if (writes && fields.length === 1 && typeof fields[0].required === "boolean") {
            const [field] = fields;
            Object.assign(facts, { requiredCustomField: field.required, fieldType: field.type, fieldTarget: "TIMEENTRY" });
            if (field.type === "CHECKBOX") facts.checkboxDefault = field.workspaceDefaultValue ?? null;
            if (action === "timeEntries.createForUser") {
                const supplied = Array.isArray(body?.customFields) ? body.customFields.find(item => item?.customFieldId === field.id) : undefined;
                facts.customFieldSupplied = supplied !== undefined;
                if (field.type === "CHECKBOX" && typeof supplied?.value === "boolean") facts.customFieldChecked = supplied.value;
            }
        }
    } else if (action === "scheduling.publish") {
        // Whether any assignment falls in the range to publish, and whether members are notified.
        const start = Date.parse(body?.start), end = Date.parse(body?.end);
        if (typeof body?.notifyUsers === "boolean") facts.notifyUsers = body.notifyUsers;
        if (Number.isFinite(start) && Number.isFinite(end)) {
            facts.empty = !(state.assignments ?? []).some(row =>
                Date.parse(row.period?.start) <= end && Date.parse(row.period?.end) >= start);
        }
    } else if (entity === "scheduling") {
        // An assignment's member, project and state; whether the caller manages that project.
        const assignment = find(state.assignments ?? [], params.assignmentId);
        const subject = self(body?.userId ?? assignment?.userId);
        if (subject) facts.subject = subject;
        const project = find(state.projects, body?.projectId ?? assignment?.projectId);
        if (project) {
            projectFacts(facts, project, userId);
            managedFact(facts, project, role, state, userId);
        }
        if (assignment) {
            facts.published = assignment.published === true;
            facts.recurring = assignment.recurring != null;
        } else if (action === "scheduling.createRecurring") {
            facts.published = false;
            facts.recurring = body?.recurringAssignment != null;
        }
    } else if (action === "projects.createFromTemplate") {
        // The template decides the outcome. The model records teamManagerCreation only where only admins
        // create projects; with that setting off it does not apply, so claims that carry it do not match.
        const template = find(state.projects, body?.templateProjectId);
        if (template) {
            projectFacts(facts, template, userId);
            facts.template = template.template === true;
        }
        if (workspace?.workspaceSettings?.onlyAdminsCreateProject === false) facts.teamManagerCreation = null;
    } else if (["projects", "tasks"].includes(entity) || action === "customFields.listForProject") {
        const project = find(state.projects, params.projectId);
        if (project) {
            projectFacts(facts, project, userId);
            managedFact(facts, project, role, state, userId);
        }
        // As for projects: teamManagerCreation is recorded only where only admins create tasks.
        if (action === "tasks.create" && workspace?.workspaceSettings?.onlyAdminsCreateTask === false) {
            facts.teamManagerCreation = null;
        }
    } else if (entity === "expenses") {
        const expense = find(state.expenses, params.expenseId);
        const subject = self(expense?.userId ?? body?.userId ?? query?.["user-id"]);
        if (subject) facts.subject = subject;
        if (expense) facts.locked = expense.locked === true || expense.isLocked === true;
    } else if (entity === "invoices" || entity === "invoicePayments") {
        const invoice = find(state.invoices, params.invoiceId);
        if (invoice?.status) facts.invoiceStatus = invoice.status;
    } else if (/^workspaces\.updateUser(Hourly|Cost)Rate$/.test(action) &&
        workspace?.memberships?.some(row => row.userId === params.userId)) {
        facts.subject = self(params.userId);
    }
    return facts;
}
