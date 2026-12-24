import { administers, assignedTask, managesProject, rosterAssignment, tasksReserved } from "./emulator-controls.mjs";
import { seesProject } from "./emulator-entities.mjs";
import { refusal, whole } from "./emulator-money.mjs";
import { estimatedTasks, fromTasks, noTimeEstimate } from "./emulator-project-controls.mjs";
import { formatDuration, projectColor, projectDuration } from "./entry-shapes.mjs";
import { find, malformedId, nameTaken, notInSet, outside, plain, text as filled, unseen } from "./emulator-values.mjs";

const text = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const seconds = duration => {
    const [, hours = 0, minutes = 0, rest = 0] = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(duration ?? "PT0S") ?? [];
    return Number(hours) * 3600 + Number(minutes) * 60 + Number(rest);
};
const columns = { NAME: (a, b) => text(a.name.toLowerCase(), b.name.toLowerCase()), ID: (a, b) => text(a.id, b.id),
    DURATION: (a, b) => seconds(a.duration) - seconds(b.duration) };

/**
 * The part of its estimate that a project used, or undefined where no recording shows it: a budget is measured only without
 * entries and expenses. A project without an active estimate comes before one that used nothing (probe-project-lists.json rows 22 and 23,
 * probe-project-records.json rows 16 and 17, live-project-writes.json row 197).
 */
function progress({ id, timeEstimate: time, budgetEstimate: budget, duration }, expenses = []) {
    if (!time?.active && !budget?.active) return -1;
    if ((time?.active && budget?.active) || (time?.active ? time : budget).resetOption) return undefined;
    if (budget?.active) return seconds(duration) === 0 && (budget.includeExpenses !== true || !expenses.some(row => row.projectId === id)) ? 0 : undefined;
    return time.type === "MANUAL" && time.includeNonBillable !== false && seconds(time.estimate) > 0 ? seconds(duration) / seconds(time.estimate) : undefined;
}

/** Sort one list. Rows that compare equal stay in the order of `ties`, or else of their IDs, in both directions. */
function ordered(rows, column, order, compare = columns[column], ties = () => 0) {
    const sign = order === "DESCENDING" ? -1 : 1;
    return [...rows].sort((a, b) => sign * compare(a, b) || ties(a, b) || text(a.id, b.id));
}

/** A task with every field of the recorded replies (live-task-rates.json rows 11 to 29) but its total, as an administrator reads it. */
export const wholeTask = (row, { state }) => ({ assigneeIds: [], assigneeId: null, userGroupIds: [], estimate: "PT0S", status: "ACTIVE",
    billable: find(state.projects, row.projectId)?.billable, hourlyRate: null, costRate: null, ...row, budgetEstimate: row.budgetEstimate ?? 0 });

/** The same with the total of its completed entries. A task that never had one shows null in a list and PT0S in a single reply (emulator-time.mjs, `emptied`). */
export function taskFields(row, ctx, inList = false) {
    const total = projectDuration(row.projectId, ctx.view.totals("tasks"), row.id);
    return { ...wholeTask(row, ctx), duration: inList && total === "PT0S" && !ctx.view.emptied(row.id) ? null : total };
}

/**
 * A task as a reply shows it to the caller. Below admin the setting onlyAdminsSeeBillableRates decides: on, the rates and the budget are
 * null, also without one, and off, they are the administrator's (rows 67, 68 and 78 of live-settings-task-rates.json and
 * live-settings-rates.json). Undefined for a rate without the setting.
 */
export function taskReply(row, ctx, inList = false) {
    const full = taskFields(row, ctx, inList), hides = ctx.workspace?.workspaceSettings?.onlyAdminsSeeBillableRates;
    if (administers(ctx.role) || hides === false) return full;
    if (hides === undefined && (full.hourlyRate || full.costRate)) {
        return outside("The twin shows a task with a rate to a role below admin only when onlyAdminsSeeBillableRates is true or false.", "settings.onlyAdminsSeeBillableRates");
    }
    return { ...full, hourlyRate: null, costRate: null, budgetEstimate: null };
}

/** The tasks of one project as a list shows them, the newest first unless the request sorts them, or undefined as for `taskReply`. */
export function taskRows(projectId, ctx, query = {}) {
    const rows = ctx.view.read("tasks").filter(task => task.projectId === projectId).map(task => taskReply(task, ctx, true));
    return rows.every(Boolean) ? ordered(rows, query["sort-column"] ?? "ID", query["sort-order"] ?? "DESCENDING") : undefined;
}

/** A project's name is taken by another project of the same client, or of none, and a task's name by another task of its project. */
export const projectNameTaken = ({ projects }, name, clientId, current) =>
    nameTaken(projects?.filter(row => (row.clientId || "") === (clientId || "")), name, current);
export const taskNameTaken = ({ tasks }, name, projectId, current) => nameTaken(tasks?.filter(row => row.projectId === projectId), name, current);

/**
 * Clockify's refusal of a write because of another record, or undefined: a client that is unknown or archived, and a taken name
 * (write-errors-*.json, input-limits.json rows 43 to 61, input-limits-admin.json row 9, probe-project-records.json rows 27 to 30,
 * live-project-writes.json rows 165 and 166). Two cases are not recorded, and emulator-records.mjs answers neither: an update to a name that
 * another project of a client has, and a copy for an archived client.
 */
