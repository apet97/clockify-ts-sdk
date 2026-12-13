import type { CapabilityEntity } from "../capabilities.js";
import type { PlannedChange, WorkspaceChange, ChangeDiff } from "../plan.js";
import { looksLikeClockifyId } from "../resolve.js";
import type { Workspace } from "../scoped-client.js";

import { checkEntry, checkFields, checkPermission, entryLock, entryTask, IntentRefusedError, type WorkspaceContext } from "./intent-guard.js";
import { isRecord } from "./is-record.js";

type ProjectFacts = Pick<CapabilityEntity, "visibility" | "archived">;
function projectFacts(project: Record<string, unknown>): ProjectFacts {
    return {
        ...(typeof project.public === "boolean" && { visibility: project.public ? "public" : "private" }),
        ...(typeof project.archived === "boolean" && { archived: project.archived }),
    };
}

/** Cache each workspace-scoped project only within one preflight pass. */
export function preflight(ws: Workspace, context: WorkspaceContext) {
    const projects = new Map<string, ProjectFacts>();
    async function getProject(projectId: string): Promise<ProjectFacts> {
        if (!looksLikeClockifyId(projectId) || projectId.trim() !== projectId) throw new TypeError("Invalid project ID.");
        const found = projects.get(projectId);
        if (found) return found;
        const project = await ws.projects.get({ projectId });
        if (project.id !== projectId || (project.workspaceId && project.workspaceId !== ws.workspaceId)) {
            throw new Error("Project does not match the requested scope.");
        }
        const facts = projectFacts({ ...project });
        projects.set(projectId, facts);
        return facts;
    }

    return async (change: WorkspaceChange, diff: ChangeDiff): Promise<Pick<PlannedChange, "capability" | "restriction">> => {
        const { action } = change;
        const { before, request } = diff;
        const body = request.body;
        let entity: CapabilityEntity = { ...context.entity, ...change.entity };
        const entry = action.startsWith("timeEntries.");
        if (entry) {
            const projectId = body ? body.projectId : before?.projectId;
            const previous = isRecord(before?.timeInterval) ? before.timeInterval.start : undefined;
            const start = body?.start ?? previous;
            const locked = before?.isLocked === true || (typeof previous === "string" && entryLock(context, previous)) ||
                (typeof start === "string" ? entryLock(context, start) : undefined);
            entity = {
                ...entity,
                ...(locked !== undefined && { locked: entity.locked === true || locked }),
                ...(action === "timeEntries.create"
                    ? { mode: "manual", subject: "self", approved: entity.approved ?? false, project: Boolean(projectId) }
                    : context.userId && typeof before?.userId === "string"
                        ? { subject: before.userId === context.userId ? "self" : "other" } : {}),
                ...entryTask(Boolean(body?.taskId || before?.taskId), entity.requiredCustomField),
                ...(typeof projectId === "string" && projectId && await getProject(projectId)),
            };
        } else if (action.startsWith("projects.") && before) {
            entity = { ...entity, ...projectFacts(before) };
        } else if (action.startsWith("tasks.") && request.path?.projectId) {
            entity = { ...entity, ...await getProject(request.path.projectId) };
        }
        const capability = ws.can(action, { ...context, entity });
        if (diff.kind === "unchanged") return { capability };
        try {
            if (entry) {
                if (body) checkFields(action, context, body);
                checkEntry(ws, context, action, entity);
            } else {
                checkPermission(action, capability);
            }
            return { capability };
        } catch (error) {
            if (!(error instanceof IntentRefusedError)) throw error;
            return { capability, restriction: error.reason };
        }
    };
}
