import { isDeepStrictEqual } from "node:util";
import { fieldInstant } from "./entry-shapes.mjs";

const backdatedOffsetMs = 65_000;

const combinedManager = "team_manager+project_manager";
export const emulatorRoles = Object.freeze(["owner", "team_manager", "project_manager", "member", "admin", combinedManager]);

export function holdsRole(actor, role) {
    return typeof actor === "string" && actor.split("+").includes(role);
}

export const managesWork = actor => holdsRole(actor, "team_manager") || holdsRole(actor, "project_manager");
export const administers = actor => actor === "owner" || actor === "admin";
/** Whether this caller sees the assignments of everybody only because the workspace shares them. */
export const sharesSchedule = (actor, settings) => !administers(actor) && settings?.schedulingSettings?.everyoneCanSeeAllAssignments === true;

/**
 * Whether the caller manages the project, or any project when the call names none: administrators manage all, a project manager those that
 * its role lists in the roster (`roles[].entities`), and nobody else any. Undefined for a project manager whose role has no such list.
 */
export function managesProject({ role, users, userId }, projectId) {
    if (administers(role)) return true;
    if (!holdsRole(role, "project_manager")) return false;
    const entities = users?.find(user => user.id === userId)?.roles?.find(held => held?.role === "PROJECT_MANAGER")?.entities;
    if (!Array.isArray(entities) || entities.some(item => !item?.id || (item.type ?? item.entityType ?? "PROJECT") !== "PROJECT")) return undefined;
    return projectId === undefined ? entities.length > 0 : entities.some(item => item.id === projectId);
}

/**
 * Whether the creation of tasks is not for everyone. A project manager's own workspace read says so in whoCanCreateTasks only: it
 * shows onlyAdminsCreateTask false (capabilities-sweep-member-tasks-off-20261214031741139.json row 51).
 */
export const tasksReserved = settings => settings?.onlyAdminsCreateTask === true ||
    ["ADMINS", "ADMINS_AND_PROJECT_MANAGERS"].includes(settings?.entityCreationPermissions?.whoCanCreateTasks);

/**
 * Whether a setting that reserves the creation of projects and clients, tasks or tags for administrators leaves this role out. It
 * refuses a member, a team manager without the grant of Roles & permissions, a project manager where projects are for
 * ADMINS only (capabilities-creation-20261213063218389.json rows 37 to 39, ...063328538.json row 46), and a project manager's task in
 * a project that it does not manage (rows 16 and 18 of these files, and ...062936918.json row 18).
 */
export function creationRefused(role, settings, scope, setting, managed) {
    if (role === "project_manager" && setting === "onlyAdminsCreateTask") return managed === false && tasksReserved(settings);
    if (settings?.[setting] !== true) return false;
    const who = settings.entityCreationPermissions?.whoCanCreateProjectsAndClients ?? settings.whoCanCreateProjectsAndClients;
    return role === "member" || (role === "team_manager" && scope?.teamManagerCreation === false) ||
        (role === "project_manager" && setting === "onlyAdminsCreateProject" && who === "ADMINS");
}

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
    const iso = new Date(stamp).toISOString();
    if (start !== iso && start !== iso.replace(".000Z", "Z")) return;
    if (stamp === second) return "current";
    if (stamp === second - backdatedOffsetMs) return "backdated";
}

export function assignedTask(task) {
    return (task?.assigneeId != null && task.assigneeId !== "") ||
        [task?.assigneeIds, task?.userGroupIds].some(ids => ids != null && (!Array.isArray(ids) || ids.length > 0));
}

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
    if (roles.length === 2 && roles.includes("WORKSPACE_ADMIN") &&
        (roles.includes("WORKSPACE_OWN") || roles.includes("OWNER"))) return "owner";
    if (!roles.length) return "member";
    if (isDeepStrictEqual(roles, ["WORKSPACE_ADMIN"])) return "admin";
    if (roles.length === 2 && roles.includes("PROJECT_MANAGER") && roles.includes("TEAM_MANAGER")) return combinedManager;
    if (isDeepStrictEqual(roles, ["PROJECT_MANAGER"])) return "project_manager";
    if (isDeepStrictEqual(roles, ["TEAM_MANAGER"])) return "team_manager";
}

export function actorMatches(actor, role) {
    return activeRosterUser(actor) && explicitRole(actor) === role;
}

/** Whether the roster gives the user the role of the owner. Clockify names it WORKSPACE_OWN; an older seed can say OWNER. */
export const namedOwner = user => Array.isArray(user?.roles) && user.roles.some(binding => ["OWNER", "WORKSPACE_OWN"].includes(binding?.role));
const claimsOwnership = user => user?.status === "ACTIVE" && namedOwner(user);

export function rosterAssignment(users, id, workspaceId) {
    const found = users.filter(row => row?.id === id);
    if (!id || found.length !== 1) return;
    const [user] = found;
    const role = explicitRole(user);
    if (!role || (user.workspaceId !== undefined && user.workspaceId !== workspaceId) ||
        user.roles.some(binding => (binding.workspaceId !== undefined && binding.workspaceId !== workspaceId) ||
            (binding.userId !== undefined && binding.userId !== id))) return;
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

export function conflictingCaller(users, id, role, workspaceId) {
    if (!id || !users?.length) return false;
    if (!users.some(user => user.id === id)) return role === "owner" && users.some(claimsOwnership);
    return rosterAssignment(users, id, workspaceId)?.role !== role;
}