export function recordConflict(action, params, body, seed) {
    const { name } = body;
    if (["tasks.create", "tasks.update"].includes(action)) {
        return filled(name) && taskNameTaken(seed, name, params.projectId, find(seed.tasks, params.taskId)) ? `Task with name '${name}' already exists` : undefined;
    }
    if (!["projects.create", "projects.update", "projects.createFromTemplate"].includes(action)) return undefined;
    const create = action === "projects.create", copy = action === "projects.createFromTemplate", current = action === "projects.update" ? find(seed.projects, params.projectId) : undefined;
    const client = filled(body.clientId) ? find(seed.clients, body.clientId) ?? null : undefined;
    if (client !== undefined) {
        if (!client) return "Client doesn't belong to Workspace";
        if (copy && client.archived !== false) return undefined;
        // A project keeps its own client in an update after somebody archived the client (measured 2026-12-23).
        if (client.archived === true && client.id !== current?.clientId) return create ? "You can not create entities for archived client." : "Can't set archived client.";
    }
    if (!filled(name) || (!create && !copy && (client !== undefined || current?.clientId))) return undefined;
    return projectNameTaken(seed, name, body.clientId, current) ? `${name} project for client ${client?.name ?? ""} already exists.` : undefined;
}

const probe = "probe-project-writes.json#/rows/", writes = "live-project-writes.json#/rows/", omitted = "omit-defaults-roles.json#/rows/";
const lists = "live-task-empty-lists.json#/rows/", emptied = "live-empty-texts.json#/rows/", nulled = "live-null-fields.json#/rows/";
const gaps = "live-everyday-gaps.json#/rows/", nulls = "reads-nulls.json#/rows/", manager = "live-project-manager.json#/rows/", assigned = "has assignees", grouped = "has user groups";
/**
 * The first recording of an accepted request for each part beyond the plain fields of a task or a new project, by operation and role: a field of the body,
 * or that the task has assignees or user groups. For a time entry the task of the entry counts.
 */
const fullRequests = {
    "projects.create": { owner: { estimate: probe + 21, memberships: probe + 22, tasks: probe + 23 } },
    "tasks.create": { owner: { assigneeIds: probe + 6, assigneeId: probe + 18, userGroupIds: probe + 12, estimate: probe + 7, budgetEstimate: probe + 8 },
        project_manager: { assigneeIds: manager + 83, estimate: manager + 83 },
        team_manager: { assigneeIds: gaps + 50, userGroupIds: gaps + 52, estimate: gaps + 54, budgetEstimate: gaps + 56 },
        member: { assigneeIds: gaps + 38, userGroupIds: gaps + 40, estimate: gaps + 42, budgetEstimate: gaps + 44 } },
    "tasks.update": {
        owner: { [assigned]: omitted + 36, [grouped]: probe + 14, assigneeIds: writes + 203, assigneeId: probe + 17, userGroupIds: probe + 16, estimate: omitted + 26, budgetEstimate: probe + 16 },
        admin: { [assigned]: omitted + 55, assigneeIds: "reads-effect-e1-admin.json#/rows/11", estimate: "reads-effect-e1-admin.json#/rows/11" },
        project_manager: { [assigned]: omitted + 96, assigneeIds: manager + 67, userGroupIds: manager + 81, estimate: manager + 75, budgetEstimate: manager + 79 },
        // The rows cited here for the assignees of the team manager and the member do not show the task before the request. These roles may only repeat its values: see
        // keepsAssignees.
        // Exception: for a team manager's list of assignees, which only an empty one still reaches, the source is held out: reads-effect-e1-team-manager.json.
        team_manager: { assigneeIds: "reads-effect-e1-team-manager.json#/rows/9", estimate: gaps + 58, budgetEstimate: gaps + 58 },
        member: { assigneeIds: "reads-effect-e1-member.json#/rows/10", estimate: gaps + 46, budgetEstimate: gaps + 46 },
    },
    "tasks.delete": { owner: { [assigned]: "live-task-delete-assigned.json#/rows/13" }, admin: { [assigned]: "live-task-delete-assigned.json#/rows/17" } },
    "tasks.get": { owner: { [assigned]: omitted + 30, [grouped]: probe + 13 }, admin: { [assigned]: lists + 46 }, project_manager: { [assigned]: manager + 24, [grouped]: manager + 25 } },
    "tasks.list": { owner: { [assigned]: writes + 212 }, admin: { [assigned]: writes + 220 }, project_manager: { [assigned]: manager + 22, [grouped]: manager + 22 },
        team_manager: { [assigned]: writes + 228 }, member: { [assigned]: writes + 236 } },
    "timeEntries.create": { owner: { [assigned]: nulls + 22 } },
    "timeEntries.get": { owner: { [assigned]: nulls + 24 }, project_manager: { [assigned]: manager + 57 } },
};
/** What a task has without people, an estimate and a budget, and the lists of a new project without other members and without tasks. */
const zeroParts = { assigneeIds: [], userGroupIds: [], estimate: "PT0S", budgetEstimate: 0, memberships: [], tasks: [] };
/**
 * The recordings of a request that sends one of these values, by operation and role. An empty list of an update takes the assignees away, as a missing one
 * does. The other values are recorded for a task that has them already, also all in one body with another status (rows 24 and 42).
 */
const zeroRequests = {
    "projects.create": { owner: { memberships: nulled + 61, tasks: nulled + 62 } },
    "tasks.create": { owner: { assigneeIds: emptied + 113, userGroupIds: nulled + 90 } },
    "tasks.update": { owner: { assigneeIds: lists + 12, userGroupIds: lists + 12, estimate: lists + 21, budgetEstimate: lists + 21 },
        admin: { assigneeIds: lists + 30, userGroupIds: lists + 30, estimate: lists + 39, budgetEstimate: lists + 39 }, project_manager: { assigneeIds: manager + 73 } },
};
const isZero = (part, value) => Array.isArray(zeroParts[part]) ? Array.isArray(value) && !value.length : value === zeroParts[part];
const bodyParts = { tasks: ["assigneeIds", "assigneeId", "userGroupIds", "estimate", "budgetEstimate"], projects: ["estimate", "memberships", "tasks"] };
/** The parts that the body of this write can have beyond the plain fields. */
export const partsOf = action => ["tasks.create", "tasks.update", "projects.create", "projects.update"].includes(action) ? bodyParts[action.split(".")[0]] : [];

