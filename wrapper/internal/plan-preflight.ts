import type { Capability, CapabilityEntity } from "../capabilities.js";
import { readCompleteRecord } from "../iter.js";
import type { PlannedChange, WorkspaceChange, ChangeDiff } from "../plan.js";
import { looksLikeClockifyId } from "../resolve.js";
import type { Workspace } from "../scoped-client.js";

import { outsideControls, unconfirmedCapability } from "./capability-result.js";
import { assignedTask, checkEntry, checkFields, checkPermission, entryFields, entryLock, IntentRefusedError, type WorkspaceContext } from "./intent-guard.js";
import { explicitInstant } from "./intent-time.js";
import { isRecord } from "./is-record.js";

type ProjectFacts = Pick<CapabilityEntity, "visibility" | "archived">;
function projectFacts(project: Record<string, unknown>): ProjectFacts {
    return {
        ...(typeof project.public === "boolean" && { visibility: project.public ? "public" : "private" }),
        ...(typeof project.archived === "boolean" && { archived: project.archived }),
    };
}

// A PUT may echo rates, billable flags and estimates that were already on
// the record. Use the requested changes, not those preserved fields or a
// caller's stale hint, to identify additional paid features.
function requestedFeatures(action: WorkspaceChange["action"], diff: ChangeDiff, hint: CapabilityEntity): CapabilityEntity {
    const body = diff.request.body;
    if (!body) return hint;
    const changes = (key: string) => diff.changed.includes(key) && body[key] != null;
    if (action === "clients.update") {
        const { clientCurrency: _currency, ...facts } = hint;
        return changes("currencyId") && body.currencyId ? { ...facts, clientCurrency: true } : facts;
    }
    if (action === "timeEntries.create" || action === "timeEntries.update") {
        const { entryType: _type, ...facts } = hint;
        if (action === "timeEntries.update") {
            delete facts.customFieldSupplied;
            if (changes("customFields") && body.customFields?.length) facts.customFieldSupplied = true;
            // A move or a linked project can put a PUT outside the observed
            // controls. Its explicit billability change still has a minimum.
            delete facts.changesBillable;
            if (typeof diff.before?.billable === "boolean" && typeof body.billable === "boolean" &&
                (body.billable !== diff.before.billable || hint.changesBillable !== undefined)) {
                facts.changesBillable = body.billable !== diff.before.billable;
            }
        }
        return body.type === "BREAK" && changes("type") ? { ...facts, entryType: "BREAK" } : facts;
    }
    if (action !== "projects.create" && action !== "projects.update" &&
        action !== "tasks.create" && action !== "tasks.update") return hint;
    const { budget: _budget, timeEstimate: _time, costRate: _cost, hourlyRate: _hourly, taskRate: _taskRate,
        billable: _billable, changesBillable: _change, projectAccess: _access, userGroups: _groups, ...facts } = hint;
    const tasks = action === "projects.create" ? body.tasks ?? [] : [];
    const memberships = action === "projects.create" ? body.memberships ?? [] : [];
    const populated = (record: unknown) => !isRecord(record) || Object.values(record).some((value) => value != null);
    return {
        ...facts,
        ...(diff.kind === "create" && body.billable === true && { billable: true }),
        ...(diff.kind === "update" && changes("billable") && { changesBillable: true }),
        ...((changes("costRate") || tasks.some((t) => t.costRate != null)) && { costRate: true }),
        ...((changes("hourlyRate") || memberships.some((m) => m.hourlyRate != null)) && { hourlyRate: true }),
        ...(((changes("estimate") && populated(body.estimate)) || tasks.some((t) => t.estimate != null)) && { timeEstimate: true }),
        ...((changes("budgetEstimate") || tasks.some((t) => t.budgetEstimate != null)) && { budget: true }),
        ...((changes("userGroupIds") && body.userGroupIds?.length || tasks.some((t) => t.userGroupIds?.length)) &&
            { userGroups: true }),
        ...(memberships.some(populated) && { projectAccess: true }),
        ...(tasks.some((t) => t.billable === true || t.costRate != null || t.hourlyRate != null) && { taskRate: true }),
    };
}

function completed(interval: unknown): boolean {
    if (!isRecord(interval) || typeof interval.start !== "string" || typeof interval.end !== "string") return false;
    try {
        return Date.parse(explicitInstant(interval.end)) > Date.parse(explicitInstant(interval.start));
    } catch {
        return false;
    }
}

interface TaskFacts {
    status: NonNullable<CapabilityEntity["taskStatus"]>;
    assigned: boolean;
}

