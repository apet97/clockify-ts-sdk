import { administers, rosterAssignment } from "./emulator-controls.mjs";
import { explained, find, outside, unaccepted } from "./emulator-values.mjs";
import { projectColor } from "./entry-shapes.mjs";

const set = "projects.setMembers";
const replace = "projects.updateMemberships";
const toggle = "projects.updateTemplate";
const list = "templateDeprecated.getTemplates";
const methods = { [set]: "POST", [replace]: "PATCH", [toggle]: "PATCH", [list]: "GET" };
const empty = rows => Array.isArray(rows) && rows.length === 0;
const text = value => typeof value === "string" && Boolean(value.trim()) && value !== "redacted";
const only = (record, keys) => record !== null && typeof record === "object" && !Array.isArray(record) &&
    Object.keys(record).every(key => keys.includes(key));
const zeroRate = rate => only(rate, ["amount", "currency"]) && rate.amount === 0 && rate.currency === "USD";
const table = "seed.projects", setting = "settings.onlyAdminsSeeBillableRates";
const emptyList = field => outside("With decisions: \"recorded\" the twin answers this request only with " + field + ": [].", "body." + field);
function one(rows, id) {
    if (!Array.isArray(rows) || !text(id)) return;
    const matches = rows.filter(row => row?.id === id);
    if (matches.length === 1) return matches[0];
}

/** The time estimate of a project that never got one. */
export const noTimeEstimate = { estimate: "PT0S", type: "AUTO", resetOption: null, active: false, includeNonBillable: true };
const noRates = { hourlyRate: null, costRate: null };

/** The tasks of a project that give its estimate from tasks an amount: those with a time for `timeEstimate`, and those with a budget for `budgetEstimate`. */
export const estimatedTasks = ({ tasks = [] }, projectId, key) =>
    tasks.filter(task => task.projectId === projectId && (key === "budgetEstimate" ? task.budgetEstimate : (task.estimate ?? "PT0S") !== "PT0S"));
/** Whether the estimate comes from the tasks. Clockify adds them up again on each read (live-estimate-types.json rows 11 to 18). */
export const fromTasks = estimate => estimate?.active === true && estimate.type === "AUTO";

/**
 * A project with every field of the recorded replies (live-task-rates.json, rows 13 to 32), as an administrator reads it. What the
 * stored project leaves out reads as Clockify's value for a project without it.
 */
export function projectFields(row, { state, workspace }) {
    const timeEstimate = { ...noTimeEstimate, ...row.estimate, ...row.timeEstimate }, [task] = fromTasks(timeEstimate) ? estimatedTasks(state, row.id, "timeEstimate") : [];
    if (task) timeEstimate.estimate = task.estimate;
    const { estimate, type } = timeEstimate;
    const currency = workspace?.currencies?.find(item => item.isDefault)?.code;
    return { ...noRates, ...(currency && { hourlyRate: { amount: 0, currency } }), clientId: "", ...row, color: projectColor(row),
        estimate: { estimate, type }, clientName: find(state.clients, row.clientId)?.name ?? row.clientName ?? "", note: row.note ?? "", timeEstimate,
        budgetEstimate: row.budgetEstimate ? { resetOption: null, includeExpenses: false, ...row.budgetEstimate } : null,
        estimateReset: row.estimateReset ?? null, memberships: (row.memberships ?? []).map(member =>
            ({ ...noRates, membershipStatus: "ACTIVE", ...member, targetId: row.id, membershipType: "PROJECT" })) };
}

/** Whether a recording shows the estimate that this project takes from its tasks. `row` has every field. */
export function estimateSeen(row, { state }) {
    const parts = key => fromTasks(row[key]) ? estimatedTasks(state, row.id, key) : [], times = parts("timeEstimate");
    return times.length > 1 || times[0]?.status === "DONE" || parts("budgetEstimate").length ?
        outside("A project whose estimate comes from its tasks is recorded only with one open task that has a time estimate, or with none that has an estimate.", "seed.tasks") : true;
}

/**
 * A project as a reply shows it to the caller, or undefined where no recording shows its amounts to this role. The setting
 * onlyAdminsSeeBillableRates decides for every role below admin. On, the rates and the amount of the budget are null
 * (capabilities-sweep-baseline-20261213213822215.json rows 23, 37, 51 and 65, live-task-rates.json rows 20, 25 and 30,
 * reads-role-member-nulls.json row 2, live-settings-task-rates.json rows 69 to 77). Off, each role reads every amount as the administrator does
 * (capabilities-sweep-member-rates-on-20261214044552030.json rows 28, 42, 56 and 70, live-settings-rates.json rows 69 to 77 and 102 to 110).
 */
