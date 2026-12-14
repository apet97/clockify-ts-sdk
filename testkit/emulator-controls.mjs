import { isDeepStrictEqual } from "node:util";
import { fieldInstant } from "./entry-shapes.mjs";

// These are two specific request timestamps relative to the client's clock.
// The experiment did not establish an acceptance window between them.
export function timerStartAt(body, facts, now) {
    const start = body?.start;
    if (!fieldInstant(start) || !fieldInstant(now) || facts?.mode !== "timer" || facts.subject !== "self" ||
        facts.approved !== false || facts.locked !== false || facts.project !== true || facts.visibility !== "public" ||
        facts.archived !== false || facts.task !== true || facts.taskStatus !== "ACTIVE" || facts.tag !== true) return;
    if (!Array.isArray(body.tagIds) || body.tagIds.length !== 1 ||
        [body.description, body.projectId, body.taskId, body.tagIds[0]].some(s => typeof s !== "string" || !s.trim()) ||
        Object.keys(body).some(key => !["start", "description", "projectId", "taskId", "tagIds"].includes(key))) return;
    const second = Math.floor(Date.parse(now) / 1000) * 1000;
    const stamp = Date.parse(start);
    // The timer controls sent whole UTC seconds. Date.parse would otherwise
    // truncate sub-millisecond fractions or normalize invalid calendar dates.
    const iso = new Date(stamp).toISOString();
    if (start !== iso && start !== iso.replace(".000Z", "Z")) return;
    if (stamp === second) return "current";
    if (stamp === second - 65000) return "backdated";
}

export function assignedTask(task) {
    return (task?.assigneeId != null && task.assigneeId !== "") ||
        [task?.assigneeIds, task?.userGroupIds].some(ids => ids != null && (!Array.isArray(ids) || ids.length > 0));
}

// Neither a bare project create nor an unassigned task establishes access
// to a nested task, an assignment change or an entry on an assigned task.
// Check both sides of edits so removing the link cannot hide the old state.
export function outsideTaskControls(action, params, { body, query }, { tasks = [], entries = [] }, unverified) {
    if (action === "projects.create" || action === "projects.update") return body?.tasks != null;
    const assigned = task => assignedTask(task) || unverified?.has(task.id);
    if (action.startsWith("tasks.")) {
        if (assignedTask(body)) return true;
        return tasks.some(task => assigned(task) && (action === "tasks.list" ?
            task.projectId === params.projectId : task.id === params.taskId));
    }
    if (!action.startsWith("timeEntries.") || !tasks.some(assigned)) return false;
    const linked = entry => entry?.taskId && tasks.some(task => task.id === entry.taskId && assigned(task));
    const inputs = Array.isArray(body) ? body : [body];
    if (inputs.some(linked)) return true;
    const ids = new Set([params.timeEntryId, ...inputs.map(item => item?.id),
        ...[body?.timeEntryIds, query?.["time-entry-ids"]].flat()].filter(Boolean));
    return entries.some(entry => linked(entry) && (ids.has(entry.id) ||
        (action === "timeEntries.updateForUser" && entry.userId === params.userId && entry.timeInterval?.end === null)));
}

export const activeRosterUser = user => user?.status === "ACTIVE" && Array.isArray(user.roles) &&
    typeof user.name === "string" && user.name.trim().length > 0 && user.name !== "redacted";

export function actorMatches(actor, role) {
    if (!activeRosterUser(actor)) return false;
    const roles = actor.roles.map((binding) => binding?.role);
    // The standalone seeder names its owner role OWNER. Roster recordings
    // use WORKSPACE_OWN. Both explicitly include WORKSPACE_ADMIN.
    if (role === "owner") return roles.length === 2 && roles.includes("WORKSPACE_ADMIN") &&
        (roles.includes("WORKSPACE_OWN") || roles.includes("OWNER"));
    if (role === "member") return roles.length === 0;
    if (role === "project_manager") return isDeepStrictEqual(roles, ["PROJECT_MANAGER"]);
    if (role === "team_manager") return isDeepStrictEqual(roles, ["TEAM_MANAGER"]);
    return false;
}