function taskFacts(task: Record<string, unknown>): TaskFacts {
    if (task.status !== "ACTIVE" && task.status !== "DONE") {
        throw new Error("Task status could not be confirmed.");
    }
    // The entry controls used tasks open to anyone with project access.
    // A group assignment cannot be resolved from the actor ID alone.
    return { status: task.status, assigned: assignedTask(task) };
}

async function readProject(ws: Workspace, projectId: string): Promise<ProjectFacts> {
    if (!looksLikeClockifyId(projectId) || projectId.trim() !== projectId) throw new TypeError("Invalid project ID.");
    const project = await readCompleteRecord(ws.projects.get({ projectId }));
    if (project.id !== projectId || (project.workspaceId && project.workspaceId !== ws.workspaceId)) {
        throw new Error("Project does not match the requested scope.");
    }
    return projectFacts({ ...project });
}

async function readTask(ws: Workspace, projectId: string, taskId: string): Promise<TaskFacts> {
    const task = await readCompleteRecord(ws.tasks.get({ projectId, taskId }));
    if (!isRecord(task) || task.id !== taskId || task.projectId !== projectId ||
        ("workspaceId" in task && task.workspaceId !== ws.workspaceId)) {
        throw new Error("Task scope could not be confirmed.");
    }
    return taskFacts(task);
}

/** Track only earlier edits that affect later permission checks. Null means
 * deletion. Preflight projects their result and dispatch verifies it by ID. */
export function planDependencies(ws: Workspace) {
    const projects = new Map<string, ProjectFacts | null>();
    const tasks = new Map<string, TaskFacts | null>();
    return (change: WorkspaceChange, { before, changed, request: { body, path } }: ChangeDiff) => {
        if (change.action === "projects.delete") projects.set(change.path.projectId, null);
        if (change.action === "projects.update" && (changed.includes("isPublic") || changed.includes("archived"))) {
            projects.set(change.path.projectId, projectFacts({ public: body?.isPublic, archived: body?.archived }));
        }
        if (change.action === "tasks.delete") tasks.set(change.path.projectId + "/" + change.path.taskId, null);
        if (change.action === "tasks.update" && body &&
            ["status", "assigneeId", "assigneeIds", "userGroupIds"].some((field) => changed.includes(field))) {
            tasks.set(change.path.projectId + "/" + change.path.taskId, taskFacts(body));
        }
        const entry = change.action.startsWith("timeEntries.") ? body ?? before : undefined;
        const projectId = entry?.projectId ?? (change.action.startsWith("tasks.") ? path?.projectId : undefined);
        if (typeof projectId !== "string" || !projectId) return;
        const taskId = entry?.taskId;
        const project = projects.get(projectId);
        const task = typeof taskId === "string" ? tasks.get(projectId + "/" + taskId) : undefined;
        if (project === undefined && task === undefined) return;
        return {
            project, task,
            matches: async () => {
                if (project === null || task === null) return false;
                if (project) {
                    const actual = await readProject(ws, projectId);
                    if (actual.visibility !== project.visibility || actual.archived !== project.archived) return false;
                }
                if (task === undefined) return true;
                if (typeof taskId !== "string") return false;
                const actual = await readTask(ws, projectId, taskId);
                return actual.status === task.status && actual.assigned === task.assigned;
            },
        };
    };
}