export function projectReply(row, ctx) {
    const full = projectFields(row, ctx), { memberships, budgetEstimate } = full;
    if (!estimateSeen(full, ctx)) return undefined;
    const hides = ctx.workspace?.workspaceSettings?.onlyAdminsSeeBillableRates;
    if (administers(ctx.role) || hides === false) return full;
    if (hides === undefined && (budgetEstimate || [row, ...memberships].some(item => item.hourlyRate || item.costRate))) {
        return outside("The twin shows a project with rates or a budget to a role below admin only when onlyAdminsSeeBillableRates is true or false.", setting);
    }
    return { ...full, ...noRates, budgetEstimate: budgetEstimate && { ...budgetEstimate, estimate: null },
        memberships: memberships.map(member => ({ ...member, ...noRates })) };
}

function freshProject(seed, { workspaceId, projectId }) {
    const project = one(seed.projects, projectId);
    if (!project) return outside("The seed does not hold one project with the ID of the path.", "path.projectId");
    if (!only(project, ["id", "workspaceId", "name", "archived", "public", "billable", "clientId", "duration",
        "template", "memberships", "hourlyRate", "costRate", "color"]) ||
        project.workspaceId !== workspaceId || !text(project.name) || project.public !== true || project.archived !== false ||
        typeof project.template !== "boolean" || typeof project.billable !== "boolean" || project.duration !== "PT0S" ||
        ![undefined, ""].includes(project.clientId) || (project.color !== undefined && !text(project.color)) ||
        project.costRate != null || (project.hourlyRate !== undefined && !zeroRate(project.hourlyRate)) ||
        !Array.isArray(project.memberships) || project.memberships.length !== 1) {
        return outside("The recorded project is public and active. It has no client, no cost rate, a zero or absent hourly rate, " +
            "duration PT0S and one membership.", table);
    }
    const [owner] = project.memberships;
    if (!only(owner, ["userId", "targetId", "membershipStatus", "membershipType", "hourlyRate", "costRate"]) ||
        owner.membershipStatus !== "ACTIVE" || owner.costRate != null || owner.hourlyRate != null ||
        (owner.membershipType !== undefined && owner.membershipType !== "PROJECT") ||
        (owner.targetId !== undefined && owner.targetId !== projectId) ||
        !administers(rosterAssignment(seed.users, owner.userId, workspaceId)?.role)) {
        return outside("The one member of the recorded project is an active administrator of the seed roster with no rates.", table);
    }
    const uses = { tasks: seed.tasks, entries: seed.entries, expenses: seed.expenses ?? [], assignments: seed.assignments ?? [] };
    for (const [name, rows] of Object.entries(uses)) {
        if (!Array.isArray(rows) || rows.some(item => item?.projectId === projectId || item?.project?.id === projectId)) {
            return outside("The recorded project is not in use. The seed table " + name + " is absent or has a row for this project.",
                "seed." + name);
        }
    }
    return project;
}

function emptyGroup(action, body, seed, workspaceId) {
    const keys = action === set ? ["remove", "userIds", "userGroups"] : ["memberships", "userGroups"];
    if (!only(body, keys)) return unaccepted("body", body, keys);
    if (action === set) {
        if (body.remove !== false) return outside("With decisions: \"recorded\" the twin answers this request only with remove: false.", "body.remove");
        if (!empty(body.userIds)) return emptyList("userIds");
    } else if (!empty(body.memberships)) return emptyList("memberships");
    const target = body.userGroups;
    if (!only(target, ["contains", "status", "ids"]) || target.contains !== "CONTAINS" ||
        target.status !== "ACTIVE" || !Array.isArray(target.ids) || target.ids.length !== 1) {
        return outside("With decisions: \"recorded\" the twin answers this request only when userGroups has contains: \"CONTAINS\", status: \"ACTIVE\" and one ID.", "body.userGroups");
    }
    const [id] = target.ids;
    const group = one(seed.groups, id);
    if (group?.workspaceId !== workspaceId || !text(group.name) || !empty(group.userIds) || !empty(group.teamManagers) ||
        seed.users.some(user => user?.id === id) || seed.projects.some(project => project?.id === id ||
            (Array.isArray(project?.memberships) && project.memberships.some(member => member?.userId === id)))) {
        return outside("The recorded group is a named seed group with no members and no team managers. No user or project member " +
            "has its ID.", "seed.groups");
    }
    return group;
}