/** The recording of a request of this role with the value that `body` has for the part, or that the task has the part. `task` is the one before an update. */
function partRow(action, role, part, body, task) {
    const value = body?.[part], zeroRow = zeroRequests[action]?.[role]?.[part];
    if (zeroRow && isZero(part, value) && (part === "assigneeIds" || !task || isZero(part, task[part] ?? zeroParts[part]))) return zeroRow;
    return value === null || value?.length === 0 ? undefined : fullRequests[action]?.[role]?.[part];
}

/**
 * The parts of this body that a recording shows for the role. A model decision takes an admin for the owner, and every value of a part that a recording of
 * the role has. Its reply says that the model decided.
 */
export const shownParts = (action, role, modeled, body, task) => partsOf(action).filter(key => modeled ? fullRequests[action]?.[administers(role) ? "owner" : role]?.[key] :
    partRow(action, role, key, body, task));

/** Gives the reason why no recording shows this part of a request: from nobody, or only from the roles in `closest`. */
export function unshownPart(action, part, role, body, task) {
    const field = partsOf(action).includes(part), value = body?.[part], zeroRow = zeroRequests[action]?.[role]?.[part], zero = isZero(part, value);
    const roles = [...new Set([fullRequests, zeroRequests].flatMap(rows => Object.keys(rows[action] ?? {})))].filter(other => partRow(action, other, part, body, task));
    const named = zero || value === null || value?.length === 0 ? " " + JSON.stringify(value) : zeroRow ? " other than " + JSON.stringify(zeroParts[part]) : "";
    const what = field ? "with " + part + named + " in the body" + (zero && zeroRow ? ", for a task that has another value." : ".") :
        (action.startsWith("tasks.") ? "for a task that " : "for an entry on a task that ") + part + "." + (action === "tasks.delete" ? " An update of the task that leaves them out takes them away." : "");
    return roles.length ? outside("No recording of this role has an accepted request of this operation " + what, "role", roles) :
        outside("No recording has an accepted request of this operation " + what, field ? "body." + part : "seed.tasks");
}

/**
 * The recording of a request with one of these parts: its row, false for a request without them, or undefined with the reason. The answer to a plain
 * request says nothing about one with, for example, assignees.
 */
export function fullRequestRow(action, params, { body, query }, { role, userId, seed: { tasks = [], entries = [] } }) {
    const inputs = [body].flat().filter(plain), ofTasks = action.startsWith("tasks."), parts = partsOf(action).filter(key => body?.[key] !== undefined);
    const ids = new Set([params.timeEntryId, ...inputs.map(item => item.id), ...[body?.timeEntryIds, query?.["time-entry-ids"]].flat()].filter(Boolean));
    const linked = !action.startsWith("timeEntries.") ? [] : [...inputs, ...entries.filter(entry => ids.has(entry.id) ||
        (action === "timeEntries.updateForUser" && entry.userId === params.userId && entry.timeInterval?.end === null))].map(item => item.taskId);
    const concerned = tasks.filter(task => !ofTasks ? linked.includes(task.id) : action === "tasks.list" ? task.projectId === params.projectId : task.id === params.taskId);
    if (concerned.some(task => assignedTask({ ...task, userGroupIds: null }))) parts.push(assigned);
    if (concerned.some(task => assignedTask({ userGroupIds: task.userGroupIds }))) parts.push(grouped);
    if (!parts.length) return false;
    const task = action === "tasks.update" ? concerned[0] : undefined, missing = parts.find(part => !partRow(action, role, part, body, task));
    if (missing) return unshownPart(action, missing, role, body, task);
    if (action === "timeEntries.create" && !concerned.every(task => task.assigneeIds?.includes(userId))) {
        return outside("No recording creates an entry on a task that only other people are assigned to.", "body.taskId");
    }
    if (action === "projects.create") {
        const more = [body.tasks ?? []].flat().some(task => Object.keys(task ?? {}).some(key => key !== "name"));
        if (more) return outside("No recording creates a project with a task that has more than a name.", "body.tasks");
        const unlike = [body.memberships ?? []].flat().some(member => member?.userId === userId || member?.membershipStatus !== "ACTIVE" || member?.membershipType !== "PROJECT");
        if (unlike) return outside("No recording creates a project with a membership of the caller, or with one that is not ACTIVE and PROJECT.", "body.memberships");
    }
    const row = partRow(action, role, parts[0], body, task);
    return "spec/evidence/" + (row.startsWith("role-") ? "" : "recordings/") + row;
}

const granted = "recordings/repeats-project-manager-r13.json#/rows/", kept = "recordings/clears-project-manager.json#/rows/", matrix = "role-access-matrix.json#/rows/";
const denied = "Access Denied", hiddenRates = "Action not allowed. Enable rates in your workspace settings.";
/**
 * What recordings show of a project manager in a project that it manages: the row for a public project, and for a private one that it is a member of.
 * The person got the role in row 2 of the first recording, in rows 14 and 17 of omit-defaults-roles.json, and before the first row of the others.
 * A refusal has its text, and `fields` are the only ones of the body that such a row sends. The project is active but in `inArchive`, and the task is
 * ACTIVE where nothing else stands. `reserved` is the refusal while whoCanCreateTasks is ADMINS.
 */
