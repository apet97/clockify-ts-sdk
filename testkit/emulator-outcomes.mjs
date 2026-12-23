// Answer a request the strict admission cannot place, from the observed
// outcomes in the behaviour model and facts read from local state.
import { isApproved } from "./emulator-approval-records.mjs";
import { OUTCOMES } from "./emulator-behavior.generated.mjs";
import { administers, creationRefused, managesProject } from "./emulator-controls.mjs";
import { seesProject } from "./emulator-entities.mjs";
import { entryAdmission } from "./emulator-entry-rules.mjs";
import { entryLocked } from "./emulator-expenses.mjs";
import { find, templateProjects } from "./emulator-values.mjs";

/** The roles whose recorded outcomes answer for a role, in order. */
export const fallbackRoles = { admin: ["admin", "owner"], "team_manager+project_manager": ["team_manager+project_manager", "team_manager"] };

/** Compatible claims agree on every fact both sides know. The most specific set must agree on its status. */
export function modelDecision(action, { role, plan, facts = {} }) {
    const rows = OUTCOMES[action];
    if (!rows) return;
    for (const actor of fallbackRoles[role] ?? [role]) {
        let mine = rows.filter(row => row[0] === actor && (row[1] === null || row[1] === plan));
        // TRIAL's 401 for the audit log comes from the plan, which lacks it (planRefusal), so it says nothing about a plan that has it.
        if (!mine.length && action !== "auditLogReport.search") mine = rows.filter(row => row[0] === actor);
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
    return entryDecision(route, request, local, settings) ??
        kioskStopDecision(route, request, local, settings) ?? memberCreationDecision(route, local, settings) ??
        memberRosterDecision(route, local) ?? taskDecision(route, local) ?? templateDecision(route, request, local);
}

/**
 * An administrator makes a template of a private project too: 200, as recorded (repeats-misc.json row 47). Every role reads, renames and deletes its own
 * template (live-templates.json rows 38 to 62, repeats-project-manager-misc.json and repeats-team-manager-misc.json rows 13 and 17), also one of a private
 * project (repeats-misc.json rows 51 and 55).
 */
function templateDecision({ action, params }, { body }, { state, role, userId }) {
    const owned = ["getTemplate", "update", "delete1"].some(verb => action === "templateDeprecated." + verb);
    if (owned && find(state.templates, params.templateId)?.userId === userId) return { status: 200, code: null };
    if (action !== "templateDeprecated.createMany" || !administers(role)) return;
    const projects = templateProjects(body, state.projects);
    if (projects?.length && body.every(item => item.name) && projects.every(project => project.archived === false) &&
        projects.some(project => project.public === false)) return { status: 200, code: null };
}

/**
 * Every role lists the tasks of a public project, and an administrator creates a task in an active project that it is not a member
 * of, both as recorded (directory-clients.json row 84: the owner had left the private project).
 */
function taskDecision({ action, params }, { state, role }) {
    const project = find(state.projects, params.projectId);
    if (action === "tasks.list" && project?.public === true) return { status: 200, code: null };
    if (action === "tasks.create" && project?.archived === false && administers(role)) return { status: 201, code: null };
}

const creationSettings = { "projects.create": "onlyAdminsCreateProject", "clients.create": "onlyAdminsCreateProject",
    "tasks.create": "onlyAdminsCreateTask", "tags.create": "onlyAdminsCreateTag" };

/**
 * A role that the workspace leaves out creates no project, client, task or tag that is reserved for admins: 403, as recorded.
 */
function memberCreationDecision({ action, params }, { state, role, scope, userId }, settings) {
    const project = find(state.projects, params.projectId), managed = project && managedBy(project, role, state, userId);
    if (creationRefused(role, settings, scope, creationSettings[action], managed)) return { status: 403, code: 501 };
}

/** A plain member reads the roster with every workspace settings that a recording has (probe-reads-by-id.json). */
function memberRosterDecision({ action }, { role }) {
    if (action === "users.list" && role === "member") return { status: 200 };
}

/**
 * With Kiosk on, a caller stops its own running timer whatever fields the workspace forces, as every recorded
 * stop in a Kiosk workspace shows: the end must be a whole-second instant that is not before the start, with no lock set.
 */
function kioskStopDecision({ action, params }, { body }, { state, userId }, settings) {
    if (action !== "timeEntries.updateForUser" || params.userId !== userId || settings.kioskEnabled !== true ||
        settings.lockTimeEntries != null || settings.automaticLock != null) return;
    if (!body || typeof body !== "object" || Object.keys(body).join() !== "end" || typeof body.end !== "string") return;
    const running = state.entries.filter(entry => entry.userId === userId && entry.timeInterval?.end == null);
    const end = Date.parse(body.end);
    if (running.length !== 1 || !Number.isFinite(end) || end % 1000 ||
        end < Date.parse(running[0].timeInterval.start)) return;
    return { status: 200 };
}

/** A time-entry request that the measured rules of emulator-entry-rules.mjs admit. */
function entryDecision(route, request, local, settings) {
    const admitted = entryAdmission(route, request, { ...local, settings });
    return admitted && { ...admitted, code: null };
}

// Visibility, archive state and, for a private project, whether the caller sees it as a member, as every administrator does.
function projectFacts(facts, project, state, userId, role) {
    facts.visibility = project.public ? "public" : "private";
    facts.archived = project.archived === true;
    if (!project.public) facts.projectMember = administers(role) || seesProject(project, state, userId);
}

// A project manager whose role lists no projects manages none.
const managedBy = (project, role, state, userId) => managesProject({ role, users: state.users, userId }, project.id) === true;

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
            facts.approved = isApproved(entry, state);
            facts.locked = entryLocked(entry, workspace.workspaceSettings);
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
            if (project) projectFacts(facts, project, state, userId, role);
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
            projectFacts(facts, project, state, userId, role);
            facts.managed = managedBy(project, role, state, userId);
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
            projectFacts(facts, template, state, userId, role);
            facts.template = template.template === true;
        }
        if (workspace?.workspaceSettings?.onlyAdminsCreateProject === false) facts.teamManagerCreation = null;
    } else if (["projects", "tasks"].includes(entity) || action === "customFields.listForProject") {
        const project = find(state.projects, params.projectId);
        if (project) {
            projectFacts(facts, project, state, userId, role);
            facts.managed = managedBy(project, role, state, userId);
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
