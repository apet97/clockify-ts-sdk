// Answer a request the strict admission cannot place, from the observed
// outcomes in the behaviour model and facts read from local state.
import { OUTCOMES } from "./emulator-behavior.generated.mjs";
import { administers, creationRefused, holdsRole } from "./emulator-controls.mjs";
import { entryAdmission } from "./emulator-entry-rules.mjs";
import { find } from "./emulator-values.mjs";

/** The roles whose recorded outcomes answer for a role, in order. */
export const fallbackRoles = { admin: ["admin", "owner"], "team_manager+project_manager": ["team_manager+project_manager", "team_manager"] };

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

/** Outcomes the recorded writes settle where the model's claims overlap or lack a row. Undefined defers to the model. */
export function settledDecision(route, request, local, settings) {
    return entryDecision(route, request, local, settings) ?? holidayDecision(route, request, local) ??
        invoiceDecision(route, local, settings) ?? policyReadDecision(route, local) ?? kioskStopDecision(route, request, local, settings) ??
        memberCreationDecision(route, local, settings) ?? memberRosterDecision(route, local) ??
        taskListDecision(route, local) ?? templateDecision(route, request, local);
}

/** An administrator makes a template of a private project too: 200, as recorded (repeats-misc.json row 47). */
function templateDecision({ action }, { body }, { state, role }) {
    if (action !== "templateDeprecated.createMany" || !administers(role) || !body?.[0]?.name) return;
    const project = find(state.projects, body[0].projectsAndTasks?.[0]?.projectId);
    if (project?.public === false && project.archived === false) return { status: 200, code: null };
}

/** Every role lists the tasks of a public project: 200, as recorded. */
function taskListDecision({ action, params }, { state }) {
    if (action === "tasks.list" && find(state.projects, params.projectId)?.public === true) return { status: 200, code: null };
}

const creationSettings = { "projects.create": "onlyAdminsCreateProject", "clients.create": "onlyAdminsCreateProject",
    "tasks.create": "onlyAdminsCreateTask", "tags.create": "onlyAdminsCreateTag" };

/**
 * A role that the workspace leaves out creates no project, client, task or tag that is reserved for admins: 403, as recorded.
 */
function memberCreationDecision({ action }, { role, scope }, settings) {
    if (creationRefused(role, settings, scope, creationSettings[action])) return { status: 403, code: 501 };
}

/** A plain member reads the roster with every workspace settings that a recording has (probe-reads-by-id.json). */
function memberRosterDecision({ action }, { role }) {
    if (action === "users.list" && role === "member") return { status: 200 };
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

/**
 * A policy read by a caller who is no administrator (probe-reads-by-id.json): it succeeds when the policy holds the
 * caller, directly or through a group, or when the caller approves its requests. No recording reads a policy for
 * everyone; the twin counts each user as held by it.
 */
function policyReadDecision({ action, params }, { state, role, userId }) {
    const policy = action === "timeOffPolicies.get" && !administers(role) ? find(state.policies, params.policyId) : undefined;
    if (!policy) return;
    const held = policy.everyoneIncludingNew === true || policy.userIds?.includes(userId) ||
        state.groups.some(group => policy.userGroupIds?.includes(group.id) && group.userIds?.includes(userId));
    const approves = policy.approve?.userIds?.includes(userId) || (policy.approve?.teamManagers === true && holdsRole(role, "team_manager"));
    return held || approves ? { status: 200 } : { status: 403, code: 501 };
}

/** An administrator's holiday that names no user, no group and not everyone is refused, as recorded. */
function holidayDecision({ action }, { body }, { role }) {
    if (action !== "holidays.create" || !administers(role) || !body || typeof body !== "object") return;
    const empty = target => target === undefined || (Array.isArray(target?.ids) && target.ids.length === 0);
    return body.everyoneIncludingNew === false && empty(body.users) && empty(body.userGroups) ?
        { status: 400, code: 501 } : undefined;
}

/** A time-entry request that the measured rules of emulator-entry-rules.mjs admit. */
function entryDecision(route, request, local, settings) {
    const status = entryAdmission(route, request, { ...local, settings });
    return status && { status, code: null };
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