const managerRows = {
    "projects.get": { public: granted + 56, private: kept + 15 },
    "projects.update": { public: granted + 55, private: "recordings/" + omitted + 92, fields: ["name", "note", "billable", "isPublic", "color", "archived"] },
    "projects.updateEstimate": { public: granted + 59, private: kept + 0, fields: ["timeEstimate", "budgetEstimate"] },
    "projects.updateTemplate": { private: kept + 16, refusal: denied },
    "projects.setMembers": { public: granted + 63, private: matrix + 365, fields: ["userIds", "remove"] },
    "projects.updateMemberships": { public: granted + 67, private: kept + 17, refusal: hiddenRates },
    "projects.updateUserHourlyRate": { public: granted + 71, refusal: hiddenRates },
    "projects.updateUserCostRate": { public: granted + 75, refusal: hiddenRates },
    "projects.delete": { private: granted + 88, refusal: denied },
    "tasks.list": { public: granted + 4, private: matrix + 366 },
    "tasks.get": { public: granted + 8, private: matrix + 369 },
    "tasks.create": { public: granted + 3, private: matrix + 370, reserved: matrix + 904 },
    "tasks.update": { public: granted + 7, private: matrix + 374, reserved: matrix + 908 },
    "tasks.delete": { public: granted + 20, taskStatus: "DONE" },
    "tasks.updateBillableRate": { public: granted + 11, refusal: denied },
    "tasks.updateCostRate": { public: granted + 15, refusal: denied },
};
/** What the walk of the role matrix shows of a project that the project manager made itself, while everyone creates projects. */
const madeRows = { "projects.delete": { private: matrix + 462 }, "projects.updateMemberships": { public: matrix + 467, fields: ["memberships"] } };
/** The update of row 87 archived the project, and so did the walk before its deletion. Neither names `isPublic`, so the project was private then (`namedRecord`). */
const inArchive = new Set([granted + 88, matrix + 462]);
/** Whether the caller is a project manager who manages this project, by its role in the roster. */
export const isManager = (role, seed, userId, projectId) => role === "project_manager" && managesProject({ role, users: seed.users, userId }, projectId) === true;
/** Whether recordings show this operation from a project manager in a project that it manages. */
export const shownToManagers = action => Object.hasOwn(managerRows, action);

/**
 * The recorded answer to a project manager in a project that it manages, or undefined with the reason. `free` says that a project manager may do the
 * same in a project that it does not manage. The role takes no right away, so an archived project or another status of the task changes nothing then.
 * Neither changes a read for any role. `made` says that the caller made the project.
 */
export function managerAnswer(action, { visibility, archived, projectMember, taskStatus = "ACTIVE" }, { params, body }, { settings, seed, made }, free) {
    const [table, verb] = action.split("."), who = "a project manager who manages the project";
    const rates = verb === "updateMemberships" && [body.memberships ?? []].flat().some(member => member?.hourlyRate || member?.costRate);
    const own = made && settings?.onlyAdminsCreateProject !== true && !rates && madeRows[action]?.[visibility];
    const shown = own ? madeRows[action] : managerRows[action], row = shown[visibility];
    const answer = (source, text, evidence = "observed") => ({ evidence, source: "spec/evidence/" + source, ...(text === undefined ?
        { status: "supported", http: verb === "create" ? 201 : 200, code: null } : { status: "restricted", http: 403, code: 501, reason: text, text }) });
    if (!row || projectMember === false) {
        const other = ["public", "private"].find(key => key !== visibility && shown[key]);
        return outside(`No recording shows this request from a project manager for a ${visibility} project that it manages${row ? " and is no member of" : ""}.`, "seed.projects",
            row ? undefined : ["a " + other + " project"]);
    }
    if (table === "tasks" && /^(?:create|update|delete)$/.test(verb) && tasksReserved(settings)) {
        // The rows give the status and the code, and every other refusal of a task write by role has this text.
        if (shown.reserved && visibility === "private" && settings.entityCreationPermissions?.whoCanCreateTasks === "ADMINS") return answer(shown.reserved, denied);
        return outside(`No recording shows ${who} and writes a task in this ${visibility} project while whoCanCreateTasks is not EVERYONE.`, "settings.entityCreationPermissions");
    }
    if (!own && /^(?:delete|updateTemplate)$/.test(verb) && table === "projects" && settings?.onlyAdminsCreateProject !== true) {
        // role-access-matrix.json rows 462 and 466
        return outside("This refusal of " + who + " is recorded only while onlyAdminsCreateProject is true. Where everyone creates projects, a project manager may do it in a project that it created itself.",
            "settings.onlyAdminsCreateProject");
    }
    if (shown.refusal === hiddenRates || /^tasks\..*Rate$/.test(action)) {
        if (settings?.onlyAdminsSeeBillableRates === false) return outside("No recording names the settings under which " + who + " may write a rate. " +
            "The walk of the roles had it allowed under Roles & permissions (role-access-matrix.json rows 1192 to 1196), and this workspace has onlyAdminsSeeBillableRates false.",
            "settings.onlyAdminsSeeBillableRates");
    }
    const state = archived === inArchive.has(row), needed = shown.taskStatus ?? "ACTIVE", status = table !== "tasks" || /^(?:list|create)$/.test(verb) || taskStatus === needed;
    if (!free && verb !== "get" && !(state && status)) {
        return state ? outside("This request of " + who + " is recorded only for a task that is " + needed + ".", "seed.tasks") :
            outside("This request of " + who + " is recorded only for an " + (inArchive.has(row) ? "archived" : "active") + " project.", "seed.projects");
    }
    const other = shown.fields && Object.keys(body ?? {}).find(key => !shown.fields.includes(key));
    if (other) return outside("No recording shows " + who + " and sends " + other + " in the body of this request.", "body." + other);
    if (/^updateUser/.test(verb) && !find(seed.projects, params.projectId).memberships?.some(member => member.userId === params.userId)) {
        return outside("This refusal of " + who + " is recorded only for the rate of a member of the project.", "path.userId");
    }
    if (verb === "setMembers") {
        if (body.remove === true) return outside("No recording shows " + who + " and takes members out of it.", "body.remove");
        if (!Array.isArray(body.userIds) || !body.userIds.length || !body.userIds.every(id => find(seed.users, id))) {
            return outside("This request of " + who + " is recorded only with userIds that name people of the workspace.", "body.userIds");
        }
    }
    if (verb === "updateMemberships" && !rates && !own) {
        // role-access-matrix.json row 467
        return outside("Without an hourlyRate or a costRate, this request of a project manager is recorded only for a public project that it made itself in the twin, while onlyAdminsCreateProject is not true.", "body.memberships");
    }
    return answer(row, shown.refusal, state && status ? "observed" : "inferred");
}

