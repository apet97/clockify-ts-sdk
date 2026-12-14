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

function explicitRole(actor) {
    if (actor?.status !== "ACTIVE" || !Array.isArray(actor.roles)) return;
    const roles = actor.roles.map((binding) => binding?.role);
    // The standalone seeder names its owner role OWNER. Roster recordings
    // use WORKSPACE_OWN. Both explicitly include WORKSPACE_ADMIN.
    if (roles.length === 2 && roles.includes("WORKSPACE_ADMIN") &&
        (roles.includes("WORKSPACE_OWN") || roles.includes("OWNER"))) return "owner";
    if (!roles.length) return "member";
    if (isDeepStrictEqual(roles, ["PROJECT_MANAGER"])) return "project_manager";
    if (isDeepStrictEqual(roles, ["TEAM_MANAGER"])) return "team_manager";
}

export function actorMatches(actor, role) {
    return activeRosterUser(actor) && explicitRole(actor) === role;
}

const claimsOwnership = user => user?.status === "ACTIVE" && Array.isArray(user.roles) &&
    user.roles.some(binding => ["OWNER", "WORKSPACE_OWN"].includes(binding?.role));

// A primary caller can be identified by ID and role even when the recorder
// omits a display name. Secondary bindings and report labels need a name too.
export function rosterAssignment(users, id, workspaceId) {
    const found = users.filter(row => row?.id === id);
    if (!id || found.length !== 1) return;
    const [user] = found;
    const role = explicitRole(user);
    if (!role || (user.workspaceId !== undefined && user.workspaceId !== workspaceId) ||
        user.roles.some(binding => (binding.workspaceId !== undefined && binding.workspaceId !== workspaceId) ||
            (binding.userId !== undefined && binding.userId !== id))) return;
    // Compact roster responses can omit membership records. A supplied
    // workspace membership must agree with this caller and account.
    if (user.memberships != null) {
        if (!Array.isArray(user.memberships)) return;
        const memberships = user.memberships.filter(item => item?.membershipType === "WORKSPACE");
        const here = memberships.filter(item => item.targetId === workspaceId);
        if (memberships.length && (here.length !== 1 || here[0].membershipStatus !== "ACTIVE" ||
            (here[0].userId !== undefined && here[0].userId !== id))) return;
    }
    if (role === "owner" && users.some(other => other !== user && claimsOwnership(other))) return;
    return { role, roles: user.roles, named: activeRosterUser(user) };
}

// A request may have a separately established actor before any roster read.
// A supplied roster, even a partial projection, must never contradict it.
export function conflictingCaller(users, id, role, workspaceId) {
    if (!id || !users?.length) return false;
    if (!users.some(user => user.id === id)) return role === "owner" && users.some(claimsOwnership);
    return rosterAssignment(users, id, workspaceId)?.role !== role;
}
