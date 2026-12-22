// The time-entry list of one user: the bounds it accepts and its hydrated rows, as the recordings probe-entry-list*.json and
// live-other-entries.json show them. The read of one entry gives the same hydrated row.
import { administers, coversPerson, holdsRole } from "./emulator-controls.mjs";
import { personView } from "./emulator-directory.mjs";
import { numberRefusal, sizeRefusal } from "./emulator-entities.mjs";
import { projectFields, projectReply } from "./emulator-project-controls.mjs";
import { taskFields, taskReply } from "./emulator-projects.mjs";
import { find, outside } from "./emulator-values.mjs";

const bounds = ["start", "end", "get-week-before"];
const boundForm = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;

const badBound = field => `You entered invalid value for field : [${field}]. Values that represent [${field}] can be null and can be empty. ` +
    `Please make sure that the [${field}] date is not greater than 9999-12-31 and not less than 0001-01-01. ` +
    `Ensure that the [${field}] date is in following format: "yyyy-MM-ddThh:mm:ssZ" Example: 2018-11-29T13:00:46Z.`;

/**
 * Clockify's refusal of the bounds that have another form. An empty bound counts as absent. Clockify named two wrong
 * bounds in either order for the same request; the twin follows the query.
 */
export function boundRefusal(query = {}) {
    // live-other-entries.json rows 51 to 56. No recording has another wrong page size.
    const paging = numberRefusal({ page: query.page }) ?? (query["page-size"] === "0" ? sizeRefusal(query) : undefined);
    if (paging) return { code: paging.code, message: paging.message };
    const wrong = Object.entries(query).filter(([key, value]) => bounds.includes(key) && typeof value === "string" && value && !boundForm.test(value));
    if (wrong.length) return { code: 501, message: wrong.map(([key]) => badBound(key)).join(",") };
}

const nullExcept = (row, shown) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, shown.includes(key) ? value : null]));

/**
 * One entry with hydrated=true: its tags, task, project and user as records, and no approval fields. An administrator
 * sees each record in full. Another caller sees its own entries almost so, and in another user's entry only the names of
 * the project and the task. No recording shows such an entry to a project manager. The project's duration is always PT0S,
 * and the task has the time of all its entries. The person is the one of the lists of people, and only an administrator sees it in an entry
 * without a project (live-settings-no-project.json rows 27 to 35, for a member). `reply` is the entry as the plain list shows it.
 */
export function hydratedEntry(reply, ctx) {
    const { state, role, userId } = ctx;
    const { approvalStatus, detailedApprovalStatus, currentApprovalLevel, ...entry } = reply;
    const tagIds = entry.tagIds ?? [];
    const tags = tagIds.map(id => find(state.tags, id));
    const project = entry.projectId ? find(state.projects, entry.projectId) : null;
    const task = entry.taskId ? find(state.tasks, entry.taskId) : null;
    const user = find(state.users, entry.userId);
    for (const [table, found] of Object.entries({ tags: tags.every(Boolean), projects: project !== undefined, tasks: task !== undefined, users: user })) {
        if (!found) return outside("A hydrated entry names a record that the seed does not hold in " + table + ".", "seed." + table);
    }
    const open = administers(role) || entry.userId === userId;
    if (holdsRole(role, "project_manager")) return outside("No recording shows a hydrated entry to a project manager.", "role");
    if (!open && holdsRole(role, "team_manager") &&
        find(state.users, userId)?.roles?.some(item => item.role === "TEAM_MANAGER" && item.entities && coversPerson(item.entities, entry.userId, state.groups) !== false)) {
        return outside("No recording shows a hydrated entry of a user whom the calling team manager manages.", "seed.users");
    }
    let shownProject = null;
    if (project) {
        const seen = (open ? projectReply : projectFields)(project, ctx);
        if (!seen) return undefined;
        const full = { ...seen, duration: "PT0S" };
        shownProject = open ? full : nullExcept(full, ["id", "name", "clientId", "workspaceId", "color", "clientName"]);
    }
    const shownTask = !task ? null : open ? taskReply(task, ctx) : nullExcept(taskFields(task, ctx), ["id", "name", "projectId"]);
    if (shownTask === undefined) return undefined;
    return { ...entry, tagIds, kiosk: null, project: shownProject,
        tags: tags.map(({ id, name, workspaceId = ctx.workspaceId, archived = false }) => ({ id, name, workspaceId, archived })),
        task: shownTask,
        user: administers(role) || (open && project) ? personView(user, ctx.workspaceId, state) : null };
}