/**
 * What the walk of the roles shows of an active task in an active private project that the caller belongs to without managing it, and of the same request
 * while whoCanCreateTasks is ADMINS. The role of the team manager may create tasks in the first row and not in the second. `fields` are those of its bodies.
 */
const joinedRows = {
    "tasks.create": { http: 201, fields: ["name"], member: [199, 877], team_manager: [548, 931] },
    "tasks.update": { http: 200, fields: ["name", "estimate", "status"], member: [203, 881], team_manager: [552, 935] },
};
/** The recorded answer to a member or a team manager who writes a task of such a project. Undefined where the walk shows none. */
export function joinedAnswer(action, { visibility, archived, managed, projectMember, taskStatus = "ACTIVE" }, body, { role, settings, scope }) {
    const shown = joinedRows[action], rows = shown?.[role], reserved = tasksReserved(settings);
    if (!rows || visibility !== "private" || archived || managed || !projectMember || taskStatus !== "ACTIVE") return undefined;
    if (reserved && role === "team_manager" && scope.teamManagerCreation !== false) return undefined;
    // In a public project the roles are refused too where project managers may create tasks (capabilities-creation-20261213063057786.json rows 15 and 17),
    // and may send the other fields.
    const seen = reserved ? settings.entityCreationPermissions?.whoCanCreateTasks === "ADMINS" : Object.keys(body ?? {}).every(key => shown.fields.includes(key));
    return { evidence: seen ? "observed" : "inferred", source: "spec/evidence/" + matrix + rows[Number(reserved)],
        ...(reserved ? { status: "restricted", http: 403, code: 501, reason: denied, text: denied } : { status: "supported", http: shown.http, code: null }) };
}

/**
 * Whether the assignees of a task forbid this update of it. An update without `assigneeIds` takes them away (omit-defaults-roles.json rows
 * 36, 55 and 96: the owner, an admin and the project's manager), and a team manager and a member may not do that, not even the assignee: 403,
 * and the task stays as it was (rows 78, 83, 108 and 112; live-project-writes.json rows 204, 205 and 212). Both get the same refusal for the first
 * assignees and for another estimate, whether they belong to the project or not, in a public project (live-manager-in-project.json rows 15 and 17,
 * live-manager-task-updates.json rows 14, 15, 19 and 20, live-member-task-updates.json rows 14, 16, 23 and 25) and in a private one (live-manager-in-project.json
 * rows 29, 31, 35 and 37), also for somebody who belongs to it only through a user group (live-everyday-gaps.json rows 65 and 67). The estimate that the task has
 * already is accepted (rows 20 and 22 there). Not measured: assignees that the task has already. Undefined for what no recording shows.
 */
export function keepsAssignees({ projectId, taskId }, body, { role, userId, settings, seed }) {
    const project = find(seed.projects, projectId), task = find(seed.tasks, taskId);
    if (!project || !task || !seesProject(project, seed, userId) || tasksReserved(settings) ||
        managesProject({ role, users: seed.users, userId }, projectId) !== false) return false;
    if (!assignedTask(task)) {
        const people = [body.assigneeIds ?? []].flat(), assigns = people.length > 0 && people.every(id => find(seed.users, id));
        if (!["team_manager", "member"].includes(role) || !(assigns || (isDuration(body.estimate) && body.estimate !== (task.estimate ?? zeroParts.estimate)))) return false;
        if (project.archived || task.status !== "ACTIVE") return outside("No recording shows whether this role may change the assignees or the estimate of a finished task or in an archived project.", "seed.tasks");
        return true;
    }
    const named = ["assigneeIds", "assigneeId", "userGroupIds"].find(key => body[key] !== undefined);
    if (named) return outside("No recording shows whether this role may name the assignees of a task that has some.", "body." + named);
    if (!["team_manager", "member"].includes(role)) return outside("No recording shows this update of a task with assignees by a project manager of other projects.", "role");
    if (!project.public || project.archived || task.status !== "ACTIVE" || !task.assigneeIds?.length || task.userGroupIds?.length) {
        return outside("A task with assignees is recorded for this role only while it is active, in a public project, and without user groups.", "seed.tasks");
    }
    return true;
}

const many = value => value === undefined ? undefined : [].concat(value);

/** A custom field as one project sees it: the project's own value and status, or else the workspace's. */
function projectField({ id, name, type, status, workspaceDefaultValue, projectDefaultValues }, projectId) {
    const own = projectDefaultValues?.find(item => item.projectId === projectId);
    return { customFieldId: id, name, type, value: own?.value ?? workspaceDefaultValue ?? null, status: own?.status ?? status };
}

/** Whether the twin has no answer for a hydrated project. A member and a team manager get its expenses while onlyAdminsSeeProjectStatus is off (live-everyday-gaps.json rows 80 to 83). */
export function hydrationUnseen(rows, { role, workspace }) {
    if (!rows.every(Boolean)) return true;
    if (administers(role)) return false;
    const hides = workspace.workspaceSettings.onlyAdminsSeeProjectStatus !== false, spent = (hides || role === "project_manager") && rows.some(row => row.expenses.length);
    if (!spent && !(hides && role === "member" && rows.some(row => row.tasks.some(task => task.duration)))) return false;
    outside("No recording shows a " + role.replace("_", " ") + " a hydrated project with " + (spent ? "expenses" : "task totals") + (hides ? " while onlyAdminsSeeProjectStatus is on" : "") +
        ". Leave hydrated out and read the " + (spent ? "expenses" : "tasks") + " by themselves.", "query.hydrated");
    return true;
}