function control(action, params, request, { workspaceId, userId, role, seed }) {
    const { method, path, query = {}, body } = request;
    const { workspaceId: workspace, projectId } = params;
    if (!Object.hasOwn(methods, action) || method !== methods[action]) return outside("The request method differs from the recorded method.");
    if (!text(workspace) || !text(userId) || (workspaceId !== undefined && workspace !== workspaceId)) {
        return outside("The request is recorded only with a caller ID, and with the ID of this workspace in the path.", "path.workspaceId");
    }
    if (!Array.isArray(seed?.users) || !role || rosterAssignment(seed.users, userId, workspace)?.role !== role) {
        return outside("The seed roster does not give the caller this role.", "seed.users");
    }
    const expected = "/workspaces/" + workspace + (action === list ? "/templates" :
        "/projects/" + projectId + (action === toggle ? "/template" : "/memberships"));
    if (path !== expected && path !== "/api/v1" + expected) return outside("The request path differs from the recorded path.");
    if (action === list) {
        if (body !== undefined) return outside("This request is recorded only without a body.", "body");
        if (seed.templates !== undefined && !empty(seed.templates)) {
            return outside("The template list is recorded only in a workspace with no templates.", "seed.templates");
        }
        if (!(only(query, []) || (only(query, ["name", "page-size"]) && text(query.name) && query["page-size"] === "1"))) {
            return outside("The template list is recorded with no query parameter, or with a name and page-size 1.", undefined,
                ["query.name", "query.page-size"]);
        }
        return { templates: seed.templates };
    }
    if (!only(query, [])) return unaccepted("query", query, []);
    // The two helpers give their own reasons.
    const project = freshProject(seed, params);
    if (!project) return;
    if (action === toggle) {
        if (only(body, ["isTemplate"]) && body.isTemplate === !project.template) return { project };
        return outside("With decisions: \"recorded\" the twin answers this request only when it changes the project: isTemplate: true for a project that is no template, false for a template.", "body.isTemplate");
    }
    if (project.template) return outside("No recording changes the members of a template project.", table);
    const group = emptyGroup(action, body, seed, workspace);
    if (group) return { project, group };
}

// With model decisions the caller asks the directory for the template list when this module gives no answer, so no reason
// from here stands for that list.
const recorded = (probe, decide) => probe ? explained(decide)[0] : decide();

export function projectControlFacts(action, params, request, ctx, facts) {
    const modeled = ctx.decisions === "model", [result, why] = explained(() => control(action, params, request, ctx));
    if (!result && modeled && action === list) return;
    // The other projects, groups and people are recorded too (reads-effect-e1-admin.json rows 5 to 62), and only model decisions answer them.
    const hint = modeled ? "" : " With configure({ decisions: \"model\" }) the twin answers from its state.";
    if (!result) return outside(why.reason + hint, why.parameter, why.closest);
    if (action === list) return {};
    if (facts?.visibility !== "public" || facts.archived !== false || facts.managed !== administers(ctx.role)) {
        return outside("The recorded caller is an administrator who manages the public, active project, or another role who does not.", "role");
    }
    return action === toggle ? { ...facts, template: result.project.template } : { ...facts, empty: true };
}

export function projectControl(action, params, request, ctx) {
    return recorded(action === list && ctx.environment?.decisions === "model", () => prepare(action, params, request, ctx));
}

function prepare(action, params, request, ctx) {
    const result = control(action, params, request, { ...ctx, seed: ctx.state });
    if (!result) return;
    if (action === list) {
        return empty(result.templates) ? [] :
            outside("The twin answers the template list only when its seed gives an empty templates list.", "seed.templates");
    }
    const { project, group } = result;
    const updated = { ...project };
    if (action === toggle) {
        updated.template = request.body.isTemplate;
    } else {
        if (!administers(ctx.role)) return outside("The twin holds a response for this operation only for an administrator.", "role");
        const [owner] = project.memberships;
        const link = { userId: group.id, membershipStatus: "ACTIVE",
            ...(owner.costRate === null && { costRate: null }), ...(owner.hourlyRate === null && { hourlyRate: null }) };
        updated.memberships = action === set ? [owner, link] : [link];
    }
    let response = projectReply(updated, ctx);
    if (!response) return undefined;
    if (ctx.role === "member") {
        const hidden = ctx.workspace?.workspaceSettings?.onlyAdminsSeeProjectStatus;
        if (typeof hidden !== "boolean") {
            return outside("The reply to a member is recorded only when onlyAdminsSeeProjectStatus is true or false.",
                "settings.onlyAdminsSeeProjectStatus");
        }
        if (hidden) response = { ...response, duration: null };
    }
    return () => {
        ctx.view.write("projects", project.id, updated);
        return response;
    };
}
