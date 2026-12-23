import { isDeepStrictEqual } from "node:util";
import { find, outside } from "./emulator-values.mjs";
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

/** The projects that a project manager made, by the role in the roster. Only a role without a list of projects needs them. */
const madeProjects = new WeakMap();
export function rememberProject(role, projectId) {
    madeProjects.set(role, (madeProjects.get(role) ?? new Set()).add(projectId));
}

/**
 * Whether the caller manages the project, or any project when the call names none: administrators manage all, a project manager those that
 * its role lists in the roster (`roles[].entities`), and nobody else any. Undefined for a project manager whose role has no such list, except for a project that this manager made.
 */
export function managesProject({ role, users, userId }, projectId) {
    if (administers(role)) return true;
    if (!holdsRole(role, "project_manager")) return false;
    const binding = users?.find(user => user.id === userId)?.roles?.find(held => held?.role === "PROJECT_MANAGER"), entities = binding?.entities;
    if (binding && entities === undefined && madeProjects.get(binding)?.has(projectId)) return true;
    if (!Array.isArray(entities) || entities.some(item => !item?.id || (item.type ?? item.entityType ?? "PROJECT") !== "PROJECT")) return undefined;
    return projectId === undefined ? entities.length > 0 : entities.some(item => item.id === projectId);
}

/** Why the twin has no answer about the people of a group for which somebody is team manager. Clockify gives such a role (reads-effect-e1-admin.json row 38). */
export const roleForGroup = ["No recording shows what a team manager with a role for a user group may do for the people of the group.", "seed.users"];
/** Whether the entities of a TEAM_MANAGER role cover the person. Undefined, with the reason, for a person in a user group that the role names. */
export function coversPerson(entities, personId, groups) {
    if (entities.some(item => item?.id === personId)) return true;
    const named = entities.filter(item => (item?.source?.type ?? item?.type ?? item?.entityType ?? "USER") !== "USER");
    if (named.every(({ id }) => groups?.find(group => group.id === id)?.userIds?.includes(personId) === false)) return false;
    return outside(...roleForGroup);
}
/** Whether a team manager may manage the user: the scope or the role in the seed says so, or neither says whom the manager covers. */
export const mayManage = (userId, target, { users, groups }, scope) => scope?.managedUser === true ||
    (find(users, userId)?.roles ?? []).some(binding => binding.role === "TEAM_MANAGER" &&
        (binding.entities ? coversPerson(binding.entities, target, groups) !== false : scope?.managedUser !== false || scope.userId !== target));

/** The two roles below administrator that every recording about who may plan has. A list of rows about them stands in this order. */
export const planners = ["member", "team_manager"];

/**
 * Whether the creation of tasks is not for everyone. A project manager's own workspace read says so in whoCanCreateTasks only: it
 * shows onlyAdminsCreateTask false (capabilities-sweep-member-tasks-off-20261214031741139.json row 51).
 */
export const tasksReserved = settings => settings?.onlyAdminsCreateTask === true ||
    ["ADMINS", "ADMINS_AND_PROJECT_MANAGERS"].includes(settings?.entityCreationPermissions?.whoCanCreateTasks);

const creation = "spec/evidence/cassettes/elevation/capabilities-creation-20261213", projectRights = { flag: "onlyAdminsCreateProject", policy: "whoCanCreateProjectsAndClients" };
/**
 * The recorded creation by each role while the workspace keeps the creation from everyone: its row in ...063057786.json, where the policy was
 * ADMINS_AND_PROJECT_MANAGERS, and in ...063218389.json, where it was ADMINS. In both the role of the team manager had no right to create. `granted` is its row
 * with that right in ...063328538.json, while the policy was ADMINS.
 */
const creationRows = {
    "projects.create": { ...projectRights, rows: { owner: [36, 33], project_manager: [41, 38], member: [45, 39], team_manager: [40, 37] }, granted: 42 },
    "clients.create": { ...projectRights, rows: { owner: [22, 22], project_manager: [29, 29], member: [34, 31], team_manager: [27, 27] }, granted: 29 },
    "tags.create": { flag: "onlyAdminsCreateTag", policy: "whoCanCreateTags", rows: { owner: [25, 25], project_manager: [32, 30], member: [35, 32], team_manager: [28, 28] }, granted: 32 },
    "tasks.create": { flag: "onlyAdminsCreateTask", policy: "whoCanCreateTasks", rows: { owner: [12, 12], project_manager: [16, 16], member: [17, 17], team_manager: [15, 15] }, granted: 15 },
};
/**
 * The row for this creation by this role under these two settings. No recording has another answer with other settings beside them. Undefined where everyone
 * creates, for a team manager whose right `scope` does not state, and for a task outside the recorded project: active, public, and managed by nobody but the
 * administrators.
 */
export function creationRow(action, role, settings, scope, { visibility, archived, managed }) {
    const kind = creationRows[action], policy = settings?.entityCreationPermissions?.[kind?.policy], managers = policy === "ADMINS_AND_PROJECT_MANAGERS";
    const rows = kind?.rows[administers(role) ? "owner" : role], right = scope.teamManagerCreation;
    if (!rows || !(settings?.[kind.flag] === true || managers || policy === "ADMINS")) return undefined;
    if (action === "tasks.create" && (visibility !== "public" || archived || (managed && !administers(role)))) return undefined;
    if (role === "team_manager" && typeof right !== "boolean") return undefined;
    if (role === "project_manager" && !managers && policy !== "ADMINS") return undefined;
    return creation + (role === "team_manager" && right ? "063328538.json#rows/" + kind.granted : managers ? "063057786.json#rows/" + rows[0] : "063218389.json#rows/" + rows[1]);
}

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