/**
 * One project as a request with hydrated=true shows it (spec/evidence/recordings/probe-project-lists.json, rows 31, 48 and 50,
 * probe-project-records.json, rows 9 to 11 and 33). A read shows the time-entry fields unless it asks for the user fields; a
 * list shows both. Only a workspace with task rates shows the budget of the tasks here (live-settings-rates.json row 136), the others null,
 * also to the owner (live-project-amounts.json rows 51 and 65). Undefined as for `taskReply`.
 */
export function hydratedProject({ clientName, estimateReset, ...row }, ctx, entityType) {
    const { state, workspace } = ctx;
    const client = state.clients.find(item => item.id === row.clientId) ?? null;
    const currency = workspace.currencies?.find(item => item.id === client?.currencyId) ?? workspace.currencies?.find(item => item.isDefault);
    const expenses = (state.expenses ?? []).filter(expense => expense.projectId === row.id).map(expense => ({ id: expense.id,
        workspaceId: expense.workspaceId, userId: expense.userId, date: expense.date, projectId: row.id, taskId: expense.taskId ?? null,
        categoryId: expense.categoryId, notes: expense.notes ?? null, quantity: expense.quantity, billable: expense.billable,
        fileId: expense.fileId ?? null, fileUrl: expense.fileUrl ?? "", total: expense.total, locked: expense.locked ?? false }));
    const tasks = taskRows(row.id, ctx), budgets = workspace.workspaceSettings?.taskRateEnabled === true;
    return tasks && { ...row, client, tasks: ordered(tasks, "ID").map(task => ({ ...task, budgetEstimate: budgets ? task.budgetEstimate : null, favorite: false })),
        customFields: state.customFields.filter(field => entityType === undefined || field.entityType === entityType).map(field => projectField(field, row.id)),
        ...(currency && { currency: { id: currency.id, code: currency.code } }), expenses, favorite: false };
}

// The rows of reads-role-<role>-nulls.json in which a member and a team manager read an active private project of their own.
const ownReads = { "projects.get": 20, "tasks.list": 21, "tasks.get": 23 }, ownReaders = { member: "member", team_manager: "team-manager" };

/** The recorded answer to a member or a team manager who reads an active private project that it belongs to. */
export function ownProjectAnswer({ action, params }, { seed, role, userId }) {
    const project = ownReads[action] && ownReaders[role] && find(seed.projects, params.projectId);
    if (project?.public !== false || project.archived !== false || !seesProject(project, seed, userId)) return undefined;
    if (params.taskId && find(seed.tasks, params.taskId)?.projectId !== project.id) return undefined;
    return { status: 200, source: `spec/evidence/recordings/reads-role-${ownReaders[role]}-nulls.json#/rows/${ownReads[action]}` };
}

/** The projects that the caller sees: an administrator every one, another role the public ones and its own. */
export const visibleProjects = (rows, { role, userId, state }) => administers(role) ? rows : rows.filter(project => seesProject(project, state, userId));

/**
 * The projects of a list, by the client, user and group filters of the request and in its order. Names order them by
 * default. Clockify accepts `access` and lists every project whatever it says (probe-project-lists.json, rows 27, 28 and 47).
 */
export function projectRows(rows, query, ctx, headers) {
    const { state } = ctx;
    const clients = many(query.clients), users = many(query.users), status = query["client-status"] ?? "ALL";
    if (clients) rows = rows.filter(row => clients.includes(row.clientId) === (query["contains-client"] !== "false"));
    if (users) rows = rows.filter(row => Boolean(row.memberships?.some(item => users.includes(item.userId))) === (query["contains-user"] !== "false"));
    if (status !== "ALL") rows = rows.filter(row =>
        state.clients.find(client => client.id === row.clientId)?.archived === (status === "ARCHIVED"));
    // Rows 41, 42, 45 and 46: an active user has no projects as INACTIVE, and the filter by a group without members filters nothing.
    if (query["user-status"] && (!users || query["contains-user"] === "false" || !users.every(id => rosterAssignment(state.users, id, ctx.workspaceId)))) {
        return outside("user-status is recorded only with users that are active members of the workspace, and without contains-user=false.", "query.user-status");
    }
    if (query["user-status"] === "INACTIVE") rows = [];
    // The filter by groups is `userGroups`, always together with contains-group. `user-groups` filters nothing, whatever the group has
    // (live-project-writes.json rows 189 to 194).
    const groups = many(query.userGroups), ignored = many(query["user-groups"]);
    if ([...groups ?? [], ...ignored ?? []].some(id => !find(state.groups, id))) {
        return outside("The filter by groups is recorded only with groups that exist.", groups ? "query.userGroups" : "query.user-groups");
    }
    if (groups ? !query["contains-group"] || ignored : query["contains-group"] && !ignored) {
        return outside("contains-group and userGroups are recorded only together, and without user-groups.", "query." + (groups ? "userGroups" : "contains-group"));
    }
    if (groups) rows = rows.filter(row => Boolean(row.memberships?.some(item => groups.includes(item.userId))) === (query["contains-group"] !== "false"));
    const column = query["sort-column"] ?? "NAME", clientName = row => state.clients.find(client => client.id === row.clientId)?.name ?? "";
    if (column !== "ID" && rows.some(row => typeof row.name !== "string")) return outside(
        "The twin orders projects by name only when each seeded project holds its name.", "seed.projects");
    const used = new Map(column === "PROGRESS" ? rows.map(row => [row, progress(row, state.expenses)]) : []);
    if ([...used.values()].includes(undefined)) return outside("The order by PROGRESS is recorded only for a time estimate and for a budget " +
        "without entries and expenses, both without a reset. Record it for a budget with a billable entry.", "query.sort-column");
    if (column === "BUDGET") return ordered(rows, "NAME"); // Clockify accepts BUDGET and lists by name, in both directions.
    // Projects with the same total or progress come in the order of their names (live-project-writes.json rows 197 to 200), and those of the same client too
    // (live-page-sizes.json rows 87 to 91).
    // Capital letters do not count, and the projects without a client come first (measured 2026-12-23 with the clients a, b, C and D).
    const by = { CLIENT_NAME: (a, b) => text(clientName(a).toLowerCase(), clientName(b).toLowerCase()), PROGRESS: (a, b) => used.get(a) - used.get(b) };
    const sorted = ordered(rows, column, query["sort-order"], by[column], ["DURATION", "PROGRESS", "CLIENT_NAME"].includes(column) ? columns.NAME : undefined);
    // For the descending order, and for projects without a client, the names in the recording run like the IDs, so that either may decide
    // (probe-project-lists.json rows 18 and 19).
    const untold = (row, next) => next && (query["sort-order"] === "DESCENDING" || !clientName(row)) && clientName(row) === clientName(next) && next.id < row.id;
    if (column === "CLIENT_NAME" && sorted.some((row, at) => untold(row, sorted[at + 1]))) headers["X-Clockify-Emulator-Evidence"] = "inferred";
    return sorted;
}