/** Cache scoped reads only within one preflight pass. Apply gets a fresh pass. */
export function preflight(ws: Workspace, context: WorkspaceContext) {
    const projects = new Map<string, ProjectFacts>();
    const tasks = new Map<string, TaskFacts>();
    const dependencies = planDependencies(ws);
    async function getProject(projectId: string) {
        const facts = projects.get(projectId) ?? await readProject(ws, projectId);
        projects.set(projectId, facts);
        return facts;
    }
    async function getTask(projectId: unknown, taskId: unknown, projected?: TaskFacts) {
        if (typeof projectId !== "string" || !projectId || typeof taskId !== "string") {
            throw new Error("A linked task needs a project to confirm its status.");
        }
        // A DELETE takes this ID from the GET, without replacement-body validation.
        if (!looksLikeClockifyId(taskId) || taskId.trim() !== taskId) throw new TypeError("Invalid task ID.");
        const key = projectId + "/" + taskId;
        const facts = projected ?? tasks.get(key) ?? await readTask(ws, projectId, taskId);
        tasks.set(key, facts);
        return facts;
    }

    return async (
        change: WorkspaceChange, diff: ChangeDiff, dependsOnEarlierWrite = false,
    ): Promise<Pick<PlannedChange, "capability" | "restriction">> => {
        const { action } = change;
        const { before, request } = diff;
        const body = request.body;
        const prior = dependencies(change, diff);
        if (prior?.project === null || prior?.task === null) {
            const reason = "An earlier change deletes the referenced project or task.";
            return {
                capability: unconfirmedCapability(context, reason),
                ...(diff.kind !== "unchanged" && { restriction: reason }),
            };
        }
        let entity = requestedFeatures(action, diff, { ...context.entity, ...change.entity });
        let unconfirmed: string | undefined;
        const entry = action.startsWith("timeEntries.");
        if (entry) {
            const projectId = body ? body.projectId : before?.projectId;
            const previous = isRecord(before?.timeInterval) ? before.timeInterval.start : undefined;
            const start = body?.start ?? previous;
            const locked = before?.isLocked === true || (typeof previous === "string" && entryLock(context, previous)) ||
                (typeof start === "string" ? entryLock(context, start) : undefined);
            if (entity.managedUser !== undefined) {
                // A workspace hint about A cannot become evidence about B
                // when the change (or the entry GET) selects another owner.
                const hint = change.entity?.managedUser !== undefined ? change.entity : context.entity;
                const perEntry = change.entity?.managedUser !== undefined && change.entity.userId === undefined;
                if (action === "timeEntries.create" || (!perEntry &&
                    (!hint?.userId || hint.userId !== before?.userId || hint.userId !== entity.userId))) {
                    const { managedUser: _managed, ...facts } = entity;
                    entity = facts;
                }
            }
            if (action === "timeEntries.create") {
                const { billable: _billable, timerStart: _timerStart, userId: _target, ...facts } = entity;
                entity = {
                    ...facts, mode: "manual", subject: "self", approved: entity.approved ?? false, project: Boolean(projectId),
                    ...(body?.billable === true && { billable: true }),
                };
            } else if (context.userId !== undefined && typeof before?.userId !== "string") {
                unconfirmed = "Could not confirm the entry owner for the bound user.";
            } else if (context.userId !== undefined && typeof before?.userId === "string") {
                // Prefer the current owner over a stale hint. Let can() compare
                // IDs so malformed and case-ambiguous identities stay unknown.
                const { subject: _subject, ...facts } = entity;
                entity = { ...facts, userId: before.userId };
            }
            // Regular-entry probes do not cover breaks or conversion between types.
            if ((before?.type !== undefined && before.type !== "REGULAR") ||
                (body?.type !== undefined && body.type !== "REGULAR")) {
                unconfirmed = "Only regular time entries were observed for this operation.";
            }
            entity = {
                ...entity,
                ...(locked !== undefined && { locked: entity.locked === true || locked }),
                ...(!projectId && { project: false }),
                ...(before?.approvalRequestId === null && entity.approved === undefined && { approved: false }),
                ...entryFields(context, entity, body ?? before ?? {}),
                ...(typeof projectId === "string" && projectId && (prior?.project ?? await getProject(projectId))),
            };
            // A locked entry with no asserted task status already fails closed.
            // Otherwise confirm the task before accepting any claimed exception.
            if (action === "timeEntries.create" && body?.taskId &&
                (entity.locked !== true || entity.taskStatus !== undefined || prior?.task !== undefined)) {
                const task = await getTask(projectId, body.taskId, prior?.task);
                if (task.assigned) unconfirmed = "Only tasks without user or group assignments were observed for this entry.";
                entity = { ...entity, taskStatus: task.status };
            }
            // An approved entry can omit approvalRequestId on a standalone GET.
            // Only an explicitly verified state may select the identical-PUT control.
            if (entity.approved === true && action === "timeEntries.update") {
                entity = { ...entity, unchanged: diff.kind === "unchanged" };
            }
            // The description controls kept the same project and retained false.
            // Only projectless controls also tested a change to the billable flag.
            if (action === "timeEntries.update" && (before?.projectId ?? "") !== (projectId ?? "")) {
                unconfirmed = "No observation covers changing the project on this entry.";
            } else if (action === "timeEntries.update" && (diff.changed.includes("taskId") || diff.changed.includes("tagIds"))) {
                // Presence flags cannot distinguish a retained link from a new target.
                unconfirmed = "The entry controls do not confirm changing the task or tags.";
            } else if (action === "timeEntries.update" && (before?.billable !== false || body?.billable !== false ||
                context.settings?.onlyAdminsCanChangeBillableStatus === true ||
                entity.billable !== undefined || entity.changesBillable !== undefined)) {
                if (projectId) {
                    unconfirmed = "The billable controls covered only entries without a project.";
                } else if (typeof before?.billable !== "boolean" || typeof body?.billable !== "boolean") {
                    unconfirmed = "Could not confirm the entry's billable state.";
                } else {
                    const self = context.userId === undefined ? entity.subject === "self" : context.userId === before.userId;
                    // The older other-user control retained false. Keep that
                    // decision even if the caller misstates this as a change.
                    const { billable: _billable, changesBillable: _changes, ...facts } = entity;
                    entity = self || before.billable || body.billable
                        ? { ...facts, billable: before.billable, changesBillable: body.billable !== before.billable }
                        : facts;
                }
            }
        } else if (action === "projects.create") {
            if (body?.tasks?.length) {
                unconfirmed = "The project creation controls did not include nested tasks.";
            }
            // Only an explicit private request establishes the paid feature.
            // The default and the explicit public POST have separate controls.
            const { visibility: _visibility, usesProjectDefault: _default, ...facts } = entity;
            entity = body?.isPublic === false ? { ...facts, visibility: "private" } :
                body?.isPublic === true ? facts : { ...facts, usesProjectDefault: true };
        } else if (action === "projects.update" && before) {
            const { requestedVisibility: _requested, ...facts } = entity;
            entity = { ...facts, ...projectFacts(before), ...(diff.changed.includes("isPublic") &&
                typeof body?.isPublic === "boolean" && { requestedVisibility: body.isPublic ? "public" : "private" }) };
        } else if (action.startsWith("projects.") && before) {
            entity = { ...entity, ...projectFacts(before) };
        } else if (action.startsWith("tasks.") && request.path?.projectId) {
            if (assignedTask(before) || assignedTask(body)) {
                unconfirmed = "The task controls did not include user or group assignments.";
            }
            entity = {
                ...entity, ...(prior?.project ?? await getProject(request.path.projectId)),
                ...((before?.status === "ACTIVE" || before?.status === "DONE") && { taskStatus: before.status }),
            };
        } else if (typeof before?.archived === "boolean") {
            entity = { ...entity, archived: before.archived };
        }
        // The update and delete controls in capabilities-time-entries-20261213052308810
        // only covered completed entries. A missing end cannot establish that state,
        // even if the caller supplies a completion time in the patch or a stale hint.
        const edit = action === "timeEntries.update" || action === "timeEntries.delete";
        const incomplete = edit && (entity.running === true || entity.mode === "timer" ||
            !completed(before?.timeInterval) || (action === "timeEntries.update" && !completed(body)));
        if (incomplete) {
            unconfirmed = "Only completed entries were observed for this operation.";
        }
        const question = { ...context, entity, ...(unconfirmed && { [outsideControls]: unconfirmed }) };
        const decision = ws.can(action, question);
        // Only re-read a linked task when a hint would otherwise select an
        // observation. An unrelated plan exclusion needs no task access.
        if (edit && !unconfirmed && decision.evidence === "observed" && entity.taskStatus !== undefined) {
            const target = body ?? before;
            const task = await getTask(target?.projectId, target?.taskId, prior?.task);
            if (task.assigned || task.status !== entity.taskStatus) {
                unconfirmed = "The observed entry requires the same task status and no user or group assignments.";
            }
        }
        // A different target or payload invalidates the recorded operation,
        // but independent role limits still apply to a verified subject.
        const verifiedSubject = !edit || (!incomplete && context.userId !== undefined && typeof before?.userId === "string" &&
            (before.type === undefined || before.type === "REGULAR") && (body?.type === undefined || body.type === "REGULAR"));
        const independent = decision.evidence === "documented" ||
            (verifiedSubject && decision.evidence === "inferred" && decision.status === "restricted");
        const capability: Capability = unconfirmed && !independent ? unconfirmedCapability(context, unconfirmed) : decision;
        if (diff.kind === "unchanged") return { capability };
        try {
            if (entry) {
                if (body) checkFields(action, context, body);
                checkEntry(ws, context, action, entity, capability);
            } else {
                checkPermission(action, capability);
            }
            if ((prior || dependsOnEarlierWrite) && capability.status === "unknown") {
                return { capability, restriction: "An earlier change affects this item and the resulting permission is unknown. Review it separately." };
            }
            return { capability };
        } catch (error) {
            if (!(error instanceof IntentRefusedError)) throw error;
            return { capability, restriction: error.reason };
        }
    };
}
