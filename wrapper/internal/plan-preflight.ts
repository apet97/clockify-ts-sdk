import type { Capability, CapabilityEntity } from "../capabilities.js";
import type { PlannedChange, WorkspaceChange, ChangeDiff } from "../plan.js";
import { looksLikeClockifyId } from "../resolve.js";
import type { Workspace } from "../scoped-client.js";

import { checkEntry, checkFields, checkPermission, entryFields, entryLock, IntentRefusedError, type WorkspaceContext } from "./intent-guard.js";
import { explicitInstant } from "./intent-time.js";
import { isRecord } from "./is-record.js";

type ProjectFacts = Pick<CapabilityEntity, "visibility" | "archived">;
function projectFacts(project: Record<string, unknown>): ProjectFacts {
    return {
        ...(typeof project.public === "boolean" && { visibility: project.public ? "public" : "private" }),
        ...(typeof project.archived === "boolean" && { archived: project.archived }),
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

type TaskStatus = NonNullable<CapabilityEntity["taskStatus"]>;

async function readProject(ws: Workspace, projectId: string): Promise<ProjectFacts> {
    if (!looksLikeClockifyId(projectId) || projectId.trim() !== projectId) throw new TypeError("Invalid project ID.");
    const project = await ws.projects.get({ projectId });
    if (project.id !== projectId || (project.workspaceId && project.workspaceId !== ws.workspaceId)) {
        throw new Error("Project does not match the requested scope.");
    }
    return projectFacts({ ...project });
}

async function readTaskStatus(ws: Workspace, projectId: string, taskId: string): Promise<TaskStatus> {
    const task = await ws.tasks.get({ projectId, taskId });
    if (!isRecord(task) || task.id !== taskId || task.projectId !== projectId ||
        ("workspaceId" in task && task.workspaceId !== ws.workspaceId) ||
        (task.status !== "ACTIVE" && task.status !== "DONE")) {
        throw new Error("Task scope or status could not be confirmed.");
    }
    return task.status;
}

/** Track only earlier edits that affect later permission checks. Null means
 * deletion. Preflight projects their result and dispatch verifies it by ID. */
export function planDependencies(ws: Workspace) {
    const projects = new Map<string, ProjectFacts | null>();
    const tasks = new Map<string, TaskStatus | null>();
    return (change: WorkspaceChange, { before, changed, request: { body, path } }: ChangeDiff) => {
        if (change.action === "projects.delete") projects.set(change.path.projectId, null);
        if (change.action === "projects.update" && (changed.includes("isPublic") || changed.includes("archived"))) {
            projects.set(change.path.projectId, projectFacts({ public: body?.isPublic, archived: body?.archived }));
        }
        if (change.action === "tasks.delete") tasks.set(change.path.projectId + "/" + change.path.taskId, null);
        if (change.action === "tasks.update" && changed.includes("status") && (body?.status === "ACTIVE" || body?.status === "DONE")) {
            tasks.set(change.path.projectId + "/" + change.path.taskId, body.status);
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
                return task === undefined || (typeof taskId === "string" && await readTaskStatus(ws, projectId, taskId) === task);
            },
        };
    };
}

/** Cache scoped reads only within one preflight pass. Apply gets a fresh pass. */
export function preflight(ws: Workspace, context: WorkspaceContext) {
    const projects = new Map<string, ProjectFacts>();
    const tasks = new Map<string, TaskStatus>();
    const dependencies = planDependencies(ws);
    async function getProject(projectId: string) {
        const facts = projects.get(projectId) ?? await readProject(ws, projectId);
        projects.set(projectId, facts);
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
                capability: { status: "unknown", evidence: "none", reason },
                ...(diff.kind !== "unchanged" && { restriction: reason }),
            };
        }
        let entity: CapabilityEntity = { ...context.entity, ...change.entity };
        let unconfirmed: string | undefined;
        const entry = action.startsWith("timeEntries.");
        if (entry) {
            const projectId = body ? body.projectId : before?.projectId;
            const previous = isRecord(before?.timeInterval) ? before.timeInterval.start : undefined;
            const start = body?.start ?? previous;
            const locked = before?.isLocked === true || (typeof previous === "string" && entryLock(context, previous)) ||
                (typeof start === "string" ? entryLock(context, start) : undefined);
            if (action === "timeEntries.create") {
                const { billable: _billable, ...facts } = entity;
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
                ...entryFields(context, entity, {
                    // Clearing a task or tags is not an edit of a taskless, untagged entry.
                    taskId: body?.taskId || before?.taskId,
                    tagIds: Array.isArray(before?.tagIds) && before.tagIds.length ? before.tagIds : body?.tagIds,
                    description: body?.description ?? before?.description,
                }),
                ...(typeof projectId === "string" && projectId && (prior?.project ?? await getProject(projectId))),
            };
            // A locked entry with no asserted task status already fails closed.
            // Otherwise confirm the task before accepting any claimed exception.
            if (action === "timeEntries.create" && body?.taskId &&
                (entity.locked !== true || entity.taskStatus !== undefined || prior?.task !== undefined)) {
                if (typeof projectId !== "string" || !projectId || typeof body.taskId !== "string") {
                    throw new Error("A linked task needs a project to confirm its status.");
                }
                const key = projectId + "/" + body.taskId;
                const status = prior?.task ?? tasks.get(key) ?? await readTaskStatus(ws, projectId, body.taskId);
                tasks.set(key, status);
                entity = { ...entity, taskStatus: status };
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
        } else if (action.startsWith("projects.") && before) {
            entity = { ...entity, ...projectFacts(before) };
        } else if (action.startsWith("tasks.") && request.path?.projectId) {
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
        if (edit && (entity.running === true || entity.mode === "timer" ||
            !completed(before?.timeInterval) || (action === "timeEntries.update" && !completed(body)))) {
            unconfirmed = "Only completed entries were observed for this operation.";
        }
        const capability: Capability = unconfirmed
            ? { status: "unknown", evidence: "none", reason: unconfirmed }
            : ws.can(action, { ...context, entity });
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