/**
 * A new project from a template (probe-project-records.json, rows 23 to 30, live-project-writes.json rows 157 to 159): it has the template's
 * rates, note, estimates, members with their rates, tasks, all of them ACTIVE, and field values, and only the client and color of the
 * request. Its budget counts no expenses, also where that of the template does. `present` makes the reply to the caller.
 */
export function copiedProject(template, body, ctx, present) {
    const { state, workspace, workspaceId, userId, nextId, view } = ctx;
    const isPublic = body.isPublic ?? (workspace.workspaceSettings.isProjectPublicByDefault === template.public ? template.public : undefined);
    if (isPublic === undefined) return outside("No recording copies a template without isPublic when the workspace makes projects " +
        (template.public ? "private." : "public or does not say."), "body.isPublic");
    const currency = workspace.currencies?.find(row => row.isDefault)?.code;
    if (!currency) return outside("The workspace has no default currency.");
    const blank = { hourlyRate: null, costRate: null };
    const memberships = template.memberships.map(({ userId: member, membershipStatus, hourlyRate = null, costRate = null }) =>
        ({ userId: member, membershipStatus, hourlyRate, costRate }));
    if (!memberships.some(row => row.userId === userId)) memberships.push({ userId, membershipStatus: "ACTIVE", ...blank });
    const project = { name: body.name, workspaceId, archived: false, public: isPublic, memberships,
        hourlyRate: template.hourlyRate ?? { amount: 0, currency }, costRate: template.costRate ?? null, template: false, billable: template.billable,
        clientId: body.clientId ?? "", ...(template.note && { note: template.note }), ...(template.timeEstimate && { timeEstimate: template.timeEstimate }),
        ...(template.budgetEstimate && { budgetEstimate: { ...template.budgetEstimate, includeExpenses: false } }), duration: "PT0S" };
    return present(project) && (() => {
        project.id = nextId();
        project.color = projectColor({ ...body, id: project.id });
        view.write("projects", project.id, project);
        for (const { id, ...task } of state.tasks.filter(row => row.projectId === template.id)) {
            const copy = { ...task, ...blank, id: nextId(), projectId: project.id, status: "ACTIVE" };
            view.write("tasks", copy.id, copy);
        }
        for (const field of state.customFields) {
            const own = field.projectDefaultValues?.find(item => item.projectId === template.id);
            if (own) field.projectDefaultValues = [...field.projectDefaultValues, { ...own, projectId: project.id }];
        }
        return present(project);
    });
}

export const durationForm = "a duration such as PT1H30M";
export const isDuration = value => typeof value === "string" && /^PT(?=\d)(\d+H)?(\d+M)?(\d+S)?$/.test(value);

const assignees = ({ assigneeIds, assigneeId }) => assigneeIds ?? (assigneeId ? [assigneeId] : []);

/**
 * Why Clockify refuses the assignees of an administrator's task write, `{ message }`, `{ why }` when no recording shows it, or
 * undefined: write-errors-admin.json rows 62 and 63, probe-project-writes.json rows 3 to 6 and 15. A public project accepts
 * an assignee who is no member of it. Only a create says of a wrong `assigneeId` that it is no ID (live-other-types.json rows 93 and 100).
 */
export function assigneeRefusal(body, project, { users, groups }, creates) {
    const people = assignees(body), teams = body.userGroupIds ?? [];
    if (![people, teams].every(Array.isArray)) return undefined;
    if (!creates && !body.assigneeIds && body.assigneeId && !/^[0-9a-f]{24}$/i.test(body.assigneeId)) return { message: "Assignee is not a member of workspace" };
    const strangers = people.filter(id => !find(users, id)), unknownTeams = teams.filter(id => !find(groups ?? [], id));
    const malformed = strangers.map(id => malformedId(id, "body.assigneeIds")).find(Boolean) ??
        unknownTeams.map(id => malformedId(id, "body.userGroupIds", null)).find(Boolean);
    if (malformed) return malformed;
    if ((creates || project.public === true) && strangers.length) return { message: "User doesn't belong to Workspace" };
    if (unknownTeams.length) return { message: "User group doesn't belong to Workspace" };
    if (project.public === true || !Array.isArray(project.memberships)) return undefined;
    return [...people, ...teams].every(id => project.memberships.some(row => row.userId === id)) ? undefined :
        { message: "Assignee is not a member of project" };
}

/**
 * The assignees and estimates a task write stores (reads-nulls.json rows 12 to 17, probe-project-writes.json rows 7 to 18): an update that
 * leaves out the assignees removes them, and one that leaves out an estimate keeps it. Clockify takes a budget from a project manager, a team manager and a
 * member, and keeps the old one (live-project-manager.json rows 79 and 80, live-everyday-gaps.json rows 44 to 49 and 56 to 61).
 */
export const taskPlan = (body, current, role) => ({
    assigneeId: null,
    assigneeIds: assignees(body),
    userGroupIds: body.userGroupIds ?? [],
    estimate: body.estimate === undefined ? current?.estimate ?? "PT0S" : formatDuration(seconds(body.estimate)),
    budgetEstimate: (administers(role) ? body.budgetEstimate : undefined) ?? current?.budgetEstimate ?? 0,
});

/** The time estimate of a project that was created with one: stored, but not active (probe-project-writes.json row 21). */
export const projectEstimate = ({ estimate }) => {
    const stored = { estimate: formatDuration(seconds(estimate)), type: "MANUAL" };
    return { estimate: stored, timeEstimate: { ...noTimeEstimate, ...stored } };
};

const estimateWords = { type: ["AUTO", "MANUAL"], resetOption: ["WEEKLY", "MONTHLY", "YEARLY"] };

/**
 * Why Clockify refuses the estimates of an administrator's request, `{ message }`, `{ why }` when no recording shows it, or undefined
 * (live-project-writes.json rows 25 and 35, live-project-details.json rows 17 and 25).
 */
export function estimateRefusal({ timeEstimate, budgetEstimate }) {
    const faults = Object.entries(estimateWords).filter(([field, words]) =>
        [timeEstimate, budgetEstimate].some(row => row?.[field] != null && !words.includes(row[field]))).map(([field, words]) => notInSet(field, words, "can't"));
    if (timeEstimate?.active && budgetEstimate?.active) faults.push("Only one type of estimate can be active at a time.");
    if (faults.length > 1) return unseen("No recording shows which of the two faults of these estimates Clockify names.", "body");
    return faults.length ? { message: faults[0] } : undefined;
}

/**
 * The refusal of an amount that Clockify cannot read: a duration with a fraction (input-limits.json, project.time-fraction) or a text that does not begin
 * as one, and a word as a budget (measured 2026-12-23 with "8h", "08:00" and "abc").
 */
export function unreadableEstimate({ timeEstimate, budgetEstimate }) {
    const time = timeEstimate?.estimate, budget = whole(budgetEstimate?.estimate, "long");
    return typeof time === "string" && /\.\d+[HM]|^[^\s+\-Pp]/.test(time) ?
        refusal("JSON parse error: Cannot construct instance of `TimeEstimateRequest`, problem: Text cannot be parsed to a Duration", 400, 3002) :
        budget?.status ? budget : undefined;
}

/**
 * The two estimates of a project after a write (live-project-writes.json rows 15 to 33, live-project-details.json rows 11 to 28). The active one takes the values of the request, an amount without its fraction (input-limits.json
 * row 53). The other one turns inactive and keeps its values and its reset, whatever the request says about them and also when it
 * leaves the estimate out (live-estimate-left-out.json rows 11 to 28). Without an active one both lose their reset. An inactive
 * budget in the request makes none on a project without a budget.
 */
export function estimatesAfter(project, body, state) {
    const held = { timeEstimate: { ...noTimeEstimate, ...project.estimate, ...project.timeEstimate }, budgetEstimate: project.budgetEstimate ?? null };
    const on = Object.keys(held).find(key => body[key]?.active), next = {};
    // Clockify also reads a budget of digits in a text (measured 2026-12-23).
    const readable = { timeEstimate: isDuration, budgetEstimate: value => Number.isFinite(whole(value)) }, unread = Object.keys(held).find(key => body[key]?.estimate != null && !readable[key](body[key].estimate));
    if (unread) return outside("The amount of this estimate is recorded only as " + (unread === "timeEstimate" ? durationForm : "a number") + ".", "body." + unread + ".estimate");
    const summed = Object.keys(held).find(key => key !== on && fromTasks(held[key]) && estimatedTasks(state, project.id, key).length);
    if (summed) return outside("No recording shows the amount that an estimate from tasks has after it turns inactive.", "body." + summed);
    if (on) {
        // Only the type MANUAL keeps an amount. With AUTO, and also without a type, the active estimate comes from the tasks, and Clockify drops the
        // amount of the request with status 200 (live-estimate-types.json rows 11 to 36). Without `active` it changes nothing (rows 23 to 27, 38 and 39).
        const { estimate, type = "AUTO", resetOption = null, includeNonBillable = held.timeEstimate.includeNonBillable, includeExpenses = false } = body[on], auto = type === "AUTO";
        if (auto ? Object.keys(body[on]).some(key => !["active", "type", "estimate"].includes(key)) : type !== "MANUAL") {
            return outside("An active estimate is recorded only with the type MANUAL, or from the tasks and without another setting.", "body." + on);
        }
        // Without an amount, or with null, the time keeps its own one and the budget becomes 0 (live-open-estimate-without-amount.json rows 13 to 26).
        if (on === "timeEstimate" && !auto && estimate == null && held.timeEstimate.type !== "MANUAL") {
            return outside("A time estimate without an amount is recorded only for a project that has one of the type MANUAL.", "body.timeEstimate.estimate");
        }
        next[on] = on === "timeEstimate" ? { estimate: auto ? "PT0S" : formatDuration(seconds(estimate ?? held.timeEstimate.estimate)), type, resetOption, active: true, includeNonBillable } :
            { estimate: auto ? 0 : Math.trunc(estimate ?? 0), type, resetOption, active: true, includeExpenses };
    }
    for (const [key, old] of Object.entries(held).filter(([name, row]) => name !== on && row)) {
        next[key] = { ...old, active: false, resetOption: on ? old.resetOption ?? null : null };
    }
    return next;
}
